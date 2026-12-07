from base64 import b64encode
from io import BytesIO
import json

from fastapi import FastAPI
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient
from PIL import Image

from auth_utils import require_user, require_user_or_query_token
from marker_pin import AWAL_PNG, id_galeri_dari_marker, normalisasi_marker_pin
from routes import galeri_rambu


def _foto(color):
    buf = BytesIO()
    Image.new("RGBA", (64, 64), color).save(buf, "PNG")
    return AWAL_PNG + b64encode(buf.getvalue()).decode()


def test_galeri_bersama_izin_urutan_deduplikasi_dan_arsip(monkeypatch):
    db = AsyncMongoMockClient().galeri_test
    monkeypatch.setattr(galeri_rambu, "db", db)
    user = {"role": "admin", "kode_satker": "001"}
    app = FastAPI()
    app.include_router(galeri_rambu.galeri_rambu_router)
    app.dependency_overrides[require_user] = lambda: user
    app.dependency_overrides[require_user_or_query_token] = lambda: user
    foto = {"nama": "Dilarang parkir.png", "gambar": _foto("red")}
    with TestClient(app) as client:
        assert client.post("/galeri-rambu", json=foto).status_code == 403
        assert client.get("/galeri-rambu").json() == {"foto": [], "boleh_kelola": False}
        user["kode_satker"] = ""
        a = client.post("/galeri-rambu", json=foto).json()["id"]
        b = client.post("/galeri-rambu", json={"nama": "Petunjuk.png", "gambar": _foto("blue")}).json()["id"]
        assert client.post("/galeri-rambu", json=foto).json()["id"] == a
        assert client.put("/galeri-rambu/urutan", json={"ids": [b, a]}).status_code == 200
        assert [item["id"] for item in client.get("/galeri-rambu").json()["foto"]] == [b, a]
        marker = normalisasi_marker_pin(json.dumps({"v": 1, "mode": "rambu", "tiang": "tunggal",
            "daun": [{"bentuk": "kotak", "galeri": a, "gambar": foto["gambar"]}]}))
        assert id_galeri_dari_marker(marker) == {a}
        assert json.loads(marker)["daun"][0].get("gambar") is None
        assert client.delete(f"/galeri-rambu/{a}").status_code == 200
        assert [item["id"] for item in client.get("/galeri-rambu").json()["foto"]] == [b]
        assert client.get(f"/galeri-rambu/{a}/gambar").headers["content-type"] == "image/png"
        user["kode_satker"] = "001"
        assert client.delete(f"/galeri-rambu/{b}").status_code == 403
        assert client.put("/galeri-rambu/urutan", json={"ids": [b]}).status_code == 403
