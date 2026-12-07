"""Galeri bersama untuk grafis rambu yang dipakai ulang oleh marker."""
import asyncio
from datetime import datetime, timezone
import hashlib

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

from auth_utils import is_super_admin, require_super_admin, require_user, require_user_or_query_token
from db import db
from marker_pin import BATAS_GAMBAR_RAMBU, ID_GALERI_RAMBU, _baca_png, _standarkan_png

galeri_rambu_router = APIRouter(prefix="/galeri-rambu")


class FotoRambu(BaseModel):
    nama: str = Field(min_length=1, max_length=200)
    gambar: str = Field(max_length=6690)


class UrutanRambu(BaseModel):
    ids: list[str] = Field(max_length=12000)


@galeri_rambu_router.get("")
async def daftar_foto_rambu(user: dict = Depends(require_user)):
    foto = await db.galeri_rambu.find({"dihapus": False}, {"nama": 1}).sort([("dibuat_pada", 1), ("_id", 1)]).to_list(12000)
    konfigurasi = await db.galeri_rambu_config.find_one({"_id": "urutan"}) or {}
    posisi = {k: i for i, k in enumerate(konfigurasi.get("ids", []))}
    foto.sort(key=lambda f: posisi.get(f["_id"], len(posisi)))
    return {"foto": [{"id": f["_id"], "nama": f["nama"]} for f in foto],
            "boleh_kelola": is_super_admin(user)}


@galeri_rambu_router.post("")
async def tambah_foto_rambu(data: FotoRambu, _user: dict = Depends(require_super_admin)):
    try:
        gambar = await asyncio.to_thread(_standarkan_png, data.gambar, BATAS_GAMBAR_RAMBU)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    nama = data.nama.strip()
    if not nama:
        raise HTTPException(422, "Nama foto wajib diisi.")
    id_foto = hashlib.sha256(gambar.encode("ascii")).hexdigest()
    await db.galeri_rambu.update_one({"_id": id_foto},
        {"$setOnInsert": {"gambar": gambar, "nama": nama, "dibuat_pada": datetime.now(timezone.utc).isoformat()},
         "$set": {"dihapus": False}, "$unset": {"dihapus_pada": ""}}, upsert=True)
    return {"id": id_foto}


@galeri_rambu_router.put("/urutan")
async def urutkan_foto_rambu(data: UrutanRambu, _user: dict = Depends(require_super_admin)):
    ids = list(dict.fromkeys(data.ids))
    if any(not ID_GALERI_RAMBU.fullmatch(item) for item in ids):
        raise HTTPException(422, "Identitas foto rambu tidak valid.")
    await db.galeri_rambu_config.update_one({"_id": "urutan"}, {"$set": {"ids": ids}}, upsert=True)
    return {"ok": True}


@galeri_rambu_router.delete("/{id_foto}")
async def arsipkan_foto_rambu(id_foto: str, _user: dict = Depends(require_super_admin)):
    result = await db.galeri_rambu.update_one({"_id": id_foto}, {"$set": {
        "dihapus": True, "dihapus_pada": datetime.now(timezone.utc).isoformat(),
    }})
    if not result.matched_count:
        raise HTTPException(404, "Foto rambu tidak ditemukan.")
    return {"ok": True}


@galeri_rambu_router.get("/{id_foto}/gambar")
async def gambar_rambu(id_foto: str, _user: dict = Depends(require_user_or_query_token)):
    foto = await db.galeri_rambu.find_one({"_id": id_foto}, {"gambar": 1})
    if not foto:
        raise HTTPException(404, "Foto rambu tidak ditemukan.")
    return Response(_baca_png(foto["gambar"], BATAS_GAMBAR_RAMBU), media_type="image/png",
                    headers={"Cache-Control": "private, max-age=3600, immutable"})
