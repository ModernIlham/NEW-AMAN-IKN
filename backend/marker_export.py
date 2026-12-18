"""Skema marker, pengelompokan tiang, dan gambar portabel untuk laporan aset."""
import base64
import io
from hashlib import blake2s
import json
import math
import re
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Literal

from fontTools.pens.basePen import BasePen
from fontTools.svgLib.path import parse_path
from PIL import Image, ImageDraw, ImageFont, ImageOps

from marker_pin import normalisasi_marker_pin, id_galeri_dari_marker

PosisiGambar = Literal["di_luar", "di_dalam"]
TataLetakAset = Literal["aset", "marker_khusus"]
GEOMETRI = json.loads((Path(__file__).parent / "data/geometri_marker.json").read_text())
FONT = Path(__file__).parent / "assets/fonts/Inter.ttf"
BENTUK_LAMA = {
    "bahaya": ("wajik", "#ffcc29", "!", "#17212b"),
    "stop": ("segi-delapan", "#c81e26", "STOP", "#ffffff"),
    "prioritas": ("segitiga-terbalik", "#ffffff", "", "#c81e26"),
    "masuk": ("lingkaran", "#c81e26", "–", "#ffffff"),
    "parkir_larangan": ("lingkaran", "#ffffff", "P", "#c81e26"),
    "kecepatan_40": ("lingkaran", "#ffffff", "40", "#c81e26"),
    "lurus": ("lingkaran", "#1455a3", "↑", "#ffffff"),
    "parkir": ("kotak", "#1455a3", "P", "#ffffff"),
    "fasilitas": ("mendatar", "#1455a3", "≡", "#ffffff"),
    "jurusan": ("mendatar", "#087340", "↑", "#ffffff"),
    "nama_jalan": ("mendatar", "#087340", "≡", "#ffffff"),
    "wisata": ("mendatar", "#754523", "→", "#ffffff"),
}
NAMA_TIANG = {"tunggal": "Tunggal", "f": "Huruf F", "gawang": "Gantry"}
NAMA_BENTUK = {
    "lingkaran": "Lingkaran", "kotak": "Bujur sangkar", "mendatar": "Persegi panjang mendatar",
    "tegak": "Persegi panjang tegak", "wajik": "Belah ketupat", "segitiga": "Segitiga",
    "segitiga-terbalik": "Segitiga terbalik", "segi-lima": "Segi lima", "segi-enam": "Segi enam",
    "segi-delapan": "Segi delapan", "silang": "Silang", "panah": "Papan panah",
}


@dataclass(frozen=True)
class SkemaMarker:
    label: str
    awalan: str

    @property
    def pola_kode(self):
        sela = r"[.\s-]*"
        return "^" + sela + sela.join(self.awalan) + sela + rf"(?:[0-9]{sela}[0-9]{sela}[0-9]{sela})?$"

    def cocok(self, kode):
        return bool(re.fullmatch(self.pola_kode, str(kode or "")))


RAMBU = SkemaMarker("Rambu Tidak Bersuar", "3180102")


def baca_desain(value):
    try:
        return json.loads(normalisasi_marker_pin(value) or "{}")
    except ValueError:
        return {}


def desain_rambu(aset):
    if not RAMBU.cocok(aset.get("asset_code")):
        return None
    d = baca_desain(aset.get("marker_pin"))
    if d.get("mode") == "rambu":
        return d
    return {"tiang": "tunggal", "lengan": "kanan", "penyangga": 2, "daun": [{"bentuk": "kotak"}]}


def koordinat(value, batas):
    try:
        num = float(str(value).strip().replace(",", "."))
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) and abs(num) <= batas else None


@dataclass
class TiangEkspor:
    identitas: str
    lat: float | None
    lng: float | None
    skema: SkemaMarker
    rancangan: dict
    anggota: list[dict] = field(default_factory=list)

    def anggota_urut(self):
        def kunci(aset):
            nup = str(aset["NUP"])
            return (0, int(nup), aset["id"]) if nup.isdecimal() and len(nup) < 18 else (1, nup, aset["id"])
        return sorted(self.anggota, key=kunci)

    @property
    def daun(self):
        anggota = self.anggota_urut()
        daun = [(aset, nomor, daun) for aset in anggota
                for nomor, daun in enumerate(aset["desain"]["daun"], 1)]
        if len(daun) == len(anggota) == 2 and any(
            aset["desain"].get("pasanganTerbalik") == anggota[1 - i]["id"]
            for i, aset in enumerate(anggota)
        ):
            daun.reverse()
        return daun

    @property
    def lokasi(self):
        return " · ".join(dict.fromkeys(str(a["location"]).strip()[:130] for a in self.anggota if a["location"]))

    @property
    def label_tiang(self):
        tipe = self.rancangan["tiang"]
        return NAMA_TIANG[tipe] + (" · Kupu-kupu" if self.rancangan.get("susunan") == "kupu" else "")

    def gambar(self, galeri, *, skala=1):
        daun = self.daun
        utama = self.anggota_urut()[0]
        desain = {**self.rancangan, "lengan": utama["desain"].get("lengan", "kanan")}
        return gambar_tiang(desain, [d for _, _, d in daun], galeri, laporan=True,
                            warna=warna_aset(utama), skala=skala)


def identitas_tiang(aset, desain):
    lat = koordinat(aset.get("koordinat_latitude"), 90)
    lng = koordinat(aset.get("koordinat_longitude"), 180)
    # Kanoniskan -0 dan 0, yang merujuk titik yang sama di peta.
    lat = 0.0 if lat == 0 else lat
    lng = 0.0 if lng == 0 else lng
    key = (aset.get("activity_id") or "", aset.get("kode_satker") or "", lat, lng, desain["tiang"])
    return key if lat is not None and lng is not None else (*key, aset.get("id") or "")


def nomor_tiang(identitas):
    """Nomor pendek yang tetap sama saat urutan atau bagian laporan berubah."""
    raw = json.dumps(identitas, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    nilai = int.from_bytes(blake2s(raw, digest_size=8).digest(), "big")
    return f"{1 + nilai % 9_999_999:07d}"


class DaftarTiang:
    def __init__(self):
        self._tiang = {}

    def tambah(self, aset, desain):
        identitas = identitas_tiang(aset, desain)
        if identitas not in self._tiang:
            lat, lng = identitas[2:4]
            self._tiang[identitas] = TiangEkspor(nomor_tiang(identitas), lat, lng, RAMBU, dict(desain))
        t = self._tiang[identitas]
        if desain.get("susunan") == "kupu" or (desain["tiang"] == "f" and desain["lengan"] != t.rancangan["lengan"]):
            t.rancangan["susunan"] = "kupu"
        t.rancangan["penyangga"] = max(t.rancangan.get("penyangga", 2), desain.get("penyangga", 2))
        t.anggota.append({**{k: aset.get(k) or "" for k in ("id", "activity_id", "asset_code", "NUP", "asset_name",
                                                           "location", "condition", "inventory_status", "marker_pin")},
                          "desain": desain})
        return t.identitas

    def __bool__(self):
        return bool(self._tiang)

    def __iter__(self):
        return iter(self._tiang.values())


async def muat_galeri(database, galeri, desain):
    ids = id_galeri_dari_marker(desain) - galeri.keys()
    if ids:
        async for foto in database.galeri_rambu.find({"_id": {"$in": list(ids)}}, {"gambar": 1}):
            galeri[foto["_id"]] = foto["gambar"]
        for identitas in ids - galeri.keys():
            galeri[identitas] = ""


@lru_cache(maxsize=24)
def _font(size):
    return ImageFont.truetype(str(FONT), size)


class _Jejak(BasePen):
    def __init__(self):
        super().__init__(None)
        self.baris = []

    def _moveTo(self, p):
        self.baris.append([p])

    def _lineTo(self, p):
        self.baris[-1].append(p)

    def _curveToOne(self, p1, p2, p3):
        p0 = self.baris[-1][-1]
        for i in range(1, 13):
            t = i / 12
            u = 1 - t
            self._lineTo(tuple(u**3*a + 3*u*u*t*b + 3*u*t*t*c + t**3*d for a, b, c, d in zip(p0, p1, p2, p3)))

    def _closePath(self):
        self._lineTo(self.baris[-1][0])

    def _endPath(self):
        pass


@lru_cache(maxsize=2000)
def _jejak(path):
    pen = _Jejak()
    parse_path(path, pen)
    return pen.baris


def _gambar_ikon(draw, icon, x, y, ukuran, warna):
    scale = ukuran / 24
    cv = lambda p: (x + p[0] * scale, y + p[1] * scale)
    angka = re.compile(r"-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)")
    tebal = max(1, round(2 * scale))
    for tag, a in GEOMETRI["ikon"].get(icon, ()):
        n = lambda k, default=0: float(a.get(k, default))
        if tag == "path":
            baris = _jejak(a["d"])
        elif tag == "line":
            baris = [[(n("x1"), n("y1")), (n("x2"), n("y2"))]]
        elif tag in ("polyline", "polygon"):
            pts = list(map(float, angka.findall(a["points"])))
            garis = list(zip(pts[::2], pts[1::2]))
            baris = [garis + garis[:1] if tag == "polygon" else garis]
        elif tag in ("circle", "ellipse"):
            rx, ry = n("rx", n("r")), n("ry", n("r"))
            draw.ellipse([cv((n("cx")-rx, n("cy")-ry)), cv((n("cx")+rx, n("cy")+ry))], outline=warna, width=tebal)
            continue
        else:
            x1, y1, w, h = n("x"), n("y"), n("width"), n("height")
            draw.rounded_rectangle([cv((x1,y1)),cv((x1+w,y1+h))], radius=n("rx")*scale, outline=warna, width=tebal)
            continue
        for garis in baris:
            p = [cv(t) for t in garis]
            if p:
                draw.line(p, fill=warna, width=tebal, joint="curve")
                for ujung in (p[0], p[-1]):
                    r = tebal / 2
                    draw.ellipse((ujung[0]-r, ujung[1]-r, ujung[0]+r, ujung[1]+r), fill=warna)


def _foto(value, ukuran=256):
    if not value:
        return None
    try:
        with Image.open(io.BytesIO(base64.b64decode(value.split(",", 1)[-1]))) as img:
            img.draft("RGB", (ukuran, ukuran))
            img.thumbnail((ukuran, ukuran), Image.Resampling.LANCZOS)
            return ImageOps.exif_transpose(img).convert("RGBA")
    except (ValueError, OSError, Image.DecompressionBombError):
        return None


def _png(img):
    buf = io.BytesIO()
    img.save(buf, "PNG")
    buf.seek(0)
    return buf


def warna_aset(aset):
    return GEOMETRI["warna"].get(aset.get("inventory_status"), "#64748b")


def gambar_pin(aset, sampul=None, *, mode_foto=False):
    warna = warna_aset(aset)
    tepi = "#16a34a" if all(str(aset.get(k) or "").strip() for k in ("user", "pengguna_nip", "bast_file_id")) else "#ffffff"
    img = Image.new("RGBA", (114, 126))
    d = ImageDraw.Draw(img)
    foto = _foto(sampul) if mode_foto else None
    if foto:
        d.polygon([(47, 97), (67, 97), (57, 122)], fill=tepi)
        d.rounded_rectangle((9, 4, 105, 102), radius=23, fill=warna, outline=tepi, width=6)
        clip = Image.new("L", (84, 86))
        ImageDraw.Draw(clip).rounded_rectangle((0, 0, 83, 85), radius=17, fill=255)
        img.paste(ImageOps.fit(foto, clip.size), (15, 10), clip)
    else:
        pin = baca_desain(aset.get("marker_pin"))
        if pin.get("mode") == "rambu":
            pin = pin.get("pin", {})
        bentuk = [(17 + 2.2*x, 5 + 2.6*y) for x,y in _jejak(
            "M18 1C8.6 1 1 8.6 1 18c0 11 17 25 17 25s17-14 17-25C35 8.6 27.4 1 18 1Z")[0]]
        d.polygon(bentuk, fill=warna)
        d.line(bentuk, fill=tepi, width=5)
        if pin:
            if pin["circle"] or pin["strokeWidth"]:
                d.ellipse((31, 21, 83, 73), fill=pin["circleColor"] if pin["circle"] else warna,
                          outline=pin["strokeColor"] if pin["strokeWidth"] else None, width=max(1, pin["strokeWidth"]*2))
            if pin["mode"] == "icon":
                _gambar_ikon(d, pin["icon"], 37, 27, 40, pin["iconColor"])
            elif pin["mode"] == "text":
                d.text((57, 47), pin["text"], fill=pin["iconColor"], font=_font(23 if len(pin["text"]) > 2 else 28), anchor="mm")
            else:
                foto_pin = _foto(pin["image"])
                if foto_pin:
                    foto_pin.thumbnail((40, 40))
                    img.alpha_composite(foto_pin, (57-foto_pin.width//2, 47-foto_pin.height//2))
        if sampul or aset.get("photo") or any(aset.get("photos") or ()) or any(aset.get("photo_gridfs_ids") or ()):
            d.ellipse((74, 2, 106, 34), fill="#0f172a", outline="#ffffff", width=2)
            _gambar_ikon(d, "camera", 81, 9, 18, "#ffffff")
    return _png(img)


def informasi_daun(daun):
    return NAMA_BENTUK.get(daun.get("bentuk") or BENTUK_LAMA.get(daun.get("jenis"), ("kotak",))[0], "Bujur sangkar")


def _lukis_daun(img, daun, x, y, galeri, skala=1):
    d = ImageDraw.Draw(img)
    x, y = x * skala, y * skala
    jenis = daun.get("jenis")
    bentuk, isi, simbol, teks = BENTUK_LAMA.get(jenis, (daun.get("bentuk") or "kotak", "#ffffff", "", "#17212b"))
    foto = _foto(galeri.get(daun.get("galeri")) or daun.get("gambar"), max(256, 75*skala))
    if foto:
        bentuk, isi, simbol = daun.get("bentuk") or bentuk, "#ffffff", ""
    garis = [(x + 2*skala*a, y + 2*skala*b) for a,b in _jejak(GEOMETRI["daun"][bentuk])[0]]
    if daun.get("outlineLuar"):
        d.line(garis, fill=daun.get("warnaOutlineLuar") or "#ffffff", width=10*skala, joint="curve")
    d.polygon(garis, fill=isi)
    if foto:
        w, h = 64*skala, 52*skala
        mask = Image.new("L", (w, h))
        ImageDraw.Draw(mask).polygon([(a - x + w/2, b - y + h/2) for a,b in garis], fill=255)
        img.paste(ImageOps.fit(foto, (w, h)), (x-w//2, y-h//2), mask)
    if daun.get("outline", True):
        warna = daun.get("warnaOutline") or ("#c81e26" if jenis in {"prioritas", "parkir_larangan", "kecepatan_40"} else "#1e293b")
        d.line(garis, fill=warna, width=3*skala, joint="curve")
    if simbol:
        d.text((x,y), simbol, fill=teks, font=_font((13 if len(simbol) > 2 else 23)*skala), anchor="mm")
    if jenis == "parkir_larangan" and not foto:
        offset = 13*skala
        d.line((x-offset,y-offset,x+offset,y+offset), fill="#c81e26", width=4*skala)
    if daun.get("papan"):
        w, h = (28,22) if daun["papan"] == "vertikal" else (48,15)
        w, h = w*skala, h*skala
        bawah = y + 27*skala
        d.rectangle((x-w//2,bawah,x+w//2,bawah+h), fill="#ffffff", outline="#1e293b", width=2*skala)
        papan = _foto(galeri.get(daun.get("galeriPapan")) or daun.get("gambarPapan"))
        if papan:
            img.paste(ImageOps.contain(papan, (w-4*skala, h-4*skala)), (x-w//2+2*skala,bawah+2*skala))
        else:
            d.line((x-w//4,bawah+h//2,x+w//4,bawah+h//2), fill="#1e293b", width=2*skala)


def gambar_daun(daun, galeri):
    img = Image.new("RGBA", (76, 84))
    _lukis_daun(img, daun, 38, 28, galeri)
    return _png(img)


def _setengah_lebar_daun(daun, galeri):
    foto = galeri.get(daun.get("galeri")) or daun.get("gambar")
    bentuk = daun.get("bentuk") or "kotak"
    if not foto and daun.get("jenis") in BENTUK_LAMA:
        bentuk = BENTUK_LAMA[daun["jenis"]][0]
    lebar = max(abs(x) for x, _ in _jejak(GEOMETRI["daun"][bentuk])[0]) * 2
    garis = 5 if daun.get("outlineLuar") else 1.5 if daun.get("outline", True) else 0
    return math.ceil(max(lebar + garis, 25 if daun.get("papan") == "horizontal" else 0))


def gambar_tiang(desain, daun, galeri, *, laporan=False, warna="#64748b", skala=1):
    tiang, kupu = desain["tiang"], desain.get("susunan") == "kupu"
    gantry = tiang == "gawang"
    batas = 6 if laporan or gantry else 2
    jumlah = len(daun)
    daun = daun[:batas]
    baris_ganda = gantry or kupu
    x_tiang = 144 if desain.get("lengan") == "kiri" else 24
    if tiang != "f" or kupu:
        x_tiang = 84
    x_daun = 64 if x_tiang == 144 else 105 if x_tiang == 24 else 84
    posisi = []
    tunggal_kupu = tiang == "tunggal" and kupu
    for i in range(0, len(daun), 2 if baris_ganda else 1):
        sebelumnya = daun[max(0, i - (2 if baris_ganda else 1)):i]
        y = posisi[-1][1] + (80 if any(item.get("papan") for item in sebelumnya) else 53) if posisi else 44
        if tunggal_kupu and i+1 < len(daun):
            arah = 1 if desain.get("lengan") == "kanan" else -1
            posisi.extend((84 + arah * sisi * (_setengah_lebar_daun(daun[j], galeri) + 3), y)
                          for j, sisi in ((i, 1), (i+1, -1)))
        elif baris_ganda and i+1 < len(daun):
            posisi.extend([(44,y),(124,y)] if gantry or desain.get("lengan") == "kiri" else [(124,y),(44,y)])
        else:
            posisi.append((x_daun,y))
    # Batas pada gambar ringkasan; setiap daun tetap muncul di lembar rinci.
    # Beri batang yang terlihat di bawah daun/papan paling bawah.
    tinggi = posisi[-1][1] + (73 if any(d.get("papan") for d in daun[-2:]) else 55)
    img = Image.new("RGBA", (168*skala, tinggi*skala))

    def koordinat_skala(*titik):
        return tuple(v*skala for v in titik)

    d = ImageDraw.Draw(img)
    batang = []
    if gantry:
        n = desain.get("penyangga", 2)
        for i in range(n):
            x = 13 + 142*i/(n-1)
            batang.append((x,37,x,tinggi-14))
    else:
        batang.append((x_tiang,39,x_tiang,tinggi-14))
    for y in sorted({y for _, y in posisi}):
        if tunggal_kupu:
            pusat = [x for x, baris in posisi if baris == y]
            if len(pusat) == 2:
                batang.append((pusat[0], y, pusat[1], y))
        elif gantry or kupu:
            batang.extend([(10,y-5,158,y-5),(10,y+7,158,y+7)])
        elif tiang == "f":
            ujung = 14 if x_tiang == 144 else 154
            batang.extend([(x_tiang,y-5,ujung,y-5),(x_tiang,y+7,ujung,y+7)])
    for lebar, w in [(11, "#ffffff"), (6, "#475569")]:
        for garis in batang:
            d.line(koordinat_skala(*garis), fill=w, width=lebar*skala)
    for item, (x, y) in zip(daun, posisi):
        _lukis_daun(img, item, x, y, galeri, skala)
    d.ellipse(koordinat_skala(69, tinggi-21, 99, tinggi-9), fill=warna, outline="#ffffff", width=2*skala)
    if jumlah > batas:
        d.rounded_rectangle(koordinat_skala(120, 4, 166, 25), radius=8*skala, fill="#162637")
        d.text(koordinat_skala(143, 14), f"+{jumlah-batas}", fill="white", font=_font(13*skala), anchor="mm")
    if skala > 1:
        img = img.crop(img.getbbox())
    return _png(img)
