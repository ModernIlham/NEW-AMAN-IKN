"""Logika murni PERSEDIAAN (modul Penatausahaan › Inventarisasi Persediaan).

Dasar: docs/PUSTAKA-REGULASI-BMN.md §3 — pencatatan PERPETUAL + penilaian
FIFO per layer (kebijakan akuntansi pemerintah pusat sejak TA 2021, pola
SAKTI), dan referensi teknis modul persediaan KERJA-BARENG.

Ketentuan kode barang persediaan:
- WAJIB berawalan '1' (golongan Persediaan — digit pertama kodefikasi).
- Panjang penuh 16 digit: 10 digit kodefikasi (sampai sub-sub kelompok)
  + 6 digit nomor urut barang. Input 10 digit → 6 digit terakhir
  di-generate otomatis (increment dari yang terbesar se-prefix).

Berisi fungsi murni saja (tanpa Mongo/IO) — route memakai fungsi ini.
"""
from datetime import datetime, timedelta, timezone

# Zona waktu operasional aplikasi (WIB, UTC+7) — timestamp DISIMPAN tetap UTC;
# WIB hanya untuk derivasi TANGGAL (filter/label) agar transaksi pagi/dini hari
# tidak tercatat pada tanggal sebelumnya (temuan review #25/#44).
WIB = timezone(timedelta(hours=7))


def tanggal_wib(ts_iso):
    """Tanggal lokal WIB 'YYYY-MM-DD' dari timestamp ISO. Naive dianggap UTC;
    string tak baku → fallback potong 10 karakter; kosong → ''. MURNI."""
    s = str(ts_iso or "").strip()
    if not s:
        return ""
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return s[:10]
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(WIB).date().isoformat()


def today_wib():
    """Tanggal HARI INI menurut WIB (untuk label laporan & batas 'hari ini')."""
    return datetime.now(timezone.utc).astimezone(WIB).date().isoformat()


KODE_PENUH_LEN = 16
KODE_PREFIX_LEN = 10
SUFFIX_LEN = KODE_PENUH_LEN - KODE_PREFIX_LEN

SATUAN_BAKU = (
    "Buah", "Unit", "Set", "Paket", "Lembar", "Rim", "Box", "Botol",
    "Liter", "Kilogram", "Meter", "Roll", "Lusin", "Tube", "Eksemplar",
)


def validate_kode_persediaan(kode: str):
    """(ok, err) — kode persediaan harus angka, berawalan '1', 10/16 digit."""
    s = str(kode or "").strip()
    if not s:
        return False, "Kode barang kosong"
    if not s.isdigit():
        return False, f"Kode '{s}' harus angka semua"
    if s[0] != "1":
        return False, "Kode barang persediaan harus berawalan '1' (golongan Persediaan)"
    if len(s) not in (KODE_PREFIX_LEN, KODE_PENUH_LEN):
        return False, (f"Panjang kode harus {KODE_PREFIX_LEN} digit (nomor urut dibuat "
                       f"otomatis) atau {KODE_PENUH_LEN} digit penuh")
    return True, ""


def next_kode_penuh(prefix10: str, kode_max_seprefix: str | None):
    """Kode 16 digit berikutnya untuk prefix 10 digit.

    kode_max_seprefix: kode 16 digit TERBESAR yang sudah ada dengan prefix
    sama (None bila belum ada). Suffix mentok 999999 → ValueError (pemanggil
    mengubah jadi HTTP 409).
    """
    if not kode_max_seprefix or len(kode_max_seprefix) != KODE_PENUH_LEN:
        return f"{prefix10}{1:0{SUFFIX_LEN}d}"
    try:
        seq = int(kode_max_seprefix[-SUFFIX_LEN:]) + 1
    except ValueError:
        return f"{prefix10}{1:0{SUFFIX_LEN}d}"
    if seq > 10 ** SUFFIX_LEN - 1:
        raise ValueError(f"Nomor urut untuk prefix {prefix10} sudah penuh")
    return f"{prefix10}{seq:0{SUFFIX_LEN}d}"


def next_nup(nup_max: str | None):
    """NUP berikutnya (angka string, mulai '1'); toleran nilai lama kotor."""
    try:
        return str(int(str(nup_max).strip()) + 1)
    except (ValueError, TypeError, AttributeError):
        return "1"


def stok_dari_batches(batches) -> int:
    """Stok = jumlah qty seluruh layer FIFO — satu-satunya sumber kebenaran.

    Field `stok` di master hanyalah cache dari nilai ini; setiap tulis
    transaksi wajib menyetel keduanya konsisten.
    """
    total = 0
    for b in batches or []:
        try:
            q = int(b.get("qty", 0) or 0)
        except (ValueError, TypeError):
            q = 0
        total += max(0, q)
    return total


def nilai_persediaan_dari_batches(batches) -> float:
    """Nilai persediaan = Σ (qty × harga layer) — penilaian FIFO per layer."""
    total = 0.0
    for b in batches or []:
        try:
            q = int(b.get("qty", 0) or 0)
            h = float(b.get("harga", 0) or 0)
        except (ValueError, TypeError):
            continue
        if q > 0 and h == h and h not in (float("inf"), float("-inf")):
            total += q * h
    return total


# ── Transaksi persediaan — kunci internal → (uraian, kode SAKTI) ───────
# Diturunkan dari registry 45 kode `persediaan_transaksi_ref` (satu sumber
# kebenaran). Kode warisan lama yang salah makna (M06/M07/M99/K06/K07)
# sudah dikoreksi di sana; kunci `jenis` tetap stabil sehingga baris jurnal
# lama tetap terbaca. Urutan = urutan dropdown (yang lazim di atas).
from persediaan_transaksi_ref import (  # noqa: E402
    JENIS_KE_KODE, KODE_TRANSAKSI_PERSEDIAAN,
)

_URUTAN_MASUK = [
    "saldo_awal", "pembelian", "transfer_masuk", "transfer_masuk_online",
    "hibah_masuk", "hibah_masuk_blu", "rampasan", "perolehan_lainnya",
    "internal_transfer_masuk", "transfer_masuk_likuidasi",
    "dalam_proses_masuk", "non_aktif_uapkpb_masuk",
    "reklasifikasi_masuk", "reklasifikasi_dari_aset",
    "koreksi_kuantitas_tambah", "koreksi_penyesuaian_tambah",
    "koreksi_hasil_migrasi", "koreksi_transfer_keluar_online",
    "koreksi_tambah_fifo_hst", "batal_catat_tak_dikuasai",
]

_URUTAN_KELUAR = [
    "habis_pakai", "transfer_keluar", "transfer_keluar_online",
    "hibah_keluar", "usang", "rusak", "penghapusan_lainnya",
    "internal_transfer_keluar", "transfer_keluar_likuidasi",
    "dalam_proses_keluar", "non_aktif_uapkpb_keluar",
    "reklasifikasi_keluar", "reklasifikasi_ke_aset",
    "koreksi_kuantitas_kurang", "koreksi_penyesuaian_kurang",
    "koreksi_kurang_fifo_hst", "catat_tak_dikuasai",
]


def _peta_jenis(kunci_terurut, arah_wajib):
    peta = {}
    for k in kunci_terurut:
        kode = JENIS_KE_KODE[k]
        uraian, arah, _kelompok = KODE_TRANSAKSI_PERSEDIAAN[kode]
        if arah != arah_wajib:  # pagar anti-salah-daftar saat registry berubah
            raise ValueError(f"jenis {k} ({kode}) bukan arah {arah_wajib}")
        peta[k] = (uraian, kode)
    return peta


JENIS_MASUK = _peta_jenis(_URUTAN_MASUK, "masuk")
JENIS_KELUAR = _peta_jenis(_URUTAN_KELUAR, "keluar")


def validate_transaksi_keluar(jenis: str, jumlah, stok_tersedia: int):
    """(ok, err) — jenis dikenal, jumlah bulat > 0 dan <= stok tersedia."""
    if jenis not in JENIS_KELUAR:
        valid = ", ".join(JENIS_KELUAR)
        return False, f"Jenis transaksi keluar tidak dikenal (pilihan: {valid})"
    try:
        j = int(jumlah)
    except (ValueError, TypeError):
        return False, "Jumlah harus bilangan bulat"
    if j <= 0:
        return False, "Jumlah harus lebih dari 0"
    if j > int(stok_tersedia or 0):
        return False, f"Stok tidak cukup — tersedia {int(stok_tersedia or 0)}"
    return True, ""


def konsumsi_fifo(batches, jumlah: int):
    """Konsumsi layer FIFO tertua dulu → (batches_sisa, total_nilai, rincian).

    - Layer diurutkan menaik berdasarkan `tanggal` (string ISO — urutan
      leksikografis = kronologis); layer qty<=0 dibuang.
    - Nilai keluar = Σ (qty terpakai × harga layer) — penilaian FIFO murni,
      BUKAN rata-rata (pustaka §3.1).
    - rincian: [{batch_id, qty, harga}] layer yang terpakai (jejak jurnal).
    - Stok kurang → ValueError (pemanggil sudah memvalidasi; ini pagar akhir).
    """
    sisa_butuh = int(jumlah)
    if sisa_butuh <= 0:
        raise ValueError("Jumlah keluar harus lebih dari 0")
    urut = sorted((dict(b) for b in (batches or []) if int(b.get("qty", 0) or 0) > 0),
                  key=lambda b: str(b.get("tanggal", "")))
    total_nilai = 0.0
    rincian = []
    batches_sisa = []
    for b in urut:
        qty = int(b.get("qty", 0) or 0)
        harga = float(b.get("harga", 0) or 0)
        if sisa_butuh <= 0:
            batches_sisa.append(b)
            continue
        ambil = min(qty, sisa_butuh)
        total_nilai += ambil * harga
        rincian.append({"batch_id": b.get("batch_id"), "qty": ambil, "harga": harga})
        sisa_butuh -= ambil
        if qty > ambil:
            b["qty"] = qty - ambil
            batches_sisa.append(b)
        # layer habis → tidak ikut sisa
    if sisa_butuh > 0:
        raise ValueError("Stok layer tidak mencukupi jumlah keluar")
    return batches_sisa, total_nilai, rincian


def validate_transaksi_masuk(jenis: str, jumlah, harga_satuan):
    """(ok, err) — jenis dikenal, jumlah bulat > 0, harga >= 0."""
    if jenis not in JENIS_MASUK:
        valid = ", ".join(JENIS_MASUK)
        return False, f"Jenis transaksi masuk tidak dikenal (pilihan: {valid})"
    try:
        j = int(jumlah)
    except (ValueError, TypeError):
        return False, "Jumlah harus bilangan bulat"
    if j <= 0:
        return False, "Jumlah harus lebih dari 0"
    try:
        h = float(harga_satuan)
    except (ValueError, TypeError):
        return False, "Harga satuan harus angka"
    if h != h or h in (float("inf"), float("-inf")) or h < 0:
        return False, "Harga satuan tidak boleh negatif"
    return True, ""


def validate_pindah_gudang(lokasi_lama, lokasi_baru):
    """(ok, err) — lokasi baru wajib terisi dan berbeda dari lokasi lama
    (perbandingan abaikan kapital & spasi tepi)."""
    baru = str(lokasi_baru or "").strip()
    if not baru:
        return False, "Lokasi/Gudang tujuan wajib diisi"
    if baru.casefold() == str(lokasi_lama or "").strip().casefold():
        return False, "Lokasi/Gudang tujuan sama dengan lokasi saat ini"
    return True, ""


def buat_layer(batch_id: str, tanggal_iso: str, jumlah: int, harga_satuan: float,
               expired: str = "", ref: str = "") -> dict:
    """Layer FIFO baru — bentuk baku yang dibaca stok/nilai_dari_batches."""
    return {
        "batch_id": batch_id,
        "tanggal": tanggal_iso,
        "qty": int(jumlah),
        "harga": float(harga_satuan),
        "expired": (expired or "").strip(),
        "ref": (ref or "").strip(),
    }


def parse_import_persediaan_rows(rows):
    """Normalisasi baris impor master persediaan → (entries, errors, dupes).

    Kolom dikenali (fleksibel): kode_barang/kode, nup, nama_barang/nama,
    merk, tipe, satuan, lokasi, batas_kritis, expired_default/kedaluwarsa,
    tahun_anggaran, keterangan. Kode wajib valid persediaan (10/16 digit
    berawalan '1'); nama wajib. batas_kritis non-angka → 0. Duplikat
    (kode 16 digit + nup) dalam file: baris terakhir menang; kode 10
    digit tidak dianggap duplikat (nomor urut dibuat saat insert).
    """
    def _s(row, *keys):
        for k in keys:
            v = row.get(k)
            if v is not None and str(v).strip():
                return str(v).strip()
        return ""

    entries = []
    by_identity = {}
    errors = []
    dupes = 0
    for i, row in enumerate(rows or [], start=2):  # baris 1 = header
        kode = _s(row, "kode_barang", "kode")
        if kode.endswith(".0"):
            kode = kode[:-2]
        nama = _s(row, "nama_barang", "nama")
        if not kode and not nama:
            continue  # baris kosong
        ok, err = validate_kode_persediaan(kode)
        if not ok:
            errors.append(f"Baris {i}: {err}")
            continue
        if not nama:
            errors.append(f"Baris {i}: nama barang kosong untuk kode {kode}")
            continue
        nup = _s(row, "nup")
        if nup.endswith(".0"):
            nup = nup[:-2]
        try:
            batas = max(0, int(float(_s(row, "batas_kritis") or 0)))
        except (ValueError, TypeError):
            batas = 0
        entry = {
            "kode_barang": kode,
            "nup": nup,
            "nama_barang": nama,
            "merk": _s(row, "merk"),
            "tipe": _s(row, "tipe"),
            "satuan": _s(row, "satuan") or "Buah",
            "lokasi": _s(row, "lokasi"),
            "batas_kritis": batas,
            "expired_default": _s(row, "expired_default", "kedaluwarsa")[:10],
            "tahun_anggaran": _s(row, "tahun_anggaran")[:4],
            "keterangan": _s(row, "keterangan"),
        }
        if len(kode) == KODE_PENUH_LEN and nup:
            key = (kode, nup)
            if key in by_identity:
                dupes += 1
                entries[by_identity[key]] = entry  # baris terakhir menang
                continue
            by_identity[key] = len(entries)
        entries.append(entry)
    return entries, errors, dupes


def penyesuaian_opname(batches, stok_fisik: int, batch_id_baru: str, tanggal_iso: str):
    """Setel layer agar total qty = stok_fisik → (batches_baru, detail).

    - fisik < buku  → kekurangan dikonsumsi FIFO (layer tertua dulu);
      detail {"arah": "keluar", "jumlah", "nilai", "rincian"}.
    - fisik > buku  → kelebihan jadi LAYER PENYESUAIAN baru dengan harga
      layer TERMUDA yang ada (pendekatan konservatif; 0 bila tanpa layer);
      detail {"arah": "masuk", "jumlah", "nilai", "harga"}.
    - fisik == buku → ValueError (tidak ada selisih untuk disesuaikan).
    stok_fisik < 0 → ValueError. Fungsi murni — batch_id & tanggal dipasok.
    """
    fisik = int(stok_fisik)
    if fisik < 0:
        raise ValueError("Stok fisik tidak boleh negatif")
    buku = stok_dari_batches(batches)
    if fisik == buku:
        raise ValueError("Tidak ada selisih — stok fisik sama dengan buku")
    if fisik < buku:
        sisa, nilai, rincian = konsumsi_fifo(batches, buku - fisik)
        return sisa, {"arah": "keluar", "jumlah": buku - fisik,
                      "nilai": nilai, "rincian": rincian}
    # fisik > buku — harga layer termuda (tanggal terbesar) sebagai acuan
    urut = sorted((b for b in (batches or []) if int(b.get("qty", 0) or 0) > 0),
                  key=lambda b: str(b.get("tanggal", "")))
    harga = float(urut[-1].get("harga", 0) or 0) if urut else 0.0
    tambah = fisik - buku
    layer = buat_layer(batch_id_baru, tanggal_iso, tambah, harga, "", "OPNAME")
    return list(batches or []) + [layer], {
        "arah": "masuk", "jumlah": tambah, "nilai": tambah * harga, "harga": harga,
    }


def mutasi_periode(jurnal_rows, dari_iso: str, sampai_iso: str):
    """Rekap mutasi per barang dari JURNAL → {persediaan_id: rekap}.

    Rekap: saldo_awal (Σ masuk−keluar sebelum `dari`), masuk_qty/nilai &
    keluar_qty/nilai dalam periode [dari..sampai] inklusif, saldo_akhir =
    awal + masuk − keluar. Semua dari jurnal nyata — tidak menyentuh master.
    Batas tanggal 'YYYY-MM-DD'; timestamp jurnal ISO (perbandingan prefix
    10 karakter = kronologis). Baris tanpa persediaan_id diabaikan.
    """
    dari = (dari_iso or "")[:10]
    sampai = (sampai_iso or "")[:10]
    rekap = {}
    for r in jurnal_rows or []:
        pid = r.get("persediaan_id")
        if not pid:
            continue
        tgl = tanggal_wib(r.get("timestamp"))   # tanggal lokal WIB (#25/#44)
        arah = r.get("arah")
        try:
            qty = int(r.get("jumlah", 0) or 0)
            nilai = float(r.get("total", 0) or 0)
        except (ValueError, TypeError):
            continue
        e = rekap.setdefault(pid, {
            "persediaan_id": pid,
            "kode_barang": r.get("kode_barang"),
            "nup": r.get("nup"),
            "nama_barang": r.get("nama_barang"),
            "saldo_awal": 0,
            "masuk_qty": 0, "masuk_nilai": 0.0,
            "keluar_qty": 0, "keluar_nilai": 0.0,
        })
        if arah == "nilai":
            # Koreksi NILAI (M97/M98/K97/K98): kuantitas tetap, nilai
            # bergeser — total ber-tanda (negatif = koreksi kurang).
            if dari <= tgl <= sampai:
                if nilai >= 0:
                    e["masuk_nilai"] += nilai
                else:
                    e["keluar_nilai"] += -nilai
            continue
        if arah not in ("masuk", "keluar"):
            # mutasi lokasi (pindah gudang) & penghapusan definitif dari
            # daftar usang/rusak/tak dikuasai (arah "hapus" — stoknya sudah
            # keluar saat K04/K05/K09) tidak mengubah saldo
            continue
        if tgl < dari:
            e["saldo_awal"] += qty if arah == "masuk" else -qty
        elif tgl <= sampai:
            if arah == "masuk":
                e["masuk_qty"] += qty
                e["masuk_nilai"] += nilai
            else:
                e["keluar_qty"] += qty
                e["keluar_nilai"] += nilai
        # transaksi setelah `sampai` diabaikan (laporan periode)
    for e in rekap.values():
        e["saldo_akhir"] = e["saldo_awal"] + e["masuk_qty"] - e["keluar_qty"]
    # Baris serba-nol (tanpa mutasi dalam periode DAN saldo awal/akhir nol —
    # mis. barang yang seluruh transaksinya SETELAH periode) tidak informatif
    # di laporan mutasi → dibuang (temuan review #21).
    rekap = {pid: e for pid, e in rekap.items()
             if e["saldo_awal"] or e["saldo_akhir"]
             or e["masuk_qty"] or e["keluar_qty"]
             or e["masuk_nilai"] or e["keluar_nilai"]}
    return rekap


def koreksi_nilai_layers(batches, selisih):
    """Sebar KOREKSI NILAI (kuantitas tetap — M97/M98/K97/K98) ke layer.

    `selisih` > 0 menambah nilai, < 0 mengurangi. Nilai disebar
    PROPORSIONAL terhadap nilai tiap layer (harga dikali faktor yang sama)
    sehingga komposisi FIFO tak berubah; bila seluruh layer berharga nol
    (total 0) koreksi tambah dibagi rata per unit. Kembalikan
    (batches_baru, total_lama, total_baru). ValueError bila tak mungkin:
    tanpa layer, atau koreksi kurang melebihi nilai tercatat.
    """
    aktif = [dict(b) for b in (batches or []) if int(b.get("qty", 0) or 0) > 0]
    if not aktif:
        raise ValueError("Tidak ada layer/stok yang bisa dikoreksi nilainya")
    selisih = float(selisih)
    total = sum(int(b["qty"]) * float(b.get("harga", 0) or 0) for b in aktif)
    if selisih < 0 and -selisih > total + 1e-9:
        raise ValueError(
            f"Koreksi kurang melebihi nilai tercatat (Rp{int(round(total))})")
    if total > 0:
        faktor = (total + selisih) / total
        for b in aktif:
            b["harga"] = float(b.get("harga", 0) or 0) * faktor
    else:  # semua layer Rp0 → koreksi tambah dibagi rata per unit
        if selisih <= 0:
            raise ValueError("Nilai tercatat sudah Rp0 — tidak ada yang dikurangi")
        qty_total = sum(int(b["qty"]) for b in aktif)
        per_unit = selisih / qty_total
        for b in aktif:
            b["harga"] = per_unit
    total_baru = sum(int(b["qty"]) * float(b["harga"]) for b in aktif)
    # Layer qty<=0 (harusnya tak ada — konsumsi_fifo membuangnya) tak dibawa.
    return aktif, total, total_baru


# Jenis jurnal pembentuk daftar barang NONAKTIF (usang/rusak — bahan CaLK)
# dan PERSEDIAAN TIDAK DIKUASAI: pencatat menambah daftar, penghapus/
# pembatal menguranginya. Daftar DIDERIVASI dari jurnal — tidak ada koleksi
# terpisah yang bisa melenceng dari transaksinya.
_PEMBENTUK_NONAKTIF = {
    "usang": ("usang", +1), "hapus_usang": ("usang", -1),
    "rusak": ("rusak", +1), "hapus_rusak": ("rusak", -1),
    "catat_tak_dikuasai": ("tidak_dikuasai", +1),
    "batal_catat_tak_dikuasai": ("tidak_dikuasai", -1),
    "hapus_tak_dikuasai": ("tidak_dikuasai", -1),
}


def rekap_nonaktif(jurnal_rows):
    """Daftar barang usang / rusak / tidak dikuasai dari jurnal → dict
    {kategori: {persediaan_id: {identitas, jumlah, nilai, entri[]}}}.

    jumlah/nilai = akumulasi pencatatan dikurangi penghapusan ber-SK /
    pembatalan; baris ber-sisa nol dibuang (sudah tuntas dihapus). Nilai
    memakai nilai FIFO saat transaksi dicatat (kolom `total`). MURNI.
    """
    out = {"usang": {}, "rusak": {}, "tidak_dikuasai": {}}
    for r in jurnal_rows or []:
        info = _PEMBENTUK_NONAKTIF.get(str(r.get("jenis") or ""))
        if not info:
            continue
        kategori, arah = info
        pid = r.get("persediaan_id")
        if not pid:
            continue
        e = out[kategori].setdefault(pid, {
            "persediaan_id": pid,
            "kode_barang": r.get("kode_barang"),
            "nup": r.get("nup"),
            "nama_barang": r.get("nama_barang"),
            "jumlah": 0, "nilai": 0.0, "entri": [],
        })
        try:
            qty = arah * int(r.get("jumlah", 0) or 0)
            rp = arah * float(r.get("total", 0) or 0)
        except (ValueError, TypeError):
            continue
        e["jumlah"] += qty
        e["nilai"] += rp
        e["entri"].append({
            "tanggal": tanggal_wib(r.get("timestamp")),
            "jenis": r.get("jenis"),
            "jumlah": abs(qty), "nilai": abs(rp),
            "arah": "catat" if arah > 0 else "hapus",
            "no_bukti": r.get("no_bukti") or "",
            "keterangan": r.get("keterangan") or "",
        })
    for kategori in out:
        # Pembulatan mengambang bisa menyisakan nilai receh pada sisa 0 unit.
        out[kategori] = {pid: e for pid, e in out[kategori].items()
                        if e["jumlah"] > 0}
    return out


def validate_hapus_definitif(jenis, jumlah, sisa_jumlah, sk_nomor):
    """(ok, err) penghapusan definitif ber-SK dari daftar usang/rusak/tak
    dikuasai (H01/H02/H03): jenis dikenal, jumlah 0<n<=sisa, SK wajib."""
    if jenis not in ("hapus_usang", "hapus_rusak", "hapus_tak_dikuasai"):
        return False, "Jenis penghapusan tidak dikenal"
    if not str(sk_nomor or "").strip():
        return False, "Nomor SK penghapusan wajib diisi"
    try:
        j = int(jumlah)
    except (ValueError, TypeError):
        return False, "Jumlah harus bilangan bulat"
    if j <= 0:
        return False, "Jumlah harus lebih dari 0"
    if j > int(sisa_jumlah or 0):
        return False, (f"Jumlah melebihi sisa tercatat di daftar "
                       f"({int(sisa_jumlah or 0)})")
    return True, ""


def klasifikasi_kedaluwarsa(batches, today_iso: str, horizon_hari: int = 30):
    """Pilah layer ber-kedaluwarsa → (lewat, segera) relatif `today_iso`.

    today_iso 'YYYY-MM-DD' dipasok pemanggil — fungsi tetap deterministik/
    murni. `lewat` = expired <= hari ini; `segera` = expired dalam
    `horizon_hari` ke depan. Layer tanpa expired / qty 0 / tanggal rusak
    diabaikan.
    """
    from datetime import date

    try:
        today = date.fromisoformat((today_iso or "")[:10])
    except ValueError:
        return [], []
    lewat, segera = [], []
    for b in batches or []:
        exp_raw = str(b.get("expired") or "").strip()[:10]
        if not exp_raw:
            continue
        try:
            exp = date.fromisoformat(exp_raw)
        except ValueError:
            continue
        qty = int(b.get("qty", 0) or 0)
        if qty <= 0:
            continue
        info = {"batch_id": b.get("batch_id"), "qty": qty,
                "harga": float(b.get("harga", 0) or 0), "expired": exp_raw}
        if exp <= today:
            lewat.append(info)
        elif (exp - today).days <= int(horizon_hari):
            segera.append(info)
    return lewat, segera


def status_opname_semester(tanggal_opname_terakhir, today_iso: str) -> dict:
    """Status opname fisik pada semester berjalan (pustaka §3.3).

    Opname wajib tiap semester; `tanggal_opname_terakhir` = tanggal
    transaksi opname terbaru (ISO, boleh None). Hasil: {sudah, label,
    terakhir, pesan} — pesan kosong bila semester ini sudah diopname.
    """
    from datetime import date

    try:
        today = date.fromisoformat((today_iso or "")[:10])
    except ValueError:
        return {"sudah": False, "label": "", "terakhir": "", "pesan": ""}
    sem = 1 if today.month <= 6 else 2
    label = f"Semester {'I' if sem == 1 else 'II'} {today.year}"
    awal = date(today.year, 1 if sem == 1 else 7, 1)
    terakhir = str(tanggal_opname_terakhir or "").strip()[:10]
    try:
        sudah = bool(terakhir) and date.fromisoformat(terakhir) >= awal
    except ValueError:
        sudah = False
    pesan = "" if sudah else (
        f"Belum ada opname fisik pada {label}"
        + (f" — opname terakhir {terakhir}" if terakhir else
           " — belum pernah ada opname tercatat")
        + ". Jadwalkan opname semesteran (PSAP 05 / praktik SAKTI).")
    return {"sudah": sudah, "label": label, "terakhir": terakhir,
            "pesan": pesan}


def status_cakupan_opname(tanggal_opname_terakhir, today_iso: str,
                          diopname: int, total: int) -> dict:
    """Status opname semester berjalan berdasarkan CAKUPAN: semester dianggap
    sudah diopname hanya bila SELURUH barang persediaan sudah dihitung
    (sesuai maupun selisih). Dulu satu barang yang diopname sudah memadamkan
    pengingat untuk seluruh gudang. MURNI."""
    dasar = status_opname_semester(tanggal_opname_terakhir, today_iso)
    diopname, total = max(0, int(diopname or 0)), max(0, int(total or 0))
    sudah = total > 0 and diopname >= total
    out = {**dasar, "sudah": sudah, "diopname": diopname, "total": total}
    if sudah or not dasar.get("label"):
        out["pesan"] = "" if sudah else dasar.get("pesan", "")
    elif diopname:
        out["pesan"] = (f"Opname {dasar['label']} baru mencakup {diopname} dari "
                        f"{total} barang persediaan — lanjutkan penghitungan "
                        f"barang yang belum (termasuk yang sesuai buku).")
    return out


def status_stok(stok: int, batas_kritis) -> str:
    """'habis' | 'kritis' | 'aman' — untuk peringatan & nota dinas kelak."""
    try:
        batas = int(batas_kritis or 0)
    except (ValueError, TypeError):
        batas = 0
    if stok <= 0:
        return "habis"
    if batas > 0 and stok <= batas:
        return "kritis"
    return "aman"


# Ekspor CSV jurnal transaksi persediaan (pola #158) — bahan rekonsiliasi
# SAKTI: setiap gerakan stok (masuk/keluar/mutasi/opname) satu baris, memuat
# kode transaksi SAKTI + nilai FIFO + saldo berjalan. Fungsi murni (tanpa
# Mongo) supaya teruji unit; route hanya menyalin daftar transaksi ke sini.
HEADER_CSV_TRANSAKSI = [
    "tanggal", "arah", "jenis", "uraian", "kode_sakti",
    "kode_barang", "nup", "nama_barang", "jumlah",
    "harga_satuan", "total", "stok_sebelum", "stok_sesudah",
    "no_bukti", "jenis_dokumen", "tgl_dokumen", "no_kontrak", "penyedia",
    "unit_penerima", "lokasi_dari", "lokasi_ke", "petugas", "keterangan",
]


def _num(v) -> int:
    try:
        return int(v or 0)
    except (ValueError, TypeError):
        return 0


def _rp(v) -> int:
    """Bulatkan nilai rupiah ke bilangan bulat (nilai FIFO bisa pecahan)."""
    try:
        return int(round(float(v or 0)))
    except (ValueError, TypeError):
        return 0


def baris_csv_transaksi(transaksi_list) -> list:
    """[header, *baris] jurnal transaksi persediaan untuk ekspor CSV.

    Menerima daftar dokumen `transaksi_persediaan` (apa adanya dari DB) dan
    mengembalikan baris siap-tulis. Field yang absen pada suatu jenis
    transaksi (mis. unit_penerima hanya di 'keluar', lokasi_* hanya di
    'mutasi') dibiarkan kosong — bukan error.
    """
    from persediaan_transaksi_ref import kode_sakti_dari_jenis

    rows = [list(HEADER_CSV_TRANSAKSI)]
    for t in transaksi_list or []:
        # Kode SAKTI diturunkan ulang dari `jenis` (registry) — baris lama
        # menyimpan kode warisan bermakna lain (M06/M07/M99/K06/K07 pra-
        # koreksi, "OPN" pra-P01) yang tak boleh bocor ke rekonsiliasi.
        kode = kode_sakti_dari_jenis(t.get("jenis"), t.get("kode_sakti"))
        rows.append([
            str(t.get("timestamp") or "")[:10],
            t.get("arah") or "",
            t.get("jenis") or "",
            t.get("jenis_label") or "",
            kode,
            t.get("kode_barang") or "",
            t.get("nup") or "",
            t.get("nama_barang") or "",
            _num(t.get("jumlah")),
            _rp(t.get("harga_satuan")),
            _rp(t.get("total")),
            _num(t.get("stok_sebelum")),
            _num(t.get("stok_sesudah")),
            t.get("no_bukti") or "",
            t.get("jenis_dokumen") or "",
            t.get("tgl_dokumen") or "",
            t.get("no_kontrak") or "",
            t.get("penyedia") or "",
            t.get("unit_penerima") or "",
            t.get("lokasi_dari") or "",
            t.get("lokasi_ke") or "",
            t.get("petugas") or "",
            t.get("keterangan") or "",
        ])
    return rows


# ── Sesi opname ber-tanggal cut-off ─────────────────────────────────────
# Opname semesteran dihitung PER TANGGAL tertentu (mis. 31 Desember) tetapi
# sering baru dicatat beberapa hari kemudian, ketika barang sudah keluar-masuk
# lagi. Selisih yang benar adalah fisik(cut-off) − buku(cut-off), dibukukan
# bertanggal cut-off; stok KINI disesuaikan sebesar selisih yang sama.

def stok_buku_per_tanggal(stok_kini, jurnal_rows, tanggal_cutoff: str) -> int:
    """Saldo buku (kuantitas) pada AKHIR `tanggal_cutoff` (WIB) direkonstruksi
    dari stok kini dikurangi mutasi SESUDAH cut-off: masuk dikurangkan,
    keluar ditambahkan. Jurnal lain (hapus/nilai/mutasi gudang) tidak
    mengubah total kuantitas. Tidak bergantung pada kelengkapan jurnal lama
    sebelum cut-off. MURNI."""
    t = str(tanggal_cutoff or "")[:10]
    stok = int(stok_kini or 0)
    for r in jurnal_rows or []:
        if tanggal_wib(r.get("timestamp")) <= t:
            continue
        n = int(r.get("jumlah", 0) or 0)
        if r.get("arah") == "masuk":
            stok -= n
        elif r.get("arah") == "keluar":
            stok += n
    return stok


def timestamp_akhir_hari_wib(tanggal: str) -> str:
    """ISO UTC untuk pukul 23:59:59 WIB pada `tanggal` — jurnal penyesuaian
    opname dibukukan di ujung hari cut-off sehingga mengikuti semua transaksi
    hari itu dan masuk periode yang benar. MURNI."""
    from datetime import date
    d = date.fromisoformat(str(tanggal)[:10])
    lokal = datetime(d.year, d.month, d.day, 23, 59, 59, tzinfo=WIB)
    return lokal.astimezone(timezone.utc).isoformat()
