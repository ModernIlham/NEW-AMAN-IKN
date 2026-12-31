"""Naskah BAST lewat Word: unduh DOCX → sunting pasal → unggah → PDF resmi.

Dijaga di sini: (1) DOCX yang tidak disunting terbaca persis sama dengan naskah
baku; (2) suntingan pasal tercetak di PDF; (3) identitas/barang yang diubah di
Word TIDAK dipakai dan dilaporkan; (4) isi terkunci sesudah dikirim TTD.
"""
import io

import pytest
from docx import Document
from docx.oxml import OxmlElement
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pypdf import PdfReader

import bast_naskah as bn
import routes.bast as rb
from tests.unit.test_bast_kpb_satker import (  # noqa: F401
    SATKER, USER, _jalan, _payload, _seed_dasar, dbx)


@pytest.fixture()
def klien(dbx):  # noqa: F811
    _jalan(_seed_dasar(dbx))
    app = FastAPI()
    app.include_router(rb.bast_router)
    for dep in (rb.require_user, rb.require_user_or_query_token, rb.require_writer,
                rb.require_writer_satker):
        app.dependency_overrides[dep] = lambda: USER
    with TestClient(app) as c:
        yield c


def _isian(**ganti):
    return _payload(**ganti).model_dump(mode="json")


def _unduh(klien, isian):
    r = klien.post("/bast/naskah-docx", json=isian)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == bn.MIME_DOCX
    return Document(io.BytesIO(r.content))


def _bytes(d):
    f = io.BytesIO()
    d.save(f)
    return f.getvalue()


def _baca(klien, isian, d):
    data = d if isinstance(d, bytes) else _bytes(d)
    import json
    return klien.post("/bast/naskah-docx/baca", data={"payload": json.dumps(isian)},
                      files={"file": ("BAST edit.docx", data, bn.MIME_DOCX)})


def _teks_pdf(isi):
    return " ".join(" ".join((h.extract_text() or "").split())
                    for h in PdfReader(io.BytesIO(isi)).pages)


def _cari(d, awalan):
    return next(p for p in d.paragraphs if p.text.startswith(awalan))


def _sisip(sebelum, teks):
    return sebelum.insert_paragraph_before(teks)


JENIS = [
    {"jenis": "penggunaan_melekat"},
    {"jenis": "penggunaan_melekat", "keterangan": "Tas & charger <ikut>\nButir kedua"},
    {"jenis": "pengembalian"},
    {"jenis": "penggunaan_sementara", "jangka_dari": "2026-08-01", "jangka_sampai": "2026-09-01"},
    {"jenis": "mutasi_pengguna", "pihak_pertama": rb.PihakIn(nama="Lama")},
    {"jenis": "operasional_unit", "penanggung_jawab_tambahan": [
        rb.PjTambahanIn(nama="Budi Unit", nip="198001011999011001", unit_tempat_tugas="Pos A",
                        asset_ids=["aset-1"])]},
    {"jenis": "pengembalian_almarhum",
     "almarhum": rb.AlmarhumIn(nama="Alm", tanggal_meninggal="2026-07-01"),
     "saksi": [rb.SaksiIn(nama="S1"), rb.SaksiIn(nama="S2"), rb.SaksiIn(nama="S3")]},
]


@pytest.mark.parametrize("ganti", JENIS)
def test_docx_tanpa_suntingan_terbaca_identik(klien, ganti):
    isian = _isian(**ganti)
    r = _baca(klien, isian, _unduh(klien, isian))
    assert r.status_code == 200, r.text
    hasil = r.json()
    assert hasil["perubahan"]["berubah"] is False, hasil["perubahan"]
    assert hasil["peringatan"] == []
    assert bn.sidik(hasil["naskah"]) == hasil["naskah"]["sidik_baku"]
    pdf = [klien.post("/bast/pratinjau", json=x) for x in (isian, {**isian, "naskah": hasil["naskah"]})]
    assert [x.status_code for x in pdf] == [200, 200]
    assert _teks_pdf(pdf[0].content) == _teks_pdf(pdf[1].content)


def test_suntingan_pasal_tercetak_dan_nomor_disusun_ulang(klien, dbx):  # noqa: F811
    isian = _isian()
    d = _unduh(klien, isian)
    akhir = next(p for p in d.paragraphs if p.text.endswith("PENUTUP"))
    _sisip(akhir, "PASAL 9 — KERAHASIAAN DATA")
    _sisip(akhir, "(1) Data dinas <wajib> dijaga & dihapus sebelum dikembalikan.")
    p = _sisip(akhir, "(2) Ketentuan ")
    p.add_run("tebal").bold = True
    _sisip(akhir, "a. anak butir pertama")
    r = _baca(klien, isian, d).json()
    assert r["perubahan"]["pasal_baru"] == ["KERAHASIAAN DATA"] and r["peringatan"] == []
    baru = r["naskah"]["pasal"][-2]
    assert [bn.polos(b) for b in baru["butir"]] == [
        "Data dinas <wajib> dijaga & dihapus sebelum dikembalikan.",
        "Ketentuan tebal\na. anak butir pertama"]
    assert {"teks": "tebal\n", "gaya": "b"} in baru["butir"][1]
    simpan = klien.post("/bast", json={**isian, "naskah": r["naskah"]})
    assert simpan.status_code == 200, simpan.text
    bid = simpan.json()["id"]
    teks = _teks_pdf(klien.get(f"/bast/{bid}/pdf").content)
    assert "PASAL 5 — KERAHASIAAN DATA" in teks and "PASAL 6 — PENUTUP" in teks
    assert "Data dinas <wajib> dijaga & dihapus" in teks
    # DOCX dari BAST tersimpan membawa suntingan yang sama.
    lagi = Document(io.BytesIO(klien.get(f"/bast/{bid}/docx").content))
    assert _cari(lagi, "PASAL 5 — KERAHASIAAN DATA")


def test_perubahan_identitas_dan_barang_dilaporkan_tidak_dipakai(klien):
    isian = _isian()
    d = _unduh(klien, isian)
    for p in d.element.body.iter(bn._W + "t"):
        if "Andi Penerima" in (p.text or ""):
            p.text = p.text.replace("Andi Penerima", "Orang Lain")
    r = _baca(klien, isian, d).json()
    assert any("Orang Lain" in x and "Tidak dipakai" in x for x in r["peringatan"])
    assert r["perubahan"]["berubah"] is False


def test_isian_berubah_setelah_unggah_ditolak(klien):
    isian = _isian()
    naskah = _baca(klien, isian, _unduh(klien, isian)).json()["naskah"]
    basi = {**isian, "jenis": "pengembalian", "naskah": naskah}
    for url in ("/bast/pratinjau", "/bast", "/bast/naskah-docx"):
        r = klien.post(url, json=basi)
        assert r.status_code == 422 and "berubah setelah DOCX" in r.json()["detail"]


def _tabel(d):
    p = next(p for p in d.paragraphs if p.text.endswith("PENUTUP"))
    p._p.addprevious(d.add_table(1, 1)._tbl)


def _lacak(d):
    p = _cari(d, "(1) Serah terima")
    ins = OxmlElement("w:ins")
    ins.append(p.runs[0]._r)
    p._p.append(ins)


def _tanpa_ttd(d):
    for t in d.tables[2:]:
        t._tbl.getparent().remove(t._tbl)


def _tanpa_pasal1(d):
    p = _cari(d, "PASAL 1")
    p._p.getparent().remove(p._p)


@pytest.mark.parametrize("rusak,pesan", [
    (_tabel, "Tabel belum"), (_lacak, "Lacak Perubahan"),
    (_tanpa_ttd, "tanda tangan"), (_tanpa_pasal1, "PASAL 1")])
def test_docx_yang_tidak_dapat_dikenali_ditolak_jelas(klien, rusak, pesan):
    isian = _isian()
    d = _unduh(klien, isian)
    rusak(d)
    r = _baca(klien, isian, d)
    assert r.status_code == 422 and pesan in r.json()["detail"], r.text


def test_berkas_bukan_docx_ditolak(klien):
    r = _baca(klien, _isian(), b"%PDF-1.7 bukan word")
    assert r.status_code == 422 and "DOCX" in r.json()["detail"]


def test_markup_kiriman_klien_tidak_pernah_ditafsirkan():
    assert bn.ke_markup([{"teks": '<img src="file:///etc/passwd"/>', "gaya": "b"}]) == (
        '<b>&lt;img src="file:///etc/passwd"/&gt;</b>')


def _kirim(klien, bid, data, versi=1, kunci="k1"):
    return klien.post(f"/bast/{bid}/naskah", files={"file": ("a.docx", data, bn.MIME_DOCX)},
                      headers={"If-Match": str(versi), "Idempotency-Key": kunci})


def test_naskah_bast_tersimpan_ber_occ_idempoten_dan_terkunci_saat_ttd(klien, dbx):  # noqa: F811
    from portal_bast_validitas import sidik_isi_bast
    bid = klien.post("/bast", json=_isian()).json()["id"]

    def dok():
        return _jalan(dbx.bast_serah_terima.find_one({"id": bid}))
    awal = dok()
    d = Document(io.BytesIO(klien.get(f"/bast/{bid}/docx").content))
    # Unggah tanpa suntingan tidak menulis apa pun.
    assert _kirim(klien, bid, _bytes(d), kunci="k0").json()["perubahan"]["berubah"] is False
    assert dok() == awal
    _sisip(next(p for p in d.paragraphs if p.text.endswith("PENUTUP")), "Butir susulan resmi.")
    data = _bytes(d)
    r = _kirim(klien, bid, data)
    assert r.status_code == 200 and r.json()["version"] == 2, r.text
    assert _kirim(klien, bid, data).json() == r.json()
    assert _kirim(klien, bid, data, kunci="k2").status_code == 409
    kini = dok()
    assert kini["naskah_version"] == 2 and len(kini["operasi_naskah"]) == 1
    assert sidik_isi_bast(kini) != sidik_isi_bast(awal)
    assert kini["portal_otomasi"]["version"] == awal["portal_otomasi"]["version"] + 1
    assert "Butir susulan resmi." in _teks_pdf(klien.get(f"/bast/{bid}/pdf").content)
    _jalan(dbx.signature_requests.insert_one(
        {"id": "sr", "doc_type": "bast", "doc_ref": bid, "status": "aktif"}))
    terkunci = _kirim(klien, bid, data, versi=2, kunci="k3")
    assert terkunci.status_code == 409 and "Revisi" in terkunci.json()["detail"]
    klien.app.dependency_overrides[rb.require_writer_satker] = lambda: {**USER, "kode_satker": "lain"}
    assert _kirim(klien, bid, data, versi=2, kunci="k4").status_code == 403


def test_spesimen_ttd_tidak_ikut_ke_docx(klien, dbx, monkeypatch):  # noqa: F811
    import shared_utils as su

    async def terlarang(_id):
        raise AssertionError("spesimen TTD diambil untuk DOCX")
    monkeypatch.setattr(su, "ambil_ttd_img", terlarang)
    _unduh(klien, _isian(jenis="mutasi_pengguna", pihak_pertama=rb.PihakIn(nama="Lama")))


def test_kop_berlogo_ikut_ke_docx(klien, dbx):  # noqa: F811
    import base64
    from PIL import Image
    f = io.BytesIO()
    Image.new("RGBA", (40, 40), (0, 0, 90, 120)).save(f, "PNG")
    logo = "data:image/png;base64," + base64.b64encode(f.getvalue()).decode()
    _jalan(dbx.report_settings.update_one({"type": "global"}, {"$set": {"logo_url": logo}}))
    isian = _isian()
    d = _unduh(klien, isian)
    assert len(d.part.package.image_parts) == 1
    assert _baca(klien, isian, d).json()["peringatan"] == []


def test_properti_tabel_docx_mengikuti_urutan_skema_word(klien):
    """Word (berbeda dari LibreOffice) dapat menolak berkas yang urutannya salah."""
    urut = ["tblStyle", "tblW", "jc", "tblInd", "tblBorders", "shd", "tblLayout",
            "tblCellMar", "tblLook"]
    for t in _unduh(klien, _isian(**JENIS[5])).element.body.iter(bn._W + "tblPr"):
        posisi = [urut.index(x.tag.split("}")[1]) for x in t]
        assert posisi == sorted(posisi)
