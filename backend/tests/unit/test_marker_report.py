import asyncio
import base64
from io import BytesIO
import json
from xml.etree import ElementTree
from zipfile import ZipFile

from mongomock_motor import AsyncMongoMockClient
from openpyxl import load_workbook
from PIL import Image

from marker_export import DaftarTiang, GEOMETRI, desain_rambu
from marker_pin import IKON_PIN
from marker_report import tabel_marker_khusus
from routes import exports


def _foto(c="yellow"):
    stream = BytesIO()
    Image.new("RGB", (64, 32), c).save(stream, "PNG")
    return "data:image/png;base64," + base64.b64encode(stream.getvalue()).decode()


def _rambu(ident, nup, tiang="tunggal", *, lokasi=(-1, 116), kegiatan="k1", daun=None):
    return {"id": ident, "asset_code": "3.18.01.02.007", "NUP": nup, "asset_name": "Rambu " + ident,
            "activity_id": kegiatan, "koordinat_latitude": lokasi[0], "koordinat_longitude": lokasi[1],
            "marker_pin": json.dumps({"v": 1, "mode": "rambu", "tiang": tiang,
                "daun": daun or [{"bentuk": "wajik"}],
                "pin": {"mode": "icon", "icon": "rambustop"}})}


def test_skema_group_ketat_dan_pdf_rincian():
    assert set(GEOMETRI["ikon"]) == IKON_PIN
    aset = [_rambu("a", "10", daun=[{"bentuk": "kotak"}, {"bentuk": "wajik"}]),
            _rambu("b", "2", lokasi=("-1,0000", "116.000")),
            _rambu("c", "4", "f"), _rambu("d", "7", kegiatan="k2"),
            _rambu("e", "9", lokasi=("", "")), _rambu("f", "14", lokasi=("", "")),
            _rambu("g", "16", lokasi=("-1.000001", 116)),
            _rambu("h", "17", tiang="gawang", daun=[{"bentuk": "lingkaran"}] * 8)]
    daftar = DaftarTiang()
    ids = [daftar.tambah(a, desain_rambu(a)) for a in aset]
    assert ids[0] == ids[1] and len(set(ids)) == 7
    pertama, *_, gantry = list(daftar)
    assert [(a["NUP"], i) for a, i, _ in pertama.daun] == [("2", 1), ("10", 1), ("10", 2)]
    assert len(gantry.daun) == 8
    ringkasan, rincian = tabel_marker_khusus(daftar, {})
    assert ringkasan._nrows == 8 and rincian._nrows == 17


def test_pertukaran_posisi_pasangan_rambu_ikut_di_laporan():
    a = _rambu("a", "1")
    b = _rambu("b", "2")
    a["marker_pin"] = json.dumps({**json.loads(a["marker_pin"]), "pasanganTerbalik": b["id"]})
    desain = desain_rambu(a)
    assert desain["pasanganTerbalik"] == "b"
    daftar = DaftarTiang()
    daftar.tambah(b, desain_rambu(b))
    daftar.tambah(a, desain)
    tiang = next(iter(daftar))
    assert [asset["id"] for asset, _, _ in tiang.daun] == ["b", "a"]
    assert tiang.gambar({}) is not None


def test_xlsx_foto_dalam_dan_luar_sheet_marker_dan_referensi_arsip(monkeypatch):
    database = AsyncMongoMockClient().marker_export_test
    monkeypatch.setattr(exports, "db", database)
    gambar = _foto()
    referensi = "d" * 64
    a = _rambu("r1", "10", daun=[{"bentuk": "kotak", "galeri": referensi},
           {"bentuk": "wajik", "papan": "horizontal", "teksPapan": "KHUSUS BUS"}])
    a.update(photos=[gambar, _foto("red")], thumbnail_index=0, stiker_photo_index=1,
             document_checklist=[{"name": "BAST", "checked": True, "photos": [_foto("green")]}])
    b = _rambu("r2", "11")
    c = {"id": "lain", "asset_code": "3150201002", "NUP": "3"}
    async def scenario():
        await database.assets.insert_many([a, b, c])
        await database.galeri_rambu.insert_one({"_id": referensi, "gambar": gambar, "dihapus": True})
        for posisi in ("di_dalam", "di_luar"):
            bytes_xlsx = await exports.bangun_xlsx_bytes({}, base_url="https://fixture.test",
                               posisi_gambar=posisi, gambar_marker=True, tata_letak="marker_khusus")
            with ZipFile(BytesIO(bytes_xlsx)) as arsip:
                nama = arsip.namelist()
                assert any("/media/image" in n for n in nama)
                in_cell = posisi == "di_dalam"
                assert any("richData/" in n for n in nama) == in_cell
                assert any("drawings/drawing" in n for n in nama) != in_cell
                if in_cell:
                    sheet = ElementTree.fromstring(arsip.read("xl/worksheets/sheet3.xml"))
                    image_cells = {cell.attrib["r"] for cell in sheet.findall(".//{*}c") if "vm" in cell.attrib}
                    assert {"A3", "B3", "BE3", "BF3", "BG3"} <= image_cells
            wb = load_workbook(BytesIO(bytes_xlsx), read_only=True)
            assert wb.sheetnames[:3] == ["Ringkasan Tiang", "Rincian Daun", "Data Aset"]
            assert wb["Ringkasan Tiang"]["H2"].value == 3
            assert wb["Rincian Daun"].max_row == 4 and wb["Data Aset"].max_row == 4
            assert sorted(row[2] for row in wb["Data Aset"].iter_rows(min_row=2, values_only=True)) == [
                "3.18.01.02.007", "3.18.01.02.007", "3150201002"]
            assert wb["Rincian Daun"]["I3"].value == "KHUSUS BUS"
            assert [wb["Data Aset"][p].value for p in ["BE1","BF1","BG1"]] == [
                "Marker Pin", "Marker Foto Sampul", "Marker Khusus"]
    asyncio.run(scenario())
