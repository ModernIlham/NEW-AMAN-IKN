"""Uji lokal Pillow lama/baru dan WebP pembanding opsional. Tak ada unggahan."""
import argparse
import io
import json
import math
from pathlib import Path
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageStat, features

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from foto_kompresi import enkode_webp, hemat_persen, sumber_foto_valid, verifikasi_foto


def contoh_teks():
    gambar = Image.new("RGB", (720, 224), "white")
    draw = ImageDraw.Draw(gambar)
    for i, ukuran in enumerate((12, 14, 16, 18, 20)):
        warna = ("#171717", "#0c4eae", "#a70935", "#071f36", "#148155")[i]
        y = 12 + i * 40
        draw.text((18, y), "ASET 3070102001    NUP 14825    RUANG 302", fill=warna,
                  font=ImageFont.load_default(size=ukuran))
        draw.line((16, y + 28, 704, y + 28), fill=warna, width=1)
    buf = io.BytesIO()
    gambar.save(buf, "PNG")
    return buf.getvalue()


def tampilan(data):
    with Image.open(io.BytesIO(data)) as gambar:
        rgba = gambar.convert("RGBA")
        latar = Image.new("RGB", gambar.size, "white")
        latar.paste(rgba, mask=rgba.getchannel("A"))
        return latar


def metrik(sumber, hasil):
    with Image.open(io.BytesIO(hasil)) as gambar:
        if gambar.format != "WEBP":
            raise ValueError("Pembanding harus berformat WebP")
    awal, akhir = tampilan(sumber), tampilan(hasil)
    if awal.size != akhir.size:
        raise ValueError("Resolusi pembanding harus sama")
    # Tepi asli = perubahan luminans >= 40 terhadap tetangga kiri/atas.
    y = awal.convert("L")
    dx = ImageChops.difference(y, ImageChops.offset(y, 1, 0))
    dy = ImageChops.difference(y, ImageChops.offset(y, 0, 1))
    dx.paste(0, (0, 0, 1, y.height))
    dy.paste(0, (0, 0, y.width, 1))
    tepi = ImageChops.lighter(dx, dy).point(lambda v: 255 if v >= 40 else 0)
    beda = ImageChops.difference(awal, akhir)

    def rms(mask=None):
        stat = ImageStat.Stat(beda, mask)
        n = sum(stat.count)
        return round(math.sqrt(sum(stat.sum2) / n), 3) if n else None

    return {"bytes": len(hasil), "hemat_persen": round(hemat_persen(len(sumber), len(hasil)), 2),
            "rmse_rgb": rms(), "rmse_tepi": rms(tepi), "lolos_verifikasi_baru": verifikasi_foto(sumber, hasil)}


def evaluasi(sumber, pembanding=None):
    if not sumber_foto_valid(sumber):
        raise ValueError("Sumber harus berupa foto statis valid")
    lama = io.BytesIO()
    with Image.open(io.BytesIO(sumber)) as gambar:
        if gambar.format not in ("JPEG", "PNG"):
            raise ValueError("Pilih JPEG atau PNG untuk konversi pertama")
        gambar.save(lama, "WEBP", quality=82, alpha_quality=100, method=6)
    baru = enkode_webp(sumber)
    hasil = {"sumber_bytes": len(sumber), "lama": metrik(sumber, lama.getvalue()),
             "baru": metrik(sumber, baru) if baru else None}
    if pembanding:
        hasil["pembanding"] = metrik(sumber, pembanding)
    return hasil


def evaluasi_kanvas(chromium):
    """Uji jalur unggahan nyata dengan label sintetis, tanpa membuka aplikasi."""
    import base64
    from uji_browser import Browser

    kode = (ROOT / "frontend/src/lib/imageCompression.js").read_text(encoding="utf-8")
    label = contoh_teks()
    uri = "data:image/png;base64," + base64.b64encode(label).decode("ascii")
    # Setiap run memakai dokumen kosong. Hanya label buatan yang masuk ke JS.
    skrip = """(async (kode, uri, fallback) => {
      const modul = URL.createObjectURL(new Blob([kode], {type: "text/javascript"}));
      const bitmap = window.createImageBitmap;
      try {
        if (fallback) window.createImageBitmap = undefined;
        const api = await import(modul);
        const blob = await (await fetch(uri)).blob();
        const file = new File([blob], "label.png", {type: blob.type});
        const dariFile = await api.compressImageFile(file);
        const dariUrl = await api.compressDataUrl(dariFile);
        const kecil = await api.compressImageFile(file, {maxBytes: 14000});
        const thumb = await api.generateThumbnailFromDataUrl(dariUrl);
        return [dariFile.startsWith("data:image/png;"), dariUrl,
                kecil.startsWith("data:image/webp;"), thumb.startsWith("data:image/jpeg;")];
      } finally {
        window.createImageBitmap = bitmap;
        URL.revokeObjectURL(modul);
      }
    })"""
    browser = Browser(chromium)
    keluaran = {}
    try:
        for mode in ("ImageBitmap", "HTMLImageElement"):
            args = json.dumps([kode, uri, mode == "HTMLImageElement"])
            png, hasil, webp, thumb = browser.js(f"{skrip}(...{args})")
            if not (png and hasil.startswith("data:image/png;") and webp and thumb):
                raise RuntimeError(f"{mode} menghasilkan format gambar yang tidak sesuai")
            data = base64.b64decode(hasil.split(",", 1)[1], validate=True)
            kandidat = enkode_webp(data)
            if kandidat is None or not verifikasi_foto(label, kandidat):
                raise RuntimeError(f"{mode} mengubah piksel label")
            keluaran[mode] = metrik(label, kandidat)
    finally:
        browser.close()
    return keluaran


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sumber", nargs="*", type=Path, help="JPEG atau PNG lokal")
    parser.add_argument("--pembanding", type=Path, help="Folder WebP dengan nama dasar yang sama")
    parser.add_argument("--chromium", help="Lokasi Chromium untuk menguji unggahan label sintetis")
    args = parser.parse_args()
    print(json.dumps({"pillow": Image.__version__, "libwebp": features.version("webp")}))
    print(json.dumps({"teks": evaluasi(contoh_teks())}))
    if args.chromium:
        print(json.dumps({"kanvas": evaluasi_kanvas(args.chromium)}))
    for path in args.sumber:
        ref = args.pembanding / (path.stem + ".webp") if args.pembanding else None
        print(json.dumps({path.name: evaluasi(path.read_bytes(), ref.read_bytes() if ref else None)}))
