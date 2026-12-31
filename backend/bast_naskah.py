"""Naskah BAST yang dapat disunting di Word lalu dikenali kembali.

Alurnya: naskah baku → DOCX → disunting di Word → diunggah → dibaca di sini →
dicetak ulang sebagai PDF resmi oleh pencetak BAST yang sama. PDF tidak pernah
dikonversi dari berkas Word, jadi kop, tabel barang, blok tanda tangan, dan
lampiran tetap dibuat sistem.

Yang DAPAT disunting: paragraf dasar (di atas Pasal 1) dan seluruh pasal mulai
Pasal 2, termasuk menambah/menghapus pasal dan butir. Yang TERKUNCI: identitas
pihak, tabel barang, penanggung jawab, dan tanda tangan. Bagian itu adalah
data (akses BMN Saya, jurnal, TTD elektronik bergantung padanya); perubahan di
Word tidak dipakai dan dilaporkan terus terang kepada pengunggah.

Teks disimpan sebagai potongan {teks, gaya}, bukan markup. ReportLab
menafsirkan tag seperti <img src=…>, sehingga markup kiriman klien tidak
pernah boleh sampai ke Paragraph.

MURNI: tanpa Mongo.
"""
import hashlib
import io
import json
import re
import zipfile
from collections import Counter
from typing import List
from xml.etree import ElementTree
from xml.sax.saxutils import escape

from pydantic import BaseModel, Field

MAKS_BYTE = 10 * 1024 * 1024
MAKS_BYTE_TERURAI = 60 * 1024 * 1024
MAKS_BERKAS_ZIP = 2000
MAKS_PASAL = 40
MAKS_BUTIR = 60
MAKS_POTONGAN = 200
MAKS_TEKS = 6000
MAKS_JUDUL = 200
MAKS_TOTAL = 80_000
MAKS_RINCIAN = 6
MIME_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_JUDUL_PASAL = re.compile(
    r"^pasal\s+(\d+|[ivxlc]+)\s*(?:[—–:.\-]+\s*(?P<judul>.*))?$", re.I)
_JUDUL_KAPITAL = re.compile(r"^PASAL\s+(\d+|[IVXLC]+)\s+(?P<judul>[^a-z]+)$")
_NOMOR_BUTIR = re.compile(r"^(?:\(\d{1,3}\)|\d{1,3}[.)])\s+")
_SUB_BUTIR = re.compile(r"^(?:[a-z][.)]|\([a-z]\)|[-–•])\s+")
_CATATAN_PJ = re.compile(r"^\d+ BMN Pasal 1 lainnya: tanggung jawab PIHAK KEDUA\.$")
_KONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f\ufffe\uffff]")


class NaskahTidakTerbaca(ValueError):
    """Berkas tidak dapat dikenali; pesannya ditujukan kepada pengguna."""


class PotonganIn(BaseModel):
    teks: str = Field(max_length=MAKS_TEKS)
    gaya: str = Field(default="", pattern=r"^[biu]{0,3}$")


class PasalIn(BaseModel):
    judul: str = Field(default="", max_length=MAKS_JUDUL)
    butir: List[List[PotonganIn]] = Field(min_length=1, max_length=MAKS_BUTIR)


class NaskahIn(BaseModel):
    pembuka: List[List[PotonganIn]] = Field(min_length=1, max_length=20)
    pasal: List[PasalIn] = Field(min_length=1, max_length=MAKS_PASAL)
    # Sidik naskah BAKU saat DOCX diunggah. Bila isian formulir berubah
    # sesudahnya (jenis, barang, jangka waktu, …) naskah baku ikut berubah dan
    # hasil suntingan tidak lagi cocok dengan datanya.
    sidik_baku: str = Field(pattern=r"^[0-9a-f]{64}$")
    nama_berkas: str = Field(default="", max_length=180)


# ── Potongan teks ↔ markup ReportLab ────────────────────────────────────────

def rapikan(potongan) -> list:
    """Gabungkan potongan segaya dan rapatkan spasi; ganti baris dipertahankan."""
    keluar = []
    for p in potongan or []:
        teks = _KONTROL.sub("", str(p["teks"]).replace("\r", "\n"))
        gaya = "".join(g for g in "biu" if g in (p.get("gaya") or ""))
        teks = re.sub(r"[ \t\u00a0]+", " ", teks)
        if keluar and keluar[-1]["teks"][-1:] in " \n":
            teks = teks.lstrip(" ")
        if not teks:
            continue
        # Spasi tak punya gaya yang terlihat; ikut potongan sebelumnya supaya
        # berkas Word yang memecah run di spasi tidak terbaca sebagai suntingan.
        if keluar and (keluar[-1]["gaya"] == gaya or not teks.strip()):
            keluar[-1]["teks"] += teks
        else:
            keluar.append({"teks": teks, "gaya": gaya})
    if keluar:
        keluar[0]["teks"] = keluar[0]["teks"].lstrip()
        keluar[-1]["teks"] = keluar[-1]["teks"].rstrip()
    return [p for p in keluar if p["teks"]]


def polos(potongan) -> str:
    return "".join(p["teks"] for p in potongan or [])


def ke_markup(potongan) -> str:
    """Markup aman: hanya b/i/u/br buatan fungsi ini, sisanya di-escape."""
    hasil = []
    for p in potongan or []:
        teks = escape(p["teks"]).replace("\n", "<br/>")
        for g in "uib":
            if g in (p.get("gaya") or ""):
                teks = f"<{g}>{teks}</{g}>"
        hasil.append(teks)
    return "".join(hasil)


def dari_markup(markup) -> list:
    """Naskah baku ditulis sebagai markup sederhana (b/i/u/br)."""
    keluar = []

    def telusuri(el, gaya):
        if el.tag in ("b", "i", "u"):
            gaya += el.tag
        if el.tag == "br":
            keluar.append({"teks": "\n", "gaya": gaya})
        if el.text:
            keluar.append({"teks": el.text, "gaya": gaya})
        for anak in el:
            telusuri(anak, gaya)
            if anak.tail:
                keluar.append({"teks": anak.tail, "gaya": gaya})

    telusuri(ElementTree.fromstring(f"<x>{markup}</x>"), "")
    return rapikan(keluar)


def naskah_baku(pembuka, pasal) -> dict:
    """`pembuka`: [markup]; `pasal`: [(judul, [markup])]."""
    baku = {"pembuka": [dari_markup(t) for t in pembuka],
            "pasal": [{"judul": judul, "butir": [dari_markup(t) for t in butir]}
                      for judul, butir in pasal]}
    return {**baku, "sidik_baku": sidik(baku)}


def sidik(naskah) -> str:
    isi = {k: naskah[k] for k in ("pembuka", "pasal")}
    return hashlib.sha256(json.dumps(isi, sort_keys=True, ensure_ascii=False)
                          .encode()).hexdigest()


def bersihkan(naskah: NaskahIn) -> dict:
    """Bentuk simpan dari kiriman klien — dirapikan ulang, tidak dipercaya."""
    d = naskah.model_dump()
    hasil = {
        "pembuka": [x for x in map(rapikan, d["pembuka"]) if x],
        "pasal": [{"judul": " ".join(_KONTROL.sub("", p["judul"]).split()),
                   "butir": [x for x in map(rapikan, p["butir"]) if x]}
                  for p in d["pasal"]],
        "sidik_baku": d["sidik_baku"],
        "nama_berkas": _KONTROL.sub("", d["nama_berkas"]),
    }
    _periksa_batas(hasil)
    return hasil


def _periksa_batas(n):
    if not n["pembuka"]:
        raise NaskahTidakTerbaca(
            "Paragraf dasar di atas Pasal 1 kosong. Kembalikan paragraf itu lalu unggah lagi.")
    if not n["pasal"]:
        raise NaskahTidakTerbaca("Tidak ada pasal setelah Pasal 1 pada berkas ini.")
    if len(n["pasal"]) > MAKS_PASAL:
        raise NaskahTidakTerbaca(f"Maksimal {MAKS_PASAL} pasal.")
    total = 0
    for i, p in enumerate(n["pasal"], 2):
        if not p["butir"]:
            raise NaskahTidakTerbaca(f"Pasal {i} belum memiliki isi.")
        if len(p["butir"]) > MAKS_BUTIR:
            raise NaskahTidakTerbaca(f"Pasal {i} melebihi {MAKS_BUTIR} butir.")
        if len(p["judul"]) > MAKS_JUDUL:
            raise NaskahTidakTerbaca(f"Judul Pasal {i} terlalu panjang.")
    for butir in [*n["pembuka"], *(b for p in n["pasal"] for b in p["butir"])]:
        panjang = len(polos(butir))
        total += panjang
        if panjang > MAKS_TEKS or len(butir) > MAKS_POTONGAN:
            raise NaskahTidakTerbaca(
                "Ada butir yang terlalu panjang. Pecah menjadi beberapa butir: "
                f"“{polos(butir)[:60]}…”")
    if total > MAKS_TOTAL:
        raise NaskahTidakTerbaca("Isi naskah terlalu panjang untuk satu BAST.")


def ringkas_perubahan(lama, baru) -> dict:
    """Jumlah yang berubah, untuk diperlihatkan sebelum dokumen dipakai."""
    def kunci(n):
        return Counter(json.dumps(x, sort_keys=True) for x in
                       [*n["pembuka"], *(b for p in n["pasal"] for b in p["butir"])])
    a, b = kunci(lama), kunci(baru)
    judul_a = [p["judul"] for p in lama["pasal"]]
    judul_b = [p["judul"] for p in baru["pasal"]]
    return {"pasal": len(baru["pasal"]) + 1,
            "pasal_baru": [j for j in judul_b if j not in judul_a],
            "pasal_hilang": [j for j in judul_a if j not in judul_b],
            "butir_baru": sum((b - a).values()), "butir_hilang": sum((a - b).values()),
            "berubah": sidik(lama) != sidik(baru)}


# ── Flowable PDF → DOCX ─────────────────────────────────────────────────────

def docx_dari_flowable(el, *, judul="") -> bytes:
    """Terjemahkan flowable BAST ke Word. Sumbernya daftar yang SAMA dengan
    yang dicetak ke PDF, sehingga kedua berkas tidak bisa berbeda isi."""
    from docx import Document
    from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Cm, Pt, RGBColor
    from reportlab.lib.colors import toColor
    from reportlab.platypus import (HRFlowable, Image, KeepTogether, Paragraph,
                                    Spacer, Table)

    d = Document()
    gaya = d.styles["Normal"]
    gaya.font.name, gaya.font.size = "Arial", Pt(9)
    gaya.paragraph_format.space_after = gaya.paragraph_format.space_before = Pt(0)
    d.core_properties.title = judul[:200]
    d.core_properties.author = d.core_properties.comments = ""
    s = d.sections[0]
    s.page_width, s.page_height = Cm(21), Cm(29.7)
    s.left_margin = s.right_margin = Cm(2)
    s.top_margin = s.bottom_margin = Cm(1.6)
    rata = {0: WD_ALIGN_PARAGRAPH.LEFT, 1: WD_ALIGN_PARAGRAPH.CENTER,
            2: WD_ALIGN_PARAGRAPH.RIGHT, 4: WD_ALIGN_PARAGRAPH.JUSTIFY}

    def warna(w):
        return toColor(w).hexval()[2:8].upper()

    def paragraf(wadah, f):
        p = wadah.add_paragraph()
        p.alignment = rata.get(f.style.alignment)
        p.paragraph_format.space_before = Pt(f.style.spaceBefore)
        p.paragraph_format.space_after = Pt(f.style.spaceAfter)
        if _judul("".join(getattr(x, "text", "") for x in f.frags)) is not None:
            p.paragraph_format.keep_with_next = True
        for frag in f.frags:
            r = p.add_run()
            if getattr(frag, "lineBreak", False):
                r.add_break()
            teks = getattr(frag, "text", "")
            r.add_text(teks.replace("\u00a0", " "))
            r.font.size = Pt(frag.fontSize)
            r.bold = "Bold" in frag.fontName or None
            r.italic = "Oblique" in frag.fontName or None
            r.underline = bool(getattr(frag, "us_lines", None)) or None
            hexa = warna(frag.textColor)
            if hexa != "000000":
                r.font.color.rgb = RGBColor.from_string(hexa)

    def jarak(wadah, tinggi):
        p = wadah.add_paragraph()
        p.paragraph_format.line_spacing_rule = WD_LINE_SPACING.EXACTLY
        p.paragraph_format.line_spacing = Pt(max(1, tinggi))

    def pasang(prop, el):
        # Word menolak anak tblPr yang urutannya tidak sesuai skema.
        urutan = ("w:tblBorders", "w:shd", "w:tblLayout", "w:tblCellMar", "w:tblLook")
        i = next(i for i, t in enumerate(urutan) if qn(t) == el.tag)
        prop.insert_element_before(el, *urutan[i + 1:])

    def batas(prop, sisi):
        kotak = OxmlElement("w:tblBorders")
        for nama in sisi:
            b = OxmlElement(f"w:{nama}")
            for k, v in (("val", "single"), ("sz", "4"), ("space", "0"), ("color", "9AA5B1")):
                b.set(qn(f"w:{k}"), v)
            kotak.append(b)
        pasang(prop, kotak)

    def tabel(wadah, t):
        n_baris, n_kolom = len(t._cellvalues), len(t._cellvalues[0])
        lebar = [float(w) for w in t._argW]
        isi = wadah.add_table(n_baris, n_kolom)
        isi.autofit = False
        nyata = {c[0] for c in t._linecmds}
        if nyata & {"GRID", "INNERGRID"}:
            batas(isi._tbl.tblPr,
                  ("top", "left", "bottom", "right", "insideH", "insideV"))
        elif "BOX" in nyata:
            batas(isi._tbl.tblPr, ("top", "left", "bottom", "right", "insideV"))
        # Tanpa garis = kolom label:nilai yang rapat; margin bawaan Word (108
        # twip kiri-kanan) menelan kolom titik dua.
        atas, samping = (30, 80) if nyata & {"GRID", "INNERGRID", "BOX"} else (0, 20)
        tepi = OxmlElement("w:tblCellMar")
        for nama, twip in (("top", atas), ("left", samping),
                           ("bottom", atas), ("right", samping)):
            x = OxmlElement(f"w:{nama}")
            x.set(qn("w:w"), str(twip))
            x.set(qn("w:type"), "dxa")
            tepi.append(x)
        pasang(isi._tbl.tblPr, tepi)

        def posisi(titik):
            k, b = titik
            return k % n_kolom, b % n_baris
        latar = {}
        for cmd in t._bkgrndcmds:
            (k0, b0), (k1, b1) = posisi(cmd[1]), posisi(cmd[2])
            for b in range(b0, b1 + 1):
                for k in range(k0, k1 + 1):
                    latar[b, k] = (cmd[3][(b - b0) % len(cmd[3])]
                                   if cmd[0] == "ROWBACKGROUNDS" else cmd[3])
        gabung = {}
        for cmd in t._spanCmds:
            (k0, b0), (k1, b1) = posisi(cmd[1]), posisi(cmd[2])
            gabung[b0, k0] = (b1, k1)
        for k, w in enumerate(lebar):
            isi.columns[k].width = Pt(w)
        tertutup = set()
        for b, baris in enumerate(t._cellvalues):
            # Baris tabel tidak terbelah halaman; kepala tabel diulang.
            trpr = isi.rows[b]._tr.get_or_add_trPr()
            trpr.append(OxmlElement("w:cantSplit"))
            if b < (t.repeatRows or 0):
                trpr.append(OxmlElement("w:tblHeader"))
            for k, nilai in enumerate(baris):
                if (b, k) in tertutup:
                    continue
                sel = isi.cell(b, k)
                sel.width = Pt(lebar[k])
                if (b, k) in gabung:
                    b1, k1 = gabung[b, k]
                    sel = sel.merge(isi.cell(b1, k1))
                    tertutup |= {(x, y) for x in range(b, b1 + 1) for y in range(k, k1 + 1)}
                if (b, k) in latar and warna(latar[b, k]) != "FFFFFF":
                    shd = OxmlElement("w:shd")
                    shd.set(qn("w:val"), "clear")
                    shd.set(qn("w:fill"), warna(latar[b, k]))
                    sel._tc.get_or_add_tcPr().append(shd)
                for p in list(sel.paragraphs):
                    p._p.getparent().remove(p._p)
                tulis(sel, nilai if isinstance(nilai, (list, tuple)) else [nilai])
                # Word menolak sel yang tidak diakhiri paragraf.
                if not len(sel._tc) or sel._tc[-1].tag != qn("w:p"):
                    jarak(sel, 1)

    def tulis(wadah, daftar):
        for f in daftar:
            if isinstance(f, KeepTogether):
                tulis(wadah, f._content)
            elif isinstance(f, Paragraph):
                paragraf(wadah, f)
            elif isinstance(f, Table):
                tabel(wadah, f)
            elif isinstance(f, Spacer):
                jarak(wadah, f.height)
            elif isinstance(f, HRFlowable):
                p = wadah.add_paragraph()
                p.paragraph_format.line_spacing_rule = WD_LINE_SPACING.EXACTLY
                p.paragraph_format.line_spacing = Pt(2)
                garis = OxmlElement("w:pBdr")
                bawah = OxmlElement("w:bottom")
                for k, v in (("val", "single"), ("sz", str(max(4, round(f.lineWidth * 8)))),
                             ("space", "0"), ("color", "000000")):
                    bawah.set(qn(f"w:{k}"), v)
                garis.append(bawah)
                p._p.get_or_add_pPr().insert_element_before(
                    garis, "w:spacing", "w:ind", "w:jc", "w:rPr")
            elif isinstance(f, Image):
                p = wadah.add_paragraph()
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                gambar = io.BytesIO()
                f._img._image.save(gambar, "PNG")
                gambar.seek(0)
                p.add_run().add_picture(gambar, width=Pt(f.drawWidth), height=Pt(f.drawHeight))
            elif isinstance(f, str) and f:
                wadah.add_paragraph(f)

    tulis(d, el)
    keluar = io.BytesIO()
    d.save(keluar)
    return keluar.getvalue()


# ── DOCX → naskah ───────────────────────────────────────────────────────────

def _buka(data):
    from docx import Document
    if len(data) > MAKS_BYTE:
        raise NaskahTidakTerbaca("Berkas DOCX maksimal 10 MB.")
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            info = z.infolist()
            if (len(info) > MAKS_BERKAS_ZIP
                    or sum(x.file_size for x in info) > MAKS_BYTE_TERURAI):
                raise NaskahTidakTerbaca("Isi berkas DOCX terlalu besar.")
        return Document(io.BytesIO(data))
    except NaskahTidakTerbaca:
        raise
    except Exception as exc:
        raise NaskahTidakTerbaca(
            "Berkas tidak terbaca sebagai DOCX. Simpan dari Word sebagai "
            "“Word Document (.docx)”, bukan .doc atau PDF yang diganti namanya.") from exc


def _potongan(p) -> list:
    """Teks paragraf Word beserta tebal/miring/garis bawahnya."""
    def nyala(rpr, nama):
        el = rpr.find(_W + nama) if rpr is not None else None
        return el is not None and el.get(_W + "val", "1") not in ("0", "false", "none", "off")

    keluar = []
    for r in p.iter(_W + "r"):
        rpr = r.find(_W + "rPr")
        gaya = "".join(g for g in "biu" if nyala(rpr, g))
        teks = ""
        for x in r:
            if x.tag == _W + "t":
                teks += (x.text or "").replace("\n", " ")
            elif x.tag == _W + "tab":
                teks += " "
            elif x.tag == _W + "noBreakHyphen":
                teks += "-"
            elif x.tag in (_W + "br", _W + "cr") and x.get(_W + "type", "textWrapping") == "textWrapping":
                teks += "\n"
        if teks:
            keluar.append({"teks": teks, "gaya": gaya})
    return rapikan(keluar)


def _blok(badan):
    """Paragraf dan tabel tingkat atas; isi kontrol konten ikut dibaca."""
    for el in badan:
        if el.tag in (_W + "p", _W + "tbl"):
            yield el
        elif el.tag == _W + "sdt":
            isi = el.find(_W + "sdtContent")
            if isi is not None:
                yield from _blok(isi)


def _baris_teks(el) -> list:
    """Baris teks sebuah blok — satu entri per paragraf, untuk pembanding."""
    daftar = [el] if el.tag == _W + "p" else el.iter(_W + "p")
    return [t for t in (" ".join(polos(_potongan(p)).split()) for p in daftar) if t]


def _buang_awal(potongan, n):
    keluar = []
    for p in potongan:
        potong = min(n, len(p["teks"]))
        n -= potong
        if p["teks"][potong:]:
            keluar.append({**p, "teks": p["teks"][potong:]})
    return keluar


def _format_nomor(d):
    """(numId, tingkat) → jenis penomoran otomatis Word."""
    try:
        akar = d.part.numbering_part.element
    except (KeyError, NotImplementedError):
        return {}
    abstrak = {}
    for a in akar.iter(_W + "abstractNum"):
        abstrak[a.get(_W + "abstractNumId")] = {
            lvl.get(_W + "ilvl"): lvl.find(_W + "numFmt").get(_W + "val")
            for lvl in a.iter(_W + "lvl") if lvl.find(_W + "numFmt") is not None}
    peta = {}
    for n in akar.iter(_W + "num"):
        rujuk = n.find(_W + "abstractNumId")
        if rujuk is not None:
            peta[n.get(_W + "numId")] = abstrak.get(rujuk.get(_W + "val"), {})
    return peta


def _judul(teks):
    """Judul pasal, atau None bila paragraf ini bukan kepala pasal."""
    teks = " ".join(teks.split())
    cocok = _JUDUL_PASAL.match(teks) or _JUDUL_KAPITAL.match(teks)
    return None if not cocok else (cocok.group("judul") or "").strip()


def baca_docx(data: bytes):
    """→ ({pembuka, pasal}, teks_terkunci). `teks_terkunci` dibandingkan dengan
    DOCX yang seharusnya oleh `beda_terkunci`."""
    d = _buka(data)
    badan = d.element.body
    if any(next(badan.iter(_W + t), None) is not None
           for t in ("ins", "del", "moveFrom", "moveTo")):
        raise NaskahTidakTerbaca(
            "Berkas masih memuat Lacak Perubahan (Track Changes). Di Word pilih "
            "Tinjau → Terima Semua Perubahan, simpan, lalu unggah lagi.")
    blok = list(_blok(badan))
    kepala = [(i, j) for i, el in enumerate(blok) if el.tag == _W + "p"
              and (j := _judul(polos(_potongan(el)))) is not None]
    if not kepala or "OBJEK SERAH TERIMA" not in kepala[0][1].upper():
        raise NaskahTidakTerbaca(
            "“PASAL 1 — OBJEK SERAH TERIMA” tidak ditemukan. Gunakan DOCX yang "
            "diunduh dari BAST ini dan jangan ubah judul Pasal 1.")
    if len(kepala) < 2:
        raise NaskahTidakTerbaca("Tidak ada pasal setelah Pasal 1 pada berkas ini.")
    awal_satu, awal_dua = kepala[0][0], kepala[1][0]

    def tabel_ttd(el):
        isi = _baris_teks(el) if el.tag == _W + "tbl" else []
        return "PIHAK KESATU," in isi and "PIHAK KEDUA," in isi
    akhir = next((i for i in range(awal_dua, len(blok)) if tabel_ttd(blok[i])), None)
    if akhir is None:
        raise NaskahTidakTerbaca(
            "Blok tanda tangan PIHAK KESATU dan PIHAK KEDUA tidak ditemukan. "
            "Unduh DOCX baru; bagian itu tidak boleh dihapus.")
    if kepala[-1][0] > akhir:
        raise NaskahTidakTerbaca("Ada pasal di bawah blok tanda tangan. Pindahkan ke atasnya.")
    awal_dasar = next((i + 1 for i in range(awal_satu - 1, -1, -1)
                       if blok[i].tag == _W + "tbl"), None)
    if awal_dasar is None:
        raise NaskahTidakTerbaca("Tabel identitas PARA PIHAK tidak ditemukan. Unduh DOCX baru.")

    terkunci = [t for el in [*blok[:awal_dasar], *blok[awal_satu:awal_dua], *blok[akhir:]]
                for t in _baris_teks(el)]
    pembuka = [x for x in map(_potongan, blok[awal_dasar:awal_satu]) if x]
    penomoran = _format_nomor(d)
    pasal, hitung, n_tabel = [], Counter(), 0
    menunggu_judul = False
    for el in blok[awal_dasar:awal_satu]:
        _tolak_gambar(el, "paragraf dasar")
    for el in blok[awal_dua:akhir]:
        if el.tag == _W + "tbl":
            # Satu-satunya tabel sah di sini: pembagian penanggung jawab.
            n_tabel += 1
            if n_tabel > 1 or "No. Identitas" not in _baris_teks(el):
                raise NaskahTidakTerbaca(
                    f"Ada tabel tambahan pada Pasal {len(pasal) + 1}. Tabel belum "
                    "didukung; tulis isinya sebagai butir pasal.")
            terkunci += _baris_teks(el)
            continue
        _tolak_gambar(el, f"Pasal {len(pasal) + 1}")
        isi = _potongan(el)
        teks = polos(isi)
        if not teks:
            continue
        judul = _judul(teks)
        if judul is not None:
            pasal.append({"judul": judul, "butir": []})
            hitung.clear()
            menunggu_judul = not judul
            continue
        if menunggu_judul:
            menunggu_judul = False
            if teks == teks.upper() and len(teks) <= MAKS_JUDUL:
                pasal[-1]["judul"] = " ".join(teks.split())
                continue
        if _CATATAN_PJ.match(teks):
            terkunci.append(teks)
            continue
        nomor = el.find(f"{_W}pPr/{_W}numPr")
        awalan = ""
        if nomor is not None:
            nid, lvl = (x.get(_W + "val") if x is not None else "0" for x in
                        (nomor.find(_W + "numId"), nomor.find(_W + "ilvl")))
            jenis = penomoran.get(nid, {}).get(lvl, "decimal")
            if jenis == "bullet":
                awalan = "– "
            elif jenis in ("lowerLetter", "upperLetter"):
                awalan = f"{chr(97 + hitung[nid, lvl] % 26)}. "
                hitung[nid, lvl] += 1
        elif cocok := _NOMOR_BUTIR.match(teks):
            isi = _buang_awal(isi, cocok.end())
        butir = pasal[-1]["butir"]
        if butir and (awalan or (nomor is None and _SUB_BUTIR.match(teks))):
            butir[-1] = rapikan([*butir[-1], {"teks": "\n" + awalan, "gaya": ""}, *isi])
        elif isi:
            butir.append(rapikan(isi))
    hasil = {"pembuka": pembuka, "pasal": pasal}
    _periksa_batas(hasil)
    return hasil, terkunci


def _tolak_gambar(el, letak):
    if any(next(el.iter(_W + t), None) is not None for t in ("drawing", "pict", "object")):
        raise NaskahTidakTerbaca(
            f"Ada gambar atau kotak teks pada {letak}. Hapus dari DOCX; foto barang "
            "dilampirkan lewat pilihan Lampiran pada formulir.")


def beda_terkunci(seharusnya, terbaca) -> list:
    """Perubahan pada bagian terkunci, sebagai kalimat untuk pengguna. Nomor
    diabaikan: DOCX sering diunduh sebelum nomor dipesan."""
    def saring(daftar):
        return Counter(t for t in daftar if not t.startswith("Nomor: "))
    a, b = saring(seharusnya), saring(terbaca)
    hilang, tambah = list((a - b).elements()), list((b - a).elements())
    rincian = [f"Tetap memakai data sistem: “{t[:120]}”" for t in hilang[:MAKS_RINCIAN]]
    rincian += [f"Tidak dipakai: “{t[:120]}”" for t in tambah[:MAKS_RINCIAN]]
    sisa = max(0, len(hilang) - MAKS_RINCIAN) + max(0, len(tambah) - MAKS_RINCIAN)
    if sisa:
        rincian.append(f"… dan {sisa} baris lain.")
    return rincian
