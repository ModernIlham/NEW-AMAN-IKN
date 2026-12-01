"""Review alur pemanfaatan aset (permintaan pemilik 1 Des 2026).

Kendala yang diuji:
  1. Kandidat idle menyembunyikan aset yang perjanjiannya SUDAH berakhir
     (filter membaca field `status` yang tidak pernah disimpan).
  2. Satu aset bisa terikat dua perjanjian yang periodenya beririsan.
  3. Aset yang sudah dihapus bisa dimanfaatkan.
  4. Aset yang masih disewakan bisa dihapus/dipindahtangankan.
  5. Tanggal berakhir bisa dimajukan lewat suntingan — termasuk BGS/BSG yang
     tidak dapat diperpanjang — melewati usulan perpanjangan.
  6. Kontribusi tahunan bisa dicatat untuk tahun di luar masa perjanjian.
"""
import asyncio

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import routes.pemanfaatan as rm
import shared_utils
from tests.unit.test_siklus_bmn_e2e import _tambal_find_and_modify, _unwrap

ADMIN = {"username": "admin", "role": "admin", "kode_satker": ""}


def run(coro):
    return asyncio.run(coro)


@pytest.fixture
def dbx(monkeypatch):
    _tambal_find_and_modify(monkeypatch)
    db = AsyncMongoMockClient()["pemanfaatan_alur"]
    for m in (rm, shared_utils):
        monkeypatch.setattr(m, "db", db)

    async def _filter(q):
        return {**(q or {}), "dihapus": {"$ne": True}}
    monkeypatch.setattr(shared_utils, "filter_aset_perhitungan", _filter)

    async def _diam(*a, **k):
        return None
    monkeypatch.setattr(rm, "log_audit", _diam)
    return db


async def _seed(db):
    await db.assets.insert_many([
        {"id": "gedung", "asset_code": "4010101001", "NUP": "1", "asset_name": "Gedung Serbaguna",
         "activity_id": "", "status": "Nonaktif", "user": ""},
        {"id": "lama", "asset_code": "4010101001", "NUP": "2", "asset_name": "Gudang Lama",
         "activity_id": "", "dihapus": True}])


def _p(**kw):
    d = dict(asset_id="gedung", bentuk="sewa", mitra="CV Mitra", mulai="2026-01-01",
             berakhir="2027-12-31", nilai=50_000_000, nomor_persetujuan="S-1",
             nomor_perjanjian="PKS-1", ntpn="NTPN1")
    d.update(kw)
    return rm.PemanfaatanIn(**d)


def test_kandidat_idle_menampilkan_aset_yang_perjanjiannya_berakhir(dbx):
    async def skenario():
        await _seed(dbx)
        await _unwrap(rm.buat_pemanfaatan)(_p(mulai="2020-01-01", berakhir="2021-12-31"), user=ADMIN)
        r = await _unwrap(rm.kandidat_idle_pemanfaatan)(_user=ADMIN)
        assert [k["asset_id"] for k in r["kandidat"]] == ["gedung"]
        await _unwrap(rm.buat_pemanfaatan)(_p(), user=ADMIN)       # aktif → tak ditawarkan
        r = await _unwrap(rm.kandidat_idle_pemanfaatan)(_user=ADMIN)
        assert r["kandidat"] == []
    run(skenario())


def test_perjanjian_tumpang_tindih_ditolak_kecuali_sebagian_objek(dbx):
    async def skenario():
        await _seed(dbx)
        await _unwrap(rm.buat_pemanfaatan)(_p(), user=ADMIN)
        with pytest.raises(HTTPException) as e:
            await _unwrap(rm.buat_pemanfaatan)(_p(mitra="PT Lain", mulai="2027-06-01",
                                                   berakhir="2028-06-01"), user=ADMIN)
        assert e.value.status_code == 409 and "beririsan" in e.value.detail
        # Periode tidak beririsan → boleh.
        await _unwrap(rm.buat_pemanfaatan)(_p(mitra="PT Lain", mulai="2028-01-01",
                                               berakhir="2029-12-31"), user=ADMIN)
        # Perjanjian atas SEBAGIAN objek (satu ruang) boleh berdampingan.
        await _unwrap(rm.buat_pemanfaatan)(_p(mitra="Koperasi", objek_sebagian=True,
                                               mulai="2026-03-01", berakhir="2026-12-31"),
                                            user=ADMIN)
    run(skenario())


def test_aset_dihapus_tidak_dapat_dimanfaatkan(dbx):
    async def skenario():
        await _seed(dbx)
        with pytest.raises(HTTPException) as e:
            await _unwrap(rm.buat_pemanfaatan)(_p(asset_id="lama"), user=ADMIN)
        assert e.value.status_code == 400 and "dihapus" in e.value.detail
    run(skenario())


def test_usulan_bentrok_dicek_saat_dibuat_dan_saat_perjanjian(dbx):
    async def skenario():
        await _seed(dbx)
        u = await _unwrap(rm.buat_usulan_pemanfaatan)(rm.UsulanPemanfaatanIn(
            asset_id="gedung", bentuk="sewa", mitra="CV A", mulai="2026-01-01",
            berakhir="2026-12-31"), user=ADMIN)
        # Usulan kedua atas objek & periode sama ditolak sejak awal.
        with pytest.raises(HTTPException) as e:
            await _unwrap(rm.buat_usulan_pemanfaatan)(rm.UsulanPemanfaatanIn(
                asset_id="gedung", bentuk="sewa", mitra="CV B", mulai="2026-06-01",
                berakhir="2027-06-01"), user=ADMIN)
        assert e.value.status_code == 409 and "usulan" in e.value.detail
        T = rm.TransisiUsulanPemanfaatanIn
        await _unwrap(rm.transisi_usulan_pemanfaatan)(u["id"], T(status="diajukan", nomor_dokumen="U-1"), admin=ADMIN)
        await _unwrap(rm.transisi_usulan_pemanfaatan)(u["id"], T(status="disetujui", nomor_dokumen="S-1"), admin=ADMIN)
        # Sementara itu perjanjian lain telanjur dicatat langsung di register.
        await dbx.pemanfaatan.insert_one({"id": "x", "asset_id": "gedung", "bentuk": "sewa",
                                          "mitra": "PT Kilat", "mulai": "2026-05-01",
                                          "berakhir": "2026-08-01"})
        with pytest.raises(HTTPException) as e:
            await _unwrap(rm.transisi_usulan_pemanfaatan)(
                u["id"], T(status="perjanjian", nomor_dokumen="PKS-9"), admin=ADMIN)
        assert e.value.status_code == 409
        assert (await dbx.pemanfaatan_usulan.find_one({"id": u["id"]}))["status"] == "disetujui"
    run(skenario())


def test_aset_yang_masih_dimanfaatkan_tidak_bisa_dilepas(dbx):
    async def skenario():
        await _seed(dbx)
        await _unwrap(rm.buat_pemanfaatan)(_p(berakhir="2099-12-31", mulai="2095-01-01"), user=ADMIN)
        with pytest.raises(HTTPException) as e:
            await shared_utils.pastikan_tidak_dimanfaatkan(["gedung"], "diusulkan penghapusan")
        assert e.value.status_code == 409 and "Akhiri perjanjian" in e.value.detail
    run(skenario())


def test_perjanjian_berakhir_tidak_menghalangi_pelepasan(dbx):
    async def skenario():
        await _seed(dbx)
        await _unwrap(rm.buat_pemanfaatan)(_p(mulai="2020-01-01", berakhir="2021-12-31"), user=ADMIN)
        await shared_utils.pastikan_tidak_dimanfaatkan(["gedung"], "diusulkan penghapusan")
    run(skenario())


def test_tanggal_berakhir_tidak_bisa_dimajukan_lewat_suntingan(dbx):
    async def skenario():
        await _seed(dbx)
        bgs = await _unwrap(rm.buat_pemanfaatan)(_p(bentuk="bgs_bsg", ntpn=""), user=ADMIN)
        with pytest.raises(HTTPException) as e:
            await _unwrap(rm.ubah_pemanfaatan)(bgs["id"], _p(bentuk="bgs_bsg", ntpn="",
                                                              berakhir="2030-12-31"), user=ADMIN)
        assert e.value.status_code == 409 and "tidak dapat diperpanjang" in e.value.detail
        # Perjanjian dari usulan → wajib lewat usulan perpanjangan.
        await dbx.pemanfaatan.update_one({"id": bgs["id"]}, {"$set": {"bentuk": "sewa",
                                                                      "usulan_id": "u1"}})
        with pytest.raises(HTTPException) as e:
            await _unwrap(rm.ubah_pemanfaatan)(bgs["id"], _p(berakhir="2028-06-30"), user=ADMIN)
        assert "Usulan Perpanjangan" in e.value.detail
        # Koreksi yang tidak memajukan tanggal tetap boleh.
        r = await _unwrap(rm.ubah_pemanfaatan)(bgs["id"], _p(nilai=60_000_000), user=ADMIN)
        assert r["nilai"] == 60_000_000
    run(skenario())


def test_kontribusi_di_luar_masa_perjanjian_ditolak(dbx):
    async def skenario():
        await _seed(dbx)
        p = await _unwrap(rm.buat_pemanfaatan)(_p(bentuk="ksp", ntpn="", kontribusi_tahunan=10_000_000,
                                                   mulai="2025-01-01", berakhir="2026-12-31"),
                                                user=ADMIN)
        with pytest.raises(HTTPException) as e:
            await _unwrap(rm.catat_kontribusi)(p["id"], rm.KontribusiIn(tahun="2024", ntpn="N1"), user=ADMIN)
        assert e.value.status_code == 400 and "di luar masa perjanjian" in e.value.detail
        await _unwrap(rm.catat_kontribusi)(p["id"], rm.KontribusiIn(tahun="2025", ntpn="N1"), user=ADMIN)
    run(skenario())
