"""Proses anak satu inti untuk piramida Web Mercator dari GeoTIFF dan BigTIFF.

Tidak memuat aplikasi, MongoDB, atau rahasia server. Hanya driver GTiff lokal
yang dibuka. GDAL membaca jendela per ubin dan dapat memakai overview internal.
"""
from pillow_guard import block_image_math

block_image_math()

import json
import math
import os
import shutil
import sys
import time
from pathlib import Path

from peta_lapisan_utils import UBIN_MAKS_PER_LAPISAN, jumlah_ubin, normalisasi_batas, rentang_ubin

SISI = 256
DUNIA = 2 * math.pi * 6378137
BATAS_RAM = 1536 * 1024**2
INTERVAL = 32


def rencana(src):
    from rasterio.warp import calculate_default_transform, transform_bounds
    if not src.crs:
        raise ValueError("TIFF belum memiliki koordinat. Gunakan GeoTIFF dengan CRS yang valid.")
    if not 1 <= src.count <= 16 or src.dtypes[0] not in ("uint8", "uint16"):
        raise ValueError("Gunakan citra 8 atau 16 bit tanpa tanda, maksimal 16 kanal.")
    barat, selatan, timur, utara = transform_bounds(src.crs, "EPSG:4326", *src.bounds, densify_pts=41)
    batas, galat = normalisasi_batas(dict(barat=barat, selatan=selatan, timur=timur, utara=utara))
    if galat:
        raise ValueError(galat[0])
    transform, _, _ = calculate_default_transform(src.crs, "EPSG:3857", src.width, src.height, *src.bounds)
    resolusi = abs(transform.a)
    if not math.isfinite(resolusi) or not resolusi:
        raise ValueError("Resolusi citra tidak valid.")
    maksimum = min(21, max(0, math.ceil(math.log2(DUNIA / SISI / resolusi))))
    minimum = max(0, min(maksimum, math.floor(math.log2(360 / (timur - barat)))))
    while jumlah_ubin(batas, minimum, maksimum) > UBIN_MAKS_PER_LAPISAN:
        maksimum -= 1
        minimum = min(minimum, maksimum)
    return {"batas": batas, "zoom_min": minimum, "zoom_maks": maksimum,
            "crs_asal": src.crs.to_string()[:60], "format": "webp"}


def _peta(src, area, z):
    from rasterio.enums import ColorInterp, Resampling
    from rasterio.transform import from_origin
    from rasterio.vrt import WarpedVRT
    x0, x1, y0, y1 = area
    panjang = DUNIA / (2**z)
    piksel = panjang / SISI
    posisi = from_origin(x0 * panjang - DUNIA / 2, DUNIA / 2 - y0 * panjang, piksel, piksel)
    palet = ColorInterp.palette in src.colorinterp
    return WarpedVRT(src, crs="EPSG:3857", transform=posisi, width=(x1-x0+1)*SISI,
                     height=(y1-y0+1)*SISI, add_alpha=ColorInterp.alpha not in src.colorinterp,
                     warp_mem_limit=32, resampling=Resampling.nearest if palet else Resampling.bilinear)


def _baca(vrt, sx, sy, warna):
    import numpy as np
    from PIL import Image
    from rasterio.windows import Window
    from rasterio.enums import ColorInterp
    jenis = list(vrt.colorinterp)
    alpha = jenis.index(ColorInterp.alpha) + 1 if ColorInterp.alpha in jenis else vrt.count
    rgb = [ColorInterp.red, ColorInterp.green, ColorInterp.blue]
    if all(c in jenis for c in rgb):
        kanal = [jenis.index(c) + 1 for c in rgb]
    else:
        kanal = [1] if vrt.count < 4 or warna is not None else [1, 2, 3]
    data = vrt.read([*kanal, alpha], window=Window(sx*SISI, sy*SISI, SISI, SISI))
    if data.dtype == np.uint16:
        data = (data >> 8).astype(np.uint8)
    if not data[-1].any():
        return None
    if warna is not None:
        rgba = warna[data[0]].copy()
        rgba[:, :, 3] = np.minimum(rgba[:, :, 3], data[-1])
    else:
        rgba = np.moveaxis(data if len(kanal) == 3 else data[[0, 0, 0, 1]], 0, 2)
    return Image.fromarray(rgba)


def _jalur(folder, z, x, y):
    return folder / str(z) / str(x) / f"{y}.webp"


def _induk(folder, z, x, y):
    from PIL import Image
    hasil = None
    for dx in (0, 1):
        for dy in (0, 1):
            anak = _jalur(folder, z + 1, x * 2 + dx, y * 2 + dy)
            if anak.is_file():
                if hasil is None:
                    hasil = Image.new("RGBA", (SISI, SISI))
                with Image.open(anak) as im:
                    kecil = im.convert("RGBA").resize((SISI // 2, SISI // 2), Image.Resampling.LANCZOS)
                    hasil.paste(kecil, (dx * (SISI // 2), dy * (SISI // 2)))
    return hasil


def _simpan(im, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    im.save(tmp, format="WEBP", quality=86, method=3)
    os.replace(tmp, path)


def proses(folder, lewat, ruang_min, lapor):
    import numpy as np
    import rasterio
    from rasterio.enums import ColorInterp
    from contextlib import nullcontext
    with rasterio.Env(GDAL_CACHEMAX=64 * 1024**2, GDAL_NUM_THREADS="1", GDAL_PAM_ENABLED="NO",
                      GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", PROJ_NETWORK="OFF",
                      GDAL_GEOREF_SOURCES="INTERNAL"), rasterio.open(
                          folder / "sumber.tif", driver="GTiff", sharing=False) as src:
        meta = rencana(src)
        batas, zmin, zmaks = meta["batas"], meta["zoom_min"], meta["zoom_maks"]
        total = jumlah_ubin(batas, zmin, zmaks)
        warna = None
        if ColorInterp.palette in src.colorinterp:
            if src.dtypes[0] != "uint8":
                raise ValueError("Ekspor palet warna ke RGB sebelum mengunggah.")
            kamus = src.colormap(1)
            warna = np.array([kamus.get(i, (0, 0, 0, 0)) for i in range(256)], dtype=np.uint8)
        lewat = min(lewat, total)
        lapor({"lewat": lewat, "total": total})
        terakhir = time.monotonic()
        urut = jumlah = ukuran = 0
        for z in range(zmaks, zmin - 1, -1):
            area = rentang_ubin(batas, z)
            x0, x1, y0, y1 = area
            with (_peta(src, area, z) if z == zmaks else nullcontext()) as vrt:
                for y in range(y0, y1+1):
                    for x in range(x0, x1+1):
                        urut += 1
                        path = _jalur(folder, z, x, y)
                        if urut > lewat and not path.is_file():
                            if urut == lewat + 1 or urut % INTERVAL == 0:
                                if shutil.disk_usage(folder).free < ruang_min + 16 * 1024**2:
                                    raise ValueError("Ruang server hampir penuh. Kosongkan ruang dan lanjutkan proses.")
                            im = _baca(vrt, x-x0, y-y0, warna) if vrt is not None else _induk(folder, z, x, y)
                            if im is not None:
                                _simpan(im, path)
                        if path.is_file():
                            jumlah += 1
                            ukuran += path.stat().st_size
                        if urut > lewat and (urut % INTERVAL == 0 or time.monotonic() - terakhir >= 3):
                            lapor({"lewat": urut, "total": total})
                            terakhir = time.monotonic()
        if not jumlah:
            raise ValueError("Citra tidak menghasilkan ubin yang terlihat. Periksa koordinat dan nilai NoData.")
        lapor({"lewat": total, "total": total, "hasil": {
            **meta, "jumlah_ubin": jumlah, "ukuran_byte": ukuran}})


def cetak(data):
    print(json.dumps(data, allow_nan=False), flush=True)


if __name__ == "__main__":
    import resource
    os.nice(10)
    resource.setrlimit(resource.RLIMIT_AS, (BATAS_RAM, BATAS_RAM))
    try:
        proses(Path(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), cetak)
    except ValueError as exc:
        # Hanya teruskan pesan yang ditentukan di sini, bukan path atau log GDAL.
        pesan = str(exc)
        if not pesan.startswith(("TIFF belum", "Gunakan citra", "Batas ", "Resolusi citra",
                                 "Ekspor palet", "Ruang server", "Citra tidak")):
            pesan = "Metadata GeoTIFF tidak dapat diproses. Periksa format dan koordinat."
        cetak({"galat": pesan})
        sys.exit(1)
    except Exception as exc:
        print(type(exc).__name__, file=sys.stderr)
        cetak({"galat": "GeoTIFF gagal dibaca. Periksa format, blok data, dan ruang server."})
        sys.exit(1)
