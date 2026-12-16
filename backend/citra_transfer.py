"""Berkas GeoTIFF di disk privat, potongan berurutan dan arsip lapisan lama."""
import errno
import hashlib
import io
import json
import os
import re
import shutil
import zipfile
from contextlib import contextmanager
from pathlib import Path

from fastapi import HTTPException

BAGIAN = 4 * 1024**2
SISA_MIN = 3 * 1024**3
MAKS_BERKAS = 256 * 1024**3
SUMBER = "sumber.tif"
AWAL = "00" * 32
MAGIC = (b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+")


@contextmanager
def kunci(path: Path):
    """Satu penulis per berkas di semua worker pada VPS yang sama."""
    import fcntl
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise HTTPException(423, "Berkas sedang diproses. Coba lagi sebentar.") from None
        yield lock


def cukup_ruang(akar, perlu):
    akar.mkdir(parents=True, exist_ok=True)
    if shutil.disk_usage(akar).free - perlu < SISA_MIN:
        raise HTTPException(507, "Ruang server tidak cukup. Progres yang sudah diterima tetap tersimpan.")


def sambung(rantai, digest):
    return hashlib.sha256(bytes.fromhex(rantai) + bytes.fromhex(digest)).hexdigest()


def tulis_bagian(folder, posisi, data, sha256, transfer):
    """Pemanggil memegang kunci sampai offset Mongo dikonfirmasi.

    Jika proses mati sesudah fsync, ekor yang belum diakui ditimpa saat retry.
    """
    ukuran = transfer["ukuran"]
    if not data or len(data) != min(BAGIAN, ukuran - posisi):
        raise HTTPException(400, "Ukuran bagian tidak sesuai.")
    if not posisi and not data.startswith(MAGIC):
        raise HTTPException(400, "Berkas bukan TIFF atau BigTIFF.")
    if hashlib.sha256(data).hexdigest() != sha256:
        raise HTTPException(422, "Checksum bagian tidak sesuai.")
    baru = posisi + len(data)
    rantai = sambung(transfer["rantai"], sha256)
    if baru == ukuran and rantai != transfer["sidik"]:
        raise HTTPException(422, "Isi berkas berubah. Pilih kembali berkas asli.")
    cukup_ruang(folder, len(data))
    sumber = folder / SUMBER
    if posisi and (not sumber.is_file() or sumber.stat().st_size < posisi):
        raise HTTPException(409, "Data server tidak lengkap. Periksa penyimpanan sebelum melanjutkan.")
    try:
        with sumber.open("r+b" if sumber.exists() else "wb") as output:
            output.seek(posisi)
            output.write(data)
            output.truncate()
            output.flush()
            os.fsync(output.fileno())
    except OSError as exc:
        if exc.errno in (errno.ENOSPC, errno.EDQUOT):
            raise HTTPException(507, "Ruang server habis. Kosongkan ruang lalu lanjutkan unggahan.") from exc
        raise
    return baru, rantai


def geojson(dok):
    return {"type": "FeatureCollection", "name": dok["nama"],
            "label_zoom_min": dok.get("label_zoom_min"),
            "features": [{"type": "Feature", "id": f["id"], "geometry": f["geometri"],
                          "properties": {k: v for k, v in f.items() if k not in ("id", "geometri")}}
                         for f in dok.get("fitur", [])]}


class _Aliran(io.RawIOBase):
    """zipfile menulis satu entri sebelum konsumen mengambil byte berikutnya."""
    def __init__(self):
        self.buffer = bytearray()

    def write(self, data):
        self.buffer.extend(data)
        return len(data)

    def ambil(self):
        data = bytes(self.buffer)
        self.buffer.clear()
        return data


def arsip_xyz(folder, dok):
    """Streaming ZIP64 tanpa salinan seluruh citra di RAM atau disk."""
    aliran = _Aliran()
    metadata = {k: dok.get(k) for k in (
        "nama", "tanggal_rekam", "sumber", "batas", "zoom_min", "zoom_maks", "format", "crs_asal")}
    metadata.update({"skema": "XYZ", "crs": "EPSG:3857", "piksel": 256,
                     "pola": "{z}/{x}/{y}." + dok["format"]})
    with zipfile.ZipFile(aliran, "w", allowZip64=True) as arsip:
        arsip.writestr("metadata.json", json.dumps(metadata, ensure_ascii=False, indent=2))
        yield aliran.ambil()
        for path in folder.glob("*/*/*." + dok["format"]):
            nama = path.relative_to(folder).as_posix()
            if not re.fullmatch(r"[0-9]+/[0-9]+/[0-9]+\.(webp|jpg|png)", nama):
                continue
            if path.is_file() and path.resolve().is_relative_to(folder.resolve()):
                arsip.write(path, nama)
                yield aliran.ambil()
    yield aliran.ambil()
