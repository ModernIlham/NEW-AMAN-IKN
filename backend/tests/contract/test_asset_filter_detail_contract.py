"""The added filters select the same assets for read and output routes."""
import uuid

import httpx
import pytest

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="session")]


async def test_detail_filters_agree_across_list_stats_selection_and_exports(contract):
    activity = "detail-" + uuid.uuid4().hex
    satker = contract.users["a"]["kode_satker"]
    await contract.db.inventory_activities.insert_one({"id": activity, "kode_satker": satker,
                                                        "nama_kegiatan": "Uji filter detail"})
    common = {"activity_id": activity, "asset_code": "3010101010", "category": "Meja",
              "status": "Aktif", "condition": "Baik", "purchase_price": "50",
              "koordinat_latitude": "-0.95", "koordinat_longitude": "117.02",
              "pengguna_nip": "0123", "pengguna_jabatan": "Kepala Unit A",
              "pengguna_melekat_ke": "Operasional", "operasional_jenis": "Kegiatan/Acara/Kebutuhan",
              "stiker_ukuran": "besar", "garansi_hingga": "2027-12-31T12:00:00",
              "garansi_jenis": "Pabrikan dan servis", "temuan_pencatatan": "Kodefikasi Tidak Sesuai Fisik"}
    variasi = [("Aset dipilih", {}), ("Nomor mirip", {"pengguna_nip": "01234"}),
               ("Garansi lewat", {"garansi_hingga": "2028-01-01"}), ("Ukuran berbeda", {"stiker_ukuran": "Sedang"}),
               ("SK lama", {})]
    rows = [{**common, **diff, "id": f"{activity}-{i}", "asset_name": nama, "NUP": str(i + 1)}
            for i, (nama, diff) in enumerate(variasi)]
    await contract.db.assets.insert_many(rows)
    await contract.db.psp.insert_many([
        {"id": activity + "-sk1", "kode_satker": satker, "nomor_sk": "KEP/UJI.123",
         "tanggal_sk": "2026-01-01", "status_pengajuan": "ditetapkan",
         "aset": [{"asset_id": row["id"]} for row in rows]},
        {"id": activity + "-sk2", "kode_satker": satker, "nomor_sk": "KEP/BARU",
         "tanggal_sk": "2026-02-01", "status_pengajuan": "ditetapkan",
         "aset": [{"asset_id": rows[-1]["id"]}]},
    ])
    params = {"activity_id": activity, "pegawai_nip": "0123", "nomor_psp": "uji.123",
              "pengguna_melekat_ke": "Operasional", "pengguna_jabatan": "unit a",
              "operasional_jenis": "Unit/Tempat/Tugas", "stiker_ukuran": ["Besar", "Kecil"],
              "garansi_dari": "2027-01-01", "garansi_sampai": "2027-12-31",
              "garansi_jenis": "pabrikan", "temuan_pencatatan": "Kodefikasi Tidak Sesuai Fisik"}
    h = contract.headers["a"]
    ids = [rows[0]["id"]]

    async def get(path, argumen=params):
        r = await contract.http.get(path, params=argumen, headers=h)
        assert r.status_code == 200, (path, r.status_code)
        return r

    daftar = (await get("/api/assets")).json()
    assert [a["id"] for a in daftar["items"]] == ids
    assert daftar["items"][0]["psp"]["no_psp"] == "KEP/UJI.123"
    assert (await get("/api/assets/stats")).json()["total_assets"] == 1
    assert (await get("/api/assets/all-ids")).json()["ids"] == ids
    assert (await get("/api/stiker/rekap-ukuran")).json()["besar"] == 1
    info = (await get(f"/api/inventory-activities/{activity}/executive-data-info")).json()
    assert info["total_assets"] == 1
    # Dedicated loopback client: unrelated export tests exercise the shared
    # per-IP limits from the fixture's default address.
    transport = httpx.ASGITransport(app=contract.app, client=("127.0.0.77", 0))
    async with httpx.AsyncClient(transport=transport, base_url="http://contract") as client:
        for path in ("/api/export/geo", "/api/export/csv"):
            response = await client.get(path, params=params, headers=h)
            assert response.status_code == 200, (path, response.status_code)
            assert "Aset dipilih" in response.text and all(nama not in response.text for nama, _diff in variasi[1:])
