"""PENGGUNAAN — Fase 3 tahap awal: rekap aset per pemegang lintas kegiatan.

Rekap per pemegang membaca data yang SUDAH dicatat modul inventarisasi
(user, pengguna_nip, pengguna_melekat_ke, pengguna_jabatan, bast_file_id)
— proyeksi baca, dapat diunduh sebagai PDF lampiran BAST. Register PSP
(SK + BAST), proses alih status/alih fungsi, dan BMN idle (klarifikasi →
usul serah) tersedia di modul ini (PMK 40/2024 & 120/2024 — pustaka §1);
transisi terminalnya memproyeksikan status ke master aset.
"""
import asyncio
import hashlib
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import (
    APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile,
)
from fastapi.responses import Response
import math

from pydantic import BaseModel, Field, field_validator

from auth_utils import (
    require_admin, require_user, require_user_or_query_token, require_writer,
)
from db import db
from organisasi_luar_utils import kunci_ikon
from pegawai_utils import label_identitas_cetak
from report_filters import active_asset_filter, tanpa_dummy_filter
from shared_utils import (kode_satker_user, scope_query_aset,
                          scope_query_field_satker, blok_ttd_kpb_titik,
                          pastikan_akses_dok_satker,
                          delete_document_from_gridfs,
                          get_document_from_gridfs, log_audit)
from penggunaan_utils import (
    ARAH_PROSES, JENIS_PROSES_PENGGUNAAN, JENIS_PSP, STATUS_IDLE,
    STATUS_PENGAJUAN_PSP, STATUS_PROSES, TRANSISI_PROSES, baris_csv_idle,
    baris_csv_proses, baris_csv_psp,
    bast_lengkap_tercatat,
    STATUS_HENTI_GUNA,
    build_asset_alih_keluar_projection, build_asset_idle_serah_projection,
    build_asset_transfer_masuk, indikasi_idle,
    validate_gunakan_kembali, validate_henti_guna_baru,
    info_proses_sementara, kelompokkan_psp_siman, kunci_pemegang,
    rekap_idle, rekap_pemegang,
    rekap_proses_penggunaan, rekap_psp, status_pengajuan_psp,
    validate_proses_penggunaan, validate_psp, validate_transisi_idle,
    validate_transisi_pengajuan_psp, validate_transisi_proses,
)

penggunaan_router = APIRouter()

_PROJ = {"_id": 0, "user": 1, "pengguna_nip": 1, "pengguna_melekat_ke": 1,
         "pengguna_jabatan": 1, "bast_file_id": 1, "activity_id": 1,
         "id": 1, "bast_terakhir": 1, "amanah_bast": 1}


async def _lengkapi_bast_terkelola(assets, user):
    """Pengaya tampilan saja; tiap BAST dievaluasi sekali per request.

    Tidak menyamarkan PDF dasar tanpa bubuhan sebagai bast_file_id. Kuery
    sumber dibatasi kelompok 200 ID; hasil tidak pernah disimpan ke master.
    """
    from portal_bast_validitas import evaluasi_bast_sah

    managed = [a for a in assets if (a.get("amanah_bast") or {}).get("bast_id")]
    ids = sorted({a["amanah_bast"]["bast_id"] for a in managed})
    sumber, status = {}, {}
    for start in range(0, len(ids), 200):
        batch = ids[start:start + 200]
        async for b in db.bast_serah_terima.find(
                scope_query_field_satker(user, {"id": {"$in": batch}}), {"_id": 0}):
            sumber[b["id"]] = b
            status[b["id"]] = await evaluasi_bast_sah(db, b)
    for a in managed:
        pointer = a["amanah_bast"]
        bid = pointer["bast_id"]
        b, sah = sumber.get(bid) or {}, status.get(bid) or {}
        item = next((x for x in (b.get("portal_otomasi") or {}).get("items", [])
                     if x.get("asset_id") == a.get("id")), {})
        penerima = item.get("penerima") or {}
        cocok = (bool(b.get("portal_otomasi")) and a.get("id") in (b.get("asset_ids") or [])
                 and pointer.get("aksi") == "serah" and pointer.get("kunci_bukti") == sah.get("kunci_bukti")
                 and (a.get("bast_terakhir") or {}).get("id") == bid
                 and pointer.get("pegawai_id") == penerima.get("pegawai_id")
                 and kunci_pemegang(a) == kunci_pemegang({"user": penerima.get("nama"),
                                                         "pengguna_nip": penerima.get("nip")}))
        a["bast_otomatis_sah"] = bool(sah.get("sah") and cocok)
        a["bast_otomatis_id"] = bid
        a["bast_signature_request_id"] = (b.get("signature_request_id") or ""
            if a["bast_otomatis_sah"] and sah.get("jenis") == "esign" else "")
    return assets


async def _query_aset_pemegang(user):
    """Daftar operasional: pemegang kegiatan berjalan juga perlu BAST.

    Bukan perhitungan posisi/nilai final (gerbang W9 tetap berlaku di sana).
    Isolasi satker, pengecualian dummy, dan penghapusan BMN tetap ditegakkan.
    Dipakai bersama oleh rekap, rincian, dan lampiran agar isinya konsisten.
    """
    return active_asset_filter(tanpa_dummy_filter(await scope_query_aset(
        user, {"user": {"$exists": True, "$nin": ["", None]}})))


@penggunaan_router.get("/penggunaan/pemegang")
async def daftar_pemegang(
    search: str = "",
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=500),
    _user: dict = Depends(require_user),
):
    """Rekap pemegang: jumlah aset, kelengkapan BAST, jumlah kegiatan."""
    assets = [a async for a in db.assets.find(
        await _query_aset_pemegang(_user), _PROJ)]
    await _lengkapi_bast_terkelola(assets, _user)
    rows = rekap_pemegang(assets)
    if search.strip():
        s = search.strip().lower()
        rows = [r for r in rows if s in r["nama"].lower() or s in (r["nip"] or "")
                or s in (r["jabatan"] or "").lower()]
    total = len(rows)
    start = (page - 1) * page_size
    halaman = rows[start:start + page_size]
    # Perkaya dgn Master Pegawai via NIP (temuan #36) — additif, hanya halaman ini.
    nips = {r.get("nip") for r in halaman if str(r.get("nip") or "").strip()}
    peg_map = {}
    if nips:
        # Scope satker (REVIEW-9 R15): pengaya rekap pemegang tak boleh
        # menarik nama/jabatan/unit pegawai satker lain.
        async for pgw in db.pegawai.find(
                scope_query_field_satker(_user, {"nip": {"$in": list(nips)}}),
                {"_id": 0, "nip": 1, "nama": 1, "jabatan": 1,
                 "unit_kerja": 1, "status": 1}):
            peg_map[pgw["nip"]] = {**pgw, "kelompok": "internal"}
        # Orang luar (PGW-06): direktori bersama, hanya untuk NIP yang belum
        # dikenali Master Pegawai satker ini.
        sisa = [n for n in nips if n not in peg_map]
        if sisa:
            async for pgw in db.pegawai_luar.find(
                    {"nip": {"$in": sisa}},
                    {"_id": 0, "nip": 1, "nama": 1, "jabatan": 1, "unit_kerja": 1,
                     "status": 1, "kelompok": 1, "tataran": 1, "instansi_nama": 1}):
                peg_map[pgw["nip"]] = pgw
    for r in halaman:
        m = peg_map.get(str(r.get("nip") or "").strip())
        r["pegawai_master_nama"] = (m or {}).get("nama", "")
        r["pegawai_master_jabatan"] = (m or {}).get("jabatan", "")
        r["pegawai_master_unit"] = (m or {}).get("unit_kerja", "")
        r["pegawai_master_status"] = (m or {}).get("status", "")
        r["pegawai_terdaftar"] = bool(m)
        r["pegawai_master_kelompok"] = (m or {}).get("kelompok", "")
        r["pegawai_master_instansi"] = (m or {}).get("instansi_nama", "")
        # Kunci ikon kelompok (PGW-08) — tataran membedakan pusat/daerah.
        r["pegawai_master_kunci_ikon"] = (kunci_ikon(m.get("kelompok"), m.get("tataran"))
                                          if m else "")
        r["label_identitas"] = label_identitas_cetak(r["nip"]) if r["nip"] else ""
    return {
        "items": halaman,
        "total": total, "page": page, "page_size": page_size,
        "total_pages": max(1, -(-total // page_size)),
        "total_pemegang": total,
        "total_lengkap": sum(1 for r in rows if r["lengkap"]),
    }


@penggunaan_router.get("/penggunaan/pemegang/aset")
async def aset_pemegang(
    nama: str = Query(..., min_length=1),
    nip: str = "",
    _user: dict = Depends(require_user),
):
    """Daftar aset yang dipegang satu orang (identitas nama+NIP)."""
    key = (" ".join(nama.split()).lower(), nip.strip())
    proj = {**_PROJ, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
            "location": 1, "condition": 1, "inventory_status": 1,
            "bast_terakhir": 1}
    assets = [a async for a in db.assets.find(await _query_aset_pemegang(_user), proj)
              if kunci_pemegang(a) == key]
    await _lengkapi_bast_terkelola(assets, _user)
    out = []
    for a in assets:
        out.append({
                "id": a.get("id"),
                "asset_code": a.get("asset_code"),
                "NUP": a.get("NUP"),
                "asset_name": a.get("asset_name"),
                "location": a.get("location"),
                "condition": a.get("condition"),
                "inventory_status": a.get("inventory_status"),
                "activity_id": a.get("activity_id"),
                "ada_bast": bast_lengkap_tercatat(a),
                "bast_otomatis_sah": a.get("bast_otomatis_sah"),
                "signature_request_id": a.get("bast_signature_request_id") or "",
                "bast_terakhir": a.get("bast_terakhir") or None,
            })
    out.sort(key=lambda x: (x["asset_name"] or "", x["asset_code"] or ""))
    return {"items": out, "total": len(out)}


def _hari_psp():
    return datetime.now(timezone(timedelta(hours=8))).date().isoformat()


class PspIn(BaseModel):
    nomor_sk: str = ""             # wajib kecuali draf usulan
    tanggal_sk: str = ""           # wajib kecuali draf usulan
    jenis: str
    penetap: str = ""              # Pengelola Barang / Pengguna Barang (delegasi)
    keterangan: str = ""
    sebagai_draf: bool = False     # True = usulan PSP sebelum SK terbit
    asset_ids: list[str] = Field(min_length=1, max_length=200)


class TransisiPengajuanIn(BaseModel):
    status: str
    nomor_sk: str = ""             # wajib saat "ditetapkan"
    tanggal_sk: str = ""
    catatan: str = ""              # wajib saat ditolak/dikembalikan


async def _sembuhkan_stempel_psp() -> int:
    """PENYEMBUHAN-MANDIRI stempel satker register PSP (kebocoran yang
    dilaporkan pemilik): SK lama ber-`kode_satker` kosong/None diloloskan
    `scope_query_field_satker` ke SEMUA satker — daftar SK dan hitungan
    "Aset ter-PSP" satker lain ikut tercemar. Setiap SK PSP merujuk aset,
    dan aset bersatker lewat kegiatannya, jadi stempelnya bisa diturunkan
    dan DISIMPAN permanen di sini (idempoten; hanya dokumen tanpa stempel
    yang disentuh — SK yang asetnya yatim dibiarkan apa adanya, dirapikan
    backfill /satker/backfill)."""
    disembuhkan = 0
    q_kosong = {"$or": [{"kode_satker": {"$in": ["", None]}},
                        {"kode_satker": {"$exists": False}}]}
    async for sk in db.psp.find(q_kosong, {"_id": 0, "id": 1,
                                           "aset.asset_id": 1}).limit(200):
        kode = ""
        for a in sk.get("aset") or []:
            aset = await db.assets.find_one(
                {"id": str((a or {}).get("asset_id") or "")},
                {"_id": 0, "activity_id": 1})
            act = await db.inventory_activities.find_one(
                {"id": str((aset or {}).get("activity_id") or "")},
                {"_id": 0, "kode_satker": 1})
            kode = str((act or {}).get("kode_satker") or "").strip()
            if kode:
                break
        if kode and sk.get("id"):
            await db.psp.update_one({"id": sk["id"]},
                                    {"$set": {"kode_satker": kode}})
            disembuhkan += 1
    return disembuhkan


@penggunaan_router.get("/penggunaan/psp")
async def daftar_psp(_user: dict = Depends(require_user)):
    """Register SK penetapan penggunaan + rekap + cakupan aset."""
    from shared_utils import scope_query_aset, scope_query_field_satker
    await _sembuhkan_stempel_psp()
    items = [s async for s in db.psp.find(
                 scope_query_field_satker(_user), {"_id": 0})
             .sort("tanggal_sk", -1).limit(500)]
    from syarat_dokumen_utils import kelengkapan_dokumen
    for s in items:
        # Normalisasi record lama tanpa field status (= SK sudah terbit)
        s["status_pengajuan"] = status_pengajuan_psp(s)
        # Kelengkapan berkas usulan. `konteks_dokumen` disimpan pada SK saat
        # operator menjawab pertanyaan keadaan (jenis objek, punya dokumen
        # kepemilikan, dst.); tanpa itu resolver memakai bawaannya yang
        # condong MENAMPILKAN butir — daftar yang terlalu panjang masih jauh
        # lebih baik daripada butir yang hilang diam-diam.
        s["kelengkapan"] = kelengkapan_dokumen(
            "psp",
            [str(l.get("jenis") or "") for l in (s.get("lampiran") or [])],
            s.get("konteks_dokumen") or {})
        s["sk_terarsip"] = sk_psp_terarsip(s)
    from shared_utils import filter_aset_perhitungan
    q_aktif = await filter_aset_perhitungan(await scope_query_aset(_user, {}))
    total_aset = await db.assets.count_documents(q_aktif)
    ringkasan = rekap_psp(items)
    ringkasan["total_aset"] = total_aset
    # "Aset ter-PSP" hanya aset yang masih aktif — aset yang sudah dihapus
    # dari pembukuan tetap tercantum di SK lamanya, tetapi tak boleh membuat
    # cakupan melampaui jumlah aset.
    tercakup = list({a.get("asset_id") for s in items
                     if s["status_pengajuan"] == "ditetapkan"
                     for a in s.get("aset") or [] if a.get("asset_id")})
    if tercakup and "aset_tercakup" in ringkasan:
        ringkasan["aset_tercakup"] = await db.assets.count_documents(
            {"$and": [q_aktif, {"id": {"$in": tercakup}}]})
    ringkasan["sk_belum_terarsip"] = sum(
        1 for s in items if s["status_pengajuan"] == "ditetapkan" and not s["sk_terarsip"])
    return {"items": items, "ringkasan": ringkasan,
            "label_jenis": JENIS_PSP,
            "label_status_pengajuan": STATUS_PENGAJUAN_PSP,
            "catatan": (
                "Register penatausahaan SK penggunaan (PMK 40/2024): PSP "
                "ditetapkan Pengelola Barang atau Pengguna Barang untuk BMN "
                "tertentu (delegasi). AMAN mencatat cakupan SK per aset — "
                "dokumen resmi tetap SK yang diterbitkan pejabat berwenang.")}


@penggunaan_router.get("/penggunaan/psp-siman")
async def psp_dari_siman(_user: dict = Depends(require_user)):
    """PSP resmi menurut data impor SIMAN V2 (W5) — kandidat pencatatan.

    `assets.siman.referensi.no_psp/tanggal_psp/status_penggunaan` adalah
    bukti PSP otoritatif yang selama ini tersimpan tanpa dibaca modul
    manapun. Endpoint ini mengelompokkannya per nomor PSP + menandai mana
    yang sudah/belum tercatat di register SK PSP — bahan tombol "Catat
    1-klik" (prefill nomor, tanggal, dan daftar aset) di UI."""
    from shared_utils import scope_query_aset, scope_query_field_satker
    from shared_utils import filter_aset_perhitungan
    # Prefilter placeholder "belum PSP" yang paling umum langsung di query
    # (hemat fetch); penyaring lengkap case-insensitive ada di
    # kelompokkan_psp_siman via norm_no_psp — data lama di DB bisa memuat
    # placeholder dalam kapitalisasi lain.
    q = await filter_aset_perhitungan(await scope_query_aset(_user, {
        "siman.referensi.no_psp": {"$nin": [
            "", None, "-", "--", "0",
            "Tidak Ada Inputan", "TIDAK ADA INPUTAN", "tidak ada inputan",
            "Belum PSP", "BELUM PSP", "belum psp",
            "Belum Ditetapkan", "belum ditetapkan",
            "N/A", "n/a", "NA", "na",
        ]},
        "dihapus": {"$ne": True}}))
    aset_rows = await db.assets.find(q, {
        "_id": 0, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
        "siman.referensi.no_psp": 1, "siman.referensi.tanggal_psp": 1,
        "siman.referensi.status_penggunaan": 1}).to_list(2000)
    nomor_tercatat, aset_tercakup = set(), set()
    await _sembuhkan_stempel_psp()
    async for s in db.psp.find(scope_query_field_satker(_user),
                               {"_id": 0, "nomor_sk": 1, "aset.asset_id": 1}):
        if s.get("nomor_sk"):
            nomor_tercatat.add(s["nomor_sk"])
        for a in s.get("aset", []) or []:
            if a.get("asset_id"):
                aset_tercakup.add(a["asset_id"])
    kelompok = kelompokkan_psp_siman(aset_rows, nomor_tercatat, aset_tercakup)
    belum = [k for k in kelompok if not k["sudah_tercatat"]]
    return {"kelompok": kelompok,
            "jumlah_kelompok": len(kelompok),
            "belum_tercatat": len(belum),
            "jumlah_aset": sum(k["jumlah"] for k in kelompok),
            "catatan": (
                "Sumber: kolom No. PSP/Tgl PSP/Status Penggunaan hasil impor "
                "SIMAN V2. Gunakan Catat 1-klik untuk memasukkan SK PSP resmi "
                "ke register tanpa mengetik ulang.")}


@penggunaan_router.get("/penggunaan/psp/export")
async def export_psp(_user: dict = Depends(require_user)):
    """Ekspor CSV register SK PSP — flatten per aset (pola #158)."""
    import csv as csv_module
    import io

    from fastapi.responses import Response as HttpResponse

    await _sembuhkan_stempel_psp()
    items = [s async for s in db.psp.find(
        scope_query_field_satker(_user), {"_id": 0}).sort("tanggal_sk", -1)]
    buf = io.StringIO()
    w = csv_module.writer(buf)
    for row in baris_csv_psp(items):
        w.writerow(row)
    return HttpResponse(
        content=buf.getvalue().encode("utf-8-sig"), media_type="text/csv",
        headers={"Content-Disposition":
                 'attachment; filename="register_sk_psp.csv"'})


_STATUS_PSP_AKTIF = ("draf", "diajukan", "ditetapkan")


async def _periksa_aset_psp(asset_ids, jenis: str, kecuali_sk: str = "") -> None:
    """Gerbang aset untuk permohonan/SK PSP.

    - Aset yang sudah keluar pembukuan (dihapus) tidak dapat ditetapkan
      status penggunaannya.
    - Satu aset hanya punya SATU penetapan status penggunaan (jenis "psp")
      yang aktif: usulan lain yang masih draf/diajukan atau SK yang sudah
      terbit untuk aset yang sama ditolak — dua SK PSP atas satu barang
      membuat register (dan "Aset ter-PSP") tidak bisa dipercaya. Jenis lain
      (alih status, penggunaan sementara, dst.) tidak dibatasi di sini.
    """
    ids = list(dict.fromkeys(str(x) for x in asset_ids or [] if x))
    async for a in db.assets.find({"id": {"$in": ids}, "dihapus": True},
                                  {"_id": 0, "asset_code": 1, "NUP": 1}):
        raise HTTPException(status_code=400, detail=(
            f"Aset {a.get('asset_code')} NUP {a.get('NUP')} sudah dihapus dari "
            f"pembukuan — tidak dapat ditetapkan status penggunaannya"))
    if jenis != "psp":
        return
    q = {"jenis": "psp", "aset.asset_id": {"$in": ids},
         "$or": [{"status_pengajuan": {"$in": list(_STATUS_PSP_AKTIF)}},
                 {"status_pengajuan": {"$exists": False}}]}
    if kecuali_sk:
        q["id"] = {"$ne": kecuali_sk}
    lain = await db.psp.find_one(q, {"_id": 0, "nomor_sk": 1, "status_pengajuan": 1, "aset": 1})
    if lain:
        dobel = next((x for x in lain.get("aset") or [] if x.get("asset_id") in ids), {})
        status = STATUS_PENGAJUAN_PSP.get(status_pengajuan_psp(lain), "")
        raise HTTPException(status_code=409, detail=(
            f"Aset {dobel.get('asset_code') or ''} NUP {dobel.get('NUP') or ''} sudah "
            f"tercakup PSP lain ({lain.get('nomor_sk') or 'usulan tanpa nomor'} — {status}). "
            f"Satu aset hanya satu penetapan status penggunaan."))


@penggunaan_router.post("/penggunaan/psp")
async def catat_psp(payload: PspIn, user: dict = Depends(require_writer)):
    """Catat satu SK penetapan penggunaan multi-aset (snapshot identitas)."""
    from datetime import datetime as dt

    data = payload.model_dump()
    today_iso = _hari_psp()
    errors = validate_psp(data, today_iso, draf=bool(data.get("sebagai_draf")))
    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))
    await _periksa_aset_psp(data["asset_ids"], data["jenis"])
    aset_rows = []
    from shared_utils import kode_satker_efektif_dari_aset, pastikan_akses_aset
    for aid in dict.fromkeys(data["asset_ids"]):
        a = await db.assets.find_one({"id": aid}, _PROJ_IDLE)
        if not a:
            raise HTTPException(status_code=404, detail=f"Aset {aid} tidak ditemukan")
        await pastikan_akses_aset(user, a)
        aset_rows.append({"asset_id": a["id"], "asset_code": a.get("asset_code"),
                          "NUP": a.get("NUP"), "asset_name": a.get("asset_name"),
                          "condition": a.get("condition"),
                          "purchase_price": a.get("purchase_price")})
    now = dt.now(timezone.utc).isoformat()
    status_awal = "draf" if data.get("sebagai_draf") else "ditetapkan"
    record = {
        "id": str(uuid.uuid4()),
        # Stempel efektif: SK buatan super-admin pusat ikut satker aset yang
        # dirujuk — stempel "" membuat SK tampil di register SEMUA satker.
        "kode_satker": await kode_satker_efektif_dari_aset(
            user, data["asset_ids"]),
        "nomor_sk": str(data.get("nomor_sk") or "").strip(),
        "tanggal_sk": str(data.get("tanggal_sk") or "").strip()[:10],
        "jenis": data["jenis"],
        "penetap": str(data.get("penetap") or "").strip(),
        "keterangan": str(data.get("keterangan") or "").strip(),
        "status_pengajuan": status_awal,
        "riwayat_pengajuan": [{"status": status_awal, "tanggal": now,
                               "oleh": user.get("username"), "catatan": ""}],
        "aset": aset_rows,
        "lampiran": [],
        "created_by": user.get("username"),
        "created_at": now,
        "updated_at": now,
    }
    await db.psp.insert_one({**record})
    return record


class UbahPspIn(BaseModel):
    """Perbaikan usulan PSP berstatus draf (baru atau dikembalikan)."""
    jenis: str
    penetap: str = ""
    keterangan: str = ""
    asset_ids: list[str] = Field(min_length=1, max_length=200)


JENIS_LAMPIRAN_SK_PSP = "sk_psp"   # arsip SK PSP yang sudah ditandatangani


def sk_psp_terarsip(sk: dict) -> bool:
    """True bila SK PSP bertanda tangan sudah diunggah (lampiran jenis sk_psp)."""
    return any(str(l.get("jenis") or "") == JENIS_LAMPIRAN_SK_PSP
               for l in (sk or {}).get("lampiran") or [])


@penggunaan_router.put("/penggunaan/psp/{sk_id}")
async def ubah_usulan_psp(sk_id: str, payload: UbahPspIn,
                          user: dict = Depends(require_writer)):
    """Perbaiki usulan PSP yang masih DRAF — termasuk yang dikembalikan
    pejabat untuk perbaikan. Dulu usulan yang dikembalikan hanya bisa
    diganti lampirannya; daftar aset dan keterangannya terkunci."""
    sk = await db.psp.find_one({"id": sk_id}, {"_id": 0})
    if not sk:
        raise HTTPException(status_code=404, detail="Usulan tidak ditemukan")
    await pastikan_akses_dok_satker(user, sk)
    if status_pengajuan_psp(sk) != "draf":
        raise HTTPException(status_code=409, detail=(
            "Hanya usulan berstatus draf yang dapat diubah — usulan yang sudah "
            "diajukan dikembalikan dulu oleh admin"))
    if payload.jenis not in JENIS_PSP:
        raise HTTPException(status_code=400, detail="Jenis penetapan tidak dikenal")
    await _periksa_aset_psp(payload.asset_ids, payload.jenis, kecuali_sk=sk_id)
    from shared_utils import pastikan_akses_aset
    aset_rows = []
    for aid in dict.fromkeys(payload.asset_ids):
        a = await db.assets.find_one({"id": aid}, _PROJ_IDLE)
        if not a:
            raise HTTPException(status_code=404, detail=f"Aset {aid} tidak ditemukan")
        await pastikan_akses_aset(user, a)
        aset_rows.append({"asset_id": a["id"], "asset_code": a.get("asset_code"),
                          "NUP": a.get("NUP"), "asset_name": a.get("asset_name"),
                          "condition": a.get("condition"),
                          "purchase_price": a.get("purchase_price")})
    now = datetime.now(timezone.utc).isoformat()
    res = await db.psp.find_one_and_update(
        {"id": sk_id, "status_pengajuan": "draf"},
        {"$set": {"jenis": payload.jenis, "penetap": payload.penetap.strip(),
                  "keterangan": payload.keterangan.strip(), "aset": aset_rows,
                  "updated_at": now},
         "$push": {"riwayat_pengajuan": {"status": "draf", "tanggal": now,
                                         "oleh": user.get("username"),
                                         "catatan": "Usulan diperbaiki"}}},
        projection={"_id": 0}, return_document=True)
    if not res:
        raise HTTPException(status_code=409, detail="Usulan berubah oleh proses lain — muat ulang")
    return res


@penggunaan_router.post("/penggunaan/psp/{sk_id}/status")
async def transisi_pengajuan_psp(sk_id: str, payload: TransisiPengajuanIn,
                                 admin: dict = Depends(require_writer)):
    """Pindahkan status pengajuan PSP.

    Operator (writer) boleh MENGAJUKAN usulan draf — dulu seluruh transisi
    khusus admin padahal tombol "Ajukan" tampil untuk operator, sehingga
    operator selalu menerima 403. Penetapan, penolakan, dan pengembalian tetap
    khusus admin. Penetapan wajib nomor/tanggal SK DAN arsip SK PSP yang
    sudah ditandatangani (lampiran jenis `sk_psp`)."""
    return await _proses_status_psp(sk_id, payload, admin)


@penggunaan_router.post("/penggunaan/psp/{sk_id}/tetapkan")
async def tetapkan_psp(sk_id: str, nomor_sk: str = Form(...), tanggal_sk: str = Form(...),
                       file: UploadFile | None = File(None), admin: dict = Depends(require_admin)):
    """Satu pengiriman untuk SK, riwayat dan penetapan. Arsip yang ada boleh digunakan."""
    payload = TransisiPengajuanIn(status="ditetapkan", nomor_sk=nomor_sk, tanggal_sk=tanggal_sk)
    return await _proses_status_psp(sk_id, payload, admin, file)


async def _baca_psp(sk_id, user):
    sk = await db.psp.find_one({"id": sk_id}, {"_id": 0})
    if not sk:
        raise HTTPException(404, "Usulan tidak ditemukan")
    await pastikan_akses_dok_satker(user, sk)
    return sk


@penggunaan_router.get("/penggunaan/psp/{sk_id}/hasil")
async def hasil_psp(sk_id: str, user: dict = Depends(require_user)):
    """Konfirmasi setelah respons terputus tanpa bergantung pada batas daftar register."""
    sk = await _baca_psp(sk_id, user)
    return {**{k: sk.get(k) for k in ("id", "nomor_sk", "tanggal_sk", "lampiran")},
            "status_pengajuan": status_pengajuan_psp(sk), "sk_terarsip": sk_psp_terarsip(sk)}


async def _proses_status_psp(sk_id, payload, admin, file=None):
    sk = await _baca_psp(sk_id, admin)
    if payload.status != "diajukan" and admin.get("role") != "admin":
        raise HTTPException(403, "Penetapan, penolakan, dan pengembalian usulan PSP hanya oleh admin")
    tetap = payload.status == "ditetapkan"
    errors = validate_transisi_pengajuan_psp(sk, payload.status, payload.model_dump(), _hari_psp())
    if errors:
        raise HTTPException(400, "; ".join(errors))
    if payload.status in ("diajukan", "ditetapkan"):
        await _periksa_aset_psp([a.get("asset_id") for a in sk.get("aset") or []],
                                sk.get("jenis"), kecuali_sk=sk_id)
    if tetap and file is None and not sk_psp_terarsip(sk):
        raise HTTPException(400, "Unggah SK PSP yang sudah ditandatangani sebelum menetapkan.")
    now = datetime.now(timezone.utc).isoformat()
    update = {"status_pengajuan": payload.status, "updated_at": now}
    push = {"riwayat_pengajuan": {"status": payload.status, "tanggal": now,
                                 "oleh": admin.get("username"), "catatan": str(payload.catatan or "").strip()}}
    kondisi = {"id": sk_id, "status_pengajuan": sk.get("status_pengajuan")}
    entri = None
    if tetap:
        update.update(nomor_sk=payload.nomor_sk.strip(), tanggal_sk=payload.tanggal_sk.strip()[:10])
        # Ikat pengesahan pada daftar arsip yang diperiksa, termasuk jika
        # seseorang menghapus SK terakhir selama proses penetapan.
        kondisi["lampiran"] = sk.get("lampiran")
        if file is not None:
            entri = await _siapkan_lampiran_psp(sk, file, JENIS_LAMPIRAN_SK_PSP, admin)
            if entri:
                push["lampiran"] = entri
    res = await db.psp.find_one_and_update(
        kondisi, {"$set": update, "$push": push}, projection={"_id": 0}, return_document=True)
    if not res:
        # Hanya hapus berkas baru bila MongoDB memastikan tidak ada penulisan.
        if entri:
            await delete_document_from_gridfs(entri["file_id"])
        raise HTTPException(409, "Status atau lampiran usulan berubah. Periksa register PSP.")
    return res


@penggunaan_router.delete("/penggunaan/psp/{sk_id}")
async def hapus_psp(sk_id: str, _admin: dict = Depends(require_admin)):
    """Hapus catatan SK salah input (khusus admin) + berkas lampirannya."""
    sk = await db.psp.find_one(
        scope_query_field_satker(_admin, {"id": sk_id}),
        {"_id": 0, "lampiran": 1})
    res = await db.psp.delete_one(
        scope_query_field_satker(_admin, {"id": sk_id}))
    if res.deleted_count == 0:
        raise HTTPException(status_code=404, detail="SK tidak ditemukan")
    for lamp in (sk or {}).get("lampiran") or []:
        if lamp.get("file_id"):
            await delete_document_from_gridfs(lamp["file_id"])
    return {"ok": True, "id": sk_id}


# Arsip lampiran per SK PSP (scan SK penetapan + dokumen pendukung —
# PMK 40/2024). Pola sama dengan lampiran pemanfaatan/pemusnahan/
# penghapusan/pengadaan (#131/#132/#134/#135).
_LAMPIRAN_MEDIA = {
    ".pdf": "application/pdf",
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".png": "image/png", ".webp": "image/webp",
}
_MAX_LAMPIRAN_BYTES = 10 * 1024 * 1024
_MAX_LAMPIRAN = 10


class KonteksDokumenIn(BaseModel):
    """Jawaban atas pertanyaan keadaan yang menentukan berkas mana yang wajib.

    Disimpan pada SK-nya, bukan ditanyakan ulang tiap kali dialog dibuka:
    jawabannya adalah sifat objeknya, yang tidak berubah antar-sesi, dan
    menanyakannya berulang adalah cara paling andal membuat orang menjawab
    asal-asalan.
    """
    jenis_objek: str = ""
    punya_dokumen_kepemilikan: bool = False
    ada_fotokopi: bool = True
    unggah_pindaian: bool = True
    dokumen_tidak_ada: bool = False
    dokumen_hilang: bool = False
    penandatangan_didelegasikan: bool = False
    untuk_pmpp: bool = False
    fisik_tak_dikuasai: bool = False
    # Pasal 11 ayat (3): tanah belum bersertipikat → sertipikat DIGANTI SPTJ.
    tanah_tanpa_sertipikat: bool = False
    # Pasal 11 ayat (2) huruf f: DIPA tak tegas menyatakan BMN untuk PMPP.
    dipa_tidak_tegas: bool = False


@penggunaan_router.post("/penggunaan/psp/{sk_id}/konteks-dokumen")
async def simpan_konteks_dokumen_psp(sk_id: str, payload: KonteksDokumenIn,
                                     user: dict = Depends(require_writer)):
    """Simpan keadaan objek → daftar periksa dokumennya menyesuaikan."""
    from syarat_dokumen_utils import JENIS_OBJEK, kelengkapan_dokumen
    if payload.jenis_objek and payload.jenis_objek not in JENIS_OBJEK:
        raise HTTPException(
            status_code=400,
            detail=f"Jenis objek tidak dikenal (pilihan: {', '.join(JENIS_OBJEK)})")
    sk = await db.psp.find_one({"id": sk_id},
                               {"_id": 0, "id": 1, "kode_satker": 1, "lampiran": 1})
    if not sk:
        raise HTTPException(status_code=404, detail="SK tidak ditemukan")
    await pastikan_akses_dok_satker(user, sk)
    konteks = payload.model_dump()
    await db.psp.update_one(
        {"id": sk_id},
        {"$set": {"konteks_dokumen": konteks,
                  "updated_at": datetime.now(timezone.utc).isoformat()}})
    return {"message": "Keadaan objek tersimpan",
            "konteks_dokumen": konteks,
            "kelengkapan": kelengkapan_dokumen(
                "psp",
                [str(l.get("jenis") or "") for l in (sk.get("lampiran") or [])],
                konteks)}


def _lampiran_ext(filename: str) -> str:
    name = (filename or "").lower()
    for ext in _LAMPIRAN_MEDIA:
        if name.endswith(ext):
            return ext
    return ""


@penggunaan_router.post("/penggunaan/psp/{sk_id}/lampiran")
async def unggah_lampiran_psp(sk_id: str, file: UploadFile = File(...),
                              jenis: str = Form(""),
                              user: dict = Depends(require_writer)):
    """Unggah dokumen usulan PSP (PDF/gambar, maks 10MB, 10 berkas).

    `jenis` adalah kode dari `syarat_dokumen_utils.KATALOG_DOKUMEN` —
    sepadan dengan dropdown "Jenis Dokumen" di SIMAN V2. Ia OPSIONAL secara
    teknis supaya lampiran warisan dan pemanggil lama tidak putus, tetapi
    berkas tanpa jenis tidak dihitung memenuhi butir wajib mana pun:
    menebak jenisnya dari nama berkas akan melaporkan "lengkap" untuk
    berkas yang belum tentu benar."""
    from syarat_dokumen_utils import KATALOG_DOKUMEN
    jenis = str(jenis or "").strip()
    if jenis and jenis not in KATALOG_DOKUMEN:
        raise HTTPException(status_code=400,
                            detail="Jenis dokumen tidak dikenal")
    sk = await _baca_psp(sk_id, user)
    entri = await _siapkan_lampiran_psp(sk, file, jenis, user)
    if not entri:
        return {"message": "Berkas yang sama sudah terarsip", "lampiran": sk["lampiran"]}
    # Pengecekan kedua pada saat menulis mengatasi klik serentak di dua tab.
    res = await db.psp.find_one_and_update(
        {"id": sk_id, f"lampiran.{_MAX_LAMPIRAN - 1}": {"$exists": False},
         "lampiran": {"$not": {"$elemMatch": {"jenis": jenis, "sha256_asli": entri["sha256_asli"]}}}},
        {"$push": {"lampiran": entri}, "$set": {"updated_at": entri["tanggal"]}},
        projection={"_id": 0, "lampiran": 1}, return_document=True)
    if not res:
        await delete_document_from_gridfs(entri["file_id"])
        terbaru = await _baca_psp(sk_id, user)
        if _sudah_diunggah(terbaru, jenis, entri["sha256_asli"]):
            return {"message": "Berkas yang sama sudah terarsip", "lampiran": terbaru["lampiran"]}
        raise HTTPException(409, "Daftar lampiran berubah atau penuh. Periksa arsip PSP.")
    return {"message": "Lampiran terunggah", "lampiran": res["lampiran"]}


def _sudah_diunggah(sk, jenis, sidik):
    return any(l.get("jenis") == jenis and l.get("sha256_asli") == sidik
               for l in sk.get("lampiran") or [])


async def _siapkan_lampiran_psp(sk, file, jenis, user):
    """Sidik dihitung dari berkas asli agar percobaan ulang tetap dikenali sesudah kompresi."""
    filename = (file.filename or "dokumen.pdf").strip() or "dokumen.pdf"
    ext = _lampiran_ext(filename)
    if not ext:
        raise HTTPException(status_code=400,
                            detail="Lampiran harus PDF atau gambar (JPG/PNG/WEBP)")
    file_bytes = await file.read(_MAX_LAMPIRAN_BYTES + 1)
    if not file_bytes:
        raise HTTPException(status_code=400, detail="File kosong")
    if len(file_bytes) > _MAX_LAMPIRAN_BYTES:
        raise HTTPException(status_code=400, detail="Ukuran lampiran maksimal 10MB")
    if ext == ".pdf" and not file_bytes[:5].startswith(b"%PDF"):
        raise HTTPException(status_code=400, detail="File bukan PDF yang valid")

    sidik = hashlib.sha256(file_bytes).hexdigest()
    if _sudah_diunggah(sk, jenis, sidik):
        return None
    if len(sk.get("lampiran") or []) >= _MAX_LAMPIRAN:
        raise HTTPException(400, f"Maksimal {_MAX_LAMPIRAN} lampiran per SK")
    from gerbang_media import tulis_media
    # SK bertanda tangan, termasuk pindaian, diarsipkan utuh. Lampiran
    # pendukung lain tetap mengikuti jalur kompresi aplikasi.
    file_id, meta = await tulis_media(
        file_bytes, nama=filename, content_type=_LAMPIRAN_MEDIA[ext],
        kelas="mentah" if jenis == JENIS_LAMPIRAN_SK_PSP else "auto",
        metadata={"kind": "psp", "sk_id": sk["id"]})
    return {"file_id": file_id, "filename": meta["filename"], "content_type": meta["content_type"],
            "jenis": jenis, "sha256_asli": sidik, "oleh": user.get("username"),
            "tanggal": datetime.now(timezone.utc).isoformat()}


@penggunaan_router.get("/penggunaan/psp/{sk_id}/lampiran/{file_id}")
async def unduh_lampiran_psp(sk_id: str, file_id: str, request: Request,
                             _user: dict = Depends(require_user_or_query_token)):
    """Stream lampiran SK PSP (menerima header ATAU ?token)."""
    sk = await db.psp.find_one(
        scope_query_field_satker(
            _user, {"id": sk_id, "lampiran.file_id": file_id}),
        {"_id": 0, "lampiran.$": 1})
    if not sk or not sk.get("lampiran"):
        raise HTTPException(status_code=404, detail="Lampiran tidak ditemukan")
    meta = sk["lampiran"][0]
    etag = f'"lampiran-{file_id}"'
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag})
    data = await get_document_from_gridfs(file_id)
    if data is None:
        raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")
    return Response(content=data,
                    media_type=meta.get("content_type") or "application/octet-stream",
                    headers={"ETag": etag, "Cache-Control": "private, max-age=86400",
                             "Content-Disposition": f'inline; filename="{meta.get("filename") or "dokumen"}"'})


@penggunaan_router.delete("/penggunaan/psp/{sk_id}/lampiran/{file_id}")
async def hapus_lampiran_psp(sk_id: str, file_id: str,
                             _admin: dict = Depends(require_admin)):
    """Hapus lampiran salah unggah (khusus admin)."""
    sk = await db.psp.find_one(scope_query_field_satker(_admin, {"id": sk_id}),
                               {"_id": 0, "lampiran": 1, "status_pengajuan": 1})
    if not sk:
        raise HTTPException(404, "SK tidak ditemukan")
    if status_pengajuan_psp(sk) == "ditetapkan":
        arsip = [l for l in sk.get("lampiran") or []
                 if str(l.get("jenis") or "") == JENIS_LAMPIRAN_SK_PSP]
        if len(arsip) == 1 and arsip[0].get("file_id") == file_id:
            raise HTTPException(status_code=409, detail=(
                "Ini satu-satunya arsip SK PSP bertanda tangan untuk SK yang sudah "
                "ditetapkan — unggah penggantinya dulu, baru hapus yang lama"))
    res = await db.psp.update_one(
        scope_query_field_satker(_admin, {"id": sk_id, "lampiran": sk.get("lampiran"),
                                          "status_pengajuan": sk.get("status_pengajuan")}),
        {"$pull": {"lampiran": {"file_id": file_id}},
         "$set": {"updated_at": datetime.now(timezone.utc).isoformat()}})
    if res.matched_count == 0:
        raise HTTPException(409, "Status atau lampiran usulan berubah. Periksa register PSP.")
    if res.modified_count:
        await delete_document_from_gridfs(file_id)
    return {"ok": True, "file_id": file_id}


class TiketIdleIn(BaseModel):
    asset_id: str = Field(min_length=1)
    keterangan: str = ""


class TransisiIdleIn(BaseModel):
    status: str
    nomor_usulan: str = ""       # surat usulan penyerahan ke Pengelola
    nomor_bast_serah: str = ""   # BAST penyerahan
    catatan: str = ""


_PROJ_IDLE = {"_id": 0, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
              "status": 1, "user": 1, "inventory_status": 1, "location": 1,
              "activity_id": 1, "condition": 1, "purchase_price": 1}


@penggunaan_router.get("/penggunaan/idle")
async def daftar_idle(_user: dict = Depends(require_user)):
    """Kandidat BMN idle (PMK 120/2024) + tiket penanganan + ringkasan."""
    from shared_utils import scope_query_aset, scope_query_field_satker
    tiket = [t async for t in db.bmn_idle.find(
                 scope_query_field_satker(_user), {"_id": 0})
             .sort("created_at", -1).limit(500)]
    tiket_aktif = {t["asset_id"]: t for t in tiket
                   if t.get("status") in ("klarifikasi", "usul_serah")}
    from shared_utils import filter_aset_perhitungan
    kandidat = []
    async for a in db.assets.find(
            await filter_aset_perhitungan(await scope_query_aset(_user, {})),
            _PROJ_IDLE):
        ya, alasan = indikasi_idle(a)
        if not ya:
            continue
        t = tiket_aktif.get(a["id"])
        kandidat.append({
            "asset_id": a["id"], "asset_code": a.get("asset_code"),
            "NUP": a.get("NUP"), "asset_name": a.get("asset_name"),
            "location": a.get("location"), "alasan": alasan,
            "tiket": ({"id": t["id"], "status": t["status"]} if t else None),
        })
    kandidat.sort(key=lambda x: (x["asset_name"] or "", x["asset_code"] or ""))
    return {"kandidat": kandidat, "tiket": tiket,
            "ringkasan": rekap_idle(kandidat, tiket),
            "label_status": STATUS_IDLE,
            "catatan": (
                "PMK 120/2024: BMN yang tidak digunakan untuk tugas dan fungsi "
                "wajib diteliti (klarifikasi); bila benar idle, diserahkan "
                "kepada Pengelola Barang. Kandidat dihitung otomatis dari "
                "status Nonaktif / tanpa pengguna.")}


@penggunaan_router.get("/penggunaan/idle/export")
async def export_idle(_user: dict = Depends(require_user)):
    """Ekspor CSV register tiket penanganan BMN idle (pola #158)."""
    import csv as csv_module
    import io

    from fastapi.responses import Response as HttpResponse

    tiket = [t async for t in db.bmn_idle.find(
        scope_query_field_satker(_user), {"_id": 0})
             .sort("created_at", -1)]
    buf = io.StringIO()
    w = csv_module.writer(buf)
    for row in baris_csv_idle(tiket):
        w.writerow(row)
    return HttpResponse(
        content=buf.getvalue().encode("utf-8-sig"), media_type="text/csv",
        headers={"Content-Disposition":
                 'attachment; filename="register_tiket_bmn_idle.csv"'})


@penggunaan_router.post("/penggunaan/idle")
async def buat_tiket_idle(payload: TiketIdleIn, user: dict = Depends(require_writer)):
    """Buka tiket klarifikasi idle untuk satu aset kandidat."""
    a = await db.assets.find_one({"id": payload.asset_id}, _PROJ_IDLE)
    if not a:
        raise HTTPException(status_code=404, detail="Aset tidak ditemukan")
    from shared_utils import (kode_satker_efektif_dari_aset,
                              pastikan_akses_aset, scope_query_field_satker)
    await pastikan_akses_aset(user, a)
    ya, alasan = indikasi_idle(a)
    if not ya:
        raise HTTPException(status_code=400,
                            detail="Aset bukan kandidat idle (berstatus aktif dan berpengguna)")
    # Cek duplikat ter-scope satker — tiket satker lain tak boleh memblokir
    # (juga menutup oracle keberadaan tiket lintas satker lewat 409).
    aktif = await db.bmn_idle.find_one(
        scope_query_field_satker(user, {
            "asset_id": payload.asset_id,
            "status": {"$in": ["klarifikasi", "usul_serah"]}}), {"_id": 0, "id": 1})
    if aktif:
        raise HTTPException(status_code=409,
                            detail="Aset ini sudah punya tiket idle aktif")
    now = datetime.now(timezone.utc).isoformat()
    record = {
        "id": str(uuid.uuid4()),
        "kode_satker": await kode_satker_efektif_dari_aset(
            user, [payload.asset_id]),
        "asset_id": a["id"],
        "asset_code": a.get("asset_code"),
        "NUP": a.get("NUP"),
        "asset_name": a.get("asset_name"),
        "alasan": alasan,
        "status": "klarifikasi",
        "nomor_usulan": "",
        "nomor_bast_serah": "",
        "keterangan": str(payload.keterangan or "").strip(),
        "riwayat": [{"status": "klarifikasi", "tanggal": now,
                     "oleh": user.get("username"), "catatan": ""}],
        "created_by": user.get("username"),
        "created_at": now,
        "updated_at": now,
    }
    await db.bmn_idle.insert_one({**record})
    return record


async def _proyeksi_terminal_ke_aset(proj: dict, asset_ids: list,
                                     oleh: str, aksi: str) -> list:
    """Stamp proyeksi terminal (dihapus=True + subdoc penghapusan) ke aset
    tertaut — pola penghapusan #234: hanya aset yang BELUM dihapus, `$inc
    version` (bust cache + OCC), audit per aset. Best-effort: tiket sudah
    tersimpan; kegagalan proyeksi tak menggagalkan transisi. Kembalikan
    DAFTAR id aset yang benar-benar terproyeksi — jurnal 302 pemanggil hanya
    boleh menyasar aset ini (aset yang sudah keluar buku lewat jalur lain,
    mis. SK penghapusan 301, tidak dijurnal KURANG dua kali)."""
    terproyeksi = []
    for aid in asset_ids or []:
        aid = str(aid or "").strip()
        if not aid:
            continue
        updated = await db.assets.find_one_and_update(
            {"id": aid, "dihapus": {"$ne": True}},
            {"$set": proj, "$inc": {"version": 1}},
            projection={"_id": 0, "id": 1, "activity_id": 1, "asset_code": 1,
                        "asset_name": 1, "NUP": 1},
            return_document=True,
        )
        if not updated:
            continue   # sudah dihapus/diproyeksikan atau master tak ada — transisi tetap sah
        await log_audit(
            aksi, updated.get("activity_id", ""), updated.get("id", ""),
            updated.get("asset_code", ""), updated.get("asset_name", ""),
            username=oleh,
            detail=f"Aset keluar pembukuan satker ({aksi}) — dokumen "
                   f"{(proj.get('penghapusan') or {}).get('nomor_sk') or '-'}",
            nup=updated.get("NUP", ""))
        terproyeksi.append(aid)
    return terproyeksi


@penggunaan_router.post("/penggunaan/idle/{tiket_id}/status")
async def transisi_idle(tiket_id: str, payload: TransisiIdleIn,
                        admin: dict = Depends(require_admin)):
    """Pindahkan status tiket idle (admin — dokumen wajib per tahap)."""
    t = await db.bmn_idle.find_one({"id": tiket_id}, {"_id": 0})
    if not t:
        raise HTTPException(status_code=404, detail="Tiket tidak ditemukan")
    await pastikan_akses_dok_satker(admin, t)  # isolasi satker
    errors = validate_transisi_idle(t.get("status"), payload.status,
                                    payload.model_dump())
    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))
    now = datetime.now(timezone.utc).isoformat()
    update = {"status": payload.status, "updated_at": now}
    if payload.status == "usul_serah":
        update["nomor_usulan"] = payload.nomor_usulan.strip()
    if payload.status == "diserahkan":
        update["nomor_bast_serah"] = payload.nomor_bast_serah.strip()
    res = await db.bmn_idle.find_one_and_update(
        # Anti-balapan: status lama diikutkan di filter
        {"id": tiket_id, "status": t["status"]},
        {"$set": update,
         "$push": {"riwayat": {"status": payload.status, "tanggal": now,
                               "oleh": admin.get("username"),
                               "catatan": str(payload.catatan or "").strip()}}},
        projection={"_id": 0}, return_document=True,
    )
    if not res:
        raise HTTPException(status_code=409,
                            detail="Status tiket berubah oleh proses lain — muat ulang")
    # Terminal: aset diserahkan ke Pengelola → keluar pembukuan satker
    # (proyeksi master, temuan review #1 — pola penghapusan #234).
    proj = build_asset_idle_serah_projection(res, now)
    if proj:
        terproyeksi = await _proyeksi_terminal_ke_aset(
            proj, [res.get("asset_id")], admin.get("username"), "idle_diserahkan")
    # Jurnal Buku Barang (G7, REVIEW-9 R3): serah BMN idle ke Pengelola →
    # 302 Transfer Keluar — hanya bila aset benar-benar terproyeksi (yang
    # sudah keluar buku lewat jalur lain tidak dijurnal KURANG lagi).
    if proj and terproyeksi:
        from pembukuan_utils import nilai_buku_aset
        from shared_utils import catat_mutasi_bmn, kode_keluar_aset
        aset = await db.assets.find_one(
            {"id": res.get("asset_id")},
            {"_id": 0, "asset_code": 1, "NUP": 1, "purchase_price": 1,
             "nilai_wajar_terakhir": 1})
        await catat_mutasi_bmn({
            "asset_id": res.get("asset_id"),
            # Usul serah sudah menjurnal 401 (keluar dari Aset Tetap) →
            # penyerahan keluar dari kelompok BMN dihentikan: 392, bukan 302.
            "kode_transaksi": await kode_keluar_aset(res.get("asset_id"), "302"),
            "kode_barang": str((aset or {}).get("asset_code") or ""),
            "nup": str((aset or {}).get("NUP") or ""),
            "tanggal_buku": now[:10], "jumlah": 1,
            "nilai": nilai_buku_aset(aset or {}),
            "sumber_modul": "penggunaan", "ref_id": res.get("id"),
            "keterangan": (f"Serah BMN idle ke Pengelola — BAST "
                           f"{res.get('nomor_bast_serah') or '-'}"),
            "oleh": admin.get("username", "system")})
    # Jalur HENTI GUNA (mandat aset tetap 2026-08-09): usul serah = aset
    # DIHENTIKAN dari penggunaan aktif → 401; digunakan kembali SETELAH
    # sempat dihentikan → 402. Best-effort + anti-ganda per
    # (asset_id, kode, ref_id=tiket) dari catat_mutasi_bmn; pencatatan
    # administratif — nilai buku tidak bergeser di jalur ini.
    kode_henti = ""
    if payload.status == "usul_serah":
        kode_henti = "401"
    elif payload.status == "digunakan_kembali" and any(
            r.get("status") == "usul_serah" for r in (res.get("riwayat") or [])):
        kode_henti = "402"
    if kode_henti:
        from pembukuan_utils import nilai_buku_aset
        from shared_utils import catat_mutasi_bmn
        aset = await db.assets.find_one(
            {"id": res.get("asset_id")},
            {"_id": 0, "asset_code": 1, "NUP": 1, "purchase_price": 1,
             "nilai_wajar_terakhir": 1})
        await catat_mutasi_bmn({
            "asset_id": res.get("asset_id"), "kode_transaksi": kode_henti,
            "kode_barang": str((aset or {}).get("asset_code") or ""),
            "nup": str((aset or {}).get("NUP") or ""),
            "tanggal_buku": now[:10], "jumlah": 1,
            "nilai": nilai_buku_aset(aset or {}),
            "sumber_modul": "penggunaan", "ref_id": f"{res.get('id')}:{kode_henti}",
            "keterangan": ("Penghentian dari penggunaan aktif (usul serah "
                           f"{res.get('nomor_usulan') or '-'})"
                           if kode_henti == "401"
                           else "Penggunaan kembali BMN yang sempat dihentikan"),
            "oleh": admin.get("username", "system")})
        from shared_utils import proyeksikan_penghentian
        await proyeksikan_penghentian(res.get("asset_id"), kode_henti == "401",
                                      now[:10], "bmn_idle", res.get("id"))
    return res


@penggunaan_router.delete("/penggunaan/idle/{tiket_id}")
async def hapus_tiket_idle(tiket_id: str, _admin: dict = Depends(require_admin)):
    """Hapus tiket salah input (hanya status klarifikasi)."""
    res = await db.bmn_idle.delete_one(
        scope_query_field_satker(_admin, {"id": tiket_id,
                                          "status": "klarifikasi"}))
    if res.deleted_count == 0:
        raise HTTPException(
            status_code=409,
            detail="Tiket tidak ditemukan atau sudah diproses (tidak boleh dihapus)")
    return {"ok": True, "id": tiket_id}


class HentiGunaIn(BaseModel):
    """Catat penghentian penggunaan aktif MANDIRI (di luar jalur idle)."""
    asset_id: str = Field(min_length=1)
    nomor_dokumen: str = ""            # SK/BA penghentian penggunaan
    tanggal_dokumen: str = ""
    alasan: str = ""


class GunakanKembaliIn(BaseModel):
    nomor_dokumen: str = ""            # SK/BA penggunaan kembali
    tanggal_dokumen: str = ""
    catatan: str = ""


@penggunaan_router.get("/penggunaan/henti")
async def daftar_henti_guna(_user: dict = Depends(require_user)):
    """Register henti guna mandiri (SK/BA di luar jalur BMN idle)."""
    items = await (db.henti_guna
                   .find(scope_query_field_satker(_user), {"_id": 0})
                   .sort("created_at", -1).to_list(500))
    aktif = sum(1 for it in items if it.get("status") == "dihentikan")
    return {"items": items, "label_status": STATUS_HENTI_GUNA,
            "ringkasan": {"total": len(items), "dihentikan": aktif},
            "catatan": (
                "Penghentian penggunaan aktif ber-SK/BA di luar jalur BMN "
                "idle — berjurnal 401 saat dihentikan dan 402 saat digunakan "
                "kembali (administratif; nilai buku tidak bergeser). Aset "
                "yang menganggur permanen tetap lewat jalur BMN idle.")}


@penggunaan_router.post("/penggunaan/henti")
async def catat_henti_guna(payload: HentiGunaIn,
                           user: dict = Depends(require_writer)):
    """Catat penghentian penggunaan MANDIRI satu aset + jurnal 401."""
    data = payload.model_dump()
    errors = validate_henti_guna_baru(data)
    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))
    from shared_utils import kode_satker_efektif_dari_aset, pastikan_akses_aset
    a = await db.assets.find_one(
        {"id": data["asset_id"]},
        {"_id": 0, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
         "purchase_price": 1, "nilai_wajar_terakhir": 1,
         "dihapus": 1, "activity_id": 1})
    if not a:
        raise HTTPException(status_code=404, detail="Aset tidak ditemukan")
    await pastikan_akses_aset(user, a)
    if a.get("dihapus"):
        raise HTTPException(status_code=400,
                            detail="Aset sudah keluar pembukuan — tidak bisa "
                                   "dihentikan dari penggunaan")
    from shared_utils import pastikan_tidak_dipinjam
    await pastikan_tidak_dipinjam([a["id"]], "dihentikan dari penggunaan")
    aktif = await db.henti_guna.find_one(
        {"asset_id": a["id"], "status": "dihentikan"}, {"_id": 0, "id": 1})
    if aktif:
        raise HTTPException(status_code=409,
                            detail="Aset ini sudah berstatus dihentikan dari "
                                   "penggunaan (tiket masih aktif)")
    # Aset dalam tiket BMN idle berjalan diarahkan ke jalur idle — jalur
    # itu sudah menjurnal 401/402 sendiri; register ganda = jurnal ganda.
    idle_aktif = await db.bmn_idle.find_one(
        {"asset_id": a["id"],
         "status": {"$nin": ["diserahkan", "digunakan_kembali", "ditolak"]}},
        {"_id": 0, "id": 1, "status": 1})
    if idle_aktif:
        raise HTTPException(
            status_code=400,
            detail="Aset ini sedang dalam tiket BMN idle — kelola penghentian "
                   "lewat jalur idle (jurnal 401/402 sudah tercatat di sana)")
    now = datetime.now(timezone.utc).isoformat()
    record = {
        "id": str(uuid.uuid4()),
        "kode_satker": await kode_satker_efektif_dari_aset(user, [a["id"]]),
        "asset_id": a["id"],
        "asset_code": a.get("asset_code"),
        "NUP": a.get("NUP"),
        "asset_name": a.get("asset_name"),
        "status": "dihentikan",
        "nomor_dokumen": data["nomor_dokumen"].strip(),
        "tanggal_dokumen": str(data.get("tanggal_dokumen") or "").strip()[:10],
        "alasan": data["alasan"].strip(),
        "nomor_dokumen_kembali": "",
        "tanggal_dokumen_kembali": "",
        "riwayat": [{"status": "dihentikan", "tanggal": now,
                     "oleh": user.get("username"), "catatan": ""}],
        "created_by": user.get("username"),
        "created_at": now,
        "updated_at": now,
    }
    await db.henti_guna.insert_one({**record})
    from pembukuan_utils import nilai_buku_aset
    from shared_utils import catat_mutasi_bmn
    await catat_mutasi_bmn({
        "asset_id": a["id"], "kode_transaksi": "401",
        "kode_barang": str(a.get("asset_code") or ""),
        "nup": str(a.get("NUP") or ""),
        "tanggal_buku": (record["tanggal_dokumen"] or now[:10]),
        "jumlah": 1, "nilai": nilai_buku_aset(a),
        "sumber_modul": "penggunaan", "ref_id": record["id"],
        "keterangan": (f"Henti guna mandiri — SK/BA "
                       f"{record['nomor_dokumen']} ({record['alasan']})"),
        "oleh": user.get("username", "system")})
    from shared_utils import proyeksikan_penghentian
    await proyeksikan_penghentian(a["id"], True, record["tanggal_dokumen"] or now[:10],
                                  "henti_guna", record["id"])
    await log_audit("henti_guna_catat", "", record["id"],
                    username=user.get("username", "system"),
                    detail=(f"Hentikan {a.get('asset_name')} "
                            f"({a.get('asset_code')}) — {record['nomor_dokumen']}"),
                    kode_satker=record["kode_satker"])
    return record


@penggunaan_router.post("/penggunaan/henti/{tiket_id}/gunakan-kembali")
async def gunakan_kembali_henti(tiket_id: str, payload: GunakanKembaliIn,
                                admin: dict = Depends(require_admin)):
    """Aset yang dihentikan kembali digunakan aktif + jurnal 402."""
    t = await db.henti_guna.find_one({"id": tiket_id}, {"_id": 0})
    if not t:
        raise HTTPException(status_code=404, detail="Tiket tidak ditemukan")
    await pastikan_akses_dok_satker(admin, t)
    data = payload.model_dump()
    errors = validate_gunakan_kembali(data)
    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))
    now = datetime.now(timezone.utc).isoformat()
    res = await db.henti_guna.find_one_and_update(
        # Anti-balapan: hanya tiket yang masih dihentikan.
        {"id": tiket_id, "status": "dihentikan"},
        {"$set": {"status": "digunakan_kembali",
                  "nomor_dokumen_kembali": data["nomor_dokumen"].strip(),
                  "tanggal_dokumen_kembali":
                      str(data.get("tanggal_dokumen") or "").strip()[:10],
                  "updated_at": now},
         "$push": {"riwayat": {"status": "digunakan_kembali", "tanggal": now,
                               "oleh": admin.get("username"),
                               "catatan": str(data.get("catatan") or "").strip()}}},
        projection={"_id": 0}, return_document=True)
    if res is None:
        raise HTTPException(status_code=409,
                            detail="Tiket sudah bukan berstatus dihentikan — muat ulang")
    from pembukuan_utils import nilai_buku_aset
    from shared_utils import catat_mutasi_bmn
    aset = await db.assets.find_one(
        {"id": res.get("asset_id")},
        {"_id": 0, "asset_code": 1, "NUP": 1, "purchase_price": 1,
         "nilai_wajar_terakhir": 1})
    await catat_mutasi_bmn({
        "asset_id": res.get("asset_id"), "kode_transaksi": "402",
        "kode_barang": str((aset or {}).get("asset_code") or ""),
        "nup": str((aset or {}).get("NUP") or ""),
        "tanggal_buku": (res.get("tanggal_dokumen_kembali") or now[:10]),
        "jumlah": 1,
        "nilai": nilai_buku_aset(aset or {}),
        "sumber_modul": "penggunaan", "ref_id": res.get("id"),
        "keterangan": (f"Penggunaan kembali setelah henti guna — SK/BA "
                       f"{res.get('nomor_dokumen_kembali')}"),
        "oleh": admin.get("username", "system")})
    from shared_utils import proyeksikan_penghentian
    await proyeksikan_penghentian(res.get("asset_id"), False,
                                  res.get("tanggal_dokumen_kembali") or now[:10],
                                  "henti_guna", res.get("id"))
    await log_audit("henti_guna_kembali", "", tiket_id,
                    username=admin.get("username", "system"),
                    detail=(f"Gunakan kembali {res.get('asset_name')} "
                            f"({res.get('asset_code')})"),
                    kode_satker=str(res.get("kode_satker") or ""))
    return res


@penggunaan_router.get("/penggunaan/henti/export")
async def export_henti_guna(_user: dict = Depends(require_user)):
    """Ekspor CSV register henti guna mandiri."""
    import csv as csv_module
    import io

    from fastapi.responses import Response as HttpResponse

    buf = io.StringIO()
    w = csv_module.writer(buf)
    w.writerow(["kode_barang", "nup", "nama_aset", "status",
                "nomor_dokumen_henti", "tanggal_henti", "alasan",
                "nomor_dokumen_kembali", "tanggal_kembali",
                "dibuat_oleh", "tanggal_catat"])
    async for t in db.henti_guna.find(
            scope_query_field_satker(_user), {"_id": 0}).sort("created_at", -1):
        w.writerow([
            t.get("asset_code"), t.get("NUP"), t.get("asset_name"),
            STATUS_HENTI_GUNA.get(t.get("status"), t.get("status")),
            t.get("nomor_dokumen"), t.get("tanggal_dokumen"),
            t.get("alasan"), t.get("nomor_dokumen_kembali"),
            t.get("tanggal_dokumen_kembali"), t.get("created_by"),
            str(t.get("created_at") or "")[:10],
        ])
    return HttpResponse(
        content=buf.getvalue().encode("utf-8-sig"), media_type="text/csv",
        headers={"Content-Disposition":
                 'attachment; filename="register_henti_guna.csv"'})


@penggunaan_router.get("/penggunaan/pemegang/daftar-pdf")
async def daftar_pemegang_pdf(
    nama: str = Query(..., min_length=1),
    nip: str = "",
    _user: dict = Depends(require_user),
):
    """Daftar Barang yang Digunakan per pemegang (PDF lampiran BAST).

    Dokumen pendamping tertib administrasi penggunaan (PMK 40/2024):
    identitas pemegang + tabel aset yang dipegangnya + tanda tangan
    pemegang dan KPB. Data murni dari modul inventarisasi.
    """
    from io import BytesIO

    from fastapi.responses import StreamingResponse
    from reportlab.lib.units import mm as rl_mm
    from reportlab.platypus import Paragraph, Spacer, Table

    from kodefikasi_utils import kelompokkan_per_bidang
    from routes.reports import (
        _baris_sekat_bidang, _fit_col_widths, _gaya_sekat_bidang,
        _get_report_styles, _kop_surat_flowables, _page_footer_factory,
        _peta_subsub_kelompok, _peta_uraian_bidang, _sel_identitas_barang,
        _sel_uraian_barang, _signature_block, _std_doc, _std_table_style,
        _title_block,
    )

    key = (" ".join(nama.split()).lower(), nip.strip())
    # `bast_terakhir` DITAMBAHKAN — ia menyimpan JENIS BAST, dasar seluruh
    # pembagian tanggung jawab di bawah, dan sebelumnya tak pernah ikut
    # terbaca. Kelalaian semacam ini tak menimbulkan galat apa pun: query
    # tetap berhasil dan tabel tetap tercetak, hanya isinya yang kosong —
    # seluruh barang jatuh ke golongan "lain" seolah jenisnya tak dikenal.
    # Mencabutnya kembali menggugurkan empat uji render; pembacaan BARU yang
    # lupa diproyeksikan ditangkap penjaga struktural di
    # tests/unit/test_daftar_pemegang_golongan.py.
    proj = {**_PROJ, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
            "brand": 1, "model": 1, "serial_number": 1,
            "location": 1, "condition": 1, "bast_terakhir": 1}
    rows = []
    jabatan = ""
    melekat = ""
    nama_tampil = ""
    async for a in db.assets.find(
            await _query_aset_pemegang(_user), proj):
        if kunci_pemegang(a) != key:
            continue
        rows.append(a)
        if not jabatan:
            jabatan = str(a.get("pengguna_jabatan") or "").strip()
        if not melekat:
            melekat = str(a.get("pengguna_melekat_ke") or "").strip()
        if not nama_tampil:
            nama_tampil = " ".join(str(a.get("user") or "").split())
    nama_tampil = nama_tampil or " ".join(nama.split())
    if not rows:
        raise HTTPException(status_code=404,
                            detail="Pemegang tidak ditemukan / tanpa aset")
    await _lengkapi_bast_terkelola(rows, _user)
    # Urutan baris ditetapkan saat pengelompokan bidang di bawah (bidang →
    # kode barang → NUP terkecil), bukan menurut nama barang seperti dulu.
    # Kop per-satker (bukan report_settings global): dokumen resmi satker ini
    # harus berkop satker ini.
    from shared_utils import pengaturan_kop
    settings = await pengaturan_kop(kode_satker=kode_satker_user(_user))

    buffer = BytesIO()
    doc = _std_doc(buffer)
    st = _get_report_styles()
    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))
    elements.extend(_title_block("DAFTAR BARANG YANG DIGUNAKAN",
                                 subjudul="Lampiran BAST Penggunaan BMN (PMK 40/2024)"))
    from xml.sax.saxutils import escape as _esc
    identitas = f"Nama pemegang: <b>{_esc(nama_tampil)}</b>"
    if nip.strip():
        identitas += f" · {label_identitas_cetak(nip.strip())}: {_esc(nip.strip())}"
    if jabatan:
        identitas += f" · Jabatan: {_esc(jabatan)}"
    # Pemegang orang luar disebut bersama instansinya (PGW-09); internal tetap.
    if nip.strip():
        import direktori_pegawai as dp
        from functools import partial
        _unit = (await dp.unit_orang_luar_per_nip(
            [nip.strip()], partial(scope_query_field_satker, _user), database=db)
        ).get(nip.strip())
        if _unit:
            identitas += f" · Instansi: {_esc(_unit)}"
    if melekat:
        identitas += f" · Melekat ke: {_esc(melekat)}"
    elements.append(Paragraph(identitas, st['Meta']))
    # DIBAGI MENURUT BOBOT TANGGUNG JAWABNYA, bukan satu daftar datar.
    #
    # Permintaan pemilik: *"bedakan dan bagi terhadap barang BMN BAST yang
    # sudah disahkan dan diunggah buktinya ... dibagi per jenis BAST-nya."*
    # Alasannya kuat: dokumen ini diteken pemegang DAN KPB. Satu daftar datar
    # menyamakan barang yang melekat pada orangnya, barang unit yang ia jaga
    # sebagai perpanjangan tangan, dan barang yang belum berdasar apa pun —
    # sehingga orang meneken tanggung jawab yang bukan miliknya.
    from penggunaan_utils import kelompokkan_tanggung_jawab
    golongan = kelompokkan_tanggung_jawab(rows, nama_tampil)
    n_sah = sum(len(isi) for k, _j, _t, isi in golongan if k != "tanpa_bast")
    ringkas = (f"Barang Milik Negara sejumlah <b>{len(rows)}</b> unit berikut "
               f"berada dalam penggunaan pemegang tersebut")
    if n_sah != len(rows):
        # Angka yang membedakan dicetak SELALU bila berbeda — pembaca berhak
        # tahu berapa yang benar-benar berdasar BAST sah sebelum meneken.
        ringkas += (f", <b>{n_sah}</b> di antaranya berdasar BAST yang telah "
                    f"disahkan dan buktinya terunggah")
    ringkas += (". Barang wajib dipelihara serta dikembalikan dalam keadaan "
                "baik saat berakhirnya penggunaan, sesuai bobot tanggung "
                "jawab tiap golongan di bawah.")
    elements.append(Paragraph(ringkas, st['Meta']))
    elements.append(Spacer(1, 4 * rl_mm))

    # Tabel ringkas (selaras BAST): kolom Identitas (Sub-sub Kelompok · kode ·
    # NUP) + Uraian (Nama · Merk/Tipe/Spesifikasi) gabungan agar teks panjang lega.
    subsub = await _peta_subsub_kelompok([a.get("asset_code") for a in rows])
    from kodefikasi_utils import normalize_kode as _norm
    headers = ["No", "Identitas Barang\n(Sub-sub Kelompok · Kode · NUP)",
               "Uraian Barang\n(Nama · Merk/Tipe/Spesifikasi)",
               "Lokasi", "Kondisi", "BAST"]
    table_data = [[Paragraph(h, st['TableHeader']) for h in headers]]
    # Sekat pembagi per BIDANG kode barang + jumlah unit tiap kelompok; di
    # dalam kelompok barang terurut menurut kode barang lalu NUP TERKECIL —
    # sama persis dengan tabel Objek Serah Terima pada BAST agar lampiran dan
    # induknya terbaca sebagai satu dokumen.
    uraian_bidang = await _peta_uraian_bidang([a.get("asset_code") for a in rows])
    # Kolom BAST dilebarkan 30 → 78. Ia dulu hanya memuat "✓"/"—", tetapi
    # kini memuat NOMOR BAST — dan nomor seperti "BA-77/OIKN/2026" tak punya
    # spasi, jadi ia tak bisa dilipat: pada 30pt ia luber keluar sel dan
    # hilang dari cetakan tanpa satu pun galat. Lebar diambil dari kolom
    # Uraian dan Lokasi yang paling longgar. Kolom "No" ikut naik 20 → 22:
    # pada 20pt kata "No" pun terlipat jadi "N"/"o" di kepala tabel.
    lebar_kolom = _fit_col_widths([22, 138, 150, 60, 44, 97], doc.width)
    # Penomoran MENYAMBUNG lintas golongan: nomor pada lampiran ini dirujuk
    # dari BAST induk dan berita acara lain, jadi ia harus tetap 1..N untuk
    # seluruh barang yang dipegang — bukan mulai dari 1 lagi tiap golongan.
    i = 0
    for kunci, judul, keterangan, isi_gol in golongan:
        # `Heading` — gaya tebal milik reports.py sendiri. Versi pertama
        # menulis `st['SubHeading'] if ... else st['Meta']`: nama yang tak
        # pernah ada, jadi fallback-nya SELALU menang dan judul golongan
        # tercetak sekecil teks meta — tak terbaca sebagai pembatas apa pun.
        elements.append(Paragraph(f"{judul} — {len(isi_gol)} unit",
                                  st['Heading']))
        elements.append(Paragraph(keterangan, st['Meta']))
        elements.append(Spacer(1, 2 * rl_mm))

        table_data = [[Paragraph(h, st['TableHeader']) for h in headers]]
        baris_sekat = []
        for kode_bidang, isi in kelompokkan_per_bidang(isi_gol):
            baris_sekat.append(len(table_data))
            table_data.append(_baris_sekat_bidang(
                kode_bidang, uraian_bidang.get(kode_bidang, ""), len(isi),
                len(headers), st))
            for a in isi:
                i += 1
                table_data.append([
                    Paragraph(str(i), st['CellCenter']),
                    _sel_identitas_barang(
                        a, subsub.get(_norm(a.get("asset_code")), ""), st),
                    _sel_uraian_barang(a, st),
                    Paragraph(a.get("location") or "-", st['Cell']),
                    Paragraph(a.get("condition") or "-", st['CellCenter']),
                    # Nomor BAST lebih berguna daripada centang: pada golongan
                    # ber-BAST sah, centang selalu ✓ sehingga tak memberi tahu
                    # apa pun. Pembaca butuh TAHU BAST mana yang mendasarinya.
                    Paragraph(_sel_bast(a), st['CellCenter']),
                ])
        table = Table(table_data, colWidths=lebar_kolom, repeatRows=1)
        table.setStyle(_std_table_style(zebra=True,
                                        extra=_gaya_sekat_bidang(baris_sekat)))
        elements.append(table)
        elements.append(Spacer(1, 5 * rl_mm))

    elements.append(Spacer(1, 12 * rl_mm))
    from pegawai_utils import baris_identitas_ttd
    from shared_utils import status_kepegawaian_by_nip
    elements.extend(_signature_block([
        {'pre': [''], 'header': 'Pemegang Barang,',
         'nama': nama_tampil,
         # Label pintar (NIP/NRP); Non-ASN/NIK tidak dicetak (privasi)
         'after': baris_identitas_ttd(
             nip, await status_kepegawaian_by_nip(
                 nip, kode_satker=kode_satker_user(_user)))},
        await blok_ttd_kpb_titik(settings, kode_satker=kode_satker_user(_user)),   # KPB dari registry pejabat (temuan #26)
    ], doc.width))
    footer = _page_footer_factory("Daftar Barang yang Digunakan")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer,
                            onLaterPages=footer)
    buffer.seek(0)
    nama_file = nama_tampil.replace(" ", "_").replace("/", "-")
    return StreamingResponse(buffer, media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="Daftar_Barang_{nama_file}.pdf"'})


def _sel_bast(a: dict) -> str:
    """Isi kolom BAST: nomornya bila ada, "—" bila belum ber-BAST sah.

    Dulu kolom ini hanya "✓"/"—". Setelah tabel dibagi per golongan, seluruh
    baris pada golongan ber-BAST sah bernilai ✓ — kolom yang isinya selalu
    sama tidak memberi tahu apa pun. Nomor BAST menjawab pertanyaan yang
    sebenarnya: DASAR MANA yang membebankan barang ini.
    """
    from xml.sax.saxutils import escape as _e
    from penggunaan_utils import bast_sah
    if not bast_sah(a):
        return "—"
    nomor = str(((a or {}).get("bast_terakhir") or {}).get("nomor") or "").strip()
    return _e(nomor) if nomor else "✓"


class BarangMasukIn(BaseModel):
    """Barang alih status ARAH MASUK — belum ada di db.assets penerima."""
    asset_code: str = ""
    nup: str = ""
    asset_name: str = ""
    kategori: str = ""
    nilai: float = Field(default=0, ge=0)

    @field_validator("nilai")
    @classmethod
    def _terhingga(cls, v: float) -> float:
        # Token JSON Infinity LOLOS ge=0 (inf >= 0 True) lalu meledakkan
        # str(int(nilai)) saat barang dibukukan di status terminal.
        if not math.isfinite(v):
            raise ValueError("nilai harus angka terhingga")
        return v


class ProsesIn(BaseModel):
    jenis_proses: str
    arah: str
    pihak_asal: str = Field(min_length=1)
    pihak_tujuan: str = Field(min_length=1)
    # Tautan opsional ke direktori instansi luar (PGW-11); teks pihak tetap
    # disimpan apa adanya.
    pihak_asal_instansi_id: str = ""
    pihak_tujuan_instansi_id: str = ""
    # Opsional untuk alih status arah masuk (barang belum tercatat —
    # pakai barang_masuk); kasus lain divalidasi wajib di utils.
    asset_ids: list[str] = Field(default_factory=list, max_length=100)
    barang_masuk: list[BarangMasukIn] = Field(default_factory=list,
                                              max_length=100)
    nomor_permohonan: str = ""
    tanggal_permohonan: str = ""
    tanggal_mulai: str = ""            # wajib utk penggunaan sementara
    tanggal_berakhir: str = ""
    keterangan: str = ""


class TransisiProsesIn(BaseModel):
    status: str
    catatan: str = ""
    nomor_dokumen: str = ""            # dokumen tahap ini (persetujuan/BAST/SK)
    tanggal_dokumen: str = ""


# Peta status tujuan → field dokumen yang diisi saat transisi.
_DOK_PROSES = {
    "disetujui": ("nomor_persetujuan", "tanggal_persetujuan"),
    "ditolak": ("nomor_penolakan", "tanggal_penolakan"),
    "bast_selesai": ("nomor_bast", "tanggal_bast"),
    "dihapus_dibukukan": ("nomor_sk_penghapusan", "tanggal_sk_penghapusan"),
    "berjalan": ("nomor_perjanjian", "tanggal_perjanjian"),
}


@penggunaan_router.get("/penggunaan/proses")
async def list_proses(_user: dict = Depends(require_user)):
    """Tiket proses alih status & penggunaan sementara + ringkasan."""
    items = [t async for t in db.penggunaan_proses.find(scope_query_field_satker(_user), {"_id": 0})
             .sort("updated_at", -1).limit(500)]
    today_iso = datetime.now(timezone.utc).date().isoformat()
    for t in items:
        t["info"] = info_proses_sementara(t, today_iso)
    return {"items": items,
            "ringkasan": rekap_proses_penggunaan(items, today_iso),
            "label_jenis": JENIS_PROSES_PENGGUNAAN,
            "label_arah": ARAH_PROSES,
            "label_status": STATUS_PROSES,
            "transisi": {j: {k: sorted(v) for k, v in peta.items()}
                         for j, peta in TRANSISI_PROSES.items()},
            "catatan": (
                "Register proses pendamping (PMK 40/2024, pustaka §14 butir "
                "22) — pengajuan resmi via SIMAN/DJKN; tenggat BAST/"
                "penghapusan hanya pengingat internal; SK final dicatat di "
                "register SK PSP.")}


@penggunaan_router.get("/penggunaan/proses/export")
async def export_proses(_user: dict = Depends(require_user)):
    """Ekspor CSV register proses penggunaan — flatten per aset (pola #158)."""
    import csv as csv_module
    import io

    from fastapi.responses import Response as HttpResponse

    today_iso = datetime.now(timezone.utc).date().isoformat()
    items = [t async for t in db.penggunaan_proses.find(scope_query_field_satker(_user), {"_id": 0})
             .sort("updated_at", -1)]
    buf = io.StringIO()
    w = csv_module.writer(buf)
    for row in baris_csv_proses(items, today_iso):
        w.writerow(row)
    return HttpResponse(
        content=buf.getvalue().encode("utf-8-sig"), media_type="text/csv",
        headers={"Content-Disposition":
                 'attachment; filename="register_proses_penggunaan.csv"'})


async def _tautan_pihak_proses(data: dict) -> tuple:
    """(field tautan pihak asal & tujuan, peringatan lunak) — PGW-11.

    Skema hanya diperiksa untuk pihak PENERIMA penguasaan BMN satker ini,
    yaitu pihak tujuan pada arah keluar; pada arah masuk satker sendiri yang
    menerima. Hasilnya peringatan — keputusan sahnya tetap pada persetujuan
    Pengelola Barang."""
    import kebijakan_penerima as kp
    import tautan_instansi as ti
    asal, ins_asal = await ti.tautkan(db, data, "pihak_asal", "Pihak asal")
    tujuan, ins_tujuan = await ti.tautkan(db, data, "pihak_tujuan", "Pihak tujuan")
    peringatan = []
    if ins_tujuan and data.get("arah") == "keluar":
        peringatan += kp.periksa_skema(
            kp.SKEMA_DARI_PROSES.get(str(data.get("jenis_proses") or "")),
            ins_tujuan.get("jenis"), sebutan="pihak")
    peringatan += ti.peringatan_nonaktif(ins_asal, "Pihak asal")
    peringatan += ti.peringatan_nonaktif(ins_tujuan, "Pihak tujuan")
    return {**asal, **tujuan}, peringatan


@penggunaan_router.post("/penggunaan/proses")
async def buat_proses(payload: ProsesIn, user: dict = Depends(require_writer)):
    """Buka tiket proses baru (status awal draf; aset multi ber-snapshot)."""
    data = payload.model_dump()
    errors = validate_proses_penggunaan(data)
    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))
    from shared_utils import kode_satker_efektif_dari_aset, pastikan_akses_aset
    masuk_manual = (data["jenis_proses"] == "alih_status"
                    and data["arah"] == "masuk")
    aset_rows = []
    if masuk_manual:
        # Barang datang dari Pengguna Barang lain — belum ada di db.assets;
        # snapshot dari input manual dengan asset_id KOSONG (diisi saat
        # terminal dihapus_dibukukan membukukan aset baru + jurnal 102).
        for b in data.get("barang_masuk") or []:
            aset_rows.append({
                "asset_id": "",
                "asset_code": str(b.get("asset_code") or "").strip(),
                "NUP": str(b.get("nup") or "").strip(),
                "asset_name": str(b.get("asset_name") or "").strip(),
                "kategori": str(b.get("kategori") or "").strip(),
                "nilai": float(b.get("nilai") or 0)})
    else:
        if data["jenis_proses"] == "alih_status" and data["arah"] == "keluar":
            from shared_utils import pastikan_tidak_dimanfaatkan, pastikan_tidak_dipinjam
            await pastikan_tidak_dipinjam(data["asset_ids"], "dialihstatuskan")
            await pastikan_tidak_dimanfaatkan(data["asset_ids"], "dialihstatuskan")
        for aid in dict.fromkeys(data["asset_ids"]):
            a = await db.assets.find_one(
                {"id": aid},
                {"_id": 0, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
                 "activity_id": 1})
            if not a:
                raise HTTPException(status_code=404,
                                    detail=f"Aset {aid} tidak ditemukan")
            # Isolasi satker (REVIEW-9 R8): tanpa guard ini satker lain dapat
            # membuka tiket atas aset kita, lalu transisi terminalnya menandai
            # aset kita KELUAR pembukuan (proyeksi dihapus=True + jurnal 302).
            await pastikan_akses_aset(user, a)
            aset_rows.append({"asset_id": a["id"], "asset_code": a.get("asset_code"),
                              "NUP": a.get("NUP"), "asset_name": a.get("asset_name")})
    tautan, peringatan_kebijakan = await _tautan_pihak_proses(data)
    now = datetime.now(timezone.utc).isoformat()
    record = {
        "id": str(uuid.uuid4()),
        "kode_satker": (kode_satker_user(user) if masuk_manual
                        else await kode_satker_efektif_dari_aset(
                            user, data["asset_ids"])),
        "jenis_proses": data["jenis_proses"],
        "arah": data["arah"],
        "pihak_asal": data["pihak_asal"].strip(),
        "pihak_tujuan": data["pihak_tujuan"].strip(),
        **tautan,
        "aset": aset_rows,
        "status": "draf",
        "nomor_permohonan": str(data.get("nomor_permohonan") or "").strip(),
        "tanggal_permohonan": str(data.get("tanggal_permohonan") or "").strip()[:10],
        "tanggal_mulai": str(data.get("tanggal_mulai") or "").strip()[:10],
        "tanggal_berakhir": str(data.get("tanggal_berakhir") or "").strip()[:10],
        "keterangan": str(data.get("keterangan") or "").strip(),
        "riwayat": [{"status": "draf", "tanggal": now,
                     "oleh": user.get("username"), "catatan": ""}],
        "created_by": user.get("username"),
        "created_at": now,
        "updated_at": now,
    }
    await db.penggunaan_proses.insert_one({**record})
    return {**record, "peringatan_kebijakan": peringatan_kebijakan}


@penggunaan_router.post("/penggunaan/proses/{tiket_id}/status")
async def transisi_proses(tiket_id: str, payload: TransisiProsesIn,
                          user: dict = Depends(require_admin)):
    """Pindahkan status tiket (admin — status terminal memproyeksikan aset
    KELUAR pembukuan satker; selaras transisi PSP & idle yang admin-only)."""
    t = await db.penggunaan_proses.find_one({"id": tiket_id}, {"_id": 0})
    if not t:
        raise HTTPException(status_code=404, detail="Tiket tidak ditemukan")
    await pastikan_akses_dok_satker(user, t)  # isolasi satker
    ke = payload.status
    errors = validate_transisi_proses(t, ke)
    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))
    now = datetime.now(timezone.utc).isoformat()
    set_fields = {"status": ke, "updated_at": now}
    if ke in _DOK_PROSES:
        f_nomor, f_tanggal = _DOK_PROSES[ke]
        if str(payload.nomor_dokumen or "").strip():
            set_fields[f_nomor] = payload.nomor_dokumen.strip()
        if str(payload.tanggal_dokumen or "").strip():
            set_fields[f_tanggal] = payload.tanggal_dokumen.strip()[:10]
    entri = {"status": ke, "tanggal": now, "oleh": user.get("username"),
             "catatan": str(payload.catatan or "").strip()}
    res = await db.penggunaan_proses.find_one_and_update(
        {"id": tiket_id, "status": t["status"]},
        {"$set": set_fields, "$push": {"riwayat": entri}},
        projection={"_id": 0},
    )
    if not res:
        raise HTTPException(
            status_code=409,
            detail="Status tiket berubah di perangkat lain — muat ulang")
    res.update(set_fields)
    # Terminal alih status ARAH KELUAR: aset beralih ke Pengguna Barang lain &
    # dibukukan di sana → keluar pembukuan satker (proyeksi master, temuan
    # review #1 — pola penghapusan #234). Arah masuk TIDAK diproyeksikan.
    proj = build_asset_alih_keluar_projection(res, now)
    if proj:
        terproyeksi = await _proyeksi_terminal_ke_aset(
            proj, [r.get("asset_id") for r in (res.get("aset") or [])],
            user.get("username"), "alih_status_keluar")
        # Jurnal Buku Barang (G7, REVIEW-9 R3): alih status KELUAR terminal →
        # 302 Transfer Keluar HANYA untuk aset yang benar-benar terproyeksi —
        # aset yang sudah keluar buku lewat jalur lain (SK penghapusan 301 /
        # tiket idle) tidak dijurnal KURANG dua kali.
        from pembukuan_utils import nilai_buku_aset
        from shared_utils import catat_mutasi_bmn, kode_keluar_aset
        for aid in terproyeksi:
            aset = await db.assets.find_one(
                {"id": aid},
                {"_id": 0, "asset_code": 1, "NUP": 1, "purchase_price": 1,
                 "nilai_wajar_terakhir": 1})
            await catat_mutasi_bmn({
                "asset_id": aid,
                "kode_transaksi": await kode_keluar_aset(aid, "302"),
                "kode_barang": str((aset or {}).get("asset_code") or ""),
                "nup": str((aset or {}).get("NUP") or ""),
                "tanggal_buku": (str(res.get("tanggal_sk_penghapusan") or "")
                                 .strip()[:10] or now[:10]),
                "jumlah": 1,
                "nilai": nilai_buku_aset(aset or {}),
                "sumber_modul": "penggunaan", "ref_id": res.get("id"),
                "keterangan": (f"Alih status penggunaan ke {res.get('pihak_tujuan') or '-'}"
                               f" — SK {res.get('nomor_sk_penghapusan') or '-'}"),
                "oleh": user.get("username", "system")})
    # Terminal alih status ARAH MASUK (ASET-TRANSFER-MASUK): barang dari
    # Pengguna Barang lain DIBUKUKAN sebagai aset baru + jurnal 102
    # Transfer Masuk — kebalikan blok keluar di atas; selama ini sisi
    # penerimaan tidak berefek data sama sekali.
    if (res.get("jenis_proses") == "alih_status" and res.get("arah") == "masuk"
            and res.get("status") == "dihapus_dibukukan"):
        from pembukuan_utils import parse_harga
        from shared_utils import catat_mutasi_bmn
        baris_aset = list(res.get("aset") or [])
        ada_baru = False
        for i, b in enumerate(baris_aset):
            if str(b.get("asset_id") or "").strip():
                continue  # sudah pernah dibukukan (retry aman)
            doc = build_asset_transfer_masuk(res, b, now, str(uuid.uuid4()))
            await db.assets.insert_one({**doc})
            baris_aset[i] = {**b, "asset_id": doc["id"]}
            ada_baru = True
            await catat_mutasi_bmn({
                "asset_id": doc["id"], "kode_transaksi": "102",
                "kode_barang": doc["asset_code"], "nup": doc["NUP"],
                "tanggal_buku": (str(res.get("tanggal_sk_penghapusan") or "")
                                 .strip()[:10] or now[:10]),
                "jumlah": 1,
                "nilai": parse_harga(doc.get("purchase_price")),
                "sumber_modul": "penggunaan", "ref_id": res.get("id"),
                "kode_satker": res.get("kode_satker", ""),
                "keterangan": (f"Transfer masuk dari {res.get('pihak_asal') or '-'}"
                               f" — BAST {res.get('nomor_bast') or '-'}"),
                "oleh": user.get("username", "system")})
            await log_audit(
                "penggunaan_transfer_masuk", "", doc["id"],
                username=user.get("username", "system"),
                detail=(f"Bukukan {doc['asset_name']} ({doc['asset_code']}) "
                        f"dari {res.get('pihak_asal') or '-'}"),
                kode_satker=str(res.get("kode_satker") or ""))
        if ada_baru:
            await db.penggunaan_proses.update_one(
                {"id": tiket_id},
                {"$set": {"aset": baris_aset, "updated_at": now}})
            res["aset"] = baris_aset
    return res


@penggunaan_router.delete("/penggunaan/proses/{tiket_id}")
async def hapus_proses(tiket_id: str, _admin: dict = Depends(require_admin)):
    """Hapus satu tiket proses (admin). Tiket terminal `dihapus_dibukukan`
    TIDAK boleh dihapus — jurnal 302 & tombstone aset sudah terbit; hapus-
    lalu-buat-ulang akan menggandakan mutasi KURANG di Buku Barang."""
    terminal = await db.penggunaan_proses.find_one(
        scope_query_field_satker(
            _admin, {"id": tiket_id, "status": "dihapus_dibukukan"}),
        {"_id": 1})
    if terminal:
        raise HTTPException(
            status_code=409,
            detail="Tiket sudah terminal (aset keluar pembukuan & berjurnal) "
                   "— tidak dapat dihapus.")
    res = await db.penggunaan_proses.delete_one(
        scope_query_field_satker(_admin, {"id": tiket_id}))
    if not res.deleted_count:
        raise HTTPException(status_code=404, detail="Tiket tidak ditemukan")
    return {"ok": True}


# ============================================================================
# ASET-DOK-2: dokumen resmi register idle & proses penggunaan — dua register
# berjurnal (401/302) yang surat usulannya selama ini dokumen eksternal
# bernomor teks bebas (temuan audit permohonan aset).
# ============================================================================


@penggunaan_router.get("/penggunaan/idle/surat-usulan-pdf")
async def surat_usulan_idle(ids: str = "", booking: int = 0,
                            _user: dict = Depends(require_user)):
    """Surat Usulan Penyerahan BMN Idle kepada Pengelola (PMK 120/2024) —
    gabungan tiket berstatus klarifikasi/usul_serah. `ids` menyaring ke
    tiket TERPILIH (id status lain diabaikan — pola nota dinas penghapusan);
    `booking=1` membooking nomor Persuratan untuk cetakan ini, dan nomor itu
    pula yang diisikan sebagai `nomor_usulan` saat transisi usul_serah.
    """
    from io import BytesIO

    from fastapi.responses import StreamingResponse
    from reportlab.lib.units import mm as rl_mm
    from reportlab.platypus import Paragraph, Spacer, Table

    from pembukuan_utils import parse_harga
    from routes.reports import (
        _fit_col_widths, _fmt_tanggal_id, _get_report_styles,
        _kop_surat_flowables, _page_footer_factory, _signature_block,
        _std_doc, _std_table_style, _title_block,
    )
    from shared_utils import (blok_ttd_kpb, pengaturan_kop,
                              scope_query_field_satker)

    q = scope_query_field_satker(
        _user, {"status": {"$in": ["klarifikasi", "usul_serah"]}})
    rows = await (db.bmn_idle.find(q, {"_id": 0})
                  .sort("created_at", 1).to_list(500))
    terpilih = {x for x in (s.strip() for s in ids.split(",")) if x}
    if terpilih:
        rows = [r for r in rows if r.get("id") in terpilih]

    harga = {}
    aids = [r.get("asset_id") for r in rows if r.get("asset_id")]
    if aids:
        async for a in db.assets.find({"id": {"$in": aids}},
                                      {"_id": 0, "id": 1, "purchase_price": 1}):
            harga[a["id"]] = parse_harga(a.get("purchase_price"))

    now = datetime.now(timezone.utc).isoformat()
    ks = kode_satker_user(_user)
    nomor = ""
    if booking and rows:
        try:
            from routes.persuratan import booking_nomor_otomatis
            nomor, _sid = await booking_nomor_otomatis(
                _user, now[:10],
                perihal=f"Usulan Penyerahan BMN Idle ({len(rows)} unit)",
                tujuan="Pengelola Barang",
                keterangan="booking otomatis dari surat usulan BMN idle",
                kode_satker=ks,
                jenis_naskah="Surat Usulan", referensi="USULAN-BMN-IDLE")
        except Exception:
            nomor = ""

    settings = await pengaturan_kop(kode_satker=ks)
    buffer = BytesIO()
    doc = _std_doc(buffer)
    st = _get_report_styles()
    el = []
    el.extend(_kop_surat_flowables(settings, doc.width))
    el.extend(_title_block("SURAT USULAN\nPENYERAHAN BMN IDLE",
                           nomor=nomor or "......./......./........"))
    total = sum(harga.get(r.get("asset_id"), 0) for r in rows)
    pengantar = (
        f"Bersama ini diusulkan penyerahan {len(rows)} unit Barang Milik "
        f"Negara yang tidak digunakan (idle) kepada Pengelola Barang dengan "
        f"total nilai perolehan Rp{int(total):,} ".replace(",", ".")
        + "sebagaimana daftar berikut, sesuai PMK 120/PMK.06/2024.")
    if terpilih:
        pengantar += (" Daftar ini memuat tiket yang DIPILIH untuk diusulkan; "
                      "tiket lain sengaja tidak disertakan.")
    el.append(Paragraph(pengantar, st['Body']))
    el.append(Spacer(1, 4 * rl_mm))
    if not rows:
        el.append(Paragraph(
            "Tidak ada tiket BMN idle berstatus klarifikasi/usul serah.",
            st['Cell']))
    else:
        headers = ["No", "Kode Barang / NUP", "Nama Barang", "Alasan Idle",
                   "Status", "Nilai Perolehan (Rp)"]
        widths = [24, 106, 150, 90, 60, 86]
        table_data = [[Paragraph(h, st['TableHeader']) for h in headers]]
        for i, r in enumerate(rows):
            table_data.append([
                Paragraph(str(i + 1), st['Cell']),
                Paragraph(f"{r.get('asset_code') or '-'} / {r.get('NUP') or '-'}",
                          st['Cell']),
                Paragraph(str(r.get("asset_name") or "-"), st['Cell']),
                Paragraph(str(r.get("alasan") or "-"), st['Cell']),
                Paragraph(str(STATUS_IDLE.get(r.get("status"), r.get("status"))),
                          st['Cell']),
                Paragraph(f"{int(harga.get(r.get('asset_id'), 0)):,}".replace(",", "."),
                          st['Cell']),
            ])
        table_data.append([
            Paragraph("", st['Cell']), Paragraph("", st['Cell']),
            Paragraph("<b>TOTAL</b>", st['Cell']), Paragraph("", st['Cell']),
            Paragraph("", st['Cell']),
            Paragraph(f"<b>{int(total):,}</b>".replace(",", "."), st['Cell'])])
        tabel = Table(table_data, colWidths=_fit_col_widths(widths, doc.width),
                      repeatRows=1)
        tabel.setStyle(_std_table_style(zebra=True))
        el.append(tabel)
    el.append(Paragraph(f"Tanggal data: {_fmt_tanggal_id(now[:10])}", st['Meta']))
    el.append(Spacer(1, 12 * rl_mm))
    kpb = await blok_ttd_kpb(settings, per_iso=now[:10], kode_satker=ks)
    el.extend(_signature_block([kpb], doc.width))
    footer = _page_footer_factory("Surat Usulan Penyerahan BMN Idle")
    await asyncio.to_thread(doc.build, el, onFirstPage=footer,
                            onLaterPages=footer)
    buffer.seek(0)
    return StreamingResponse(
        buffer, media_type="application/pdf",
        headers={"Content-Disposition":
                 'attachment; filename="Surat_Usulan_BMN_Idle.pdf"'})


@penggunaan_router.get("/penggunaan/proses/{tiket_id}/surat-permohonan-pdf")
async def surat_permohonan_proses(tiket_id: str,
                                  _user: dict = Depends(require_user)):
    """Surat Permohonan proses penggunaan per TIKET (alih status/penggunaan
    sementara/dioperasikan pihak lain/penggunaan bersama) — nomor dibooking
    otomatis SEKALI lalu disimpan di tiket (`nomor_surat_permohonan`); unduh
    ulang memakai nomor yang sama (pola nota dinas pemindahtanganan).
    """
    from io import BytesIO

    from fastapi.responses import StreamingResponse
    from reportlab.lib.units import mm as rl_mm
    from reportlab.platypus import Paragraph, Spacer, Table

    from pembukuan_utils import parse_harga
    from routes.reports import (
        _fit_col_widths, _fmt_tanggal_id, _get_report_styles, _identity_table,
        _kop_surat_flowables, _page_footer_factory, _signature_block,
        _std_doc, _std_table_style, _title_block,
    )
    from shared_utils import blok_ttd_kpb, pengaturan_kop

    t = await db.penggunaan_proses.find_one({"id": tiket_id}, {"_id": 0})
    if not t:
        raise HTTPException(status_code=404, detail="Tiket tidak ditemukan")
    await pastikan_akses_dok_satker(_user, t)

    now = datetime.now(timezone.utc).isoformat()
    nomor = str(t.get("nomor_surat_permohonan") or "")
    label_jenis = JENIS_PROSES_PENGGUNAAN.get(t.get("jenis_proses"),
                                              t.get("jenis_proses"))
    if not nomor:
        try:
            from routes.persuratan import booking_nomor_otomatis
            nomor, surat_id = await booking_nomor_otomatis(
                _user, now[:10],
                perihal=f"Permohonan {label_jenis} BMN — {t.get('pihak_tujuan') or '-'}",
                tujuan=str(t.get("pihak_tujuan") or "Pengelola Barang"),
                keterangan="booking otomatis dari surat permohonan proses penggunaan",
                kode_satker=str(t.get("kode_satker") or ""),
                jenis_naskah="Surat Permohonan", referensi="PROSES-PENGGUNAAN")
            await db.penggunaan_proses.update_one(
                {"id": tiket_id},
                {"$set": {"nomor_surat_permohonan": nomor,
                          "surat_id_permohonan": surat_id, "updated_at": now}})
        except Exception:
            nomor = ""

    harga = {}
    aids = [a.get("asset_id") for a in t.get("aset") or []]
    if aids:
        async for a in db.assets.find({"id": {"$in": aids}},
                                      {"_id": 0, "id": 1, "purchase_price": 1}):
            harga[a["id"]] = parse_harga(a.get("purchase_price"))
    total = sum(harga.values())

    settings = await pengaturan_kop(kode_satker=t.get("kode_satker") or "")
    buffer = BytesIO()
    doc = _std_doc(buffer)
    st = _get_report_styles()
    el = []
    el.extend(_kop_surat_flowables(settings, doc.width))
    el.extend(_title_block(
        f"SURAT PERMOHONAN\n{str(label_jenis).upper()} BMN",
        nomor=nomor or "......./......./........"))
    baris = [
        ("Jenis Proses", str(label_jenis)),
        ("Arah", str(ARAH_PROSES.get(t.get("arah"), t.get("arah") or "-"))),
        ("Pihak Asal", str(t.get("pihak_asal") or "-")),
        ("Pihak Tujuan", str(t.get("pihak_tujuan") or "-")),
    ]
    if t.get("tanggal_mulai") or t.get("tanggal_berakhir"):
        baris.append(("Jangka Waktu",
                      f"{_fmt_tanggal_id(t.get('tanggal_mulai')) or '-'} s.d. "
                      f"{_fmt_tanggal_id(t.get('tanggal_berakhir')) or '-'}"))
    baris.append(("Jumlah Aset", f"{len(t.get('aset') or [])} unit — total "
                  + f"Rp{int(total):,}".replace(",", ".")))
    if str(t.get("keterangan") or "").strip():
        baris.append(("Keterangan", str(t.get("keterangan"))))
    el.append(_identity_table(baris))
    el.append(Spacer(1, 4 * rl_mm))
    headers = ["No", "Kode Barang / NUP", "Nama Barang", "Nilai Perolehan (Rp)"]
    widths = [26, 130, 220, 96]
    table_data = [[Paragraph(h, st['TableHeader']) for h in headers]]
    for i, a in enumerate(t.get("aset") or []):
        table_data.append([
            Paragraph(str(i + 1), st['Cell']),
            Paragraph(f"{a.get('asset_code') or '-'} / {a.get('NUP') or '-'}",
                      st['Cell']),
            Paragraph(str(a.get("asset_name") or "-"), st['Cell']),
            Paragraph(f"{int(harga.get(a.get('asset_id'), 0)):,}".replace(",", "."),
                      st['Cell']),
        ])
    tabel = Table(table_data, colWidths=_fit_col_widths(widths, doc.width),
                  repeatRows=1)
    tabel.setStyle(_std_table_style(zebra=True))
    el.append(tabel)
    el.append(Spacer(1, 12 * rl_mm))
    kpb = await blok_ttd_kpb(settings, per_iso=now[:10],
                             kode_satker=t.get("kode_satker") or "")
    el.extend(_signature_block([kpb], doc.width))
    footer = _page_footer_factory("Surat Permohonan Proses Penggunaan")
    await asyncio.to_thread(doc.build, el, onFirstPage=footer,
                            onLaterPages=footer)
    buffer.seek(0)
    return StreamingResponse(
        buffer, media_type="application/pdf",
        headers={"Content-Disposition":
                 f'attachment; filename="Surat_Permohonan_{tiket_id[:8]}.pdf"'})
