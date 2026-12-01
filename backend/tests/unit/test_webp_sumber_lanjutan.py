"""Treatment foto berkelanjutan di MANA PUN foto masuk (permintaan pemilik
1 Des 2026). Sebelum ini konverter latar hanya mengenal foto aset, pegawai,
dan foto inline; foto orang luar dan foto bukti lampiran modul siklus hanya
dikompres sekali saat unggah — tak pernah menjadi WebP, tak pernah melewati
Tinify, tak pernah dikompres ulang.
"""
from datetime import datetime, timezone

import pytest
from bson import ObjectId

import webp_converter as wc
from tests.unit.test_webp_progres import _gambar, _meta, dunia  # noqa: F401


def _sumber(nama):
    return next(s for s in wc.SUMBER if s["nama"] == nama)


def test_registry_mencakup_sumber_baru_dan_mengecualikan_arsip():
    nama = {s["nama"] for s in wc.SUMBER}
    assert {"pegawai_luar", "pegawai_luar_asli", "lampiran_foto",
            "pegawai_luar_ulang", "pegawai_luar_asli_ulang", "lampiran_foto_ulang"} <= nama
    # Arsip dokumen resmi tidak boleh tersentuh.
    for kind in ("psp", "pemanfaatan", "bast", "foto_serah_terima", "persetujuan_aset",
                 "dokumen_kepemilikan", "pengadaan", "lpb", "sppb"):
        assert kind not in wc.LAMPIRAN_FOTO


@pytest.mark.asyncio
async def test_lampiran_foto_insidentil_dikonversi_dan_rujukan_diperbarui(dunia):
    d = dunia
    # Ubah blob uji menjadi lampiran foto insidentil Wasdal.
    d.mem["fs.files"].update_one({"_id": ObjectId(d.lama)}, {"$set": {
        "filename": "insiden.jpg", "metadata.kind": "insidentil", "metadata.tiket_id": "T1"}})
    d.mem.assets.delete_many({})
    d.mem.pemantauan_insidentil.insert_one({"id": "T1", "lampiran": [
        {"file_id": "lain", "filename": "dok.pdf", "content_type": "application/pdf"},
        {"file_id": d.lama, "filename": "insiden.jpg", "content_type": "image/jpeg"}]})
    assert await wc._proses_satu(_sumber("lampiran_foto"), cadangan=0) == "sukses"
    t = d.mem.pemantauan_insidentil.find_one({"id": "T1"})
    assert t["lampiran"][0]["file_id"] == "lain"                 # entri lain utuh
    assert t["lampiran"][1]["file_id"] == d.baru
    assert t["lampiran"][1]["content_type"] == "image/webp"
    assert t["lampiran"][1]["filename"].endswith(".webp")
    meta = _meta(d, d.baru)
    assert meta["kind"] == "insidentil" and meta["tiket_id"] == "T1"
    d.hapus.assert_awaited_once_with(d.lama)
    # Blob baru masuk antrean kompres ULANG (pola sama dengan foto aset).
    ulang = _sumber("lampiran_foto_ulang")
    assert d.mem["fs.files"].find_one({"$and": [{"_id": ObjectId(d.baru)}, ulang["query"]]})


@pytest.mark.asyncio
async def test_foto_pegawai_luar_dikonversi(dunia):
    d = dunia
    d.mem["fs.files"].update_one({"_id": ObjectId(d.lama)}, {"$set": {
        "filename": "pegawai_luar_X.jpg", "metadata.jenis": "foto_pegawai_luar",
        "metadata.pegawai_luar_id": "X"}})
    d.mem.assets.delete_many({})
    d.mem.pegawai_luar.insert_one({"id": "X", "foto_file_id": d.lama})
    assert await wc._proses_satu(_sumber("pegawai_luar"), cadangan=0) == "sukses"
    assert d.mem.pegawai_luar.find_one({"id": "X"})["foto_file_id"] == d.baru


@pytest.mark.asyncio
async def test_lampiran_yatim_tidak_membakar_kuota(dunia):
    d = dunia
    d.mem["fs.files"].update_one({"_id": ObjectId(d.lama)}, {"$set": {
        "metadata.kind": "pemusnahan", "metadata.ba_id": "B-hilang"}})
    d.mem.assets.delete_many({})
    assert await wc._proses_satu(_sumber("lampiran_foto")) == "yatim"
    d.api.assert_not_awaited()


@pytest.mark.asyncio
async def test_blob_masih_dirujuk_lampiran_tidak_dihapus(dunia):
    d = dunia
    d.mem.usulan_penghapusan.insert_one({"id": "U", "lampiran": [{"file_id": "F1"}]})
    assert await wc._masih_dirujuk("F1") is True
    d.mem.pegawai_luar.insert_one({"id": "Y", "foto_asli_file_id": "F2"})
    assert await wc._masih_dirujuk("F2") is True
    assert await wc._masih_dirujuk("F3") is False
