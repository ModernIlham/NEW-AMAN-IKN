"""Kuota Uploadcare dibaca sama dengan situs Uploadcare: OPERASI per SIKLUS.

Laporan pemilik (30 Nov 2026): panel Kompresi Gambar menulis Uploadcare
"dipakai 723/1000" sementara billing Uploadcare menyatakan *"You've hit the
usage limit of your current plan"* — Operations 1.453 (Uploading 1.177 +
Image processing 276), periode Nov 23 – Dec 23.

Tiga sebab, masing-masing diuji di sini:
  1. Penghitung lokal menghitung KOMPRESI sukses (1/foto); Uploadcare menghitung
     OPERASI — unggah (1) + proses CDN belum ter-cache (1), termasuk unggahan
     yang ditolak.
  2. Saat batas paket tercapai Upload API menjawab 403
     `AccountLimitsExceededError`; hanya 402/429 yang dulu dikenali, sehingga
     rantai terus mencoba Uploadcare dan layar tetap menulis "dipakai".
  3. Siklus Uploadcare mengikuti tanggal pendaftaran akun (23), bukan tanggal 1.
"""
import asyncio
from datetime import date, datetime, timezone

import httpx
import pytest

import routes.media as media
from kompresi_rantai import batas_akun_tercapai, periode_tagihan
from test_kompresi_penolakan_penyedia import rig  # noqa: F401  (fixture)


# ── Siklus tagihan ──────────────────────────────────────────────────────────

@pytest.mark.parametrize("hari_ini,siklus,mulai,reset", [
    (date(2026, 11, 30), 23, date(2026, 11, 23), date(2026, 12, 23)),
    (date(2026, 12, 22), 23, date(2026, 11, 23), date(2026, 12, 23)),
    (date(2026, 12, 23), 23, date(2026, 12, 23), date(2027, 1, 23)),
    (date(2027, 1, 5), 23, date(2026, 12, 23), date(2027, 1, 23)),
    (date(2026, 2, 10), 31, date(2026, 1, 31), date(2026, 2, 28)),   # dijepit
    (date(2026, 3, 1), 31, date(2026, 2, 28), date(2026, 3, 31)),
    (date(2026, 11, 30), 1, date(2026, 11, 1), date(2026, 12, 1)),    # kalender
    (date(2026, 11, 30), 0, date(2026, 11, 1), date(2026, 12, 1)),    # tak sah → 1
    (date(2026, 11, 30), "x", date(2026, 11, 1), date(2026, 12, 1)),
])
def test_periode_tagihan(hari_ini, siklus, mulai, reset):
    assert periode_tagihan(hari_ini, siklus) == (mulai, reset)


def test_kunci_siklus_tanggal_1_tetap_format_bulan_lama(monkeypatch):
    """Dokumen kuota lama ("YYYY-MM") harus tetap terbaca tanpa migrasi."""
    monkeypatch.delenv("UPLOADCARE_TANGGAL_SIKLUS", raising=False)
    t = datetime(2026, 11, 30, tzinfo=timezone.utc)
    assert media.periode_layanan("uploadcare", t)[0] == "2026-11"
    monkeypatch.setenv("UPLOADCARE_TANGGAL_SIKLUS", "23")
    assert media.periode_layanan("uploadcare", t)[0] == "2026-11-23"
    # Layanan lain tak terpengaruh setelan Uploadcare.
    assert media.periode_layanan("compresto", t)[0] == "2026-11"


# ── Penolakan batas akun ────────────────────────────────────────────────────

@pytest.mark.parametrize("isi,habis", [
    ("Account has reached its limits.", True),
    ('{"error":{"error_code":"AccountLimitsExceededError","status_code":403}}', True),
    ("Account has been blocked for non-payment.", True),
    ("The operation limit of the token is exhausted.", True),
    ("UPLOADCARE_PUB_KEY is invalid.", False),   # salah kunci, bukan kuota
    ("Project demo is removed.", False),
    ("", False),
])
def test_batas_akun_tercapai(isi, habis):
    assert batas_akun_tercapai(403, isi) is habis


def test_batas_akun_hanya_untuk_403():
    assert not batas_akun_tercapai(400, "File is too large. limit")
    assert not batas_akun_tercapai(200, "limit")


# ── Penghitung OPERASI & peralihan rantai ──────────────────────────────────

def _uploadcare_sukses():
    async def h(request):
        if request.url.host == "upload.uploadcare.com":
            return httpx.Response(200, json={"file": "uuid-uji"})
        return httpx.Response(200, content=b"\xff\xd8kecil")
    return h


async def _used(db):
    kunci = media.periode_layanan("uploadcare")[0]
    doc = await db.compression_quotas.find_one({"service": "uploadcare", "month": kunci})
    return (doc or {}).get("used", 0), doc


def test_satu_kompresi_sukses_dihitung_DUA_operasi(rig, monkeypatch):
    monkeypatch.delenv("UPLOADCARE_TANGGAL_SIKLUS", raising=False)

    async def run():
        rig["handler"] = _uploadcare_sukses()
        assert await media.compress_with_uploadcare(b"foto") == b"\xff\xd8kecil"
        assert (await _used(rig["db"]))[0] == 2
    asyncio.run(run())


def test_unggahan_yang_ditolak_tetap_dihitung_satu_operasi(rig):
    async def run():
        rig["handler"] = lambda r: _tolak(r, 500)
        assert await media.compress_with_uploadcare(b"foto") is None
        assert (await _used(rig["db"]))[0] == 1
    asyncio.run(run())


async def _tolak(request, kode, isi=b"gagal"):
    return httpx.Response(kode, content=isi)


def test_403_batas_akun_menutup_uploadcare_sampai_reset(rig, monkeypatch):
    """Persis keadaan di laporan: lokal masih menyisakan 723, penyedia menolak."""
    monkeypatch.setenv("UPLOADCARE_TANGGAL_SIKLUS", "23")

    async def run():
        kunci = media.periode_layanan("uploadcare")[0]
        await rig["db"].compression_quotas.insert_one(
            {"service": "uploadcare", "month": kunci, "used": 277, "limit": 1000})
        rig["handler"] = lambda r: _tolak(r, 403, b"Account has reached its limits.")
        assert await media.compress_with_uploadcare(b"foto") is None
        used, doc = await _used(rig["db"])
        assert used == 1000 and doc["ditutup_penyedia"] == 403
        assert not await media.is_quota_available("uploadcare")
        # Permintaan berikutnya tak lagi mengetuk Uploadcare (tak membakar operasi).
        rig["calls"].clear()
        assert await media.compress_with_uploadcare(b"foto") is None
        assert rig["calls"] == []
    asyncio.run(run())


def test_403_kunci_salah_BUKAN_kuota(rig):
    async def run():
        rig["handler"] = lambda r: _tolak(r, 403, b"UPLOADCARE_PUB_KEY is invalid.")
        assert await media.compress_with_uploadcare(b"foto") is None
        used, doc = await _used(rig["db"])
        assert used == 1 and not doc.get("ditutup_penyedia")
        assert await media.is_quota_available("uploadcare")
    asyncio.run(run())


def test_panel_menampilkan_operasi_dan_tanggal_reset(rig, monkeypatch):
    monkeypatch.setenv("UPLOADCARE_TANGGAL_SIKLUS", "23")

    async def run():
        rig["handler"] = lambda r: _tolak(r, 403, b"Account has reached its limits.")
        await media.compress_with_uploadcare(b"foto")
        hasil = await media.get_all_compression_quotas(_user={"role": "admin"})
        uc = next(q for q in hasil["quotas"] if q["service"] == "uploadcare")
        _, mulai, reset = media.periode_layanan("uploadcare")
        assert uc["satuan"] == "operasi"
        assert uc["remaining"] == 0 and uc["status"] == "kuota"
        assert uc["reset_berikut"] == reset.isoformat()
        assert uc["periode_mulai"] == mulai.isoformat() and mulai.day == 23
        assert media._tanggal_id(reset) in uc["alasan"]
        # Uploadcare tak lagi ditandai "dipakai" — Pillow yang melayani.
        assert hasil["aktif"] != "uploadcare"
    asyncio.run(run())


# ── Panel: satu bar per kunci Tinify ───────────────────────────────────────

def test_rantai_kunci_tinify_tambahan_sebelum_compresto():
    from kompresi_rantai import layanan_aktif
    t = lambda s, sisa: {"service": s, "terpasang": True, "limit": 500, "remaining": sisa}
    kuota = [{"service": "pillow", "terpasang": True, "limit": -1},
             {"service": "compresto", "terpasang": True, "limit": 500, "remaining": 500},
             t("tinify_4", 500), t("tinify", 0), t("tinify_2", 0), t("tinify_3", 500)]
    assert layanan_aktif(kuota) == "tinify_3"


def test_panel_tinify_SATU_bar_bersegmen_per_kunci(rig, monkeypatch):
    """Permintaan pemilik: satu bar "Tinify" berisi jumlah seluruh kuota, dengan
    garis pada ruasnya — `segmen` membawa pemakaian tiap kunci."""
    import tinify_service

    async def semua():
        base = {"limit": 500, "month": "2026-11", "retry_at": None, "provider_used": 0,
                "anggaran_konservatif": True}
        return [{**base, "urutan": 1, "akhiran_kunci": "dmb2", "used": 401, "remaining": 99,
                 "tersedia": True, "status": "ok"},
                {**base, "urutan": 2, "akhiran_kunci": "P3PN", "used": 0, "remaining": 500,
                 "tersedia": True, "status": "ok"},
                {**base, "urutan": 4, "akhiran_kunci": "2c8L", "used": 0, "remaining": 500,
                 "tersedia": True, "status": "ok"}]
    monkeypatch.setattr(tinify_service, "status_kuota_semua", semua)

    async def run():
        hasil = await media.get_all_compression_quotas(_user={"role": "admin"})
        tin = [q for q in hasil["quotas"] if q["service"].startswith("tinify")]
        assert len(tin) == 1
        t = tin[0]
        assert (t["name"], t["used"], t["limit"], t["remaining"]) == ("Tinify", 401, 1500, 1099)
        assert [(g["urutan"], g["used"], g["limit"]) for g in t["segmen"]] == [
            (1, 401, 500), (2, 0, 500), (4, 0, 500)]
        assert hasil["aktif"] == "tinify"
    asyncio.run(run())


def test_panel_tinify_habis_hanya_bila_SEMUA_kunci_habis(rig, monkeypatch):
    import tinify_service

    async def semua():
        return [{"urutan": n, "akhiran_kunci": "", "used": u, "remaining": 500 - u,
                 "tersedia": u < 500, "status": "ok" if u < 500 else "kuota"}
                for n, u in ((1, 500), (2, 500))]
    monkeypatch.setattr(tinify_service, "status_kuota_semua", semua)

    async def run():
        t = next(q for q in (await media.get_all_compression_quotas(_user={}))["quotas"]
                 if q["service"] == "tinify")
        assert t["status"] == "kuota" and t["remaining"] == 0 and "seluruh kunci" in t["alasan"]
    asyncio.run(run())
