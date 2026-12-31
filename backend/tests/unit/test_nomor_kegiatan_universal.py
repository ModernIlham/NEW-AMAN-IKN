"""Nomor kegiatan inventarisasi tidak menyebut jenis surat.

Dasar kegiatan bisa berupa surat keputusan, nota dinas, atau naskah lain, jadi
setiap keluaran cukup menulis "Nomor".
"""
import io
import re

import pytest
from docx import Document
from fastapi import FastAPI
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient
from pypdf import PdfReader

import routes.exports as ex
import routes.reports as rp
import shared_utils as su
from pelaporan_utils import nomor_kegiatan
from tests.unit.test_bast_kpb_satker import _jalan

NOMOR = "ND-77/OIKN/2026"
DASAR = "/inventory-activities/k1/"
JENIS_SURAT = re.compile(
    r"Surat Keputusan|Surat Tugas|/Keputusan|\bSK\b|(Nomor|No\.) Surat")
USER = {"id": "u", "username": "uji", "role": "admin", "kode_satker": ""}


@pytest.fixture()
def klien(monkeypatch):
    fake = AsyncMongoMockClient()["uji"]
    for mod in (rp, su, ex):
        monkeypatch.setattr(mod, "db", fake, raising=False)

    async def isi():
        await fake.inventory_activities.insert_one({
            "id": "k1", "kode_satker": "401234", "nama_satker": "Satker Uji",
            "nama_kegiatan": "Inventarisasi Uji", "nomor_surat": NOMOR,
            "tanggal_mulai": "2026-03-01", "tanggal_selesai": "2026-06-30"})
        for i, (status, klas) in enumerate((
                ("Ditemukan", ""), ("Tidak Ditemukan", "Kesalahan Pencatatan"),
                ("Tidak Ditemukan", "Tidak Ditemukan Lainnya"))):
            await fake.assets.insert_one({
                "id": f"a{i}", "activity_id": "k1", "asset_name": f"Aset {i}",
                "asset_code": "3050105007", "NUP": str(i), "condition": "Baik",
                "purchase_date": "2026-02-10", "purchase_price": 1000,
                "inventory_status": status, "klasifikasi_tidak_ditemukan": klas,
                "user": "Budi", "nip": "",
                # $push mongomock membuang anggota yang fieldnya tidak lengkap.
                **dict.fromkeys(("category", "brand", "model", "nomor_spm",
                                 "perolehan_dari_nama", "nomor_kontrak",
                                 "nomor_bukti_perolehan", "supplier",
                                 "serial_number"), "")})
    _jalan(isi())
    app = FastAPI()
    for r in (rp.reports_router, ex.exports_router):
        app.include_router(r)
        for rute in r.routes:
            for dep in rute.dependant.dependencies:
                if dep.call.__name__.startswith("require_"):
                    app.dependency_overrides[dep.call] = lambda: USER
    with TestClient(app) as c:
        yield c


def _teks(r):
    jenis = r.headers["content-type"]
    if "pdf" in jenis:
        isi = " ".join(h.extract_text() or "" for h in PdfReader(io.BytesIO(r.content)).pages)
    elif "wordprocessingml" in jenis:
        d = Document(io.BytesIO(r.content))
        isi = " ".join(t.text or "" for t in d.element.body.iter() if t.tag.endswith("}t"))
    else:
        isi = r.text
    return " ".join(isi.split())


@pytest.mark.parametrize("jalur", [
    *(DASAR + n + j for n in (
        "berita-acara", "sptjm", "surat-koreksi", "rhi", "dbkp", "bahi",
        "sp-hasil", "sp-pelaksanaan", "daftar-pemegang") for j in ("-pdf", "-docx")),
    DASAR + "lhi-pdf", DASAR + "executive-summary-html",
    DASAR + "executive-grouped-html", "/export/csv?activity_id=k1",
])
def test_keluaran_kegiatan_hanya_menulis_nomor(klien, jalur):
    r = klien.get(jalur)
    assert r.status_code == 200, r.text[:300]
    teks = _teks(r)
    assert not JENIS_SURAT.search(teks), JENIS_SURAT.search(teks)
    # Pemenggalan baris PDF dapat menyisipkan spasi di dalam nomor.
    assert NOMOR in teks.replace(" ", ""), teks[:600]


def test_excel_dan_kartu_hanya_menulis_nomor(klien):
    from openpyxl import load_workbook
    from reportlab.pdfgen.canvas import Canvas

    import routes.cards as rc

    buku = load_workbook(io.BytesIO(_jalan(ex.bangun_xlsx_bytes(
        {"activity_id": "k1"}, "k1", "", ""))))
    sel = [str(c.value) for lembar in buku for baris in lembar for c in baris if c.value]
    assert "Nomor" in sel and NOMOR in sel
    assert not [x for x in sel if JENIS_SURAT.search(x)]

    berkas = io.BytesIO()
    kanvas = Canvas(berkas)
    rc._gambar_kartu_ke_kanvas(kanvas, [(
        {"id": "a0", "asset_name": "Aset", "asset_code": "3050105007", "NUP": "1"},
        [{"ticket_number": "T-1", "activity_name": "Uji", "nomor_surat": NOMOR,
          "tanggal_surat": "2026-01-05", "tanggal_pengesahan": "2026-07-01"}])])
    kanvas.save()
    teks = " ".join(h.extract_text() for h in PdfReader(io.BytesIO(berkas.getvalue())).pages)
    assert f"Nomor: {NOMOR} tanggal 5 Januari 2026" in " ".join(teks.split())
    assert not JENIS_SURAT.search(teks)


def test_sampul_eksekutif_nomor_dan_periode_utuh_sebaris(klien):
    nomor = "ND-11/OIKN.KPB-D/2026"
    _jalan(rp.db.inventory_activities.update_one(
        {"id": "k1"}, {"$set": {"nomor_surat": nomor, "tanggal_mulai": "2026-09-29",
                                "tanggal_selesai": "2026-11-30"}}))
    r = klien.get(DASAR + "executive-summary-pdf")
    assert r.status_code == 200, r.text[:300]
    baris = PdfReader(io.BytesIO(r.content)).pages[0].extract_text().splitlines()
    assert any(nomor in b for b in baris), baris
    assert any("29 September 2026 \u2013 30 November 2026" in b for b in baris), baris


def test_status_belum_diinventarisasi_tidak_disingkat(klien):
    """"1 Belum" di kolom status dapat disalahartikan; tulis statusnya utuh."""
    _jalan(rp.db.assets.update_one(
        {"id": "a0"}, {"$set": {"inventory_status": "Belum Diinventarisasi"}}))
    for jalur in ("executive-grouped-html", "executive-summary-html", "laporan-satker-html"):
        r = klien.get(DASAR + jalur)
        assert r.status_code == 200, r.text[:300]
        teks = " ".join(re.sub(r"<[^>]+>", " ", r.text).split())
        assert "Belum Diinventarisasi" in teks, jalur
        assert "Belum Inventarisasi" not in teks, jalur
        assert not re.search(r"\d Belum(?! Diinventarisasi)|Belum \d", teks), jalur
        assert not re.search(r"\d belum(?! di)", teks), jalur


LAPORAN_KEGIATAN = [
    *(DASAR + n + j for n in (
        "berita-acara", "sptjm", "surat-koreksi", "rhi", "dbkp", "bahi",
        "sp-hasil", "sp-pelaksanaan", "daftar-pemegang") for j in ("-pdf", "-docx")),
    DASAR + "lhi-pdf", DASAR + "executive-summary-html",
    DASAR + "executive-grouped-html", DASAR + "laporan-satker-html",
    "/export/csv?activity_id=k1"]


@pytest.mark.parametrize("jalur", LAPORAN_KEGIATAN)
def test_tanggal_surat_menyertai_nomor(klien, jalur):
    _jalan(rp.db.inventory_activities.update_one(
        {"id": "k1"}, {"$set": {"tanggal_surat": "2026-01-05"}}))
    r = klien.get(jalur)
    assert r.status_code == 200, r.text[:300]
    assert f"{NOMOR}tanggal5Januari2026" in _teks(r).replace(" ", "")


def test_nomor_kegiatan_tanpa_tanggal_atau_nomor():
    assert nomor_kegiatan({"nomor_surat": "ND-1"}) == "ND-1"
    assert nomor_kegiatan({"nomor_surat": "ND-1", "tanggal_surat": None}) == "ND-1"
    assert nomor_kegiatan({"tanggal_surat": "2026-01-05"}) == "-"


@pytest.mark.parametrize("tanggal_ba,ada,tiada", [
    ("2026-11-30", "30 November 2026", "20 Juli 2026"),
    ("", "20 Juli 2026", "30 November 2026")])
def test_seluruh_lhi_bertanggal_berita_acara(klien, tanggal_ba, ada, tiada):
    """Tanggal laporan global hanya cadangan bila tanggal BA kosong."""
    async def isi():
        await rp.db.report_settings.insert_one(
            {"type": "global", "tanggal_laporan": "2026-07-20", "tempat_laporan": "Nusantara"})
        await rp.db.inventory_activities.update_one(
            {"id": "k1"}, {"$set": {"tanggal_berita_acara": tanggal_ba}})
    _jalan(isi())
    teks = _teks(klien.get(DASAR + "lhi-pdf"))
    assert tiada not in teks
    # Sampul, BAHI, RHI, enam DBHI, DBKP, dan dua surat pernyataan.
    assert teks.count(f"Nusantara, {ada}") >= 11, teks.count(f"Nusantara, {ada}")
