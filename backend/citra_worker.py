"""Antrean persisten per VPS. Satu proses raster berprioritas rendah pada satu waktu."""
import asyncio
import json
import logging
import os
import sys
import time
from contextlib import suppress
from datetime import datetime, timezone
from pathlib import Path

from fastapi import HTTPException
from citra_retensi import SUMBER_TTL, bersihkan_citra
from citra_transfer import SUMBER, SISA_MIN, kunci
from peta_lapisan_utils import id_lapisan_sah

logger = logging.getLogger(__name__)
_task = None


async def _raster(koleksi, dok, folder, locks):
    info = dok["transfer"]
    q = {"id": dok["id"], "status": "memproses", "transfer.fase": "proses"}
    if (folder / SUMBER).stat().st_size != info["ukuran"]:
        raise ValueError("Ukuran sumber berubah")
    # Tidak mewariskan kredensial database, token, dan konfigurasi aplikasi.
    env = {k: os.environ[k] for k in ("PATH", "LANG", "LD_LIBRARY_PATH") if k in os.environ}
    env.update(OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1", MKL_NUM_THREADS="1",
               PROJ_NETWORK="OFF", GDAL_NUM_THREADS="1")
    child = await asyncio.create_subprocess_exec(
        sys.executable, "-E", "-s", str(Path(__file__).with_name("citra_raster.py").resolve()),
        str(folder.resolve()), str(info.get("lewat", 0)), str(SISA_MIN),
        env=env, cwd=folder, pass_fds=tuple(f.fileno() for f in locks), stdout=asyncio.subprocess.PIPE)
    hasil = None
    galat = "Proses citra terhenti. Lanjutkan dari ubin yang sudah tersimpan."
    try:
        while True:
            baris = await asyncio.wait_for(child.stdout.readline(), timeout=600)
            if not baris:
                break
            lapor = json.loads(baris)
            if "galat" in lapor:
                galat = lapor["galat"]
                continue
            hasil = lapor.get("hasil")
            res = await koleksi.update_one(q, {"$set": {
                "transfer.lewat": lapor["lewat"], "transfer.total": lapor["total"]}})
            if not res.matched_count:
                return
        status = await child.wait()
    finally:
        if child.returncode is None:
            with suppress(ProcessLookupError):
                child.kill()
            await child.wait()
    if status or not hasil:
        await koleksi.update_one(q, {"$set": {"transfer.fase": "gagal", "transfer.pesan": galat}})
        return
    selesai = datetime.now(timezone.utc)
    await koleksi.update_one(q, {"$set": {
        **hasil, "transfer.sumber_hapus_setelah": (selesai + SUMBER_TTL).isoformat(), "transfer.fase": "siap", "transfer.pesan": "", "aktif": True, "status": "siap",
        "updated_at": selesai.isoformat()}, "$inc": {"version": 1}})


async def kerjakan_satu(database, akar):
    koleksi = database.peta_lapisan
    q = {"jenis": "citra", "status": "memproses", "transfer.fase": {"$in": ["antre", "proses"]}}
    dok = await koleksi.find_one(q, sort=[("updated_at", 1)])
    if not dok:
        return False
    if not id_lapisan_sah(dok["id"]):
        return False
    folder = akar / dok["id"]
    try:
        with kunci(akar / ".raster") as global_lock, kunci(folder / ".transfer") as lokal:
            # Baca ulang setelah kedua kunci dipegang. "proses" tanpa kunci
            # berarti worker sebelumnya telah mati dan boleh dilanjutkan.
            dok = await koleksi.find_one({**q, "id": dok["id"]})
            if not dok:
                return False
            await koleksi.update_one({"id": dok["id"]}, {"$set": {"transfer.fase": "proses"}})
            try:
                await _raster(koleksi, dok, folder, [global_lock, lokal])
            except Exception:
                logger.exception("Proses raster %s terhenti", dok["id"])
                await koleksi.update_one({"id": dok["id"], "transfer.fase": "proses"}, {"$set": {
                    "transfer.fase": "gagal", "transfer.pesan": "Periksa sumber dan ruang server lalu lanjutkan."}})
    except HTTPException as exc:
        if exc.status_code == 423:
            return False
        raise
    return True


async def _loop():
    from routes.peta_lapisan import akar_ubin, db
    bersih_berikut = 0
    while True:
        try:
            if time.monotonic() >= bersih_berikut:
                bersih_berikut = time.monotonic() + 300
                await bersihkan_citra(db, akar_ubin())
            if await kerjakan_satu(db, akar_ubin()):
                continue
        except Exception:
            logger.exception("Antrean citra belum dapat dibaca")
        await asyncio.sleep(8)


def start_citra():
    global _task
    if _task is None or _task.done():
        _task = asyncio.create_task(_loop())


async def stop_citra():
    global _task
    if _task:
        _task.cancel()
        with suppress(asyncio.CancelledError):
            await _task
        _task = None
