"""Kontrak HTTP, Mongo dan GridFS untuk unggahan serta penetapan PSP."""
import asyncio
import uuid

import pytest

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="session")]


@pytest.fixture
def scan_psp():
    return b"%PDF-1.4\n% SK PSP simulasi\n%%EOF"


async def usulan(contract):
    aid = "psp-" + uuid.uuid4().hex
    await contract.db.assets.insert_one({"id": aid, "activity_id": "contract-activity-a",
        "asset_code": "3050102001", "NUP": aid, "asset_name": "Perangkat uji"})
    jalur = "/api/penggunaan/psp"
    headers = contract.headers["a"]
    resp = await contract.http.post(jalur, headers=headers, json={
        "jenis": "psp", "sebagai_draf": True, "asset_ids": [aid]})
    assert resp.status_code == 200
    url = jalur + "/" + resp.json()["id"]
    assert (await contract.http.post(url + "/status", headers=headers,
                                      json={"status": "diajukan"})).status_code == 200
    return url


async def test_tetapkan_sekali_dengan_arsip_utuh(contract, scan_psp):
    url = await usulan(contract)
    h = contract.headers["a"]
    berkas = {"file": ("SK.pdf", scan_psp, "application/pdf")}
    form = {"nomor_sk": "KEP-UJI", "tanggal_sk": "2025-12-01"}
    kirim = contract.http.post
    assert (await kirim(url + "/tetapkan", headers=contract.headers["b"], data=form, files=berkas)).status_code == 403
    assert (await kirim(url + "/tetapkan", headers=h, data=form)).status_code == 400
    invalid = await kirim(url + "/tetapkan", headers=h, data={**form, "tanggal_sk": "2999-01-01"}, files=berkas)
    assert invalid.status_code == 400
    assert (await contract.http.get(url + "/hasil", headers=h)).json()["lampiran"] == []
    hasil = await kirim(url + "/tetapkan", headers=h, data=form, files=berkas)
    assert hasil.status_code == 200
    sk = hasil.json()
    assert sk["status_pengajuan"] == "ditetapkan"
    assert len(sk["lampiran"]) == 1
    assert sk["lampiran"][0]["jenis"] == "sk_psp"
    pdf = await contract.http.get(url + "/lampiran/" + sk["lampiran"][0]["file_id"], headers=h)
    assert pdf.content == scan_psp
    assert (await kirim(url + "/tetapkan", headers=h, data=form, files=berkas)).status_code == 400
    akhir = await contract.db.psp.find_one({"id": sk["id"]})
    assert len(akhir["lampiran"]) == 1
    assert [r["status"] for r in akhir["riwayat_pengajuan"]] == ["draf", "diajukan", "ditetapkan"]


async def test_unggah_bersamaan_dan_tetapkan_dari_arsip(contract, scan_psp):
    url = await usulan(contract)
    h = contract.headers["a"]

    async def unggah():
        return await contract.http.post(url + "/lampiran", headers=h, data={"jenis": "sk_psp"},
                                        files={"file": ("SK.pdf", scan_psp, "application/pdf")})

    a, b = await asyncio.gather(unggah(), unggah())
    assert a.status_code == b.status_code == 200
    assert len(a.json()["lampiran"]) == 1
    assert a.json()["lampiran"] == b.json()["lampiran"]
    assert (await unggah()).json()["lampiran"] == a.json()["lampiran"]
    hasil = await contract.http.post(url + "/tetapkan", headers=h,
        data={"nomor_sk": "KEP-UJI-2", "tanggal_sk": "2025-12-02"})
    assert hasil.status_code == 200
    assert (await contract.http.get(url + "/hasil", headers=contract.headers["b"])).status_code == 403
    konfirmasi = (await contract.http.get(url + "/hasil", headers=h)).json()
    assert konfirmasi["sk_terarsip"] and konfirmasi["status_pengajuan"] == "ditetapkan"
    assert konfirmasi["lampiran"] == a.json()["lampiran"]
    assert await contract.db["fs.files"].count_documents({"metadata.sk_id": konfirmasi["id"]}) == 1
