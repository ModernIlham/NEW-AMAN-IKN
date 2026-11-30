#!/usr/bin/env python3
"""Koreksi jurnal Buku Barang lama: BMN dihentikan yang dikurangkan dua kali.

KENAPA. Sampai PR #1165, aset yang dihentikan dari penggunaan (jurnal 401,
mis. usul serah BMN idle atau henti guna mandiri) lalu diserahkan/dihapus/
dihibahkan dijurnal 302/301/303. Karena 401 sudah mengeluarkan aset dari Aset
Tetap, Aset Tetap berkurang DUA KALI. Kode yang benar untuk aset yang sedang
dihentikan adalah 392/391/393 (keluar dari kelompok BMN Dihentikan).

CARA KERJA. Untuk tiap aset yang punya jurnal 401, entri 30x yang terjadi
sesudah 401 (dan sebelum 402) diganti kodenya ke 39x. Koreksi dapat ditelusuri:
entri menyimpan `kode_semula`, `dikoreksi_pada`, `dikoreksi_oleh` dan
`keterangan_koreksi`; nilai, tanggal dan rujukan tidak diubah.

Entri yang tanggal bukunya jatuh di PERIODE PELAPORAN TERKUNCI tidak disentuh
(LBKP final periode itu sudah diarsipkan) kecuali dengan
--termasuk-periode-terkunci; skrip mencantumkan entri itu agar bisa dibuka
kuncinya lebih dulu bila memang perlu.

Pakai (di VPS, virtualenv backend):
    python3 scripts/koreksi_jurnal_bmn_dihentikan.py             # DRY-RUN (hanya menghitung)
    python3 scripts/koreksi_jurnal_bmn_dihentikan.py --terapkan  # tulis koreksi

Baca MONGO_URL & DB_NAME dari environment (fallback backend/.env).
"""
import argparse
import os
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))


def _muat_env():
    jalur = os.path.join(os.path.dirname(__file__), "..", "backend", ".env")
    if not os.path.exists(jalur):
        return
    for baris in open(jalur, encoding="utf-8", errors="ignore"):
        baris = baris.strip()
        if not baris or baris.startswith("#") or "=" not in baris:
            continue
        k, _, v = baris.partition("=")
        k, v = k.strip(), v.strip().strip('"').strip("'")
        if k in ("MONGO_URL", "DB_NAME") and k not in os.environ:
            os.environ[k] = v


def _periode_terkunci(db):
    """{(kode_satker, tahun, semester|None)} periode pelaporan terkunci."""
    out = set()
    for p in db.periode_pelaporan.find({"status": "terkunci"},
                                       {"_id": 0, "kode_satker": 1, "tahun": 1, "semester": 1}):
        try:
            tahun = int(p.get("tahun"))
        except (TypeError, ValueError):
            continue
        sem = p.get("semester")
        out.add((str(p.get("kode_satker") or ""), tahun,
                 int(sem) if str(sem or "").isdigit() else None))
    return out


def _terkunci(kunci, kode_satker, tanggal):
    try:
        tahun, bulan = int(tanggal[:4]), int(tanggal[5:7])
    except (TypeError, ValueError):
        return False
    sem = 1 if bulan <= 6 else 2
    return any((kode_satker, tahun, s) in kunci for s in (sem, None))


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--terapkan", action="store_true",
                    help="tulis koreksi (tanpa ini: dry-run)")
    ap.add_argument("--termasuk-periode-terkunci", action="store_true",
                    help="ikut mengoreksi entri di periode pelaporan terkunci")
    args = ap.parse_args()

    _muat_env()
    from pymongo import MongoClient
    from mutasi_bmn_utils import cari_koreksi_kode_dihentikan
    db = MongoClient(os.environ.get("MONGO_URL", "mongodb://localhost:27017"))[
        os.environ.get("DB_NAME", "test_database")]

    kunci = _periode_terkunci(db)
    aset_401 = db.mutasi_bmn.distinct("asset_id", {"kode_transaksi": "401"})
    mode = "TERAPKAN" if args.terapkan else "DRY-RUN"
    print(f"== Koreksi jurnal BMN dihentikan ({mode}) — {len(aset_401)} aset pernah dihentikan ==")
    now = datetime.now(timezone.utc).isoformat()
    n_koreksi = n_lewat = 0
    for aid in aset_401:
        jurnal = list(db.mutasi_bmn.find(
            {"asset_id": aid}, {"_id": 0, "id": 1, "kode_transaksi": 1,
                                "tanggal_buku": 1, "created_at": 1,
                                "kode_satker": 1, "nilai": 1}))
        ks = ""
        a = db.assets.find_one({"id": aid}, {"_id": 0, "activity_id": 1, "asset_code": 1, "NUP": 1})
        if a and a.get("activity_id"):
            act = db.inventory_activities.find_one({"id": a["activity_id"]}, {"_id": 0, "kode_satker": 1})
            ks = str((act or {}).get("kode_satker") or "")
        for k in cari_koreksi_kode_dihentikan(jurnal):
            label = (f"{(a or {}).get('asset_code', '?')} NUP {(a or {}).get('NUP', '?')} "
                     f"{k['tanggal_buku']} {k['kode_lama']}→{k['kode_baru']}")
            if (not args.termasuk_periode_terkunci) and _terkunci(kunci, ks, k["tanggal_buku"]):
                n_lewat += 1
                print(f"  [kunci] {label} — periode terkunci, dilewati")
                continue
            n_koreksi += 1
            print(f"  [{'+' if args.terapkan else '?'}] {label}")
            if args.terapkan and k.get("id"):
                db.mutasi_bmn.update_one(
                    {"id": k["id"], "kode_transaksi": k["kode_lama"]},
                    {"$set": {"kode_transaksi": k["kode_baru"], "kode_semula": k["kode_lama"],
                              "dikoreksi_pada": now,
                              "dikoreksi_oleh": "skrip koreksi_jurnal_bmn_dihentikan",
                              "keterangan_koreksi": (
                                  "Aset sedang dihentikan dari penggunaan (401): keluar "
                                  "dari kelompok BMN Dihentikan memakai kode 39x")}})
    print(f"\nTOTAL: {n_koreksi} entri {'dikoreksi' if args.terapkan else 'perlu dikoreksi'}, "
          f"{n_lewat} dilewati (periode terkunci). "
          + ("" if args.terapkan else "Dry-run — jalankan ulang dengan --terapkan untuk menulis."))


if __name__ == "__main__":
    main()
