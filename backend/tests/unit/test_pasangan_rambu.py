import asyncio
import json

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import shared_utils
from routes import assets
from spasial_utils import terapkan_geo


def test_pasangan_rambu_tepat_dalam_lingkup_dan_tidak_ambigu(monkeypatch):
    database = AsyncMongoMockClient().uji_rambu
    monkeypatch.setattr(assets, "db", database)
    monkeypatch.setattr(shared_utils, "db", database)
    user = {"kode_satker": "001", "id": "penguji"}

    def contoh(id_aset, **extra):
        return {
            "id": id_aset, "activity_id": "k", "asset_code": "3180102009", "NUP": id_aset,
            "koordinat_latitude": "-0,97516920", "koordinat_longitude": "116.6996782",
            "marker_pin": json.dumps({"mode": "rambu", "v": 1, "tiang": "tunggal", "daun": [{"jenis": "stop"}]}),
            "version": 4, "photos": ["pribadi"], **extra,
        }

    async def cari():
        return await assets.pasangan_rambu("a", "-0.9751692", "116,69967820", "tunggal", user)

    async def scenario():
        await database.inventory_activities.insert_one({"id": "k", "kode_satker": "001"})
        await database.assets.insert_many([
            contoh("a"), contoh("b", activity_id="lain"), contoh("c", asset_code="301"),
            contoh("d", koordinat_latitude="-0.97516921"), contoh("e", kode_satker="lain"),
            contoh("f", marker_pin=json.dumps({"mode": "rambu", "v": 1, "tiang": "f", "daun": [{"jenis": "stop"}]})),
        ])
        assert await cari() is None
        await database.assets.insert_one(terapkan_geo(contoh("g")))
        pasangan = await cari()
        assert pasangan["id"] == "g" and pasangan["version"] == 4
        assert pasangan["versi_utama"] == 4
        assert not {"photos", "_id"} & pasangan.keys()
        await database.assets.insert_one(contoh("h"))
        assert await cari() is None
        await database.assets.delete_one({"id": "g"})
        assert (await cari())["id"] == "h"
        with pytest.raises(HTTPException) as exc:
            await assets.pasangan_rambu("a", "-0.9751692", "116.6996782", "tunggal", {"kode_satker": "002"})
        assert exc.value.status_code == 403
        with pytest.raises(HTTPException) as exc:
            await assets.pasangan_rambu("a", "0", "0", "tunggal", user)
        assert exc.value.status_code == 422

    asyncio.run(scenario())
