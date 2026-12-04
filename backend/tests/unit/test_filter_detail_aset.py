import pytest
from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

from asset_filter_details import DetailFilterAset, baca_detail_filter_aset
from routes import assets as ra

USER = {"kode_satker": "527010", "role": "admin"}


def test_query_parameters_repeated_and_shared_with_export():
    app = FastAPI()

    @app.get("/")
    def baca(tambahan: DetailFilterAset = Depends(baca_detail_filter_aset)):
        return tambahan

    r = TestClient(app).get("/", params=[("stiker_ukuran", "Besar"), ("stiker_ukuran", "kecil"),
        ("pengguna_melekat_ke", "Operasional"), ("pegawai_nip", "00123"),
        ("operasional_jenis", "Unit/Tempat/Tugas"), ("temuan_pencatatan", "Lokasi Tercatat Tidak Sesuai")])
    assert r.status_code == 200
    data = DetailFilterAset.model_validate(r.json())
    from routes.exports import filter_aset_ekspor
    q = ra.build_asset_search_query(tambahan=data)
    assert q == filter_aset_ekspor(tambahan=data)
    assert q["$and"] == [{"pengguna_nip": "00123"}]
    assert q["pengguna_melekat_ke"] == "Operasional"
    assert q["operasional_jenis"]["$in"][0].fullmatch("Kegiatan / Acara / Kebutuhan")
    assert not q["stiker_ukuran"]["$in"][0].fullmatch("Besar sekali")


def test_garansi_lit_rentang_inklusif_dan_penolakan_rentang_terbalik():
    q = ra.build_asset_search_query(tambahan=DetailFilterAset(
        garansi_dari="2027-01-02", garansi_sampai="2027-02-03", garansi_jenis="Toko (A)",
        pengguna_jabatan="Kepala [Unit]"))
    assert q["garansi_hingga"]["$gte"] == "2027-01-02"
    assert "2027-02-03T16:00:00" < q["garansi_hingga"]["$lte"] < "2027-02-04"
    assert q["garansi_jenis"]["$regex"] == r"Toko\ \(A\)"
    assert q["pengguna_jabatan"]["$regex"] == r"Kepala\ \[Unit\]"
    with pytest.raises(HTTPException):
        ra.build_asset_search_query(tambahan=DetailFilterAset(garansi_dari="2027-02-04", garansi_sampai="2027-02-03"))


@pytest.mark.asyncio
async def test_psp_matches_what_is_displayed_and_keeps_other_constraints(monkeypatch):
    db = AsyncMongoMockClient()["uji"]
    monkeypatch.setattr(ra, "db", db)
    await db.inventory_activities.insert_many([
        {"id": "keg", "kode_satker": "527010"}, {"id": "keg-lain", "kode_satker": "999999"},
    ])
    siman = {"kode_satker": "527010", "kode_satker_aset": "527010", "referensi": {"no_psp": "SK/123"}}
    await db.assets.insert_many([
        {"id": "resmi", "activity_id": "keg", "status": "Aktif"},
        {"id": "siman", "activity_id": "keg", "status": "Aktif", "siman": siman},
        {"id": "dikalahkan", "activity_id": "keg", "status": "Aktif", "siman": siman},
        {"id": "draft", "activity_id": "keg", "status": "Aktif"},
        {"id": "beda-status", "activity_id": "keg", "status": "Nonaktif", "siman": siman},
        {"id": "pindah-satker", "activity_id": "keg", "status": "Aktif", "siman": {**siman, "kode_satker_aset": "999999"}},
        {"id": "acuan-satker-lain", "activity_id": "keg", "status": "Aktif"},
        {"id": "kegiatan-lain", "activity_id": "keg-lain", "status": "Aktif", "siman": siman},
    ])

    def sk(aid, nomor, waktu, status="ditetapkan", satker="527010"):
        return {"kode_satker": satker, "nomor_sk": nomor, "tanggal_sk": waktu,
                "status_pengajuan": status, "aset": [{"asset_id": aid}]}

    await db.psp.insert_many([
        sk("resmi", "SK/123-A", "2026-01-01"),
        sk("dikalahkan", "SK/123-LAMA", "2025-01-01"),
        sk("dikalahkan", "SK/999-BARU", "2026-01-01"),
        sk("draft", "SK/123-DRAF", "2026-01-01", status="draf"),
        sk("acuan-satker-lain", "SK/123", "2026-01-01", satker="999999"),
    ])
    asal = {"activity_id": "keg", "status": "Aktif", "$and": [{"id": {"$ne": "kegiatan-lain"}}]}
    q = await ra.terapkan_filter_psp(USER, asal, "sk/123")
    assert sorted([a["id"] async for a in db.assets.find(q)]) == ["resmi", "siman"]
    assert asal["$and"] == [{"id": {"$ne": "kegiatan-lain"}}]
