"""Lapisan eksisting peta: citra (ubin unggahan) dan gambar (titik/garis/area)."""
import asyncio
import io
from pathlib import Path

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient
from PIL import Image
from starlette.datastructures import Headers, UploadFile

import routes.peta_lapisan as rp
import shared_utils as su
from backup_utils import RESET_KEEP_COLLECTIONS
from peta_lapisan_utils import (
    isi_cocok_format, jumlah_ubin, nama_berkas_ubin, normalisasi_citra_baru,
    normalisasi_gambar, rentang_ubin, token_ubin, token_ubin_sah, ubin_x, ubin_y,
)

SUPER = {"id": "s", "username": "pusat", "role": "admin", "kode_satker": ""}
ADMIN_A = {"id": "a", "username": "adm_a", "role": "admin", "kode_satker": "A"}
ADMIN_B = {"id": "b", "username": "adm_b", "role": "admin", "kode_satker": "B"}
USER_B = {"id": "ub", "username": "staf_b", "role": "user", "kode_satker": "B"}

BATAS = {"barat": 116.695, "selatan": -0.975, "timur": 116.715, "utara": -0.955}
CITRA = {"jenis": "citra", "nama": "Citra KIPP", "sumber": "Tim", "tanggal_rekam": "2026-10-15",
         "batas": BATAS, "zoom_min": 14, "zoom_maks": 16, "format": "png", "crs_asal": "EPSG:32750"}
GARIS = {"id": "g1", "geometri": {"type": "LineString", "coordinates": [[116.70, -0.96], [116.71, -0.965]]},
         "gaya": {"warna": "#FF0000", "tebal": 5}, "label": {"teks": "Jl. Baru", "posisi": "ikut"}}


@pytest.fixture
def database(monkeypatch, tmp_path):
    fake = AsyncMongoMockClient()["peta_lapisan"]
    monkeypatch.setattr(rp, "db", fake)
    monkeypatch.setattr(su, "db", fake)
    monkeypatch.setenv("AMAN_UBIN_DIR", str(tmp_path / "ubin"))
    return fake


def _in(**d):
    return rp.LapisanIn(**d)


def _png():
    buf = io.BytesIO()
    Image.new("RGBA", (256, 256), (120, 100, 80, 255)).save(buf, format="PNG")
    return buf.getvalue()


def _berkas(nama, data):
    return UploadFile(io.BytesIO(data), filename=nama, headers=Headers({"content-type": "image/png"}))


def _ubin_sah(z=15):
    x0, _, y0, _ = rentang_ubin(BATAS, z)
    return z, x0, y0


# ── murni ───────────────────────────────────────────────────────────────────

def test_matematika_ubin_xyz():
    assert (ubin_x(0, 1), ubin_y(0, 1)) == (1, 1)
    assert (ubin_x(-180, 2), ubin_y(85, 2)) == (0, 0)
    assert jumlah_ubin(BATAS, 14, 14) >= 1
    assert nama_berkas_ubin("15-27006-16471.webp") == (15, 27006, 16471, "webp")
    for buruk in ("../1-2-3.png", "15-27006-16471.gif", "a-b-c.png", "15-1-2.png.exe"):
        assert nama_berkas_ubin(buruk) is None


def test_tanda_tangan_berkas_diperiksa():
    assert isi_cocok_format(_png(), "png")
    assert not isi_cocok_format(b"<html>", "png")
    assert not isi_cocok_format(_png(), "webp")


def test_token_ubin_berganti_harian_dan_tak_bisa_dipalsukan():
    t = token_ubin("rahasia", 100)
    assert token_ubin_sah("rahasia", t, 100) and token_ubin_sah("rahasia", t, 101)
    assert not token_ubin_sah("rahasia", t, 102)
    assert not token_ubin_sah("lain", t, 100)
    assert not token_ubin_sah("rahasia", "100.palsu", 100)
    assert not token_ubin_sah("rahasia", "", 100)


def test_citra_terlalu_besar_atau_batas_rusak_ditolak():
    _, g = normalisasi_citra_baru({**CITRA, "zoom_min": 5, "zoom_maks": 22,
                                   "batas": {"barat": 110, "selatan": -5, "timur": 120, "utara": 5}})
    assert any("terlalu besar" in x for x in g)
    _, g = normalisasi_citra_baru({**CITRA, "batas": {"barat": 117, "selatan": -1, "timur": 116, "utara": 0}})
    assert g
    _, g = normalisasi_citra_baru({**CITRA, "format": "gif"})
    assert g


def test_gambar_dibersihkan_dan_dibatasi():
    dok, g = normalisasi_gambar({"nama": "Jalan baru", "fitur": [
        GARIS,
        {"geometri": {"type": "Point", "coordinates": [116.7, -0.96]},
         "label": {"teks": "<b>Pos</b>", "posisi": "ikut", "warna": "red"}},
        {"geometri": {"type": "Polygon", "coordinates": [[[116.70, -0.96], [116.71, -0.96], [116.71, -0.97]]]}},
    ]})
    assert g == []
    garis, titik, area = dok["fitur"]
    assert garis["gaya"]["warna"] == "#ff0000" and garis["gaya"]["tebal"] == 5
    assert garis["label"]["posisi"] == "ikut"
    assert garis["arah"] == "mati" and garis["arah_zoom_min"] == 14
    assert titik["tipe"] == "titik" and titik["label"]["posisi"] == "atas"   # 'ikut' tak sah utk titik
    assert titik["label"]["warna"] == "#111827"                              # warna non-hex ditolak
    assert titik["label"]["teks"] == "<b>Pos</b>"   # teks disimpan apa adanya; dirender sbg TEKS
    ring = area["geometri"]["coordinates"][0]
    assert area["tipe"] == "area" and ring[0] == ring[-1]                    # cincin ditutup


@pytest.mark.parametrize("fitur", [
    {"geometri": {"type": "LineString", "coordinates": [[116.7, -0.96]]}},
    {"geometri": {"type": "Point", "coordinates": [200, 0]}},
    {"geometri": {"type": "MultiPolygon", "coordinates": []}},
    {"geometri": None},
])
def test_geometri_tak_sah_ditolak(fitur):
    _, g = normalisasi_gambar({"nama": "x", "fitur": [fitur]})
    assert g


# ── endpoint gambar ─────────────────────────────────────────────────────────

def test_gambar_dibaca_bersama_ditulis_terjaga(database):
    async def run():
        dok = await rp.buat_lapisan(_in(jenis="gambar", nama="Jalan", fitur=[GARIS]), user=ADMIN_A)
        hasil = await rp.daftar_lapisan(user=USER_B)
        assert [i["id"] for i in hasil["items"]] == [dok["id"]]
        assert hasil["items"][0]["fitur"][0]["label"]["teks"] == "Jl. Baru"
        assert "kode_satker" not in hasil["items"][0] and hasil["ubin_token"]
        with pytest.raises(HTTPException) as e:
            await rp.ubah_lapisan(dok["id"], _in(jenis="gambar", nama="X", version=1), user=ADMIN_B)
        assert e.value.status_code == 403
        baru = await rp.ubah_lapisan(dok["id"], _in(jenis="gambar", nama="Jalan 2", fitur=[], version=1),
                                     user=ADMIN_A)
        assert baru["version"] == 2 and baru["fitur"] == []
        with pytest.raises(HTTPException) as e:
            await rp.ubah_lapisan(dok["id"], _in(jenis="gambar", nama="Y", version=1), user=ADMIN_A)
        assert e.value.status_code == 409
    asyncio.run(run())


@pytest.mark.parametrize("bentuk", ["segitiga", "panah_ruas", "panah_ramping", "chevron_ganda"])
def test_arah_dan_zoom_garis_bertahan_saat_simpan_dan_nonaktifkan(database, bentuk):
    async def run():
        gaya_panah = {
            "bentuk": bentuk, "warna": "#156e77", "ukuran": 14,
            "outline_warna": "#101010", "outline_tebal": 2,
        }
        tampil = {**GARIS, "arah": "dua", "arah_zoom_min": 10, "gaya_panah": gaya_panah,
                  "gaya": {**GARIS["gaya"], "skala_tebal": "adaptif", "tebal_zoom": 18}}
        dok = await rp.buat_lapisan(_in(jenis="gambar", nama="Jalan", fitur=[tampil]), user=ADMIN_A)
        fitur = (await rp.daftar_lapisan(user=USER_B))["items"][0]["fitur"][0]
        assert fitur["arah"] == "dua" and fitur["arah_zoom_min"] == 10
        assert fitur["gaya_panah"] == gaya_panah
        assert fitur["gaya"]["skala_tebal"] == "adaptif" and fitur["gaya"]["tebal_zoom"] == 18
        for arah in ("mundur", "maju", "mati"):
            dok = await rp.ubah_lapisan(dok["id"], _in(jenis="gambar", nama="Jalan",
                fitur=[{**tampil, "arah": arah}], version=dok["version"]), user=ADMIN_A)
            assert dok["fitur"][0]["arah"] == arah
            assert dok["fitur"][0]["gaya_panah"] == gaya_panah
            assert dok["fitur"][0]["geometri"] == GARIS["geometri"]
    asyncio.run(run())


def test_lapisan_pusat_tak_bisa_diubah_admin_satker(database):
    async def run():
        dok = await rp.buat_lapisan(_in(jenis="gambar", nama="Pusat"), user=SUPER)
        with pytest.raises(HTTPException) as e:
            await rp.hapus_lapisan(dok["id"], user=ADMIN_A)
        assert e.value.status_code == 403
    asyncio.run(run())


def test_urutan_diatur_dan_dipakai_daftar(database):
    async def run():
        a = await rp.buat_lapisan(_in(jenis="gambar", nama="A"), user=ADMIN_A)
        b = await rp.buat_lapisan(_in(jenis="gambar", nama="B"), user=ADMIN_A)
        assert [i["nama"] for i in (await rp.daftar_lapisan(user=USER_B))["items"]] == ["A", "B"]
        await rp.atur_urutan(rp.UrutanIn(ids=[b["id"], a["id"]]), user=ADMIN_B)
        assert [i["nama"] for i in (await rp.daftar_lapisan(user=USER_B))["items"]] == ["B", "A"]
    asyncio.run(run())


# ── endpoint citra & ubin ───────────────────────────────────────────────────

def test_alur_unggah_citra_lengkap(database):
    async def run():
        dok = await rp.buat_lapisan(_in(**CITRA), user=ADMIN_A)
        assert dok["status"] == "memproses" and dok["aktif"] is False
        # Belum selesai: pengguna biasa belum melihatnya.
        assert (await rp.daftar_lapisan(user=USER_B))["items"] == []
        z, x, y = _ubin_sah()
        r = await rp.unggah_ubin(dok["id"], files=[_berkas(f"{z}-{x}-{y}.png", _png())], user=ADMIN_A)
        assert r["tersimpan"] == 1
        akhir = await rp.selesai_unggah(dok["id"], user=ADMIN_A)
        assert akhir["status"] == "siap" and akhir["aktif"] and akhir["jumlah_ubin"] == 1
        daftar = await rp.daftar_lapisan(user=USER_B)
        assert [i["id"] for i in daftar["items"]] == [dok["id"]]
        # Ubin tersaji dengan token; tanpa token ditolak.
        resp = await rp.ambil_ubin(dok["id"], z, x, f"{y}.png", t=daftar["ubin_token"])
        assert Path(resp.path).read_bytes()[:4] == b"\x89PNG"
        assert "immutable" in resp.headers["cache-control"]
        with pytest.raises(HTTPException) as e:
            await rp.ambil_ubin(dok["id"], z, x, f"{y}.png", t="1.palsu")
        assert e.value.status_code == 403
        with pytest.raises(HTTPException) as e:
            await rp.ambil_ubin(dok["id"], z, x + 99, f"{y}.png", t=daftar["ubin_token"])
        assert e.value.status_code == 404
        # Sesudah selesai, unggahan baru ditolak.
        with pytest.raises(HTTPException) as e:
            await rp.unggah_ubin(dok["id"], files=[_berkas(f"{z}-{x}-{y}.png", _png())], user=ADMIN_A)
        assert e.value.status_code == 409
        # Hapus lapisan → folder ubin ikut hilang.
        folder = rp._folder_lapisan(dok["id"])
        assert folder.exists()
        await rp.hapus_lapisan(dok["id"], user=ADMIN_A)
        assert not folder.exists()
    asyncio.run(run())


@pytest.mark.parametrize("nama,isi", [
    ("15-1-1.png", "png"),             # di luar batas citra
    ("SAH.webp", "png"),               # format beda dengan registri
    ("SAH.png", "html"),               # isi bukan PNG
    ("../../etc-1-1.png", "png"),      # nama tak sah
])
def test_ubin_tak_sah_ditolak(database, nama, isi):
    async def run():
        dok = await rp.buat_lapisan(_in(**CITRA), user=ADMIN_A)
        z, x, y = _ubin_sah()
        n = nama.replace("SAH", f"{z}-{x}-{y}")
        data = _png() if isi == "png" else b"<!doctype html>"
        with pytest.raises(HTTPException) as e:
            await rp.unggah_ubin(dok["id"], files=[_berkas(n, data)], user=ADMIN_A)
        assert e.value.status_code == 400
    asyncio.run(run())


def test_admin_lain_tak_bisa_mengunggah_ke_citra_orang(database):
    async def run():
        dok = await rp.buat_lapisan(_in(**CITRA), user=ADMIN_A)
        z, x, y = _ubin_sah()
        with pytest.raises(HTTPException) as e:
            await rp.unggah_ubin(dok["id"], files=[_berkas(f"{z}-{x}-{y}.png", _png())], user=ADMIN_B)
        assert e.value.status_code == 403
    asyncio.run(run())


def test_selesai_tanpa_ubin_ditolak(database):
    async def run():
        dok = await rp.buat_lapisan(_in(**CITRA), user=ADMIN_A)
        with pytest.raises(HTTPException) as e:
            await rp.selesai_unggah(dok["id"], user=ADMIN_A)
        assert e.value.status_code == 400
    asyncio.run(run())


def test_ubin_disimpan_di_luar_folder_uploads(database):
    assert "uploads" not in rp.akar_ubin().parts


def test_registri_selamat_dari_reset():
    assert "peta_lapisan" in RESET_KEEP_COLLECTIONS


def test_router_terdaftar_di_server():
    src = (Path(__file__).resolve().parents[2] / "server.py").read_text(encoding="utf-8")
    assert "from routes.peta_lapisan import peta_lapisan_router" in src
    assert "api_router.include_router(peta_lapisan_router)" in src


def test_unggah_multipart_lewat_http_sungguhan(database):
    """Format kiriman peramban (FormData, field `files` berulang) cocok dengan
    endpoint FastAPI — bukan hanya fungsi handler yang dipanggil langsung."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from auth_utils import require_admin, require_user

    app = FastAPI()
    app.include_router(rp.peta_lapisan_router, prefix="/api")
    app.dependency_overrides[require_admin] = lambda: ADMIN_A
    app.dependency_overrides[require_user] = lambda: ADMIN_A
    with TestClient(app) as c:
        dok = c.post("/api/peta-lapisan", json=CITRA).json()
        z, x, y = _ubin_sah()
        x2 = x + 1 if rp.ubin_dalam_batas(BATAS, z, x + 1, y) else x
        r = c.post(f"/api/peta-lapisan/{dok['id']}/ubin", files=[
            ("files", (f"{z}-{x}-{y}.png", _png(), "image/png")),
            ("files", (f"{z}-{x2}-{y}.png", _png(), "image/png")),
        ])
        assert r.status_code == 200, r.text
        assert r.json()["tersimpan"] == 2
        assert c.post(f"/api/peta-lapisan/{dok['id']}/selesai").json()["status"] == "siap"
        token = c.get("/api/peta-lapisan").json()["ubin_token"]
        u = c.get(f"/api/peta-lapisan/{dok['id']}/ubin/{z}/{x}/{y}.png", params={"t": token})
        assert u.status_code == 200 and u.headers["content-type"] == "image/png"
        assert c.get(f"/api/peta-lapisan/{dok['id']}/ubin/{z}/{x}/{y}.png").status_code == 403


@pytest.fixture
def http_citra(database, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from auth_utils import require_admin, require_user
    import citra_worker

    app = FastAPI()
    app.include_router(rp.peta_lapisan_router, prefix="/api")
    akun = ADMIN_A.copy()
    for auth in (require_admin, require_user, rp.require_user_or_query_token):
        app.dependency_overrides[auth] = lambda: akun
    monkeypatch.setattr(rp.transfer, "SISA_MIN", 0)
    monkeypatch.setattr(rp, "SISA_DISK_MIN", 0)
    monkeypatch.setattr(citra_worker, "SISA_MIN", 0)
    with TestClient(app, base_url="http://testserver/api/peta-lapisan/") as c:
        yield c, akun


def _bigtiff():
    import numpy as np
    from rasterio.io import MemoryFile
    from rasterio.transform import from_bounds

    n = 1280
    with MemoryFile() as mem:
        with mem.open(driver="GTiff", BIGTIFF="YES", width=n, height=n, count=3,
                      dtype="uint8", crs="EPSG:4326", tiled=True, blockxsize=256, blockysize=256,
                      transform=from_bounds(116.7, -0.96, 116.7006, -0.9594, n, n)) as tif:
            for i, nilai in enumerate((210, 92, 20), 1):
                tif.write(np.full((n, n), nilai, dtype=np.uint8), i)
        return mem.read()


def _mulai(isi):
    import hashlib
    import uuid
    sidik = rp.transfer.AWAL
    bagian = rp.transfer.BAGIAN
    for start in range(0, len(isi), bagian):
        sidik = rp.transfer.sambung(sidik, hashlib.sha256(isi[start:start + bagian]).hexdigest())
    return {"ukuran": len(isi), "sidik": sidik, "kunci": str(uuid.uuid4()),
            "nama": "Uji drone", "tanggal_rekam": "2026-10-15"}


def _put(c, lid, pos, potongan, sha=None):
    import hashlib
    return c.put(f"{lid}/bagian/{pos}", params={"sha256": sha or hashlib.sha256(potongan).hexdigest()},
                 content=potongan)


def test_bigtiff_lanjut_setelah_putus_dan_worker_restart(database, http_citra):
    import citra_worker
    c, akun = http_citra
    isi = _bigtiff()
    assert isi.startswith(b"II+")
    data = _mulai(isi)
    r = c.post("unggahan", json=data)
    assert r.status_code == 200, r.text
    lid = r.json()["id"]
    n = r.json()["bagian"]
    assert n < len(isi) < 2 * n
    assert c.post("unggahan", json=data).json()["id"] == lid
    assert c.post("unggahan", json={**data, "sidik": "0"*64}).status_code == 409
    assert c.post(f"{lid}/selesai").status_code == 409
    assert _put(c, lid, n, isi[n:]).status_code == 409
    assert _put(c, lid, 0, isi[:n], "0"*64).status_code == 422
    assert _put(c, lid, 0, isi[:n]).json()["offset"] == n
    akun.update(id="lain")
    assert c.get(f"{lid}/unggahan").status_code == 403
    assert _put(c, lid, n, isi[n:]).status_code == 403
    akun.update(ADMIN_A)
    assert c.get(f"{lid}/unggahan").json()["offset"] == n
    assert _put(c, lid, 0, isi[:n]).json()["offset"] == n
    assert _put(c, lid, n, b"x" * (len(isi)-n)).status_code == 422
    assert _put(c, lid, n, isi[n:]).json()["fase"] == "antre"
    assert _put(c, lid, n, isi[n:]).json()["fase"] == "antre"
    assert c.get(f"{lid}/unduh").status_code == 409
    asyncio.run(database.peta_lapisan.update_one({"id": lid}, {"$set": {"transfer.fase": "proses"}}))
    assert asyncio.run(citra_worker.kerjakan_satu(database, rp.akar_ubin()))
    progres = c.get(f"{lid}/unggahan").json()
    assert progres["fase"] == "siap", progres
    assert progres["lewat"] == progres["total"] > 0
    assert not asyncio.run(citra_worker.kerjakan_satu(database, rp.akar_ubin()))
    folder = rp.akar_ubin() / lid
    warna = []
    for ubin in folder.glob("*/*/*.webp"):
        with Image.open(ubin) as im:
            warna.append(im.convert("RGBA").getpixel((128, 128)))
    assert any(r > 180 and b < 45 and a == 255 for r, g, b, a in warna)
    hasil = c.get(f"{lid}/unduh", headers={"Range": "bytes=123-789"})
    assert hasil.status_code == 206 and hasil.content == isi[123:790]
    assert c.get(f"{lid}/unduh").content == isi
    akun.update(ADMIN_B)
    assert c.get(f"{lid}/unduh").status_code == 403


def test_gagal_raster_simpan_sumber_dan_bisa_ulangi(database, http_citra):
    import citra_worker
    c, _ = http_citra
    isi = b"II*\x00tidak valid"
    lid = c.post("unggahan", json=_mulai(isi)).json()["id"]
    assert _put(c, lid, 0, isi).json()["fase"] == "antre"
    assert asyncio.run(citra_worker.kerjakan_satu(database, rp.akar_ubin()))
    assert c.get(f"{lid}/unggahan").json()["fase"] == "gagal"
    assert c.post(f"{lid}/proses").status_code == 200
    assert c.get(f"{lid}/unggahan").json()["offset"] == len(isi)
    assert (rp.akar_ubin() / lid / rp.transfer.SUMBER).read_bytes() == isi


def test_unduh_gambar_dan_citra_lama(http_citra):
    import json
    import zipfile
    c, akun = http_citra
    gid = c.post("", json={"jenis": "gambar", "nama": "Jalan", "fitur": [GARIS]}).json()["id"]
    geo = c.get(f"{gid}/unduh").json()
    assert geo["type"] == "FeatureCollection"
    assert geo["features"][0]["geometry"] == GARIS["geometri"]
    assert geo["features"][0]["properties"]["label"]["teks"] == "Jl. Baru"
    lid = c.post("", json=CITRA).json()["id"]
    z, x, y = _ubin_sah()
    c.post(f"{lid}/ubin", files=[("files", (f"{z}-{x}-{y}.png", _png(), "image/png"))])
    c.post(f"{lid}/selesai")
    with zipfile.ZipFile(io.BytesIO(c.get(f"{lid}/unduh").content)) as arsip:
        assert arsip.read(f"{z}/{x}/{y}.png") == _png()
        assert json.loads(arsip.read("metadata.json"))["batas"] == BATAS
    akun.update(role="user")
    assert c.get(f"{gid}/unduh").status_code == 403


def test_bigtiff_offset_di_atas_empat_gib_dan_checkpoint(database, http_citra):
    """Pindahkan blok aktif ke >4 GiB dengan sparse file, tanpa alokasi 4 GiB RAM/disk."""
    import os
    import struct
    import uuid
    import citra_worker

    lid = str(uuid.uuid4())
    folder = rp.akar_ubin() / lid
    folder.mkdir(parents=True)
    path = folder / rp.transfer.SUMBER
    isi = bytearray(_bigtiff())
    ifd = struct.unpack_from("<Q", isi, 8)[0]
    n = struct.unpack_from("<Q", isi, ifd)[0]
    entri = [struct.unpack_from("<HHQQ", isi, ifd + 8 + 20*i) for i in range(n)]
    _, tipe, jumlah, awal = next(e for e in entri if e[0] == 324)  # TileOffsets
    assert tipe == 16 and jumlah > 1
    jarak = 2**32
    pertama = struct.unpack_from("<Q", isi, awal)[0]
    for i in range(jumlah):
        offset = awal + 8 * i
        lama = struct.unpack_from("<Q", isi, offset)[0]
        struct.pack_into("<Q", isi, offset, lama + jarak)
    with path.open("wb") as f:
        f.write(isi[:pertama])
        f.seek(jarak + pertama)
        f.write(isi[pertama:])
    assert path.stat().st_size > jarak
    dok = {"id": lid, "jenis": "citra", "status": "memproses", "version": 1,
           "transfer": {"ukuran": path.stat().st_size, "fase": "antre"}}
    asyncio.run(database.peta_lapisan.insert_one(dok))
    assert asyncio.run(citra_worker.kerjakan_satu(database, rp.akar_ubin()))
    hasil = asyncio.run(database.peta_lapisan.find_one({"id": lid}))
    assert hasil["status"] == "siap", hasil["transfer"]
    atas = folder / str(hasil["zoom_maks"])
    contoh = next(atas.glob("*/*.webp"))
    os.utime(contoh, (100, 100))
    lama = contoh.stat().st_mtime
    bawah = next((folder / str(hasil["zoom_min"])).glob("*/*.webp"))
    bawah.unlink()
    asyncio.run(database.peta_lapisan.update_one({"id": lid}, {"$set": {
        "status": "memproses", "transfer.fase": "proses", "transfer.lewat": 1}}))
    assert asyncio.run(citra_worker.kerjakan_satu(database, rp.akar_ubin()))
    assert contoh.stat().st_mtime == lama and bawah.exists()
    assert asyncio.run(database.peta_lapisan.find_one({"id": lid}))["status"] == "siap"


def test_unggah_pusat_tetap_milik_pusat_dan_terikat_pengunggah(http_citra):
    c, akun = http_citra
    akun.update(SUPER)
    isi = b"II*\x00uji pusat"
    lid = c.post("unggahan", json=_mulai(isi)).json()["id"]
    assert c.get(f"{lid}/unggahan").status_code == 200
    akun["kode_satker"] = "A"
    assert _put(c, lid, 0, isi).status_code == 403
    assert c.delete(lid).status_code == 403
    akun.update(SUPER)
    akun["id"] = "admin-lain"
    assert _put(c, lid, 0, isi).status_code == 403
    akun.update(SUPER)
    assert _put(c, lid, 0, isi).json()["fase"] == "antre"
    assert c.delete(lid).status_code == 200
    assert not (rp.akar_ubin() / lid).exists()


def test_lanjut_setelah_disk_penuh_dan_kunci_worker(http_citra, monkeypatch):
    c, _ = http_citra
    isi = b"II*\x00simulasi"
    lid = c.post("unggahan", json=_mulai(isi)).json()["id"]
    folder = rp.akar_ubin() / lid
    with rp.transfer.kunci(folder / ".transfer"):
        assert _put(c, lid, 0, isi).status_code == 423
        assert c.delete(lid).status_code == 423
    monkeypatch.setattr(rp.transfer, "SISA_MIN", 2**62)
    assert _put(c, lid, 0, isi).status_code == 507
    assert not (folder / rp.transfer.SUMBER).exists()
    monkeypatch.setattr(rp.transfer, "SISA_MIN", 0)
    assert _put(c, lid, 0, isi).json()["offset"] == len(isi)
    assert c.post("", json={"jenis": "gambar", "nama": "Jalan", "fitur": [GARIS]}).status_code == 200
    items = c.get("?hanya_citra=true").json()["items"]
    assert len(items) == 1 and items[0]["id"] == lid
    assert "sidik" not in items[0]["transfer"]


@pytest.mark.parametrize("mode", ["abu16", "palet", "alfa"])
def test_raster_kanal_dan_transparansi(tmp_path, mode):
    import numpy as np
    import rasterio
    from rasterio.transform import from_bounds
    from citra_raster import proses

    n = 512
    dtype = "uint16" if mode == "abu16" else "uint8"
    with rasterio.open(tmp_path / rp.transfer.SUMBER, "w", driver="GTiff", width=n, height=n,
                       count=4 if mode == "alfa" else 1, dtype=dtype, crs="EPSG:4326",
                       transform=from_bounds(116.7, -0.96, 116.7006, -0.9594, n, n)) as src:
        if mode == "palet":
            src.write(np.ones((n, n), dtype=dtype), 1)
            src.write_colormap(1, {1: (230, 20, 10, 255)})
        elif mode == "abu16":
            src.write(np.full((n, n), 48000, dtype=dtype), 1)
        else:
            for kanal, nilai in enumerate([230, 20, 10, 120], 1):
                src.write(np.full((n, n), nilai, dtype=dtype), kanal)
    progres = []
    proses(tmp_path, 0, 0, progres.append)
    folder = tmp_path / str(progres[-1]["hasil"]["zoom_maks"])
    piksel = []
    for path in folder.glob("*/*.webp"):
        with Image.open(path) as im:
            piksel.append(im.convert("RGBA").getpixel((128, 128)))
    assert any(a == 0 for r, g, b, a in piksel)
    if mode == "abu16":
        assert any(180 < r < 195 and a == 255 for r, g, b, a in piksel)
    else:
        assert any(r > 200 and b < 30 and a == (120 if mode == "alfa" else 255)
                   for r, g, b, a in piksel)


def test_retensi_menjaga_ubin_dan_unggahan_aktif(database, http_citra):
    from datetime import UTC, datetime, timedelta
    import os
    import uuid
    from citra_retensi import bersihkan_citra
    from citra_worker import kerjakan_satu

    c, _ = http_citra
    data = _bigtiff()
    lid = c.post("unggahan", json=_mulai(data)).json()["id"]
    bagian = rp.transfer.BAGIAN
    _put(c, lid, 0, data[:bagian])
    _put(c, lid, bagian, data[bagian:])
    akar = rp.akar_ubin()
    assert asyncio.run(kerjakan_satu(database, akar))
    sumber = akar / lid / rp.transfer.SUMBER
    sekarang = datetime.now(UTC)
    asyncio.run(bersihkan_citra(database, akar, sekarang=sekarang))
    assert sumber.exists()
    umurnya = sekarang - timedelta(days=31)
    lama = []
    for i in range(3):
        lid_draf = c.post("unggahan", json=_mulai(b"II*\x00contoh uji")).json()["id"]
        if i != 1:
            with rp.transfer.kunci(akar / lid_draf / ".transfer"):
                (akar / lid_draf / "sumber.tif").write_bytes(b"II*\x00contoh uji")
        asyncio.run(database.peta_lapisan.update_one({"id": lid_draf},
                    {"$set": {"updated_at": umurnya.isoformat(), "transfer.fase": "antre" if i == 2 else "unggah"}}))
        lama.append(lid_draf)
    yatim = akar / str(uuid.uuid4())
    yatim.mkdir()
    os.utime(yatim, (umurnya.timestamp(), umurnya.timestamp()))
    masa_depan = sekarang + timedelta(days=2)
    asyncio.run(bersihkan_citra(database, akar, sekarang=masa_depan))
    assert not sumber.exists()
    assert c.get(f"{lid}/unggahan").json()["sumber_dihapus"] is True
    assert c.get(f"{lid}/unduh").headers["content-type"] == "application/zip"
    assert c.get(f"{lama[0]}/unggahan").status_code == 404
    assert not (akar / lama[0]).exists()
    assert c.get(f"{lama[1]}/unggahan").status_code == 404
    assert c.get(f"{lama[2]}/unggahan").json()["fase"] == "antre"
    assert not yatim.exists()
