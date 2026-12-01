"""Sesi opname persediaan ber-tanggal cut-off (permintaan pemilik 1 Des 2026).

Skenario inti: opname dihitung per 31 Des (buku 10, fisik 8), tetapi baru
dicatat 5 Jan; di antaranya ada barang keluar 3 (2 Jan). Dulu opname per
barang membandingkan fisik 8 dengan buku HARI INI (7) → "lebih 1", dibukukan
5 Jan. Yang benar: kurang 2 per 31 Des, stok kini 7 − 2 = 5.
"""
import asyncio

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import shared_utils
from persediaan_utils import stok_buku_per_tanggal, tanggal_wib, timestamp_akhir_hari_wib

ADMIN = {"username": "admin.satker", "role": "admin", "kode_satker": ""}
PETUGAS = {"username": "petugas", "role": "admin", "kode_satker": ""}


def run(coro):
    return asyncio.run(coro)


def test_stok_buku_per_tanggal():
    jurnal = [{"arah": "keluar", "jumlah": 3, "timestamp": "2027-01-02T03:00:00+00:00"},
              {"arah": "masuk", "jumlah": 5, "timestamp": "2027-01-03T03:00:00+00:00"},
              {"arah": "keluar", "jumlah": 1, "timestamp": "2026-12-20T03:00:00+00:00"},
              {"arah": "hapus", "jumlah": 4, "timestamp": "2027-01-04T03:00:00+00:00"}]
    # stok kini 9 = 10 (31 Des) − 3 + 5 + 0 (hapus tak mengubah kuantitas)
    assert stok_buku_per_tanggal(12, jurnal, "2026-12-31") == 10
    # 23:30 WIB tanggal 31 masih milik tanggal 31.
    assert stok_buku_per_tanggal(5, [{"arah": "masuk", "jumlah": 5,
                                      "timestamp": "2026-12-31T16:30:00+00:00"}], "2026-12-31") == 5
    assert tanggal_wib(timestamp_akhir_hari_wib("2026-12-31")) == "2026-12-31"


@pytest.fixture
def ctx(monkeypatch):
    import routes.persediaan as rps
    import routes.persediaan_opname_sesi as ros
    from tests.unit.test_siklus_bmn_e2e import _tambal_find_and_modify
    _tambal_find_and_modify(monkeypatch)
    db = AsyncMongoMockClient()["opname_sesi"]
    for m in (rps, ros, shared_utils):
        monkeypatch.setattr(m, "db", db)
    monkeypatch.setattr(ros, "today_wib", lambda: "2027-01-05")

    async def _diam(*a, **k):
        return None
    monkeypatch.setattr(ros, "log_audit", _diam)
    return db, ros


async def _seed(db):
    await db.persediaan.insert_many([
        {"id": "kertas", "kode_satker": "", "kode_barang": "1010301001", "nup": "1",
         "nama_barang": "Kertas A4", "satuan": "rim", "stok": 7, "version": 1,
         "created_at": "2026-07-01T00:00:00+00:00",
         "batches": [{"id": "L1", "tanggal": "2026-07-01", "qty": 7, "harga": 50000, "sisa": 7}]},
        {"id": "tinta", "kode_satker": "", "kode_barang": "1010302001", "nup": "1",
         "nama_barang": "Tinta", "satuan": "botol", "stok": 4, "version": 1,
         "created_at": "2026-07-01T00:00:00+00:00",
         "batches": [{"id": "L2", "tanggal": "2026-07-01", "qty": 4, "harga": 20000, "sisa": 4}]},
        # Barang yang baru ada sesudah cut-off tidak ikut sesi.
        {"id": "baru", "kode_satker": "", "kode_barang": "1010303001", "nup": "1",
         "nama_barang": "Map", "satuan": "buah", "stok": 2, "version": 1,
         "created_at": "2027-01-03T02:00:00+00:00", "batches": []},
    ])
    await db.transaksi_persediaan.insert_one(
        {"id": "k1", "persediaan_id": "kertas", "arah": "keluar", "jumlah": 3,
         "jenis": "pemakaian", "timestamp": "2027-01-02T03:00:00+00:00"})


def test_sesi_cutoff_membukukan_selisih_per_tanggal_cutoff(ctx):
    db, ros = ctx

    async def skenario():
        await _seed(db)
        sesi = await ros.buka_sesi(ros.SesiIn(tanggal_cutoff="2026-12-31"), user=PETUGAS)
        d = await ros.detail_sesi(sesi["id"], _user=PETUGAS)
        assert d["total"] == 2                                   # "baru" tak ikut
        buku = {b["persediaan_id"]: b["stok_buku_cutoff"] for b in d["items"]}
        assert buku == {"kertas": 10, "tinta": 4}

        with pytest.raises(HTTPException) as e:                  # alasan wajib
            await ros.isi_hasil(sesi["id"], ros.HasilSesiIn(
                persediaan_id="kertas", stok_fisik=8, stok_buku_cutoff=10), user=PETUGAS)
        assert e.value.status_code == 400
        await ros.isi_hasil(sesi["id"], ros.HasilSesiIn(
            persediaan_id="kertas", stok_fisik=8, alasan="Rusak terkena air",
            stok_buku_cutoff=10), user=PETUGAS)

        with pytest.raises(HTTPException) as e:                  # belum lengkap
            await ros.finalisasi_sesi(sesi["id"], admin=ADMIN)
        assert "1 dari 2 barang belum dihitung" in e.value.detail
        await ros.isi_hasil(sesi["id"], ros.HasilSesiIn(
            persediaan_id="tinta", stok_fisik=4, stok_buku_cutoff=4), user=PETUGAS)

        r = await ros.finalisasi_sesi(sesi["id"], admin=ADMIN)
        assert r["selisih"] == 1
        kertas = await db.persediaan.find_one({"id": "kertas"})
        assert kertas["stok"] == 5                               # 7 − 2
        j = await db.transaksi_persediaan.find_one({"jenis": "opname"})
        assert (j["arah"], j["jumlah"], j["kode_sakti"]) == ("keluar", 2, "P01")
        assert tanggal_wib(j["timestamp"]) == "2026-12-31"       # periode benar
        assert (j["stok_sebelum"], j["stok_sesudah"]) == (10, 8)
        hasil = [h async for h in db.opname_persediaan_hasil.find({"sesi_id": sesi["id"]})]
        assert {h["status"] for h in hasil} == {"final"} and len(hasil) == 2
        assert (await db.opname_persediaan_sesi.find_one({"id": sesi["id"]}))["status"] == "final"
        with pytest.raises(HTTPException):                       # tidak dobel
            await ros.finalisasi_sesi(sesi["id"], admin=ADMIN)
    run(skenario())


def test_buka_sesi_ditolak_bila_masa_depan_ganda_atau_periode_terkunci(ctx):
    db, ros = ctx

    async def skenario():
        await _seed(db)
        with pytest.raises(HTTPException) as e:
            await ros.buka_sesi(ros.SesiIn(tanggal_cutoff="2027-02-01"), user=PETUGAS)
        assert e.value.status_code == 400
        await db.periode_pelaporan.insert_one(
            {"id": "p", "kode_satker": "", "tahun": 2026, "semester": 2,
             "label": "Semester II 2026", "status": "terkunci"})
        with pytest.raises(HTTPException) as e:
            await ros.buka_sesi(ros.SesiIn(tanggal_cutoff="2026-12-31"), user=PETUGAS)
        assert e.value.status_code == 423
        await ros.buka_sesi(ros.SesiIn(tanggal_cutoff="2027-01-05"), user=PETUGAS)
        with pytest.raises(HTTPException) as e:
            await ros.buka_sesi(ros.SesiIn(tanggal_cutoff="2027-01-04"), user=PETUGAS)
        assert e.value.status_code == 409
    run(skenario())


def test_draf_sesi_tidak_dihitung_cakupan_dan_batal_menghapusnya(ctx, monkeypatch):
    db, ros = ctx
    import routes.persediaan as rps
    monkeypatch.setattr(rps, "today_wib", lambda: "2026-12-31")

    async def skenario():
        await _seed(db)
        await db.persediaan.delete_one({"id": "baru"})
        sesi = await ros.buka_sesi(ros.SesiIn(tanggal_cutoff="2026-12-31"), user=PETUGAS)
        await ros.isi_hasil(sesi["id"], ros.HasilSesiIn(persediaan_id="tinta", stok_fisik=4),
                            user=PETUGAS)
        s = await rps.opname_status(_user=PETUGAS)
        assert s["diopname"] == 0                                # draf belum dihitung
        await ros.batal_sesi(sesi["id"], user=PETUGAS)
        assert await db.opname_persediaan_hasil.count_documents({"sesi_id": sesi["id"]}) == 0
    run(skenario())


def test_finalisasi_oleh_pembuka_ditolak_bila_wajib_persetujuan(ctx):
    db, ros = ctx

    async def skenario():
        await _seed(db)
        await db.report_settings.insert_one({"type": "global", "persediaan_wajib_persetujuan": True})
        sesi = await ros.buka_sesi(ros.SesiIn(tanggal_cutoff="2026-12-31"), user=ADMIN)
        with pytest.raises(HTTPException) as e:
            await ros.finalisasi_sesi(sesi["id"], admin=ADMIN)
        assert e.value.status_code == 403
    run(skenario())
