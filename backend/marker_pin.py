"""Desain pin portabel: JSON skalar kecil, aman untuk peta publik/luring.

Ikon custom hanya PNG 64×64 yang dikodekan ulang (tanpa metadata). Tidak ada
SVG/HTML/URL pengguna yang masuk ke divIcon. Batas keras menjaga snapshot,
ekspor, dan perubahan massal tetap kecil. Kosong = pin lama, tanpa migrasi.
"""
import asyncio
import base64
import io
import json
import re

from fastapi import HTTPException
from PIL import Image

IKON_PIN = frozenset({
    "building", "warehouse", "house", "landmark", "monitor", "laptop",
    "printer", "camera", "router", "phone", "car", "truck", "bus", "bike",
    "armchair", "sofa", "archive", "package", "boxes", "wrench", "hammer",
    "plug", "zap", "lightbulb", "trees", "signpost", "cone", "droplets",
    "hospital", "school", "university", "hotel", "store", "church", "factory",
    "tent", "door", "fence", "tablet", "keyboard", "mouse", "cpu",
    "harddrive", "server", "database", "wifi", "network", "usb", "cable",
    "battery", "charging", "circuit", "memory", "scanner", "barcode", "qrcode",
    "ship", "sailboat", "plane", "train", "tram", "ambulance", "forklift",
    "tractor", "construction", "container", "bed", "table", "desk", "floorlamp",
    "ceilinglamp", "rockingchair", "blinds", "briefcase", "drill", "nut", "bolt",
    "cog", "gauge", "weight", "power", "paintbrush", "paintroller", "axe",
    "pickaxe", "ruler", "fuel", "parking", "milestone", "route", "map",
    "mappin", "compass", "navigation", "dam", "waves", "mountain", "trash",
    "recycle", "bath", "shower", "fridge", "washer", "microwave", "cookingpot",
    "utensils", "coffee", "cup", "ac", "fan", "heater", "tv",
    "radio", "speaker", "headphones", "microphone", "video", "webcam", "projector",
    "music", "piano", "guitar", "film", "satellite", "radiotower", "antenna",
    "key", "lock", "shield", "siren", "extinguisher", "cctv", "facescan",
    "fingerprint", "bell", "flashlight", "alert", "lifebuoy", "stethoscope", "heart",
    "cross", "pill", "syringe", "microscope", "testtube", "flask", "dna",
    "thermometer", "accessibility", "document", "files", "folder", "clipboard", "book",
    "library", "notebook", "pen", "pencil", "calculator", "calendar", "mail",
    "inbox", "stamp", "scale", "gavel", "presentation", "sprout", "flower",
    "leaf", "pine", "shovel", "wheat", "fish", "bird", "rabbit",
    "dumbbell", "volleyball", "goal", "medal", "trophy", "timer", "binoculars",
    "backpack", "umbrella", "telescope",
    "buildinglow", "castle", "houseplus", "houseplug", "housewifi", "bricks", "cuboid",
    "doorclosed", "paneldoor", "vault", "busfront", "carfront", "taxi", "caravan",
    "cablecar", "rocket", "shipwheel", "anchor", "traintrack", "railway", "planestart",
    "planeland", "luggage", "packageopen", "packagecheck", "packageplus", "packageout", "packagefind",
    "truckelectric", "pcase", "monitorup", "monitorcheck", "monitordot", "monitorplay", "monitorphone",
    "laptopminimal", "mousepointer", "touchpad", "hdmi", "ethernet", "webpanel", "cloud",
    "cloudupload", "clouddownload", "servercog", "servercrash", "harddiskdown", "harddiskup", "pcchip",
    "bot", "workflow", "braces", "caliper", "rulerpen", "draftcompass", "trianglemeasure",
    "compassmeasure", "electricpole", "electricplug", "electricunplug", "batteryfull", "batterylow", "batterywarning",
    "batterypack", "wind", "magnet", "testelectric", "radar", "scanline", "settings",
    "toolcase", "anvil", "scissors", "brushclean", "droplet", "glasswater", "bubbles",
    "wavesladder", "recyclebin", "leafcircle", "earth", "earthlock", "treesdeciduous", "palm",
    "sun", "moon", "rain", "drizzle", "lightning", "snow", "cloudsnow",
    "cloudfog", "tornado", "rainbow", "sunrise", "sunset", "flame", "flamekindling",
    "thermohigh", "thermolow", "umbrellaopen", "cloudsun", "cloudmoon", "banknote", "coins",
    "wallet", "creditcard", "receipt", "receipttax", "shoppingcart", "basket", "shoppingbag",
    "tags", "tag", "ticket", "piggybank", "chartcolumn", "chartline", "chartpie",
    "chartarea", "trendingup", "percent", "handcoins", "palette", "pencilpaint", "penline",
    "highlighter", "eraser", "paintbucket", "spraycan", "pipette", "ribbon", "frame",
    "image", "images", "notepad", "paperclip", "sticky", "origami", "wand",
    "gem", "flowerart", "puzzle", "apple", "banana", "cherry", "citrus",
    "grape", "carrot", "salad", "egg", "milk", "beef", "fishfood",
    "sandwich", "pizza", "cake", "cookie", "croissant", "souppot", "dessert",
    "kitchenknife", "person", "users", "contact", "idcard", "badgeid", "hardhat",
    "briefcasework", "handshake", "helpdesk", "baby", "footprints", "hand", "handhelp",
    "heartlove", "smile", "megaphone", "speech", "message", "phonecall", "phoneclassic",
    "flag", "flagtri", "star", "circle", "square", "triangle", "diamond",
    "hexagon", "octagon", "pentagon", "target", "crosshair", "locate", "check",
    "crossmark", "question", "info", "warningtriangle", "ban", "bookmark", "shirt",
    "glasses", "watch", "crown", "dog", "cat", "rat", "turtle",
    "snail", "shrimp", "worm", "paw", "bug", "brain", "bone",
    "ear", "eye", "handheart", "heartplus", "bandage", "pillbottle", "venetianmask",
    "scanheart", "testtubes", "swords", "club", "spade", "tenttree", "mountainsnow",
    "rollercoaster", "ferriswheel", "drum", "drumstick", "designpin",
    "rambupetunjuk", "rambustop", "rambuarah", "rambupejalan",
})
BATAS_JSON = 14000
BATAS_GAMBAR = 10000
AWAL_PNG = "data:image/png;base64,"
BAWAAN = {"v": 1, "mode": "icon", "icon": "package", "text": "A", "image": "",
          "circle": True, "circleColor": "#ffffff", "strokeColor": "#334155",
          "strokeWidth": 1, "iconColor": "#0f172a"}


TIANG_RAMBU = ("tunggal", "f", "gawang")
BATAS_JSON_RAMBU = 30000
BATAS_GAMBAR_RAMBU = 5000
ID_GALERI_RAMBU = re.compile(r"[0-9a-f]{64}")
BENTUK_RAMBU = (
    "lingkaran", "kotak", "mendatar", "tegak", "wajik", "segitiga", "segitiga-terbalik",
    "segi-lima", "segi-enam", "segi-delapan", "silang", "panah",
)
HURUF_PAPAN = ("standar", "tebal", "sempit", "monospace")
DAUN_RAMBU = (
    "bahaya", "stop", "prioritas", "masuk", "parkir_larangan", "kecepatan_40",
    "lurus", "parkir", "fasilitas", "jurusan", "nama_jalan", "wisata",
)


def _baca_png(data, batas):
    if not isinstance(data, str) or not data.startswith(AWAL_PNG):
        raise ValueError("Gambar marker harus PNG standar 64×64")
    try:
        blob = base64.b64decode(data[len(AWAL_PNG):], validate=True)
    except (ValueError, TypeError) as exc:
        raise ValueError("Isi gambar marker tidak valid") from exc
    if len(blob) > batas or not blob.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError(f"Gambar marker harus PNG maksimal {batas // 1000} KB")
    return blob


def _normalisasi_rambu(raw):
    if set(raw) - {"v", "mode", "tiang", "susunan", "lengan", "penyangga", "daun", "gayaFoto", "pin", "pasanganTerbalik"}:
        raise ValueError("Properti marker rambu tidak dikenal")
    lama = raw.get("tiang") == "kupu"
    tiang = "tunggal" if lama else raw.get("tiang")
    susunan = "kupu" if lama else raw.get("susunan", "standar")
    lengan = raw.get("lengan", "kanan")
    penyangga = raw.get("penyangga", 2)
    if type(raw.get("v")) is not int or raw["v"] != 1 or tiang not in TIANG_RAMBU:
        raise ValueError("Jenis tiang rambu tidak valid")
    if (susunan not in ("standar", "kupu") or lengan not in ("kiri", "kanan")
            or type(penyangga) is not int or penyangga not in (2, 3, 4)):
        raise ValueError("Susunan tiang rambu tidak valid")
    daun = raw.get("daun")
    if not isinstance(daun, list) or not daun or (tiang != "gawang" and len(daun) > 2):
        raise ValueError("Catat satu atau dua daun rambu per aset")
    gaya_foto = raw.get("gayaFoto", "rambu")
    if gaya_foto not in ("rambu", "standar"):
        raise ValueError("Gaya foto rambu tidak valid")
    bersih = []
    for item in daun:
        if not isinstance(item, dict) or set(item) - {
            "jenis", "bentuk", "papan", "gambar", "gambarPapan", "teksPapan",
            "hurufPapan", "outline", "warnaOutline", "outlineLuar", "warnaOutlineLuar", "galeri", "galeriPapan", "arahMuka"
        }:
            raise ValueError("Data daun rambu tidak valid")
        jenis, bentuk, papan = item.get("jenis", ""), item.get("bentuk", ""), item.get("papan", "")
        teks, huruf = item.get("teksPapan", ""), item.get("hurufPapan", "standar")
        if (jenis not in ("", *DAUN_RAMBU) or bentuk not in ("", *BENTUK_RAMBU)
                or not (jenis or bentuk) or papan not in ("", "horizontal", "vertikal")):
            raise ValueError("Bentuk daun rambu atau papan tambahan tidak valid")
        if not isinstance(teks, str) or len(teks) > 120 or huruf not in HURUF_PAPAN:
            raise ValueError("Teks papan maksimal 120 karakter dan jenis huruf harus valid")
        hasil = {"jenis": jenis, "papan": papan}
        arah_muka = item.get("arahMuka")
        if arah_muka is not None:
            if type(arah_muka) is not int or not 0 <= arah_muka < 360:
                raise ValueError("Arah muka rambu harus berupa derajat bulat 0–359")
            hasil["arahMuka"] = arah_muka
        for opsi, warna, bawaan in (("outline", "warnaOutline", True), ("outlineLuar", "warnaOutlineLuar", False)):
            aktif, kode = item.get(opsi, bawaan), item.get(warna, "")
            if type(aktif) is not bool or not isinstance(kode, str) or (
                kode and not re.fullmatch(r"#[0-9a-fA-F]{6}", kode)
            ):
                raise ValueError("Pengaturan outline rambu tidak valid")
            if aktif != bawaan:
                hasil[opsi] = aktif
            if kode:
                hasil[warna] = kode.lower()
        if bentuk:
            hasil["bentuk"] = bentuk
        for k, ref in (("gambar", "galeri"), ("gambarPapan", "galeriPapan")):
            id_foto = item.get(ref, "")
            if not isinstance(id_foto, str) or (id_foto and not ID_GALERI_RAMBU.fullmatch(id_foto)):
                raise ValueError("Referensi galeri rambu tidak valid")
            if id_foto and (k == "gambar" or papan):
                hasil[ref] = id_foto
                continue
            gambar = item.get(k, "")
            if gambar != "":
                _baca_png(gambar, BATAS_GAMBAR_RAMBU)
                if k == "gambar" or papan:
                    hasil[k] = gambar
        if papan and teks:
            hasil["teksPapan"] = teks
        if papan and huruf != "standar":
            hasil["hurufPapan"] = huruf
        bersih.append(hasil)
    hasil = {
        "v": 1, "mode": "rambu", "tiang": tiang,
        "lengan": lengan if tiang == "f" or (tiang == "tunggal" and susunan == "kupu") else "kanan",
        "penyangga": penyangga if tiang == "gawang" else 2,
        "daun": bersih,
    }
    if tiang != "gawang" and susunan == "kupu":
        hasil["susunan"] = "kupu"
    pasangan = raw.get("pasanganTerbalik", "")
    if not isinstance(pasangan, str) or (pasangan and not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", pasangan)):
        raise ValueError("Referensi pasangan rambu tidak valid")
    if pasangan:
        hasil["pasanganTerbalik"] = pasangan
    if gaya_foto != "rambu":
        hasil["gayaFoto"] = gaya_foto
    pin = raw.get("pin")
    if pin is not None:
        if not isinstance(pin, dict) or pin.get("mode") not in ("icon", "text", "custom"):
            raise ValueError("Desain pin rambu tidak valid")
        hasil["pin"] = json.loads(normalisasi_marker_pin(json.dumps(pin, separators=(",", ":"))))
    return json.dumps(hasil, separators=(",", ":"), ensure_ascii=False)


def normalisasi_marker_pin(value):
    """Validasi ringan tanpa I/O/Pillow; juga dipakai model Pydantic."""
    if value is None or value == "":
        return ""
    if not isinstance(value, str) or len(value) > BATAS_JSON_RAMBU:
        raise ValueError("Desain marker terlalu besar atau formatnya tidak valid")
    try:
        raw = json.loads(value)
    except (ValueError, RecursionError) as exc:
        raise ValueError("Desain marker tidak valid") from exc
    if isinstance(raw, dict) and raw.get("mode") == "rambu":
        return _normalisasi_rambu(raw)
    if len(value) > BATAS_JSON or not isinstance(raw, dict) or set(raw) - set(BAWAAN):
        raise ValueError("Properti desain marker tidak dikenal")
    d = {**BAWAAN, **raw}
    if type(d["v"]) is not int or d["v"] != 1 or d["mode"] not in ("icon", "text", "custom"):
        raise ValueError("Jenis desain marker tidak valid")
    if not isinstance(d["icon"], str) or d["icon"] not in IKON_PIN:
        raise ValueError("Ikon marker tidak dikenal")
    if not isinstance(d["text"], str) or not re.fullmatch(r"[A-Za-z0-9]{1,3}", d["text"]):
        raise ValueError("Huruf marker harus 1–3 huruf Latin atau angka")
    if type(d["circle"]) is not bool:
        raise ValueError("Pilihan lingkaran marker tidak valid")
    if type(d["strokeWidth"]) not in (int, float) or d["strokeWidth"] not in (0, 1, 2, 3):
        raise ValueError("Ketebalan garis marker harus 0–3")
    for k in ("circleColor", "strokeColor", "iconColor"):
        if not isinstance(d[k], str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", d[k]):
            raise ValueError("Warna marker harus kode heksadesimal enam digit")
        d[k] = d[k].lower()
    if d["mode"] == "custom":
        _baca_png(d["image"], BATAS_GAMBAR)
    else:
        d["image"] = ""
    # Hilangkan data tak relevan agar ganti jenis tidak membawa teks/gambar lama.
    if d["mode"] != "text":
        d["text"] = "A"
    if d["mode"] != "icon":
        d["icon"] = "package"
    return json.dumps(d, separators=(",", ":"), ensure_ascii=True)


def _standarkan_png(data, batas):
    blob = _baca_png(data, batas)
    try:
        with Image.open(io.BytesIO(blob)) as src:
            if src.format != "PNG" or src.size != (64, 64) or getattr(src, "n_frames", 1) != 1:
                raise ValueError("Gambar marker harus PNG statis 64×64")
            src.load()
            clean = Image.new("RGBA", (64, 64))
            clean.paste(src.convert("RGBA"))
            out = io.BytesIO()
            clean.save(out, format="PNG", optimize=True)
        if out.tell() > batas:
            raise ValueError(f"Gambar marker terlalu rinci (maksimal {batas // 1000} KB)")
        return AWAL_PNG + base64.b64encode(out.getvalue()).decode("ascii")
    except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ValueError("Gambar marker rusak atau tidak dapat dibaca") from exc


def _standarkan(value):
    value = normalisasi_marker_pin(value)
    if not value:
        return value
    d = json.loads(value)
    if d["mode"] == "custom":
        d["image"] = _standarkan_png(d["image"], BATAS_GAMBAR)
    elif d["mode"] == "rambu":
        if d.get("pin", {}).get("mode") == "custom":
            d["pin"]["image"] = _standarkan_png(d["pin"]["image"], BATAS_GAMBAR)
        for item in d["daun"]:
            for k in ("gambar", "gambarPapan"):
                if k in item:
                    item[k] = _standarkan_png(item[k], BATAS_GAMBAR_RAMBU)
    hasil = json.dumps(d, separators=(",", ":"), ensure_ascii=False)
    if len(hasil) > BATAS_JSON_RAMBU:
        raise ValueError("Desain marker terlalu besar")
    return hasil


def id_galeri_dari_marker(value):
    if not value or not isinstance(value, str):
        return set()
    try:
        d = json.loads(value)
    except (ValueError, RecursionError):
        return set()
    if not isinstance(d, dict) or d.get("mode") != "rambu" or not isinstance(d.get("daun"), list):
        return set()
    return {item[key] for item in d["daun"] if isinstance(item, dict) for key in ("galeri", "galeriPapan")
            if isinstance(item.get(key), str) and ID_GALERI_RAMBU.fullmatch(item[key])}


async def bersihkan_marker_doc(doc):
    """Dipanggil SEBELUM tulisan pada create/PUT/PATCH/batch/impor."""
    if "marker_pin" in doc:
        try:
            doc["marker_pin"] = await asyncio.to_thread(_standarkan, doc["marker_pin"])
            ids = id_galeri_dari_marker(doc["marker_pin"])
            if ids:
                from db import db
                if await db.galeri_rambu.count_documents({"_id": {"$in": list(ids)}}) != len(ids):
                    raise ValueError("Foto galeri rambu tidak ditemukan.")
        except ValueError as exc:
            raise HTTPException(422, detail=str(exc)) from exc


def marker_pin_publik(value):
    """Allowlist ulang saat baca data lama/restore, tanpa menerbitkan key liar."""
    try:
        return normalisasi_marker_pin(value)
    except ValueError:
        return ""
