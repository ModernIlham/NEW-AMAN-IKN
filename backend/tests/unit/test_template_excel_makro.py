import asyncio
import io
import zipfile

import openpyxl
import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

from routes import templates
from routes.imports import parse_excel_content


@pytest.fixture
def katalog(monkeypatch):
    database = AsyncMongoMockClient()["template"]
    monkeypatch.setattr(templates, "db", database)
    asyncio.run(database.categories.insert_many([
        {"kode_aset": "3030103001", "label": "Laptop"},
        {"kode_aset": "3050105007", "label": "Meja"},
        {"kode_aset": "0010000000", "label": "Barang unik"},
        {"kode_aset": "3050105008", "label": "Meja"},
        {"kode_aset": "3050105009", "label": "=Nama literal"},
    ]))


async def _ambil(makro):
    respons = await templates._template_excel(makro)
    return b"".join([bagian async for bagian in respons.body_iterator])


@pytest.mark.parametrize("makro", [False, True])
def test_template_tabel_editabel_dan_tanpa_rumus(katalog, makro):
    data = asyncio.run(_ambil(makro))
    with zipfile.ZipFile(io.BytesIO(data)) as zip_xl:
        assert ("xl/vbaProject.bin" in zip_xl.namelist()) is makro
        for name in zip_xl.namelist():
            if name.startswith("xl/worksheets/") and name.endswith(".xml"):
                assert b"<f>" not in zip_xl.read(name)
    buku = openpyxl.load_workbook(io.BytesIO(data))
    data_ws = buku["Data Import"]
    assert data_ws.tables["DataAset"].ref.startswith("A4:")
    assert data_ws.tables["DataAset"].ref.endswith("6")
    assert [data_ws[f"A{i}"].value for i in (4, 5, 6)] == ["asset_code", "3030103001", "3050105007"]
    assert [data_ws[f"D{i}"].value for i in (5, 6)] == ["Laptop", "Meja"]
    assert data_ws["A5"].number_format == "@"
    assert data_ws["A6"].number_format == "@"
    for i in (5, 6, 1100):
        assert any(f"D{i}" in dv for dv in data_ws.data_validations.dataValidation)
    pembantu = buku["_lists"]
    pasangan = {a: b for a, b, *_ in pembantu.values if a}
    assert pasangan["Barang unik"] == "0010000000"
    assert "Meja" not in pasangan
    # Upload Excel tetap jalur XLSX. Sel contoh yang ditimpa benar-benar
    # ikut terbaca dari baris 5 dan 6 setelah workbook disimpan tanpa VBA.
    if makro:
        with pytest.raises(HTTPException, match="tanpa makro"):
            parse_excel_content(data)
    data_ws["A5"] = "0010000000"
    data_ws["D5"] = "Barang unik"
    data_ws["A6"] = "3050105009"
    data_ws["D6"] = "Meja"
    data_ws["A10"] = "3050105007"
    simpan = io.BytesIO()
    buku.save(simpan)
    baris = []
    hasil, mulai = parse_excel_content(simpan.getvalue(), baris)
    assert mulai == 5 and baris == [5, 6, 10]
    assert [r["asset_code"] for r in hasil] == ["0010000000", "3050105009", "3050105007"]
