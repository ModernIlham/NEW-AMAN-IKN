"""Retensi sumber citra dan unggahan yang ditinggalkan pada VPS."""
import asyncio
import logging
import shutil
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException

from citra_transfer import SUMBER, kunci
from peta_lapisan_utils import id_lapisan_sah

SUMBER_TTL = timedelta(days=1)
DRAF_TTL = timedelta(days=30)
ORFAN_TTL = timedelta(days=1)
logger = logging.getLogger(__name__)


def _usang(dok, sekarang):
    if dok.get("status") != "memproses":
        return False
    if (dok.get("transfer") or {}).get("fase") not in {"unggah", "gagal"}:
        return False
    try:
        return datetime.fromisoformat(dok["updated_at"]) <= sekarang - DRAF_TTL
    except (KeyError, TypeError, ValueError):
        return False


def _hapus_sumber(folder, dok):
    sumber = folder / SUMBER
    if not sumber.exists():
        return True
    if not dok.get("jumlah_ubin"):
        return False
    # Hapus sumber hanya setelah seluruh ubin yang dicatat masih tersedia.
    ubin = folder.glob(f"*/*/*.{dok['format']}")
    jumlah = ukuran = 0
    for path in ubin:
        if path.is_file():
            jumlah += 1
            ukuran += path.stat().st_size
    if jumlah != dok["jumlah_ubin"] or ukuran != dok["ukuran_byte"]:
        return False
    sumber.unlink()
    return True


async def _bersihkan_folder(koleksi, folder, sekarang):
    umur = folder.stat().st_mtime if folder.exists() else None
    with kunci(folder / ".transfer"):
        dok = await koleksi.find_one({"id": folder.name})
        if dok is None:
            if umur is not None and umur < (sekarang - ORFAN_TTL).timestamp():
                await asyncio.to_thread(shutil.rmtree, folder)
            return
        if _usang(dok, sekarang):
            res = await koleksi.delete_one({"id": dok["id"], "updated_at": dok["updated_at"],
                                            "transfer.fase": dok["transfer"]["fase"]})
            if res.deleted_count:
                await asyncio.to_thread(shutil.rmtree, folder)
            return
        transfer = dok.get("transfer") or {}
        if dok.get("status") != "siap" or transfer.get("fase") != "siap":
            return
        expire = transfer.get("sumber_hapus_setelah")
        if not expire or expire > sekarang.isoformat() or transfer.get("sumber_dihapus"):
            return
        if await asyncio.to_thread(_hapus_sumber, folder, dok):
            await koleksi.update_one({"id": dok["id"]},
                                     {"$set": {"transfer.sumber_dihapus": True}})


async def bersihkan_citra(database, akar, sekarang=None):
    sekarang = sekarang or datetime.now(UTC)
    if not akar.is_dir():
        return
    try:
        with kunci(akar / ".retensi"):
            koleksi = database.peta_lapisan
            for folder in akar.iterdir():
                if folder.is_symlink() or not folder.is_dir() or not id_lapisan_sah(folder.name):
                    continue
                try:
                    await _bersihkan_folder(koleksi, folder, sekarang)
                except FileNotFoundError:
                    continue
                except HTTPException as exc:
                    if exc.status_code != 423:
                        raise
                except OSError:
                    logger.exception("Pembersihan lapisan %s akan diulang", folder.name)
            # Draf yang dibuat tetapi belum pernah mengirim potongan bisa
            # memiliki catatan MongoDB tanpa direktori sumber.
            q = {"status": "memproses", "transfer.fase": {"$in": ["unggah", "gagal"]},
                 "updated_at": {"$lte": (sekarang - DRAF_TTL).isoformat()}}
            async for dok in koleksi.find(q, {"id": 1, "updated_at": 1, "transfer.fase": 1}):
                if id_lapisan_sah(dok["id"]) and not (akar / dok["id"]).exists():
                    try:
                        await _bersihkan_folder(koleksi, akar / dok["id"], sekarang)
                    except HTTPException as exc:
                        if exc.status_code != 423:
                            raise
    except HTTPException as exc:
        if exc.status_code != 423:
            raise
