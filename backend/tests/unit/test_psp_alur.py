"""Alur PSP sebagai wadah PERMOHONAN dan ARSIP SK bertanda tangan
(review pemilik 1 Des 2026). BAST PSP dihapus: bukan syarat permohonan
maupun keluaran yang dibutuhkan.

Kendala yang diuji:
  1. Operator tak bisa mengajukan usulan (403) padahal tombol tampil.
  2. Usulan yang dikembalikan tak bisa diperbaiki selain lampirannya.
  3. Satu aset bisa tercakup dua usulan/SK PSP sekaligus.
  4. Aset yang sudah dihapus bisa diusulkan PSP.
  5. Penetapan tanpa arsip SK bertanda tangan; arsip satu-satunya bisa
     terhapus.
"""
import asyncio

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import routes.penggunaan as rp
import shared_utils
from tests.unit.test_siklus_bmn_e2e import _tambal_find_and_modify, _unwrap

ADMIN = {"username": "admin", "role": "admin", "kode_satker": ""}
OPERATOR = {"username": "operator", "role": "user", "kode_satker": ""}


def run(coro):
    return asyncio.run(coro)


@pytest.fixture
def dbx(monkeypatch):
    _tambal_find_and_modify(monkeypatch)
    db = AsyncMongoMockClient()["psp_alur"]
    for m in (rp, shared_utils):
        monkeypatch.setattr(m, "db", db)

    async def _filter(q):  # mongomock tak mengenal $not+$regex (filter dummy)
        return {**(q or {}), "dihapus": {"$ne": True}}
    monkeypatch.setattr(shared_utils, "filter_aset_perhitungan", _filter)
    return db


async def _seed(db):
    await db.assets.insert_many([
        {"id": f"a{i}", "asset_code": "3050102001", "NUP": str(i), "asset_name": f"Laptop {i}",
         "activity_id": ""} for i in (1, 2, 3)])
    await db.assets.update_one({"id": "a3"}, {"$set": {"dihapus": True}})


async def _usulan(ids=("a1",), jenis="psp"):
    return await _unwrap(rp.catat_psp)(rp.PspIn(
        jenis=jenis, sebagai_draf=True, asset_ids=list(ids)), user=OPERATOR)


def _t(status, **kw):
    return rp.TransisiPengajuanIn(status=status, **kw)


async def _arsipkan(db, sk_id):
    await db.psp.update_one({"id": sk_id}, {"$push": {"lampiran": {
        "file_id": "f-sk", "filename": "SK.pdf", "jenis": "sk_psp"}}})


def test_bast_psp_sudah_tidak_ada():
    assert not hasattr(rp, "bast_psp_pdf")
    assert not any("bast-pdf" in getattr(r, "path", "") for r in rp.penggunaan_router.routes)


def test_alur_usulan_ajukan_ubah_tetapkan_dengan_arsip(dbx):
    async def skenario():
        await _seed(dbx)
        sk = await _usulan()
        assert sk["status_pengajuan"] == "draf"
        # Operator boleh mengajukan; penetapan tetap admin.
        await _unwrap(rp.transisi_pengajuan_psp)(sk["id"], _t("diajukan"), admin=OPERATOR)
        with pytest.raises(HTTPException) as e:
            await _unwrap(rp.transisi_pengajuan_psp)(
                sk["id"], _t("ditetapkan", nomor_sk="KEP-1", tanggal_sk="2026-11-01"), admin=OPERATOR)
        assert e.value.status_code == 403
        # Dikembalikan → diperbaiki (aset ditambah) → diajukan lagi.
        await _unwrap(rp.transisi_pengajuan_psp)(
            sk["id"], _t("draf", catatan="Tambahkan laptop 2"), admin=ADMIN)
        ubah = await _unwrap(rp.ubah_usulan_psp)(sk["id"], rp.UbahPspIn(
            jenis="psp", keterangan="Perbaikan", asset_ids=["a1", "a2"]), user=OPERATOR)
        assert [a["asset_id"] for a in ubah["aset"]] == ["a1", "a2"]
        await _unwrap(rp.transisi_pengajuan_psp)(sk["id"], _t("diajukan"), admin=OPERATOR)
        # Penetapan tanpa arsip SK ditolak.
        with pytest.raises(HTTPException) as e:
            await _unwrap(rp.transisi_pengajuan_psp)(
                sk["id"], _t("ditetapkan", nomor_sk="KEP-1", tanggal_sk="2026-11-01"), admin=ADMIN)
        assert e.value.status_code == 400 and "ditandatangani" in e.value.detail
        await _arsipkan(dbx, sk["id"])
        hasil = await _unwrap(rp.transisi_pengajuan_psp)(
            sk["id"], _t("ditetapkan", nomor_sk="KEP-1", tanggal_sk="2026-11-01"), admin=ADMIN)
        assert hasil["status_pengajuan"] == "ditetapkan"
        # Usulan yang sudah ditetapkan tidak bisa diubah lagi.
        with pytest.raises(HTTPException) as e:
            await _unwrap(rp.ubah_usulan_psp)(sk["id"], rp.UbahPspIn(
                jenis="psp", asset_ids=["a1"]), user=OPERATOR)
        assert e.value.status_code == 409
        # Arsip satu-satunya tak bisa dihapus.
        monkey_gridfs = []
        rp.delete_document_from_gridfs, asli = (lambda fid: monkey_gridfs.append(fid)), rp.delete_document_from_gridfs
        try:
            with pytest.raises(HTTPException) as e:
                await _unwrap(rp.hapus_lampiran_psp)(sk["id"], "f-sk", _admin=ADMIN)
            assert e.value.status_code == 409
        finally:
            rp.delete_document_from_gridfs = asli
        daftar = await _unwrap(rp.daftar_psp)(_user=ADMIN)
        item = next(s for s in daftar["items"] if s["id"] == sk["id"])
        assert item["sk_terarsip"] is True
        assert daftar["ringkasan"]["sk_belum_terarsip"] == 0
        assert daftar["ringkasan"]["aset_tercakup"] == 2
    run(skenario())


def test_satu_aset_satu_psp_dan_aset_dihapus_ditolak(dbx):
    async def skenario():
        await _seed(dbx)
        await _usulan(["a1"])
        with pytest.raises(HTTPException) as e:
            await _usulan(["a1", "a2"])
        assert e.value.status_code == 409 and "sudah tercakup PSP lain" in e.value.detail
        # Jenis lain (mis. penggunaan sementara) tidak dibatasi.
        await _usulan(["a1"], jenis="penggunaan_sementara")
        with pytest.raises(HTTPException) as e:
            await _usulan(["a3"])
        assert e.value.status_code == 400 and "dihapus" in e.value.detail
    run(skenario())


def test_usulan_ditolak_membebaskan_aset(dbx):
    async def skenario():
        await _seed(dbx)
        sk = await _usulan(["a1"])
        await _unwrap(rp.transisi_pengajuan_psp)(sk["id"], _t("diajukan"), admin=OPERATOR)
        await _unwrap(rp.transisi_pengajuan_psp)(sk["id"], _t("ditolak", catatan="Tidak lengkap"),
                                                 admin=ADMIN)
        baru = await _usulan(["a1"])
        assert baru["status_pengajuan"] == "draf"
    run(skenario())


def test_sk_terbit_tanpa_arsip_ditandai(dbx):
    async def skenario():
        await _seed(dbx)
        await _unwrap(rp.catat_psp)(rp.PspIn(
            jenis="psp", nomor_sk="KEP-9", tanggal_sk="2026-10-01", asset_ids=["a2"]), user=ADMIN)
        daftar = await _unwrap(rp.daftar_psp)(_user=ADMIN)
        assert daftar["ringkasan"]["sk_belum_terarsip"] == 1
    run(skenario())
