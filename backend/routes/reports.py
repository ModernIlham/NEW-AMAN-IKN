"""
Report generation routes.
Extracted from server.py to reduce monolithic file size.
Contains: Rekapitulasi, DBHI, RHI, BAHI, SP, LHI, Executive Summary,
          Berita Acara, SPTJM, Surat Koreksi, and Report Settings.
"""
import asyncio
from pegawai_utils import label_identitas_cetak
import io
import os
import logging
import base64
from typing import Optional, List
from datetime import datetime, timezone
import inventarisasi_stempel as stempel_inv
import laporan_filter as lfil
import laporan_tataletak as ltl
import laporan_jenjang as ljj
import laporan_blok as lbk
import laporan_kolom as lkl
import ikon_kelompok
import laporan_linimasa as llm
import kodefikasi_utils as kod
import data_aset_pdf as dap
from asset_sorting import (ASSET_SORT_OPTIONS, urutkan_harga_aset, batas_harga, harga_float,
                          CODE_NUP_SORTS, urutkan_kode_nup_aset)
import organisasi_utils as org
import spasial_utils as su
from pathlib import Path

# Template directory - relative to this file's location (works on any server)
TEMPLATES_DIR = str(Path(__file__).resolve().parent.parent / "templates")

from fastapi import APIRouter, HTTPException, Query, Request, UploadFile, File, Depends
from fastapi.responses import StreamingResponse, HTMLResponse
from pydantic import BaseModel, ValidationError
from asset_filter_details import DetailFilterAset, baca_detail_filter_aset

from db import db
from auth_utils import (require_user, require_admin, require_super_admin,
                        require_user_or_query_token)
from shared_utils import (pastikan_akses_kegiatan_id, ambang_kapitalisasi, filter_aset_pembukuan,
                          filter_aset_perhitungan,
                          get_photo_from_gridfs, limiter, pengaturan_kop,
                          scope_query_aset, scope_query_field_satker,
                          kode_satker_user, _q_pejabat_satker,
                          eselon_satker)
from report_filters import active_asset_filter
from report_read_limits import baca_laporan_lengkap
from report_utils import berstiker, hitung_status_stiker, distribusi_pengguna
from satker_utils import NILAI_DOKUMEN, NILAI_DOKUMEN_DEFAULT
from markupsafe import Markup
from marker_export import DaftarTiang, RAMBU, TataLetakAset, desain_rambu, identitas_tiang, muat_galeri, nomor_tiang
from marker_report import baris_pdf_marker

logger = logging.getLogger(__name__)

reports_router = APIRouter()


def kunci_urut_bmn(a) -> tuple:
    """Kunci urut baku daftar BMN: KODE BARANG menaik, lalu NUP menaik.

    NUP diurut sebagai ANGKA, bukan teks. Ini bukan kehalusan: NUP tersimpan
    sebagai string, dan urutan teks menaruh "10" sebelum "2" — daftar resmi
    jadi terlihat acak di mata pemeriksa yang membaca per kode barang. NUP
    yang bukan angka (kosong, "-", atau isian aneh dari impor) sengaja jatuh
    ke BELAKANG kelompok kodenya supaya tak menyela deret angka; nilai
    mentahnya jadi kunci ketiga agar urutan tetap deterministik (dua baris
    tanpa NUP tak boleh bertukar tempat antar-cetakan).
    """
    from kodefikasi_utils import normalize_kode as _nk
    kode = _nk(a.get("asset_code"))
    mentah = str(a.get("NUP") if a.get("NUP") is not None else "").strip()
    try:
        nup = (0, int(mentah))
    except (TypeError, ValueError):
        nup = (1, 0)
    return (kode, nup, mentah)


def urut_bmn(daftar):
    """Salinan daftar aset terurut kode barang → NUP (lihat `kunci_urut_bmn`)."""
    return sorted(daftar or [], key=kunci_urut_bmn)


def _tahun_perolehan(v):
    """Tahun 4-digit dari tanggal perolehan aneka format (temuan #43).

    'YYYY-MM-DD' → potong 4; 'DD/MM/YYYY' & format lain → cari 19xx/20xx
    pertama; tak ketemu → '-'. Dulu str[:4] menghasilkan 'DD/M' utk data lama.
    """
    import re as _re
    s = str(v or "").strip()
    if not s:
        return "-"
    if len(s) >= 4 and s[:4].isdigit() and s[:2] in ("19", "20"):
        return s[:4]
    m = _re.search(r"(19|20)\d{2}", s)
    return m.group(0) if m else "-"


def _jinja_env():
    """Jinja Environment with HTML/XML autoescaping ON for every report template.
    Autoescape neutralises XSS from user-supplied asset/satker fields rendered
    into the HTML/PDF reports; base64 image data-URIs are unaffected (the base64
    alphabet has no HTML metacharacters). Server-built HTML (e.g. status_detail)
    is passed through markupsafe.Markup so only that trusted markup stays raw."""
    from jinja2 import Environment, FileSystemLoader, select_autoescape
    env = Environment(
        loader=FileSystemLoader(TEMPLATES_DIR),
        autoescape=select_autoescape(["html", "xml"]),
    )
    from report_fonts import report_font_css
    env.globals["report_font_css"] = report_font_css
    return env


# ============================================================================
# KOP SURAT (LETTERHEAD) HELPER
# ============================================================================

def _kop_surat_flowables(settings, doc_width):
    """Build classic Indonesian kop surat flowables for ReportLab reports.

    Layout: logo kiri (jika ada), blok teks instansi di tengah —
    nama_instansi (besar, reguler), nama_unit_organisasi + nama_sub_unit
    (TEBAL, kapital), alamat_instansi kecil dan bisa multi-baris (tiap
    Enter di pengaturan menjadi baris kop sendiri) — lalu garis ganda
    tebal+tipis. Degrades gracefully: baris kosong dilewati, tanpa logo ->
    teks saja. Returns [] bila settings kosong.
    """
    from reportlab.platypus import Table, TableStyle, Paragraph, Spacer, Image as RLImage, HRFlowable
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib import colors as rl_colors
    from reportlab.lib.units import mm as rl_mm, cm as rl_cm
    from reportlab.lib.enums import TA_CENTER
    from reportlab.lib.utils import ImageReader

    settings = settings or {}
    nama_instansi = (settings.get("nama_instansi") or "").strip()
    nama_unit = (settings.get("nama_unit_organisasi") or "").strip()
    nama_sub_unit = (settings.get("nama_sub_unit") or "").strip()
    alamat = (settings.get("alamat_instansi") or "").strip()
    logo_url = settings.get("logo_url", "") or ""

    if not (nama_instansi or nama_unit or nama_sub_unit or alamat or logo_url.startswith("data:")):
        return []

    styles = getSampleStyleSheet()
    # Gaya sesuai contoh kop resmi: baris 1 besar (nama instansi), baris 2-3
    # TEBAL (unit organisasi + sub-unit/satker), alamat kecil bisa multi-baris.
    instansi_style = ParagraphStyle('KopInstansi', parent=styles['Normal'], fontSize=13, alignment=TA_CENTER, fontName='Helvetica', leading=16)
    unit_style = ParagraphStyle('KopUnit', parent=styles['Normal'], fontSize=12, alignment=TA_CENTER, fontName='Helvetica-Bold', leading=15)
    alamat_style = ParagraphStyle('KopAlamat', parent=styles['Normal'], fontSize=8.5, alignment=TA_CENTER, leading=11, textColor=rl_colors.HexColor("#333333"))

    # Escape teks kop sebelum masuk Paragraph. Nama instansi/unit/alamat berasal
    # dari Pengaturan — satu '&' atau '<' di sana menggagalkan parser XML
    # ReportLab dan meruntuhkan SETIAP dokumen resmi yang memakai kop ini
    # (LHI, BAST, LPB, LBP, dst.) dengan 500 permanen. Kop dipakai bersama, jadi
    # menambal di sini melindungi semua generator sekaligus.
    from xml.sax.saxutils import escape as _esc
    text_flow = []
    if nama_instansi:
        text_flow.append(Paragraph(_esc(nama_instansi.upper()), instansi_style))
    if nama_unit:
        text_flow.append(Paragraph(_esc(nama_unit.upper()), unit_style))
    if nama_sub_unit:
        text_flow.append(Paragraph(_esc(nama_sub_unit.upper()), unit_style))
    # Alamat multi-baris: tiap baris (Enter di pengaturan) jadi baris sendiri
    for line in alamat.splitlines():
        line = line.strip()
        if line:
            text_flow.append(Paragraph(_esc(line), alamat_style))

    # Logo: decode data-URI base64 -> BytesIO -> Image (same approach as _generate_cover_page)
    logo_img = None
    if logo_url.startswith("data:"):
        try:
            header, b64data = logo_url.split(",", 1)
            logo_bytes = base64.b64decode(b64data)
            logo_buffer = io.BytesIO(logo_bytes)
            iw, ih = ImageReader(io.BytesIO(logo_bytes)).getSize()
            target_h = 1.8 * rl_cm
            target_w = target_h * (iw / float(ih)) if ih else target_h
            logo_img = RLImage(logo_buffer, width=target_w, height=target_h)
        except Exception:
            logo_img = None

    flowables = []
    if logo_img is not None and text_flow:
        # Logo di kiri, blok teks instansi DIPUSATKAN pada ruang di kanan logo
        # (bukan pada seluruh lebar halaman). Dengan begitu setiap baris —
        # termasuk baris 1 (nama instansi) yang paling panjang — berbagi satu
        # sumbu tengah yang sama dan tidak menjorok mendekati logo. side_w
        # dibatasi agar kolom teks tak pernah kolaps (logo lebar → tak crash).
        side_w = max(logo_img.drawWidth + 3*rl_mm, 2.0*rl_cm)
        side_w = min(side_w, doc_width * 0.30)
        kop_table = Table([[logo_img, text_flow]], colWidths=[side_w, doc_width - side_w])
        kop_table.setStyle(TableStyle([
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('ALIGN', (0, 0), (0, 0), 'CENTER'),
            ('LEFTPADDING', (0, 0), (-1, -1), 0),
            ('RIGHTPADDING', (0, 0), (-1, -1), 0),
            ('TOPPADDING', (0, 0), (-1, -1), 0),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 0),
        ]))
        flowables.append(kop_table)
    elif logo_img is not None:
        logo_img.hAlign = 'CENTER'
        flowables.append(logo_img)
    else:
        flowables.extend(text_flow)

    # Garis ganda khas kop surat: tebal + tipis
    flowables.append(Spacer(1, 2*rl_mm))
    flowables.append(HRFlowable(width="100%", thickness=2.2, color=rl_colors.black, spaceBefore=0, spaceAfter=1.5))
    flowables.append(HRFlowable(width="100%", thickness=0.7, color=rl_colors.black, spaceBefore=0, spaceAfter=0))
    flowables.append(Spacer(1, 5*rl_mm))
    return flowables


# ============================================================================
# SHARED REPORT DESIGN SYSTEM (official ReportLab reports)
# ============================================================================
# Uniform typography, title blocks, tables, signature blocks, margins and
# page footers for the official reports: Berita Acara Tim Internal, SPTJM,
# Surat Koreksi, DBHI, RHI, BAHI, SP Hasil, SP Pelaksanaan.
# Styling/layout only -- report content is produced by each builder.

_PALETTE = {
    "header_bg": "#f1f5f9",   # table header / total-row background
    "grid": "#cbd5e1",        # table grid lines + footer rule
    "zebra": "#f8fafc",       # alternate row background on large tables
    "ink": "#1e293b",         # dark slate text (table headers)
    "muted": "#64748b",       # small gray text / page footer
}

REPORT_STYLES = None  # lazily-built shared stylesheet, see _get_report_styles()


def _get_report_styles():
    """REPORT_STYLES: one shared getSampleStyleSheet-derived style set used by
    every official ReportLab report (Helvetica family throughout)."""
    global REPORT_STYLES
    if REPORT_STYLES is not None:
        return REPORT_STYLES

    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib import colors as rl_colors
    from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY, TA_LEFT, TA_RIGHT

    ss = getSampleStyleSheet()
    ink = rl_colors.HexColor(_PALETTE["ink"])
    muted = rl_colors.HexColor(_PALETTE["muted"])

    REPORT_STYLES = {
        # Document title block
        'DocTitle': ParagraphStyle('DocTitle', parent=ss['Title'], fontName='Helvetica-Bold',
                                   fontSize=12, leading=15, alignment=TA_CENTER,
                                   spaceBefore=0, spaceAfter=2),
        'DocSubtitle': ParagraphStyle('DocSubtitle', parent=ss['Normal'], fontSize=10,
                                      leading=13, alignment=TA_CENTER, spaceAfter=2),
        'DocNumber': ParagraphStyle('DocNumber', parent=ss['Normal'], fontSize=9.5,
                                    leading=12.5, alignment=TA_CENTER, spaceAfter=2),
        # Running text
        'Body': ParagraphStyle('Body', parent=ss['Normal'], fontSize=9.5, leading=13,
                               alignment=TA_JUSTIFY, spaceAfter=4),
        'BodyIndent': ParagraphStyle('BodyIndent', parent=ss['Normal'], fontSize=9.5,
                                     leading=13, alignment=TA_JUSTIFY, leftIndent=20,
                                     spaceAfter=3),
        'Heading': ParagraphStyle('Heading', parent=ss['Normal'], fontName='Helvetica-Bold',
                                  fontSize=9.5, leading=13, spaceBefore=6, spaceAfter=4),
        'Small': ParagraphStyle('Small', parent=ss['Normal'], fontSize=8, leading=10,
                                textColor=muted),
        'Meta': ParagraphStyle('Meta', parent=ss['Normal'], fontSize=8.5, leading=11.5,
                               textColor=ink, spaceAfter=2),
        # Table cells
        'TableHeader': ParagraphStyle('TableHeader', parent=ss['Normal'], fontName='Helvetica-Bold',
                                      fontSize=8.5, leading=10.5, alignment=TA_CENTER, textColor=ink),
        'Cell': ParagraphStyle('Cell', parent=ss['Normal'], fontSize=8.5, leading=10.5,
                               alignment=TA_LEFT),
        'CellCenter': ParagraphStyle('CellCenter', parent=ss['Normal'], fontSize=8.5,
                                     leading=10.5, alignment=TA_CENTER),
        'CellRight': ParagraphStyle('CellRight', parent=ss['Normal'], fontSize=8.5,
                                    leading=10.5, alignment=TA_RIGHT),
        'CellBold': ParagraphStyle('CellBold', parent=ss['Normal'], fontName='Helvetica-Bold',
                                   fontSize=8.5, leading=10.5, alignment=TA_LEFT),
        'CellBoldCenter': ParagraphStyle('CellBoldCenter', parent=ss['Normal'], fontName='Helvetica-Bold',
                                         fontSize=8.5, leading=10.5, alignment=TA_CENTER),
        'CellBoldRight': ParagraphStyle('CellBoldRight', parent=ss['Normal'], fontName='Helvetica-Bold',
                                        fontSize=8.5, leading=10.5, alignment=TA_RIGHT),
        # Signature block
        'Signature': ParagraphStyle('Signature', parent=ss['Normal'], fontSize=9.5,
                                    leading=13, alignment=TA_CENTER),
    }
    return REPORT_STYLES


def _std_doc(buffer, landscape_mode=False):
    """SimpleDocTemplate with the uniform report margins (2cm sides, 1.6cm top/bottom)."""
    from reportlab.platypus import SimpleDocTemplate
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.units import cm as rl_cm
    return SimpleDocTemplate(
        buffer,
        pagesize=landscape(A4) if landscape_mode else A4,
        leftMargin=2 * rl_cm, rightMargin=2 * rl_cm,
        topMargin=1.6 * rl_cm, bottomMargin=1.6 * rl_cm,
    )


def _title_block(judul, nomor=None, subjudul=None):
    """Centered document title flowables (multi-line judul via '\\n'), with
    optional subtitle and 'Nomor: ...' line, plus consistent trailing space."""
    from reportlab.platypus import Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm
    st = _get_report_styles()
    flow = []
    for line in str(judul).split("\n"):
        flow.append(Paragraph(line.upper(), st['DocTitle']))
    if subjudul:
        flow.append(Paragraph(str(subjudul), st['DocSubtitle']))
    if nomor:
        flow.append(Paragraph(f"Nomor: {nomor}", st['DocNumber']))
    flow.append(Spacer(1, 6 * rl_mm))
    return flow


def _std_table_style(header=True, zebra=False, total_row=False, extra=None):
    """Uniform TableStyle: light header band, thin grid, tight padding,
    VALIGN TOP, 8.5pt text. Optional zebra striping and bold total row.
    Per-column alignment (e.g. right-aligned numerics) via `extra` commands."""
    from reportlab.platypus import TableStyle
    from reportlab.lib import colors as rl_colors
    grid = rl_colors.HexColor(_PALETTE["grid"])
    header_bg = rl_colors.HexColor(_PALETTE["header_bg"])
    zebra_bg = rl_colors.HexColor(_PALETTE["zebra"])
    cmds = [
        ('GRID', (0, 0), (-1, -1), 0.5, grid),
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('FONTSIZE', (0, 0), (-1, -1), 8.5),
        ('LEFTPADDING', (0, 0), (-1, -1), 4),
        ('RIGHTPADDING', (0, 0), (-1, -1), 4),
        ('TOPPADDING', (0, 0), (-1, -1), 3),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 3),
    ]
    body_start = 0
    if header:
        body_start = 1
        cmds += [
            ('BACKGROUND', (0, 0), (-1, 0), header_bg),
            ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
            ('ALIGN', (0, 0), (-1, 0), 'CENTER'),
            ('VALIGN', (0, 0), (-1, 0), 'MIDDLE'),
        ]
    if zebra:
        body_end = -2 if total_row else -1
        cmds.append(('ROWBACKGROUNDS', (0, body_start), (-1, body_end),
                     [rl_colors.white, zebra_bg]))
    if total_row:
        cmds += [
            ('BACKGROUND', (0, -1), (-1, -1), header_bg),
            ('FONTNAME', (0, -1), (-1, -1), 'Helvetica-Bold'),
        ]
    if extra:
        cmds += list(extra)
    return TableStyle(cmds)


def _fit_col_widths(widths, avail):
    """Scale relative column widths so the table spans the available width."""
    total = float(sum(widths))
    if total <= 0:
        return widths
    return [w * avail / total for w in widths]


async def _nomor_terbooking(kegiatan_id, jenis_naskah="Berita Acara"):
    """Nomor surat keluar ter-booking/disahkan TERBARU untuk kegiatan ini di
    Registrasi Persuratan — menutup untai booking → cetak: nomor yang dipesan
    lewat tombol Booking Nomor otomatis tampil di PDF (audit G3 #1). '' bila
    tidak ada."""
    if not str(kegiatan_id or "").strip():
        return ""
    doc = await db.surat.find_one(
        {"jenis": "keluar", "kegiatan_id": str(kegiatan_id),
         "jenis_naskah": jenis_naskah,
         "status": {"$in": ["dibooking", "disahkan"]}},
        {"_id": 0, "nomor": 1}, sort=[("created_at", -1)])
    return str((doc or {}).get("nomor") or "").strip()


async def _peta_subsub_kelompok(codes):
    """Peta kode barang → nama Sub-sub Kelompok (uraian kodefikasi TERDALAM
    yang terdaftar). Dipakai tabel aset ringkas: label klasifikasi di atas
    kode+NUP. Bila referensi belum lengkap, kembalikan '' (didegradasi rapi)."""
    from kodefikasi_utils import normalize_kode, hierarchy_prefixes
    bersih = {normalize_kode(c) for c in codes if str(c or "").strip()}
    if not bersih:
        return {}
    prefixes = set()
    for c in bersih:
        for _lvl, pfx in hierarchy_prefixes(c):
            prefixes.add(pfx)
    if not prefixes:
        return {}
    docs = await db.kodefikasi.find(
        {"kode": {"$in": list(prefixes)}},
        {"_id": 0, "kode": 1, "uraian": 1},
    ).to_list(len(prefixes) + 1)
    uraian = {d["kode"]: str(d.get("uraian") or "").strip() for d in docs}
    out = {}
    for c in bersih:
        nama = ""
        for _lvl, pfx in hierarchy_prefixes(c):
            if uraian.get(pfx):
                nama = uraian[pfx]      # prefix terdalam yang cocok menang
        out[c] = nama
    return out


async def _peta_uraian_bidang(codes):
    """Peta kode BIDANG (3 digit) → uraian kodefikasi. Dipakai baris sekat
    pembagi daftar barang. Bidang yang belum terdaftar di referensi tidak
    dikarang — sekatnya cukup menyebut kodenya saja."""
    from kodefikasi_utils import LEVEL_LENGTHS, normalize_kode
    n = LEVEL_LENGTHS[2]
    bidang = {normalize_kode(c)[:n] for c in codes if str(c or "").strip()}
    bidang = {b for b in bidang if len(b) == n}
    if not bidang:
        return {}
    docs = await db.kodefikasi.find(
        {"kode": {"$in": list(bidang)}}, {"_id": 0, "kode": 1, "uraian": 1},
    ).to_list(len(bidang) + 1)
    return {d["kode"]: str(d.get("uraian") or "").strip() for d in docs}


def _baris_sekat_bidang(kode_bidang, nama_bidang, jumlah, n_kolom, st,
                        keterangan=""):
    """Baris SEKAT PEMBAGI satu kelompok BIDANG beserta jumlah unitnya.

    Mengembalikan satu baris tabel (sel pertama berisi label, sisanya kosong
    karena akan di-SPAN oleh `_gaya_sekat_bidang`). Bidang tanpa kode barang
    dinyatakan terus terang, bukan disamarkan menjadi bidang lain.

    `keterangan` menampung nilai rupiah kelompoknya — subtotal per bidang
    TANPA baris subtotal tersendiri yang akan menggandakan tinggi tabel.

    BIDANG YANG BELUM TERDAFTAR di referensi kodefikasi disebutkan apa adanya.
    Laporan pemilik: sekatnya muncul tanpa nama sama sekali, dan tak ada
    apa pun di dokumen yang menerangkan kenapa — terbaca seperti dokumennya
    yang rusak, padahal referensi kodefikasinya yang belum diisi.
    """
    from reportlab.platypus import Paragraph
    from xml.sax.saxutils import escape as _esc
    label = (f"BIDANG {_esc(kode_bidang)}" if kode_bidang
             else "TANPA KODE BARANG")
    if nama_bidang:
        label += f" — {_esc(nama_bidang)}"
    elif kode_bidang:
        label += " — <i>(belum terdaftar di referensi kodefikasi)</i>"
    ekor = f" · {int(jumlah)} unit"
    if keterangan:
        ekor += f" · {_esc(str(keterangan))}"
    gaya = st.get('CellSekat') or st['Cell']
    return [Paragraph(f"<b>{label}</b>{ekor}", gaya)] + [""] * max(0, n_kolom - 1)


def _baris_sekat_golongan(kode_golongan, nama_golongan, jumlah, n_kolom, st,
                          keterangan=""):
    """Baris SEKAT tingkat GOLONGAN — pembagi paling kasar daftar barang.

    Sekat bidang berada DI DALAMNYA, jadi dua tingkat ini harus terbaca
    berjenjang. Pembedanya bukan indentasi (sekat mengisi lebar penuh) tetapi
    warna latar & kata pembukanya. `keterangan` menampung nilai rupiah
    kelompoknya — memberi jumlah per golongan TANPA menambah baris subtotal
    yang akan menggandakan tinggi tabel.
    """
    from reportlab.platypus import Paragraph
    from xml.sax.saxutils import escape as _esc
    label = (f"GOLONGAN {_esc(kode_golongan)}" if kode_golongan
             else "TANPA GOLONGAN")
    if nama_golongan:
        label += f" — {_esc(nama_golongan)}"
    ekor = f" · {int(jumlah)} unit"
    if keterangan:
        ekor += f" · {_esc(str(keterangan))}"
    gaya = st.get('CellSekat') or st['Cell']
    return [Paragraph(f"<b>{label}</b>{ekor}", gaya)] + [""] * max(0, n_kolom - 1)


def _tabel_kelengkapan(kelompok, lebar, st, kolom=2, gaya=None,
                       maks_barang=6):
    """Daftar periksa kelengkapan berkas sebagai SATU tabel berkolom.

    Permintaan pemilik: *"pada kelengkapan berkasnya lebih ditingkatkan,
    menyesuaikan dan mengisi ruang yang ada, agar maksimal dan seperti satu
    kesatuan."*

    Bentuk lamanya daftar tegak satu butir per baris. Tiap butir hanya
    beberapa kata, sehingga LEBIH DARI SEPARUH lebar halaman menganggur —
    dan blok itu memanjang sampai memaksa pasal berikutnya pindah halaman.
    Disusun berkolom di dalam satu kotak, ia menjadi ringkas, penuh, dan
    terbaca sebagai satu kesatuan alih-alih tumpukan baris lepas.

    `kelompok` = keluaran `berkas_serah_terima.kelompok_berkas`.
    Mengembalikan LIST flowable (satu per kelompok, masing-masing dijaga utuh)
    — kosong bila tak ada isinya.
    """
    from reportlab.lib import colors as rl_colors
    from reportlab.platypus import Paragraph, Table, TableStyle
    from xml.sax.saxutils import escape as _esc

    if not kelompok:
        return []
    from reportlab.platypus import KeepTogether
    kolom = max(1, int(kolom))
    sel = gaya or st.get('CellSekat') or st['Cell']
    garis = rl_colors.HexColor(_PALETTE["grid"])
    latar = rl_colors.HexColor(_PALETTE["header_bg"])
    keluar = []
    for judul, sifat, berkas, barang, _perhatian in kelompok:
        kepala = f"<b>{_esc(judul)}</b> — <i>{_esc(sifat)}</i>"
        if barang:
            tampil = ", ".join(barang[:maks_barang])
            sisa = len(barang) - maks_barang
            kepala += ("<br/><font size=6.5>Barang: " + _esc(tampil)
                       + (f" (+{sisa} lainnya)" if sisa > 0 else "")
                       + "</font>")
        data = [[Paragraph(kepala, sel)] + [""] * (kolom - 1)]
        for i in range(0, len(berkas), kolom):
            potong = berkas[i:i + kolom]
            data.append([Paragraph(f"[   ]  {_esc(x)}", sel) for x in potong]
                        + [""] * (kolom - len(potong)))
        t = Table(data, colWidths=[lebar / kolom] * kolom)
        t.setStyle(TableStyle([
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('BOX', (0, 0), (-1, -1), 0.5, garis),
            ('LEFTPADDING', (0, 0), (-1, -1), 4),
            ('RIGHTPADDING', (0, 0), (-1, -1), 4),
            ('TOPPADDING', (0, 0), (-1, -1), 1),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 1),
            # Judul kelompok membentang penuh: ia keterangan satu kesatuan,
            # bukan butir pertama pada kolom kiri.
            ('SPAN', (0, 0), (-1, 0)),
            ('BACKGROUND', (0, 0), (-1, 0), latar),
            ('TOPPADDING', (0, 0), (-1, 0), 2),
            ('BOTTOMPADDING', (0, 0), (-1, 0), 2),
        ]))
        # SATU tabel per kelompok, masing-masing DIJAGA UTUH. Satu tabel untuk
        # semua kelompok tampak paling menyatu di layar, tetapi ReportLab
        # memecahnya di batas baris mana pun — dan judul kelompok yang
        # terdampar sendirian di kaki halaman meninggalkan pembaca dengan
        # kepala tanpa isi. Kotaknya berimpit tanpa jarak sehingga tetap
        # terbaca bersambung.
        keluar.append(KeepTogether([t]))
    return keluar


def _gaya_sekat_bidang(baris_sekat, warna=None, padding=1.0):
    """Perintah TableStyle untuk baris sekat: melebar penuh (SPAN) dengan
    latar sendiri dan padding setipis mungkin — sekat adalah penanda, bukan
    baris barang, sehingga tak boleh memakan tinggi sebesar baris barang.
    Diberikan lewat `extra=` agar menang atas zebra."""
    from reportlab.lib import colors as rl_colors
    bg = rl_colors.HexColor(warna or _PALETTE["header_bg"])
    cmds = []
    for r in baris_sekat:
        cmds += [
            ('SPAN', (0, r), (-1, r)),
            ('BACKGROUND', (0, r), (-1, r), bg),
            ('ALIGN', (0, r), (-1, r), 'LEFT'),
            ('TOPPADDING', (0, r), (-1, r), padding),
            ('BOTTOMPADDING', (0, r), (-1, r), padding),
        ]
    return cmds


def _sel_identitas_barang(a, subsub_nama, st):
    """Sel gabungan identitas aset (menghemat lebar tabel): Sub-sub Kelompok
    di ATAS, lalu 'kode barang · NUP' di BAWAH — memberi ruang lebar untuk
    teks panjang. `a` = dict aset (asset_code, NUP)."""
    from reportlab.platypus import Paragraph
    from xml.sax.saxutils import escape as _esc
    from kodefikasi_utils import normalize_kode
    kode = normalize_kode(a.get("asset_code")) or "-"
    nup = str(a.get("NUP") or "-")
    baris = []
    if subsub_nama:
        baris.append(f"<b>{_esc(subsub_nama)}</b>")
    baris.append(f"{_esc(kode)} · NUP {_esc(nup)}")
    return Paragraph("<br/>".join(baris), st['Cell'])


def _sel_kode_barang_subsub(kode, subsub_nama, st):
    """Sel kolom 'Kode Barang' untuk tabel DBHI: kode di baris ATAS, lalu
    nama Sub-sub Kelompok (uraian kodefikasi) di baris BAWAH — kecil & abu-abu.
    Memberi konteks klasifikasi barang tanpa menambah kolom. Bila sub-sub
    kelompok belum terdaftar di referensi kodefikasi, hanya kode yang tampil."""
    from reportlab.platypus import Paragraph
    from xml.sax.saxutils import escape as _esc
    kode = str(kode or "-").strip() or "-"
    baris = [_esc(kode)]
    if subsub_nama:
        baris.append(f'<font size="7" color="#556070">{_esc(subsub_nama)}</font>')
    return Paragraph("<br/>".join(baris), st['Cell'])


def _sel_uraian_barang(a, st):
    """Sel gabungan uraian aset: Nama Barang di ATAS, lalu Merk/Tipe/
    Spesifikasi (brand · model · serial) di BAWAH bila ada — satu kolom lebar
    agar nama/spesifikasi panjang tetap terbaca."""
    from reportlab.platypus import Paragraph
    from xml.sax.saxutils import escape as _esc
    nama = str(a.get("asset_name") or "-")
    detail = " · ".join(x for x in (
        str(a.get("brand") or "").strip(),
        str(a.get("model") or "").strip(),
        str(a.get("serial_number") or "").strip(),
    ) if x)
    baris = [f"<b>{_esc(nama)}</b>"]
    if detail:
        baris.append(f'<font size="7.5" color="#556070">{_esc(detail)}</font>')
    return Paragraph("<br/>".join(baris), st['Cell'])


def _activity_identity(activity, settings=None):
    """Identitas satker/kasatker sebuah kegiatan untuk laporan resmi.

    Kegiatan dari UI menyimpan field FLAT (nama_satker, kasatker_nama/nip/
    jabatan, alamat_satker); dict `kasatker` hanya ada pada data era lama.
    Nama kegiatan BUKAN fallback untuk unit organisasi — fallback itu yang
    dulu membuat "Unit Organisasi: <nama kegiatan>" muncul di laporan.
    """
    legacy = activity.get("kasatker")
    if not isinstance(legacy, dict):  # data era lama bisa berupa string nama
        legacy = {"nama_pejabat": legacy} if legacy else {}
    settings = settings or {}

    def pick(*vals, default):
        for v in vals:
            v = str(v).strip() if v is not None else ""
            if v:
                return v
        return default

    return {
        "satker_name": pick(activity.get("nama_satker"), legacy.get("nama"),
                            settings.get("nama_unit_organisasi"),
                            default="................................"),
        "kasatker_nama": pick(activity.get("kasatker_nama"), legacy.get("nama_pejabat"),
                              default="........................"),
        "kasatker_nip": pick(activity.get("kasatker_nip"), legacy.get("nip"),
                             default="........................"),
        "kasatker_jabatan": pick(activity.get("kasatker_jabatan"), legacy.get("jabatan"),
                                 default="Kuasa Pengguna Barang"),
        "alamat": pick(activity.get("alamat_satker"), settings.get("alamat_instansi"),
                       default="................................"),
    }


def _member_dict(member):
    """Anggota tim sebagai dict — pada data era lama anggota bisa berupa
    string nama saja; loop tabel memakai .get() dan akan crash tanpa ini."""
    if isinstance(member, dict):
        return member
    return {"nama": str(member).strip() or "-"}


def _member_nama(member, default="-"):
    """Nama anggota tim — anggota bisa dict {nama, ...} atau string legacy."""
    if isinstance(member, dict):
        return str(member.get("nama") or default)
    return str(member).strip() or default


_BULAN_ID = ("Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli",
             "Agustus", "September", "Oktober", "November", "Desember")


def _fmt_tanggal_id(val):
    """Tanggal gaya Indonesia ('11 Juli 2026') dari datetime / 'YYYY-MM-DD' /
    'DD/MM/YYYY'. None/kosong -> "", format tak dikenal -> apa adanya."""
    if val is None:
        return ""
    if isinstance(val, datetime):
        return f"{val.day} {_BULAN_ID[val.month - 1]} {val.year}"
    sv = str(val).strip()
    if not sv:
        return sv
    for f in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y"):
        try:
            d = datetime.strptime(sv[:10], f)
            return f"{d.day} {_BULAN_ID[d.month - 1]} {d.year}"
        except ValueError:
            continue
    return sv


def _tempat_tanggal_laporan(settings, tanggal_iso=""):
    """Baris 'Tempat, Tanggal' untuk kaki surat laporan LHI.

    Tempat dari pengaturan sampul (`tempat_laporan`); tanggal dari argumen
    (mis. tanggal BA kegiatan) atau `tanggal_laporan` pengaturan. Bagian yang
    belum diisi tetap titik-titik agar bisa ditulis tangan.
    """
    tempat = str(settings.get("tempat_laporan") or "").strip() or ".................."
    tgl = _fmt_tanggal_id(str(tanggal_iso or "").strip()[:10]
                          or settings.get("tanggal_laporan")) or "......................."
    return f"{tempat}, {tgl}"


def _info_kegiatan_2kolom(activity, settings, doc_width):
    """Blok info kegiatan RINGKAS 2 kolom × 2 baris (hemat ruang vertikal
    RHI/DBKP): Satker | Nomor SK, lalu Kegiatan | Periode."""
    from reportlab.platypus import Table, TableStyle, Paragraph
    from xml.sax.saxutils import escape
    st = _get_report_styles()
    meta = st['Meta']
    ident = _activity_identity(activity, settings)
    periode = (f"{_fmt_tanggal_id(activity.get('tanggal_mulai')) or '-'} s.d. "
               f"{_fmt_tanggal_id(activity.get('tanggal_selesai')) or '-'}")
    data = [
        [Paragraph(f"Satuan Kerja: <b>{escape(str(ident['satker_name']))}</b>", meta),
         Paragraph(f"Nomor SK: <b>{escape(str(activity.get('nomor_surat') or '-'))}</b>", meta)],
        [Paragraph(f"Kegiatan: <b>{escape(str(activity.get('nama_kegiatan') or '-'))}</b>", meta),
         Paragraph(f"Periode Inventarisasi: <b>{periode}</b>", meta)],
    ]
    t = Table(data, colWidths=[doc_width * 0.56, doc_width * 0.44], hAlign='LEFT')
    t.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('LEFTPADDING', (0, 0), (-1, -1), 0),
        ('RIGHTPADDING', (0, 0), (-1, -1), 4),
        ('TOPPADDING', (0, 0), (-1, -1), 0),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 1),
    ]))
    return t


async def _baris_nip_ttd(nip):
    """Baris identitas di bawah nama blok TTD — ATURAN SISTEM, lihat
    `docs/ATURAN-BLOK-TANDA-TANGAN.md`: hanya NIP/NI PPPK/NRP yang dicetak.
    Non-ASN (dicari dari registry pejabat lalu Master Pegawai per NIP),
    nomor berformat NIK, dan nomor kosong → tidak ada baris sama sekali."""
    from shared_utils import status_kepegawaian_by_nip
    from pegawai_utils import baris_identitas_ttd
    n = str(nip or "").strip()
    if not n or set(n) <= set(".-_ "):
        return []
    return baris_identitas_ttd(n, await status_kepegawaian_by_nip(n))


async def _peta_status_kepegawaian(nips) -> dict:
    """{nip: status_kepegawaian} utk sekumpulan NIP — dua query $in; registry
    pejabat menimpa Master Pegawai. Dipakai blok TTD tim (fungsi sync)."""
    bersih = {str(n or "").strip() for n in (nips or []) if str(n or "").strip()}
    bersih = {n for n in bersih if not set(n) <= set(".-_ ")}
    if not bersih:
        return {}
    peta = {}
    # Urutan = prioritas naik: orang luar (PGW-06) lebih dulu supaya Master
    # Pegawai internal dan registry pejabat selalu menimpanya.
    for koleksi in (db.pegawai_luar, db.pegawai, db.pejabat):  # pejabat terakhir → menimpa
        async for d in koleksi.find({"nip": {"$in": list(bersih)}},
                                    {"_id": 0, "nip": 1, "status_kepegawaian": 1}):
            if str(d.get("status_kepegawaian") or "").strip():
                peta[str(d["nip"]).strip()] = str(d["status_kepegawaian"]).strip()
    return peta


async def _stempel_nomor_berlabel(*kelompok, kunci_nip="nip"):
    """Salin tiap anggota (dict) + `nip_berlabel` ('NIP 1985…' / 'NIK 3506…'
    / "" bila tanpa nomor) untuk KOLOM TABEL & KARTU personil laporan.

    Permintaan pemilik: laporan wajib menyatakan apakah seseorang memakai
    NIP, NI PPPK, NRP, atau NIK — kolom berjudul NIP/NIK berisi angka telanjang
    membuat pembaca menebak dari panjang angkanya. Status kepegawaian dicari
    SEKALI untuk semua kelompok (registry pejabat → Master Pegawai → orang
    luar) dan hanya dipakai bila formatnya sendiri tak memastikan jenisnya.

    BUKAN untuk blok tanda tangan (lihat `baris_identitas_ttd`). Anggota
    string era lama dibiarkan apa adanya. Kembalikan list kelompok baru
    dengan urutan yang sama.
    """
    from pegawai_utils import nomor_identitas_berlabel
    semua = [m for k in kelompok for m in (k or []) if isinstance(m, dict)]
    peta = await _peta_status_kepegawaian([m.get(kunci_nip) for m in semua])

    def stempel(m):
        if not isinstance(m, dict):
            return m
        nip = str(m.get(kunci_nip) or "").strip()
        status = str(m.get("status_kepegawaian") or "").strip() or peta.get(nip, "")
        return {**m, "nip_berlabel": nomor_identitas_berlabel(nip, status)}

    return [[stempel(m) for m in (k or [])] for k in kelompok]


# Lebar SATU area tanda tangan sebagai fraksi lebar dokumen. Dipakai SEMUA
# pola — tunggal, berpasangan, dan "Mengetahui" di tengah-bawah — supaya tak
# ada kolom yang lebih sempit daripada tetangganya.
#
# Keluhan pemilik: area "Mengetahui" di tengah terasa lebih sempit dari yang
# lain. Memang benar: dulu tiga pola memakai tiga angka berbeda — tunggal
# 0.45, berpasangan 0.42, dan tengah 0.40 (paling sempit). Kini satu angka,
# diambil dari yang TERLEBAR agar tak ada area yang menyusut.
LEBAR_KOLOM_TTD = 0.45


def _blok_ttd_tim_kpb(tim, settings, tanggal_iso, ident, doc_width,
                      label_tim="Tim Pelaksana Inventarisasi",
                      header_mengetahui="Mengetahui,",
                      status_by_nip=None, saksi=None):
    """Blok tanda tangan BA sesuai kaidah inventarisasi BMN: SELURUH anggota
    tim bertanda tangan (ketua ditandai; berpasangan kiri-kanan per baris,
    tempat/tanggal di kanan atas), lalu penanggung jawab UAKPB / Kuasa
    Pengguna Barang 'Mengetahui' di TENGAH bawah.

    Dasar: praktik BAHI (ditandatangani minimal 3 anggota tim pelaksana,
    disahkan penanggung jawab UAKPB — PMK 181/2016 & pedoman satker).
    """
    from reportlab.platypus import Paragraph, Spacer, Table, TableStyle, KeepTogether
    from reportlab.lib.units import mm as rl_mm
    from xml.sax.saxutils import escape
    from pegawai_utils import baris_identitas_laporan, baris_identitas_ttd
    st = _get_report_styles()
    sig = st['Signature']
    els = []
    peta_status = status_by_nip or {}

    anggota = [_member_dict(m) for m in (tim or [])]
    if not anggota:
        anggota = [{"nama": "", "nip": ""}]
    punya_ketua = any(m.get("is_ketua") for m in anggota)

    els.append(Paragraph(f"<b>{label_tim}:</b>", st['Heading']))
    els.append(Spacer(1, 2 * rl_mm))
    for i in range(0, len(anggota), 2):
        pasangan = anggota[i:i + 2]
        signers = []
        for j, m in enumerate(pasangan):
            idx = i + j
            ketua = m.get("is_ketua") if punya_ketua else (idx == 0)
            nip_m = str(m.get("nip") or "").strip()
            s = {"header": "Ketua Tim," if ketua else "Anggota,",
                 "nama": m.get("nama") or "________________________",
                 # Anggota Non-ASN: baris NIP/NIK tidak dicetak (privasi)
                 "after": baris_identitas_ttd(
                     nip_m, peta_status.get(nip_m, ""))}
            if i == 0 and j == len(pasangan) - 1:
                # tempat/tanggal sekali, di kanan atas area tanda tangan
                s["pre"] = [_tempat_tanggal_laporan(settings, tanggal_iso)]
            signers.append(s)
        els.extend(_signature_block(signers, doc_width))
        els.append(Spacer(1, 5 * rl_mm))

    # Saksi (opsional) — mis. pemegang barang/penanggung jawab ruangan.
    saksi_list = [_member_dict(m) for m in (saksi or [])]
    for i in range(0, len(saksi_list), 2):
        pasangan = saksi_list[i:i + 2]
        signers = []
        for m in pasangan:
            nip_s = str(m.get("nip") or "").strip()
            signers.append({
                "header": "Saksi,",
                "role": str(m.get("jabatan") or "").strip() or None,
                "nama": m.get("nama") or "________________________",
                "after": baris_identitas_ttd(
                    nip_s, peta_status.get(nip_s, "")),
            })
        els.extend(_signature_block(signers, doc_width))
        els.append(Spacer(1, 5 * rl_mm))

    # Penanggung jawab UAKPB (KPB) mengesahkan — tengah bawah.
    nip_kpb = str(ident.get('kasatker_nip') or '').strip()
    baris_kpb = (baris_identitas_laporan(nip_kpb, peta_status.get(nip_kpb, ""))
                 if nip_kpb else "")
    kolom = [
        Paragraph(header_mengetahui, sig),
        Paragraph(escape(str(ident.get("kasatker_jabatan") or "Kuasa Pengguna Barang,")), sig),
        Spacer(1, 20 * rl_mm),
        Paragraph(f"<b><u>{escape(str(ident.get('kasatker_nama') or ''))}</u></b>", sig),
    ]
    if baris_kpb:
        kolom.append(Paragraph(escape(baris_kpb), sig))
    t = Table([["", kolom, ""]],
              colWidths=[doc_width * (1 - LEBAR_KOLOM_TTD) / 2,
                         doc_width * LEBAR_KOLOM_TTD,
                         doc_width * (1 - LEBAR_KOLOM_TTD) / 2])
    t.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('LEFTPADDING', (0, 0), (-1, -1), 0),
        ('RIGHTPADDING', (0, 0), (-1, -1), 0),
    ]))
    els.append(KeepTogether(t))
    return els


def _blok_tembusan(settings, activity=None):
    """Bagian TEMBUSAN surat (kaidah tata naskah: kiri bawah setelah tanda
    tangan; daftar bernomor; tanpa "Yth."; tak tampil bila kosong).

    Sumber: `tembusan` kegiatan (menimpa) → `tembusan_laporan` Pengaturan
    Sampul LHI (global, satu baris satu tembusan)."""
    from reportlab.platypus import Paragraph, Spacer, KeepTogether
    from reportlab.lib.units import mm as rl_mm
    from xml.sax.saxutils import escape
    mentah = ""
    if activity and str(activity.get("tembusan") or "").strip():
        mentah = str(activity.get("tembusan"))
    else:
        mentah = str(settings.get("tembusan_laporan") or "")
    baris = [b.strip() for b in mentah.splitlines() if b.strip()]
    if not baris:
        return []
    st = _get_report_styles()
    body = st['Body']
    flows = [Spacer(1, 6 * rl_mm), Paragraph("<b><u>Tembusan:</u></b>", body)]
    if len(baris) == 1:
        flows.append(Paragraph(escape(baris[0]), body))
    else:
        for i, b in enumerate(baris, 1):
            flows.append(Paragraph(f"{i}. {escape(b)}", body))
    return [KeepTogether(flows)]


def _identity_table(rows):
    """Blok identitas 'Label : Nilai' dengan kolom titik dua yang sejajar.

    rows: list of (label, value). Menggantikan pola lama deretan &nbsp; yang
    membuat titik dua tidak pernah lurus antar-baris.
    """
    from xml.sax.saxutils import escape
    from reportlab.platypus import Table, TableStyle, Paragraph
    from reportlab.lib.units import mm as rl_mm
    st = _get_report_styles()
    body = st['Body']
    data = [[Paragraph(f"<b>{escape(str(label))}</b>", body),
             Paragraph(":", body),
             Paragraph(escape(str(value)).replace("\n", "<br/>"), body)] for label, value in rows]
    t = Table(data, colWidths=[40 * rl_mm, 4 * rl_mm, None], hAlign='LEFT')
    t.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('LEFTPADDING', (0, 0), (0, -1), 20),  # sejajar dgn BodyIndent
        ('LEFTPADDING', (1, 0), (-1, -1), 0),
        ('RIGHTPADDING', (0, 0), (-1, -1), 2),
        ('TOPPADDING', (0, 0), (-1, -1), 1),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 1),
    ]))
    return t


def ukuran_zona_ttd(lebar_gambar, tinggi_gambar, lebar_maks, tinggi_zona):
    """Ukuran gambar spesimen di dalam zona tanda tangan → (lebar, tinggi, sisa).

    MURNI. Gambar diperkecil agar muat di dalam kotak (lebar_maks × tinggi_zona)
    dengan rasio terjaga, TIDAK pernah diperbesar — spesimen beresolusi kecil
    yang dipaksa melar akan tercetak pecah pada dokumen resmi.

    `sisa` adalah tinggi yang harus DIISI pemanggil supaya zona itu setinggi
    `tinggi_zona` apa pun rasio gambarnya. Tanpa itu, kolom bertanda tangan
    lebar-pendek punya area pena jauh lebih tipis daripada kolom di sebelahnya.
    """
    lw = float(lebar_gambar or 0)
    lh = float(tinggi_gambar or 0)
    zona = max(0.0, float(tinggi_zona or 0))
    if lw <= 0 or lh <= 0 or zona <= 0:
        return 0.0, 0.0, zona
    skala = min(float(lebar_maks or 0) / lw, zona / lh, 1.0)
    tinggi = lh * skala
    return lw * skala, tinggi, max(0.0, zona - tinggi)


def _signature_block(signers, doc_width, celah_mm=20, jarak_baris_mm=8, *, pengantar=(), satu_blok=False):
    """Tidy, uniform signature layout as an invisible-borders table.

    signers: list of 1..2 dicts with optional keys:
      pre    -- list[str] lines above the header (e.g. 'tempat, tanggal')
      header -- str (e.g. 'Mengetahui,' / 'Yang membuat pernyataan,')
      role   -- str below header (e.g. 'Kepala Satuan Kerja')
      nama   -- str signatory name (rendered bold + underlined)
      after  -- list[str] lines below the name (e.g. jabatan, 'NIP. ...')
    One signer renders right-aligned; two render left/right; THREE render
    two on top (left/right) + the third centered below (pola BA opname:
    penghitung & saksi di atas, mengetahui di bawah).

    Tata letak = tabel TIGA BARIS (zona kepala / zona ttd / zona nama) —
    tinggi tiap zona mengikuti kolom tertingginya, sehingga baris NAMA & NIP
    antar kolom SELALU SEJAJAR walau kepala kolom beda jumlah baris (mis.
    role panjang "Yang Menyerahkan a.n. Kuasa Pengguna Barang," yang wrap
    2-3 baris — dulu mendorong nama kolom itu turun sendirian).
    """
    from reportlab.platypus import Table, TableStyle, Paragraph, Spacer, KeepTogether
    from reportlab.lib.units import mm as rl_mm
    st = _get_report_styles()
    sig = st['Signature']

    max_pre = max((len(s.get('pre') or []) for s in signers), default=0)
    has_header = any(s.get('header') for s in signers)
    has_role = any(s.get('role') for s in signers)
    max_after = max((len(s.get('after') or []) for s in signers), default=0)

    # Safe-escape teks penandatangan: '&' yang bukan entitas dan '<' yang
    # bukan tag di-escape supaya nama/jabatan berkarakter khusus ("R&D")
    # tidak merusak parser XML Paragraph — markup sengaja (mis. <b>) tetap
    # dihormati untuk pemanggil yang memakainya.
    import re as _re_sig

    def _aman(s):
        s = str(s or '')
        s = _re_sig.sub(r'&(?![a-zA-Z]{2,8};|#\d+;)', '&amp;', s)
        return _re_sig.sub(r'<(?![a-zA-Z/!])', '&lt;', s)

    def _zona_kepala(s):
        flow = []
        pre = list(s.get('pre') or [])
        for _ in range(max_pre - len(pre)):
            flow.append(Paragraph('&nbsp;', sig))
        for line in pre:
            flow.append(Paragraph(_aman(line), sig))
        if has_header:
            flow.append(Paragraph(_aman(s.get('header')) or '&nbsp;', sig))
        if has_role:
            flow.append(Paragraph(_aman(s.get('role')) or '&nbsp;', sig))
        return flow

    def _zona_ttd(s):
        # Gambar TTD digital bila tersedia (bytes PNG transparan) —
        # menggantikan celah tanda tangan basah; fallback ke Spacer celah_mm.
        #
        # Zona ini SELALU setinggi `celah_mm`, bertanda tangan digital maupun
        # tidak. Dulu ia mengembalikan gambarnya saja: tinggi gambar bergantung
        # RASIO tiap spesimen, jadi kolom bertanda tangan lebar-pendek punya
        # area jauh lebih tipis daripada kolom di sebelahnya yang tinggi atau
        # yang masih kosong. Permintaan pemilik — *"benahi kolom tanda tangan
        # agar mendapatkan area tanda tangan yang sama"* — persis itu.
        tinggi = celah_mm * rl_mm
        ttd = s.get('ttd_img')
        if ttd:
            try:
                from reportlab.platypus import Image as _RLImage
                _im = _RLImage(io.BytesIO(ttd), mask='auto')
                lebar_g, tinggi_g, sisa = ukuran_zona_ttd(
                    _im.imageWidth, _im.imageHeight, doc_width * 0.30, tinggi)
                _im.drawWidth = lebar_g
                _im.drawHeight = tinggi_g
                _im.hAlign = 'CENTER'
                # Sisa ruang DIISI supaya tinggi zonanya sama dengan kolom
                # lain — tanpa ini, baris nama antar kolom tetap sejajar
                # (tabel tiga zona menjaganya) tetapi AREA PENA-nya tidak.
                return [_im] + ([Spacer(1, sisa)] if sisa > 0.5 else [])
            except Exception:
                pass
        # Celah tanda tangan basah; dokumen ber-batas 2 halaman (BAST) boleh
        # meminta celah lebih rapat lewat `celah_mm` tanpa mengubah dokumen lain.
        return [Spacer(1, tinggi)]

    def _zona_nama(s):
        flow = [Paragraph(f"<b><u>{_aman(s.get('nama', ''))}</u></b>", sig)]
        after = list(s.get('after') or [])
        for line in after:
            flow.append(Paragraph(_aman(line), sig))
        for _ in range(max_after - len(after)):
            flow.append(Paragraph('&nbsp;', sig))
        return flow

    def _col(s):
        # Satu kolom utuh (untuk penandatangan tunggal di baris tengah-bawah
        # pola ≥3 — tanpa pasangan, tak ada yang perlu disejajarkan).
        return _zona_kepala(s) + _zona_ttd(s) + _zona_nama(s)

    if len(signers) >= 3:
        atas = _signature_block(signers[:2], doc_width, celah_mm, satu_blok=satu_blok)
        # jarak_baris_mm = pemisah VISUAL antara pasangan atas dan baris
        # bawah (bukan area pena) — dokumen ber-batas halaman boleh
        # merapatkannya demi celah ttd yang lebih lega.
        bawah_tbl = Table(
            [["", _col(signers[2]), ""]],
            colWidths=[doc_width * (1 - LEBAR_KOLOM_TTD) / 2,
                       doc_width * LEBAR_KOLOM_TTD,
                       doc_width * (1 - LEBAR_KOLOM_TTD) / 2])
        bawah_tbl.setStyle(TableStyle([
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('LEFTPADDING', (0, 0), (-1, -1), 0),
            ('RIGHTPADDING', (0, 0), (-1, -1), 0),
            ('TOPPADDING', (0, 0), (-1, -1), 0),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 0),
        ]))
        if satu_blok:
            return atas + [Spacer(1, jarak_baris_mm * rl_mm), *pengantar, bawah_tbl]
        return atas + [Spacer(1, jarak_baris_mm * rl_mm), KeepTogether([*pengantar, bawah_tbl])]

    if len(signers) == 1:
        cells = [["", _zona_kepala(signers[0])],
                 ["", _zona_ttd(signers[0])],
                 ["", _zona_nama(signers[0])]]
        col_widths = [doc_width * (1 - LEBAR_KOLOM_TTD), doc_width * LEBAR_KOLOM_TTD]
    else:
        cells = [[_zona_kepala(signers[0]), "", _zona_kepala(signers[1])],
                 [_zona_ttd(signers[0]), "", _zona_ttd(signers[1])],
                 [_zona_nama(signers[0]), "", _zona_nama(signers[1])]]
        col_widths = [doc_width * LEBAR_KOLOM_TTD,
                      doc_width * (1 - 2 * LEBAR_KOLOM_TTD),
                      doc_width * LEBAR_KOLOM_TTD]

    table = Table(cells, colWidths=col_widths)
    table.setStyle(TableStyle([
        # Zona kepala & nama menempel ke ATAS barisnya; zona ttd menempel ke
        # BAWAH (spesimen/celah ttd persis di atas garis nama).
        ('VALIGN', (0, 0), (-1, 0), 'TOP'),
        ('VALIGN', (0, 1), (-1, 1), 'BOTTOM'),
        ('VALIGN', (0, 2), (-1, 2), 'TOP'),
        ('LEFTPADDING', (0, 0), (-1, -1), 0),
        ('RIGHTPADDING', (0, 0), (-1, -1), 0),
        ('TOPPADDING', (0, 0), (-1, -1), 0),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 0),
    ]))
    # Gabungkan dengan penutup dalam satu KeepTogether agar tidak memaksa
    # pergantian halaman pada surat pendek.
    # Pemanggil dapat menyatukan seluruh penutup dan semua baris tanda
    # tangan dalam satu KeepTogether. Hindari KeepTogether bertingkat.
    if satu_blok:
        return [*pengantar, table]
    return [KeepTogether([*pengantar, table])]


def _page_footer_factory(report_name):
    """Build the onPage callback: thin rule, report name (left, small gray)
    and 'Halaman X' (right) on every page."""
    def _page_footer(canvas, doc):
        from reportlab.lib import colors as rl_colors
        canvas.saveState()
        x0 = doc.leftMargin
        x1 = doc.leftMargin + doc.width
        y = doc.bottomMargin - 16
        canvas.setStrokeColor(rl_colors.HexColor(_PALETTE["grid"]))
        canvas.setLineWidth(0.5)
        canvas.line(x0, y + 9, x1, y + 9)
        canvas.setFont('Helvetica', 7)
        canvas.setFillColor(rl_colors.HexColor(_PALETTE["muted"]))
        canvas.drawString(x0, y, report_name)
        canvas.drawRightString(x1, y, f"Halaman {canvas.getPageNumber()}")
        canvas.restoreState()
    return _page_footer


# ============================================================================
# REKAPITULASI
# ============================================================================

@reports_router.get("/inventory-activities/{activity_id}/rekap-ringkas")
async def get_rekap_ringkas(activity_id: str,
                            _user: dict = Depends(require_user_or_query_token)):
    """Rekap RINGAN untuk bilah progres (total + belum diinventarisasi).

    Dipoll tiap ~60 detik oleh InventoryProgressBar. Memakai satu agregasi
    `$group` di MongoDB (bukan menarik seluruh aset ke memori seperti
    /rekapitulasi) — beban DB O(indeks), payload dua angka. Aset tanpa
    `inventory_status` dihitung "Belum Diinventarisasi" (default).
    """
    await pastikan_akses_kegiatan_id(_user, activity_id)
    total = 0
    belum = 0
    async for grp in db.assets.aggregate([
        {"$match": {"activity_id": activity_id}},
        {"$group": {"_id": {"$ifNull": ["$inventory_status", "Belum Diinventarisasi"]},
                    "n": {"$sum": 1}}},
    ]):
        n = grp.get("n", 0)
        total += n
        if (grp.get("_id") or "Belum Diinventarisasi") == "Belum Diinventarisasi":
            belum += n
    return {"total_bmn_diteliti": total,
            "belum_diinventarisasi": {"count": belum}}


@reports_router.get("/inventory-activities/{activity_id}/rekapitulasi")
async def get_rekapitulasi(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Get inventory rekapitulasi summary for an activity"""
    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)

    # proyeksi: buang media base64 yang tidak dipakai laporan ini (hemat memori/IO)
    assets = await baca_laporan_lengkap(db.assets.find(
        {"activity_id": activity_id},
        {"_id": 0, "photos": 0, "photo": 0, "photo_thumbnails": 0, "thumbnail": 0, "gallery_thumbnail": 0, "document_checklist": 0},
    ), 100000, "Data aset laporan")

    total = len(assets)
    ditemukan = [a for a in assets if a.get("inventory_status") == "Ditemukan"]
    tidak_ditemukan = [a for a in assets if a.get("inventory_status") == "Tidak Ditemukan"]
    belum = [a for a in assets if (a.get("inventory_status") or "Belum Diinventarisasi") == "Belum Diinventarisasi"]
    berlebih = [a for a in assets if a.get("inventory_status") == "Berlebih"]
    sengketa = [a for a in assets if a.get("inventory_status") == "Sengketa"]

    def safe_price(a):
        return harga_float(a.get("purchase_price"))

    # Tiga ember yang JUMLAHNYA GENAP dengan total tidak-ditemukan. Sebelumnya
    # hanya dua yang dilaporkan, sehingga aset yang sebabnya belum ditetapkan
    # raib dari rincian dan angka di layar tak pernah menjelaskan selisihnya.
    import ba_utils
    kesalahan_pencatatan, tidak_ditemukan_lainnya, belum_klasifikasi = \
        ba_utils.klasifikasikan_tidak_ditemukan(tidak_ditemukan)

    # Rekap temuan pencatatan lapangan. Urutannya mengikuti daftar baku supaya
    # susunan kartu di layar tidak berubah-ubah antar kegiatan; jenis yang nol
    # tetap dibawa agar operator melihat kategori yang ADA tapi belum terpakai,
    # bukan mengira kategorinya hilang.
    from shared_utils import VALID_TEMUAN_PENCATATAN
    _bertemuan = [a for a in assets if str(a.get("temuan_pencatatan") or "").strip()]
    _per_jenis = {}
    for jenis in VALID_TEMUAN_PENCATATAN:
        cocok = [a for a in _bertemuan if a.get("temuan_pencatatan") == jenis]
        _per_jenis[jenis] = {"count": len(cocok),
                             "value": sum(safe_price(a) for a in cocok)}
    # Nilai di luar daftar baku (data lama / impor) tak boleh raib dari rekap.
    _lain = [a for a in _bertemuan
             if a.get("temuan_pencatatan") not in VALID_TEMUAN_PENCATATAN]
    if _lain:
        _per_jenis["(di luar daftar baku)"] = {
            "count": len(_lain), "value": sum(safe_price(a) for a in _lain)}
    temuan_rekap = {
        "count": len(_bertemuan),
        "value": sum(safe_price(a) for a in _bertemuan),
        "per_jenis": _per_jenis,
    }

    sub_breakdown = {}
    for a in tidak_ditemukan:
        sub = a.get("sub_klasifikasi", "Belum Dikategorikan") or "Belum Dikategorikan"
        if sub not in sub_breakdown:
            sub_breakdown[sub] = {"count": 0, "value": 0}
        sub_breakdown[sub]["count"] += 1
        sub_breakdown[sub]["value"] += safe_price(a)

    return {
        "activity": {
            "id": activity.get("id"),
            "nama_kegiatan": activity.get("nama_kegiatan"),
            "nomor_surat": activity.get("nomor_surat"),
            "nomor_berita_acara": activity.get("nomor_berita_acara", ""),
            "tanggal_berita_acara": activity.get("tanggal_berita_acara", ""),
        },
        "total_bmn_diteliti": total,
        "total_nilai_diteliti": sum(safe_price(a) for a in assets),
        "ditemukan": {
            "count": len(ditemukan),
            "value": sum(safe_price(a) for a in ditemukan),
            "kondisi_baik": {
                "count": len([a for a in ditemukan if a.get("condition") == "Baik"]),
                "value": sum(safe_price(a) for a in ditemukan if a.get("condition") == "Baik")
            },
            "kondisi_rusak_ringan": {
                "count": len([a for a in ditemukan if a.get("condition") == "Rusak Ringan"]),
                "value": sum(safe_price(a) for a in ditemukan if a.get("condition") == "Rusak Ringan")
            },
            "kondisi_rusak_berat": {
                "count": len([a for a in ditemukan if a.get("condition") == "Rusak Berat"]),
                "value": sum(safe_price(a) for a in ditemukan if a.get("condition") == "Rusak Berat")
            }
        },
        "tidak_ditemukan": {
            "count": len(tidak_ditemukan),
            "value": sum(safe_price(a) for a in tidak_ditemukan),
            "kesalahan_pencatatan": {
                "count": len(kesalahan_pencatatan),
                "value": sum(safe_price(a) for a in kesalahan_pencatatan)
            },
            "tidak_ditemukan_lainnya": {
                "count": len(tidak_ditemukan_lainnya),
                "value": sum(safe_price(a) for a in tidak_ditemukan_lainnya)
            },
            "belum_diklasifikasi": {
                "count": len(belum_klasifikasi),
                "value": sum(safe_price(a) for a in belum_klasifikasi)
            }
        },
        "belum_diinventarisasi": {
            "count": len(belum),
            "value": sum(safe_price(a) for a in belum)
        },
        "berlebih": {
            "count": len(berlebih),
            "value": sum(safe_price(a) for a in berlebih)
        },
        "sengketa": {
            "count": len(sengketa),
            "value": sum(safe_price(a) for a in sengketa)
        },
        "sub_breakdown": sub_breakdown,
        # Temuan pencatatan lapangan — dihitung dari SELURUH aset, bukan hanya
        # yang tidak ditemukan. Itu inti field ini: cacat pencatatan justru
        # paling sering dijumpai pada barang yang KETEMU, dan sebelum ada rekap
        # ini satu-satunya cara melihatnya adalah membuka ekspor Excel.
        "temuan_pencatatan": temuan_rekap,
    }


# ============================================================================
# BERITA ACARA PDF
# ============================================================================

def _label_klasifikasi_td(a):
    """Label kolom "Klasifikasi" pada rincian BMN tidak ditemukan.

    Field yang masih kosong ditulis apa adanya "Belum Diklasifikasi" — bukan
    "-" yang bisa dibaca sebagai "tidak ada keterangan". Dengan begitu baris
    rekapitulasi "c. Belum Diklasifikasi" bisa ditelusuri ke barisnya."""
    import ba_utils
    return (str((a or {}).get("klasifikasi_tidak_ditemukan") or "").strip()
            or ba_utils.KLAS_BELUM)


async def _data_ba_tidak_ditemukan(activity, settings):
    """SATU sumber data Berita Acara Hasil Penelitian BMN Tidak Ditemukan —
    dikonsumsi bersama oleh generator PDF & Word/.docx. Mengembalikan dict
    berisi identitas, tim, klasifikasi sebab, rekap, rincian, narasi baku
    (dari ba_utils), penanda tangan (Tim Internal + KPB + saksi) dan tembusan.

    Kaidah penanda tangan: yang bertanda tangan adalah TIM INTERNAL PENELITIAN
    (tim inti + pembantu), bukan tim peneliti eksternal — sesuai judul & praktik
    BA hasil penelitian (min. 3 orang), diketahui Kuasa Pengguna Barang."""
    import ba_utils
    from pelaporan_utils import narasi_hari_tanggal

    assets = await baca_laporan_lengkap(db.assets.find(
        {"activity_id": activity["id"]},
        {"_id": 0, "photos": 0, "photo": 0, "photo_thumbnails": 0, "thumbnail": 0, "gallery_thumbnail": 0, "document_checklist": 0},
    ), 100000, "Data aset laporan")
    tidak_ditemukan = [a for a in assets if a.get("inventory_status") == "Tidak Ditemukan"]
    ditemukan = [a for a in assets if a.get("inventory_status") == "Ditemukan"]
    kesalahan, lainnya, belum_klas = ba_utils.klasifikasikan_tidak_ditemukan(tidak_ditemukan)

    def safe_price(a):
        try:
            return harga_float(a.get("purchase_price"))
        except (ValueError, TypeError):
            return 0.0

    ident = _activity_identity(activity, settings)
    tanggal_ba = (str(activity.get("tanggal_berita_acara") or "").strip()[:10]
                  or str(settings.get("tanggal_laporan") or "").strip()[:10])
    nar = narasi_hari_tanggal(tanggal_ba)
    tempat = str(settings.get("tempat_laporan") or "").strip() or ".................."
    if nar:
        frasa_hari = (f"Pada hari ini, {nar['hari']}, tanggal {nar['tanggal_terbilang']} "
                      f"bulan {nar['bulan']} tahun {nar['tahun_terbilang']} "
                      f"({_fmt_tanggal_id(tanggal_ba)}), bertempat di {tempat},")
    else:
        frasa_hari = (f"Pada hari ini, .................., tanggal .................. "
                      f"bulan .................. tahun ...................., "
                      f"bertempat di {tempat},")
    nomor_st = str(activity.get("nomor_surat") or "-")
    intro = (f"{frasa_hari} kami yang bertanda tangan di bawah ini selaku Tim "
             f"Internal Penelitian Barang Milik Negara (BMN) Tidak Ditemukan yang "
             f"dibentuk berdasarkan Surat Tugas/Keputusan Kuasa Pengguna Barang "
             f"Nomor {nomor_st}, telah melaksanakan penelitian terhadap BMN yang "
             f"tidak ditemukan pada kegiatan inventarisasi "
             f"“{activity.get('nama_kegiatan', '-')}” di lingkungan "
             f"{ident['satker_name']}, dengan hasil sebagai berikut:")

    tim_inti = [_member_dict(m) for m in (activity.get("tim_inti") or [])]
    tim_pembantu = [_member_dict(m) for m in (activity.get("tim_pembantu") or [])]
    tim_peneliti = [_member_dict(m) for m in (activity.get("tim_peneliti") or [])]
    tim_pendukung = [_member_dict(m) for m in (activity.get("tim_pendukung") or [])]
    saksi = [_member_dict(m) for m in (activity.get("saksi") or [])]
    # Kolom tabel tim mencetak nomor BERLABEL jenisnya (NIP/NI PPPK/NRP/NIK).
    tim_inti, tim_pembantu, tim_peneliti, tim_pendukung = await _stempel_nomor_berlabel(
        tim_inti, tim_pembantu, tim_peneliti, tim_pendukung)
    # Penanda tangan = Tim Internal Penelitian (inti + pembantu). Bila kosong,
    # jatuh ke tim peneliti agar BA tetap ada penanda tangannya.
    tim_ttd = tim_inti + tim_pembantu or tim_peneliti

    # tembusan: kegiatan menimpa → pengaturan global
    mentah = (str(activity.get("tembusan") or "").strip()
              or str(settings.get("tembusan_laporan") or ""))
    tembusan_lines = [b.strip() for b in mentah.splitlines() if b.strip()]

    peta_status = await _peta_status_kepegawaian(
        [m.get("nip") for m in (tim_ttd + saksi) if isinstance(m, dict)]
        + [ident.get("kasatker_nip")])

    nomor_ba = (str(activity.get("nomor_berita_acara") or "").strip()
                or await _nomor_terbooking(activity.get("id"))
                or "......./......./........")

    return {
        "assets": assets, "ditemukan": ditemukan, "tidak_ditemukan": tidak_ditemukan,
        "kesalahan": kesalahan, "lainnya": lainnya, "belum_klas": belum_klas,
        "safe_price": safe_price,
        "ident": ident, "tanggal_ba": tanggal_ba, "nomor_ba": nomor_ba,
        "intro": intro, "tempat": tempat,
        "dasar": list(ba_utils.DASAR_HUKUM_BA),
        "metode": list(ba_utils.METODE_PENELITIAN_BA),
        "rekomendasi": ba_utils.rekomendasi_tindak_lanjut(
            len(kesalahan), len(lainnya), len(belum_klas)),
        "dokumen_pendukung": ba_utils.dokumen_pendukung_ba(
            bool(lainnya), bool(belum_klas)),
        "penutup": ba_utils.PENUTUP_BA,
        "tim_inti": tim_inti, "tim_pembantu": tim_pembantu,
        "tim_peneliti": tim_peneliti, "tim_pendukung": tim_pendukung,
        "tim_ttd": tim_ttd, "saksi": saksi,
        "tembusan_lines": tembusan_lines, "peta_status": peta_status,
    }


@reports_router.get("/inventory-activities/{activity_id}/berita-acara-pdf")
async def generate_berita_acara_pdf(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Generate Berita Acara Hasil Penelitian BMN Tidak Ditemukan (PDF)"""
    from reportlab.platypus import Table, Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)

    settings = await pengaturan_kop(activity)
    D = await _data_ba_tidak_ditemukan(activity, settings)
    assets = D["assets"]
    ditemukan = D["ditemukan"]
    tidak_ditemukan = D["tidak_ditemukan"]
    safe_price = D["safe_price"]

    def fmt_rp(val):
        try: return f"Rp {int(val):,}".replace(",", ".")
        except: return "Rp 0"

    buffer = io.BytesIO()
    doc = _std_doc(buffer)
    st = _get_report_styles()
    normal_style = st['Body']
    small_style = st['Small']
    cell_style = st['Cell']
    bold_style = st['Heading']

    from xml.sax.saxutils import escape as _esc_ba
    ident = D["ident"]
    tanggal_ba = D["tanggal_ba"]

    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))
    elements.extend(_title_block(
        "BERITA ACARA HASIL PENELITIAN\nBARANG MILIK NEGARA (BMN) TIDAK DITEMUKAN",
        nomor=D["nomor_ba"]))
    elements.append(Paragraph(_esc_ba(D["intro"]), normal_style))
    elements.append(Spacer(1, 4*rl_mm))

    # Penomoran bagian dinamis (angka romawi berurutan; sebagian bersyarat).
    _romawi = iter(["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"])
    def _sec(judul):
        return Paragraph(f"<b>{next(_romawi)}. {judul}</b>", bold_style)

    def _daftar_nomor(items):
        for i, teks in enumerate(items, 1):
            elements.append(Paragraph(f"{i}. {_esc_ba(teks)}", normal_style))

    # I. DASAR
    elements.append(_sec("DASAR"))
    _daftar_nomor(D["dasar"])
    elements.append(Spacer(1, 3*rl_mm))

    # II. SUSUNAN TIM INTERNAL PENELITIAN (penanda tangan)
    if D["tim_inti"] or D["tim_pembantu"]:
        elements.append(_sec("SUSUNAN TIM INTERNAL PENELITIAN"))
        inv_style = _std_table_style(extra=[('ALIGN', (0, 0), (0, -1), 'CENTER')])
        tim_col_widths = _fit_col_widths([25, 55, 110, 95, 95, 80], doc.width)

        def _tim_tbl(judul, members):
            elements.append(Paragraph(f"<b>{judul}</b>", small_style))
            data = [['No', 'Peran', 'Nama', 'Jabatan', 'No. Identitas', 'Unit']]
            for i, m in enumerate(members):
                data.append([str(i+1),
                             'Ketua Tim' if m.get('is_ketua') else 'Anggota',
                             Paragraph(m.get('nama', '-') or '-', cell_style),
                             Paragraph(m.get('jabatan', '-') or '-', cell_style),
                             Paragraph(m.get('nip_berlabel') or '-', cell_style),
                             Paragraph(m.get('unit', '-') or '-', cell_style)])
            t = Table(data, colWidths=tim_col_widths, repeatRows=1)
            t.setStyle(inv_style)
            elements.append(t)
            elements.append(Spacer(1, 2*rl_mm))
        if D["tim_inti"]:
            _tim_tbl("Tim Inti (Pelaksana)", D["tim_inti"])
        if D["tim_pembantu"]:
            _tim_tbl("Tim Pembantu", D["tim_pembantu"])
        elements.append(Spacer(1, 2*rl_mm))

    # (opsional) Tim pendamping eksternal — informasi
    if D["tim_peneliti"] or D["tim_pendukung"]:
        elements.append(_sec("TIM PENDAMPING (EKSTERNAL)"))

        def _tim_eks(judul, members, kol4):
            elements.append(Paragraph(f"<b>{judul}</b>", small_style))
            data = [['No', 'Nama', 'Jabatan', 'No. Identitas', kol4]]
            key4 = 'dari_satker' if kol4 == 'Dari Satker' else 'dari_pihak'
            for i, m in enumerate(members):
                data.append([str(i+1), Paragraph(m.get('nama', '-') or '-', cell_style),
                             Paragraph(m.get('jabatan', '-') or '-', cell_style),
                             Paragraph(m.get('nip_berlabel') or '-', cell_style),
                             Paragraph(m.get(key4, '-') or '-', cell_style)])
            t = Table(data, colWidths=_fit_col_widths([25, 125, 110, 95, 100], doc.width), repeatRows=1)
            t.setStyle(_std_table_style(extra=[('ALIGN', (0, 0), (0, -1), 'CENTER')]))
            elements.append(t)
            elements.append(Spacer(1, 2*rl_mm))
        if D["tim_peneliti"]:
            _tim_eks("Tim Peneliti", D["tim_peneliti"], "Dari Satker")
        if D["tim_pendukung"]:
            _tim_eks("Tim Pendukung", D["tim_pendukung"], "Dari Pihak")
        elements.append(Spacer(1, 2*rl_mm))

    # METODE PENELITIAN
    elements.append(_sec("METODE PENELITIAN"))
    elements.append(Paragraph("Penelitian dilaksanakan melalui:", normal_style))
    _daftar_nomor(D["metode"])
    elements.append(Spacer(1, 3*rl_mm))

    # REKAPITULASI
    elements.append(_sec("REKAPITULASI HASIL PENELITIAN"))
    total = len(assets)
    total_val = sum(safe_price(a) for a in assets)
    found_val = sum(safe_price(a) for a in ditemukan)
    notfound_val = sum(safe_price(a) for a in tidak_ditemukan)
    kesalahan = D["kesalahan"]
    lainnya = D["lainnya"]
    belum_klas = D["belum_klas"]
    rekap_data = [
        ['No', 'Uraian', 'Jumlah NUP', 'Nilai (Rp)'],
        ['1', 'BMN yang Diteliti', str(total), fmt_rp(total_val)],
        ['2', 'BMN Ditemukan', str(len(ditemukan)), fmt_rp(found_val)],
        ['3', 'BMN Tidak Ditemukan', str(len(tidak_ditemukan)), fmt_rp(notfound_val)],
        ['', '  a. Kesalahan Pencatatan', str(len(kesalahan)), fmt_rp(sum(safe_price(a) for a in kesalahan))],
        ['', '  b. Tidak Ditemukan Lainnya (hilang)', str(len(lainnya)), fmt_rp(sum(safe_price(a) for a in lainnya))],
    ]
    # Baris c hanya muncul bila memang ada — supaya a+b selalu genap dengan
    # total baris 3, tak pernah ada selisih yang tak dijelaskan di halaman.
    if belum_klas:
        rekap_data.append(['', '  c. Belum Diklasifikasi (masih diteliti)',
                           str(len(belum_klas)),
                           fmt_rp(sum(safe_price(a) for a in belum_klas))])
    rekap_table = Table(rekap_data, colWidths=_fit_col_widths([30, 220, 70, 110], doc.width), repeatRows=1)
    rekap_table.setStyle(_std_table_style(extra=[
        ('ALIGN', (0, 0), (0, -1), 'CENTER'),
        ('ALIGN', (2, 1), (2, -1), 'CENTER'),
        ('ALIGN', (3, 1), (3, -1), 'RIGHT'),
    ]))
    elements.append(rekap_table)
    elements.append(Spacer(1, 4*rl_mm))

    # RINCIAN BMN TIDAK DITEMUKAN
    if tidak_ditemukan:
        elements.append(_sec("RINCIAN BMN TIDAK DITEMUKAN"))
        detail_data = [['No', 'Kode Barang', 'NUP', 'Nama BMN', 'Klasifikasi', 'Sub Klasifikasi', 'Uraian & Tindak Lanjut', 'Nilai (Rp)']]
        for i, a in enumerate(tidak_ditemukan):
            uraian_tl = []
            if str(a.get('uraian_tidak_ditemukan') or '').strip():
                uraian_tl.append(f"Uraian: {a['uraian_tidak_ditemukan']}")
            if str(a.get('tindak_lanjut') or '').strip():
                uraian_tl.append(f"Tindak lanjut: {a['tindak_lanjut']}")
            detail_data.append([
                str(i+1), a.get('asset_code', '-'), str(a.get('NUP', '-')),
                Paragraph(_esc_ba(a.get('asset_name', '-') or '-'), cell_style),
                Paragraph(_esc_ba(_label_klasifikasi_td(a)), cell_style),
                Paragraph(_esc_ba(a.get('sub_klasifikasi', '-') or '-'), cell_style),
                Paragraph("<br/>".join(_esc_ba(x) for x in uraian_tl) or '-', cell_style),
                fmt_rp(safe_price(a))])
        detail_table = Table(detail_data, colWidths=_fit_col_widths([22, 62, 26, 80, 62, 66, 120, 60], doc.width), repeatRows=1)
        detail_table.setStyle(_std_table_style(zebra=True, extra=[
            ('ALIGN', (0, 0), (0, -1), 'CENTER'),
            ('ALIGN', (2, 1), (2, -1), 'CENTER'),
            ('ALIGN', (7, 1), (7, -1), 'RIGHT'),
        ]))
        elements.append(detail_table)
        elements.append(Spacer(1, 4*rl_mm))

    # KESIMPULAN DAN REKOMENDASI TINDAK LANJUT
    elements.append(_sec("KESIMPULAN DAN REKOMENDASI TINDAK LANJUT"))
    kesimpulan_text = str(activity.get("kesimpulan") or "").strip()
    if kesimpulan_text:
        elements.append(Paragraph(_esc_ba(kesimpulan_text), normal_style))
        elements.append(Spacer(1, 2*rl_mm))
    _daftar_nomor(D["rekomendasi"])
    elements.append(Spacer(1, 3*rl_mm))

    # DOKUMEN PENDUKUNG
    elements.append(_sec("DOKUMEN PENDUKUNG"))
    elements.append(Paragraph("Berita Acara ini dilengkapi dokumen pendukung sebagai berikut:", normal_style))
    _daftar_nomor(D["dokumen_pendukung"])
    elements.append(Spacer(1, 6*rl_mm))

    # Penutup + tanda tangan (Tim Internal + Saksi + KPB Mengetahui)
    elements.append(Paragraph(D["penutup"], normal_style))
    elements.append(Spacer(1, 6*rl_mm))
    elements.extend(_blok_ttd_tim_kpb(
        D["tim_ttd"], settings, tanggal_ba, ident, doc.width,
        label_tim="Tim Internal Penelitian", status_by_nip=D["peta_status"],
        saksi=D["saksi"]))
    elements.extend(_blok_tembusan(settings, activity))

    footer = _page_footer_factory("Berita Acara Hasil Penelitian BMN Tidak Ditemukan")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)

    return StreamingResponse(
        buffer,
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename=Berita_Acara_{activity_id[:8]}.pdf"}
    )


@reports_router.get("/inventory-activities/{activity_id}/berita-acara-docx")
async def generate_berita_acara_docx(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Versi Word (.docx) — editable — dari Berita Acara Hasil Penelitian BMN
    Tidak Ditemukan. Konten & kaidah penanda tangan identik dengan PDF (satu
    sumber data `_data_ba_tidak_ditemukan`); satker dapat menyesuaikan naskah
    sebelum ditandatangani."""
    import docx_utils as DX

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)

    settings = await pengaturan_kop(activity)
    D = await _data_ba_tidak_ditemukan(activity, settings)
    safe_price = D["safe_price"]

    def fmt_rp(val):
        try:
            return f"Rp {int(val):,}".replace(",", ".")
        except (ValueError, TypeError):
            return "Rp 0"

    d = DX.doc_baru()
    DX.page_footer(d, "Berita Acara Hasil Penelitian BMN Tidak Ditemukan")
    DX.kop_surat(d, settings)
    DX.title_block(d, "BERITA ACARA HASIL PENELITIAN\nBARANG MILIK NEGARA (BMN) TIDAK DITEMUKAN",
                   nomor=D["nomor_ba"])
    DX.para(d, D["intro"])

    _rom = iter(["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"])

    def _daftar(items):
        for i, t in enumerate(items, 1):
            DX.para(d, f"{i}. {t}", space_after=2)

    DX.section(d, "DASAR", next(_rom))
    _daftar(D["dasar"])

    if D["tim_inti"] or D["tim_pembantu"]:
        DX.section(d, "SUSUNAN TIM INTERNAL PENELITIAN", next(_rom))

        def _tim_tbl(judul, members):
            DX.para(d, judul, bold=True, justify=False, space_after=2)
            rows = [[str(i+1), 'Ketua Tim' if m.get('is_ketua') else 'Anggota',
                     m.get('nama', '-') or '-', m.get('jabatan', '-') or '-',
                     m.get('nip_berlabel') or '-', m.get('unit', '-') or '-']
                    for i, m in enumerate(members)]
            DX.data_table(d, ['No', 'Peran', 'Nama', 'Jabatan', 'No. Identitas', 'Unit'],
                          rows, align_center={0}, widths_cm=[1.0, 2.0, 4.0, 3.5, 3.2, 2.5])
        if D["tim_inti"]:
            _tim_tbl("Tim Inti (Pelaksana)", D["tim_inti"])
        if D["tim_pembantu"]:
            _tim_tbl("Tim Pembantu", D["tim_pembantu"])

    if D["tim_peneliti"] or D["tim_pendukung"]:
        DX.section(d, "TIM PENDAMPING (EKSTERNAL)", next(_rom))

        def _tim_eks(judul, members, kol4, key4):
            DX.para(d, judul, bold=True, justify=False, space_after=2)
            rows = [[str(i+1), m.get('nama', '-') or '-', m.get('jabatan', '-') or '-',
                     m.get('nip_berlabel') or '-', m.get(key4, '-') or '-']
                    for i, m in enumerate(members)]
            DX.data_table(d, ['No', 'Nama', 'Jabatan', 'No. Identitas', kol4], rows,
                          align_center={0}, widths_cm=[1.0, 4.5, 4.0, 3.2, 3.5])
        if D["tim_peneliti"]:
            _tim_eks("Tim Peneliti", D["tim_peneliti"], "Dari Satker", "dari_satker")
        if D["tim_pendukung"]:
            _tim_eks("Tim Pendukung", D["tim_pendukung"], "Dari Pihak", "dari_pihak")

    DX.section(d, "METODE PENELITIAN", next(_rom))
    DX.para(d, "Penelitian dilaksanakan melalui:", space_after=2)
    _daftar(D["metode"])

    DX.section(d, "REKAPITULASI HASIL PENELITIAN", next(_rom))
    assets = D["assets"]
    ditemukan = D["ditemukan"]
    tidak_ditemukan = D["tidak_ditemukan"]
    kesalahan = D["kesalahan"]
    lainnya = D["lainnya"]
    belum_klas = D["belum_klas"]
    baris_rekap = [
        ['1', 'BMN yang Diteliti', str(len(assets)), fmt_rp(sum(safe_price(a) for a in assets))],
        ['2', 'BMN Ditemukan', str(len(ditemukan)), fmt_rp(sum(safe_price(a) for a in ditemukan))],
        ['3', 'BMN Tidak Ditemukan', str(len(tidak_ditemukan)), fmt_rp(sum(safe_price(a) for a in tidak_ditemukan))],
        ['', 'a. Kesalahan Pencatatan', str(len(kesalahan)), fmt_rp(sum(safe_price(a) for a in kesalahan))],
        ['', 'b. Tidak Ditemukan Lainnya (hilang)', str(len(lainnya)), fmt_rp(sum(safe_price(a) for a in lainnya))],
    ]
    if belum_klas:
        baris_rekap.append(['', 'c. Belum Diklasifikasi (masih diteliti)',
                            str(len(belum_klas)),
                            fmt_rp(sum(safe_price(a) for a in belum_klas))])
    DX.data_table(d, ['No', 'Uraian', 'Jumlah NUP', 'Nilai (Rp)'], baris_rekap,
                  align_center={0, 2}, align_right={3}, widths_cm=[1.0, 9.5, 2.5, 3.5])

    if tidak_ditemukan:
        DX.section(d, "RINCIAN BMN TIDAK DITEMUKAN", next(_rom))
        rows = []
        for i, a in enumerate(tidak_ditemukan):
            uraian_tl = []
            if str(a.get('uraian_tidak_ditemukan') or '').strip():
                uraian_tl.append(f"Uraian: {a['uraian_tidak_ditemukan']}")
            if str(a.get('tindak_lanjut') or '').strip():
                uraian_tl.append(f"Tindak lanjut: {a['tindak_lanjut']}")
            rows.append([str(i+1), a.get('asset_code', '-') or '-', str(a.get('NUP', '-')),
                         a.get('asset_name', '-') or '-',
                         _label_klasifikasi_td(a),
                         a.get('sub_klasifikasi', '-') or '-',
                         "\n".join(uraian_tl) or '-', fmt_rp(safe_price(a))])
        DX.data_table(d, ['No', 'Kode Barang', 'NUP', 'Nama BMN', 'Klasifikasi',
                          'Sub Klasifikasi', 'Uraian & Tindak Lanjut', 'Nilai (Rp)'],
                      rows, align_center={0, 2}, align_right={7}, font_size=8)

    DX.section(d, "KESIMPULAN DAN REKOMENDASI TINDAK LANJUT", next(_rom))
    kesimpulan_text = str(activity.get("kesimpulan") or "").strip()
    if kesimpulan_text:
        DX.para(d, kesimpulan_text)
    _daftar(D["rekomendasi"])

    DX.section(d, "DOKUMEN PENDUKUNG", next(_rom))
    DX.para(d, "Berita Acara ini dilengkapi dokumen pendukung sebagai berikut:", space_after=2)
    _daftar(D["dokumen_pendukung"])

    DX.para(d, D["penutup"], space_before=6)
    tempat_tanggal = _tempat_tanggal_laporan(settings, D["tanggal_ba"])
    DX.signature_block(d, D["tim_ttd"], D["ident"], tempat_tanggal,
                       label_tim="Tim Internal Penelitian",
                       status_by_nip=D["peta_status"], saksi=D["saksi"])
    DX.tembusan(d, D["tembusan_lines"])

    data = DX.to_bytes(d)
    return StreamingResponse(
        io.BytesIO(data),
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={"Content-Disposition": f"attachment; filename=Berita_Acara_{activity_id[:8]}.docx"}
    )


# ============================================================================
# SPTJM PDF
# ============================================================================

@reports_router.get("/inventory-activities/{activity_id}/sptjm-pdf")
async def generate_sptjm_pdf(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Generate SPTJM (Surat Pernyataan Tanggung Jawab Mutlak) PDF"""
    from reportlab.platypus import Table, Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm
    from xml.sax.saxutils import escape as _esc

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)

    settings = await pengaturan_kop(activity)
    # proyeksi: buang media base64 yang tidak dipakai laporan ini (hemat memori/IO)
    assets = await baca_laporan_lengkap(db.assets.find(
        {"activity_id": activity_id},
        {"_id": 0, "photos": 0, "photo": 0, "photo_thumbnails": 0, "thumbnail": 0, "gallery_thumbnail": 0, "document_checklist": 0},
    ), 100000, "Data aset laporan")
    tidak_ditemukan = [a for a in assets if a.get("inventory_status") == "Tidak Ditemukan"]
    # SPTJM adalah syarat usul PENGHAPUSAN BMN yang benar-benar hilang, jadi
    # cakupannya hanya "Tidak Ditemukan Lainnya". Aset "Kesalahan Pencatatan"
    # ditangani Surat Koreksi (barangnya ada, catatannya yang salah) dan aset
    # yang belum diklasifikasi belum selesai diteliti — memasukkan keduanya
    # membuat KPB bermeterai menyatakan hal yang dibantah surat di berkas yang
    # sama.
    import ba_utils
    _kes, hilang, belum_klas = ba_utils.klasifikasikan_tidak_ditemukan(tidak_ditemukan)

    def safe_price(a):
        return harga_float(a.get("purchase_price"))

    def fmt_rp(val):
        try: return f"Rp {int(val):,}".replace(",", ".")
        except: return "Rp 0"

    buffer = io.BytesIO()
    doc = _std_doc(buffer)
    st = _get_report_styles()
    normal_style = st['Body']
    cell_style = st['Cell']

    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))

    ident = _activity_identity(activity, settings)
    kasatker = ident["kasatker_nama"]
    nip = ident["kasatker_nip"]
    jabatan = ident["kasatker_jabatan"]
    alamat = ident["alamat"]
    alamat_singkat = alamat.splitlines()[0] if alamat.splitlines() else alamat
    total_notfound = len(hilang)
    total_val_notfound = sum(safe_price(a) for a in hilang)

    # Header
    elements.extend(_title_block("SURAT PERNYATAAN TANGGUNG JAWAB MUTLAK"))

    # Body
    elements.append(Paragraph("Yang bertanda tangan di bawah ini:", normal_style))
    elements.append(Spacer(1, 2*rl_mm))
    elements.append(_identity_table([
        ("Nama", kasatker),
        (label_identitas_cetak(nip), nip),
        ("Jabatan", jabatan),
        ("Alamat", alamat),
    ]))
    elements.append(Spacer(1, 3*rl_mm))
    # Sebut terus terang apa yang TIDAK dicakup, supaya selisih angka dengan
    # "BMN Tidak Ditemukan" di RHI/BAHI tidak terbaca sebagai kekeliruan.
    luar = []
    if _kes:
        luar.append(f"{len(_kes)} NUP berklasifikasi Kesalahan Pencatatan "
                    "(ditindaklanjuti melalui Surat Pernyataan Koreksi Pencatatan)")
    if belum_klas:
        luar.append(f"{len(belum_klas)} NUP yang klasifikasi sebabnya belum "
                    "ditetapkan (penelitian masih berlangsung)")
    catatan_lingkup = (f" Tidak termasuk dalam pernyataan ini: {' dan '.join(luar)}."
                       if luar else "")

    # Unsur minimum KMK 403/KMK.06/2013 & SE PUPR 10/2023: identitas,
    # pernyataan telah verifikasi & penelitian, tanggung jawab penuh atas
    # kebenaran usulan secara FORMIL dan MATERIIL, bermeterai.
    body = f"""Menyatakan dengan sesungguhnya bahwa:<br/><br/>
    1. Saya bertanggung jawab penuh atas pengelolaan Barang Milik Negara (BMN) yang berada
    dalam penguasaan Satuan Kerja yang saya pimpin.<br/><br/>
    2. Berdasarkan hasil inventarisasi pada kegiatan "<b>{activity.get('nama_kegiatan', '-')}</b>"
    (Nomor Surat: {activity.get('nomor_surat', '-')}), terdapat <b>{total_notfound}</b> NUP BMN
    dengan total nilai <b>{fmt_rp(total_val_notfound)}</b> yang dinyatakan <b>TIDAK DITEMUKAN</b>
    dengan klasifikasi <b>Tidak Ditemukan Lainnya</b>, dan atas BMN tersebut telah dilakukan
    verifikasi dan penelitian oleh tim internal Satuan Kerja.{catatan_lingkup}<br/><br/>
    3. Saya bertanggung jawab penuh atas kebenaran usulan/pernyataan yang diajukan,
    baik secara <b>materiil maupun formil</b> (KMK 403/KMK.06/2013).<br/><br/>
    4. Saya bersedia menerima sanksi sesuai ketentuan peraturan perundang-undangan yang berlaku
    apabila di kemudian hari pernyataan ini tidak benar.<br/><br/>
    Demikian Surat Pernyataan ini dibuat dengan sebenar-benarnya di atas meterai yang cukup
    untuk dipergunakan sebagaimana mestinya."""
    elements.append(Paragraph(body, normal_style))
    elements.append(Spacer(1, 6*rl_mm))

    # Lampiran rincian
    if hilang:
        elements.append(Paragraph(
            "<b>Lampiran: Rincian BMN Tidak Ditemukan (Klasifikasi: Tidak "
            "Ditemukan Lainnya)</b>", st['Heading']))
        detail_data = [['No', 'Kode Barang', 'NUP', 'Nama BMN', 'Nilai (Rp)']]
        for i, a in enumerate(hilang):
            detail_data.append([
                str(i+1), a.get('asset_code', '-'), str(a.get('NUP', '-')),
                Paragraph(_esc(a.get('asset_name', '-') or '-'), cell_style), fmt_rp(safe_price(a))
            ])
        detail_data.append(['', '', '', Paragraph('<b>TOTAL</b>', cell_style), fmt_rp(total_val_notfound)])
        dt = Table(detail_data, colWidths=_fit_col_widths([30, 80, 35, 190, 90], doc.width), repeatRows=1)
        dt.setStyle(_std_table_style(zebra=True, total_row=True, extra=[
            ('ALIGN', (0, 0), (0, -1), 'CENTER'),
            ('ALIGN', (2, 1), (2, -1), 'CENTER'),
            ('ALIGN', (4, 1), (4, -1), 'RIGHT'),
        ]))
        elements.append(dt)

    elements.append(Spacer(1, 10*rl_mm))

    # Signature — tempat dari Pengaturan Sampul LHI (fallback alamat kop);
    # tanggal BA kegiatan → tanggal laporan pengaturan, format Indonesia.
    tempat = (str(settings.get("tempat_laporan") or "").strip() or alamat_singkat
              or "..................")
    tgl = (_fmt_tanggal_id(str(activity.get("tanggal_berita_acara") or "").strip()[:10]
                           or settings.get("tanggal_laporan"))
           or ".......................")
    elements.extend(_signature_block([
        {'pre': [f'Dibuat di: {tempat}', f'Pada tanggal: {tgl}'],
         'header': 'Yang membuat pernyataan,',
         'nama': kasatker,
         'after': await _baris_nip_ttd(nip)},
    ], doc.width))

    footer = _page_footer_factory("Surat Pernyataan Tanggung Jawab Mutlak (SPTJM)")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)

    return StreamingResponse(
        buffer,
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename=SPTJM_{activity_id[:8]}.pdf"}
    )


# ============================================================================
# SURAT KOREKSI PDF
# ============================================================================

@reports_router.get("/inventory-activities/{activity_id}/surat-koreksi-pdf")
async def generate_surat_koreksi_pdf(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Generate Surat Pernyataan Koreksi Pencatatan PDF"""
    from reportlab.platypus import Table, Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm
    from xml.sax.saxutils import escape as _esc

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)

    settings = await pengaturan_kop(activity)
    # proyeksi: buang media base64 yang tidak dipakai laporan ini (hemat memori/IO)
    assets = await baca_laporan_lengkap(db.assets.find(
        {"activity_id": activity_id},
        {"_id": 0, "photos": 0, "photo": 0, "photo_thumbnails": 0, "thumbnail": 0, "gallery_thumbnail": 0, "document_checklist": 0},
    ), 100000, "Data aset laporan")
    koreksi_assets = [a for a in assets if a.get("inventory_status") == "Tidak Ditemukan" and a.get("klasifikasi_tidak_ditemukan") == "Kesalahan Pencatatan"]

    def safe_price(a):
        return harga_float(a.get("purchase_price"))

    def fmt_rp(val):
        try: return f"Rp {int(val):,}".replace(",", ".")
        except: return "Rp 0"

    buffer = io.BytesIO()
    doc = _std_doc(buffer)
    st = _get_report_styles()
    normal_style = st['Body']
    cell_style = st['Cell']

    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))

    ident = _activity_identity(activity, settings)
    kasatker = ident["kasatker_nama"]
    nip = ident["kasatker_nip"]
    jabatan = ident["kasatker_jabatan"]
    alamat = ident["alamat"]
    alamat_singkat = alamat.splitlines()[0] if alamat.splitlines() else alamat
    total_koreksi = len(koreksi_assets)
    total_val = sum(safe_price(a) for a in koreksi_assets)

    # Header
    elements.extend(_title_block("SURAT PERNYATAAN\nKOREKSI PENCATATAN BARANG MILIK NEGARA"))

    # Body
    elements.append(Paragraph("Yang bertanda tangan di bawah ini:", normal_style))
    elements.append(Spacer(1, 2*rl_mm))
    elements.append(_identity_table([
        ("Nama", kasatker),
        (label_identitas_cetak(nip), nip),
        ("Jabatan", jabatan),
        ("Alamat", alamat),
    ]))
    elements.append(Spacer(1, 3*rl_mm))
    # Format SE PUPR 10/2023 huruf G.5: merujuk Berita Acara penelitian tim
    # internal, menyatakan BMN tercatat + penyebab kesalahan pencatatan, dan
    # MENGINSTRUKSIKAN petugas BMN melakukan koreksi pencatatan.
    no_ba = str(activity.get("nomor_berita_acara") or activity.get("nomor_surat") or "-")
    body = f"""Menindaklanjuti Berita Acara Tim Internal Penelitian BMN Tidak Ditemukan
    pada kegiatan "<b>{activity.get('nama_kegiatan', '-')}</b>" (Nomor: {no_ba}),
    dengan ini menyatakan bahwa BMN dimaksud benar tercatat dalam penatausahaan
    Satuan Kerja dan terdapat <b>{total_koreksi}</b> NUP BMN dengan total nilai
    <b>{fmt_rp(total_val)}</b> yang tidak ditemukan karena kesalahan pencatatan.<br/><br/>
    Sehubungan dengan hal tersebut, saya menginstruksikan kepada petugas BMN Satuan
    Kerja untuk menindaklanjuti BMN tidak ditemukan dimaksud dengan melakukan
    KOREKSI PENCATATAN sesuai jenis kesalahan dan tindak lanjut pada rincian di
    bawah ini, serta mencetak register transaksi harian/histori BMN sebagai bukti
    koreksi pencatatan (SE Menteri PUPR No. 10/SE/M/2023)."""
    elements.append(Paragraph(body, normal_style))
    elements.append(Spacer(1, 4*rl_mm))

    # Rincian
    if koreksi_assets:
        elements.append(Paragraph("<b>Rincian BMN yang Memerlukan Koreksi Pencatatan:</b>", st['Heading']))
        detail_data = [['No', 'Kode Barang', 'NUP', 'Nama BMN', 'Jenis Kesalahan', 'Uraian', 'Tindak Lanjut', 'Nilai (Rp)']]
        for i, a in enumerate(koreksi_assets):
            detail_data.append([
                str(i+1), a.get('asset_code', '-'), str(a.get('NUP', '-')),
                Paragraph(_esc(a.get('asset_name', '-') or '-'), cell_style),
                Paragraph(_esc(a.get('sub_klasifikasi', '-') or '-'), cell_style),
                Paragraph(_esc(a.get('uraian_tidak_ditemukan', '-') or '-'), cell_style),
                Paragraph(_esc(a.get('tindak_lanjut', '-') or '-'), cell_style),
                fmt_rp(safe_price(a))
            ])
        detail_data.append(['', '', '', '', '', '', Paragraph('<b>TOTAL</b>', cell_style), fmt_rp(total_val)])
        dt = Table(detail_data, colWidths=_fit_col_widths([20, 55, 26, 72, 62, 80, 80, 55], doc.width), repeatRows=1)
        dt.setStyle(_std_table_style(zebra=True, total_row=True, extra=[
            ('ALIGN', (0, 0), (0, -1), 'CENTER'),
            ('ALIGN', (2, 1), (2, -1), 'CENTER'),
            ('ALIGN', (7, 1), (7, -1), 'RIGHT'),
        ]))
        elements.append(dt)
    else:
        elements.append(Paragraph("Tidak ada BMN yang memerlukan koreksi pencatatan.", normal_style))

    elements.append(Spacer(1, 6*rl_mm))
    elements.append(Paragraph("Demikian Surat Pernyataan ini dibuat dengan sebenar-benarnya.", normal_style))
    elements.append(Spacer(1, 10*rl_mm))

    # Signature — tempat dari Pengaturan Sampul LHI (fallback alamat kop);
    # tanggal BA kegiatan → tanggal laporan pengaturan, format Indonesia.
    tempat = (str(settings.get("tempat_laporan") or "").strip() or alamat_singkat
              or "..................")
    tgl = (_fmt_tanggal_id(str(activity.get("tanggal_berita_acara") or "").strip()[:10]
                           or settings.get("tanggal_laporan"))
           or ".......................")
    elements.extend(_signature_block([
        {'pre': [f'Dibuat di: {tempat}', f'Pada tanggal: {tgl}'],
         'header': 'Yang membuat pernyataan,',
         'nama': kasatker,
         'after': await _baris_nip_ttd(nip)},
    ], doc.width))

    footer = _page_footer_factory("Surat Pernyataan Koreksi Pencatatan Barang Milik Negara")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)

    return StreamingResponse(
        buffer,
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename=Surat_Koreksi_{activity_id[:8]}.pdf"}
    )


# ============================================================================
# Versi Word (.docx) editable — SPTJM & Surat Koreksi (bertanda tangan KPB)
# ============================================================================

_DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


async def _konten_surat_pernyataan(activity, settings):
    """Data bersama SPTJM & Surat Koreksi: identitas KPB, tempat/tanggal, aset
    tidak-ditemukan terpilah per klasifikasi, status kepegawaian KPB.

    Pemilahannya memakai `ba_utils.klasifikasikan_tidak_ditemukan` yang sama
    dengan Berita Acara, supaya ketiga naskah dalam satu berkas unduhan tidak
    saling membantah: `koreksi` untuk Surat Koreksi, `hilang` untuk SPTJM, dan
    `belum_klas` tidak masuk keduanya."""
    import ba_utils
    assets = await baca_laporan_lengkap(db.assets.find(
        {"activity_id": activity["id"]},
        {"_id": 0, "photos": 0, "photo": 0, "photo_thumbnails": 0, "thumbnail": 0, "gallery_thumbnail": 0, "document_checklist": 0},
    ), 100000, "Data aset laporan")
    tidak_ditemukan = [a for a in assets if a.get("inventory_status") == "Tidak Ditemukan"]
    koreksi, hilang, belum_klas = ba_utils.klasifikasikan_tidak_ditemukan(tidak_ditemukan)
    ident = _activity_identity(activity, settings)
    alamat = ident["alamat"]
    alamat_singkat = alamat.splitlines()[0] if alamat.splitlines() else alamat
    tempat = (str(settings.get("tempat_laporan") or "").strip() or alamat_singkat
              or "..................")
    tgl = (_fmt_tanggal_id(str(activity.get("tanggal_berita_acara") or "").strip()[:10]
                           or settings.get("tanggal_laporan"))
           or ".......................")
    peta = await _peta_status_kepegawaian([ident.get("kasatker_nip")])
    return {"assets": assets, "tidak_ditemukan": tidak_ditemukan, "koreksi": koreksi,
            "hilang": hilang, "belum_klas": belum_klas,
            "ident": ident, "alamat": alamat, "tempat": tempat, "tgl": tgl,
            "status_kpb": peta.get(str(ident.get("kasatker_nip") or "").strip(), "")}


def _fmt_rp_id(val):
    try:
        return f"Rp {int(val):,}".replace(",", ".")
    except (ValueError, TypeError):
        return "Rp 0"


def _safe_price(a):
    try:
        return harga_float(a.get("purchase_price"))
    except (ValueError, TypeError):
        return 0.0


@reports_router.get("/inventory-activities/{activity_id}/sptjm-docx")
async def generate_sptjm_docx(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Versi Word (.docx) editable SPTJM — konten & tanda tangan identik PDF."""
    import docx_utils as DX
    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)
    settings = await pengaturan_kop(activity)
    K = await _konten_surat_pernyataan(activity, settings)
    ident = K["ident"]
    # Cakupan SPTJM = BMN yang benar-benar hilang saja (lihat versi PDF).
    td = K["hilang"]
    total_val = sum(_safe_price(a) for a in td)
    luar = []
    if K["koreksi"]:
        luar.append(f"{len(K['koreksi'])} NUP berklasifikasi Kesalahan Pencatatan "
                    "(ditindaklanjuti melalui Surat Pernyataan Koreksi Pencatatan)")
    if K["belum_klas"]:
        luar.append(f"{len(K['belum_klas'])} NUP yang klasifikasi sebabnya belum "
                    "ditetapkan (penelitian masih berlangsung)")
    catatan_lingkup = (f" Tidak termasuk dalam pernyataan ini: {' dan '.join(luar)}."
                       if luar else "")

    d = DX.doc_baru()
    DX.page_footer(d, "Surat Pernyataan Tanggung Jawab Mutlak (SPTJM)")
    DX.kop_surat(d, settings)
    DX.title_block(d, "SURAT PERNYATAAN TANGGUNG JAWAB MUTLAK")
    DX.identity_block(d, [("Nama", ident["kasatker_nama"]), (label_identitas_cetak(ident["kasatker_nip"]), ident["kasatker_nip"]),
                          ("Jabatan", ident["kasatker_jabatan"]), ("Alamat", K["alamat"])])
    DX.para(d, "Menyatakan dengan sesungguhnya bahwa:", space_after=4)
    DX.para(d, "1. Saya bertanggung jawab penuh atas pengelolaan Barang Milik Negara (BMN) "
               "yang berada dalam penguasaan Satuan Kerja yang saya pimpin.")
    DX.para(d, f"2. Berdasarkan hasil inventarisasi pada kegiatan "
               f"“{activity.get('nama_kegiatan', '-')}” (Nomor Surat: "
               f"{activity.get('nomor_surat', '-')}), terdapat {len(td)} NUP BMN dengan total "
               f"nilai {_fmt_rp_id(total_val)} yang dinyatakan TIDAK DITEMUKAN dengan "
               f"klasifikasi Tidak Ditemukan Lainnya, dan atas BMN tersebut telah dilakukan "
               f"verifikasi dan penelitian oleh tim internal Satuan Kerja.{catatan_lingkup}")
    DX.para(d, "3. Saya bertanggung jawab penuh atas kebenaran usulan/pernyataan yang "
               "diajukan, baik secara materiil maupun formil (KMK 403/KMK.06/2013).")
    DX.para(d, "4. Saya bersedia menerima sanksi sesuai ketentuan peraturan "
               "perundang-undangan yang berlaku apabila di kemudian hari pernyataan ini "
               "tidak benar.")
    DX.para(d, "Demikian Surat Pernyataan ini dibuat dengan sebenar-benarnya di atas meterai "
               "yang cukup untuk dipergunakan sebagaimana mestinya.", space_after=8)

    if td:
        DX.para(d, "Lampiran: Rincian BMN Tidak Ditemukan (Klasifikasi: Tidak Ditemukan Lainnya)",
                bold=True, justify=False, space_after=2)
        rows = [[str(i+1), a.get('asset_code', '-') or '-', str(a.get('NUP', '-')),
                 a.get('asset_name', '-') or '-', _fmt_rp_id(_safe_price(a))]
                for i, a in enumerate(td)]
        rows.append(["", "", "", "TOTAL", _fmt_rp_id(total_val)])
        DX.data_table(d, ['No', 'Kode Barang', 'NUP', 'Nama BMN', 'Nilai (Rp)'], rows,
                      align_center={0, 2}, align_right={4}, widths_cm=[1.0, 3.0, 1.5, 7.5, 3.5])

    DX.signature_single(d, nama=ident["kasatker_nama"], header="Yang membuat pernyataan,",
                        pre_lines=[f"Dibuat di: {K['tempat']}", f"Pada tanggal: {K['tgl']}"],
                        nip=ident["kasatker_nip"], status=K["status_kpb"])

    return StreamingResponse(io.BytesIO(DX.to_bytes(d)), media_type=_DOCX_MIME,
                             headers={"Content-Disposition": f"attachment; filename=SPTJM_{activity_id[:8]}.docx"})


@reports_router.get("/inventory-activities/{activity_id}/surat-koreksi-docx")
async def generate_surat_koreksi_docx(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Versi Word (.docx) editable Surat Pernyataan Koreksi Pencatatan."""
    import docx_utils as DX
    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)
    settings = await pengaturan_kop(activity)
    K = await _konten_surat_pernyataan(activity, settings)
    ident = K["ident"]
    koreksi = K["koreksi"]
    total_val = sum(_safe_price(a) for a in koreksi)
    no_ba = str(activity.get("nomor_berita_acara") or activity.get("nomor_surat") or "-")

    d = DX.doc_baru()
    DX.page_footer(d, "Surat Pernyataan Koreksi Pencatatan Barang Milik Negara")
    DX.kop_surat(d, settings)
    DX.title_block(d, "SURAT PERNYATAAN\nKOREKSI PENCATATAN BARANG MILIK NEGARA")
    DX.identity_block(d, [("Nama", ident["kasatker_nama"]), (label_identitas_cetak(ident["kasatker_nip"]), ident["kasatker_nip"]),
                          ("Jabatan", ident["kasatker_jabatan"]), ("Alamat", K["alamat"])])
    DX.para(d, f"Menindaklanjuti Berita Acara Tim Internal Penelitian BMN Tidak Ditemukan "
               f"pada kegiatan “{activity.get('nama_kegiatan', '-')}” (Nomor: {no_ba}), dengan "
               f"ini menyatakan bahwa BMN dimaksud benar tercatat dalam penatausahaan Satuan "
               f"Kerja dan terdapat {len(koreksi)} NUP BMN dengan total nilai "
               f"{_fmt_rp_id(total_val)} yang tidak ditemukan karena kesalahan pencatatan.")
    DX.para(d, "Sehubungan dengan hal tersebut, saya menginstruksikan kepada petugas BMN "
               "Satuan Kerja untuk menindaklanjuti BMN tidak ditemukan dimaksud dengan "
               "melakukan KOREKSI PENCATATAN sesuai jenis kesalahan dan tindak lanjut pada "
               "rincian di bawah ini, serta mencetak register transaksi harian/histori BMN "
               "sebagai bukti koreksi pencatatan (SE Menteri PUPR No. 10/SE/M/2023).",
           space_after=6)

    if koreksi:
        DX.para(d, "Rincian BMN yang Memerlukan Koreksi Pencatatan:", bold=True, justify=False, space_after=2)
        rows = [[str(i+1), a.get('asset_code', '-') or '-', str(a.get('NUP', '-')),
                 a.get('asset_name', '-') or '-', a.get('sub_klasifikasi', '-') or '-',
                 a.get('uraian_tidak_ditemukan', '-') or '-', a.get('tindak_lanjut', '-') or '-',
                 _fmt_rp_id(_safe_price(a))] for i, a in enumerate(koreksi)]
        rows.append(["", "", "", "", "", "", "TOTAL", _fmt_rp_id(total_val)])
        DX.data_table(d, ['No', 'Kode Barang', 'NUP', 'Nama BMN', 'Jenis Kesalahan',
                          'Uraian', 'Tindak Lanjut', 'Nilai (Rp)'], rows,
                      align_center={0, 2}, align_right={7}, font_size=8)
    else:
        DX.para(d, "Tidak ada BMN yang memerlukan koreksi pencatatan.")

    DX.para(d, "Demikian Surat Pernyataan ini dibuat dengan sebenar-benarnya.", space_before=4, space_after=8)
    DX.signature_single(d, nama=ident["kasatker_nama"], header="Yang membuat pernyataan,",
                        pre_lines=[f"Dibuat di: {K['tempat']}", f"Pada tanggal: {K['tgl']}"],
                        nip=ident["kasatker_nip"], status=K["status_kpb"])

    return StreamingResponse(io.BytesIO(DX.to_bytes(d)), media_type=_DOCX_MIME,
                             headers={"Content-Disposition": f"attachment; filename=Surat_Koreksi_{activity_id[:8]}.docx"})


# ============================================================================
# DBHI PDF REPORTS (LKPP 85/2025)
# ============================================================================

DBHI_TYPES = {
    "kondisi-baik": {
        "title": "DAFTAR BARANG HASIL INVENTARISASI BMN\nKONDISI BAIK",
        "filter": lambda a: a.get("inventory_status") == "Ditemukan" and a.get("condition") == "Baik",
        "extra_cols": False,
    },
    "kondisi-rusak-ringan": {
        "title": "DAFTAR BARANG HASIL INVENTARISASI BMN\nKONDISI RUSAK RINGAN",
        "filter": lambda a: a.get("inventory_status") == "Ditemukan" and a.get("condition") == "Rusak Ringan",
        "extra_cols": False,
    },
    "kondisi-rusak-berat": {
        "title": "DAFTAR BARANG HASIL INVENTARISASI BMN\nKONDISI RUSAK BERAT",
        "filter": lambda a: a.get("inventory_status") == "Ditemukan" and a.get("condition") == "Rusak Berat",
        "extra_cols": False,
    },
    "berlebih": {
        "title": "DAFTAR BARANG HASIL INVENTARISASI BMN\nBMN BERLEBIH",
        "filter": lambda a: a.get("inventory_status") == "Berlebih",
        "extra_cols": "berlebih",
    },
    "tidak-ditemukan": {
        "title": "DAFTAR BARANG HASIL INVENTARISASI BMN\nBMN TIDAK DITEMUKAN",
        "filter": lambda a: a.get("inventory_status") == "Tidak Ditemukan",
        "extra_cols": "tidak_ditemukan",
    },
    # Laporan PER KLASIFIKASI Tidak Ditemukan (permintaan pemilik): daftar
    # tersendiri utk tiap klasifikasi. Aset Tidak Ditemukan yang BELUM
    # diklasifikasi tidak masuk keduanya — tetap ada di daftar induk
    # "tidak-ditemukan" dan tampil sebagai "Belum Diklasifikasi" di RHI.
    "kesalahan-pencatatan": {
        "title": "DAFTAR BARANG HASIL INVENTARISASI BMN\n"
                 "BMN TIDAK DITEMUKAN — KESALAHAN PENCATATAN",
        "filter": lambda a: (a.get("inventory_status") == "Tidak Ditemukan"
                             and a.get("klasifikasi_tidak_ditemukan") == "Kesalahan Pencatatan"),
        "extra_cols": "tidak_ditemukan",
    },
    "tidak-ditemukan-lainnya": {
        "title": "DAFTAR BARANG HASIL INVENTARISASI BMN\n"
                 "BMN TIDAK DITEMUKAN — TIDAK DITEMUKAN LAINNYA",
        "filter": lambda a: (a.get("inventory_status") == "Tidak Ditemukan"
                             and a.get("klasifikasi_tidak_ditemukan") == "Tidak Ditemukan Lainnya"),
        "extra_cols": "tidak_ditemukan",
    },
    "sengketa": {
        "title": "DAFTAR BARANG HASIL INVENTARISASI BMN\nBMN DALAM SENGKETA",
        "filter": lambda a: a.get("inventory_status") == "Sengketa",
        "extra_cols": "sengketa",
    },
}


@reports_router.get("/inventory-activities/{activity_id}/dbhi/{dbhi_type}")
async def generate_dbhi_pdf(activity_id: str, dbhi_type: str, _user: dict = Depends(require_user_or_query_token)):
    """Generate DBHI (Daftar Barang Hasil Inventarisasi) PDF by type"""
    from reportlab.platypus import Table, Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm

    if dbhi_type not in DBHI_TYPES:
        raise HTTPException(status_code=400, detail=f"Tipe DBHI tidak valid. Pilih: {', '.join(DBHI_TYPES.keys())}")

    dbhi_config = DBHI_TYPES[dbhi_type]

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)

    settings = await pengaturan_kop(activity)
    # proyeksi: buang media base64 yang tidak dipakai laporan ini (hemat memori/IO)
    all_assets = await baca_laporan_lengkap(db.assets.find(
        {"activity_id": activity_id},
        {"_id": 0, "photos": 0, "photo": 0, "photo_thumbnails": 0, "thumbnail": 0, "gallery_thumbnail": 0, "document_checklist": 0},
    ), 100000, "Data aset laporan")
    # Urut baku daftar resmi: kode barang menaik, lalu NUP menaik. Sebelumnya
    # baris keluar dalam urutan penyimpanan Mongo — pemeriksa yang menelusuri
    # per kode barang melihat daftar yang tampak acak.
    filtered = urut_bmn([a for a in all_assets if dbhi_config["filter"](a)])

    # Peta kode barang → nama Sub-sub Kelompok (uraian kodefikasi terdalam)
    # untuk ditampilkan di bawah kode pada kolom "Kode Barang".
    from kodefikasi_utils import normalize_kode as _norm_kode
    subsub_map = await _peta_subsub_kelompok([a.get("asset_code") for a in filtered])

    def sel_kode(a):
        return _sel_kode_barang_subsub(
            a.get("asset_code", "-"),
            subsub_map.get(_norm_kode(a.get("asset_code")), ""),
            st)

    def safe_price(a):
        try:
            return harga_float(a.get("purchase_price"))
        except (ValueError, TypeError):
            return 0.0

    def fmt_rp(val):
        try:
            return f"{int(val):,}".replace(",", ".")
        except (ValueError, TypeError):
            return "0"

    buffer = io.BytesIO()
    doc = _std_doc(buffer, landscape_mode=True)
    st = _get_report_styles()
    cell_style = st['Cell']
    cell_center = st['CellCenter']
    cell_right = st['CellRight']
    header_style = st['TableHeader']
    info_style = st['Meta']

    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))

    # Title
    elements.extend(_title_block(dbhi_config["title"]))

    # Activity info
    ident = _activity_identity(activity, settings)
    # Blok info ringkas 2 kolom — seragam dengan RHI & DBKP.
    elements.append(_info_kegiatan_2kolom(activity, settings, doc.width))
    elements.append(Spacer(1, 2.5*rl_mm))

    # Build table headers based on type
    extra = dbhi_config["extra_cols"]
    if extra == "berlebih":
        headers = ["No", "Kode Barang", "NUP", "Nama Barang", "Tahun\nPerolehan", "Kondisi", "Nilai Perolehan\n(Rp)", "Lokasi", "Keterangan\nBerlebih", "Asal Usul", "Tindak Lanjut"]
        col_widths = [22, 104, 28, 80, 54, 48, 62, 80, 90, 80, 80]
    elif extra == "tidak_ditemukan":
        headers = ["No", "Kode Barang", "NUP", "Nama Barang", "Tahun\nPerolehan", "Nilai Perolehan\n(Rp)", "Lokasi", "Klasifikasi", "Sub Klasifikasi", "Uraian", "Tindak Lanjut"]
        col_widths = [22, 104, 28, 76, 54, 62, 70, 70, 80, 80, 80]
    elif extra == "sengketa":
        headers = ["No", "Kode Barang", "NUP", "Nama Barang", "Tahun\nPerolehan", "Kondisi", "Nilai Perolehan\n(Rp)", "Lokasi", "No. Perkara", "Pihak\nBersengketa", "Keterangan\nSengketa"]
        col_widths = [22, 104, 28, 76, 54, 48, 62, 70, 70, 80, 80]
    else:
        headers = ["No", "Kode Barang", "NUP", "Nama Barang", "Merk/Tipe", "Tahun\nPerolehan", "Nilai Perolehan\n(Rp)", "Lokasi", "Keterangan"]
        col_widths = [25, 112, 30, 111, 80, 52, 72, 104, 104]

    header_row = [Paragraph(h.replace("\n", "<br/>"), header_style) for h in headers]
    table_data = [header_row]

    total_nilai = 0
    for idx, asset in enumerate(filtered, 1):
        val = safe_price(asset)
        total_nilai += val
        year = _tahun_perolehan(asset.get("purchase_date"))

        if extra == "berlebih":
            row = [
                Paragraph(str(idx), cell_center),
                sel_kode(asset),
                Paragraph(str(asset.get("NUP", "-")), cell_center),
                Paragraph(str(asset.get("asset_name", "-")), cell_style),
                Paragraph(year, cell_center),
                Paragraph(str(asset.get("condition", "-")), cell_center),
                Paragraph(fmt_rp(val), cell_right),
                Paragraph(str(asset.get("location", "-")), cell_style),
                Paragraph(str(asset.get("keterangan_berlebih", "-")), cell_style),
                Paragraph(str(asset.get("asal_usul_berlebih", "-")), cell_style),
                Paragraph(str(asset.get("tindak_lanjut", "-")), cell_style),
            ]
        elif extra == "tidak_ditemukan":
            row = [
                Paragraph(str(idx), cell_center),
                sel_kode(asset),
                Paragraph(str(asset.get("NUP", "-")), cell_center),
                Paragraph(str(asset.get("asset_name", "-")), cell_style),
                Paragraph(year, cell_center),
                Paragraph(fmt_rp(val), cell_right),
                Paragraph(str(asset.get("location", "-")), cell_style),
                Paragraph(str(asset.get("klasifikasi_tidak_ditemukan", "-")), cell_style),
                Paragraph(str(asset.get("sub_klasifikasi", "-")), cell_style),
                Paragraph(str(asset.get("uraian_tidak_ditemukan", "-")), cell_style),
                Paragraph(str(asset.get("tindak_lanjut", "-")), cell_style),
            ]
        elif extra == "sengketa":
            row = [
                Paragraph(str(idx), cell_center),
                sel_kode(asset),
                Paragraph(str(asset.get("NUP", "-")), cell_center),
                Paragraph(str(asset.get("asset_name", "-")), cell_style),
                Paragraph(year, cell_center),
                Paragraph(str(asset.get("condition", "-")), cell_center),
                Paragraph(fmt_rp(val), cell_right),
                Paragraph(str(asset.get("location", "-")), cell_style),
                Paragraph(str(asset.get("nomor_perkara", "-")), cell_style),
                Paragraph(str(asset.get("pihak_bersengketa", "-")), cell_style),
                Paragraph(str(asset.get("keterangan_sengketa", "-")), cell_style),
            ]
        else:
            row = [
                Paragraph(str(idx), cell_center),
                sel_kode(asset),
                Paragraph(str(asset.get("NUP", "-")), cell_center),
                Paragraph(str(asset.get("asset_name", "-")), cell_style),
                Paragraph(f"{asset.get('brand', '')} {asset.get('model', '')}".strip() or "-", cell_style),
                Paragraph(year, cell_center),
                Paragraph(fmt_rp(val), cell_right),
                Paragraph(str(asset.get("location", "-")), cell_style),
                Paragraph(str(asset.get("notes", "-")), cell_style),
            ]
        table_data.append(row)

    # Total row
    if extra == "berlebih":
        total_row = [Paragraph("", cell_style)] * 6 + [Paragraph(f"<b>{fmt_rp(total_nilai)}</b>", cell_right)] + [Paragraph("", cell_style)] * 4
    elif extra == "tidak_ditemukan":
        total_row = [Paragraph("", cell_style)] * 5 + [Paragraph(f"<b>{fmt_rp(total_nilai)}</b>", cell_right)] + [Paragraph("", cell_style)] * 5
    elif extra == "sengketa":
        total_row = [Paragraph("", cell_style)] * 6 + [Paragraph(f"<b>{fmt_rp(total_nilai)}</b>", cell_right)] + [Paragraph("", cell_style)] * 4
    else:
        total_row = [Paragraph("", cell_style)] * 6 + [Paragraph(f"<b>{fmt_rp(total_nilai)}</b>", cell_right)] + [Paragraph("", cell_style)] * 2

    total_row[0] = Paragraph(f"<b>Total: {len(filtered)} item</b>", cell_style)
    table_data.append(total_row)

    # Kolom nilai pada baris total (label "Total" di-span hingga sebelum kolom nilai)
    val_col = 5 if extra == "tidak_ditemukan" else 6
    table = Table(table_data, colWidths=_fit_col_widths(col_widths, doc.width), repeatRows=1)
    table.setStyle(_std_table_style(zebra=True, total_row=True, extra=[
        ('SPAN', (0, -1), (val_col - 1, -1)),
    ]))
    elements.append(table)

    # Signature section
    elements.append(Spacer(1, 12*rl_mm))
    kasatker_nama = ident["kasatker_nama"]
    kasatker_nip = ident["kasatker_nip"]

    elements.extend(_signature_block([
        {'pre': [_tempat_tanggal_laporan(settings)],
         'header': 'Kuasa Pengguna Barang,',
         'nama': kasatker_nama,
         'after': await _baris_nip_ttd(kasatker_nip)},
    ], doc.width))

    footer = _page_footer_factory(dbhi_config["title"].replace("\n", " - "))
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)

    filename = f"DBHI_{dbhi_type}_{activity_id[:8]}.pdf"
    return StreamingResponse(buffer, media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@reports_router.get("/inventory-activities/{activity_id}/dbhi/{dbhi_type}/docx")
async def generate_dbhi_docx(activity_id: str, dbhi_type: str,
                             _user: dict = Depends(require_user_or_query_token)):
    """Versi Word (.docx) editable DBHI (semua tipe kondisi) — landscape;
    kolom identik versi PDF; Kode Barang tetap 2 baris (kode + Sub-sub
    Kelompok); tanda tangan Kuasa Pengguna Barang (patuh Non-ASN)."""
    import docx_utils as DX
    from kodefikasi_utils import normalize_kode as _norm_kode

    if dbhi_type not in DBHI_TYPES:
        raise HTTPException(status_code=400, detail=f"Tipe DBHI tidak valid. Pilih: {', '.join(DBHI_TYPES.keys())}")
    cfg = DBHI_TYPES[dbhi_type]
    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)
    settings = await pengaturan_kop(activity)
    ident = _activity_identity(activity, settings)
    all_assets = await baca_laporan_lengkap(db.assets.find(
        {"activity_id": activity_id},
        {"_id": 0, "photos": 0, "photo": 0, "photo_thumbnails": 0, "thumbnail": 0, "gallery_thumbnail": 0, "document_checklist": 0},
    ), 100000, "Data aset laporan")
    # Urut baku sama dengan versi PDF (kode barang → NUP): dua format dari satu
    # daftar tak boleh berbeda urutannya.
    filtered = urut_bmn([a for a in all_assets if cfg["filter"](a)])
    subsub_map = await _peta_subsub_kelompok([a.get("asset_code") for a in filtered])
    peta_kpb = await _peta_status_kepegawaian([ident.get("kasatker_nip")])

    def kode_sel(a):
        kode = str(a.get("asset_code", "-") or "-").strip() or "-"
        nama = subsub_map.get(_norm_kode(a.get("asset_code")), "")
        return f"{kode}\n{nama}" if nama else kode

    def yr(a):
        return _tahun_perolehan(a.get("purchase_date"))

    def rpx(v):
        # DBHI: nilai TANPA prefiks "Rp" (header sudah "Nilai Perolehan (Rp)") — samakan PDF.
        try:
            return f"{int(v):,}".replace(",", ".")
        except (ValueError, TypeError, OverflowError):
            return "0"

    extra = cfg["extra_cols"]
    total_nilai = sum(_safe_price(a) for a in filtered)
    if extra == "berlebih":
        header = ["No", "Kode Barang", "NUP", "Nama Barang", "Tahun Perolehan", "Kondisi",
                  "Nilai Perolehan (Rp)", "Lokasi", "Keterangan Berlebih", "Asal Usul", "Tindak Lanjut"]
        rows = [[str(i), kode_sel(a), str(a.get("NUP", "-")), a.get("asset_name", "-") or "-", yr(a),
                 a.get("condition", "-") or "-", rpx(_safe_price(a)), a.get("location", "-") or "-",
                 a.get("keterangan_berlebih", "-") or "-", a.get("asal_usul_berlebih", "-") or "-",
                 a.get("tindak_lanjut", "-") or "-"] for i, a in enumerate(filtered, 1)]
        ar = {6}
    elif extra == "tidak_ditemukan":
        header = ["No", "Kode Barang", "NUP", "Nama Barang", "Tahun Perolehan", "Nilai Perolehan (Rp)",
                  "Lokasi", "Klasifikasi", "Sub Klasifikasi", "Uraian", "Tindak Lanjut"]
        rows = [[str(i), kode_sel(a), str(a.get("NUP", "-")), a.get("asset_name", "-") or "-", yr(a),
                 rpx(_safe_price(a)), a.get("location", "-") or "-",
                 a.get("klasifikasi_tidak_ditemukan", "-") or "-", a.get("sub_klasifikasi", "-") or "-",
                 a.get("uraian_tidak_ditemukan", "-") or "-", a.get("tindak_lanjut", "-") or "-"]
                for i, a in enumerate(filtered, 1)]
        ar = {5}
    elif extra == "sengketa":
        header = ["No", "Kode Barang", "NUP", "Nama Barang", "Tahun Perolehan", "Kondisi",
                  "Nilai Perolehan (Rp)", "Lokasi", "No. Perkara", "Pihak Bersengketa", "Keterangan Sengketa"]
        rows = [[str(i), kode_sel(a), str(a.get("NUP", "-")), a.get("asset_name", "-") or "-", yr(a),
                 a.get("condition", "-") or "-", rpx(_safe_price(a)), a.get("location", "-") or "-",
                 a.get("nomor_perkara", "-") or "-", a.get("pihak_bersengketa", "-") or "-",
                 a.get("keterangan_sengketa", "-") or "-"] for i, a in enumerate(filtered, 1)]
        ar = {6}
    else:
        header = ["No", "Kode Barang", "NUP", "Nama Barang", "Merk/Tipe", "Tahun Perolehan",
                  "Nilai Perolehan (Rp)", "Lokasi", "Keterangan"]
        rows = [[str(i), kode_sel(a), str(a.get("NUP", "-")), a.get("asset_name", "-") or "-",
                 f"{a.get('brand', '')} {a.get('model', '')}".strip() or "-", yr(a),
                 rpx(_safe_price(a)), a.get("location", "-") or "-", a.get("notes", "-") or "-"]
                for i, a in enumerate(filtered, 1)]
        ar = {6}
    # baris total
    total_row = [""] * len(header)
    total_row[0] = f"Total: {len(filtered)} item"
    total_row[6 if extra != "tidak_ditemukan" else 5] = rpx(total_nilai)
    rows.append(total_row)

    d = DX.doc_baru(landscape=True, margin_cm=1.6)
    DX.page_footer(d, cfg["title"].replace("\n", " - "))
    DX.kop_surat(d, settings)
    DX.title_block(d, cfg["title"])
    DX.meta_table(d, _info_kegiatan_rows(activity, ident))
    d.add_paragraph()
    DX.data_table(d, header, rows, align_center={0, 2}, align_right=ar, font_size=8)
    DX.signature_single(d, nama=ident["kasatker_nama"], header="Kuasa Pengguna Barang,",
                        pre_lines=[_tempat_tanggal_laporan(settings)],
                        nip=ident["kasatker_nip"],
                        status=peta_kpb.get(str(ident.get("kasatker_nip") or "").strip(), ""))
    return StreamingResponse(io.BytesIO(DX.to_bytes(d)), media_type=_DOCX_MIME,
                             headers={"Content-Disposition": f'attachment; filename="DBHI_{dbhi_type}_{activity_id[:8]}.docx"'})


# ============================================================================
# RHI PDF
# ============================================================================

@reports_router.get("/inventory-activities/{activity_id}/rhi-pdf")
async def generate_rhi_pdf(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Generate RHI (Rekapitulasi Hasil Inventarisasi BMN) PDF"""
    from reportlab.platypus import Table, Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)

    settings = await pengaturan_kop(activity)
    # proyeksi: buang media base64 yang tidak dipakai laporan ini (hemat memori/IO)
    assets = await baca_laporan_lengkap(db.assets.find(
        {"activity_id": activity_id},
        {"_id": 0, "photos": 0, "photo": 0, "photo_thumbnails": 0, "thumbnail": 0, "gallery_thumbnail": 0, "document_checklist": 0},
    ), 100000, "Data aset laporan")

    def safe_price(a):
        return harga_float(a.get("purchase_price"))

    def fmt_rp(val):
        try: return f"{int(val):,}".replace(",", ".")
        except: return "0"

    total_all = assets
    ditemukan = [a for a in assets if a.get("inventory_status") == "Ditemukan"]
    tidak_ditemukan = [a for a in assets if a.get("inventory_status") == "Tidak Ditemukan"]
    berlebih = [a for a in assets if a.get("inventory_status") == "Berlebih"]
    sengketa = [a for a in assets if a.get("inventory_status") == "Sengketa"]
    belum = [a for a in assets if (a.get("inventory_status") or "Belum Diinventarisasi") == "Belum Diinventarisasi"]

    baik = [a for a in ditemukan if a.get("condition") == "Baik"]
    rusak_ringan = [a for a in ditemukan if a.get("condition") == "Rusak Ringan"]
    rusak_berat = [a for a in ditemukan if a.get("condition") == "Rusak Berat"]

    # Rincian klasifikasi Tidak Ditemukan (permintaan pemilik) — konsisten
    # dengan rekapitulasi & BAHI; yang belum diklasifikasi dipisah agar
    # jumlah sub-baris selalu = total baris B.
    td_kesalahan = [a for a in tidak_ditemukan
                    if a.get("klasifikasi_tidak_ditemukan") == "Kesalahan Pencatatan"]
    td_lainnya = [a for a in tidak_ditemukan
                  if a.get("klasifikasi_tidak_ditemukan") == "Tidak Ditemukan Lainnya"]
    td_belum = [a for a in tidak_ditemukan
                if a.get("klasifikasi_tidak_ditemukan")
                not in ("Kesalahan Pencatatan", "Tidak Ditemukan Lainnya")]

    buffer = io.BytesIO()
    # RHI POTRET. Tabelnya hanya 5 kolom & ±12 baris — landscape melebarkannya
    # tanpa menambah isi, dan justru mendorong blok tanda tangan turun sehingga
    # lembar kedua muncul. Lebar kolom di bawah bersifat RELATIF
    # (`_fit_col_widths` menskalakannya ke lebar halaman), jadi potret tidak
    # merusak proporsi antar-kolom.
    doc = _std_doc(buffer)
    st = _get_report_styles()
    info_style = st['Meta']
    cell_style = st['Cell']
    cell_center = st['CellCenter']
    cell_right = st['CellRight']
    header_style = st['TableHeader']

    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))
    elements.extend(_title_block("REKAPITULASI HASIL INVENTARISASI\nBARANG MILIK NEGARA (RHI)"))

    ident = _activity_identity(activity, settings)
    # Info ringkas 2 kolom × 2 baris — RHI diusahakan muat SATU halaman.
    elements.append(_info_kegiatan_2kolom(activity, settings, doc.width))
    elements.append(Spacer(1, 2.5*rl_mm))

    headers = ["No", "Kategori Hasil Inventarisasi", "Jumlah\n(NUP)", "Nilai (Rp)", "Persentase"]
    header_row = [Paragraph(h.replace("\n", "<br/>"), header_style) for h in headers]

    rows_data = [
        ("A", "BMN DITEMUKAN", len(ditemukan), sum(safe_price(a) for a in ditemukan)),
        ("  1", "   Kondisi Baik", len(baik), sum(safe_price(a) for a in baik)),
        ("  2", "   Kondisi Rusak Ringan", len(rusak_ringan), sum(safe_price(a) for a in rusak_ringan)),
        ("  3", "   Kondisi Rusak Berat", len(rusak_berat), sum(safe_price(a) for a in rusak_berat)),
        ("B", "BMN TIDAK DITEMUKAN", len(tidak_ditemukan), sum(safe_price(a) for a in tidak_ditemukan)),
        ("  1", "   Kesalahan Pencatatan", len(td_kesalahan), sum(safe_price(a) for a in td_kesalahan)),
        ("  2", "   Tidak Ditemukan Lainnya", len(td_lainnya), sum(safe_price(a) for a in td_lainnya)),
        *([("  3", "   Belum Diklasifikasi", len(td_belum), sum(safe_price(a) for a in td_belum))]
          if td_belum else []),
        ("C", "BMN BERLEBIH", len(berlebih), sum(safe_price(a) for a in berlebih)),
        ("D", "BMN DALAM SENGKETA", len(sengketa), sum(safe_price(a) for a in sengketa)),
        ("E", "BELUM DIINVENTARISASI", len(belum), sum(safe_price(a) for a in belum)),
    ]

    total_count = len(total_all)
    total_value = sum(safe_price(a) for a in total_all)
    main_categories = {"A", "B", "C", "D", "E"}

    table_data = [header_row]
    for no, label, count, value in rows_data:
        pct = f"{(count/total_count*100):.1f}%" if total_count > 0 else "0%"
        is_main = no.strip() in main_categories
        style_l = st['CellBold'] if is_main else cell_style
        style_r = st['CellBoldRight'] if is_main else cell_right
        style_c = st['CellBoldCenter'] if is_main else cell_center
        table_data.append([
            Paragraph(str(no), style_c),
            Paragraph(label, style_l),
            Paragraph(str(count), style_c),
            Paragraph(fmt_rp(value), style_r),
            Paragraph(pct, style_c),
        ])

    pct_total = "100%" if total_count > 0 else "0%"
    table_data.append([
        Paragraph("", cell_center),
        Paragraph("<b>TOTAL BMN DITELITI</b>", cell_style),
        Paragraph(f"<b>{total_count}</b>", cell_center),
        Paragraph(f"<b>{fmt_rp(total_value)}</b>", cell_right),
        Paragraph(f"<b>{pct_total}</b>", cell_center),
    ])

    col_widths = _fit_col_widths([35, 280, 65, 120, 65], doc.width)
    table = Table(table_data, colWidths=col_widths, repeatRows=1)
    table.setStyle(_std_table_style(zebra=True, total_row=True))
    elements.append(table)

    # Signature — spacer ringkas agar RHI muat satu halaman
    elements.append(Spacer(1, 6*rl_mm))
    kasatker_nama = ident["kasatker_nama"]
    kasatker_nip = ident["kasatker_nip"]
    elements.extend(_signature_block([
        {'pre': [_tempat_tanggal_laporan(settings)],
         'header': 'Kuasa Pengguna Barang,',
         'nama': kasatker_nama,
         'after': await _baris_nip_ttd(kasatker_nip)},
    ], doc.width))

    footer = _page_footer_factory("Rekapitulasi Hasil Inventarisasi Barang Milik Negara (RHI)")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)
    return StreamingResponse(buffer, media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="RHI_{activity_id[:8]}.pdf"'})


@reports_router.get("/inventory-activities/{activity_id}/rhi-docx")
async def generate_rhi_docx(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Versi Word (.docx) editable RHI (Rekapitulasi Hasil Inventarisasi BMN)."""
    import docx_utils as DX
    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)
    settings = await pengaturan_kop(activity)
    ident = _activity_identity(activity, settings)
    assets = await baca_laporan_lengkap(db.assets.find(
        {"activity_id": activity_id},
        {"_id": 0, "photos": 0, "photo": 0, "photo_thumbnails": 0, "thumbnail": 0, "gallery_thumbnail": 0, "document_checklist": 0},
    ), 100000, "Data aset laporan")

    def sp(a):
        return _safe_price(a)

    def rp(v):
        try:
            return f"{int(v):,}".replace(",", ".")
        except (ValueError, TypeError):
            return "0"

    ditemukan = [a for a in assets if a.get("inventory_status") == "Ditemukan"]
    td = [a for a in assets if a.get("inventory_status") == "Tidak Ditemukan"]
    berlebih = [a for a in assets if a.get("inventory_status") == "Berlebih"]
    sengketa = [a for a in assets if a.get("inventory_status") == "Sengketa"]
    belum = [a for a in assets if (a.get("inventory_status") or "Belum Diinventarisasi") == "Belum Diinventarisasi"]
    baik = [a for a in ditemukan if a.get("condition") == "Baik"]
    rr = [a for a in ditemukan if a.get("condition") == "Rusak Ringan"]
    rb = [a for a in ditemukan if a.get("condition") == "Rusak Berat"]
    td_kes = [a for a in td if a.get("klasifikasi_tidak_ditemukan") == "Kesalahan Pencatatan"]
    td_lain = [a for a in td if a.get("klasifikasi_tidak_ditemukan") == "Tidak Ditemukan Lainnya"]
    td_belum = [a for a in td if a.get("klasifikasi_tidak_ditemukan") not in ("Kesalahan Pencatatan", "Tidak Ditemukan Lainnya")]
    total_count = len(assets)
    total_value = sum(sp(a) for a in assets)

    baris = [
        ("A", "BMN DITEMUKAN", ditemukan),
        ("1", "   Kondisi Baik", baik),
        ("2", "   Kondisi Rusak Ringan", rr),
        ("3", "   Kondisi Rusak Berat", rb),
        ("B", "BMN TIDAK DITEMUKAN", td),
        ("1", "   Kesalahan Pencatatan", td_kes),
        ("2", "   Tidak Ditemukan Lainnya", td_lain),
    ]
    if td_belum:
        baris.append(("3", "   Belum Diklasifikasi", td_belum))
    baris += [
        ("C", "BMN BERLEBIH", berlebih),
        ("D", "BMN DALAM SENGKETA", sengketa),
        ("E", "BELUM DIINVENTARISASI", belum),
    ]
    rows = []
    for no, label, grp in baris:
        pct = f"{(len(grp)/total_count*100):.1f}%" if total_count else "0%"
        rows.append([no, label.strip(), str(len(grp)), rp(sum(sp(a) for a in grp)), pct])
    rows.append(["", "TOTAL BMN DITELITI", str(total_count), rp(total_value),
                 "100%" if total_count else "0%"])

    d = DX.doc_baru()
    DX.page_footer(d, "Rekapitulasi Hasil Inventarisasi Barang Milik Negara (RHI)")
    DX.kop_surat(d, settings)
    DX.title_block(d, "REKAPITULASI HASIL INVENTARISASI\nBARANG MILIK NEGARA (RHI)")
    DX.meta_table(d, _info_kegiatan_rows(activity, ident))
    d.add_paragraph()
    DX.data_table(d, ["No", "Kategori Hasil Inventarisasi", "Jumlah (NUP)", "Nilai (Rp)", "Persentase"],
                  rows, align_center={0, 2, 4}, align_right={3}, widths_cm=[1.2, 8.5, 2.2, 3.2, 2.2])
    DX.signature_single(d, nama=ident["kasatker_nama"], header="Kuasa Pengguna Barang,",
                        pre_lines=[_tempat_tanggal_laporan(settings)],
                        nip=ident["kasatker_nip"],
                        status=(await _peta_status_kepegawaian([ident.get("kasatker_nip")])).get(
                            str(ident.get("kasatker_nip") or "").strip(), ""))

    return StreamingResponse(io.BytesIO(DX.to_bytes(d)), media_type=_DOCX_MIME,
                             headers={"Content-Disposition": f'attachment; filename="RHI_{activity_id[:8]}.docx"'})


# ============================================================================
# DBKP PDF — Daftar Barang Kuasa Pengguna (modul Pembukuan, PMK 181/2016)
# ============================================================================

@reports_router.get("/inventory-activities/{activity_id}/dbkp-pdf")
async def generate_dbkp_pdf(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """DBKP per golongan barang — pisah intra/ekstrakomptabel.

    Langkah pertama modul Pembukuan (pustaka §2.1): rekap barang per
    GOLONGAN (digit pertama kode) dengan pemilahan INTRAKOMPTABEL vs
    EKSTRAKOMPTABEL menurut ambang kapitalisasi PMK 181 (peralatan &
    mesin ≥ Rp1 jt; gedung & bangunan ≥ Rp25 jt; golongan lain selalu
    intra). Uraian golongan diambil dari referensi kodefikasi (fallback
    daftar golongan standar).
    """
    from reportlab.platypus import Table, Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm
    from kodefikasi_utils import GOLONGAN_DEFAULTS
    from pembukuan_utils import build_dbkp_rows

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)

    settings = await pengaturan_kop(activity)
    # Kecualikan aset yang sudah DIHAPUS (SK penghapusan, #234) agar DBKP tidak
    # double-count nilai BMN yang tak lagi dimiliki (§5A Prinsip 3).
    assets = await baca_laporan_lengkap(db.assets.find(
        active_asset_filter({"activity_id": activity_id}),
        {"_id": 0, "asset_code": 1, "purchase_price": 1, "jumlah_bast": 1, "nilai_wajar_terakhir": 1,
         "penghentian": 1},
    ), 100000, "Data aset laporan")

    # Uraian golongan: referensi kodefikasi (level 1) menimpa default standar
    uraian_map = {k: u for k, u in GOLONGAN_DEFAULTS}
    async for k in db.kodefikasi.find({"level": 1}, {"_id": 0, "kode": 1, "uraian": 1}):
        if k.get("uraian"):
            uraian_map[k["kode"]] = k["uraian"]

    amb = await ambang_kapitalisasi()
    rows, total = build_dbkp_rows(assets, uraian_map, ambang=amb)

    def fmt_rp(val):
        try: return f"{int(val):,}".replace(",", ".")
        except (ValueError, TypeError, OverflowError): return "0"

    buffer = io.BytesIO()
    doc = _std_doc(buffer, landscape_mode=True)
    st = _get_report_styles()
    cell_style = st['Cell']
    cell_center = st['CellCenter']
    cell_right = st['CellRight']
    header_style = st['TableHeader']

    # Akun neraca per golongan (BAS #300): default riset ditimpa entri satker.
    from akun_bas_utils import AKUN_NERACA_DEFAULT, akun_untuk_golongan
    peta_akun = {g: dict(v) for g, v in AKUN_NERACA_DEFAULT.items()}
    async for m in db.akun_bas.find({}, {"_id": 0}):
        peta_akun[m["golongan"]] = {"akun": m.get("akun", ""), "uraian": m.get("uraian", "")}

    def _akun(g):
        return (akun_untuk_golongan(g, peta_akun) or {}).get("akun") or "-"

    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))
    elements.extend(_title_block("DAFTAR BARANG KUASA PENGGUNA (DBKP)\nPER GOLONGAN BARANG"))

    ident = _activity_identity(activity, settings)
    # Info ringkas 2 kolom (memuat Nomor SK yang dulu tidak tampil di DBKP).
    elements.append(_info_kegiatan_2kolom(activity, settings, doc.width))
    elements.append(Spacer(1, 2.5*rl_mm))

    headers = ["Gol.", "Akun\nNeraca", "Uraian Golongan",
               "Jml\nIntra", "Nilai Intra\n(Rp)",
               "Jml\nEkstra", "Nilai Ekstra\n(Rp)",
               "Jml\nTotal", "Nilai Total\n(Rp)"]
    table_data = [[Paragraph(h.replace("\n", "<br/>"), header_style) for h in headers]]
    for r in rows:
        table_data.append([
            Paragraph(r["golongan"], cell_center),
            Paragraph(_akun(r["golongan"]), cell_center),
            Paragraph(r["uraian"], cell_style),
            Paragraph(str(r["jumlah_intra"]), cell_center),
            Paragraph(fmt_rp(r["nilai_intra"]), cell_right),
            Paragraph(str(r["jumlah_ekstra"]), cell_center),
            Paragraph(fmt_rp(r["nilai_ekstra"]), cell_right),
            Paragraph(str(r["jumlah_total"]), cell_center),
            Paragraph(fmt_rp(r["nilai_total"]), cell_right),
        ])
    table_data.append([
        Paragraph("", cell_center),
        Paragraph("", cell_center),
        Paragraph("<b>JUMLAH</b>", cell_style),
        Paragraph(f"<b>{total['jumlah_intra']}</b>", cell_center),
        Paragraph(f"<b>{fmt_rp(total['nilai_intra'])}</b>", cell_right),
        Paragraph(f"<b>{total['jumlah_ekstra']}</b>", cell_center),
        Paragraph(f"<b>{fmt_rp(total['nilai_ekstra'])}</b>", cell_right),
        Paragraph(f"<b>{total['jumlah_total']}</b>", cell_center),
        Paragraph(f"<b>{fmt_rp(total['nilai_total'])}</b>", cell_right),
    ])

    col_widths = _fit_col_widths([32, 54, 150, 58, 94, 58, 94, 58, 94], doc.width)
    table = Table(table_data, colWidths=col_widths, repeatRows=1)
    table.setStyle(_std_table_style(zebra=True, total_row=True))
    elements.append(table)

    ambang_pm = fmt_rp(amb.get("3", 0))
    ambang_gb = fmt_rp(amb.get("4", 0))
    elements.append(Spacer(1, 3*rl_mm))
    elements.append(Paragraph(
        f"Catatan: pemilahan intrakomptabel/ekstrakomptabel mengikuti nilai satuan minimum kapitalisasi "
        f"(PMK 181/PMK.06/2016): Peralatan dan Mesin ≥ Rp{ambang_pm}; Gedung dan Bangunan ≥ Rp{ambang_gb}; "
        f"golongan lainnya dibukukan intrakomptabel tanpa ambang.", st['Meta']))

    elements.append(Spacer(1, 6*rl_mm))
    elements.extend(_signature_block([
        {'pre': [_tempat_tanggal_laporan(settings)],
         'header': 'Kuasa Pengguna Barang,',
         'nama': ident["kasatker_nama"],
         'after': await _baris_nip_ttd(ident["kasatker_nip"])},
    ], doc.width))

    footer = _page_footer_factory("Daftar Barang Kuasa Pengguna (DBKP) per Golongan")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)
    return StreamingResponse(buffer, media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="DBKP_{activity_id[:8]}.pdf"'})


@reports_router.get("/inventory-activities/{activity_id}/dbkp-docx")
async def generate_dbkp_docx(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Versi Word (.docx) editable DBKP per golongan (intra/ekstrakomptabel)."""
    import docx_utils as DX
    from kodefikasi_utils import GOLONGAN_DEFAULTS
    from pembukuan_utils import build_dbkp_rows
    from akun_bas_utils import AKUN_NERACA_DEFAULT, akun_untuk_golongan

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)
    settings = await pengaturan_kop(activity)
    ident = _activity_identity(activity, settings)
    assets = await baca_laporan_lengkap(db.assets.find(
        active_asset_filter({"activity_id": activity_id}),
        {"_id": 0, "asset_code": 1, "purchase_price": 1, "jumlah_bast": 1, "nilai_wajar_terakhir": 1,
         "penghentian": 1},
    ), 100000, "Data aset laporan")
    uraian_map = {k: u for k, u in GOLONGAN_DEFAULTS}
    async for k in db.kodefikasi.find({"level": 1}, {"_id": 0, "kode": 1, "uraian": 1}):
        if k.get("uraian"):
            uraian_map[k["kode"]] = k["uraian"]
    amb = await ambang_kapitalisasi()
    rows_src, total = build_dbkp_rows(assets, uraian_map, ambang=amb)
    peta_akun = {g: dict(v) for g, v in AKUN_NERACA_DEFAULT.items()}
    async for m in db.akun_bas.find({}, {"_id": 0}):
        peta_akun[m["golongan"]] = {"akun": m.get("akun", ""), "uraian": m.get("uraian", "")}

    def akun(g):
        return (akun_untuk_golongan(g, peta_akun) or {}).get("akun") or "-"

    def rp(v):
        try:
            return f"{int(v):,}".replace(",", ".")
        except (ValueError, TypeError, OverflowError):
            return "0"

    header = ["Gol.", "Akun Neraca", "Uraian Golongan", "Jml Intra", "Nilai Intra (Rp)",
              "Jml Ekstra", "Nilai Ekstra (Rp)", "Jml Total", "Nilai Total (Rp)"]
    rows = [[r["golongan"], akun(r["golongan"]), r["uraian"], str(r["jumlah_intra"]),
             rp(r["nilai_intra"]), str(r["jumlah_ekstra"]), rp(r["nilai_ekstra"]),
             str(r["jumlah_total"]), rp(r["nilai_total"])] for r in rows_src]
    rows.append(["", "", "JUMLAH", str(total["jumlah_intra"]), rp(total["nilai_intra"]),
                 str(total["jumlah_ekstra"]), rp(total["nilai_ekstra"]),
                 str(total["jumlah_total"]), rp(total["nilai_total"])])

    d = DX.doc_baru(landscape=True, margin_cm=1.8)
    DX.page_footer(d, "Daftar Barang Kuasa Pengguna (DBKP) per Golongan")
    DX.kop_surat(d, settings)
    DX.title_block(d, "DAFTAR BARANG KUASA PENGGUNA (DBKP)\nPER GOLONGAN BARANG")
    DX.meta_table(d, _info_kegiatan_rows(activity, ident))
    d.add_paragraph()
    DX.data_table(d, header, rows, align_center={0, 1, 3, 5, 7}, align_right={4, 6, 8}, font_size=8)
    DX.para(d, f"Catatan: pemilahan intrakomptabel/ekstrakomptabel mengikuti nilai satuan minimum "
               f"kapitalisasi (PMK 181/PMK.06/2016): Peralatan dan Mesin ≥ Rp{rp(amb.get('3', 0))}; "
               f"Gedung dan Bangunan ≥ Rp{rp(amb.get('4', 0))}; golongan lainnya dibukukan "
               f"intrakomptabel tanpa ambang.", size=8, space_before=4)
    peta = await _peta_status_kepegawaian([ident.get("kasatker_nip")])
    DX.signature_single(d, nama=ident["kasatker_nama"], header="Kuasa Pengguna Barang,",
                        pre_lines=[_tempat_tanggal_laporan(settings)],
                        nip=ident["kasatker_nip"],
                        status=peta.get(str(ident.get("kasatker_nip") or "").strip(), ""))
    return StreamingResponse(io.BytesIO(DX.to_bytes(d)), media_type=_DOCX_MIME,
                             headers={"Content-Disposition": f'attachment; filename="DBKP_{activity_id[:8]}.docx"'})


async def _penandatangan_kpb(settings, per_iso=None, kode_satker=""):
    """Penanda tangan Kuasa Pengguna Barang untuk laporan satker-level.

    Ambil KPB aktif dari registry `pejabat` pada tanggal laporan; fallback ke
    setelan laporan (kasatker) bila belum ada (#292). Kembalikan {nama, nip,
    jabatan, sumber}. `kode_satker` (satker user) membatasi kandidat KPB ke
    satker penerbit (+ era-lama tanpa kode); kosong = semua (perilaku lama).
    """
    from pejabat_utils import penandatangan_kpb
    pejabat_list = await db.pejabat.find(
        _q_pejabat_satker(kode_satker), {"_id": 0}).to_list(2000)
    return penandatangan_kpb(settings, pejabat_list, per_iso)


def _header_kpb(ttd, label="Kuasa Pengguna Barang"):
    """Baris jabatan penanda tangan KPB dengan awalan 'Plt./Plh.' bila KPB
    dijabat pelaksana tugas/harian (rangkap jabatan). Selalu berakhiran koma
    (konvensi blok tanda tangan). Tanpa jenis pelaksana → label apa adanya."""
    from pejabat_utils import prefiks_pelaksana
    return f"{prefiks_pelaksana((ttd or {}).get('jenis_pelaksana'))}{label},"


@reports_router.get("/pembukuan/posisi-bmn-pdf")
@limiter.limit("6/minute")
async def generate_posisi_bmn_pdf(request: Request, _user: dict = Depends(require_user_or_query_token)):
    """Laporan Posisi BMN di Neraca — komponen LBKP (pustaka §2.3).

    Rekap SELURUH aset satker (lintas kegiatan) per golongan dengan
    pemilahan intra/ekstrakomptabel (ambang PMK 181) + baris Persediaan
    (aset lancar, nilai FIFO per layer). Posisi lengkap (KDP, ATB,
    penyusutan) menyusul sesuai masterplan.
    """
    from reportlab.platypus import Table, Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm
    from kodefikasi_utils import GOLONGAN_DEFAULTS
    from pembukuan_utils import build_dbkp_rows, posisi_neraca
    from persediaan_utils import nilai_persediaan_dari_batches

    settings = await db.report_settings.find_one({"type": "global"}, {"_id": 0}) or {}
    # Posisi BMN di Neraca: hanya aset yang MASIH dimiliki — aset ber-SK
    # penghapusan (#234) dikecualikan agar nilai neraca tidak lebih saji (§5A).
    assets = await baca_laporan_lengkap(db.assets.find(
        await filter_aset_pembukuan(_user, active_asset_filter()),
        {"_id": 0, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
         "purchase_price": 1, "purchase_date": 1, "condition": 1,
         "inventory_status": 1, "jumlah_bast": 1, "nilai_wajar_terakhir": 1, "revaluasi": 1,
         "penghentian": 1,
         "masa_manfaat_tambah_tahun": 1,
         "masa_manfaat_override_semester": 1},
    ), 500000, "Data aset laporan")

    uraian_map = {k: u for k, u in GOLONGAN_DEFAULTS}
    async for k in db.kodefikasi.find({"level": 1}, {"_id": 0, "kode": 1, "uraian": 1}):
        if k.get("uraian"):
            uraian_map[k["kode"]] = k["uraian"]

    amb = await ambang_kapitalisasi()
    rows, total_aset = build_dbkp_rows(assets, uraian_map, ambang=amb)
    p_jumlah, p_nilai = 0, 0.0
    async for it in db.persediaan.find(
            scope_query_field_satker(_user), {"_id": 0, "batches": 1}):
        p_jumlah += 1
        p_nilai += nilai_persediaan_dari_batches(it.get("batches"))
    posisi = posisi_neraca(rows, total_aset, p_jumlah, p_nilai)

    # Nilai buku (penyusutan garis lurus PMK 65/2017) — neraca pemerintah wajib
    # menyajikan nilai buku; tautkan mesin `rekap_penyusutan` (teruji unit, #284)
    # ke Posisi BMN sebagai blok ikhtisar terpisah. Tidak dipaksa jadi satu angka
    # dengan tabel intra/ekstra (cakupan berbeda: rekap tak memilah ambang & hanya
    # meliputi aset ber-referensi masa manfaat) agar tidak salah saji — telaah &
    # lingkupnya dijelaskan eksplisit di catatan blok. Angka final via SAKTI.
    from penilaian_utils import MASA_MANFAAT_DEFAULT, rekap_penyusutan
    peta_susut = dict(MASA_MANFAAT_DEFAULT)
    async for m in db.masa_manfaat.find({}, {"_id": 0, "kode": 1, "tahun": 1}):
        peta_susut[m["kode"]] = int(m["tahun"])
    diusulkan_ids = set()
    async for u in db.usulan_penghapusan.find(
            scope_query_field_satker(_user, {"status": {"$ne": "ditolak"}}),
            {"_id": 0, "asset_id": 1}):
        if u.get("asset_id"):
            diusulkan_ids.add(u["asset_id"])

    # Akun neraca per golongan (BAS #300): default riset ditimpa entri satker.
    from akun_bas_utils import AKUN_NERACA_DEFAULT, akun_untuk_golongan
    peta_akun = {g: dict(v) for g, v in AKUN_NERACA_DEFAULT.items()}
    async for m in db.akun_bas.find({}, {"_id": 0}):
        peta_akun[m["golongan"]] = {"akun": m.get("akun", ""), "uraian": m.get("uraian", "")}

    def _akun(g):
        return (akun_untuk_golongan(g, peta_akun) or {}).get("akun") or "-"

    def fmt_rp(val):
        try: return f"{int(val):,}".replace(",", ".")
        except (ValueError, TypeError, OverflowError): return "0"

    today_iso = datetime.now(timezone.utc).date().isoformat()
    susut = rekap_penyusutan(assets, today_iso, peta=peta_susut,
                             uraian_golongan=uraian_map, diusulkan_ids=diusulkan_ids)
    buffer = io.BytesIO()
    doc = _std_doc(buffer, landscape_mode=True)
    st = _get_report_styles()
    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))
    elements.extend(_title_block("LAPORAN POSISI BARANG MILIK NEGARA DI NERACA",
                                 subjudul=f"Posisi per {_fmt_tanggal_id(today_iso)}"))
    elements.append(Paragraph(
        f"Seluruh aset satker lintas kegiatan ({posisi['total_aset']['jumlah_total']} NUP aset tetap"
        f" + {posisi['persediaan']['jumlah']} jenis persediaan) · nilai perolehan bruto + ikhtisar nilai buku",
        st['Meta']))
    elements.append(Spacer(1, 4*rl_mm))

    headers = ["Gol.", "Akun\nNeraca", "Uraian",
               "Jml\nIntra", "Nilai Intra\n(Rp)",
               "Jml\nEkstra", "Nilai Ekstra\n(Rp)",
               "Jml\nTotal", "Nilai Total\n(Rp)"]
    table_data = [[Paragraph(h.replace("\n", "<br/>"), st['TableHeader']) for h in headers]]
    for r in posisi["aset"]:
        table_data.append([
            Paragraph(r["golongan"], st['CellCenter']),
            Paragraph(_akun(r["golongan"]), st['CellCenter']),
            Paragraph(r["uraian"], st['Cell']),
            Paragraph(str(r["jumlah_intra"]), st['CellCenter']),
            Paragraph(fmt_rp(r["nilai_intra"]), st['CellRight']),
            Paragraph(str(r["jumlah_ekstra"]), st['CellCenter']),
            Paragraph(fmt_rp(r["nilai_ekstra"]), st['CellRight']),
            Paragraph(str(r["jumlah_total"]), st['CellCenter']),
            Paragraph(fmt_rp(r["nilai_total"]), st['CellRight']),
        ])
    p = posisi["persediaan"]
    table_data.append([
        Paragraph("1", st['CellCenter']),
        Paragraph(_akun("1"), st['CellCenter']),
        Paragraph("Persediaan (aset lancar — nilai FIFO per layer)", st['Cell']),
        Paragraph(str(p["jumlah"]), st['CellCenter']),
        Paragraph(fmt_rp(p["nilai"]), st['CellRight']),
        Paragraph("0", st['CellCenter']),
        Paragraph("0", st['CellRight']),
        Paragraph(str(p["jumlah"]), st['CellCenter']),
        Paragraph(fmt_rp(p["nilai"]), st['CellRight']),
    ])
    g = posisi["total"]
    table_data.append([
        Paragraph("", st['CellCenter']),
        Paragraph("", st['CellCenter']),
        Paragraph("<b>TOTAL POSISI BMN</b>", st['Cell']),
        Paragraph(f"<b>{g['jumlah_intra']}</b>", st['CellCenter']),
        Paragraph(f"<b>{fmt_rp(g['nilai_intra'])}</b>", st['CellRight']),
        Paragraph(f"<b>{g['jumlah_ekstra']}</b>", st['CellCenter']),
        Paragraph(f"<b>{fmt_rp(g['nilai_ekstra'])}</b>", st['CellRight']),
        Paragraph(f"<b>{g['jumlah_total']}</b>", st['CellCenter']),
        Paragraph(f"<b>{fmt_rp(g['nilai_total'])}</b>", st['CellRight']),
    ])
    table = Table(table_data,
                  colWidths=_fit_col_widths([32, 54, 150, 58, 94, 58, 94, 58, 94], doc.width),
                  repeatRows=1)
    table.setStyle(_std_table_style(zebra=True, total_row=True))
    elements.append(table)

    # Ikhtisar NILAI BUKU (penyusutan garis lurus PMK 65/2017) — integrasi
    # Penilaian → Neraca. Blok terpisah dengan lingkup jujur: hanya aset ber-
    # referensi masa manfaat yang disusutkan; tanah/KDP/aset tetap lainnya &
    # aset tanpa referensi tetap tersaji nilai perolehan penuh (akumulasi 0).
    ts = susut["total"]
    elements.append(Spacer(1, 5*rl_mm))
    elements.append(Paragraph(
        "IKHTISAR NILAI BUKU (Penyusutan Garis Lurus PMK 65/PMK.06/2017)",
        st['Heading']))
    elements.append(Spacer(1, 2*rl_mm))
    buku_rows = [
        [Paragraph("Uraian", st['TableHeader']),
         Paragraph("Nilai (Rp)", st['TableHeader'])],
        [Paragraph(f"Nilai perolehan aset tersusutkan ({ts['jumlah']} aset)", st['Cell']),
         Paragraph(fmt_rp(ts["nilai_perolehan"]), st['CellRight'])],
        [Paragraph("Akumulasi penyusutan s.d. tanggal posisi", st['Cell']),
         Paragraph(f"({fmt_rp(ts['akumulasi'])})", st['CellRight'])],
        [Paragraph("<b>Nilai buku aset tersusutkan</b>", st['Cell']),
         Paragraph(f"<b>{fmt_rp(ts['nilai_buku'])}</b>", st['CellRight'])],
    ]
    buku_table = Table(buku_rows,
                       colWidths=_fit_col_widths([360, 160], doc.width),
                       repeatRows=1)
    buku_table.setStyle(_std_table_style(zebra=True, total_row=True))
    elements.append(buku_table)
    n_henti = len(susut["henti"])
    n_tanpa = len(susut["tanpa_referensi"])
    n_tidak = sum(susut["tidak"].values())
    elements.append(Spacer(1, 2*rl_mm))
    elements.append(Paragraph(
        f"Telaah lingkup penyusutan: {susut['jumlah_habis']} aset habis masa manfaat "
        f"(nilai buku 0, tetap tersaji) · {n_henti} aset henti-susut (rusak berat/hilang "
        f"yang telah diusulkan penghapusan) · {n_tanpa} aset tanpa referensi masa manfaat "
        f"(tidak ditebak — tersaji nilai perolehan penuh) · {n_tidak} aset kelompok tidak "
        "disusutkan (tanah/KDP/aset tetap lainnya, tersaji nilai perolehan penuh). Rincian "
        "penyusutan per golongan tersedia pada Laporan Penyusutan BMN. Angka final "
        "penyusunan Neraca divalidasi melalui SAKTI.", st['Meta']))

    ambang_pm = fmt_rp(amb.get("3", 0))
    ambang_gb = fmt_rp(amb.get("4", 0))
    elements.append(Spacer(1, 3*rl_mm))
    elements.append(Paragraph(
        "Catatan: hanya barang intrakomptabel yang tersaji di neraca; pemilahan mengikuti nilai satuan "
        f"minimum kapitalisasi PMK 181/PMK.06/2016 (Peralatan dan Mesin ≥ Rp{ambang_pm}; Gedung dan "
        f"Bangunan ≥ Rp{ambang_gb}; golongan lain tanpa ambang). Jumlah persediaan dihitung per jenis "
        "barang; nilai buku setelah penyusutan tersaji pada Ikhtisar di atas (komponen KDP & ATB "
        "menyusul bertahap). Kolom Akun Neraca = akun "
        "representatif per golongan (referensi BAS); akun per sub-kelompok dapat berbeda — "
        "verifikasi Lampiran BAS.", st['Meta']))

    elements.append(Spacer(1, 12*rl_mm))
    ttd = await _penandatangan_kpb(settings, today_iso, kode_satker_user(_user))
    elements.extend(_signature_block([
        {'pre': [_tempat_tanggal_laporan(settings, today_iso)],
         'header': _header_kpb(ttd),
         'nama': ttd["nama"],
         'after': await _baris_nip_ttd(ttd['nip'])},
    ], doc.width))

    footer = _page_footer_factory("Laporan Posisi BMN di Neraca")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)
    return StreamingResponse(buffer, media_type="application/pdf",
                             headers={"Content-Disposition": 'attachment; filename="Posisi_BMN_Neraca.pdf"'})


@reports_router.get("/pembukuan/dbr-pdf")
@limiter.limit("6/minute")
async def generate_dbr_pdf(request: Request, _user: dict = Depends(require_user_or_query_token)):
    """Daftar Barang Ruangan (DBR) — BMN dikelompokkan per ruangan (PMK 181/2016).

    Ruangan diturunkan dari data aset yang ADA: pengguna melekat ke Ruangan
    (nama di `user`) atau lokasi teks bebas; aset tanpa lokasi tetap tampil di
    bagian "(lokasi belum dicatat)" agar tak hilang. Tanda tangan KPB aktif.
    """
    from reportlab.platypus import Table, Paragraph, Spacer, KeepTogether
    from reportlab.lib.units import mm as rl_mm
    from ruangan_utils import kelompok_dbr
    from pembukuan_utils import parse_harga

    settings = await db.report_settings.find_one({"type": "global"}, {"_id": 0}) or {}
    assets = await baca_laporan_lengkap(db.assets.find(
        await filter_aset_pembukuan(_user, active_asset_filter()),
        {"_id": 0, "asset_code": 1, "NUP": 1, "asset_name": 1, "condition": 1,
         "purchase_price": 1, "location": 1, "operasional_jenis": 1, "user": 1},
    ), 500000, "Data aset laporan")
    rows = kelompok_dbr(assets)

    def fmt_rp(val):
        try: return f"{int(val):,}".replace(",", ".")
        except (ValueError, TypeError, OverflowError): return "0"

    today_iso = datetime.now(timezone.utc).date().isoformat()
    buffer = io.BytesIO()
    doc = _std_doc(buffer)
    st = _get_report_styles()
    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))
    elements.extend(_title_block("DAFTAR BARANG RUANGAN (DBR)",
                                 subjudul=f"Posisi per {_fmt_tanggal_id(today_iso)}"))
    total_jumlah = sum(r["jumlah"] for r in rows)
    total_nilai = sum(r["nilai"] for r in rows)
    elements.append(Paragraph(
        f"{len(rows)} ruangan · {total_jumlah} unit BMN · nilai perolehan "
        f"Rp{fmt_rp(total_nilai)} (lokasi dari data aset; belum tertaut master ruangan)",
        st['Meta']))
    elements.append(Spacer(1, 4*rl_mm))

    if not rows:
        elements.append(Paragraph("Belum ada aset untuk didaftar.", st['Meta']))
    for r in rows:
        head = Paragraph(
            f"<b>{r['ruangan']}</b> — {r['jumlah']} unit · Rp{fmt_rp(r['nilai'])}",
            st['Meta'])
        headers = ["No.", "Kode Barang", "NUP", "Nama Barang", "Kondisi", "Nilai (Rp)"]
        td = [[Paragraph(h, st['TableHeader']) for h in headers]]
        for i, a in enumerate(r["aset"], 1):
            td.append([
                Paragraph(str(i), st['CellCenter']),
                Paragraph(str(a.get("asset_code") or "-"), st['CellCenter']),
                Paragraph(str(a.get("NUP") or "-"), st['CellCenter']),
                Paragraph(str(a.get("asset_name") or "-"), st['Cell']),
                Paragraph(str(a.get("condition") or "-"), st['CellCenter']),
                Paragraph(fmt_rp(parse_harga(a.get("purchase_price"))), st['CellRight']),
            ])
        table = Table(td, colWidths=_fit_col_widths([26, 92, 34, 190, 66, 92], doc.width),
                      repeatRows=1)
        table.setStyle(_std_table_style(zebra=True))
        elements.append(KeepTogether([head, Spacer(1, 1.5*rl_mm), table]))
        elements.append(Spacer(1, 4*rl_mm))

    elements.append(Spacer(1, 10*rl_mm))
    ttd = await _penandatangan_kpb(settings, today_iso, kode_satker_user(_user))
    elements.extend(_signature_block([
        {'pre': [_tempat_tanggal_laporan(settings, today_iso)],
         'header': _header_kpb(ttd),
         'nama': ttd["nama"],
         'after': await _baris_nip_ttd(ttd['nip'])},
    ], doc.width))
    footer = _page_footer_factory("Daftar Barang Ruangan (DBR)")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)
    return StreamingResponse(buffer, media_type="application/pdf",
                             headers={"Content-Disposition": 'attachment; filename="Daftar_Barang_Ruangan.pdf"'})


@reports_router.get("/pembukuan/kir-pdf")
@limiter.limit("6/minute")
async def generate_kir_pdf(request: Request, _user: dict = Depends(require_user_or_query_token)):
    """Kartu Inventaris Ruangan (KIR) — satu kartu per ruangan (PMK 181/2016).

    Aset dikelompokkan per ruangan (dari data aset, seperti DBR); tiap kartu
    menautkan **Penanggung Jawab Ruangan** dari master ruangan (#294) bila
    namanya cocok, dan ditandatangani PJ Ruangan + KPB. Satu ruangan per halaman.
    """
    from reportlab.platypus import Table, Paragraph, Spacer, PageBreak
    from reportlab.lib.units import mm as rl_mm
    from ruangan_utils import kelompok_dbr, cocok_ruangan_master
    from pembukuan_utils import parse_harga

    settings = await db.report_settings.find_one({"type": "global"}, {"_id": 0}) or {}
    assets = await baca_laporan_lengkap(db.assets.find(
        await filter_aset_pembukuan(_user, active_asset_filter()),
        {"_id": 0, "asset_code": 1, "NUP": 1, "asset_name": 1, "condition": 1,
         "purchase_price": 1, "location": 1, "operasional_jenis": 1, "user": 1},
    ), 500000, "Data aset laporan")
    # ISOLASI SATKER: master ruangan WAJIB ter-scope. Tanpa ini `master` memuat
    # ruangan SELURUH satker, lalu `cocok_ruangan_master` di bawah mencocokkan
    # berdasarkan NAMA ruangan — sehingga nama Penanggung Jawab Ruangan milik
    # satker lain (yang kebetulan menamai ruangannya sama, mis. "Ruang Rapat")
    # ikut tercetak di KIR satker ini. Kueri aset di atas sudah ter-scope lewat
    # `scope_query_aset`; baris inilah satu-satunya yang terlewat.
    master = await baca_laporan_lengkap(db.ruangan.find(
        scope_query_field_satker(_user), {"_id": 0}), 5000, "Data ruangan laporan")
    rows = kelompok_dbr(assets)

    def fmt_rp(val):
        try: return f"{int(val):,}".replace(",", ".")
        except (ValueError, TypeError, OverflowError): return "0"

    today_iso = datetime.now(timezone.utc).date().isoformat()
    ttd_kpb = await _penandatangan_kpb(settings, today_iso, kode_satker_user(_user))
    buffer = io.BytesIO()
    doc = _std_doc(buffer)
    st = _get_report_styles()
    elements = []
    if not rows:
        elements.extend(_kop_surat_flowables(settings, doc.width))
        elements.extend(_title_block("KARTU INVENTARIS RUANGAN (KIR)"))
        elements.append(Paragraph("Belum ada aset untuk didaftar.", st['Meta']))
    for idx, r in enumerate(rows):
        m = cocok_ruangan_master(r["ruangan"], master)
        elements.extend(_kop_surat_flowables(settings, doc.width))
        elements.extend(_title_block("KARTU INVENTARIS RUANGAN (KIR)",
                                     subjudul=f"Ruangan: {r['ruangan']}"))
        meta_txt = f"{r['jumlah']} unit BMN · nilai perolehan Rp{fmt_rp(r['nilai'])}"
        if m:
            det = " · ".join(x for x in [m.get("gedung"),
                                         f"Lt. {m.get('lantai')}" if m.get("lantai") else ""] if x)
            meta_txt += f" · {det}" if det else ""
            meta_txt += f" · Penanggung Jawab: {m.get('penanggung_jawab_nama') or '-'}"
        else:
            meta_txt += " · (ruangan belum tertaut master)"
        elements.append(Paragraph(meta_txt, st['Meta']))
        elements.append(Spacer(1, 3*rl_mm))

        headers = ["No.", "Kode Barang", "NUP", "Nama Barang", "Kondisi", "Nilai (Rp)"]
        td = [[Paragraph(h, st['TableHeader']) for h in headers]]
        for i, a in enumerate(r["aset"], 1):
            td.append([
                Paragraph(str(i), st['CellCenter']),
                Paragraph(str(a.get("asset_code") or "-"), st['CellCenter']),
                Paragraph(str(a.get("NUP") or "-"), st['CellCenter']),
                Paragraph(str(a.get("asset_name") or "-"), st['Cell']),
                Paragraph(str(a.get("condition") or "-"), st['CellCenter']),
                Paragraph(fmt_rp(parse_harga(a.get("purchase_price"))), st['CellRight']),
            ])
        table = Table(td, colWidths=_fit_col_widths([26, 92, 34, 190, 66, 92], doc.width),
                      repeatRows=1)
        table.setStyle(_std_table_style(zebra=True))
        elements.append(table)

        elements.append(Spacer(1, 10*rl_mm))
        elements.extend(_signature_block([
            {'header': 'Penanggung Jawab Ruangan,',
             'nama': (m.get("penanggung_jawab_nama") if m else "") or "-",
             'after': ['']},
            {'pre': [_tempat_tanggal_laporan(settings)],
             'header': _header_kpb(ttd_kpb),
             'nama': ttd_kpb["nama"],
             'after': await _baris_nip_ttd(ttd_kpb['nip'])},
        ], doc.width))
        if idx < len(rows) - 1:
            elements.append(PageBreak())

    footer = _page_footer_factory("Kartu Inventaris Ruangan (KIR)")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)
    return StreamingResponse(buffer, media_type="application/pdf",
                             headers={"Content-Disposition": 'attachment; filename="Kartu_Inventaris_Ruangan.pdf"'})


@reports_router.get("/penilaian/penyusutan-pdf")
@limiter.limit("6/minute")
async def generate_penyusutan_pdf(
    request: Request,
    per_tanggal: str = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
    _user: dict = Depends(require_user_or_query_token),
):
    """Laporan Penyusutan BMN per golongan (PMK 65/2017) — harapan auditor
    (pustaka §5: "LBKP memuat Laporan Penyusutan per golongan").

    Garis lurus semesteran tanpa residu; aset yang sudah direvaluasi final
    disusutkan atas nilai revaluasi dengan masa manfaat reset penuh (#284).
    Aset yang tak bisa dihitung (henti-susut / tanpa referensi masa manfaat)
    TIDAK ikut angka melainkan diringkas jumlahnya (kejujuran data).
    """
    from reportlab.platypus import Table, Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm
    from kodefikasi_utils import GOLONGAN_DEFAULTS
    from penilaian_utils import MASA_MANFAAT_DEFAULT, rekap_penyusutan

    if not per_tanggal:
        per_tanggal = datetime.now(timezone.utc).date().isoformat()
    settings = await db.report_settings.find_one({"type": "global"}, {"_id": 0}) or {}

    peta = dict(MASA_MANFAAT_DEFAULT)
    async for m in db.masa_manfaat.find({}, {"_id": 0, "kode": 1, "tahun": 1}):
        peta[m["kode"]] = int(m["tahun"])
    uraian = {k: u for k, u in GOLONGAN_DEFAULTS}
    async for k in db.kodefikasi.find({"level": 1}, {"_id": 0, "kode": 1, "uraian": 1}):
        if k.get("uraian"):
            uraian[k["kode"]] = k["uraian"]

    proj = {"_id": 0, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
            "purchase_price": 1, "purchase_date": 1, "condition": 1,
            "inventory_status": 1, "jumlah_bast": 1, "nilai_wajar_terakhir": 1, "revaluasi": 1,
         "penghentian": 1,
            "masa_manfaat_tambah_tahun": 1,
         "masa_manfaat_override_semester": 1}
    assets = await baca_laporan_lengkap(db.assets.find(await filter_aset_pembukuan(_user, active_asset_filter()), proj), 500000, "Data aset laporan")
    diusulkan_ids = set()
    async for u in db.usulan_penghapusan.find(
            scope_query_field_satker(_user, {"status": {"$ne": "ditolak"}}),
            {"_id": 0, "asset_id": 1}):
        if u.get("asset_id"):
            diusulkan_ids.add(u["asset_id"])
    hasil = rekap_penyusutan(assets, per_tanggal, peta=peta,
                             uraian_golongan=uraian, diusulkan_ids=diusulkan_ids)

    def fmt_rp(val):
        try: return f"{int(val):,}".replace(",", ".")
        except (ValueError, TypeError, OverflowError): return "0"

    buffer = io.BytesIO()
    doc = _std_doc(buffer, landscape_mode=True)
    st = _get_report_styles()
    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))
    elements.extend(_title_block("LAPORAN PENYUSUTAN BARANG MILIK NEGARA",
                                 subjudul=f"Posisi per {_fmt_tanggal_id(per_tanggal)}"))
    tot = hasil["total"]
    elements.append(Paragraph(
        f"Metode garis lurus tanpa residu, semesteran (PMK 65/PMK.06/2017) · "
        f"{tot['jumlah']} aset disusutkan", st['Meta']))
    elements.append(Spacer(1, 4*rl_mm))

    headers = ["Gol.", "Uraian", "Jml\nAset", "Nilai Perolehan\n(Rp)",
               "Akumulasi\nPenyusutan (Rp)", "Nilai Buku\n(Rp)"]
    table_data = [[Paragraph(h.replace("\n", "<br/>"), st['TableHeader']) for h in headers]]
    for r in hasil["per_golongan"]:
        table_data.append([
            Paragraph(r["golongan"], st['CellCenter']),
            Paragraph(r["uraian"], st['Cell']),
            Paragraph(str(r["jumlah"]), st['CellCenter']),
            Paragraph(fmt_rp(r["nilai_perolehan"]), st['CellRight']),
            Paragraph(fmt_rp(r["akumulasi"]), st['CellRight']),
            Paragraph(fmt_rp(r["nilai_buku"]), st['CellRight']),
        ])
    table_data.append([
        Paragraph("", st['CellCenter']),
        Paragraph("<b>TOTAL</b>", st['Cell']),
        Paragraph(f"<b>{tot['jumlah']}</b>", st['CellCenter']),
        Paragraph(f"<b>{fmt_rp(tot['nilai_perolehan'])}</b>", st['CellRight']),
        Paragraph(f"<b>{fmt_rp(tot['akumulasi'])}</b>", st['CellRight']),
        Paragraph(f"<b>{fmt_rp(tot['nilai_buku'])}</b>", st['CellRight']),
    ])
    table = Table(table_data,
                  colWidths=_fit_col_widths([34, 210, 55, 120, 120, 120], doc.width),
                  repeatRows=1)
    table.setStyle(_std_table_style(zebra=True, total_row=True))
    if hasil["per_golongan"]:
        elements.append(table)
    else:
        elements.append(Paragraph(
            "Belum ada aset yang dapat dihitung — lengkapi tanggal perolehan & "
            "referensi masa manfaat kelompok.", st['Meta']))

    # Ringkasan telaah (kejujuran data): aset di luar hitungan penyusutan.
    n_henti = len(hasil["henti"])
    n_tanpa = len(hasil["tanpa_referensi"])
    n_tidak = sum(hasil["tidak"].values())
    elements.append(Spacer(1, 3*rl_mm))
    elements.append(Paragraph(
        f"Ringkasan telaah: {hasil['jumlah_habis']} aset habis masa manfaat "
        f"(nilai buku 0, tetap tersaji) · {n_henti} aset henti-susut (rusak berat/"
        f"hilang yang telah diusulkan penghapusan, direklasifikasi keluar aset "
        f"tetap) · {n_tanpa} aset tanpa referensi masa manfaat (tidak ditebak) · "
        f"{n_tidak} aset kelompok tidak disusutkan (tanah/KDP/aset bersejarah).",
        st['Meta']))
    if hasil.get("jumlah_revaluasi"):
        elements.append(Spacer(1, 1.5*rl_mm))
        elements.append(Paragraph(
            f"Termasuk <b>{hasil['jumlah_revaluasi']}</b> aset yang disusutkan atas "
            "NILAI REVALUASI — masa manfaat di-reset penuh sejak tanggal revaluasi, "
            "akumulasi lama dieliminasi (PMK 118/PMK.06/2017 jo. 57/2018 jo. 107/2019 "
            "+ Buletin Teknis SAP 18).", st['Meta']))
    elements.append(Spacer(1, 1.5*rl_mm))
    elements.append(Paragraph(
        "Masa manfaat per kelompok kodefikasi (KMK 295/KM.6/2019 jo. 266/KM.6/2023); "
        "konvensi semester penuh (aset diperoleh kapan pun dalam semester dibebani satu "
        "semester penuh); posisi memuat semester yang sudah berakhir — posisi tepat pada "
        "30 Jun/31 Des memuat semester yang ditutup hari itu.", st['Meta']))

    elements.append(Spacer(1, 12*rl_mm))
    ttd = await _penandatangan_kpb(settings, per_tanggal, kode_satker_user(_user))
    elements.extend(_signature_block([
        {'pre': [_tempat_tanggal_laporan(settings, per_tanggal)],
         'header': _header_kpb(ttd),
         'nama': ttd["nama"],
         'after': await _baris_nip_ttd(ttd['nip'])},
    ], doc.width))

    footer = _page_footer_factory("Laporan Penyusutan BMN")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)
    return StreamingResponse(buffer, media_type="application/pdf",
                             headers={"Content-Disposition": 'attachment; filename="Laporan_Penyusutan_BMN.pdf"'})


@reports_router.get("/pembukuan/lbkp-pdf")
@limiter.limit("6/minute")
async def generate_lbkp_pdf(
    request: Request,
    tahun: int = Query(..., ge=2000, le=2100),
    semester: int = Query(None, ge=1, le=2),
    _user: dict = Depends(require_user_or_query_token),
):
    """LBKP per golongan — saldo awal + mutasi + saldo akhir (pustaka §2.3).

    Tiga seksi: Intrakomptabel, Ekstrakomptabel, Gabungan. Mutasi tambah
    dari tanggal PEROLEHAN aset (fallback tanggal pencatatan — selaras
    definisi mutasi SIMAN/SAKTI); mutasi kurang dari jejak audit
    penghapusan (nilai terekam sejak #94 — penghapusan lama dihitung
    jumlahnya, nilai 0, dan diungkap di catatan). Tidak pernah memuat
    data dummy: keterbatasan data historis dicantumkan eksplisit.
    """
    from pelaporan_utils import kunci_unik_periode
    kode = kode_satker_user(_user)
    periode = await db.periode_pelaporan.find_one(
        {"kunci_unik": kunci_unik_periode(tahun, semester), "kode_satker": kode or {"$in": [None, ""]}},
        {"_id": 0})
    if periode and periode.get("status") == "terkunci":
        arsip_id = periode.get("arsip_lbkp")
        if arsip_id:
            arsip = await db.arsip_lbkp.find_one({"id": arsip_id, "periode_id": periode["id"]})
            if not arsip:
                raise HTTPException(status_code=503, detail="Arsip LBKP final belum dapat dibaca")
            pdf = base64.b64decode(arsip["pdf"], validate=True)
        else:
            # Periode lama belum menyimpan salinan. Bekukan cetakan pertama secara atomik.
            pdf = await bangun_lbkp(tahun, semester, _user, periode)
            arsip_id = f"{periode['id']}:{periode.get('tanggal_kunci', '')}"
            arsip = await db.arsip_lbkp.find_one_and_update(
                {"_id": arsip_id}, {"$setOnInsert": {"id": arsip_id, "pdf": base64.b64encode(pdf).decode("ascii"), "periode_id": periode["id"]}},
                upsert=True, return_document=True)
            await db.periode_pelaporan.update_one(
                {"id": periode["id"], "status": "terkunci", "tanggal_kunci": periode.get("tanggal_kunci")},
                {"$set": {"arsip_lbkp": arsip_id},
                 "$addToSet": {"riwayat": {"aksi": "arsip_cetak_lama", "arsip_lbkp": arsip_id}}})
            pdf = base64.b64decode(arsip["pdf"], validate=True)
    else:
        pdf = await bangun_lbkp(tahun, semester, _user, periode)
    suffix = f"_S{semester}" if semester else ""
    return StreamingResponse(io.BytesIO(pdf), media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="LBKP_{tahun}{suffix}.pdf"'})


async def bangun_lbkp(tahun, semester, _user, periode_rec):
    from reportlab.platypus import Table, Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm
    from kodefikasi_utils import GOLONGAN_DEFAULTS
    from pelaporan_utils import penanda_final
    from pembukuan_utils import build_lbkp_rows, parse_harga, tombstones_penghapusan
    from pemeliharaan_utils import rentang_periode

    dari, sampai, label_periode = rentang_periode(tahun, semester)
    sufiks_final = penanda_final(periode_rec)
    settings = await db.report_settings.find_one({"type": "global"}, {"_id": 0}) or {}
    # ISOLASI SATKER (REVIEW-9 R9): filter_aset_perhitungan TIDAK men-scope
    # satker (docstring-nya: dipanggil SESUDAH scoping). Query kosong = saldo
    # & mutasi SELURUH satker masuk laporan resmi milik satu satker.
    assets = await baca_laporan_lengkap(db.assets.find(
        await filter_aset_pembukuan(_user),
        {"_id": 0, "asset_code": 1, "purchase_price": 1, "jumlah_bast": 1, "purchase_date": 1,
         "created_at": 1, "dihapus": 1, "penghapusan": 1, "penghentian": 1},
    ), 500000, "Data aset laporan")
    tombstones = []
    # ISOLASI SATKER (REVIEW-9 R10). Tombstone = aset yang DIHAPUS KERAS; ia
    # masuk laporan sebagai "mutasi kurang" TERPISAH dari query assets di atas.
    # Karena assets kini ter-scope tetapi tombstone tidak, laporan jadi TIMPANG:
    # saldo awal/tambah milik satker sendiri, mutasi kurang milik SEMUA satker →
    # saldo akhir bisa MINUS, dan cacah/nilai penghapusan satker lain bocor.
    from routes.audit import _batas_activity_satker
    _tq, _kosong = await _batas_activity_satker(_user, "")
    # activity_id kosong → _kosong selalu False; filter mustahil dipakai sebagai
    # jaring pengaman bila kontrak helper berubah (fail-closed, bukan fail-open).
    _q_tomb = {"action": "delete"} if not _kosong else {"_id": {"$in": []}}
    if not _kosong:
        _q_tomb.update(_tq)
    async for t in db.audit_logs.find(
            _q_tomb,
            {"_id": 0, "asset_code": 1, "timestamp": 1, "changes": 1}):
        nilai = 0.0
        for c in t.get("changes") or []:
            if c.get("field") == "purchase_price":
                nilai = parse_harga(c.get("from"))
                break
        tombstones.append({"asset_code": t.get("asset_code"),
                           "timestamp": t.get("timestamp"), "nilai": nilai})
    # Penghapusan via SK (proyeksi master #234, dihapus=True) → mutasi KURANG di
    # periode SK terbit, melengkapi tombstone hard-delete audit di atas (§5A).
    amb = await ambang_kapitalisasi()
    tombstones += tombstones_penghapusan(assets, ambang=amb)

    uraian_map = {k: u for k, u in GOLONGAN_DEFAULTS}
    async for k in db.kodefikasi.find({"level": 1}, {"_id": 0, "kode": 1, "uraian": 1}):
        if k.get("uraian"):
            uraian_map[k["kode"]] = k["uraian"]

    per_kelas, n_tanpa_nilai = build_lbkp_rows(assets, tombstones, dari, sampai, uraian_map, ambang=amb)
    if not per_kelas["gabungan"][0] and not sufiks_final:
        raise HTTPException(status_code=404,
                            detail=f"Belum ada data aset untuk {label_periode}")

    def fmt_rp(val):
        try: return f"{int(val):,}".replace(",", ".")
        except (ValueError, TypeError, OverflowError): return "0"

    buffer = io.BytesIO()
    doc = _std_doc(buffer, landscape_mode=True)
    st = _get_report_styles()
    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))
    elements.extend(_title_block("LAPORAN BARANG KUASA PENGGUNA (LBKP)\nPER GOLONGAN BARANG",
                                 subjudul=label_periode + sufiks_final))
    elements.append(Paragraph(
        f"Periode {_fmt_tanggal_id(dari)} s.d. {_fmt_tanggal_id(sampai)} · saldo akhir = "
        "saldo awal + mutasi tambah − mutasi kurang", st['Meta']))
    elements.append(Spacer(1, 3 * rl_mm))

    headers = ["Gol", "Uraian Golongan",
               "Awal\nJml", "Saldo Awal\n(Rp)",
               "Tambah\nJml", "Mutasi Tambah\n(Rp)",
               "Kurang\nJml", "Mutasi Kurang\n(Rp)",
               "Akhir\nJml", "Saldo Akhir\n(Rp)"]
    col_widths = _fit_col_widths([24, 128, 36, 86, 36, 86, 36, 86, 36, 86], doc.width)
    LABEL_KELAS = [("intra", "I. INTRAKOMPTABEL (tersaji di neraca)"),
                   ("ekstra", "II. EKSTRAKOMPTABEL (di bawah ambang kapitalisasi)"),
                   ("gabungan", "III. GABUNGAN")]
    for kunci, label in LABEL_KELAS:
        rows, total = per_kelas[kunci]
        elements.append(Paragraph(f"<b>{label}</b>", st['Meta']))
        elements.append(Spacer(1, 1.5 * rl_mm))
        table_data = [[Paragraph(h.replace("\n", "<br/>"), st['TableHeader']) for h in headers]]
        for r in rows:
            table_data.append([
                Paragraph(r["golongan"], st['CellCenter']),
                Paragraph(r["uraian"], st['Cell']),
                Paragraph(str(r["jumlah_awal"]), st['CellCenter']),
                Paragraph(fmt_rp(r["nilai_awal"]), st['CellRight']),
                Paragraph(str(r["jumlah_tambah"]), st['CellCenter']),
                Paragraph(fmt_rp(r["nilai_tambah"]), st['CellRight']),
                Paragraph(str(r["jumlah_kurang"]), st['CellCenter']),
                Paragraph(fmt_rp(r["nilai_kurang"]), st['CellRight']),
                Paragraph(str(r["jumlah_akhir"]), st['CellCenter']),
                Paragraph(fmt_rp(r["nilai_akhir"]), st['CellRight']),
            ])
        if not rows:
            table_data.append([Paragraph("—", st['CellCenter'])] +
                              [Paragraph("nihil", st['Cell'])] +
                              [Paragraph("0", st['CellCenter']) for _ in range(8)])
        table_data.append([
            Paragraph("", st['CellCenter']),
            Paragraph("<b>JUMLAH</b>", st['Cell']),
            Paragraph(f"<b>{total['jumlah_awal']}</b>", st['CellCenter']),
            Paragraph(f"<b>{fmt_rp(total['nilai_awal'])}</b>", st['CellRight']),
            Paragraph(f"<b>{total['jumlah_tambah']}</b>", st['CellCenter']),
            Paragraph(f"<b>{fmt_rp(total['nilai_tambah'])}</b>", st['CellRight']),
            Paragraph(f"<b>{total['jumlah_kurang']}</b>", st['CellCenter']),
            Paragraph(f"<b>{fmt_rp(total['nilai_kurang'])}</b>", st['CellRight']),
            Paragraph(f"<b>{total['jumlah_akhir']}</b>", st['CellCenter']),
            Paragraph(f"<b>{fmt_rp(total['nilai_akhir'])}</b>", st['CellRight']),
        ])
        table = Table(table_data, colWidths=col_widths, repeatRows=1)
        table.setStyle(_std_table_style(zebra=True, total_row=True))
        elements.append(table)
        elements.append(Spacer(1, 4 * rl_mm))

    catatan = ("Catatan: mutasi tambah dihitung dari tanggal perolehan aset (bila kosong, "
               "tanggal pencatatan); mutasi kurang dari "
               "jejak audit penghapusan. Aset yang dibuat dan dihapus sebelum awal periode tidak "
               "dapat direkonstruksi dari jejak yang ada. Komponen persediaan/KDP/ATB/penyusutan "
               "LBKP menyusul bertahap.")
    if n_tanpa_nilai:
        catatan += (f" Terdapat {n_tanpa_nilai} penghapusan pada periode ini yang nilai "
                    "perolehannya belum terekam (audit lama) — dihitung jumlahnya dengan nilai 0; "
                    "yang kelas intra/ekstra-nya tak dapat dipastikan dicatat pada seksi Gabungan "
                    "saja, sehingga Gabungan dapat berbeda dari penjumlahan seksi I+II.")
    elements.append(Paragraph(catatan, st['Meta']))

    elements.append(Spacer(1, 12 * rl_mm))
    ttd = await _penandatangan_kpb(settings, sampai, kode_satker_user(_user))
    elements.extend(_signature_block([
        {'pre': [_tempat_tanggal_laporan(settings, sampai)],
         'header': _header_kpb(ttd),
         'nama': ttd["nama"],
         'after': await _baris_nip_ttd(ttd['nip'])},
    ], doc.width))
    footer = _page_footer_factory("LBKP per Golongan")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    return buffer.getvalue()


@reports_router.get("/pembukuan/lkb-pdf")
@limiter.limit("6/minute")
async def generate_lkb_pdf(request: Request, _user: dict = Depends(require_user_or_query_token)):
    """Laporan Kondisi Barang — lampiran LBKP tahunan (pustaka §2.3b).

    Mengikuti format LKBT-PKPB1: rincian per NUP (kode, nama, NUP,
    kuantitas, kondisi, harga perolehan) dikelompokkan per golongan +
    ringkasan B/RR/RB per golongan. Kolom Satuan belum dicatat AMAN dan
    tidak difabrikasi; kondisi kosong tampil "(belum dicatat)".
    """
    from reportlab.platypus import Table, Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm
    from kodefikasi_utils import GOLONGAN_DEFAULTS
    from pembukuan_utils import KONDISI_LKB, build_lkb_rows, parse_harga

    settings = await db.report_settings.find_one({"type": "global"}, {"_id": 0}) or {}
    # LKB = laporan posisi/snapshot kondisi — aset ber-SK penghapusan (soft-delete
    # dihapus=True) TIDAK ikut, selaras DBKP/Posisi Neraca/penyusutan/rekonsiliasi
    # (temuan review: tanpa filter ini LKB lebih saji & tak pernah rekon).
    assets = await baca_laporan_lengkap(db.assets.find(
        await filter_aset_pembukuan(_user, active_asset_filter()),
        {"_id": 0, "asset_code": 1, "NUP": 1, "asset_name": 1,
         "condition": 1, "purchase_price": 1},
    ), 500000, "Data aset laporan")
    if not assets:
        raise HTTPException(status_code=404, detail="Belum ada data aset")

    uraian_map = {k: u for k, u in GOLONGAN_DEFAULTS}
    async for k in db.kodefikasi.find({"level": 1}, {"_id": 0, "kode": 1, "uraian": 1}):
        if k.get("uraian"):
            uraian_map[k["kode"]] = k["uraian"]
    rekap_rows, rekap_total = build_lkb_rows(assets, uraian_map)

    def fmt_rp(val):
        try: return f"{int(val):,}".replace(",", ".")
        except (ValueError, TypeError, OverflowError): return "0"

    today_iso = datetime.now(timezone.utc).date().isoformat()
    _BULAN_ID = ["", "Januari", "Februari", "Maret", "April", "Mei", "Juni",
                 "Juli", "Agustus", "September", "Oktober", "November", "Desember"]
    per_label = f"{_BULAN_ID[int(today_iso[5:7])]} {today_iso[:4]}".upper()

    buffer = io.BytesIO()
    doc = _std_doc(buffer, landscape_mode=True)
    st = _get_report_styles()
    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))
    elements.extend(_title_block(
        f"LAPORAN KONDISI BARANG\nPER {per_label} — SEMUA KONDISI",
        subjudul="Lampiran LBKP Tahunan (PMK 181/PMK.06/2016)"))
    elements.append(Paragraph(
        "Ringkasan kondisi per golongan (kuantitas per kategori resmi "
        "Baik / Rusak Ringan / Rusak Berat):", st['Meta']))
    elements.append(Spacer(1, 1.5 * rl_mm))

    headers = ["Gol", "Uraian Golongan", "Baik", "Rusak\nRingan",
               "Rusak\nBerat", "Belum\nDicatat", "Jumlah", "Nilai Perolehan (Rp)"]
    table_data = [[Paragraph(h.replace("\n", "<br/>"), st['TableHeader']) for h in headers]]
    for r in rekap_rows:
        table_data.append([
            Paragraph(r["golongan"], st['CellCenter']),
            Paragraph(r["uraian"], st['Cell']),
            Paragraph(str(r["baik"]), st['CellCenter']),
            Paragraph(str(r["rusak_ringan"]), st['CellCenter']),
            Paragraph(str(r["rusak_berat"]), st['CellCenter']),
            Paragraph(str(r["belum"]), st['CellCenter']),
            Paragraph(str(r["jumlah"]), st['CellCenter']),
            Paragraph(fmt_rp(r["nilai"]), st['CellRight']),
        ])
    table_data.append([
        Paragraph("", st['CellCenter']),
        Paragraph("<b>JUMLAH</b>", st['Cell']),
        Paragraph(f"<b>{rekap_total['baik']}</b>", st['CellCenter']),
        Paragraph(f"<b>{rekap_total['rusak_ringan']}</b>", st['CellCenter']),
        Paragraph(f"<b>{rekap_total['rusak_berat']}</b>", st['CellCenter']),
        Paragraph(f"<b>{rekap_total['belum']}</b>", st['CellCenter']),
        Paragraph(f"<b>{rekap_total['jumlah']}</b>", st['CellCenter']),
        Paragraph(f"<b>{fmt_rp(rekap_total['nilai'])}</b>", st['CellRight']),
    ])
    table = Table(table_data,
                  colWidths=_fit_col_widths([28, 210, 54, 54, 54, 54, 54, 120], doc.width),
                  repeatRows=1)
    table.setStyle(_std_table_style(zebra=True, total_row=True))
    elements.append(table)
    elements.append(Spacer(1, 5 * rl_mm))

    # Rincian per NUP, dikelompokkan per golongan (format LKBT-PKPB1)
    per_gol = {}
    for a in assets:
        gol = str(a.get("asset_code") or "").strip()[:1]
        per_gol.setdefault(gol if gol.isdigit() else "?", []).append(a)
    headers = ["Kode Barang", "Nama Barang", "NUP", "Kuantitas",
               "Kondisi", "Harga Perolehan (Rp)"]
    for gol in sorted(per_gol, key=lambda g: (g == "?", g)):
        uraian = uraian_map.get(gol) or (
            "Tanpa Golongan (kode belum rapi)" if gol == "?" else f"Golongan {gol}")
        rincian = sorted(per_gol[gol],
                         key=lambda a: (str(a.get("asset_code") or ""),
                                        str(a.get("NUP") or "")))
        elements.append(Paragraph(f"<b>Golongan {gol} — {uraian}</b> · {len(rincian)} NUP",
                                  st['Meta']))
        elements.append(Spacer(1, 1.5 * rl_mm))
        table_data = [[Paragraph(h, st['TableHeader']) for h in headers]]
        for a in rincian:
            kondisi = str(a.get("condition") or "").strip()
            if kondisi not in KONDISI_LKB:
                kondisi = "(belum dicatat)"
            table_data.append([
                Paragraph(str(a.get("asset_code") or "-"), st['CellCenter']),
                Paragraph(str(a.get("asset_name") or "-"), st['Cell']),
                Paragraph(str(a.get("NUP") or "-"), st['CellCenter']),
                Paragraph("1", st['CellCenter']),
                Paragraph(kondisi, st['CellCenter']),
                Paragraph(fmt_rp(parse_harga(a.get("purchase_price"))),
                          st['CellRight']),
            ])
        table = Table(table_data,
                      colWidths=_fit_col_widths([96, 250, 44, 56, 90, 110], doc.width),
                      repeatRows=1)
        table.setStyle(_std_table_style(zebra=True))
        elements.append(table)
        elements.append(Spacer(1, 4 * rl_mm))

    elements.append(Paragraph(
        "Catatan: kategori kondisi resmi hanya Baik / Rusak Ringan / Rusak "
        "Berat (perubahan kondisi dicatat setelah pengecekan fisik); baris "
        "berkondisi \"(belum dicatat)\" perlu dimutakhirkan pada modul "
        "inventarisasi. Kuantitas per baris = 1 NUP; kolom satuan belum "
        "dicatat pada AMAN. Dokumen resmi LKB (LKBT-PKPB1) tetap dicetak "
        "dari SIMAK-BMN/SAKTI — laporan ini bahan sandingan/kerja.", st['Meta']))
    elements.append(Spacer(1, 10 * rl_mm))
    tgl_ttd_lkb = datetime.now(timezone.utc).date().isoformat()
    ttd = await _penandatangan_kpb(settings, tgl_ttd_lkb, kode_satker_user(_user))
    elements.extend(_signature_block([
        {'pre': [_tempat_tanggal_laporan(settings, tgl_ttd_lkb)],
         'header': 'Penanggung Jawab UAKPB',
         'role': _header_kpb(ttd),
         'nama': ttd["nama"],
         'after': await _baris_nip_ttd(ttd['nip'])},
    ], doc.width))
    footer = _page_footer_factory("Laporan Kondisi Barang (LKB)")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)
    return StreamingResponse(
        buffer, media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="LKB_{today_iso[:7]}.pdf"'})


@reports_router.get("/pembukuan/calbmn-pdf")
@limiter.limit("6/minute")
async def generate_calbmn_pdf(
    request: Request,
    tahun: int = Query(..., ge=2000, le=2100),
    semester: int = Query(None, ge=1, le=2),
    _user: dict = Depends(require_user_or_query_token),
):
    """CaLBMN pra-isi tingkat UAKPB (pustaka §2.3a — struktur I–V).

    Bab I–V terisi dari data register yang ada (LBKP #95, persediaan,
    PSP/pemanfaatan/pemindahtanganan/penghapusan/idle/sengketa, PNBP
    kontribusi #121). AMAN penyiap bahan — dokumen resmi tetap dari
    SAKTI; narasi difinalkan operator. Tanpa data dummy: keterbatasan
    data historis diungkap eksplisit.
    """
    from reportlab.platypus import Table, Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm
    from kodefikasi_utils import GOLONGAN_DEFAULTS
    from pelaporan_utils import kunci_unik_periode, penanda_final
    from pembukuan_utils import (
        build_lbkp_rows, parse_harga, tombstones_penghapusan,
    )
    from pemeliharaan_utils import rentang_periode
    from pengamanan_utils import is_sengketa
    from persediaan_utils import nilai_persediaan_dari_batches

    dari, sampai, label_periode = rentang_periode(tahun, semester)
    # Scope satker (REVIEW-9 R15): periode pelaporan kini per-satker, jadi
    # penanda FINAL pada laporan harus diambil dari periode SATKER INI —
    # bukan periode satker lain yang kebetulan tahun/semesternya sama.
    # Urutkan agar DETERMINISTIK (REVIEW-9 R15b): bila satker punya periode
    # sendiri DAN ada periode era-lama tanpa stempel dengan kunci sama, tanpa
    # sort Mongo boleh mengembalikan salah satunya — penanda "FINAL" pada
    # laporan resmi jadi berubah-ubah. kode_satker terisi menang atas null.
    periode_rec = await db.periode_pelaporan.find_one(
        scope_query_field_satker(
            _user, {"kunci_unik": kunci_unik_periode(tahun, semester)}),
        {"_id": 0}, sort=[("kode_satker", -1)])
    sufiks_final = penanda_final(periode_rec)
    settings = await db.report_settings.find_one({"type": "global"}, {"_id": 0}) or {}
    # ISOLASI SATKER (REVIEW-9 R9) — lihat catatan di LBKP.
    assets = await baca_laporan_lengkap(db.assets.find(
        await filter_aset_pembukuan(_user),
        {"_id": 0, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
             "purchase_price": 1, "purchase_date": 1, "condition": 1,
             "created_at": 1, "inventory_status": 1, "nomor_perkara": 1,
             "pihak_bersengketa": 1, "dihapus": 1, "penghapusan": 1,
             "jumlah_bast": 1, "nilai_wajar_terakhir": 1, "revaluasi": 1,
             "penghentian": 1,
             "masa_manfaat_tambah_tahun": 1,
         "masa_manfaat_override_semester": 1},
    ), 500000, "Data aset laporan")
    tombstones = []
    # ISOLASI SATKER (REVIEW-9 R10). Tombstone = aset yang DIHAPUS KERAS; ia
    # masuk laporan sebagai "mutasi kurang" TERPISAH dari query assets di atas.
    # Karena assets kini ter-scope tetapi tombstone tidak, laporan jadi TIMPANG:
    # saldo awal/tambah milik satker sendiri, mutasi kurang milik SEMUA satker →
    # saldo akhir bisa MINUS, dan cacah/nilai penghapusan satker lain bocor.
    from routes.audit import _batas_activity_satker
    _tq, _kosong = await _batas_activity_satker(_user, "")
    # activity_id kosong → _kosong selalu False; filter mustahil dipakai sebagai
    # jaring pengaman bila kontrak helper berubah (fail-closed, bukan fail-open).
    _q_tomb = {"action": "delete"} if not _kosong else {"_id": {"$in": []}}
    if not _kosong:
        _q_tomb.update(_tq)
    async for t in db.audit_logs.find(
            _q_tomb,
            {"_id": 0, "asset_code": 1, "timestamp": 1, "changes": 1}):
        nilai = 0.0
        for c in t.get("changes") or []:
            if c.get("field") == "purchase_price":
                nilai = parse_harga(c.get("from"))
                break
        tombstones.append({"asset_code": t.get("asset_code"),
                           "timestamp": t.get("timestamp"), "nilai": nilai})
    # Penghapusan via SK (proyeksi master #234, dihapus=True) → mutasi KURANG di
    # periode SK terbit, melengkapi tombstone hard-delete audit di atas (§5A).
    amb = await ambang_kapitalisasi()
    tombstones += tombstones_penghapusan(assets, ambang=amb)

    uraian_map = {k: u for k, u in GOLONGAN_DEFAULTS}
    async for k in db.kodefikasi.find({"level": 1}, {"_id": 0, "kode": 1, "uraian": 1}):
        if k.get("uraian"):
            uraian_map[k["kode"]] = k["uraian"]

    per_kelas, n_tanpa_nilai = build_lbkp_rows(assets, tombstones, dari, sampai, uraian_map, ambang=amb)
    if not per_kelas["gabungan"][0]:
        raise HTTPException(status_code=404,
                            detail=f"Belum ada data aset untuk {label_periode}")

    # ISOLASI SATKER (REVIEW-9 R9): seluruh register pendukung CaLBMN di
    # bawah membawa kode_satker sendiri, jadi di-scope seragam lewat alias
    # ini — tanpa itu angka satker lain masuk CaLBMN milik satu satker.
    def _sqf(q):
        return scope_query_field_satker(_user, q)

    # Persediaan (posisi kini — keterbatasan diungkap di teks)
    p_jumlah, p_nilai = 0, 0.0
    async for it in db.persediaan.find(
            scope_query_field_satker(_user), {"_id": 0, "batches": 1}):
        p_jumlah += 1
        p_nilai += nilai_persediaan_dari_batches(it.get("batches"))

    # Informasi BMN lainnya — hitungan register (kueri ringan)
    psp_aset = set()
    async for s in db.psp.find(_sqf({}), {"_id": 0, "aset.asset_id": 1}):
        for a in s.get("aset") or []:
            if a.get("asset_id"):
                psp_aset.add(a["asset_id"])
    n_pemanfaatan = await db.pemanfaatan.count_documents(_sqf({}))
    pnbp_jumlah, pnbp_nilai = 0, 0.0
    async for p in db.pemanfaatan.find(_sqf({}), {"_id": 0, "kontribusi": 1}):
        for k in p.get("kontribusi") or []:
            tgl = str(k.get("tanggal") or "")[:10]
            if dari <= tgl <= sampai:
                pnbp_jumlah += 1
                pnbp_nilai += float(k.get("jumlah") or 0)
    n_pt_proses = await db.pemindahtanganan.count_documents(
        _sqf({"status": {"$in": ["diusulkan", "disetujui", "dilaksanakan"]}}))
    n_pt_selesai = await db.pemindahtanganan.count_documents(
        _sqf({"status": "selesai"}))
    n_hapus_proses = await db.usulan_penghapusan.count_documents(
        _sqf({"status": {"$in": ["diusulkan", "diproses"]}}))
    n_hapus_sk = await db.usulan_penghapusan.count_documents(
        _sqf({"status": "sk_terbit"}))
    n_pemusnahan = await db.pemusnahan.count_documents(_sqf({}))
    n_idle_aktif = await db.bmn_idle.count_documents(
        _sqf({"status": {"$in": ["klarifikasi", "usul_serah"]}}))
    n_idle_serah = await db.bmn_idle.count_documents(_sqf({"status": "diserahkan"}))
    # Sengketa = union master (is_sengketa) ∪ register kasus AKTIF Pengamanan
    # (read-side join — kasus berjalan ikut diungkap walau master belum ditandai).
    kasus_ids = set()
    async for kk in db.pengamanan_kasus.find(
            _sqf({"status": {"$ne": "selesai"}}), {"_id": 0, "asset_id": 1}):
        if kk.get("asset_id"):
            kasus_ids.add(kk["asset_id"])
    n_sengketa = sum(1 for a in assets
                     if is_sengketa(a) or a.get("id") in kasus_ids)
    # Integrasi Pemindahtanganan → CaLBMN: setoran hasil PENJUALAN BMN
    # ber-NTPN (dilaksanakan dalam periode) ikut diungkap di narasi PNBP —
    # selama ini PNBP CaLBMN hanya dari kontribusi pemanfaatan. Nominal
    # proceeds lelang tidak terekam di register; yang diungkap = jumlah
    # setoran + nilai wajar objek (angka final dari bukti setor/SAKTI).
    jual_jumlah, jual_nilai_wajar = 0, 0.0
    async for pt in db.pemindahtanganan.find(
            _sqf({"bentuk": {"$regex": "^penjualan"},
                  "ntpn": {"$nin": [None, ""]}}),
            {"_id": 0, "nilai_wajar": 1, "riwayat": 1}):
        tgl_laksana = ""
        for r in pt.get("riwayat") or []:
            if r.get("status") == "dilaksanakan" and r.get("tanggal"):
                tgl_laksana = str(r["tanggal"])[:10]
        if tgl_laksana and dari <= tgl_laksana <= sampai:
            jual_jumlah += 1
            jual_nilai_wajar += float(pt.get("nilai_wajar") or 0)
    # Integrasi Penilaian → CaLBMN Bab IV: ikhtisar nilai buku (penyusutan
    # garis lurus PMK 65/2017) — pola sama dengan Posisi BMN (#416). Hanya
    # aset masih dimiliki (bukan dihapus) agar tak lebih saji.
    from penilaian_utils import MASA_MANFAAT_DEFAULT, rekap_penyusutan
    peta_susut = dict(MASA_MANFAAT_DEFAULT)
    async for m in db.masa_manfaat.find({}, {"_id": 0, "kode": 1, "tahun": 1}):
        peta_susut[m["kode"]] = int(m["tahun"])
    diusulkan_ids = set()
    async for u in db.usulan_penghapusan.find(
            _sqf({"status": {"$ne": "ditolak"}}), {"_id": 0, "asset_id": 1}):
        if u.get("asset_id"):
            diusulkan_ids.add(u["asset_id"])
    aset_aktif = [a for a in assets if a.get("dihapus") is not True]
    susut = rekap_penyusutan(aset_aktif, sampai, peta=peta_susut,
                             uraian_golongan=uraian_map,
                             diusulkan_ids=diusulkan_ids)

    # Integrasi Penilaian → CaLBMN: register koreksi/revaluasi nilai (PMK
    # 118/2017 jo. 57/2018 jo. 107/2019) diungkap di Bab V — auditor perlu
    # menelusuri koreksi yang belum tervalidasi SAKTI (risiko salah saji).
    from penilaian_utils import rekap_koreksi_nilai
    koreksi_items = [k async for k in db.penilaian_koreksi.find(
        _sqf({"tanggal_dokumen": {"$lte": sampai}}),
        {"_id": 0, "jenis": 1, "nilai_lama": 1, "nilai_baru": 1,
         "status_sakti": 1})]
    rk_koreksi = rekap_koreksi_nilai(koreksi_items)

    def fmt_rp(val):
        try: return f"{int(val):,}".replace(",", ".")
        except (ValueError, TypeError, OverflowError): return "0"

    ambang_pm = fmt_rp(amb.get("3", 0))
    ambang_gb = fmt_rp(amb.get("4", 0))
    # Temuan #40: field kop_line1/kop_line2 tidak pernah ada di setelan —
    # pakai field setelan nyata (sub-unit → unit organisasi → instansi).
    satker = (settings.get("nama_sub_unit") or settings.get("nama_unit_organisasi")
              or settings.get("nama_instansi") or "Satuan Kerja")

    buffer = io.BytesIO()
    doc = _std_doc(buffer)
    st = _get_report_styles()
    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))
    elements.extend(_title_block(
        "CATATAN ATAS LAPORAN\nBARANG MILIK NEGARA",
        subjudul=(f"Tingkat Kuasa Pengguna Barang — {label_periode}"
                  f"{sufiks_final} · Bahan Penyusunan (Pra-isi)")))

    def bab(judul):
        elements.append(Spacer(1, 3 * rl_mm))
        elements.append(Paragraph(f"<b>{judul}</b>", st['Meta']))
        elements.append(Spacer(1, 1 * rl_mm))

    bab("I. PENDAHULUAN")
    elements.append(Paragraph(
        f"Catatan atas Laporan Barang Milik Negara (CaLBMN) ini disusun oleh "
        f"{satker} selaku Unit Akuntansi Kuasa Pengguna Barang (UAKPB) untuk "
        f"periode {label_periode} ({_fmt_tanggal_id(dari)} s.d. "
        f"{_fmt_tanggal_id(sampai)}). Dasar hukum: UU 17/2003 tentang Keuangan "
        f"Negara; UU 1/2004 tentang Perbendaharaan Negara (Ps. 49 ayat (6) dan "
        f"Ps. 55 ayat (2)); PP 27/2014 jo. PP 28/2020 tentang Pengelolaan "
        f"BMN/D; dan PMK 181/PMK.06/2016 tentang Penatausahaan BMN.", st['Meta']))

    bab("II. KEBIJAKAN PENATAUSAHAAN BMN")
    elements.append(Paragraph(
        f"BMN dibukukan per golongan mengikuti kodefikasi barang. Pemilahan "
        f"intrakomptabel/ekstrakomptabel mengikuti nilai satuan minimum "
        f"kapitalisasi PMK 181/PMK.06/2016: Peralatan dan Mesin ≥ Rp{ambang_pm}; "
        f"Gedung dan Bangunan ≥ Rp{ambang_gb}; golongan lain dibukukan "
        f"intrakomptabel tanpa ambang. Penyusutan aset tetap mengikuti "
        f"PMK 1/PMK.06/2013 jo. PMK 65/PMK.06/2017 (garis lurus semesteran — "
        f"ikhtisar nilai buku tersaji pada Bab IV); rekonsiliasi internal dengan "
        f"UAKPA dan eksternal dengan KPKNL dilakukan per semester.", st['Meta']))

    bab("III. PENDEKATAN PENYUSUNAN LAPORAN")
    elements.append(Paragraph(
        f"Angka pada dokumen ini dihasilkan aplikasi AMAN dari register "
        f"inventarisasi, persediaan, dan register siklus BMN satker sebagai "
        f"BAHAN penyusunan CaLBMN. Dokumen resmi tetap disusun melalui "
        f"SIMAK-BMN/SAKTI; narasi akhir difinalkan operator BMN. Mutasi tambah "
        f"dihitung dari tanggal perolehan aset (bila kosong, tanggal "
        f"pencatatan) dan mutasi kurang dari jejak "
        f"audit penghapusan pada AMAN.", st['Meta']))

    bab("IV. RINGKASAN BMN (GABUNGAN INTRA + EKSTRAKOMPTABEL)")
    rows_gab, total_gab = per_kelas["gabungan"]
    headers = ["Gol", "Uraian Golongan", "Saldo Awal (Rp)",
               "Mutasi Tambah (Rp)", "Mutasi Kurang (Rp)", "Saldo Akhir (Rp)"]
    table_data = [[Paragraph(h, st['TableHeader']) for h in headers]]
    for r in rows_gab:
        table_data.append([
            Paragraph(r["golongan"], st['CellCenter']),
            Paragraph(r["uraian"], st['Cell']),
            Paragraph(fmt_rp(r["nilai_awal"]), st['CellRight']),
            Paragraph(fmt_rp(r["nilai_tambah"]), st['CellRight']),
            Paragraph(fmt_rp(r["nilai_kurang"]), st['CellRight']),
            Paragraph(fmt_rp(r["nilai_akhir"]), st['CellRight']),
        ])
    table_data.append([
        Paragraph("", st['CellCenter']),
        Paragraph("<b>JUMLAH ASET TETAP</b>", st['Cell']),
        Paragraph(f"<b>{fmt_rp(total_gab['nilai_awal'])}</b>", st['CellRight']),
        Paragraph(f"<b>{fmt_rp(total_gab['nilai_tambah'])}</b>", st['CellRight']),
        Paragraph(f"<b>{fmt_rp(total_gab['nilai_kurang'])}</b>", st['CellRight']),
        Paragraph(f"<b>{fmt_rp(total_gab['nilai_akhir'])}</b>", st['CellRight']),
    ])
    table = Table(table_data,
                  colWidths=_fit_col_widths([26, 140, 74, 74, 74, 74], doc.width),
                  repeatRows=1)
    table.setStyle(_std_table_style(zebra=True, total_row=True))
    elements.append(table)
    elements.append(Spacer(1, 2 * rl_mm))

    t_intra, t_ekstra = per_kelas["intra"][1], per_kelas["ekstra"][1]
    ringkas = [["Kelas", "Saldo Awal (Rp)", "Saldo Akhir (Rp)", "Jumlah NUP Akhir"]]
    ringkas_rows = [
        ("Intrakomptabel (tersaji di neraca)", t_intra),
        ("Ekstrakomptabel (di bawah ambang)", t_ekstra),
        ("Gabungan", total_gab),
    ]
    table_data = [[Paragraph(h, st['TableHeader']) for h in ringkas[0]]]
    for label, tot in ringkas_rows:
        table_data.append([
            Paragraph(label, st['Cell']),
            Paragraph(fmt_rp(tot['nilai_awal']), st['CellRight']),
            Paragraph(fmt_rp(tot['nilai_akhir']), st['CellRight']),
            Paragraph(str(tot['jumlah_akhir']), st['CellCenter']),
        ])
    table = Table(table_data,
                  colWidths=_fit_col_widths([180, 90, 90, 80], doc.width))
    table.setStyle(_std_table_style(zebra=True))
    elements.append(table)
    elements.append(Spacer(1, 2 * rl_mm))
    catatan_iv = (
        f"Persediaan (aset lancar): {p_jumlah} jenis barang dengan nilai "
        f"posisi kini Rp{fmt_rp(p_nilai)} (FIFO per layer — nilai historis "
        f"per akhir periode menyusul dengan kunci periode). Mutasi kurang "
        f"aset yang jejak nilainya belum terekam dihitung jumlahnya dengan "
        f"nilai 0. Komponen KDP dan ATB belum dicatat pada AMAN.")
    if n_tanpa_nilai:
        catatan_iv += (f" Terdapat {n_tanpa_nilai} penghapusan periode ini "
                       f"tanpa nilai perolehan terekam; yang kelasnya tak "
                       f"dapat dipastikan dicatat pada rekap gabungan saja "
                       f"(tidak ditebak intra/ekstra).")
    elements.append(Paragraph(catatan_iv, st['Meta']))

    # Ikhtisar nilai buku (integrasi Penilaian → CaLBMN, pola Posisi BMN #416)
    ts = susut["total"]
    n_henti = len(susut["henti"])
    n_tanpa = len(susut["tanpa_referensi"])
    n_tidak = sum(susut["tidak"].values())
    elements.append(Spacer(1, 2 * rl_mm))
    elements.append(Paragraph(
        "<b>Ikhtisar Nilai Buku (penyusutan garis lurus PMK 65/PMK.06/2017)"
        f"</b> — {ts['jumlah']} aset tersusutkan: nilai perolehan "
        f"Rp{fmt_rp(ts['nilai_perolehan'])} − akumulasi penyusutan "
        f"Rp{fmt_rp(ts['akumulasi'])} = nilai buku "
        f"Rp{fmt_rp(ts['nilai_buku'])}. Lingkup: {susut['jumlah_habis']} aset "
        f"habis masa manfaat (nilai buku 0, tetap tersaji) · {n_henti} "
        f"henti-susut (rusak berat/hilang telah diusulkan hapus) · {n_tanpa} "
        f"tanpa referensi masa manfaat (tidak ditebak) · {n_tidak} kelompok "
        "tidak disusutkan (tanah/KDP/aset tetap lainnya) — tersaji nilai "
        "perolehan penuh. Angka final penyusunan Neraca divalidasi via SAKTI.",
        st['Meta']))

    bab("V. INFORMASI BMN LAINNYA")
    butir = [
        f"Penetapan Status Penggunaan: {len(psp_aset)} aset tercakup SK "
        f"penetapan dari {len(assets)} aset terdaftar.",
        f"Pemanfaatan: {n_pemanfaatan} perjanjian tercatat; PNBP dari "
        f"kontribusi/setoran ber-NTPN periode ini: {pnbp_jumlah} setoran "
        f"senilai Rp{fmt_rp(pnbp_nilai)}.",
        f"Pemindahtanganan: {n_pt_proses} usulan dalam proses; "
        f"{n_pt_selesai} selesai (SK Penghapusan terbit). Setoran hasil "
        f"penjualan BMN ber-NTPN ke Kas Negara periode ini: {jual_jumlah} "
        f"setoran (nilai wajar objek Rp{fmt_rp(jual_nilai_wajar)}; nominal "
        f"hasil lelang final mengikuti bukti setor/SAKTI).",
        f"Penghapusan: {n_hapus_proses} usulan aktif; {n_hapus_sk} SK "
        f"terbit; {n_pemusnahan} Berita Acara Pemusnahan tercatat.",
        f"BMN idle: {n_idle_aktif} tiket aktif (klarifikasi/usul serah); "
        f"{n_idle_serah} telah diserahkan ke Pengelola Barang.",
        f"Sengketa: {n_sengketa} aset berstatus/berindikasi sengketa.",
        f"Koreksi/Revaluasi Nilai: {rk_koreksi['jumlah']} peristiwa tercatat "
        f"di register Penilaian s.d. akhir periode; selisih nilai neto "
        f"Rp{fmt_rp(rk_koreksi['selisih_total'])}; "
        f"{rk_koreksi['belum_tercatat_sakti']} koreksi belum tervalidasi di "
        f"SAKTI (telusuri sandingannya dengan LHIP/Laporan Penilaian).",
    ]
    for b in butir:
        elements.append(Paragraph(f"• {b}", st['Meta']))
    elements.append(Spacer(1, 1 * rl_mm))
    elements.append(Paragraph(
        "Langkah strategis dan penjelasan kualitatif lainnya diisi operator "
        "sesuai kondisi satker sebelum dokumen difinalkan.", st['Meta']))

    elements.append(Spacer(1, 10 * rl_mm))
    ttd = await _penandatangan_kpb(settings, sampai, kode_satker_user(_user))
    elements.extend(_signature_block([
        {'pre': [_tempat_tanggal_laporan(settings, sampai)],
         'header': _header_kpb(ttd),
         'nama': ttd["nama"],
         'after': await _baris_nip_ttd(ttd['nip'])},
    ], doc.width))
    footer = _page_footer_factory("CaLBMN — Bahan Penyusunan (Pra-isi)")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)
    suffix = f"_S{semester}" if semester else ""
    return StreamingResponse(
        buffer, media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="CaLBMN_{tahun}{suffix}.pdf"'})


@reports_router.get("/pembukuan/rekonsiliasi-xlsx")
@limiter.limit("6/minute")
async def generate_rekonsiliasi_xlsx(request: Request, _user: dict = Depends(require_user_or_query_token)):
    """Ekspor rekonsiliasi Posisi BMN (XLSX) — sandingan SAKTI/MonSAKTI.

    Pustaka §2.3: ekspor pembanding rekonsiliasi. Tiga sheet dari data
    nyata: Posisi per Golongan (intra/ekstra + persediaan + total),
    Rincian Aset (klasifikasi per NUP), Rincian Persediaan (stok + nilai
    FIFO per layer).
    """
    import xlsxwriter
    from kodefikasi_utils import GOLONGAN_DEFAULTS
    from pembukuan_utils import (
        build_dbkp_rows, golongan_of, golongan_penyajian, harga_satuan_aset,
        klasifikasi_komptabel,
        nilai_buku_aset,
        posisi_neraca,
    )
    from persediaan_utils import nilai_persediaan_dari_batches

    # Rekonsiliasi Posisi BMN harus SELARAS dengan Neraca (#248): kecualikan aset
    # ber-SK penghapusan agar sandingan SAKTI/MonSAKTI tidak selisih hanya karena
    # aset yang sudah dihapus masih ikut terhitung (§5A Prinsip 3).
    assets = await baca_laporan_lengkap(db.assets.find(
        await filter_aset_pembukuan(_user, active_asset_filter()),
        {"_id": 0, "asset_code": 1, "NUP": 1, "asset_name": 1,
         "purchase_price": 1, "location": 1, "condition": 1,
         "jumlah_bast": 1, "nilai_wajar_terakhir": 1, "penghentian": 1},
    ), 500000, "Data aset laporan")
    uraian_map = {k: u for k, u in GOLONGAN_DEFAULTS}
    async for k in db.kodefikasi.find({"level": 1}, {"_id": 0, "kode": 1, "uraian": 1}):
        if k.get("uraian"):
            uraian_map[k["kode"]] = k["uraian"]
    amb = await ambang_kapitalisasi()
    rows, total_aset = build_dbkp_rows(assets, uraian_map, ambang=amb)
    # SCOPE SATKER (C3 tinjauan 2026-08). Filternya dulu KOSONG — padahal
    # aset empat baris di atas sudah di-scope, dan tiga kueri persediaan lain
    # di repo ini (reports.py:2691, :3591, lbp.py:222) memang memakai
    # scope_query_field_satker. Akibatnya berkas rekonsiliasi SAKTI resmi
    # menjumlahkan persediaan SELURUH satker: nilainya lebih saji dan tak akan
    # pernah tie-out dengan SAKTI satker itu, sekaligus data satker lain
    # terbaca oleh yang tak berhak — endpoint ini menerima token kueri.
    persediaan = await baca_laporan_lengkap(db.persediaan.find(
        scope_query_field_satker(_user),
        {"_id": 0, "kode_barang": 1, "nup": 1, "nama_barang": 1,
         "satuan": 1, "stok": 1, "batches": 1},
    ), 100000, "Persediaan laporan rekonsiliasi")
    p_nilai = sum(nilai_persediaan_dari_batches(it.get("batches")) for it in persediaan)
    posisi = posisi_neraca(rows, total_aset, len(persediaan), p_nilai)

    # Akun neraca per golongan (BAS #300) — kolom sanding rekonsiliasi agar
    # operator langsung mencocokkan angka per akun di MonSAKTI (integrasi
    # referensi akun_bas → ekspor XLSX; pola sama dengan Posisi BMN PDF).
    from akun_bas_utils import AKUN_NERACA_DEFAULT, akun_untuk_golongan
    peta_akun = {g: dict(v) for g, v in AKUN_NERACA_DEFAULT.items()}
    async for m in db.akun_bas.find({}, {"_id": 0}):
        peta_akun[m["golongan"]] = {"akun": m.get("akun", ""), "uraian": m.get("uraian", "")}

    def _akun(g):
        return (akun_untuk_golongan(g, peta_akun) or {}).get("akun") or "-"

    buffer = io.BytesIO()
    wb = xlsxwriter.Workbook(buffer, {"in_memory": True,
                                     "strings_to_formulas": False,
                                     "strings_to_urls": False})
    f_judul = wb.add_format({"bold": True})
    f_kepala = wb.add_format({"bold": True, "bg_color": "#DDE6F2", "border": 1})
    f_sel = wb.add_format({"border": 1})
    f_angka = wb.add_format({"border": 1, "num_format": "#,##0"})
    f_tebal = wb.add_format({"bold": True, "border": 1})
    f_tebal_angka = wb.add_format({"bold": True, "border": 1, "num_format": "#,##0"})

    today_iso = datetime.now(timezone.utc).date().isoformat()

    # ── Sheet 1: posisi per golongan ─────────────────────────────────
    s1 = wb.add_worksheet("Posisi Golongan")
    s1.write(0, 0, f"Posisi BMN per {today_iso} — sandingan rekonsiliasi SAKTI/MonSAKTI "
                   "(intra/ekstra per ambang PMK 181; persediaan FIFO per layer)", f_judul)
    kolom1 = ["Gol", "Akun Neraca", "Uraian", "Jml Intra", "Nilai Intra",
              "Jml Ekstra", "Nilai Ekstra", "Jml Total", "Nilai Total"]
    for c, h in enumerate(kolom1):
        s1.write(2, c, h, f_kepala)
    r = 3
    for row in posisi["aset"]:
        s1.write(r, 0, row["golongan"], f_sel)
        s1.write(r, 1, _akun(row["golongan"]), f_sel)
        s1.write(r, 2, row["uraian"], f_sel)
        for c, key in enumerate(["jumlah_intra", "nilai_intra", "jumlah_ekstra",
                                 "nilai_ekstra", "jumlah_total", "nilai_total"], start=3):
            s1.write_number(r, c, row[key], f_angka)
        r += 1
    p = posisi["persediaan"]
    s1.write(r, 0, "1", f_sel)
    s1.write(r, 1, _akun("1"), f_sel)
    s1.write(r, 2, "Persediaan (aset lancar — nilai FIFO per layer)", f_sel)
    for c, v in enumerate([p["jumlah"], p["nilai"], 0, 0, p["jumlah"], p["nilai"]], start=3):
        s1.write_number(r, c, v, f_angka)
    r += 1
    g = posisi["total"]
    s1.write(r, 0, "", f_tebal)
    s1.write(r, 1, "", f_tebal)
    s1.write(r, 2, "TOTAL POSISI BMN", f_tebal)
    for c, key in enumerate(["jumlah_intra", "nilai_intra", "jumlah_ekstra",
                             "nilai_ekstra", "jumlah_total", "nilai_total"], start=3):
        s1.write_number(r, c, g[key], f_tebal_angka)
    s1.set_column(0, 0, 6)
    s1.set_column(1, 1, 12)
    s1.set_column(2, 2, 44)
    s1.set_column(3, 8, 15)

    # ── Sheet 2: rincian aset (dasar sanding per NUP) ────────────────
    s2 = wb.add_worksheet("Rincian Aset")
    kolom2 = ["Kode Barang", "NUP", "Nama Barang", "Gol", "Akun Neraca",
              "Nilai Buku", "Komptabel", "Kondisi", "Lokasi"]
    for c, h in enumerate(kolom2):
        s2.write(0, c, h, f_kepala)
    for i, a in enumerate(sorted(
            assets, key=lambda x: (str(x.get("asset_code") or ""), str(x.get("NUP") or ""))),
            start=1):
        # Nilai buku terkini (nilai wajar revaluasi bila ada, #254) agar rincian
        # per-NUP TIE-OUT dengan total golongan Sheet 1 (build_dbkp_rows).
        harga = nilai_buku_aset(a)
        gol = golongan_penyajian(a)  # "AL" bila dihentikan — sama dgn Sheet 1
        s2.write(i, 0, str(a.get("asset_code") or ""), f_sel)
        s2.write(i, 1, str(a.get("NUP") or ""), f_sel)
        s2.write(i, 2, str(a.get("asset_name") or ""), f_sel)
        s2.write(i, 3, gol, f_sel)
        s2.write(i, 4, _akun(gol), f_sel)
        s2.write_number(i, 5, harga, f_angka)
        # Kelas komptabel dari harga PER BARANG (ambang PMK 181 berlaku per
        # barang); kolom nilai di sebelahnya tetap nilai record.
        s2.write(i, 6, klasifikasi_komptabel(
            a.get("asset_code"), harga_satuan_aset(a)), f_sel)
        s2.write(i, 7, str(a.get("condition") or ""), f_sel)
        s2.write(i, 8, str(a.get("location") or ""), f_sel)
    s2.set_column(0, 0, 14)
    s2.set_column(1, 1, 7)
    s2.set_column(2, 2, 38)
    s2.set_column(3, 3, 5)
    s2.set_column(4, 4, 12)
    s2.set_column(5, 5, 16)
    s2.set_column(6, 8, 14)

    # ── Sheet 3: rincian persediaan ──────────────────────────────────
    s3 = wb.add_worksheet("Rincian Persediaan")
    kolom3 = ["Kode Barang", "NUP", "Nama Barang", "Satuan", "Stok", "Nilai (FIFO)"]
    for c, h in enumerate(kolom3):
        s3.write(0, c, h, f_kepala)
    for i, it in enumerate(sorted(
            persediaan, key=lambda x: (str(x.get("nama_barang") or ""), str(x.get("kode_barang") or ""))),
            start=1):
        s3.write(i, 0, str(it.get("kode_barang") or ""), f_sel)
        s3.write(i, 1, str(it.get("nup") or ""), f_sel)
        s3.write(i, 2, str(it.get("nama_barang") or ""), f_sel)
        s3.write(i, 3, str(it.get("satuan") or ""), f_sel)
        s3.write_number(i, 4, int(it.get("stok", 0) or 0), f_angka)
        s3.write_number(i, 5, nilai_persediaan_dari_batches(it.get("batches")), f_angka)
    s3.set_column(0, 0, 18)
    s3.set_column(1, 1, 7)
    s3.set_column(2, 2, 38)
    s3.set_column(3, 5, 12)

    wb.close()
    buffer.seek(0)
    return StreamingResponse(
        buffer,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="Rekonsiliasi_Posisi_BMN.xlsx"'})


# ============================================================================
# BAHI PDF
# ============================================================================

@reports_router.get("/inventory-activities/{activity_id}/bahi-pdf")
async def generate_bahi_pdf(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Generate BAHI (Berita Acara Hasil Inventarisasi BMN) PDF"""
    from reportlab.platypus import Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)

    settings = await pengaturan_kop(activity)
    # proyeksi: buang media base64 yang tidak dipakai laporan ini (hemat memori/IO)
    assets = await baca_laporan_lengkap(db.assets.find(
        {"activity_id": activity_id},
        {"_id": 0, "photos": 0, "photo": 0, "photo_thumbnails": 0, "thumbnail": 0, "gallery_thumbnail": 0, "document_checklist": 0},
    ), 100000, "Data aset laporan")

    def safe_price(a):
        return harga_float(a.get("purchase_price"))

    def fmt_rp(val):
        try: return f"Rp {int(val):,}".replace(",", ".")
        except: return "Rp 0"

    total_all = len(assets)
    ditemukan = [a for a in assets if a.get("inventory_status") == "Ditemukan"]
    tidak_ditemukan = [a for a in assets if a.get("inventory_status") == "Tidak Ditemukan"]
    berlebih = [a for a in assets if a.get("inventory_status") == "Berlebih"]
    sengketa = [a for a in assets if a.get("inventory_status") == "Sengketa"]
    baik = [a for a in ditemukan if a.get("condition") == "Baik"]
    rusak_ringan = [a for a in ditemukan if a.get("condition") == "Rusak Ringan"]
    rusak_berat = [a for a in ditemukan if a.get("condition") == "Rusak Berat"]

    ident = _activity_identity(activity, settings)
    satker_name = ident["satker_name"]
    kasatker_nama = ident["kasatker_nama"]
    kasatker_nip = ident["kasatker_nip"]
    kasatker_jabatan = ident["kasatker_jabatan"]
    # Penanda tangan BAHI = TIM PELAKSANA: tim_inti (punya penanda is_ketua
    # dari form kegiatan) — fallback tim_peneliti utk kegiatan lama.
    tim = activity.get("tim_inti") or activity.get("tim_peneliti", [])
    tim_pendukung_list = activity.get("tim_pendukung", [])
    nomor_sk = activity.get("nomor_surat", "-")
    tgl_mulai = _fmt_tanggal_id(activity.get("tanggal_mulai")) or "-"
    tgl_selesai = _fmt_tanggal_id(activity.get("tanggal_selesai")) or "-"

    buffer = io.BytesIO()
    doc = _std_doc(buffer)
    st = _get_report_styles()
    normal_style = st['Body']
    bold_style = st['Heading']
    indent_style = st['BodyIndent']
    small_style = st['Body']

    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))

    ba = activity.get("berita_acara", {})
    ba_nomor = (str(activity.get("nomor_berita_acara") or "").strip()
                or ba.get("nomor")
                or await _nomor_terbooking(activity.get("id"))
                or "......./......./........")
    elements.extend(_title_block("BERITA ACARA\nHASIL INVENTARISASI BARANG MILIK NEGARA", nomor=ba_nomor))

    # Narasi tanggal BA terisi otomatis: tanggal BA kegiatan → fallback
    # tanggal laporan di Pengaturan Sampul LHI; tanpa keduanya tetap
    # titik-titik (diisi tangan saat penandatanganan).
    from pelaporan_utils import narasi_hari_tanggal
    tanggal_ba = (str(activity.get("tanggal_berita_acara") or "").strip()[:10]
                  or str(settings.get("tanggal_laporan") or "").strip()[:10])
    nar = narasi_hari_tanggal(tanggal_ba)
    if nar:
        kalimat_ba = (f"Pada hari ini, {nar['hari']}, tanggal {nar['tanggal_terbilang']} "
                      f"bulan {nar['bulan']} tahun {nar['tahun_terbilang']} "
                      f"({_fmt_tanggal_id(tanggal_ba)}), bertempat di {satker_name}, "
                      f"kami yang bertanda tangan di bawah ini:")
    else:
        kalimat_ba = (f"Pada hari ini, .................., tanggal .................. bulan .................. "
                      f"tahun ...................., bertempat di {satker_name}, kami yang bertanda tangan di bawah ini:")
    elements.append(Paragraph(kalimat_ba, normal_style))
    elements.append(Spacer(1, 3*rl_mm))

    elements.append(_identity_table([
        ("Nama", kasatker_nama),
        (label_identitas_cetak(kasatker_nip), kasatker_nip),
        ("Jabatan", kasatker_jabatan),
        ("Unit Organisasi", satker_name),
    ]))

    elements.append(Spacer(1, 3*rl_mm))
    elements.append(Paragraph(
        f"Berdasarkan Surat Keputusan Nomor {nomor_sk}, telah dilaksanakan kegiatan inventarisasi "
        f"Barang Milik Negara (BMN) “{activity.get('nama_kegiatan') or '-'}” "
        f"di lingkungan {satker_name} pada periode {tgl_mulai} s.d. {tgl_selesai}.",
        normal_style))
    elements.append(Spacer(1, 3*rl_mm))

    elements.append(Paragraph("<b>Adapun hasil inventarisasi adalah sebagai berikut:</b>", normal_style))
    elements.append(Spacer(1, 2*rl_mm))

    summary_items = [
        f"Jumlah BMN yang diteliti: <b>{total_all} NUP</b> dengan nilai total <b>{fmt_rp(sum(safe_price(a) for a in assets))}</b>",
        f"BMN Ditemukan: <b>{len(ditemukan)} NUP</b> ({fmt_rp(sum(safe_price(a) for a in ditemukan))})",
        f"&nbsp;&nbsp;&nbsp;a. Kondisi Baik: <b>{len(baik)} NUP</b> ({fmt_rp(sum(safe_price(a) for a in baik))})",
        f"&nbsp;&nbsp;&nbsp;b. Kondisi Rusak Ringan: <b>{len(rusak_ringan)} NUP</b> ({fmt_rp(sum(safe_price(a) for a in rusak_ringan))})",
        f"&nbsp;&nbsp;&nbsp;c. Kondisi Rusak Berat: <b>{len(rusak_berat)} NUP</b> ({fmt_rp(sum(safe_price(a) for a in rusak_berat))})",
        f"BMN Tidak Ditemukan: <b>{len(tidak_ditemukan)} NUP</b> ({fmt_rp(sum(safe_price(a) for a in tidak_ditemukan))})",
        f"BMN Berlebih: <b>{len(berlebih)} NUP</b> ({fmt_rp(sum(safe_price(a) for a in berlebih))})",
        f"BMN Dalam Sengketa: <b>{len(sengketa)} NUP</b> ({fmt_rp(sum(safe_price(a) for a in sengketa))})",
    ]
    # Sub-butir a/b/c tidak memakai nomor — nomor urut hanya utk butir utama
    no_butir = 0
    for item in summary_items:
        if item.startswith("&nbsp;"):
            elements.append(Paragraph(item, indent_style))
        else:
            no_butir += 1
            elements.append(Paragraph(f"{no_butir}. {item}", indent_style))

    elements.append(Spacer(1, 4*rl_mm))

    elements.append(Paragraph("<b>Hasil inventarisasi sebagaimana tercantum dalam Laporan Hasil Inventarisasi (LHI) yang terdiri dari:</b>", normal_style))
    attachments = [
        "Rekapitulasi Hasil Inventarisasi BMN (RHI);",
        "Daftar Barang Hasil Inventarisasi BMN (DBHI) Kondisi Baik;",
        "DBHI Kondisi Rusak Ringan;",
        "DBHI Kondisi Rusak Berat;",
        "DBHI BMN Berlebih;",
        "DBHI BMN Tidak Ditemukan;",
        "DBHI BMN Dalam Sengketa;",
        "Daftar Barang Kuasa Pengguna (DBKP) per Golongan Barang;",
        "Surat Pernyataan Hasil Inventarisasi BMN;",
        "Surat Pernyataan Pelaksanaan Inventarisasi BMN.",
    ]
    for idx, att in enumerate(attachments, 1):
        elements.append(Paragraph(f"&nbsp;&nbsp;&nbsp;{idx}. {att}", indent_style))

    elements.append(Spacer(1, 4*rl_mm))
    elements.append(Paragraph(
        "Demikian Berita Acara Hasil Inventarisasi ini dibuat dengan sebenar-benarnya "
        "dan dapat dipertanggungjawabkan.",
        normal_style))

    elements.append(Spacer(1, 10*rl_mm))

    # Tim pendukung disebut sebagai informasi (bukan penanda tangan BA —
    # yang menandatangani BAHI adalah tim pelaksana + disahkan KPB).
    if tim_pendukung_list:
        elements.append(Paragraph("<b>Tim Pendukung:</b>", bold_style))
        for i, member in enumerate(tim_pendukung_list, 1):
            name = member.get('nama', '-') if isinstance(member, dict) else str(member)
            elements.append(Paragraph(f"{i}. {name}", small_style))
        elements.append(Spacer(1, 4*rl_mm))

    # Kaidah BAHI: ditandatangani SELURUH tim pelaksana inventarisasi
    # (minimal 3 orang, ketua ditandai) dan disahkan/diketahui penanggung
    # jawab UAKPB (Kuasa Pengguna Barang) — bukan hanya ketua tim.
    peta_status = await _peta_status_kepegawaian(
        [m.get("nip") for m in (tim or []) if isinstance(m, dict)]
        + [ident.get("kasatker_nip")])
    elements.extend(_blok_ttd_tim_kpb(
        tim, settings, tanggal_ba, ident, doc.width,
        label_tim="Tim Pelaksana Inventarisasi",
        header_mengetahui="Mengetahui/Mengesahkan,",
        status_by_nip=peta_status))
    elements.extend(_blok_tembusan(settings, activity))

    footer = _page_footer_factory("Berita Acara Hasil Inventarisasi Barang Milik Negara (BAHI)")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)
    return StreamingResponse(buffer, media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="BAHI_{activity_id[:8]}.pdf"'})


@reports_router.get("/inventory-activities/{activity_id}/bahi-docx")
async def generate_bahi_docx(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Versi Word (.docx) editable BAHI (Berita Acara Hasil Inventarisasi BMN).
    Penanda tangan = Tim Pelaksana Inventarisasi + disahkan Kuasa Pengguna
    Barang (kaidah BAHI), patuh aturan Non-ASN."""
    import docx_utils as DX
    from pelaporan_utils import narasi_hari_tanggal
    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)
    settings = await pengaturan_kop(activity)
    ident = _activity_identity(activity, settings)
    assets = await baca_laporan_lengkap(db.assets.find(
        {"activity_id": activity_id},
        {"_id": 0, "photos": 0, "photo": 0, "photo_thumbnails": 0, "thumbnail": 0, "gallery_thumbnail": 0, "document_checklist": 0},
    ), 100000, "Data aset laporan")

    def rp(v):
        return _fmt_rp_id(v)

    ditemukan = [a for a in assets if a.get("inventory_status") == "Ditemukan"]
    td = [a for a in assets if a.get("inventory_status") == "Tidak Ditemukan"]
    berlebih = [a for a in assets if a.get("inventory_status") == "Berlebih"]
    sengketa = [a for a in assets if a.get("inventory_status") == "Sengketa"]
    baik = [a for a in ditemukan if a.get("condition") == "Baik"]
    rr = [a for a in ditemukan if a.get("condition") == "Rusak Ringan"]
    rb = [a for a in ditemukan if a.get("condition") == "Rusak Berat"]
    satker_name = ident["satker_name"]
    tim = activity.get("tim_inti") or activity.get("tim_peneliti", [])
    tim_pendukung = activity.get("tim_pendukung", [])
    nomor_sk = activity.get("nomor_surat", "-")
    tgl_mulai = _fmt_tanggal_id(activity.get("tanggal_mulai")) or "-"
    tgl_selesai = _fmt_tanggal_id(activity.get("tanggal_selesai")) or "-"
    ba = activity.get("berita_acara", {}) or {}
    ba_nomor = (str(activity.get("nomor_berita_acara") or "").strip() or ba.get("nomor")
                or await _nomor_terbooking(activity.get("id")) or "......./......./........")
    tanggal_ba = (str(activity.get("tanggal_berita_acara") or "").strip()[:10]
                  or str(settings.get("tanggal_laporan") or "").strip()[:10])
    nar = narasi_hari_tanggal(tanggal_ba)
    if nar:
        kalimat_ba = (f"Pada hari ini, {nar['hari']}, tanggal {nar['tanggal_terbilang']} "
                      f"bulan {nar['bulan']} tahun {nar['tahun_terbilang']} "
                      f"({_fmt_tanggal_id(tanggal_ba)}), bertempat di {satker_name}, kami yang "
                      f"bertanda tangan di bawah ini:")
    else:
        kalimat_ba = (f"Pada hari ini, .................., tanggal .................. bulan "
                      f".................. tahun ...................., bertempat di {satker_name}, "
                      f"kami yang bertanda tangan di bawah ini:")

    d = DX.doc_baru()
    DX.page_footer(d, "Berita Acara Hasil Inventarisasi Barang Milik Negara (BAHI)")
    DX.kop_surat(d, settings)
    DX.title_block(d, "BERITA ACARA\nHASIL INVENTARISASI BARANG MILIK NEGARA", nomor=ba_nomor)
    DX.para(d, kalimat_ba)
    DX.meta_table(d, [("Nama", ident["kasatker_nama"]), (label_identitas_cetak(ident["kasatker_nip"]), ident["kasatker_nip"]),
                      ("Jabatan", ident["kasatker_jabatan"]), ("Unit Organisasi", satker_name)])
    DX.para(d, f"Berdasarkan Surat Keputusan Nomor {nomor_sk}, telah dilaksanakan kegiatan "
               f"inventarisasi Barang Milik Negara (BMN) “{activity.get('nama_kegiatan') or '-'}” "
               f"di lingkungan {satker_name} pada periode {tgl_mulai} s.d. {tgl_selesai}.",
           space_before=4)
    DX.para(d, "Adapun hasil inventarisasi adalah sebagai berikut:", bold=True, justify=False, space_after=2)
    butir = [
        f"Jumlah BMN yang diteliti: {len(assets)} NUP dengan nilai total {rp(sum(_safe_price(a) for a in assets))}",
        f"BMN Ditemukan: {len(ditemukan)} NUP ({rp(sum(_safe_price(a) for a in ditemukan))})",
        f"BMN Tidak Ditemukan: {len(td)} NUP ({rp(sum(_safe_price(a) for a in td))})",
        f"BMN Berlebih: {len(berlebih)} NUP ({rp(sum(_safe_price(a) for a in berlebih))})",
        f"BMN Dalam Sengketa: {len(sengketa)} NUP ({rp(sum(_safe_price(a) for a in sengketa))})",
    ]
    DX.para(d, f"1. {butir[0]}", space_after=1)
    DX.para(d, f"2. {butir[1]}", space_after=1)
    for hur, grp in (("a", baik), ("b", rr), ("c", rb)):
        nm = {"a": "Kondisi Baik", "b": "Kondisi Rusak Ringan", "c": "Kondisi Rusak Berat"}[hur]
        DX.para(d, f"     {hur}. {nm}: {len(grp)} NUP ({rp(sum(_safe_price(a) for a in grp))})", space_after=1)
    for i, teks in enumerate(butir[2:], start=3):
        DX.para(d, f"{i}. {teks}", space_after=1)

    DX.para(d, "Hasil inventarisasi sebagaimana tercantum dalam Laporan Hasil Inventarisasi (LHI) "
               "yang terdiri dari:", bold=True, justify=False, space_before=4, space_after=2)
    lampiran = [
        "Rekapitulasi Hasil Inventarisasi BMN (RHI);",
        "Daftar Barang Hasil Inventarisasi BMN (DBHI) Kondisi Baik;",
        "DBHI Kondisi Rusak Ringan;", "DBHI Kondisi Rusak Berat;",
        "DBHI BMN Berlebih;", "DBHI BMN Tidak Ditemukan;", "DBHI BMN Dalam Sengketa;",
        "Daftar Barang Kuasa Pengguna (DBKP) per Golongan Barang;",
        "Surat Pernyataan Hasil Inventarisasi BMN;",
        "Surat Pernyataan Pelaksanaan Inventarisasi BMN.",
    ]
    for i, att in enumerate(lampiran, 1):
        DX.para(d, f"{i}. {att}", space_after=1)
    DX.para(d, "Demikian Berita Acara Hasil Inventarisasi ini dibuat dengan sebenar-benarnya "
               "dan dapat dipertanggungjawabkan.", space_before=4)

    if tim_pendukung:
        DX.para(d, "Tim Pendukung:", bold=True, justify=False, space_before=4, space_after=1)
        for i, m in enumerate(tim_pendukung, 1):
            nm = m.get("nama", "-") if isinstance(m, dict) else str(m)
            DX.para(d, f"{i}. {nm}", space_after=0)

    peta = await _peta_status_kepegawaian(
        [m.get("nip") for m in (tim or []) if isinstance(m, dict)] + [ident.get("kasatker_nip")])
    DX.signature_block(d, tim, ident, _tempat_tanggal_laporan(settings, tanggal_ba),
                       label_tim="Tim Pelaksana Inventarisasi", status_by_nip=peta,
                       header_mengetahui="Mengetahui/Mengesahkan,")
    mentah = (str(activity.get("tembusan") or "").strip() or str(settings.get("tembusan_laporan") or ""))
    DX.tembusan(d, [b.strip() for b in mentah.splitlines() if b.strip()])

    return StreamingResponse(io.BytesIO(DX.to_bytes(d)), media_type=_DOCX_MIME,
                             headers={"Content-Disposition": f'attachment; filename="BAHI_{activity_id[:8]}.docx"'})


# ============================================================================
# SP HASIL PDF
# ============================================================================

@reports_router.get("/inventory-activities/{activity_id}/sp-hasil-pdf")
async def generate_sp_hasil_pdf(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Generate Surat Pernyataan Hasil Inventarisasi BMN PDF"""
    from reportlab.platypus import Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)

    settings = await pengaturan_kop(activity)
    ident = _activity_identity(activity, settings)
    satker_name = ident["satker_name"]
    kasatker_nama = ident["kasatker_nama"]
    kasatker_nip = ident["kasatker_nip"]
    kasatker_jabatan = ident["kasatker_jabatan"]
    nomor_sk = activity.get("nomor_surat", "-")

    buffer = io.BytesIO()
    doc = _std_doc(buffer)
    st = _get_report_styles()
    normal_style = st['Body']
    indent_style = st['BodyIndent']

    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))

    elements.extend(_title_block("SURAT PERNYATAAN\nHASIL INVENTARISASI BARANG MILIK NEGARA"))

    elements.append(Paragraph("Yang bertanda tangan di bawah ini:", normal_style))
    elements.append(Spacer(1, 2*rl_mm))

    elements.append(_identity_table([
        ("Nama", kasatker_nama),
        (label_identitas_cetak(kasatker_nip), kasatker_nip),
        ("Jabatan", kasatker_jabatan),
        ("Unit Organisasi", satker_name),
    ]))

    elements.append(Spacer(1, 4*rl_mm))
    elements.append(Paragraph("<b>Menyatakan dengan sesungguhnya bahwa:</b>", normal_style))
    elements.append(Spacer(1, 2*rl_mm))

    statements = [
        f"Telah melaksanakan kegiatan inventarisasi Barang Milik Negara (BMN) "
        f"“{activity.get('nama_kegiatan') or '-'}” di lingkungan "
        f"{satker_name} sesuai dengan Pedoman Inventarisasi Barang Milik Negara sebagaimana diatur "
        f"dalam Surat Keputusan Nomor {nomor_sk}.",

        "Hasil inventarisasi sebagaimana tercantum dalam Laporan Hasil Inventarisasi (LHI) yang meliputi "
        "Rekapitulasi Hasil Inventarisasi (RHI) dan Daftar Barang Hasil Inventarisasi (DBHI) beserta "
        "seluruh lampirannya adalah <b>benar dan akurat</b> sesuai dengan kondisi serta keberadaan BMN "
        "pada saat pelaksanaan inventarisasi.",

        "Pernyataan ini dibuat untuk dipergunakan sebagaimana mestinya.",
    ]
    for idx, stmt in enumerate(statements, 1):
        elements.append(Paragraph(f"{idx}. &nbsp;{stmt}", indent_style))

    elements.append(Spacer(1, 4*rl_mm))
    elements.append(Paragraph(
        "Apabila di kemudian hari terdapat kekeliruan dalam pernyataan ini, maka kami bersedia "
        "untuk bertanggung jawab sesuai dengan ketentuan peraturan perundang-undangan yang berlaku.",
        normal_style))

    elements.append(Spacer(1, 12*rl_mm))
    elements.extend(_signature_block([
        {'pre': [_tempat_tanggal_laporan(settings)],
         'header': 'Yang membuat pernyataan,',
         'nama': kasatker_nama,
         'after': [f'{kasatker_jabatan}',
                   *await _baris_nip_ttd(kasatker_nip)]},
    ], doc.width))

    footer = _page_footer_factory("Surat Pernyataan Hasil Inventarisasi Barang Milik Negara")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)
    return StreamingResponse(buffer, media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="SP_Hasil_{activity_id[:8]}.pdf"'})


# ============================================================================
# SP PELAKSANAAN PDF
# ============================================================================

@reports_router.get("/inventory-activities/{activity_id}/sp-pelaksanaan-pdf")
async def generate_sp_pelaksanaan_pdf(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Generate Surat Pernyataan Pelaksanaan Inventarisasi BMN PDF"""
    from reportlab.platypus import Paragraph, Spacer
    from reportlab.lib.units import mm as rl_mm

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)

    settings = await pengaturan_kop(activity)
    ident = _activity_identity(activity, settings)
    satker_name = ident["satker_name"]
    kasatker_nama = ident["kasatker_nama"]
    kasatker_nip = ident["kasatker_nip"]
    kasatker_jabatan = ident["kasatker_jabatan"]
    nomor_sk = activity.get("nomor_surat", "-")
    tgl_mulai = _fmt_tanggal_id(activity.get("tanggal_mulai")) or "-"
    tgl_selesai = _fmt_tanggal_id(activity.get("tanggal_selesai")) or "-"

    buffer = io.BytesIO()
    doc = _std_doc(buffer)
    st = _get_report_styles()
    normal_style = st['Body']
    indent_style = st['BodyIndent']

    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))

    elements.extend(_title_block("SURAT PERNYATAAN\nPELAKSANAAN INVENTARISASI BARANG MILIK NEGARA"))

    elements.append(Paragraph("Yang bertanda tangan di bawah ini:", normal_style))
    elements.append(Spacer(1, 2*rl_mm))

    elements.append(_identity_table([
        ("Nama", kasatker_nama),
        (label_identitas_cetak(kasatker_nip), kasatker_nip),
        ("Jabatan", kasatker_jabatan),
        ("Unit Organisasi", satker_name),
    ]))

    elements.append(Spacer(1, 4*rl_mm))
    elements.append(Paragraph("<b>Menyatakan dengan sesungguhnya bahwa:</b>", normal_style))
    elements.append(Spacer(1, 2*rl_mm))

    statements = [
        f"Telah melaksanakan kegiatan inventarisasi Barang Milik Negara (BMN) "
        f"“{activity.get('nama_kegiatan') or '-'}” di lingkungan "
        f"{satker_name} sesuai dengan tahapan dan prosedur yang diatur dalam Pedoman Inventarisasi "
        f"Barang Milik Negara sebagaimana diatur dalam Surat Keputusan Nomor {nomor_sk}, "
        f"pada periode {tgl_mulai} s.d. {tgl_selesai}.",

        "Pelaksanaan inventarisasi telah dilakukan secara <b>tertib, lengkap, dan akuntabel</b>, "
        "meliputi tahap persiapan, pelaksanaan pendataan, identifikasi, pelaporan, dan tindak lanjut.",

        "Seluruh data dan informasi yang terkait dengan pelaksanaan inventarisasi telah dikumpulkan "
        "dan didokumentasikan dengan baik.",

        "Pernyataan ini dibuat untuk dipergunakan sebagaimana mestinya.",
    ]
    for idx, stmt in enumerate(statements, 1):
        elements.append(Paragraph(f"{idx}. &nbsp;{stmt}", indent_style))

    elements.append(Spacer(1, 4*rl_mm))
    elements.append(Paragraph(
        "Apabila di kemudian hari terdapat kekeliruan dalam pernyataan ini, maka kami bersedia "
        "untuk bertanggung jawab sesuai dengan ketentuan peraturan perundang-undangan yang berlaku.",
        normal_style))

    elements.append(Spacer(1, 12*rl_mm))
    elements.extend(_signature_block([
        {'pre': [_tempat_tanggal_laporan(settings)],
         'header': 'Yang membuat pernyataan,',
         'nama': kasatker_nama,
         'after': [f'{kasatker_jabatan}',
                   *await _baris_nip_ttd(kasatker_nip)]},
    ], doc.width))

    footer = _page_footer_factory("Surat Pernyataan Pelaksanaan Inventarisasi Barang Milik Negara")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)
    return StreamingResponse(buffer, media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="SP_Pelaksanaan_{activity_id[:8]}.pdf"'})


async def _docx_surat_pernyataan_inv(activity_id, _user, *, judul, footer_label, buat_statements, nama_file):
    """Kerangka Word (.docx) Surat Pernyataan Hasil/Pelaksanaan Inventarisasi —
    struktur sama (identitas KPB + butir pernyataan + klausul + ttd tunggal),
    hanya judul & butir yang berbeda. `buat_statements(activity, ident)` →
    daftar kalimat pernyataan."""
    import docx_utils as DX
    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)
    settings = await pengaturan_kop(activity)
    ident = _activity_identity(activity, settings)
    peta = await _peta_status_kepegawaian([ident.get("kasatker_nip")])

    d = DX.doc_baru()
    DX.page_footer(d, footer_label)
    DX.kop_surat(d, settings)
    DX.title_block(d, judul)
    DX.identity_block(d, [("Nama", ident["kasatker_nama"]), (label_identitas_cetak(ident["kasatker_nip"]), ident["kasatker_nip"]),
                          ("Jabatan", ident["kasatker_jabatan"]),
                          ("Unit Organisasi", ident["satker_name"])])
    DX.para(d, "Menyatakan dengan sesungguhnya bahwa:", bold=True, justify=False, space_before=4, space_after=2)
    for i, stmt in enumerate(buat_statements(activity, ident), 1):
        DX.para(d, f"{i}. {stmt}", space_after=2)
    DX.para(d, "Apabila di kemudian hari terdapat kekeliruan dalam pernyataan ini, maka kami "
               "bersedia untuk bertanggung jawab sesuai dengan ketentuan peraturan "
               "perundang-undangan yang berlaku.", space_before=2, space_after=10)
    DX.signature_single(d, nama=ident["kasatker_nama"], header="Yang membuat pernyataan,",
                        jabatan=ident["kasatker_jabatan"], jabatan_bawah=True,
                        pre_lines=[_tempat_tanggal_laporan(settings)],
                        nip=ident["kasatker_nip"],
                        status=peta.get(str(ident.get("kasatker_nip") or "").strip(), ""))
    return StreamingResponse(io.BytesIO(DX.to_bytes(d)), media_type=_DOCX_MIME,
                             headers={"Content-Disposition": f'attachment; filename="{nama_file}_{activity_id[:8]}.docx"'})


@reports_router.get("/inventory-activities/{activity_id}/sp-hasil-docx")
async def generate_sp_hasil_docx(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Versi Word (.docx) editable Surat Pernyataan Hasil Inventarisasi BMN."""
    def stmts(activity, ident):
        nomor_sk = activity.get("nomor_surat", "-")
        return [
            f"Telah melaksanakan kegiatan inventarisasi Barang Milik Negara (BMN) "
            f"“{activity.get('nama_kegiatan') or '-'}” di lingkungan {ident['satker_name']} "
            f"sesuai dengan Pedoman Inventarisasi Barang Milik Negara sebagaimana diatur dalam "
            f"Surat Keputusan Nomor {nomor_sk}.",
            "Hasil inventarisasi sebagaimana tercantum dalam Laporan Hasil Inventarisasi (LHI) "
            "yang meliputi Rekapitulasi Hasil Inventarisasi (RHI) dan Daftar Barang Hasil "
            "Inventarisasi (DBHI) beserta seluruh lampirannya adalah benar dan akurat sesuai "
            "dengan kondisi serta keberadaan BMN pada saat pelaksanaan inventarisasi.",
            "Pernyataan ini dibuat untuk dipergunakan sebagaimana mestinya.",
        ]
    return await _docx_surat_pernyataan_inv(
        activity_id, _user,
        judul="SURAT PERNYATAAN\nHASIL INVENTARISASI BARANG MILIK NEGARA",
        footer_label="Surat Pernyataan Hasil Inventarisasi Barang Milik Negara",
        buat_statements=stmts, nama_file="SP_Hasil")


@reports_router.get("/inventory-activities/{activity_id}/sp-pelaksanaan-docx")
async def generate_sp_pelaksanaan_docx(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Versi Word (.docx) editable Surat Pernyataan Pelaksanaan Inventarisasi BMN."""
    def stmts(activity, ident):
        nomor_sk = activity.get("nomor_surat", "-")
        tgl_mulai = _fmt_tanggal_id(activity.get("tanggal_mulai")) or "-"
        tgl_selesai = _fmt_tanggal_id(activity.get("tanggal_selesai")) or "-"
        return [
            f"Telah melaksanakan kegiatan inventarisasi Barang Milik Negara (BMN) "
            f"“{activity.get('nama_kegiatan') or '-'}” di lingkungan {ident['satker_name']} "
            f"sesuai dengan tahapan dan prosedur yang diatur dalam Pedoman Inventarisasi Barang "
            f"Milik Negara sebagaimana diatur dalam Surat Keputusan Nomor {nomor_sk}, pada "
            f"periode {tgl_mulai} s.d. {tgl_selesai}.",
            "Pelaksanaan inventarisasi telah dilakukan secara tertib, lengkap, dan akuntabel, "
            "meliputi tahap persiapan, pelaksanaan pendataan, identifikasi, pelaporan, dan "
            "tindak lanjut.",
            "Seluruh data dan informasi yang terkait dengan pelaksanaan inventarisasi telah "
            "dikumpulkan dan didokumentasikan dengan baik.",
            "Pernyataan ini dibuat untuk dipergunakan sebagaimana mestinya.",
        ]
    return await _docx_surat_pernyataan_inv(
        activity_id, _user,
        judul="SURAT PERNYATAAN\nPELAKSANAAN INVENTARISASI BARANG MILIK NEGARA",
        footer_label="Surat Pernyataan Pelaksanaan Inventarisasi Barang Milik Negara",
        buat_statements=stmts, nama_file="SP_Pelaksanaan")


# ============================================================================
# REPORT SETTINGS (Logo, Cover Page)
# ============================================================================

class ReportSettingsUpdate(BaseModel):
    nama_instansi: Optional[str] = ""
    nama_unit_organisasi: Optional[str] = ""
    nama_sub_unit: Optional[str] = ""
    alamat_instansi: Optional[str] = ""
    judul_laporan: Optional[str] = "LAPORAN HASIL INVENTARISASI"
    subjudul_laporan: Optional[str] = "BARANG MILIK NEGARA (BMN)"
    tahun_anggaran: Optional[str] = ""
    catatan_kaki: Optional[str] = ""
    # Tempat & tanggal laporan — mengisi baris "tempat, tanggal" pada kaki
    # surat laporan (BAHI/SP/DBHI dkk.) dan tampil di sampul LHI.
    tempat_laporan: Optional[str] = ""
    tanggal_laporan: Optional[str] = ""
    # Daftar tembusan surat/BA (satu per baris; kosong = bagian tak tampil).
    tembusan_laporan: Optional[str] = ""
    # Kode satker LENGKAP registrasi BMN (±20 digit, mis. 126011600691778000KP)
    # — dipakai a.l. baris kedua header stiker label.
    kode_satker_lengkap: Optional[str] = ""
    # Judul pada kepala STIKER LABEL — setelan tersendiri, bukan `nama_instansi`.
    # Kop laporan memuat nama instansi lengkap ("KEMENTERIAN … REPUBLIK
    # INDONESIA"); pada stiker seluas beberapa sentimeter, nama sepanjang itu
    # menyusut sampai nyaris tak terbaca dan memakan ruang yang dibutuhkan kode
    # barang. Kosong = tetap memakai nama instansi (perilaku lama), sehingga
    # satker yang belum mengisinya tak berubah apa pun.
    header_stiker: Optional[str] = ""
    # Evaluasi #4 (OPT-IN, default OFF): bila True, simpan aset menolak pengguna_nip
    # yang belum terdaftar di Master Pegawai. None = jangan ubah nilai tersimpan.
    wajib_pegawai_terdaftar: Optional[bool] = None
    # Kebijakan NILAI PEROLEHAN pada surat serah terima (BAST/KIB): "tampilkan"
    # (bawaan) atau "sembunyikan" — banyak satker menutup nilai pada naskah
    # yang dibaca umum/dipegang pegawai. Satker dapat menimpanya lewat Master
    # Satker; tiap dokumen masih bisa memilih sendiri saat dibuat/diunduh.
    nilai_dokumen: Optional[str] = ""


@reports_router.get("/report-settings")
async def get_report_settings(_user: dict = Depends(require_user)):
    """Get report settings (logo, cover page text)"""
    settings = await db.report_settings.find_one({"type": "global"}, {"_id": 0})
    if not settings:
        return {
            "type": "global",
            "logo_url": "",
            "nama_instansi": "",
            "nama_unit_organisasi": "",
            "nama_sub_unit": "",
            "header_stiker": "",
            "alamat_instansi": "",
            "judul_laporan": "LAPORAN HASIL INVENTARISASI",
            "subjudul_laporan": "BARANG MILIK NEGARA (BMN)",
            "tahun_anggaran": "",
            "catatan_kaki": "",
            "tempat_laporan": "",
            "tanggal_laporan": "",
            "tembusan_laporan": "",
            "wajib_pegawai_terdaftar": False,
            "nilai_dokumen": NILAI_DOKUMEN_DEFAULT,
        }
    return settings


@reports_router.get("/kebijakan-dokumen")
async def kebijakan_dokumen(_user: dict = Depends(require_user)):
    """Kebijakan penyajian dokumen yang BERLAKU bagi satker pengguna.

    Dipakai form pembuat dokumen (mis. BAST) untuk menyetel nilai awal saklar
    "Tampilkan Nilai Perolehan" — supaya bawaan layar sama dengan yang nanti
    tercetak. Resolusi: Master Satker → report_settings global.
    """
    from satker_utils import kebijakan_nilai_dokumen, tampilkan_nilai_dokumen
    settings = await pengaturan_kop(kode_satker=kode_satker_user(_user)) or {}
    return {"nilai_dokumen": kebijakan_nilai_dokumen(settings),
            "tampilkan_nilai": tampilkan_nilai_dokumen(settings)}


@reports_router.put("/report-settings")
async def update_report_settings(data: ReportSettingsUpdate,
                                 _admin: dict = Depends(require_super_admin)):
    """Update report settings GLOBAL (khusus super-admin pusat).

    BATAS WEWENANG (REVIEW-9 R15): dokumen singleton {"type":"global"} ini
    adalah DASAR kop bagi SEMUA satker — `pengaturan_kop()` menimpanya dengan
    kop Master Satker per satker. Selama gerbangnya cuma `require_admin`,
    admin satker mana pun dapat mengubah nama instansi/alamat/judul yang
    muncul di laporan resmi satker LAIN. Penyetelan kop milik satker sendiri
    tetap lewat Master Satker (PUT /satker/{kode}), yang sudah ber-guard.
    """
    update_data = {k: v for k, v in data.dict().items() if v is not None}
    _nd = str(update_data.get("nilai_dokumen") or "").strip().lower()
    if _nd and _nd not in NILAI_DOKUMEN:
        raise HTTPException(status_code=400, detail=(
            "Kebijakan nilai dokumen harus 'tampilkan' atau 'sembunyikan'"))
    if "nilai_dokumen" in update_data:
        update_data["nilai_dokumen"] = _nd
    update_data["type"] = "global"
    await db.report_settings.update_one(
        {"type": "global"},
        {"$set": update_data},
        upsert=True
    )
    settings = await db.report_settings.find_one({"type": "global"}, {"_id": 0})
    return settings


@reports_router.post("/report-settings/logo")
async def upload_report_logo(file: UploadFile = File(...),
                             _admin: dict = Depends(require_super_admin)):
    """Upload/ganti logo instansi pada dokumen GLOBAL (khusus super-admin).

    Sama seperti update_report_settings: logo ini muncul di kop laporan SEMUA
    satker, jadi bukan wewenang admin satker (REVIEW-9 R15).
    """
    if not file.content_type or not file.content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="File harus berupa gambar (PNG/JPG)")

    content = await file.read()
    if len(content) > 5 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Ukuran file maksimal 5MB")

    b64 = base64.b64encode(content).decode("utf-8")
    logo_url = f"data:{file.content_type};base64,{b64}"

    await db.report_settings.update_one(
        {"type": "global"},
        {"$set": {"logo_url": logo_url, "type": "global"}},
        upsert=True
    )
    return {"message": "Logo berhasil diupload", "logo_url": logo_url}


@reports_router.delete("/report-settings/logo")
async def delete_report_logo(_admin: dict = Depends(require_super_admin)):
    """Hapus logo instansi GLOBAL (khusus super-admin — REVIEW-9 R15)."""
    await db.report_settings.update_one(
        {"type": "global"},
        {"$set": {"logo_url": ""}},
        upsert=True
    )
    return {"message": "Logo berhasil dihapus"}


# ============================================================================
# COVER PAGE HELPER
# ============================================================================

async def _generate_cover_page(activity, settings):
    """Generate LHI cover page PDF as BytesIO buffer"""
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Image as RLImage, Table, TableStyle
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.pagesizes import A4
    from reportlab.lib import colors as rl_colors
    from reportlab.lib.units import mm as rl_mm, cm as rl_cm
    from reportlab.lib.enums import TA_CENTER

    buffer = io.BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=3*rl_cm, rightMargin=3*rl_cm, topMargin=3*rl_cm, bottomMargin=3*rl_cm)

    styles = getSampleStyleSheet()
    instansi_style = ParagraphStyle('CoverInstansi', parent=styles['Normal'], fontSize=14, alignment=TA_CENTER, fontName='Helvetica-Bold', leading=18, spaceAfter=2)
    unit_style = ParagraphStyle('CoverUnit', parent=styles['Normal'], fontSize=11, alignment=TA_CENTER, leading=14, spaceAfter=2)
    alamat_style = ParagraphStyle('CoverAlamat', parent=styles['Normal'], fontSize=9, alignment=TA_CENTER, leading=12, textColor=rl_colors.HexColor("#555555"))
    title_style = ParagraphStyle('CoverTitle', parent=styles['Title'], fontSize=20, alignment=TA_CENTER, fontName='Helvetica-Bold', leading=26, spaceAfter=4, textColor=rl_colors.HexColor("#1a365d"))
    subtitle_style = ParagraphStyle('CoverSubtitle', parent=styles['Normal'], fontSize=14, alignment=TA_CENTER, fontName='Helvetica-Bold', leading=18, textColor=rl_colors.HexColor("#2d3748"))
    info_style = ParagraphStyle('CoverInfo', parent=styles['Normal'], fontSize=11, alignment=TA_CENTER, leading=15)
    tahun_style = ParagraphStyle('CoverTahun', parent=styles['Normal'], fontSize=16, alignment=TA_CENTER, fontName='Helvetica-Bold', leading=20, textColor=rl_colors.HexColor("#1a365d"))
    footer_style = ParagraphStyle('CoverFooter', parent=styles['Normal'], fontSize=9, alignment=TA_CENTER, leading=12, textColor=rl_colors.HexColor("#718096"))

    elements = []

    # Logo
    logo_url = settings.get("logo_url", "")
    if logo_url and logo_url.startswith("data:"):
        try:
            header, b64data = logo_url.split(",", 1)
            logo_bytes = base64.b64decode(b64data)
            from reportlab.lib.utils import ImageReader
            iw, ih = ImageReader(io.BytesIO(logo_bytes)).getSize()
            scale = 80.0 / max(iw, ih)
            logo_buffer = io.BytesIO(logo_bytes)
            logo_img = RLImage(logo_buffer, width=iw * scale, height=ih * scale)
            logo_img.hAlign = 'CENTER'
            elements.append(logo_img)
            elements.append(Spacer(1, 6*rl_mm))
        except Exception:
            pass

    # Institution name
    nama_instansi = settings.get("nama_instansi", "")
    if nama_instansi:
        elements.append(Paragraph(nama_instansi.upper(), instansi_style))

    nama_unit = settings.get("nama_unit_organisasi", "")
    if nama_unit:
        elements.append(Paragraph(nama_unit, unit_style))

    nama_sub_unit = settings.get("nama_sub_unit", "")
    if nama_sub_unit:
        elements.append(Paragraph(nama_sub_unit, unit_style))

    alamat = settings.get("alamat_instansi", "")
    for _line in str(alamat).splitlines():
        if _line.strip():
            elements.append(Paragraph(_line.strip(), alamat_style))

    if nama_instansi or nama_unit or nama_sub_unit or alamat:
        elements.append(Spacer(1, 2*rl_mm))
        line_data = [[""]]
        line_table = Table(line_data, colWidths=[380])
        line_table.setStyle(TableStyle([
            ('LINEBELOW', (0, 0), (-1, 0), 1.5, rl_colors.HexColor("#1a365d")),
            ('TOPPADDING', (0, 0), (-1, -1), 0),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 0),
        ]))
        elements.append(line_table)

    elements.append(Spacer(1, 30*rl_mm))

    judul = settings.get("judul_laporan", "LAPORAN HASIL INVENTARISASI")
    subjudul = settings.get("subjudul_laporan", "BARANG MILIK NEGARA (BMN)")
    elements.append(Paragraph(judul, title_style))
    elements.append(Paragraph(subjudul, subtitle_style))

    elements.append(Spacer(1, 15*rl_mm))

    ident = _activity_identity(activity, settings)
    satker_name = ident["satker_name"]
    nomor_sk = activity.get("nomor_surat") or "-"
    tgl_mulai = _fmt_tanggal_id(activity.get("tanggal_mulai")) or "-"
    tgl_selesai = _fmt_tanggal_id(activity.get("tanggal_selesai")) or "-"

    details = [
        f"Satuan Kerja: {satker_name}",
        f"Nomor SK: {nomor_sk}",
        f"Periode: {tgl_mulai} s.d. {tgl_selesai}",
    ]
    for detail in details:
        elements.append(Paragraph(detail, info_style))

    elements.append(Spacer(1, 20*rl_mm))

    tahun = settings.get("tahun_anggaran", "")
    if tahun:
        elements.append(Paragraph(f"TAHUN ANGGARAN {tahun}", tahun_style))
    else:
        elements.append(Paragraph("TAHUN ANGGARAN ............", tahun_style))

    # Tempat & tanggal laporan (Pengaturan Sampul LHI) — tampil bila diisi.
    tempat_lap = str(settings.get("tempat_laporan") or "").strip()
    tgl_lap = _fmt_tanggal_id(settings.get("tanggal_laporan"))
    if tempat_lap or tgl_lap:
        elements.append(Spacer(1, 8*rl_mm))
        elements.append(Paragraph(
            ", ".join(x for x in (tempat_lap, tgl_lap) if x), info_style))

    elements.append(Spacer(1, 30*rl_mm))
    catatan = settings.get("catatan_kaki", "")
    if catatan:
        elements.append(Paragraph(catatan, footer_style))

    await asyncio.to_thread(doc.build, elements)
    buffer.seek(0)
    return buffer


# ============================================================================
# EXECUTIVE SUMMARY (HTML preview + PDF via weasyprint)
# ============================================================================

def _downscale_to_data_uri(raw: bytes, max_w: int = 640, quality: int = 80) -> str:
    """Perkecil bytes foto (maks lebar 640px) → data-URI base64 **WebP**.

    Meniru _resize_webp di routes/assets.py. Dipakai untuk fallback GridFS
    agar embed foto ke HTML WeasyPrint tetap hemat memori/waktu (template
    menampilkan foto hanya ~58-78px, jadi 640px sudah lebih dari cukup).
    Mengembalikan '' bila gagal (template punya fallback "No Foto").
    """
    # PIL tidak di-import global di modul ini — import lokal di helper.
    import io as _io
    from PIL import Image as PILImage
    try:
        img = PILImage.open(_io.BytesIO(raw))
        if img.mode not in ("RGB", "L"):
            img = img.convert("RGB")
        w, h = img.size
        if w > max_w:
            img = img.resize((max_w, max(1, round(h * max_w / w))), PILImage.LANCZOS)
        out = _io.BytesIO()
        # WebP: ~25-35% lebih kecil dari JPEG pada kualitas setara → PDF laporan
        # berfoto lebih ringan. WeasyPrint (via Pillow) merender WebP dgn benar.
        img.save(out, format="WEBP", quality=quality, method=6)
        return "data:image/webp;base64," + base64.b64encode(out.getvalue()).decode("ascii")
    except Exception as e:
        logger.debug(f"[reports] downscale foto gagal: {e}")
        return ""


# Batas kelompok pada Laporan Eksekutif per Barang Serupa. 2.000 kelompok
# sudah jauh di atas kebutuhan nyata satker (kelompok = kombinasi kode+nama+
# tahun+merek+harga), sementara di atas itu perakitan HTML + rasterisasi
# WeasyPrint mulai membahayakan VPS satu mesin.
MAKS_KELOMPOK_LAPORAN = 2000

# Field tambahan yang di-$push ke anggota kelompok Barang Serupa agar bagian
# "Susunan PDF" bisa ditentukan dengan kunci yang SAMA dengan Data Aset
# (`data_aset_pdf._kunci`). Jenjang kode dibaca dari kunci kelompok; SPM,
# Supplier, dan Perolehan sudah ikut untuk kolom tambahan. PSP butuh identitas
# pemilik agar `lengkapi_psp` bisa memverifikasi referensi SIMAN.
_FIELD_SUSUNAN_SERUPA = {
    "lokasi": ("location",),
    "pemegang": ("pengguna_nip", "user"),
    "psp": ("activity_id", "kode_satker", "kode_satker_lengkap", "siman"),
    **{f"eselon{n}": tuple(f"eselon{i}" for i in range(1, n + 1)) for n in range(1, 6)},
}


async def _gridfs_photo_data_uri(gid: str, max_w: int = 640) -> str:
    """Ambil foto dari GridFS lalu downscale ke data-URI; '' bila gagal.

    Fallback untuk aset hasil migrasi GridFS-only (photos=[] tapi
    photo_gridfs_ids terisi) pada laporan eksekutif & laporan berkelompok.
    """
    try:
        raw = await get_photo_from_gridfs(gid)
        if not raw:
            return ""
        # DI LUAR event loop: Pillow open + LANCZOS + WEBP(method=6) murni
        # sinkron dan terukur ~0,2-0,4 detik per foto. Dipanggil dalam LOOP
        # (satu per kelompok laporan), ia menahan seluruh permintaan lain —
        # simpan aset lapangan, login, heartbeat — selama total durasinya.
        return await asyncio.to_thread(_downscale_to_data_uri, raw, max_w)
    except Exception as e:
        logger.debug(f"[reports] GridFS foto {gid} gagal diambil: {e}")
        return ""


# Kolom tambahan opsional untuk kolom "Kondisi & Status" (key, label, field aset)
EXEC_DETAIL_FIELDS = [
    ("spm", "SPM", "nomor_spm"),
    ("perolehan", "Perolehan", "perolehan_dari_nama"),
    ("kontrak", "Kontrak", "nomor_kontrak"),
    ("bast", "BAST", "nomor_bukti_perolehan"),
    ("supplier", "Supplier", "supplier"),
    ("serial", "S/N", "serial_number"),
]


KOLOM_DATA_ASET = [
    ("foto", "Foto", 8, ("photo_url",)),
    ("stiker", "Stiker", 6, ("stiker_url",)),
    ("identitas", "Identitas Barang", 12, ("asset_code", "nup", "category_label")),
    ("nama", "Nama Barang", 12, ("asset_name", "brand_model")),
    ("tahun", "Tahun", 4, ("year",)),
    ("nilai", "Nilai (Rp)", 8, ("value_fmt",)),
    ("kondisi", "Kondisi & Status", 14, ("condition_badge", "status_badge", "status_detail")),
    ("lokasi", "Lokasi & Pengguna", 12, ("location", "user", "coords")),
    ("dokumen", "Kelengkapan Dok.", 12, ("kelengkapan", "eselon1", "eselon2")),
    ("catatan", "Keterangan", 8, ("notes",)),
    ("detail", "Informasi Tambahan", 13, ("detail_lines",)),
    ("id_tiang", "ID Tiang", 8, ("id_tiang",)),
]
KOLOM_MARKER_KHUSUS = [
    ("foto", "Foto Cover", 8, ("cover",)),
    ("stiker", "Stiker", 6, ("stiker",)),
    ("marker_tiang", "Marker Tiang", 15, ("gambar",)),
    ("id_tiang", "ID Tiang", 8, ("id_tiang",)),
    ("identitas", "Identitas Barang", 13, ("identitas",)),
    ("nama", "Nama Barang", 17, ("nama", "merk")),
    ("tahun", "Tahun", 5, ("tahun",)),
    ("nilai", "Nilai (Rp)", 8, ("nilai",)),
    ("kondisi", "Kondisi & Status", 13, ("badges", "status", "detail")),
    ("lokasi", "Lokasi & Pengguna", 13, ("lokasi", "pengguna", "koordinat")),
    ("dokumen", "Kelengkapan Dok.", 10, ("dokumen", "eselon")),
    ("catatan", "Keterangan", 9, ("catatan",)),
    ("detail", "Informasi Tambahan", 13, ("detail_lines",)),
]
KOLOM_BARANG_SERUPA = [
    ("foto", "Foto", 8, ("photo_url",)),
    ("identitas", "Kode & Kategori", 13, ("asset_code", "category_label")),
    ("nama", "Nama Barang", 17, ("asset_name", "brand_model")),
    ("tahun", "Tahun", 5, ("year",)),
    ("nup", "NUP", 12, ("nup_range",)),
    ("jumlah", "Jumlah", 6, ("count",)),
    ("harga_satuan", "Harga Satuan (Rp)", 9, ("unit_price_fmt",)),
    ("nilai", "Total Nilai (Rp)", 9, ("group_value_fmt",)),
    ("kondisi", "Kondisi", 10, ("kondisi_summary",)),
    ("status", "Status Inventarisasi", 12, ("status_summary",)),
    ("detail", "Informasi Tambahan", 13, ("detail_lines",)),
]


def _parse_detail_fields(detail_fields: str):
    """Baca pilihan informasi tambahan dan kolom untuk kedua PDF."""
    valid = ({k for k, _, _ in EXEC_DETAIL_FIELDS}
             | {f"kolom_{k}" for k, *_ in KOLOM_DATA_ASET + KOLOM_BARANG_SERUPA + KOLOM_MARKER_KHUSUS}
             | {"atur_kolom", "id_tiang"})
    return {f.strip() for f in (detail_fields or "").split(",") if f.strip()} & valid


def _kolom_pdf(spesifikasi, rows, pilihan):
    aktif = [("no", "No", 4)]
    for key, label, width, fields in spesifikasi:
        if key == "id_tiang" and "id_tiang" not in pilihan:
            continue
        if key not in {"detail", "id_tiang"} and not _pilih_kolom(pilihan, key):
            continue
        if any(row.get(field) and row[field] != "-" for row in rows for field in fields):
            aktif.append((key, label, width))
    total = sum(width for _, _, width in aktif)
    return [{"key": key, "label": label, "width": 100 * width / total}
            for key, label, width in aktif]


def _pilih_kolom(pilihan, key):
    return "atur_kolom" not in pilihan or f"kolom_{key}" in pilihan


# ============================================================================
# FILTER LAPORAN EKSEKUTIF — laporan mengikuti filter yang aktif di layar
# ============================================================================
# Laporan Eksekutif, Barang Serupa, dan Data Aset dulu SELALU memuat seluruh
# aset kegiatan, sehingga pengguna yang sudah menyaring daftar (mis. hanya
# "Rusak Berat" di satu eselon) tetap menerima PDF berisi semuanya. Kini
# parameter filter yang sama persis dengan daftar aset (build_asset_search_query
# di routes/assets.py — SATU builder, tak bisa drift) ikut diterapkan, dan
# ringkasannya dicetak di laporan supaya pembaca tahu ini bukan data lengkap.

# (nama param, label di laporan) — dipakai untuk ringkasan yang dibaca manusia.
_LABEL_FILTER = [
    ("search", "Pencarian"), ("category", "Kategori"), ("condition", "Kondisi"),
    ("status", "Status"), ("location", "Lokasi"), ("eselon1_filter", "Eselon I"),
    ("eselon2_filter", "Eselon II"), ("eselon3_filter", "Eselon III"),
    ("eselon4_filter", "Eselon IV"), ("eselon5_filter", "Eselon V"),
    ("stiker_status", "Stiker"),
    ("inventory_status", "Status Inventarisasi"), ("nomor_spm", "No. SPM"),
    ("perolehan_dari", "Perolehan dari"), ("user_filter", "Pengguna"),
    ("pengguna_nip", "NIP/NIK Pengguna"), ("price_min", "Harga ≥"),
    ("price_max", "Harga ≤"), ("beli_dari", "Tgl beli ≥"),
    ("beli_sampai", "Tgl beli ≤"),
    ("pegawai_nip", "Pegawai terpilih"), ("nomor_psp", "No. PSP"),
    ("pengguna_melekat_ke", "Melekat ke"), ("pengguna_jabatan", "Jabatan"),
    ("operasional_jenis", "Jenis operasional"), ("stiker_ukuran", "Ukuran stiker"),
    ("garansi_dari", "Garansi berakhir ≥"), ("garansi_sampai", "Garansi berakhir ≤"),
    ("garansi_jenis", "Jenis garansi"), ("temuan_pencatatan", "Temuan pencatatan"),
]

# Filter yang boleh dipilih LEBIH DARI SATU nilai (lihat routes/assets.py).
# `category` ikut sejak kategori boleh dipilih lebih dari satu — kalau ia
# tertinggal di sini, kuerinya menyaring tiga kategori tetapi ringkasan yang
# TERCETAK di kepala laporan hanya menyebut satu, dan pembaca menyimpulkan
# dokumennya lebih sempit daripada isinya yang sebenarnya.
_FILTER_MULTI = {"category", "condition", "status", "location", "eselon1_filter",
                 "eselon2_filter", "eselon3_filter", "eselon4_filter",
                 "eselon5_filter", "stiker_status", "inventory_status",
                 "pengguna_melekat_ke", "operasional_jenis", "stiker_ukuran", "temuan_pencatatan"}


class FilterLaporan:
    """Filter aset untuk laporan: `query` (potongan query Mongo) + `ringkasan`
    (teks siap cetak) + `aktif` (bool)."""

    __slots__ = ("query", "ringkasan", "aktif", "nomor_psp")

    def __init__(self, query: dict, ringkasan: str, nomor_psp: str = ""):
        self.query = query or {}
        self.ringkasan = ringkasan or ""
        self.nomor_psp = nomor_psp
        self.aktif = bool(self.query or nomor_psp)


def filter_laporan_dari_map(m) -> FilterLaporan:
    """Bangun FilterLaporan dari mapping nama→nilai (query params ATAU dict
    yang dikirim di body batch ZIP).

    Tujuh filter berbasis pilihan boleh BANYAK NILAI — nilainya bisa datang
    sebagai daftar (parameter berulang) maupun str tunggal (jalur lama & body
    batch), jadi keduanya dinormalkan lewat `nilai_filter`."""
    from routes.assets import build_asset_search_query, nilai_filter

    def s(k):
        value = (m or {}).get(k)
        return str(value if value is not None else "").strip()

    def d(k):
        """Nilai filter multi-pilih — selalu daftar bersih."""
        return nilai_filter((m or {}).get(k))

    def f(k):
        v = s(k)
        try:
            return batas_harga(v).to_decimal() if v else None
        except (ValueError, HTTPException):
            return None

    try:
        tambahan = DetailFilterAset(**{k: d(k) if k in _FILTER_MULTI else s(k)
                                      for k in DetailFilterAset.model_fields})
    except ValidationError as exc:
        raise HTTPException(422, "Filter lanjutan aset tidak valid") from exc
    q = build_asset_search_query(
        search=s("search"), category=d("category"), condition=d("condition"),
        status=d("status"), location=d("location"),
        eselon1_filter=d("eselon1_filter"), eselon2_filter=d("eselon2_filter"),
        eselon3_filter=d("eselon3_filter"), eselon4_filter=d("eselon4_filter"),
        eselon5_filter=d("eselon5_filter"),
        stiker_status=d("stiker_status"),
        inventory_status=d("inventory_status"),
        price_min=f("price_min"), price_max=f("price_max"),
        nomor_spm=s("nomor_spm"), perolehan_dari=s("perolehan_dari"),
        user_filter=s("user_filter"), pengguna_nip=s("pengguna_nip"),
        beli_dari=s("beli_dari"), beli_sampai=s("beli_sampai"), tambahan=tambahan)
    # `activity_id` diterapkan pemanggil (laporan selalu per kegiatan).
    q.pop("activity_id", None)
    # Ringkasan yang dicetak di laporan HARUS menyebut SEMUA nilai terpilih —
    # kalau hanya nilai pertama yang tampil, pembaca menyimpulkan dokumennya
    # lebih sempit daripada isinya yang sebenarnya.
    bagian = []
    for nama, label in _LABEL_FILTER:
        nilai = d(nama) if nama in _FILTER_MULTI else ([s(nama)] if s(nama) else [])
        if nilai:
            bagian.append(f"{label}: {', '.join(nilai)}")
    return FilterLaporan(q, " · ".join(bagian), tambahan.nomor_psp)


def filter_laporan(
    search: str = "",
    category: List[str] = Query(default=[]),
    condition: List[str] = Query(default=[]),
    status: List[str] = Query(default=[]),
    location: List[str] = Query(default=[]),
    eselon1_filter: List[str] = Query(default=[]),
    eselon2_filter: List[str] = Query(default=[]),
    eselon3_filter: List[str] = Query(default=[]),
    eselon4_filter: List[str] = Query(default=[]),
    eselon5_filter: List[str] = Query(default=[]),
    stiker_status: List[str] = Query(default=[]),
    inventory_status: List[str] = Query(default=[]),
    price_min: str = "", price_max: str = "",
    nomor_spm: str = "", perolehan_dari: str = "", user_filter: str = "",
    pengguna_nip: str = "", beli_dari: str = "", beli_sampai: str = "",
    tambahan: DetailFilterAset = Depends(baca_detail_filter_aset),
) -> FilterLaporan:
    """Dependency FastAPI: filter daftar aset yang ikut diterapkan ke laporan.
    Nama parameternya SAMA dengan GET /assets (useAssetFilters.buildFilterParams
    di frontend mengirimkan persis nama-nama ini)."""
    return filter_laporan_dari_map({**locals(), **(tambahan.model_dump() if isinstance(tambahan, DetailFilterAset) else {})})


async def _kueri_detail_laporan(activity_id, filter_aset, user):
    kueri = {"activity_id": activity_id, **(filter_aset.query if filter_aset else {})}
    if filter_aset and filter_aset.nomor_psp:
        from routes.assets import terapkan_filter_psp
        return await terapkan_filter_psp(user, kueri, filter_aset.nomor_psp)
    return kueri


#: Jenjang kodefikasi yang dipakai halaman "Distribusi Kategori Aset" pada
#: Laporan Eksekutif — Golongan → Bidang → Kelompok → Sub Kelompok, sesuai
#: permintaan pemilik: *"ya langsung sampai ke sub-sub kelompoknya."* Jenjang
#: kelima (10 digit) memang dapat melahirkan satu baris per jenis barang pada
#: satker besar — halamannya jadi panjang, dan itu diterima: yang diminta
#: sebaran sampai jenjang terdalam, bukan sebaran yang muat sehalaman.
KAT_JENJANG_EKSEKUTIF = (1, 2, 3, 4, 5)

#: Jenjang pengelompokan daftar "Kondisi Aset". Permintaan pemilik: *"hanya
#: ditampilkan per kelompok saja sudah cukup."* Jenjang Kelompok (5 digit)
#: cukup kasar untuk memuat seluruhnya dalam satu daftar yang terbaca, dan
#: cukup halus untuk membedakan Alat Kantor dari Alat Rumah Tangga.
KONDISI_JENJANG_KELOMPOK = 3


async def _peta_pegawai_kegiatan(activity, aset):
    """{nip: dokumen pegawai} untuk NIP yang DIPAKAI aset laporan.

    Scope satker (REVIEW-9 R15): Master Pegawai per-satker. Tanpa ini seluruh
    direktori pegawai instansi ikut masuk HTML/PDF laporan satker ini.
    Di-scope ke satker KEGIATAN (bukan satker pemanggil): laporan memang
    tentang kegiatan itu, dan pemanggil sudah dijamin berhak atasnya.
    Dibatasi ke NIP yang benar-benar dipakai aset laporan → sekaligus ringan.
    Dipakai bersama Data Aset & Barang Serupa agar label Pemegang tak drift.
    """
    nip_dipakai = {str(a.get("pengguna_nip") or "").strip()
                   for a in aset if str(a.get("pengguna_nip") or "").strip()}
    ks_keg = str((activity or {}).get("kode_satker") or "").strip()
    q_peg = {"nip": {"$in": list(nip_dipakai)}}
    if ks_keg:
        q_peg["kode_satker"] = {"$in": [ks_keg, "", None]}
    peta = {}
    async for p in db.pegawai.find(
            q_peg, {"_id": 0, "nip": 1, "nama": 1, "unit_kerja": 1,
                    "jabatan": 1, "status_kepegawaian": 1, "eselon1": 1, "eselon2": 1, "eselon3": 1,
                    "eselon4": 1, "eselon5": 1}):
        nip_p = str(p.get("nip") or "").strip()
        if nip_p:
            peta[nip_p] = p
    # Orang luar (PGW-09): direktori bersama tanpa scope, hanya untuk NIP yang
    # tak dikenali Master Pegawai satker kegiatan (internal menang).
    sisa_nip = [n for n in nip_dipakai if n not in peta]
    if sisa_nip:
        async for p in db.pegawai_luar.find(
                {"nip": {"$in": sisa_nip}},
                {"_id": 0, "nip": 1, "nama": 1, "unit_kerja": 1, "jabatan": 1,
                 "status_kepegawaian": 1, "kelompok": 1, "tataran": 1, "instansi_nama": 1,
                 "satker_luar_nama": 1, "provinsi_nama": 1}):
            nip_p = str(p.get("nip") or "").strip()
            if nip_p:
                peta[nip_p] = p
    return peta


async def _build_executive_summary_data(activity_id: str, detail_fields=None,
                                        with_asset_rows: bool = True, row_slice=None,
                                        filter_aset: "FilterLaporan" = None,
                                        data_group_by: str = "", sort_by: str = "",
                                        data_user=None, tata_letak: TataLetakAset = "aset"):
    """Build all data needed for the executive summary template.

    detail_fields: optional set of EXEC_DETAIL_FIELDS keys — extra per-asset
    fields to include in the "Kondisi & Status" column (empty = current behavior).

    row_slice: (start, end) — bila diberikan (bersama with_asset_rows), loop
    embed-foto MAHAL (baca GridFS + downscale per aset) HANYA dijalankan untuk
    irisan aset itu. Cegah OOM: dulu foto SELURUH aset (bisa ratusan ribu) di-
    embed ke memori sebelum halaman dipotong. Statistik ringkasan tetap dihitung
    dari seluruh aset (murni baca field, tanpa foto/GridFS). `asset_count` di
    hasil = jumlah TOTAL aset (untuk paginasi), bukan sekadar yang di-embed.
    """
    detail_fields = detail_fields or set()
    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        return None
    settings = await pengaturan_kop(activity)
    # proyeksi: buang media base64 yang tidak dipakai (hemat memori/IO);
    # 'photos' TETAP diambil (foto sampul & stiker di-embed pada laporan data)
    # dan 'document_checklist' TETAP diambil (statistik & kolom kelengkapan dokumen).
    # Proyeksi bergaya eksklusi, jadi 'photo_gridfs_ids' & 'thumbnail_index' &
    # 'stiker_photo_index' ikut terambil — dipakai fallback GridFS di bawah.
    # Filter layar (bila ada) IKUT diterapkan — laporan mencerminkan apa yang
    # sedang dilihat pengguna, bukan selalu seluruh kegiatan.
    q_aset = await _kueri_detail_laporan(activity_id, filter_aset, data_user)
    cursor_aset = db.assets.find(
        q_aset,
        {"_id": 0, "photo": 0, "photo_thumbnails": 0, "thumbnail": 0, "gallery_thumbnail": 0},
    )
    # Data Aset mengikuti urutan daftar, termasuk tiebreaker id. Pemanggil
    # ringkasan lain tidak mengubah urutan lama bila sort_by tidak diberikan.
    if sort_by:
        dap.validasi_pilihan(data_group_by, sort_by)
        if sort_by not in {"price_asc", "price_desc", *CODE_NUP_SORTS}:
            cursor_aset = cursor_aset.sort(ASSET_SORT_OPTIONS[sort_by])
    all_assets = await baca_laporan_lengkap(cursor_aset, 100000, "Data aset laporan")
    if sort_by in {"price_asc", "price_desc"}:
        urutkan_harga_aset(all_assets, sort_by)
    elif sort_by in CODE_NUP_SORTS:
        urutkan_kode_nup_aset(all_assets, sort_by)
    categories = await db.categories.find({}, {"_id": 0}).to_list(10000)
    cat_map = {c.get("kode_aset", ""): c.get("label", "") for c in categories}

    def sp(a):
        return harga_float(a.get("purchase_price"))
    def fmt(v):
        try: return f"{int(v):,}".replace(",", ".")
        except: return "0"
    def pct(part, total):
        return round(part / total * 100, 1) if total > 0 else 0

    ditemukan = [a for a in all_assets if a.get("inventory_status") == "Ditemukan"]
    tidak = [a for a in all_assets if a.get("inventory_status") == "Tidak Ditemukan"]
    berlebih = [a for a in all_assets if a.get("inventory_status") == "Berlebih"]
    sengketa = [a for a in all_assets if a.get("inventory_status") == "Sengketa"]
    belum = [a for a in all_assets if (a.get("inventory_status") or "Belum Diinventarisasi") == "Belum Diinventarisasi"]
    baik = [a for a in ditemukan if a.get("condition") == "Baik"]
    rr = [a for a in ditemukan if a.get("condition") == "Rusak Ringan"]
    rb = [a for a in ditemukan if a.get("condition") == "Rusak Berat"]
    td_kes = [a for a in tidak if a.get("klasifikasi_tidak_ditemukan") == "Kesalahan Pencatatan"]
    td_lain = [a for a in tidak if a.get("klasifikasi_tidak_ditemukan") != "Kesalahan Pencatatan"]

    tc = len(all_assets)
    tv = sum(sp(a) for a in all_assets)
    # Status stiker dihitung atas SELURUH aset kegiatan (bukan hanya 'Ditemukan')
    # agar 'belum terpasang' mencerminkan aset tak berstiker yang sesungguhnya.
    st_terpasang, st_belum, st_pct = hitung_status_stiker(all_assets)
    circumference = 2 * 3.14159 * 32
    st_dash = circumference
    st_offset = circumference * (1 - st_pct / 100)

    satker_name = _activity_identity(activity, settings)["satker_name"]
    # _member_dict: anggota string era lama tetap tampil bernama, bukan "-"
    tim = [_member_dict(t) for t in (activity.get("tim_peneliti", []) or [])]
    tim_pendukung = [_member_dict(t) for t in (activity.get("tim_pendukung", []) or [])]
    tim_inti = [_member_dict(t) for t in (activity.get("tim_inti", []) or [])]
    tim_pembantu = [_member_dict(t) for t in (activity.get("tim_pembantu", []) or [])]
    pj_nama = activity.get("penanggung_jawab", "") or ""
    pj_jabatan = activity.get("penanggung_jawab_jabatan", "") or ""
    pj_nip = activity.get("penanggung_jawab_nip", "") or ""
    # Jenis nomor (NIP/NI PPPK/NRP/NIK) ikut tercetak di kartu & tabel tim.
    tim, tim_pendukung, tim_inti, tim_pembantu, _pj = await _stempel_nomor_berlabel(
        tim, tim_pendukung, tim_inti, tim_pembantu, [{"nip": pj_nip}])
    pj_nip_berlabel = _pj[0]["nip_berlabel"]

    # Determine if the inventory period is currently active ("ON PROGRESS")
    is_in_progress = False
    tgl_mulai_raw = activity.get("tanggal_mulai", "")
    tgl_selesai_raw = activity.get("tanggal_selesai", "")
    today = datetime.now()
    try:
        from datetime import date as date_type
        def parse_date(d):
            if not d:
                return None
            for dfmt in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%d %B %Y", "%d %b %Y"):
                try:
                    return datetime.strptime(str(d).strip(), dfmt).date()
                except ValueError:
                    continue
            return None
        d_mulai = parse_date(tgl_mulai_raw)
        d_selesai = parse_date(tgl_selesai_raw)
        if d_mulai and d_selesai:
            is_in_progress = d_mulai <= today.date() <= d_selesai
        elif d_mulai and not d_selesai:
            is_in_progress = d_mulai <= today.date()
    except Exception:
        is_in_progress = False

    # Build per-category breakdown (ALL categories, not truncated)
    cat_breakdown = {}
    for a in all_assets:
        cat_code = a.get("category", "")
        cat_label = cat_map.get(cat_code, cat_code or "Tanpa Kategori")
        if cat_label not in cat_breakdown:
            cat_breakdown[cat_label] = {"count": 0, "value": 0, "conditions": {}, "statuses": {}}
        cat_breakdown[cat_label]["count"] += 1
        cat_breakdown[cat_label]["value"] += sp(a)
        cond = a.get("condition", "") or "Belum Dinilai"
        cat_breakdown[cat_label]["conditions"][cond] = cat_breakdown[cat_label]["conditions"].get(cond, 0) + 1
        stat = a.get("inventory_status", "Belum Diinventarisasi")
        cat_breakdown[cat_label]["statuses"][stat] = cat_breakdown[cat_label]["statuses"].get(stat, 0) + 1
    # Sort by count descending
    cat_breakdown_sorted = sorted(cat_breakdown.items(), key=lambda x: x[1]["count"], reverse=True)

    # Build per-location breakdown (ALL locations)
    loc_breakdown = {}
    for a in all_assets:
        loc = a.get("location", "") or "Tanpa Lokasi"
        if loc not in loc_breakdown:
            loc_breakdown[loc] = {"count": 0, "value": 0}
        loc_breakdown[loc]["count"] += 1
        loc_breakdown[loc]["value"] += sp(a)
    loc_breakdown_sorted = sorted(loc_breakdown.items(), key=lambda x: x[1]["count"], reverse=True)

    # Sebaran per unit organisasi, dikelompokkan pada tingkat PUNCAK satkernya.
    # Dulu selalu `eselon1`: pada satker Eselon III seluruh asetnya jatuh ke
    # satu keranjang "Tanpa Eselon I" — satu batang yang tak mengabarkan apa pun
    # kecuali bahwa pertanyaannya salah alamat.
    _es_akar = await eselon_satker(
        str((activity or {}).get("kode_satker") or "").strip())
    _es_lv = ljj.level_kelompok_eselon(
        _es_akar, ljj.level_eselon_berdata(all_assets))
    _es_label = org.label_level(_es_lv) or "Eselon I"
    eselon1_breakdown = {}
    for a in all_assets:
        e1 = a.get(f"eselon{_es_lv}", "") or f"Tanpa {_es_label}"
        if e1 not in eselon1_breakdown:
            eselon1_breakdown[e1] = {"count": 0, "value": 0}
        eselon1_breakdown[e1]["count"] += 1
        eselon1_breakdown[e1]["value"] += sp(a)
    eselon1_breakdown_sorted = sorted(eselon1_breakdown.items(), key=lambda x: x[1]["count"], reverse=True)

    # Build year distribution
    year_breakdown = {}
    for a in all_assets:
        yr = a.get("purchase_date", "") or ""
        yr_str = str(yr)[:4] if len(str(yr)) >= 4 else "Tidak Diketahui"
        if yr_str not in year_breakdown:
            year_breakdown[yr_str] = {"count": 0, "value": 0}
        year_breakdown[yr_str]["count"] += 1
        year_breakdown[yr_str]["value"] += sp(a)
    year_breakdown_sorted = sorted(year_breakdown.items(), key=lambda x: x[0], reverse=True)

    # Document completeness stats
    total_doc_items = 0
    total_doc_checked = 0
    for a in all_assets:
        doc_ck = a.get("document_checklist", []) or []
        total_doc_items += len(doc_ck)
        total_doc_checked += sum(1 for d in doc_ck if d.get("checked"))
    doc_completeness_pct = round(total_doc_checked / total_doc_items * 100, 1) if total_doc_items > 0 else 0

    # Photo coverage stats — aset GridFS-only (photos kosong, blob di
    # photo_gridfs_ids) juga dihitung sebagai "punya foto"
    assets_with_photos = sum(
        1 for a in all_assets
        if (len(a.get("photos") or []) > 0)
        or (len([g for g in (a.get("photo_gridfs_ids") or []) if g]) > 0)
    )
    photo_coverage_pct = round(assets_with_photos / tc * 100, 1) if tc > 0 else 0

    # GPS coverage stats
    assets_with_gps = sum(1 for a in all_assets if a.get("koordinat_latitude") and a.get("koordinat_longitude"))
    gps_coverage_pct = round(assets_with_gps / tc * 100, 1) if tc > 0 else 0

    # Pre-calculate chart bar widths for ALL categories
    # ── Distribusi kategori BERJENJANG ──────────────────────────────────
    #
    # Permintaan pemilik: *"pada laporan eksekutif di distribusi aset, buat
    # agar terbagi menjadi golongan, bidang, kelompok, sub kelompok."*
    #
    # Daftar sebelumnya RATA dan dikelompokkan menurut field `category` — teks
    # bebas dari master kategori. "Kabel" dan "Handy Talky (HT)" berdiri
    # sejajar dengan "Alat Laboratorium Pendidikan", padahal keduanya duduk di
    # cabang kodefikasi yang sama sekali berbeda; daftar itu tak dapat menjawab
    # "berapa banyak Peralatan dan Mesin" tanpa dijumlahkan tangan.
    #
    # Sumbernya kini KODE ASET, yang memang berjenjang: 1 digit Golongan,
    # 3 Bidang, 5 Kelompok, 7 Sub Kelompok. Pengelompokannya memakai penyusun
    # yang sama dengan laporan gabungan satker, jadi kedua laporan tak pernah
    # membelah pohon yang sama dengan dua cara berbeda.
    kodefikasi_ref = await db.kodefikasi.find(
        {}, {"_id": 0, "kode": 1, "uraian": 1}).to_list(60000)
    kode_uraian_exec = {k.get("kode", ""): k.get("uraian", "")
                        for k in kodefikasi_ref}
    cat_hier = [{"name": b["label"], "count": len(b["aset"]),
                 "value": sum(sp(a) for a in b["aset"]), "depth": b["depth"],
                 "jenjang": kod.LEVEL_LABELS[KAT_JENJANG_EKSEKUTIF[b["depth"]]]}
                for b in ljj.baris_hierarki_kode(
                    all_assets,
                    [kod.LEVEL_LENGTHS[lv] for lv in KAT_JENJANG_EKSEKUTIF],
                    lambda a: kod.normalize_kode(a.get("asset_code")),
                    kode_uraian_exec)]
    ljj.tandai_batang_daun(cat_hier)
    # Totalnya dari baris JENJANG TERATAS saja. Menjumlahkan seluruh baris akan
    # menghitung tiap aset empat kali — induk memuat anaknya — dan angka yang
    # empat kali lipat pada baris berjudul "Total" adalah kekeliruan yang
    # paling mudah dipercaya.
    cat_hier_total = {
        "count": sum(b["count"] for b in cat_hier if b["depth"] == 0),
        "value": sum(b["value"] for b in cat_hier if b["depth"] == 0),
    }

    # ── Distribusi lokasi BERJENJANG mengikuti denah ────────────────────
    #
    # Permintaan pemilik: *"lakukan hal yang sama disemua distribusi lokasi
    # sesuai hierarki di peta denah juga dari awal hingga akhir, dan terakhir
    # data lokasi sekarang."*
    #
    # Jenjangnya SELURUH yang benar-benar dipakai denah satker ini — bukan
    # daftar tetap: satker yang hanya menggambar Gedung dan Ruangan tak boleh
    # disodori dua jenjang kosong di antaranya. Field teks `location` menjadi
    # jenjang TERDALAM: denah menjawab "di gedung mana", teks menjawab
    # "tertulis di mana", dan selisih keduanya justru pekerjaan yang tersisa.
    peta_node_exec, lok_level_exec = await _peta_denah(all_assets)
    loc_hier = [{"name": b["label"], "count": len(b["aset"]),
                 "value": sum(sp(a) for a in b["aset"]), "depth": b["depth"]}
                for b in ljj.baris_hierarki_lokasi(
                    all_assets, lok_level_exec, peta_node_exec)]
    ljj.tandai_batang_daun(loc_hier)
    loc_hier_total = {
        "count": sum(b["count"] for b in loc_hier if b["depth"] == 0),
        "value": sum(b["value"] for b in loc_hier if b["depth"] == 0),
    }
    loc_jenjang_label = [_LABEL_DENAH.get(lv, lv) for lv in lok_level_exec]
    if not lok_level_exec and any(ljj.di_luar_denah(a) for a in all_assets):
        loc_jenjang_label.append("Penempatan denah")
    loc_jenjang_label.append("Lokasi tercatat")

    # Year chart data (sorted by year ascending for chart)
    year_sorted_asc = sorted(year_breakdown.items(), key=lambda x: x[0])
    yr_max_count = max((y[1]["count"] for y in year_sorted_asc), default=1)
    year_chart = [{"name": y[0], "count": y[1]["count"], "value": y[1]["value"], "bar_pct": round(y[1]["count"] / yr_max_count * 100)} for y in year_sorted_asc]

    # Eselon chart
    e1_max = max((e[1]["count"] for e in eselon1_breakdown_sorted), default=1)
    # Nama unit DIBAWA UTUH. Dulu dipotong 25 huruf, dan potongan itu membuang
    # justru bagian yang membedakan: "Kedeputian Bidang Transformasi Hijau dan
    # Digital" dan "Kedeputian Bidang Transparansi" sama-sama menjadi
    # "Kedeputian Bidang Trans…". Lebar kolom labelnya kini dihitung dari isi
    # (lihat `lbl_eselon_px`), jadi tak ada lagi yang perlu dipotong.
    eselon_chart = [{"name": e[0], "count": e[1]["count"], "value": e[1]["value"], "bar_pct": round(e[1]["count"] / e1_max * 100)} for e in eselon1_breakdown_sorted[:10]]

    # Distribusi per PENGGUNA (key = NIP/NIK, tampil nama; terhubung master
    # pegawai). Aturan scope satker ada di `_peta_pegawai_kegiatan`.
    peg_master = await _peta_pegawai_kegiatan(activity, all_assets)
    pengguna_rows, pengguna_ringkas = distribusi_pengguna(all_assets, peg_master)
    # Pengguna luar dibagi tersendiri SESUDAH pengguna internal; jalur eselon
    # organisasi lain tak dilebur ke pohon satker ini.
    _peg_luar = [r for r in pengguna_rows
                 if r.get("kelompok") in ("eksternal", "pihak_ketiga")]
    pengguna_rows = [r for r in pengguna_rows
                     if r.get("kelompok") not in ("eksternal", "pihak_ketiga")]
    # ── Pengguna DIBAGI menurut jalur eselon unit kerjanya ──────────────
    #
    # Permintaan pemilik: *"pada bagian unit kerja menjadi pembagi row langsung
    # mulai dari eselon I-V sesuai satker menginduk kemana."* Kolom "Unit
    # Kerja" yang berulang di tiap baris memakan lebar tanpa menambah
    # keterangan — nama Direktorat yang sama tercetak dua puluh kali. Sebagai
    # PEMBAGI ia tercetak sekali, dan lebarnya kembali ke nama serta jabatan.
    #
    # Pembaginya MULAI dari puncak satkernya, bukan dari Eselon I. Jenjang di
    # ATAS puncak satker sama isinya untuk seluruh baris laporan ini — pada
    # satker Eselon III, "DITJEN X › KANWIL Y" tercetak sebagai dua baris
    # pembagi yang memuat semua orang, memakan tinggi halaman tanpa membagi
    # apa pun. Puncaknya diambil lewat aturan yang sama dengan ringkasan
    # eksekutif (`level_kelompok_eselon`), termasuk mundurnya ke tingkat
    # terdangkal yang berdata bila puncak yang dinyatakan ternyata kosong.
    _peg_berdata = ljj.level_eselon_berdata(pengguna_rows)
    _peg_akar = ljj.level_kelompok_eselon(_es_akar, _peg_berdata)
    _peg_levels = [lv for lv in _peg_berdata if lv >= _peg_akar]
    pengguna_hier = ljj.baris_hierarki_pengguna(
        [{**r, "nama": (r["nama"] or ""), "jabatan": (r["jabatan"] or "")}
         for r in pengguna_rows], _peg_levels)
    ljj.tandai_batang_daun(pengguna_hier)
    _hier_luar = ljj.baris_hierarki_pengguna_luar(_peg_luar)
    # Batang ditandai PER kelompok luar: kedalaman daunnya berbeda (Daerah
    # punya satu jenjang lebih), dan menandai sekaligus hanya memberi batang
    # pada kelompok yang terdalam.
    _awal = [i for i, b in enumerate(_hier_luar) if b["depth"] == 0] + [len(_hier_luar)]
    for _a, _z in zip(_awal, _awal[1:]):
        ljj.tandai_batang_daun(_hier_luar[_a:_z])
    pengguna_hier = pengguna_hier + _hier_luar
    for b in pengguna_hier:
        b["value_fmt"] = fmt(b["value"])
    pengguna_jenjang_label = [_LABEL_ESELON.get(lv, str(lv))
                              for lv in _peg_levels] + ["Pengguna"]
    pengguna_total = {
        "count": sum(b["count"] for b in pengguna_hier if b["depth"] == 0),
        "value": sum(b["value"] for b in pengguna_hier if b["depth"] == 0),
    }
    # Tabel pengguna TANPA catatan kaki (permintaan pemilik 30 Nov 2026: "hapus
    # saja keterangan yang ada di bawah tabel distribusi per pengguna"). Penanda
    # "(belum terdaftar)" pada baris & jenis nomor di depan angka sudah
    # menjelaskan dirinya; cacah ringkasnya tetap ada di `pengguna_ringkas`.

    # Status pie chart data (for SVG donut)
    status_pie = []
    status_items = [
        ("Ditemukan", len(ditemukan), "#22c55e"),
        ("Tidak Ditemukan", len(tidak), "#ef4444"),
        ("Berlebih", len(berlebih), "#f59e0b"),
        ("Sengketa", len(sengketa), "#a855f7"),
        ("Belum Inventarisasi", len(belum), "#94a3b8"),
    ]
    cumulative_pct = 0
    for name, count, color in status_items:
        if count > 0:
            p = round(count / tc * 100, 1) if tc > 0 else 0
            status_pie.append({"name": name, "count": count, "pct": p, "color": color, "offset": cumulative_pct})
            cumulative_pct += p

    # Condition pie chart data
    condition_pie = []
    cond_items = [
        ("Baik", len(baik), "#22c55e"),
        ("Rusak Ringan", len(rr), "#f59e0b"),
        ("Rusak Berat", len(rb), "#ef4444"),
    ]
    cond_total = len(ditemukan)
    cond_cumulative = 0
    for name, count, color in cond_items:
        if count > 0:
            p = round(count / cond_total * 100, 1) if cond_total > 0 else 0
            condition_pie.append({"name": name, "count": count, "pct": p, "color": color, "offset": cond_cumulative})
            cond_cumulative += p

    # ── Kondisi aset per KELOMPOK kodefikasi ───────────────────────────
    #
    # Permintaan pemilik: *"Kondisi Aset Per Kategori ditampilkan semua dan
    # disesuaikan lagi hanya ditampilkan per kelompok saja sudah cukup."*
    #
    # Sumbernya dulu field `category` — teks bebas dari master kategori — dan
    # daftarnya dipotong di delapan teratas. Dua-duanya menyembunyikan: teks
    # bebas memecah satu kelompok barang menjadi beberapa baris yang ejaannya
    # berbeda, dan pemotongan menyembunyikan kelompok yang justru paling ingin
    # dilihat pada satker besar.
    #
    # Kini kunci pengelompokannya KODE, pada jenjang Kelompok (5 digit) —
    # jenjang yang sama dengan yang dipakai halaman Distribusi Kategori — dan
    # seluruh kelompok ditampilkan. Daftar yang lebih panjang daripada selembar
    # dipecah antar-lembar, bukan dipotong.
    _PJG_KELOMPOK = kod.LEVEL_LENGTHS[KONDISI_JENJANG_KELOMPOK]
    _kelompok = {}
    for a in all_assets:
        _kode = kod.normalize_kode(a.get("asset_code")) or ""
        _k = _kode[:_PJG_KELOMPOK] if len(_kode) >= _PJG_KELOMPOK else ""
        g = _kelompok.get(_k)
        if g is None:
            g = _kelompok[_k] = {"count": 0, "conditions": {}}
        g["count"] += 1
        _cond = a.get("condition", "") or "Belum Dinilai"
        g["conditions"][_cond] = g["conditions"].get(_cond, 0) + 1

    def _nama_kelompok(kode):
        if not kode:
            return ljj.TANPA_KODE
        uraian = (kode_uraian_exec.get(kode) or "").strip()
        return f"{kode} — {uraian}" if uraian else kode

    cond_by_cat = []
    for _k, _g in sorted(_kelompok.items(),
                         key=lambda x: (-x[1]["count"], x[0] or "\uffff")):
        _c, _n = _g["conditions"], _g["count"]
        cond_by_cat.append({
            # Nama DIBAWA UTUH — dulu dipotong 20 huruf, sehingga
            # "Alat Laboratorium Pendidikan" tercetak "Alat Laboratorium Pe".
            "name": _nama_kelompok(_k),
            "total": _n,
            "baik": _c.get("Baik", 0),
            "rr": _c.get("Rusak Ringan", 0),
            "rb": _c.get("Rusak Berat", 0),
            "baik_pct": round(_c.get("Baik", 0) / _n * 100) if _n > 0 else 0,
            "rr_pct": round(_c.get("Rusak Ringan", 0) / _n * 100) if _n > 0 else 0,
            "rb_pct": round(_c.get("Rusak Berat", 0) / _n * 100) if _n > 0 else 0,
        })

    # ── Tata letak halaman "Analisis Lanjutan, Tim & Cakupan Data" ─────
    #
    # Permintaan pemilik: *"jadikan smart semua dalam mengatur posisinya
    # masing-masing menyesuaikan bagaimana caranya berbagi dan mengalah untuk
    # menampilkan informasi sebaik mungkin tanpa harus melanjutkan ke halaman
    # kedua dengan memaksimalkan A4 yang ada tanpa harus menggunakan '…'."*
    #
    # Tiga hal dihitung di sini, dan ketiganya dulu dipatok di templat:
    # lebar kolom label (dari isinya), tinggi tiap blok (dari cacah barisnya),
    # dan pasangan blok yang berbagi baris (dari tingginya).
    _KAR_LABEL_7_5 = lkl.LEBAR_KAR_7PX * 7.5 / 7.0   # huruf label 7.5px

    def _lebar_label(nama, lebar_baris, sisa_tetap, kar, bagian=0.62):
        """Lebar kolom label: secukupnya isi, tak melewati jatah barisnya.

        Dipatok 100px, nama unit yang panjang terpotong; dipatok selebar nama
        terpanjang, palangnya tinggal secuil dan grafiknya berhenti
        membandingkan apa pun. Karena itu ia isi-yang-dibutuhkan, DIBATASI
        bagian dari lebar yang tersisa setelah palang dan angkanya.
        """
        butuh = max((len(str(n or "")) * kar for n in nama), default=0.0)
        maks = max(40.0, (float(lebar_baris) - sisa_tetap) * bagian)
        return round(max(40.0, min(butuh + 8.0, maks)), 1)

    def _baris_label(nama, px, kar):
        return [lkl.baris_teks(n, px, kar) for n in nama]

    _isi_separuh = lbk.lebar_lajur(2) - lbk.SISIPAN_BOX
    _isi_penuh = lbk.LEBAR_ISI - lbk.SISIPAN_BOX
    #: Lebar tetap tiap baris palang: kolom angka + palang minimum + jarak.
    _SISA_HBAR = 40.0 + 60.0 + 8.0
    _SISA_SBAR = 30.0 + 60.0 + 8.0

    def _rencana_analisis(kondisi):
        """`(rencana, kolom_kartu_peneliti)` untuk daftar kondisi sepanjang itu."""
        kolom_kartu = min(len(tim) or 1, 3)
        _lbl_th = _lebar_label([y["name"] for y in year_chart], _isi_separuh,
                               _SISA_HBAR, _KAR_LABEL_7_5)
        _lbl_es = _lebar_label([e["name"] for e in eselon_chart], _isi_separuh,
                               _SISA_HBAR, _KAR_LABEL_7_5)
        _lbl_kd = _lebar_label([c["name"] for c in kondisi], _isi_penuh,
                               _SISA_SBAR, lkl.LEBAR_KAR_7PX)
        blok = []
        if year_chart:
            blok.append(lbk.blok("tahun", lbk.tinggi_daftar_bar(_baris_label(
                [y["name"] for y in year_chart], _lbl_th, _KAR_LABEL_7_5)),
                separuh=True))
        if eselon_chart:
            blok.append(lbk.blok("eselon", lbk.tinggi_daftar_bar(_baris_label(
                [e["name"] for e in eselon_chart], _lbl_es, _KAR_LABEL_7_5)),
                separuh=True))
        if kondisi and len(ditemukan) > 0:
            # Seluruh kelompok ditampilkan, jadi daftarnya dapat jauh melebihi
            # satu lembar — bloknya harus dapat dipecah, bukan dipotong.
            blok.append(lbk.blok_kondisi("kondisi", _baris_label(
                [c["name"] for c in kondisi], _lbl_kd, lkl.LEBAR_KAR_7PX)))
        if status_pie:
            blok.append(lbk.blok("status", lbk.tinggi_donut(), separuh=True))
            blok.append(lbk.blok("cakupan", lbk.tinggi_cakupan(3), separuh=True))
        # Penanggung Jawab dan Tim Peneliti sama-sama kartu pendek, jadi
        # keduanya ditaruh berurutan agar dapat berbagi satu baris.
        if pj_nama:
            blok.append(lbk.blok("pj", lbk.tinggi_tim_kartu(1), separuh=True))
        if tim:
            blok.append(lbk.blok("peneliti", lbk.tinggi_tim_kartu(
                -(-len(tim) // kolom_kartu)), separuh=True))
        # Dua blok ini BOLEH dipecah antar-lembar: daftar tim bisa jauh lebih
        # panjang daripada satu lembar, dan blok yang tak dapat dipecah
        # ditempatkan utuh lalu sisanya terpotong senyap.
        #
        # Tinggi TIAP baris dihitung dari isinya: anggota berjabatan panjang
        # menempati dua-tiga baris, dan menganggap semuanya sebaris membuat
        # blok tim ditaksir jauh lebih pendek daripada yang tergambar.
        def _baris_anggota(anggota, ketua=True):
            return [lbk.baris_teks_anggota(
                (("Ketua Tim" if a.get("is_ketua") else "Anggota") if ketua else "",
                 a.get("nama"), a.get("jabatan"), a.get("nip_berlabel"), a.get("unit")))
                for a in anggota]

        def _baris_pendukung(anggota):
            return [lbk.baris_teks_anggota(
                (a.get("nama"), a.get("jabatan"), a.get("nip_berlabel"),
                 a.get("dari_pihak")), lbk.LEBAR_KOLOM_PENDUKUNG)
                for a in anggota]

        if tim_inti or tim_pembantu:
            blok.append(lbk.blok_tabel_tim("tim_internal", [
                ("Tim Inti (Pelaksana)", "tim_inti", _baris_anggota(tim_inti)),
                ("Tim Pembantu", "tim_pembantu", _baris_anggota(tim_pembantu))]))
        if tim_pendukung:
            blok.append(lbk.blok_tabel_tim("pendukung", [
                ("", "tim_pendukung", _baris_pendukung(tim_pendukung))]))
        return (lbk.rencana_blok(blok), kolom_kartu,
                {"tahun": _lbl_th, "eselon": _lbl_es, "kondisi": _lbl_kd})

    # Daftar kondisi tak lagi ditumbuhkan bertahap: ia memang memuat SELURUH
    # kelompok sejak awal, dan yang tak muat dipecah ke lembar berikutnya
    # alih-alih disembunyikan.
    rencana_analisis, kolom_kartu_peneliti, _lbl = _rencana_analisis(cond_by_cat)
    lbl_tahun_px, lbl_eselon_px, lbl_kondisi_px = (
        _lbl["tahun"], _lbl["eselon"], _lbl["kondisi"])

    simpulan = []
    if tc > 0:
        simpulan.append({"color": "#1e40af", "text": f"Dari <strong>{tc} NUP</strong> BMN senilai <strong>Rp {fmt(tv)}</strong>, sebanyak <strong>{pct(len(ditemukan), tc)}%</strong> ({len(ditemukan)} NUP) berhasil ditemukan."})
        if len(tidak) > 0:
            simpulan.append({"color": "#ef4444", "text": f"<strong>{len(tidak)} NUP</strong> (Rp {fmt(sum(sp(a) for a in tidak))}) tidak ditemukan: <strong>{len(td_kes)}</strong> kesalahan pencatatan, <strong>{len(td_lain)}</strong> tidak ditemukan fisik."})
        if len(berlebih) > 0:
            simpulan.append({"color": "#f59e0b", "text": f"<strong>{len(berlebih)} NUP</strong> BMN berlebih senilai <strong>Rp {fmt(sum(sp(a) for a in berlebih))}</strong>. Akan didaftarkan ke Daftar BMN."})
        if len(sengketa) > 0:
            simpulan.append({"color": "#a855f7", "text": f"<strong>{len(sengketa)} NUP</strong> BMN dalam sengketa senilai <strong>Rp {fmt(sum(sp(a) for a in sengketa))}</strong>. Koordinasi bagian hukum diperlukan."})
        if len(belum) > 0:
            simpulan.append({"color": "#94a3b8", "text": f"<strong>{len(belum)} NUP</strong> ({pct(len(belum), tc)}%) belum diinventarisasi. Perlu tindak lanjut segera."})
        if tc > 0:
            simpulan.append({"color": "#22c55e", "text": f"Stiker terpasang pada <strong>{st_terpasang} dari {tc}</strong> NUP (<strong>{st_pct}%</strong>). {f'Masih ada <strong>{st_belum}</strong> NUP belum dipasang stiker.' if st_belum > 0 else 'Seluruh BMN sudah terpasang stiker.'}"})
        simpulan.append({"color": "#0ea5e9", "text": f"Kelengkapan dokumen: <strong>{doc_completeness_pct}%</strong> terisi. Dokumentasi foto: <strong>{photo_coverage_pct}%</strong> aset terfoto. GPS: <strong>{gps_coverage_pct}%</strong> terkoordinat."})
        if is_in_progress:
            simpulan.append({"color": "#f97316", "text": "<strong>CATATAN:</strong> Laporan ini dibuat saat periode inventarisasi <strong>masih berlangsung</strong>. Data dapat berubah hingga periode berakhir."})
        simpulan.append({"color": "#0f172a", "text": "Seluruh hasil inventarisasi didokumentasikan dalam <strong>LHI</strong> (BAHI, RHI, 6 DBHI, Surat Pernyataan)."})

    asset_rows = []
    asset_groups = []
    # Loop mahal (fallback GridFS per aset) — dilewati bila pemanggil hanya
    # butuh halaman ringkasan (executive-summary-html/pdf, data-info). Bila
    # row_slice diberikan, HANYA aset halaman itu yang di-embed fotonya (cegah
    # OOM pada kegiatan berisi ratusan ribu aset).
    if with_asset_rows:
        if data_group_by == "psp":
            if data_user is None:
                raise ValueError("Pengelompokan PSP memerlukan lingkup pengguna")
            from routes.assets import lengkapi_psp
            await lengkapi_psp(all_assets, data_user)
        _rows_src, asset_groups = dap.irisan_kelompok(
            all_assets, data_group_by, row_slice, kode_uraian_exec, peg_master,
            format_tanggal=_fmt_tanggal_id)
    else:
        _rows_src = []
    desain_per_aset = {}
    if tata_letak == "marker_khusus" or "id_tiang" in detail_fields:
        for a in _rows_src:
            desain = desain_rambu(a)
            if desain:
                desain_per_aset[a["id"]] = desain
    khusus = tata_letak == "marker_khusus" and bool(desain_per_aset)
    gambar_marker = khusus and _pilih_kolom(detail_fields, "marker_tiang")
    tampil_foto = _pilih_kolom(detail_fields, "foto")
    tampil_stiker = _pilih_kolom(detail_fields, "stiker")
    koleksi_tiang, galeri, sudah_punya_sampul = {}, {}, set()
    for a in _rows_src:
        desain = desain_per_aset.get(a.get("id"))
        kunci_tiang = identitas_tiang(a, desain) if desain else None
        id_tiang = nomor_tiang(kunci_tiang) if kunci_tiang else ""
        if khusus and desain:
            koleksi_tiang.setdefault(kunci_tiang, DaftarTiang()).tambah(a, desain)
            if gambar_marker:
                await muat_galeri(db, galeri, a.get("marker_pin"))
        pakai_sampul = tampil_foto and (not khusus or kunci_tiang not in sudah_punya_sampul)
        photos = (a.get("photos", []) or []) if pakai_sampul or tampil_stiker else []
        cover_idx = a.get("thumbnail_index", 0) or 0
        photo_url = None
        if pakai_sampul and photos:
            photo_url = photos[cover_idx] if cover_idx < len(photos) else photos[0]
        stiker_idx = a.get("stiker_photo_index") if tampil_stiker else None
        stiker_url = photos[stiker_idx] if stiker_idx is not None and photos and stiker_idx < len(photos) else None
        # Fallback GridFS: aset hasil migrasi (photos kosong) — ambil blob pada
        # indeks yang sama (di-clamp), downscale 640px agar WeasyPrint hemat
        # memori. Gagal → photo_url "" (template menampilkan "No Foto").
        if not photos and (pakai_sampul or stiker_idx is not None):
            try:
                gids = [g for g in (a.get("photo_gridfs_ids") or []) if g]
                if pakai_sampul and gids:
                    gidx = max(0, min(int(cover_idx), len(gids) - 1))
                    photo_url = await _gridfs_photo_data_uri(gids[gidx]) or ""
                if gids and not stiker_url and stiker_idx is not None:
                    sidx = max(0, min(int(stiker_idx), len(gids) - 1))
                    stiker_url = await _gridfs_photo_data_uri(gids[sidx]) or None
            except Exception as e:
                logger.debug(f"[reports] fallback GridFS aset {a.get('id')} gagal: {e}")
                photo_url = photo_url or ""
        if khusus and photo_url and kunci_tiang:
            sudah_punya_sampul.add(kunci_tiang)

        inv_status = a.get("inventory_status") or "Belum Diinventarisasi"
        condition = a.get("condition", "") or ""
        cond_badge, cond_class = "", ""
        if inv_status == "Ditemukan" and condition:
            cond_map = {"Baik": ("Baik", "badge-baik"), "Rusak Ringan": ("R.Ringan", "badge-ringan"), "Rusak Berat": ("R.Berat", "badge-berat")}
            if condition in cond_map:
                cond_badge, cond_class = cond_map[condition]
        stat_map = {"Ditemukan": ("Ditemukan", "badge-ditemukan"), "Tidak Ditemukan": ("Tidak Ditemukan", "badge-tidak"), "Berlebih": ("Berlebih", "badge-berlebih"), "Sengketa": ("Sengketa", "badge-sengketa")}
        stat_badge, stat_class = stat_map.get(inv_status, (inv_status, ""))

        # status_detail is server-built HTML (marked Markup below so autoescape
        # leaves the wrapper tags intact). The interpolated USER values are still
        # escaped individually via markupsafe.escape so a crafted asset field
        # (e.g. pihak_bersengketa="<script>") can't inject markup.
        from markupsafe import escape as _esc
        detail_parts = []
        if inv_status == "Tidak Ditemukan":
            klas = a.get("klasifikasi_tidak_ditemukan", "")
            sub = a.get("sub_klasifikasi", "")
            if klas: detail_parts.append(f'<div class="cell-sub"><span class="label">Klasifikasi:</span> {_esc(klas)}</div>')
            if sub: detail_parts.append(f'<div class="cell-sub"><span class="label">Sub:</span> {_esc(sub)}</div>')
        elif inv_status == "Berlebih":
            asal = a.get("asal_usul_berlebih", "")
            if asal: detail_parts.append(f'<div class="cell-sub"><span class="label">Asal:</span> {_esc(asal)}</div>')
        elif inv_status == "Sengketa":
            perkara = a.get("nomor_perkara", "")
            pihak = a.get("pihak_bersengketa", "")
            if perkara: detail_parts.append(f'<div class="cell-sub"><span class="label">Perkara:</span> {_esc(perkara)}</div>')
            if pihak: detail_parts.append(f'<div class="cell-sub"><span class="label">Pihak:</span> {_esc(pihak)}</div>')
        if inv_status == "Ditemukan" and condition == "Rusak Berat":
            tl = a.get("tindak_lanjut", "")
            if tl: detail_parts.append(f'<div class="cell-sub"><span class="label">Tindak Lanjut:</span> {_esc(tl)}</div>')

        detail_lines = [{"label": label, "value": str(a[field]).strip()}
                        for key, label, field in EXEC_DETAIL_FIELDS
                        if key in detail_fields and str(a.get(field) or "").strip()]

        doc_ck = a.get("document_checklist", []) or []
        checked = [d.get("name", "") for d in doc_ck if d.get("checked")]
        kelengkapan = ", ".join(checked) if checked else "-"
        year = a.get("purchase_date", "") or ""
        if len(str(year)) >= 4: year = str(year)[:4]
        lat = a.get("koordinat_latitude", "") or ""
        lng = a.get("koordinat_longitude", "") or ""
        coords = f"{lat}, {lng}" if lat and lng else ""
        brand = a.get("brand", "") or ""
        model = a.get("model", "") or ""

        asset_rows.append({
            "asset_code": a.get("asset_code", "-"), "nup": a.get("NUP", "-"),
            "category_label": cat_map.get(a.get("category", ""), a.get("category", "-")) or "-",
            "asset_name": a.get("asset_name", "-") or "-", "brand_model": f"{brand} {model}".strip() or "-",
            "eselon1": a.get("eselon1", "") or "", "eselon2": a.get("eselon2", "") or "",

            "year": year or "-", "value_fmt": fmt(sp(a)),
            "condition_badge": cond_badge, "condition_badge_class": cond_class,
            "status_badge": stat_badge, "status_badge_class": stat_class,
            "status_detail": Markup("\n".join(detail_parts)) if detail_parts else "",
            "location": a.get("location", "") or "-", "user": a.get("user", "") or "-",
            "coords": coords, "kelengkapan": kelengkapan,
            "notes": (a.get("notes", "") or a.get("kronologis", "") or "-"),
            "photo_url": photo_url, "stiker_url": stiker_url,
            "id_tiang": id_tiang,
            **({"kunci_tiang": kunci_tiang, "nilai": sp(a), "kondisi": condition, "status": a.get("status", "")}
               if khusus else {}),
            "detail_lines": detail_lines,
        })

    marker_groups = []
    if khusus:
        rentang = asset_groups or [{"start": 0, "end": len(asset_rows), "offset": row_slice[0] if row_slice else 0}]
        for g in rentang:
            rows = await asyncio.to_thread(
                baris_pdf_marker, asset_rows[g["start"]:g["end"]], koleksi_tiang,
                galeri, _compact_nup_ranges, gambar_marker=gambar_marker)
            marker_groups.append({**g, "assets": rows})
    semua_baris_marker = [a for g in marker_groups for a in g["assets"]]

    items_per_page = 140  # 70 per kolom * 2 kolom — selaras template (>=148 meluber)
    # ── Rencana tata letak tiap tabel distribusi ────────────────────────
    #
    # Permintaan pemilik: *"pastikan benar benar tidak ada batas terbuang sia
    # sia di ukuran A4 hingga mencapai footer terlebih dahulu di semua
    # distribusi, agar dibuat smart juga apabila melebihi sudah maka berganti
    # 2 kolom dengan Barchart yang menghilang agar cukup, baru lanjutkan ke
    # halaman kedua apabila memang tidak cukup lagi."*
    #
    # Dihitung SEKALI di sini, bukan diputuskan template: template yang
    # memutuskan sendiri jumlah kolomnya akan berbeda pendapat dengan
    # penghitung halaman, dan "Hal 2 dari 3" pada kop lalu berbohong.
    _teks_nama = lkl.tinggi_dari_teks(lambda b: b.get("name") or "")
    rencana_kat = lkl.rencana_kolom(cat_hier, _teks_nama)
    rencana_lok = lkl.rencana_kolom(loc_hier, _teks_nama)
    rencana_peg = lkl.rencana_kolom(
        pengguna_hier, lkl.tinggi_pengguna,
        catatan_px=lkl.TINGGI_LEGENDA_IKON)
    cat_pages = len(rencana_kat["halaman"])
    loc_pages = len(rencana_lok["halaman"])
    peg_pages = len(rencana_peg["halaman"])

    # Split asset rows into pages (max 18 per page to avoid WeasyPrint table-break bug)
    assets_per_page = 18
    asset_pages = []
    for i in range(0, len(asset_rows), assets_per_page):
        asset_pages.append(asset_rows[i:i + assets_per_page])

    # Halaman template ringkasan: 1 sampul + 1 ringkasan + halaman kategori +
    # halaman lokasi + 1 analisis lanjutan/tim. Data per aset TIDAK ada di
    # template ini (diunduh terpisah via executive-data-pdf) — dulu ikut
    # dihitung sehingga "Halaman 2 dari N" selalu terlalu besar.
    total_pages = (2 + cat_pages + loc_pages + peg_pages
                   + len(rencana_analisis["halaman"]))

    # ── LINIMASA "PROGRES INVENTARISASI" ────────────────────────────────
    #
    # Permintaan pemilik: *"pada laporan eksekutif aset berikan linimasa
    # seperti di laporan gabungan, persis seperti tampilan Progres
    # Inventarisasi-nya, hanya ditempatkan di bagian halaman 2 Ringkasan
    # Eksekutif."*
    #
    # Perhitungan yang SAMA PERSIS dengan laporan gabungan — satu modul, bukan
    # salinan. Bedanya hanya lingkupnya: di sini satu kegiatan, di sana seluruh
    # kegiatan satker. Grafik yang dihitung dua kali dengan dua rumus adalah
    # dua angka yang harus sama selamanya, dan yang kedua tak pernah ikut
    # diperbaiki.
    _lini = llm.hitung([activity], all_assets)
    linimasa = _lini["baris"]

    return {
        "linimasa": linimasa,
        "linimasa_ada": _lini["ada"],
        "tahun_linimasa": _lini["tahun"],
        "linimasa_stok_awal": _lini["stok_awal"],
        "linimasa_akhir_tercatat": _lini["akhir_tercatat"],
        "linimasa_akhir_diperiksa": _lini["akhir_diperiksa"],
        "linimasa_akhir_belum": _lini["akhir_belum"],
        "linimasa_bulan_terakhir": _lini["bulan_terakhir"],
        "linimasa_tahun_berjalan": _lini["tahun_berjalan"],
        "linimasa_janggal": _lini["janggal"],
        "linimasa_perkiraan": _lini["perkiraan"],
        "linimasa_pct_stempel": _lini["pct_stempel"],
        "logo_url": settings.get("logo_url", ""),
        "nama_instansi": settings.get("nama_instansi", ""),
        "nama_unit": settings.get("nama_unit_organisasi", ""),
        "alamat_instansi": str(settings.get("alamat_instansi", "") or "").replace("\n", " • "),
        "tahun_anggaran": settings.get("tahun_anggaran", ""),
        # Filter layar yang diterapkan (kosong = seluruh kegiatan) — dicetak
        # di laporan supaya pembaca tahu ini data tersaring.
        "filter_aktif": bool(filter_aset and filter_aset.aktif),
        "filter_ringkas": (filter_aset.ringkasan if filter_aset else ""),
        "satker_name": satker_name,
        "nomor_sk": activity.get("nomor_surat") or "-",
        "tgl_mulai": _fmt_tanggal_id(activity.get("tanggal_mulai")) or "-",
        "tgl_selesai": _fmt_tanggal_id(activity.get("tanggal_selesai")) or "-",
        "tanggal_cetak": _fmt_tanggal_id(datetime.now()),
        "total_count": tc, "total_value_fmt": fmt(tv),
        "cnt_ditemukan": len(ditemukan), "val_ditemukan_fmt": fmt(sum(sp(a) for a in ditemukan)), "pct_ditemukan": pct(len(ditemukan), tc),
        "cnt_tidak": len(tidak), "val_tidak_fmt": fmt(sum(sp(a) for a in tidak)), "pct_tidak": pct(len(tidak), tc),
        "cnt_berlebih": len(berlebih), "val_berlebih_fmt": fmt(sum(sp(a) for a in berlebih)), "pct_berlebih": pct(len(berlebih), tc),
        "cnt_sengketa": len(sengketa), "val_sengketa_fmt": fmt(sum(sp(a) for a in sengketa)), "pct_sengketa": pct(len(sengketa), tc),
        "cnt_belum": len(belum), "val_belum_fmt": fmt(sum(sp(a) for a in belum)), "pct_belum": pct(len(belum), tc),
        "cnt_baik": len(baik), "val_baik_fmt": fmt(sum(sp(a) for a in baik)), "pct_baik": pct(len(baik), tc),
        "cnt_rusak_ringan": len(rr), "val_rusak_ringan_fmt": fmt(sum(sp(a) for a in rr)), "pct_rusak_ringan": pct(len(rr), tc),
        "cnt_rusak_berat": len(rb), "val_rusak_berat_fmt": fmt(sum(sp(a) for a in rb)), "pct_rusak_berat": pct(len(rb), tc),
        "cnt_td_kes": len(td_kes), "val_td_kes_fmt": fmt(sum(sp(a) for a in td_kes)), "pct_td_kes": pct(len(td_kes), tc),
        "cnt_td_lain": len(td_lain), "val_td_lain_fmt": fmt(sum(sp(a) for a in td_lain)), "pct_td_lain": pct(len(td_lain), tc),
        "pct_baik_of_found": round(len(baik) / len(ditemukan) * 100, 1) if len(ditemukan) > 0 else 0,
        "pct_rr_of_found": round(len(rr) / len(ditemukan) * 100, 1) if len(ditemukan) > 0 else 0,
        "pct_rb_of_found": round(len(rb) / len(ditemukan) * 100, 1) if len(ditemukan) > 0 else 0,
        "stiker_terpasang": st_terpasang, "stiker_belum": st_belum, "stiker_pct": st_pct,
        "stiker_dash": f"{circumference:.2f}", "stiker_offset": f"{st_offset:.2f}",
        # simpulan[].text is trusted server-built HTML (only counts/percentages
        # interpolated) → Markup so autoescape keeps the <strong> tags.
        "simpulan": [{**s, "text": Markup(s["text"])} for s in simpulan],
        "tim": tim, "tim_pendukung": tim_pendukung,
        "tim_inti": tim_inti, "tim_pembantu": tim_pembantu,
        "pj_nama": pj_nama, "pj_jabatan": pj_jabatan, "pj_nip": pj_nip,
        "pj_nip_berlabel": pj_nip_berlabel,
        "rencana_analisis": rencana_analisis,
        # Irisan tabel tim datang dari rencananya; datanya diambil templat
        # lewat kunci ini, supaya potongan dan isinya mustahil berbeda sumber.
        "data_tim": {"tim_inti": tim_inti, "tim_pembantu": tim_pembantu,
                     "tim_pendukung": tim_pendukung},
        "lebar_kolom_tim": lbk.LEBAR_KOLOM_TIM,
        "lebar_kolom_pendukung": lbk.LEBAR_KOLOM_PENDUKUNG,
        "kolom_kartu_peneliti": kolom_kartu_peneliti,
        "lbl_tahun_px": lbl_tahun_px, "lbl_eselon_px": lbl_eselon_px,
        "lbl_kondisi_px": lbl_kondisi_px,
        "assets": asset_rows, "asset_pages": asset_pages, "total_pages": total_pages,
        "baris_marker": semua_baris_marker,
        "marker_groups": marker_groups,
        "kolom_marker": _kolom_pdf(KOLOM_MARKER_KHUSUS, semua_baris_marker, detail_fields),
        "kolom_data_aset": _kolom_pdf(KOLOM_DATA_ASET, asset_rows, detail_fields),
        "ada_marker": any(RAMBU.cocok(a.get("asset_code")) for a in all_assets),
        "data_group_label": dap.GROUP_OPTIONS.get(data_group_by, ""),
        "asset_groups": [{**g, "assets": asset_rows[g["start"]:g["end"]]}
                         for g in asset_groups],
        "asset_count": len(all_assets),
        "is_in_progress": is_in_progress,
        "cat_breakdown": cat_breakdown_sorted,
        "loc_breakdown": loc_breakdown_sorted,
        "eselon1_breakdown": eselon1_breakdown_sorted,
        # Judul panelnya ikut menyebut tingkat yang benar-benar dikelompokkan;
        # judul "Per Eselon I" di atas batang Eselon III adalah keterangan yang
        # keliru, dan keterangan keliru lebih buruk daripada tak ada.
        "eselon_label": _es_label,
        "year_breakdown": year_breakdown_sorted,
        "doc_completeness_pct": doc_completeness_pct,
        "photo_coverage_pct": photo_coverage_pct,
        "gps_coverage_pct": gps_coverage_pct,
        "assets_with_photos": assets_with_photos,
        "assets_with_gps": assets_with_gps,
        # Fungsi murni ikut dititipkan supaya templat tak menghitung sendiri
        # jalur induk sebuah baris — aritmetika di dalam Jinja tak dapat diuji.
        "jalur_induk": lkl.jalur_induk,
        "rencana_kat": rencana_kat, "rencana_lok": rencana_lok,
        "rencana_peg": rencana_peg,
        # Ikon kelompok pengguna (PGW-09) — dari data/ikon_kelompok.json.
        "ikon_svg": ikon_kelompok.peta_svg(8),
        "legenda_ikon": ikon_kelompok.legenda(8),
        "cat_hier": cat_hier, "cat_hier_total": cat_hier_total,
        "kat_jenjang_label": [kod.LEVEL_LABELS[lv]
                              for lv in KAT_JENJANG_EKSEKUTIF],
        "loc_hier": loc_hier, "loc_hier_total": loc_hier_total,
        "loc_jenjang_label": loc_jenjang_label,
        "year_chart": year_chart,
        "eselon_chart": eselon_chart,
        "pengguna_hier": pengguna_hier, "pengguna_total": pengguna_total,
        "pengguna_jenjang_label": pengguna_jenjang_label,
        "pengguna_ringkas": pengguna_ringkas,
        "status_pie": status_pie,
        "condition_pie": condition_pie,
        "cond_by_cat": cond_by_cat,
    }


@reports_router.get("/inventory-activities/{activity_id}/executive-summary-html")
async def executive_summary_html(activity_id: str, detail_fields: str = "",
                                 filter_aset: FilterLaporan = Depends(filter_laporan),
                                 _user: dict = Depends(require_user_or_query_token)):
    """Serve Executive Summary as interactive HTML preview with real data"""
    await pastikan_akses_kegiatan_id(_user, activity_id)
    from jinja2 import Environment, FileSystemLoader
    data = await _build_executive_summary_data(activity_id, _parse_detail_fields(detail_fields),
                                               with_asset_rows=False, filter_aset=filter_aset, data_user=_user)
    if not data:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    data["preview"] = True
    env = _jinja_env()
    template = env.get_template("executive_summary.html")
    html = template.render(**data)
    return HTMLResponse(content=html)


@reports_router.get("/inventory-activities/{activity_id}/executive-summary-pdf")
async def generate_executive_summary_pdf(activity_id: str, detail_fields: str = "",
                                         filter_aset: FilterLaporan = Depends(filter_laporan),
                                         _user: dict = Depends(require_user_or_query_token)):
    """Generate Executive Summary PDF (Part 1: Summary only, no data detail)."""
    await pastikan_akses_kegiatan_id(_user, activity_id)
    from jinja2 import Environment, FileSystemLoader
    import weasyprint

    data = await _build_executive_summary_data(activity_id, _parse_detail_fields(detail_fields),
                                               with_asset_rows=False, filter_aset=filter_aset, data_user=_user)
    if not data:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    data["preview"] = False

    env = _jinja_env()

    # Render summary pages only (no asset data pages)
    summary_data = {**data, "asset_pages": [], "assets": []}
    template = env.get_template("executive_summary.html")
    html = template.render(**summary_data)
    pdf_bytes = await asyncio.to_thread(lambda: weasyprint.HTML(string=html).write_pdf())

    filename = f"Laporan_Eksekutif_{activity_id[:8]}.pdf"
    return StreamingResponse(io.BytesIO(pdf_bytes), media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@reports_router.get("/inventory-activities/{activity_id}/executive-data-pdf")
async def generate_executive_data_pdf(activity_id: str, page: int = 1, detail_fields: str = "",
                                      filter_aset: FilterLaporan = Depends(filter_laporan),
                                      _user: dict = Depends(require_user_or_query_token),
                                      data_group_by: str = "", sort_by: str = "newest",
                                      tata_letak: TataLetakAset = "aset"):
    """Generate Executive Summary Data PDF (Part 2: Asset detail pages).

    Each page contains up to 499 assets. page=1 -> assets 1-499, page=2 -> 500-998, etc.
    """
    await pastikan_akses_kegiatan_id(_user, activity_id)
    try:
        dap.validasi_pilihan(data_group_by, sort_by)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    from jinja2 import Environment, FileSystemLoader
    import weasyprint

    # Embed foto HANYA untuk aset di halaman yang diminta (row_slice) → cegah
    # OOM: dulu foto SELURUH aset di-embed sebelum dipotong ke 499.
    items_per_download = 499
    start_idx = (max(1, page) - 1) * items_per_download
    end_idx = start_idx + items_per_download

    data = await _build_executive_summary_data(
        activity_id, _parse_detail_fields(detail_fields),
        with_asset_rows=True, row_slice=(start_idx, end_idx),
        filter_aset=filter_aset, data_group_by=data_group_by,
        sort_by=sort_by, data_user=_user, tata_letak=tata_letak)
    if not data:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")

    total_assets = data.get("asset_count", 0)
    total_data_pages = max(1, -(-total_assets // items_per_download))
    if page < 1 or page > total_data_pages:
        raise HTTPException(status_code=400, detail=f"Halaman {page} tidak valid. Total: {total_data_pages}")

    chunk_assets = data.get("assets", [])  # sudah ter-slice ke halaman ini
    end_idx = min(end_idx, total_assets)

    env = _jinja_env()
    template = env.get_template("executive_summary_data.html")
    html = template.render(
        chunk_assets=chunk_assets,
        marker_khusus=bool(data.get("marker_groups")),
        marker_groups=data.get("marker_groups", []),
        kolom_marker=data.get("kolom_marker", []),
        kolom=data["kolom_data_aset"],
        chunk_groups=data.get("asset_groups", []),
        data_group_by=data_group_by,
        data_group_label=data.get("data_group_label", ""),
        total_chunk=len(chunk_assets),
        total_all=total_assets,
        satker_name=data["satker_name"],
        total_value_fmt=data["total_value_fmt"],
        global_offset=start_idx,
        data_page_num=page,
        total_data_pages=total_data_pages,
        filter_aktif=data.get("filter_aktif"),
        filter_ringkas=data.get("filter_ringkas"),
    )
    # Offload render CPU-bound WeasyPrint ke thread agar tak memblok event loop.
    pdf_bytes = await asyncio.to_thread(lambda: weasyprint.HTML(string=html).write_pdf())

    nama = "Data_Marker_Khusus" if data.get("marker_groups") else "Data_Aset"
    filename = f"{nama}_{start_idx+1}-{end_idx}_{activity_id[:8]}.pdf"
    return StreamingResponse(io.BytesIO(pdf_bytes), media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@reports_router.get("/inventory-activities/{activity_id}/executive-data-info")
async def executive_data_info(activity_id: str, detail_fields: str = "",
                              filter_aset: FilterLaporan = Depends(filter_laporan),
                              _user: dict = Depends(require_user_or_query_token)):
    """Return info about how many data download pages are available."""
    await pastikan_akses_kegiatan_id(_user, activity_id)
    data = await _build_executive_summary_data(activity_id, _parse_detail_fields(detail_fields),
                                               with_asset_rows=False, filter_aset=filter_aset, data_user=_user)
    if not data:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")

    total_assets = data.get("asset_count", 0)
    items_per_download = 499
    total_pages = max(0, -(-total_assets // items_per_download)) if total_assets > 0 else 0
    
    pages = []
    for p in range(1, total_pages + 1):
        start = (p - 1) * items_per_download + 1
        end = min(p * items_per_download, total_assets)
        pages.append({"page": p, "start": start, "end": end, "count": end - start + 1})
    
    return {"total_assets": total_assets, "total_pages": total_pages, "pages": pages,
            "ada_marker": data.get("ada_marker", False),
            "filter_aktif": bool(filter_aset and filter_aset.aktif),
            "filter_ringkas": (filter_aset.ringkasan if filter_aset else "")}


# ============================================================================
# EXECUTIVE GROUPED REPORT (Barang Serupa) - HTML preview + PDF via weasyprint
# ============================================================================

def _compact_nup_ranges(nups):
    """Compact NUP list into ranges, e.g. ['1','2','3','5','7'] -> '1-3, 5, 7'.

    NUP numerik diurutkan & run berurutan digabung; NUP non-numerik di akhir.
    """
    numeric, non_numeric = [], []
    for n in nups:
        s = str(n).strip() if n is not None else ""
        if not s:
            continue
        try:
            numeric.append(int(s))
        except ValueError:
            non_numeric.append(s)
    parts = []
    start = prev = None
    for n in sorted(set(numeric)):
        if start is None:
            start = prev = n
        elif n == prev + 1:
            prev = n
        else:
            parts.append(str(start) if start == prev else f"{start}-{prev}")
            start = prev = n
    if start is not None:
        parts.append(str(start) if start == prev else f"{start}-{prev}")
    parts.extend(sorted(set(non_numeric)))
    return ", ".join(parts) if parts else "-"


async def _build_executive_grouped_data(activity_id: str, detail_fields=None,
                                        filter_aset: "FilterLaporan" = None,
                                        data_group_by: str = "", data_user=None):
    """Build data for Laporan Eksekutif per Barang Serupa (grouped assets).

    Group key sama dengan /api/assets/groups (batch.py) TAPI tanpa filter
    count>=2 dan tanpa limit — aset tunggal jadi kelompok sendiri sehingga
    jumlah unit seluruh kelompok = total aset kegiatan.

    detail_fields: optional set of EXEC_DETAIL_FIELDS keys — per kelompok,
    nilai DISTINCT anggota untuk field tersebut ditampilkan sebagai baris
    tambahan di bawah Nama Barang (maks 3 nilai, sisanya "+N lainnya").

    data_group_by: pilihan "Susunan PDF" yang sama dengan Data Aset
    (`data_aset_pdf.GROUP_OPTIONS`). Bila diisi, aset dibagi dulu menjadi
    bagian (Lokasi, Pemegang, Eselon, …) dengan kunci yang SAMA dengan Data
    Aset, lalu barang serupa dihitung DI DALAM tiap bagian — satu jenis
    barang yang tersebar di tiga lokasi tampil sebagai tiga baris di tiga
    bagian, dan jumlah unit seluruh bagian tetap = total aset.
    """
    detail_fields = detail_fields or set()
    if data_group_by not in dap.GROUP_OPTIONS:
        raise ValueError("Pilihan pengelompokan Data Aset tidak dikenal")
    if data_group_by == "psp" and data_user is None:
        raise ValueError("Pengelompokan PSP memerlukan lingkup pengguna")
    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        return None
    settings = await pengaturan_kop(activity)
    categories = await db.categories.find({}, {"_id": 0}).to_list(10000)
    cat_map = {c.get("kode_aset", ""): c.get("label", "") for c in categories}

    def sp(v):
        try: return float(v or 0)
        except (ValueError, TypeError): return 0.0
    def fmt(v):
        try: return f"{int(v):,}".replace(",", ".")
        except (ValueError, TypeError): return "0"

    # Anggota kelompok hanya membawa field yang dibaca template — ditambah
    # field penentu bagian Susunan yang SEDANG dipilih saja (SPM, Supplier,
    # dan Perolehan memang sudah ikut untuk kolom tambahan).
    anggota = {
        "id": "$id",
        "NUP": "$NUP",
        "condition": "$condition",
        "inventory_status": "$inventory_status",
        "category": "$category",
        "purchase_price": "$purchase_price",
        "nomor_spm": "$nomor_spm",
        "perolehan_dari_nama": "$perolehan_dari_nama",
        "nomor_kontrak": "$nomor_kontrak",
        "nomor_bukti_perolehan": "$nomor_bukti_perolehan",
        "supplier": "$supplier",
        "serial_number": "$serial_number",
    }
    for f in _FIELD_SUSUNAN_SERUPA.get(data_group_by, ()):
        anggota[f] = f"${f}"

    kueri = await _kueri_detail_laporan(activity_id, filter_aset, data_user)
    id_tiang_per_aset = {}
    if "id_tiang" in detail_fields:
        rambu = {"$and": [kueri, {"asset_code": {"$regex": RAMBU.pola_kode}}]}
        proyeksi = dict.fromkeys(("id", "activity_id", "kode_satker", "asset_code",
                                  "koordinat_latitude", "koordinat_longitude", "marker_pin"), 1)
        async for aset in db.assets.find(rambu, proyeksi):
            desain = desain_rambu(aset)
            if desain:
                id_tiang_per_aset[aset["id"]] = nomor_tiang(identitas_tiang(aset, desain))

    # Filter layar ikut diterapkan pada $match — kelompok "barang serupa"
    # dihitung HANYA dari aset yang lolos filter (mis. hanya Rusak Berat).
    pipeline = [
        {"$match": kueri},
        {"$group": {
            "_id": {
                "asset_code": {"$ifNull": ["$asset_code", ""]},
                "asset_name": {"$ifNull": ["$asset_name", ""]},
                "purchase_date": {"$ifNull": ["$purchase_date", ""]},
                "brand": {"$ifNull": ["$brand", ""]},
                "model": {"$ifNull": ["$model", ""]},
                "purchase_price": {"$ifNull": ["$purchase_price", 0]}
            },
            "count": {"$sum": 1},
            "members": {"$push": anggota}
        }},
        {"$sort": {"_id.asset_code": 1, "_id.asset_name": 1, "_id.purchase_date": 1}},
    ]
    # Gerbang jumlah kelompok. Tanpa ini satu kegiatan besar merender ribuan
    # baris + foto dalam satu permintaan; pola yang sama sudah dipakai
    # exports.py (MAX_FOTO_EXPORT_ASSETS) dan saudara kandung laporan ini
    # (`executive-data-pdf`) yang dipaginasi 499 aset per halaman.
    #
    # Pemotongan TIDAK boleh senyap: melebihi ambang berarti DITOLAK dengan
    # saran yang bisa ditindaklanjuti, bukan diam-diam dipangkas sehingga
    # laporan resmi memuat sebagian data tanpa ada yang menyadarinya.
    raw_groups = []
    async for doc in db.assets.aggregate(pipeline):
        raw_groups.append(doc)
        if len(raw_groups) > MAKS_KELOMPOK_LAPORAN:
            raise HTTPException(
                status_code=400,
                detail=(f"Terlalu banyak kelompok barang serupa "
                        f"(>{MAKS_KELOMPOK_LAPORAN}) untuk dirender sekaligus. "
                        "Persempit ke satu kegiatan yang lebih kecil, atau "
                        "gunakan Ekspor CSV/Excel yang ringan."))

    def nup_key(m):
        """Sort key: NUP numerik terkecil dulu, non-numerik di akhir"""
        s = str(m.get("NUP", "") or "").strip()
        try:
            return (0, int(s), "")
        except ValueError:
            return (1, 0, s)

    # ── Bagian Susunan ───────────────────────────────────────────────────
    # Tanpa Susunan: satu bagian berisi seluruh kelompok (perilaku lama).
    # Dengan Susunan: anggota tiap kelompok dibagi menurut kunci Data Aset,
    # lalu di dalam tiap bagian anggota sekelompok disatukan kembali. Urutan
    # kelompok di dalam bagian tetap urutan pipeline (kode, nama, tanggal).
    if data_group_by:
        semua_anggota = []
        for gi, g in enumerate(raw_groups):
            for m in g["members"]:
                m["_gi"] = gi
                # Jenjang kode dibaca dari kunci kelompok (bukan di-$push lagi).
                m["asset_code"] = g["_id"].get("asset_code") or ""
                semua_anggota.append(m)
        pegawai_susunan, uraian_susunan = {}, {}
        if data_group_by == "psp":
            from routes.assets import lengkapi_psp
            await lengkapi_psp(semua_anggota, data_user)
        elif data_group_by == "pemegang":
            pegawai_susunan = await _peta_pegawai_kegiatan(activity, semua_anggota)
        elif data_group_by.startswith("kode_"):
            panjang = kod.LEVEL_LENGTHS[int(data_group_by[-1])]
            prefiks = sorted({kod.normalize_kode(m["asset_code"])[:panjang]
                              for m in semua_anggota} - {""})
            if prefiks:
                async for k in db.kodefikasi.find({"kode": {"$in": prefiks}},
                                                  {"_id": 0, "kode": 1, "uraian": 1}):
                    uraian_susunan[k.get("kode", "")] = k.get("uraian", "")
        bagian_mentah = dap.bagi_susunan(
            semua_anggota, data_group_by, uraian_susunan, pegawai_susunan,
            format_tanggal=_fmt_tanggal_id)
        bagian_list = []
        for b in bagian_mentah:
            per_kelompok = {}
            for m in b["rows"]:
                per_kelompok.setdefault(m["_gi"], []).append(m)
            bagian_list.append({
                "label": b["label"],
                "entri": [(raw_groups[gi]["_id"], ms)
                          for gi, ms in sorted(per_kelompok.items())]})
    else:
        bagian_list = [{"label": "",
                        "entri": [(g["_id"], g["members"]) for g in raw_groups]}]

    # Gerbang kedua: Susunan memecah satu kelompok menjadi beberapa baris
    # (satu per bagian). Ambang yang sama berlaku pada jumlah BARIS yang
    # benar-benar dirender — tetap ditolak terang-terangan, tidak dipangkas.
    total_baris = sum(len(b["entri"]) for b in bagian_list)
    if total_baris > MAKS_KELOMPOK_LAPORAN:
        raise HTTPException(
            status_code=400,
            detail=(f"Susunan {dap.GROUP_OPTIONS[data_group_by]} menghasilkan "
                    f"{total_baris} baris kelompok (>{MAKS_KELOMPOK_LAPORAN}) — "
                    "terlalu banyak untuk dirender sekaligus. Persempit filter, "
                    "pilih Susunan lain, atau gunakan Ekspor CSV/Excel."))

    # Representative per kelompok (per bagian) = member dengan NUP numerik
    # terkecil — foto sampul mengikuti anggota yang memang ada di bagian itu.
    rep_ids = []
    for b in bagian_list:
        for _key, members in b["entri"]:
            rep_id = min(members, key=nup_key).get("id")
            if rep_id:
                rep_ids.append(rep_id)

    # Batch-fetch foto sampul representative (satu query, hanya 1 foto per aset)
    photo_map = {}
    gid_map = {}  # Fallback GridFS: id blob sampul per aset (aset hasil migrasi)
    # Thumbnail tersimpan — jalur MURAH dan jalur NORMAL. `create_asset` selalu
    # menulis `photos: []`, jadi cover_photo inline hampir selalu kosong dan
    # dulu setiap kelompok jatuh ke dekode GridFS. Itu bukan kasus migrasi
    # langka seperti yang tertulis di komentar lama, melainkan jalur biasa.
    thumb_map = {}
    if rep_ids and _pilih_kolom(detail_fields, "foto"):
        photo_pipeline = [
            {"$match": {"id": {"$in": rep_ids}}},
            {"$project": {"_id": 0, "id": 1,
             # Thumbnail yang SUDAH tersimpan (gallery 256px WebP). Template
             # menampilkan foto pada 26-46px, jadi ini lebih dari cukup — dan
             # memakainya berarti NOL dekode Pillow dan NOL baca GridFS.
             "gallery_thumbnail": 1, "thumbnail": 1,
             "cover_photo": {"$let": {
                "vars": {"ph": {"$ifNull": ["$photos", []]}, "ti": {"$ifNull": ["$thumbnail_index", 0]}},
                "in": {"$cond": [
                    {"$and": [{"$gte": ["$$ti", 0]}, {"$lt": ["$$ti", {"$size": "$$ph"}]}]},
                    {"$arrayElemAt": ["$$ph", "$$ti"]},
                    {"$arrayElemAt": ["$$ph", 0]},
                ]},
            }},
            # GridFS-aware: proyeksikan juga id blob sampul dari photo_gridfs_ids
            # dengan pemilihan indeks yang sama seperti cover_photo di atas.
            "cover_gid": {"$let": {
                "vars": {"gd": {"$ifNull": ["$photo_gridfs_ids", []]}, "ti": {"$ifNull": ["$thumbnail_index", 0]}},
                "in": {"$cond": [
                    {"$and": [{"$gte": ["$$ti", 0]}, {"$lt": ["$$ti", {"$size": "$$gd"}]}]},
                    {"$arrayElemAt": ["$$gd", "$$ti"]},
                    {"$arrayElemAt": ["$$gd", 0]},
                ]},
            }}}},
        ]
        async for d in db.assets.aggregate(photo_pipeline):
            photo_map[d["id"]] = d.get("cover_photo")
            gid_map[d["id"]] = d.get("cover_gid")
            thumb_map[d["id"]] = d.get("gallery_thumbnail") or d.get("thumbnail")

    cond_abbr = [("Baik", "Baik"), ("Rusak Ringan", "RR"), ("Rusak Berat", "RB")]
    stat_abbr = [("Ditemukan", "Ditemukan"), ("Tidak Ditemukan", "Tdk Ditemukan"),
                 ("Berlebih", "Berlebih"), ("Sengketa", "Sengketa"),
                 ("Belum Diinventarisasi", "Belum")]

    async def _baris_kelompok(key, members):
        """Satu baris tabel untuk satu kelompok barang serupa (di satu bagian)."""
        cond_counts = {}
        stat_counts = {}
        for m in members:
            c = m.get("condition") or ""
            if c: cond_counts[c] = cond_counts.get(c, 0) + 1
            s = m.get("inventory_status") or "Belum Diinventarisasi"
            stat_counts[s] = stat_counts.get(s, 0) + 1
        kondisi = ", ".join(f"{cond_counts[name]} {abbr}" for name, abbr in cond_abbr if cond_counts.get(name))
        status = ", ".join(f"{stat_counts[name]} {abbr}" for name, abbr in stat_abbr if stat_counts.get(name))

        brand_model = f"{key.get('brand', '')} {key.get('model', '')}".strip()
        year = _tahun_perolehan(key.get("purchase_date"))
        year = "" if year == "-" else year
        category = members[0].get("category", "") if members else ""

        # Baris detail opsional (di-toggle via query param detail_fields):
        # nilai DISTINCT antar anggota, maks 3 ditampilkan lalu "+N lainnya"
        detail_lines = []
        for dkey, dlabel, dfield in EXEC_DETAIL_FIELDS:
            if dkey not in detail_fields:
                continue
            distinct = []
            for m in members:
                val = str(m.get(dfield) or "").strip()
                if val and val not in distinct:
                    distinct.append(val)
            if not distinct:
                continue
            value = ", ".join(distinct[:3])
            if len(distinct) > 3:
                value += f" +{len(distinct) - 3} lainnya"
            detail_lines.append({"label": dlabel, "value": value})

        ids = list(dict.fromkeys(id_tiang_per_aset[m["id"]] for m in members if m["id"] in id_tiang_per_aset))
        if ids:
            nilai = ", ".join(ids[:3])
            if len(ids) > 3:
                nilai += f" +{len(ids) - 3} lainnya"
            detail_lines.append({"label": "ID Tiang", "value": nilai})

        # Foto sampul kelompok: foto inline (cover_photo) lebih murah, jadi
        # dipakai lebih dulu; bila kosong tapi ada cover_gid (aset migrasi
        # GridFS-only) → ambil blob dari GridFS + downscale 640px ke data-URI.
        rep_id = min(members, key=nup_key).get("id")
        cover_url = photo_map.get(rep_id) or thumb_map.get(rep_id)
        if not cover_url and gid_map.get(rep_id):
            cover_url = await _gridfs_photo_data_uri(gid_map[rep_id]) or None

        return {
            "asset_code": key.get("asset_code") or "-",
            "category_label": cat_map.get(category, category) or "-",
            "asset_name": key.get("asset_name") or "-",
            "brand_model": brand_model or "-",
            "year": year or "-",
            "nup_range": _compact_nup_ranges([m.get("NUP") for m in members]),
            "count": len(members),
            "unit_price_fmt": fmt(sp(key.get("purchase_price"))),
            "group_value_fmt": fmt(sum(sp(m.get("purchase_price")) for m in members)),
            "kondisi_summary": kondisi or "-",
            "status_summary": status or "-",
            "photo_url": cover_url,
            "detail_lines": detail_lines,
        }

    rows = []
    sections = []
    total_units = 0
    total_value = 0.0
    for b in bagian_list:
        sec_rows = []
        sec_value = 0.0
        for key, members in b["entri"]:
            row = await _baris_kelompok(key, members)
            # Nomor urut berlanjut lintas bagian (seperti Data Aset).
            row["no"] = len(rows) + 1
            rows.append(row)
            sec_rows.append(row)
            sec_value += sum(sp(m.get("purchase_price")) for m in members)
        sec_units = sum(r["count"] for r in sec_rows)
        total_units += sec_units
        total_value += sec_value
        sections.append({"label": b["label"], "rows": sec_rows,
                         "total_groups": len(sec_rows), "total_units": sec_units,
                         "value_fmt": fmt(sec_value)})
    if not sections:
        # Hasil filter kosong: tetap satu tabel (header + baris TOTAL nol).
        sections = [{"label": "", "rows": [], "total_groups": 0,
                     "total_units": 0, "value_fmt": "0"}]

    satker_name = _activity_identity(activity, settings)["satker_name"]

    return {
        "logo_url": settings.get("logo_url", ""),
        "judul_laporan": settings.get("judul_laporan", "") or "LAPORAN HASIL INVENTARISASI",
        "nama_instansi": settings.get("nama_instansi", ""),
        "satker_name": satker_name,
        "nomor_sk": activity.get("nomor_surat", "-"),
        "tanggal_cetak": _fmt_tanggal_id(datetime.now()),
        "rows": rows,
        "sections": sections,
        "data_group_by": data_group_by,
        "data_group_label": dap.GROUP_OPTIONS.get(data_group_by, "") if data_group_by else "",
        "kolom": _kolom_pdf(KOLOM_BARANG_SERUPA, rows, detail_fields),
        "total_groups": len(rows),
        "total_units": total_units,
        "total_value_fmt": fmt(total_value),
        "filter_aktif": bool(filter_aset and filter_aset.aktif),
        "filter_ringkas": (filter_aset.ringkasan if filter_aset else ""),
    }


async def _data_serupa_atau_400(activity_id, detail_fields, filter_aset, data_group_by, user):
    """Bangun data Barang Serupa; pilihan Susunan tak dikenal → 400."""
    try:
        return await _build_executive_grouped_data(
            activity_id, _parse_detail_fields(detail_fields), filter_aset=filter_aset,
            data_group_by=data_group_by, data_user=user)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@reports_router.get("/inventory-activities/{activity_id}/executive-grouped-html")
async def executive_grouped_html(activity_id: str, detail_fields: str = "",
                                 data_group_by: str = "",
                                 _user: dict = Depends(require_user_or_query_token)):
    """Serve Laporan Eksekutif per Barang Serupa as HTML preview"""
    await pastikan_akses_kegiatan_id(_user, activity_id)
    from jinja2 import Environment, FileSystemLoader
    data = await _data_serupa_atau_400(activity_id, detail_fields, None, data_group_by, _user)
    if not data:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    env = _jinja_env()
    template = env.get_template("executive_grouped.html")
    html = template.render(**data)
    return HTMLResponse(content=html)


@reports_router.get("/inventory-activities/{activity_id}/executive-grouped-pdf")
async def generate_executive_grouped_pdf(activity_id: str, detail_fields: str = "",
                                         filter_aset: FilterLaporan = Depends(filter_laporan),
                                         _user: dict = Depends(require_user_or_query_token),
                                         data_group_by: str = ""):
    """Generate Laporan Eksekutif per Barang Serupa (grouped assets) PDF.

    data_group_by = pilihan "Susunan PDF" yang sama dengan Data Aset.
    """
    await pastikan_akses_kegiatan_id(_user, activity_id)
    from jinja2 import Environment, FileSystemLoader
    import weasyprint

    data = await _data_serupa_atau_400(activity_id, detail_fields, filter_aset,
                                       data_group_by, _user)
    if not data:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")

    env = _jinja_env()
    template = env.get_template("executive_grouped.html")
    html = template.render(**data)
    pdf_bytes = await asyncio.to_thread(lambda: weasyprint.HTML(string=html).write_pdf())

    filename = ("Laporan_Eksekutif_Barang_Serupa"
                f"{'_' + data_group_by if data_group_by else ''}.pdf")
    return StreamingResponse(io.BytesIO(pdf_bytes), media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="{filename}"'})


# ============================================================================
# LAPORAN PER SATKER - Full Report with Cover, Analysis, Data
# ============================================================================

#: Jenjang denah yang ditawarkan panel lokasi, dari yang TERLUAS. Diambil dari
#: registry spasial supaya labelnya tak pernah berbeda dengan layar Denah.
_LABEL_DENAH = {b[1]: b[2] for b in su.LEVEL_SPASIAL}
_URUT_DENAH = tuple(b[1] for b in su.LEVEL_SPASIAL)


async def _peta_denah(aset):
    """({node_id: {"level_nama": {KODE_BAKU: nama}}}, jenjang_yang_dipakai).

    Snapshot `lokasi_spasial` pada aset hanya menyimpan node TERDALAM tempat ia
    berada — nama gedung dan lantainya tidak ikut. Untuk mengelompokkan per
    Gedung, leluhur node itu harus ditelusuri; itulah yang dilakukan di sini,
    dengan DUA kueri saja: satu untuk node yang dipakai, satu untuk seluruh
    leluhurnya sekaligus.

    Jenjang yang dikembalikan hanya yang BENAR-BENAR ada pada rantai node yang
    dipakai. Tingkat boleh dilompati (banyak satker hanya Gedung → Lantai →
    Ruangan), dan menawarkan tingkat yang tak dipakai hanya menawarkan grafik
    kosong.
    """
    ids = {(a.get("lokasi_spasial") or {}).get("node_id")
           for a in (aset or [])}
    ids.discard(None)
    ids.discard("")
    if not ids:
        return {}, ()
    _P = {"_id": 0, "id": 1, "nama": 1, "tipe": 1, "ancestors": 1}
    node = await baca_laporan_lengkap(db.spasial_node.find({"id": {"$in": list(ids)}}, _P), 20000, "Data ruangan laporan")
    leluhur = {i for n in node for i in (n.get("ancestors") or [])}
    semua = {n["id"]: n for n in node}
    kurang = [i for i in leluhur if i not in semua]
    if kurang:
        for n in await baca_laporan_lengkap(db.spasial_node.find({"id": {"$in": kurang}}, _P), 20000, "Data ruangan laporan"):
            semua[n["id"]] = n

    peta, terpakai = {}, set()
    for n in node:
        level_nama = {}
        # Leluhur dulu (terluar → terdalam), lalu node itu sendiri; kalau ada
        # dua node bertipe sama pada satu rantai, yang TERDALAM yang menang.
        for i in list(n.get("ancestors") or []) + [n["id"]]:
            d = semua.get(i)
            if d and d.get("tipe") and d.get("nama"):
                level_nama[d["tipe"]] = d["nama"]
        peta[n["id"]] = {"level_nama": level_nama}
        terpakai.update(level_nama)
    return peta, tuple(k for k in _URUT_DENAH if k in terpakai)


#: Jenjang kodefikasi yang ditawarkan panel kategori — SELURUH lima level.
#:
#: Level 5 (Sub-sub Kelompok, 10 digit) sempat tak ditawarkan karena ia nyaris
#: setara daftar barang satu per satu. Pemilik memintanya secara khusus, dan
#: kini ia memang berguna: barisnya bersarang di bawah induknya, bukan berdiri
#: sebagai daftar rata sepanjang ribuan baris.
KAT_LEVEL_SAH = (1, 2, 3, 4, 5)
#: Bidang. Golongan hanya delapan baris — terlalu kasar untuk ditindaklanjuti;
#: Kelompok ke bawah mudah menjadi ratusan baris pada satker besar.
KAT_LEVEL_BAWAAN = 2

#: Jenjang unit organisasi yang sah DAN bawaannya tak lagi tetapan: keduanya
#: mengikuti tingkat yang diduduki satkernya (`ljj.jenjang_eselon_satker`).
#: Alasan bawaan lamanya tetap berlaku — Eselon I terlalu kasar untuk menunjuk
#: siapa yang bertanggung jawab atas barangnya — tetapi patokannya yang keliru:
#: pada satker Eselon III, Eselon II bukan tingkat yang lebih halus melainkan
#: tingkat milik instansi induknya, yang tak berisi apa pun.

#: Label jenjang eselon untuk pemilih di panel filter.
_LABEL_ESELON = {b["level"]: b["label"] for b in org.daftar_level()}


async def _build_satker_report_v2(activity_id: str, filter_dipilih: dict = None):
    """Data laporan per satker — menggabungkan SELURUH kegiatan satker itu.

    `filter_dipilih` menyaring apa yang ikut dihitung: kegiatan mana, tahun
    perolehan mana, status/kondisi/lokasi mana (masing-masing menerima LEBIH
    DARI SATU pilihan), serta rentang tanggal pemeriksaan. Kosong = seluruhnya,
    sebagaimana perilaku sejak awal. Lihat backend/laporan_filter.py.
    """
    source_act = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not source_act:
        return None
    kode_satker = source_act.get("kode_satker", "")
    if not kode_satker:
        satker_acts = [source_act]
    else:
        satker_acts = await baca_laporan_lengkap(db.inventory_activities.find({"kode_satker": kode_satker}, {"_id": 0}).sort("created_at", -1), 100, "Kegiatan laporan gabungan")

    act_ids = [a.get("id") for a in satker_acts if a.get("id")]
    # proyeksi: buang media base64 yang tidak dipakai laporan ini (hemat memori/IO);
    # 'document_checklist' TETAP diambil (statistik & tabel kelengkapan dokumen)
    all_assets = await baca_laporan_lengkap(db.assets.find(
        {"activity_id": {"$in": act_ids}},
        {"_id": 0, "photos": 0, "photo": 0, "photo_thumbnails": 0, "thumbnail": 0, "gallery_thumbnail": 0},
    ), 100000, "Data aset laporan")
    categories = await db.categories.find({}, {"_id": 0}).to_list(10000)
    cat_map = {c.get("kode_aset", ""): c.get("label", "") for c in categories}
    # Referensi kodefikasi BMN — uraian per jenjang (Golongan → Sub Kelompok).
    # Dimuat sekali di sini; panel kategori memakainya untuk memberi NAMA pada
    # kode yang dipotong. Referensi yang belum lengkap tak menghalangi apa pun:
    # `label_kode` jatuh ke kodenya sendiri.
    kodefikasi = await db.kodefikasi.find(
        {}, {"_id": 0, "kode": 1, "uraian": 1}).to_list(60000)
    kode_uraian = {k.get("kode", ""): k.get("uraian", "") for k in kodefikasi}
    # Daftar pilihan dirakit SEBELUM penyaringan. Sebuah dimensi tak pernah
    # menyempitkan daftarnya sendiri — memilih satu tahun tak boleh membuat
    # tahun lain lenyap, sebab pengguna lalu terkurung tanpa kotak untuk
    # mengembalikannya. KEGIATAN adalah kekecualiannya: ia menyempitkan
    # daftar tahun/status/kondisi/lokasi, karena satu kegiatan memang punya
    # himpunan lokasi dan tahunnya sendiri. Lihat backend/laporan_filter.py #1.
    pilihan = lfil.pilihan_filter(satker_acts, all_assets, _tahun_perolehan,
                                  filter_dipilih)
    satker_acts, all_assets = lfil.terapkan(
        satker_acts, all_assets, filter_dipilih, _tahun_perolehan)

    act_name_map = {a.get("id", ""): (a.get("nama_kegiatan") or "") for a in satker_acts}

    def sp(a):
        return harga_float(a.get("purchase_price"))
    def fmt(v):
        try: return f"{int(v):,}".replace(",", ".")
        except: return "0"
    def pct(part, total):
        return round(part / total * 100, 1) if total > 0 else 0

    tc = len(all_assets)
    tv = sum(sp(a) for a in all_assets)
    ditemukan = [a for a in all_assets if a.get("inventory_status") == "Ditemukan"]
    tidak = [a for a in all_assets if a.get("inventory_status") == "Tidak Ditemukan"]
    berlebih = [a for a in all_assets if a.get("inventory_status") == "Berlebih"]
    sengketa = [a for a in all_assets if a.get("inventory_status") == "Sengketa"]
    belum = [a for a in all_assets if (a.get("inventory_status") or "Belum Diinventarisasi") == "Belum Diinventarisasi"]
    baik = [a for a in ditemukan if a.get("condition") == "Baik"]
    rr = [a for a in ditemukan if a.get("condition") == "Rusak Ringan"]
    rb = [a for a in ditemukan if a.get("condition") == "Rusak Berat"]
    # Status stiker atas SELURUH aset kegiatan (lihat perbaikan di ringkasan utama).
    st_terpasang, st_belum, st_pct = hitung_status_stiker(all_assets)
    dok_scores = []
    for a in all_assets:
        ck = a.get("document_checklist", []) or []
        if ck:
            checked = sum(1 for d in ck if d.get("checked"))
            dok_scores.append(checked / len(ck) * 100)
    dok_pct = round(sum(dok_scores) / len(dok_scores), 1) if dok_scores else 0

    # Charts
    cond_colors = {"Baik": "#059669", "Rusak Ringan": "#d97706", "Rusak Berat": "#dc2626"}
    chart_kondisi = [{"name": n, "count": len(i), "pct": pct(len(i), len(ditemukan)) if ditemukan else 0, "color": cond_colors.get(n, "#64748b")} for n, i in [("Baik", baik), ("Rusak Ringan", rr), ("Rusak Berat", rb)]]
    stat_colors = {"Ditemukan": "#2563eb", "Tidak Ditemukan": "#dc2626", "Berlebih": "#d97706", "Sengketa": "#7c3aed", "Belum": "#94a3b8"}
    chart_status = [{"name": n, "count": len(i), "pct": pct(len(i), tc), "color": stat_colors.get(n, "#64748b")} for n, i in [("Ditemukan", ditemukan), ("Tidak Ditemukan", tidak), ("Berlebih", berlebih), ("Sengketa", sengketa), ("Belum", belum)] if i]

    from collections import Counter
    # ── KATEGORI BERJENJANG ─────────────────────────────────────────────
    #
    # Permintaan pemilik: *"Per Kategori masih belum terbagi hingga ke per
    # golongan, bidang, kelompok, dan sub kelompok (dan bisa dipilih ingin
    # ditampilkan seperti apa)."*
    #
    # Sebelumnya panel ini mengelompokkan menurut field `category` apa adanya —
    # daftar RATA tanpa jenjang sama sekali. Padahal BMN justru dikodefikasi
    # berjenjang, dan pertanyaan "berapa banyak Peralatan dan Mesin" tak dapat
    # dijawab oleh daftar rata.
    #
    # Sumbernya kini `asset_code` (kode barang BMN), dipotong pada jenjang yang
    # DIPILIH pembacanya — bukan ditebak: Golongan memberi delapan baris,
    # terlalu kasar untuk ditindaklanjuti; Sub Kelompok bisa memberi ratusan,
    # terlalu halus untuk dibaca sekali pandang. Yang benar bergantung pada
    # pertanyaan yang sedang dibawa.
    # Jenjangnya boleh LEBIH DARI SATU: memilih Golongan dan Bidang sekaligus
    # menghasilkan dua panel berdampingan, sehingga sebaran kasar dan halus
    # dapat dibandingkan tanpa memuat laporannya dua kali.
    _kode_aset = lambda a: kod.normalize_kode(a.get("asset_code"))  # noqa: E731
    kat_levels = ljj.jenjang_terpilih_banyak(
        (filter_dipilih or {}).get("kat_level"), KAT_LEVEL_SAH, KAT_LEVEL_BAWAAN)

    def _chart_kategori(aset, n_acuan):
        # SATU panel berjenjang, bukan satu panel per jenjang. Panel terpisah
        # memaksa pembacanya mencocokkan sendiri baris mana milik baris mana.
        #
        # TIDAK DIPANGKAS. `most_common(10)` membuang data tanpa satu pun
        # tanda: satker dengan 40 kategori hanya menampilkan 10, dan pembacanya
        # tak punya cara tahu 30 sisanya ada. Panjangnya ditangani penyusun
        # tata letak (backend/laporan_tataletak.py) yang memecah, bukan
        # memangkas.
        return [{"name": b["label"][:44], "count": len(b["aset"]),
                 "pct": pct(len(b["aset"]), n_acuan), "depth": b["depth"],
                 "val_fmt": fmt(sum(sp(a) for a in b["aset"]))}
                for b in ljj.baris_hierarki_kode(
                    aset, [kod.LEVEL_LENGTHS[lv] for lv in kat_levels],
                    _kode_aset, kode_uraian)]

    chart_kategori = _chart_kategori(all_assets, tc)
    pilihan_kat_level = ljj.pilihan_jenjang(KAT_LEVEL_SAH, kod.LEVEL_LABELS)

    # ── LOKASI MENURUT DENAH ────────────────────────────────────────────
    #
    # Permintaan pemilik: *"lokasi belum terbagi berdasarkan denah yang sudah
    # ditetapkan."*
    #
    # Field teks `location` diketik bebas: "Lt.2", "Lantai 2", "lantai dua"
    # adalah tiga baris berbeda pada grafik yang sama, dan tak satu pun
    # menjawab "berapa banyak yang ada di Gedung A". Denah yang SUDAH
    # ditetapkan (`spasial_node`) punya jenjang sungguhan — Kawasan → Gedung →
    # Lantai → Ruangan — dan aset yang sudah ditempatkan membawa `node_id`-nya.
    #
    # Jenjang denah yang ditawarkan hanya yang BENAR-BENAR dipakai satker itu:
    # tingkat boleh dilompati (banyak satker hanya Gedung → Lantai → Ruangan),
    # dan menawarkan "Kawasan" pada satker yang tak memakainya hanya menawarkan
    # grafik kosong.
    peta_node, lok_level_sah = await _peta_denah(all_assets)
    # Bawaannya jenjang TERLUAS yang dipakai (umumnya Gedung), bukan yang
    # terdalam: satker dengan dua ratus ruangan akan langsung disodori dua
    # ratus baris, dan gambaran besarnya — "gedung mana yang paling banyak" —
    # justru tenggelam. Pembaca menurun dari luas ke sempit, bukan sebaliknya.
    # Sama seperti kategori, jenjangnya boleh lebih dari satu sekaligus.
    lok_levels = ljj.jenjang_terpilih_banyak(
        (filter_dipilih or {}).get("lok_level"), lok_level_sah,
        lok_level_sah[0] if lok_level_sah else "")
    lok_sumber = "denah" if lok_level_sah else "teks"

    def _chart_lokasi(aset, n_acuan):
        if lok_levels:
            baris = ljj.baris_hierarki_denah(aset, lok_levels, peta_node)
            return [{"name": b["label"][:44], "count": len(b["aset"]),
                     "pct": pct(len(b["aset"]), n_acuan), "depth": b["depth"]}
                    for b in baris]
        # Belum ada satu pun aset yang ditempatkan di denah. Field teks
        # `location` dipakai sebagai cadangan — dan laporannya MENGATAKAN
        # bahwa itu yang terjadi, sebab grafik lokasi yang diam soal sumbernya
        # membuat pembacanya mengira denahnya sudah terpakai.
        gl = {}
        for a in aset:
            gl.setdefault(str(a.get("location") or "").strip() or "-",
                          []).append(a)
        return [{"name": nama[:44], "count": len(isi),
                 "pct": pct(len(isi), n_acuan), "depth": 0}
                for nama, isi in sorted(gl.items(),
                                        key=lambda kv: (-len(kv[1]), kv[0]))]

    chart_lokasi = _chart_lokasi(all_assets, tc)
    pilihan_lok_level = ljj.pilihan_jenjang(lok_level_sah, _LABEL_DENAH)

    # ── UNIT ORGANISASI BERJENJANG, DIBATASI LINGKUP KEGIATAN ───────────
    #
    # Permintaan pemilik: *"buat sistem tampil sesuai eselon yang dicatat di
    # dalam kegiatan sehingga tetap menyajikan data sesuai dengan tupoksinya
    # dan tidak membingungkan akibat semakin banyak data input."*
    #
    # Sebelumnya dua panel RATA — "Per Eselon I" dan "Per Eselon II" — tanpa
    # satu pun garis penghubung: pembacanya harus mencocokkan sendiri Biro mana
    # milik Kementerian mana. Kini satu panel berjenjang sampai Eselon V,
    # jenjangnya dipilih pembacanya seperti pada panel kategori dan lokasi.
    unit_kerja = await baca_laporan_lengkap(db.unit_kerja.find(
        {"kode_satker": {"$in": [kode_satker, "", None]}},
        {"_id": 0, "id": 1, "nama_unit": 1, "eselon": 1,
         "parent_id": 1}), 5000, "Unit organisasi laporan") if kode_satker else []
    _peta_unit = {u["id"]: u for u in unit_kerja}
    _peta_parent = {u["id"]: u.get("parent_id") for u in unit_kerja}

    # Aset yang unitnya DI LUAR lingkup kegiatannya sendiri. Tiap aset dinilai
    # terhadap kegiatan INDUKNYA — laporan ini menggabungkan seluruh kegiatan
    # satker, dan tiap kegiatan punya tupoksinya masing-masing.
    _lingkup_per_keg = {
        a.get("id"): org.lingkup_kegiatan(a, unit_kerja) for a in satker_acts}
    di_luar_lingkup = set()
    if unit_kerja:
        for a in all_assets:
            lingkup = _lingkup_per_keg.get(a.get("activity_id")) or []
            if lingkup and not org.aset_dalam_lingkup(
                    a, lingkup, _peta_unit, _peta_parent):
                di_luar_lingkup.add(a.get("id"))

    # Jenjang yang sah DAN bawaannya mengikuti puncak satker — bukan tetapan
    # Eselon II, yang pada satker Eselon III membuka panel kosong.
    es_sah, es_bawaan = ljj.jenjang_eselon_satker(
        await eselon_satker(kode_satker), ljj.level_eselon_berdata(all_assets))
    es_levels = ljj.jenjang_terpilih_banyak(
        (filter_dipilih or {}).get("es_level"), es_sah, es_bawaan)

    def _chart_eselon(aset, n_acuan):
        # Aset di luar lingkup DIKUMPULKAN, bukan disaring keluar: jumlah
        # batang harus tetap sama dengan jumlah aset, dan selisih yang tak
        # terlihat tak pernah ditanyakan siapa pun.
        return [{"name": b["label"][:44], "count": len(b["aset"]),
                 "pct": pct(len(b["aset"]), n_acuan), "depth": b["depth"],
                 "val_fmt": fmt(sum(sp(a) for a in b["aset"]))}
                for b in ljj.baris_hierarki_eselon(aset, es_levels,
                                                   di_luar_lingkup)]

    chart_eselon = _chart_eselon(all_assets, tc)
    pilihan_es_level = ljj.pilihan_jenjang(es_sah, _LABEL_ESELON)
    label_es_bawaan = _LABEL_ESELON.get(es_bawaan, str(es_bawaan))

    # Per kegiatan chart
    act_counter = Counter(a.get("activity_id", "") for a in all_assets)
    act_vals = {}
    for a in all_assets:
        aid = a.get("activity_id", "")
        act_vals[aid] = act_vals.get(aid, 0) + sp(a)
    chart_per_kegiatan = [{"name": (act_name_map.get(aid) or aid or "-")[:25], "count": cnt, "pct": pct(cnt, tc), "val_fmt": fmt(act_vals.get(aid, 0))} for aid, cnt in act_counter.most_common(10)]

    # Asset rows
    cond_map = {"Baik": ("Baik", "b-ok"), "Rusak Ringan": ("R.Ringan", "b-rr"), "Rusak Berat": ("R.Berat", "b-rb")}
    stat_map = {"Ditemukan": ("Ditemukan", "b-found"), "Tidak Ditemukan": ("Tdk Ditemukan", "b-miss"), "Berlebih": ("Berlebih", "b-extra"), "Sengketa": ("Sengketa", "b-dispute"), "Belum Diinventarisasi": ("Belum", "b-pending")}
    asset_rows = []
    for a in all_assets:
        inv = a.get("inventory_status") or "Belum Diinventarisasi"
        cond = a.get("condition", "") or ""
        cb, cc = cond_map.get(cond, ("", "")) if inv == "Ditemukan" and cond else ("", "")
        sb, sc = stat_map.get(inv, (inv, ""))
        year = _tahun_perolehan(a.get("purchase_date"))
        year = "" if year == "-" else year
        brand = a.get("brand", "") or ""
        model = a.get("model", "") or ""
        cat_raw = a.get("category") or ""
        asset_rows.append({
            "asset_code": a.get("asset_code") or "-", "nup": a.get("NUP") or "-",
            "asset_name": a.get("asset_name") or "-",
            "category": cat_map.get(cat_raw, cat_raw) or "-",
            "brand_model": f"{brand} {model}".strip() or "-",
            "eselon1": a.get("eselon1") or "", "eselon2": a.get("eselon2") or "",
            "location": a.get("location") or "-", "year": year or "-", "value_fmt": fmt(sp(a)),
            "cond_badge": cb, "cond_cls": cc, "stat_badge": sb, "stat_cls": sc,
            "stiker": a.get("stiker_status") or "Belum Terpasang",
            "kegiatan_nama": (act_name_map.get(a.get("activity_id", "")) or "-")[:20],
        })

    # Dok rows
    dok_headers_set = set()
    for a in all_assets:
        for d in (a.get("document_checklist", []) or []):
            dok_headers_set.add(d.get("name", ""))
    dok_headers = sorted(dok_headers_set)
    dok_rows = []
    # Hanya aset yang PUNYA data checklist — baris semua-x untuk aset tanpa
    # checklist menyesatkan (tak terbedakan dari "tidak ada yang dicentang").
    dok_eligible = [a for a in all_assets if (a.get("document_checklist") or [])]
    for a in dok_eligible[:100]:
        ck = {d.get("name", ""): d.get("checked", False) for d in (a.get("document_checklist", []) or [])}
        checks = [ck.get(h, False) for h in dok_headers]
        score = sum(1 for c in checks if c)
        dok_rows.append({"code": a.get("asset_code") or "-", "name": (a.get("asset_name") or "-")[:30], "checks": checks, "score": score, "total": len(dok_headers)})
    dok_note_parts = []
    if len(dok_eligible) > 100:
        dok_note_parts.append(f"menampilkan 100 pertama dari {len(dok_eligible)} aset")
    if len(dok_eligible) < tc:
        dok_note_parts.append(f"{tc - len(dok_eligible)} aset tanpa data kelengkapan tidak ditampilkan")
    dok_note = "; ".join(dok_note_parts)

    # Eselon list (from first activity that has data, or merge)
    eselon_list = []
    for act in satker_acts:
        eselon_list = org.normalkan_eselon_teks(act.get("eselon1"))
        if eselon_list:
            break

    # ── STRUKTUR ORGANISASI: dari POHON, sedalam yang tercatat ──────────
    #
    # Tabelnya dulu dua kolom — Eselon I dan II — dan sumbernya daftar teks
    # yang diketik pada kegiatan. Ia sudah tak sejalan dengan sistem yang kini
    # menyimpan lima tingkat pada master unit, dan tabel berjudul "Struktur
    # Organisasi" yang berhenti di tingkat kedua justru menyembunyikan
    # strukturnya.
    #
    # Master unit dipakai bila ada; kegiatan lama yang satkernya belum
    # membangun pohon tetap jatuh ke daftar teksnya, supaya laporannya tak
    # mendadak kehilangan bagian yang selama ini tercetak.
    # HANYA unit yang BENAR-BENAR tercatat pada kegiatan-kegiatannya, bukan
    # seluruh master. Permintaan pemilik: *"berikan hanya sesuai dengan yang
    # ada terdata di masing-masing kegiatan saja, tidak semua."* Master satker
    # besar memuat puluhan unit yang tak satu pun menyentuh kegiatan ini, dan
    # tabel berjudul "Struktur Organisasi" yang memuat semuanya menjawab
    # pertanyaan yang tak sedang ditanyakan.
    #
    # Leluhurnya ikut dicetak meski tak dicatat sendiri: unit Eselon III yang
    # berdiri tanpa Eselon II di atasnya bukan struktur, melainkan daftar.
    # Sumbernya `lingkup_unit` yang DICATAT kegiatannya, bukan hasil
    # pencocokan teksnya. Pencocokan teks dapat berhasil sebagian — "Setjen"
    # ketemu, "Biro Umum" tidak — dan tabelnya lalu memuat separuh struktur
    # yang diketik tanpa menyebutkan bahwa separuhnya hilang. Bila tak satu
    # pun kegiatan mencatat lingkupnya, daftar teks lamanya dipakai UTUH.
    _lingkup_semua = set()
    for _a in satker_acts:
        _lingkup_semua.update(
            str(i).strip() for i in (_a.get("lingkup_unit") or []) if str(i).strip())
    if unit_kerja and _lingkup_semua:
        _tampil = set(_lingkup_semua)
        for uid in _lingkup_semua:
            _tampil.update(org.rantai_induk(uid, _peta_parent))
        struktur_eselon = [
            {"nama": u.get("nama_unit") or "", "depth": u.get("depth", 0),
             "eselon": org.label_level(u.get("eselon"))}
            for u in org.pohon_terurut(unit_kerja) if u["id"] in _tampil]
    else:
        # Bentuk lama membawa Eselon II sebagai daftar DI DALAM induknya;
        # diratakan menjadi baris berjenjang supaya tabelnya satu bentuk saja.
        struktur_eselon = []
        for e in eselon_list:
            struktur_eselon.append({"nama": e["nama"], "depth": 0,
                                    "eselon": org.label_level(1)})
            struktur_eselon += [{"nama": n, "depth": 1,
                                 "eselon": org.label_level(2)}
                                for n in e["eselon2"]]

    # Jatah barisnya DIUKUR dari sisa halaman, bukan ditetapkan. Tabel ini
    # duduk di bawah kartu kegiatan pada halaman terakhir bagian itu; satu
    # kartu menyisakan hampir satu halaman penuh, delapan kartu menyisakan
    # sekitar sepertiganya.
    _n_hal_keg = max(1, -(-len(satker_acts) // 8))
    _n_keg_akhir = len(satker_acts) - (_n_hal_keg - 1) * 8
    struktur_maks = ltl.baris_struktur_muat(_n_keg_akhir,
                                            lanjutan=_n_hal_keg > 1)
    # Sisa yang tak muat DISEBUT jumlahnya. Pemangkasan diam-diam pada lembar
    # A4 tak pernah terlihat sebagai kekeliruan — `overflow: hidden`
    # memotongnya tanpa bersuara, dan pembacanya menyimpulkan satkernya memang
    # hanya sekian unit.
    struktur_sisa = max(0, len(struktur_eselon) - struktur_maks)

    # Kegiatan list
    kegiatan_list = []
    for act in satker_acts:
        aid = act.get("id", "")
        act_assets = [a for a in all_assets if a.get("activity_id") == aid]
        # Tiap kegiatan membawa statistiknya SENDIRI. Sebelumnya baris tabel
        # ini hanya memuat jumlah dan nilai, sedangkan capaiannya terkubur
        # sebagai satu batang di antara lima grafik lain — sehingga "bagaimana
        # kegiatan ini berjalan" tak terjawab di tempat kegiatan itu disebut.
        n_act = len(act_assets)
        n_temu = sum(1 for a in act_assets
                     if a.get("inventory_status") == "Ditemukan")
        n_tidak = sum(1 for a in act_assets
                      if a.get("inventory_status") == "Tidak Ditemukan")
        n_belum = sum(1 for a in act_assets
                      if (a.get("inventory_status") or "Belum Diinventarisasi")
                      == "Belum Diinventarisasi")
        kegiatan_list.append({
            "nomor_surat": act.get("nomor_surat", "-"),
            "nama_kegiatan": act.get("nama_kegiatan", "-"),
            "periode": f"{_fmt_tanggal_id(act.get('tanggal_mulai')) or '-'} s/d {_fmt_tanggal_id(act.get('tanggal_selesai')) or '-'}",
            "pj": act.get("penanggung_jawab") or "-",
            "count": n_act,
            "value_fmt": fmt(sum(sp(a) for a in act_assets)),
            "ditemukan": n_temu, "tidak": n_tidak, "belum": n_belum,
            "pct": pct(n_temu, n_act),
            "status": (act.get("status") or "").strip() or "—",
            "disahkan": bool(act.get("disahkan") or act.get("tanggal_pengesahan")),
        })

    # ── LINIMASA BULANAN ────────────────────────────────────────────────
    #
    # Perhitungannya ada di `backend/laporan_linimasa.py` — modul murni, supaya
    # laporan eksekutif dapat memakai grafik yang SAMA alih-alih menyalinnya.
    # Dua perhitungan yang harus sama selamanya adalah cacat yang sudah dibayar
    # dua kali di repo ini (`eselon1` dengan empat salinan cabang bentuk, dan
    # aturan eselon dengan dua salinan yang berbeda isi).
    _lini = llm.hitung(satker_acts, all_assets)
    linimasa = _lini["baris"]
    linimasa_ada = _lini["ada"]
    tahun_linimasa = _lini["tahun"]
    linimasa_stok_awal = _lini["stok_awal"]
    linimasa_tambah_tahun = _lini["tambah_tahun"]
    linimasa_akhir_tercatat = _lini["akhir_tercatat"]
    linimasa_akhir_diperiksa = _lini["akhir_diperiksa"]
    linimasa_akhir_belum = _lini["akhir_belum"]
    linimasa_janggal = _lini["janggal"]
    linimasa_bulan_terakhir = _lini["bulan_terakhir"]
    linimasa_tahun_berjalan = _lini["tahun_berjalan"]
    linimasa_pct_stempel = _lini["pct_stempel"]
    linimasa_perkiraan = _lini["perkiraan"]

    # ── LINIMASA KEDUA: RUMAH YANG SAMA, DIIRIS PER KEGIATAN ────────────
    #
    # Permintaan pemilik: *"selain grafik gabungan berikan juga grafik yang
    # diambil dari grafik gabungan utama, cukup bagian BMN tercatatnya saja
    # sebagai rumahnya, dan kemudian di depannya baru data grafik per
    # kegiatannya."*
    linimasa_keg, legenda_kegiatan, linimasa_keg_ada = llm.iris_per_kegiatan(
        _lini, act_name_map)

    # ── KATEGORI DI LAPANGAN ────────────────────────────────────────────
    #
    # Kartu kategori mengikuti nilai yang BENAR-BENAR ada di sistem
    # (`inventory_status` + `stiker_status`), bukan daftar kategori SIMAN yang
    # dipaksakan. Kategori yang tak punya sumber data akan selalu bernilai nol
    # dan hanya membuat pembaca mengira ada yang belum terisi.
    # `berstiker` dipakai, bukan perbandingan teks di tempat: baris ini dulu
    # membandingkan dengan "Terpasang" (tanpa "Sudah") — nilai yang tak pernah
    # ada — sehingga kartu berstiker selalu nol dan kartu belum-berstiker
    # selalu memuat SELURUH temuan.
    ditemukan_berstiker = [a for a in ditemukan if berstiker(a)]
    kategori_lapangan = [
        {"label": "BMN Ditemukan", "sub": "sesuai catatan",
         "n": len(ditemukan), "kelas": "k-hijau"},
        {"label": "Ditemukan, Stiker Terpasang", "sub": "sudah ditandai",
         "n": len(ditemukan_berstiker), "kelas": "k-hijau-muda"},
        {"label": "Ditemukan, Belum Berstiker", "sub": "menunggu penandaan",
         "n": len(ditemukan) - len(ditemukan_berstiker), "kelas": "k-kuning"},
        {"label": "BMN Tidak Ditemukan", "sub": "perlu penelusuran",
         "n": len(tidak), "kelas": "k-merah"},
        {"label": "BMN Berlebih", "sub": "ada fisik, tak tercatat",
         "n": len(berlebih), "kelas": "k-jingga"},
        {"label": "BMN Sengketa", "sub": "berperkara",
         "n": len(sengketa), "kelas": "k-ungu"},
    ]

    # ── PER TAHUN PEROLEHAN ─────────────────────────────────────────────
    th_counter, th_ditemukan = {}, {}
    for a in all_assets:
        th = _tahun_perolehan(a.get("purchase_date"))
        if th == "-" or not th:
            continue
        th_counter[th] = th_counter.get(th, 0) + 1
        if a.get("inventory_status") == "Ditemukan":
            th_ditemukan[th] = th_ditemukan.get(th, 0) + 1
    # Sepuluh tahun TERBARU, lalu dikembalikan ke urutan kronologis: laporan
    # dibaca kiri-ke-kanan sebagai perjalanan waktu, bukan sebagai peringkat.
    tahun_urut = sorted(th_counter, key=lambda x: str(x))[-10:]
    puncak_th = max((th_counter[t] for t in tahun_urut), default=0)
    per_tahun = [{
        "tahun": t, "tercatat": th_counter[t], "ditemukan": th_ditemukan.get(t, 0),
        "sisa": th_counter[t] - th_ditemukan.get(t, 0),
        "h_tercatat": round(th_counter[t] / puncak_th * 100) if puncak_th else 0,
        "h_ditemukan": round(th_ditemukan.get(t, 0) / puncak_th * 100) if puncak_th else 0,
        "pct": pct(th_ditemukan.get(t, 0), th_counter[t]),
    } for t in tahun_urut]

    # Personil (highest rank first)
    personil = []
    seen_names = set()
    kasatker_added = False
    for act in satker_acts:
        if act.get("kasatker_nama") and act["kasatker_nama"] not in seen_names:
            if not kasatker_added:
                personil.append({"is_header": True, "section": "Pimpinan Satuan Kerja"})
                kasatker_added = True
            personil.append({"is_header": False, "primary": True, "role": act.get("kasatker_jabatan") or "Kuasa Pengguna Barang", "name": act["kasatker_nama"], "nip": act.get("kasatker_nip") or "", "jabatan": ""})
            seen_names.add(act["kasatker_nama"])

    pj_added = False
    for act in satker_acts:
        if act.get("penanggung_jawab") and act["penanggung_jawab"] not in seen_names:
            if not pj_added:
                personil.append({"is_header": True, "section": "Penanggung Jawab Inventarisasi"})
                pj_added = True
            personil.append({"is_header": False, "primary": False, "role": f"PJ — {(act.get('nama_kegiatan') or '')[:40]}", "name": act["penanggung_jawab"], "nip": "", "jabatan": ""})
            seen_names.add(act["penanggung_jawab"])

    def _tambah_tim(field, section_label, role_label):
        """Semua tim masuk daftar personil; anggota string era lama dinormalkan
        via _member_dict (dulu dibuang diam-diam oleh filter isinstance)."""
        added = False
        for act in satker_acts:
            for t in map(_member_dict, act.get(field, []) or []):
                nama = t.get("nama")
                if nama and nama not in seen_names:
                    if not added:
                        personil.append({"is_header": True, "section": section_label})
                        added = True
                    personil.append({"is_header": False, "primary": False, "role": role_label,
                                     "name": nama, "nip": t.get("nip") or "", "jabatan": t.get("jabatan") or ""})
                    seen_names.add(nama)

    # Dulu bagian ini hanya memuat tim eksternal — Tim Inti & Tim Pembantu
    # (pelaksana internal) tidak pernah muncul di "Personil Terlibat".
    _tambah_tim("tim_inti", "Tim Inti (Pelaksana)", "Anggota Tim Inti")
    _tambah_tim("tim_pembantu", "Tim Pembantu", "Tim Pembantu")
    _tambah_tim("tim_peneliti", "Tim Peneliti", "Anggota Tim")
    _tambah_tim("tim_pendukung", "Tim Pendukung", "Pendukung")
    # Kartu personil mencetak nomor beserta jenisnya (NIP/NI PPPK/NRP/NIK).
    (personil,) = await _stempel_nomor_berlabel(personil)

    # ── PERSONIL PER KEGIATAN ───────────────────────────────────────────
    #
    # Daftar gabungan di atas membuang nama yang berulang (`seen_names`), jadi
    # orang yang bertugas pada tiga kegiatan hanya muncul sekali — dan
    # pertanyaan "siapa mengerjakan yang mana" justru tak terjawab olehnya.
    # Bagian ini menjawabnya: tiap kegiatan membawa daftarnya sendiri, dan
    # nama yang sama boleh muncul di beberapa kegiatan karena memang begitu
    # keadaannya.
    def _orang_kegiatan(act):
        orang, sudah = [], set()

        def tambah(peran, nama, nip="", jabatan=""):
            nama = (nama or "").strip()
            if not nama or (peran, nama) in sudah:
                return
            sudah.add((peran, nama))
            orang.append({"role": peran, "name": nama, "nip": nip or "",
                          "jabatan": jabatan or ""})

        tambah(act.get("kasatker_jabatan") or "Kuasa Pengguna Barang",
               act.get("kasatker_nama"), act.get("kasatker_nip"))
        tambah("Penanggung Jawab", act.get("penanggung_jawab"))
        for field, peran in (("tim_inti", "Tim Inti"),
                             ("tim_pembantu", "Tim Pembantu"),
                             ("tim_peneliti", "Tim Peneliti"),
                             ("tim_pendukung", "Tim Pendukung")):
            for t in map(_member_dict, act.get(field, []) or []):
                tambah(peran, t.get("nama"), t.get("nip"), t.get("jabatan"))
        return orang

    personil_kegiatan = []
    for act in satker_acts:
        orang = _orang_kegiatan(act)
        if not orang:
            continue
        personil_kegiatan.append({
            "nama": act.get("nama_kegiatan", "-"),
            "nomor": act.get("nomor_surat", "-"),
            "orang": orang,
        })
    personil_kegiatan_ada = len(personil_kegiatan) > 1

    # Identitas instansi untuk sampul — sumber yang SAMA dengan kop surat dan
    # sampul laporan eksekutif, supaya ketiganya tak pernah berbeda.
    #
    # GAGAL-BUKA disengaja. Identitas ini hiasan sampul; substansi laporan tak
    # bergantung padanya. Membiarkan galat pengaturan merobohkan seluruh
    # laporan berarti menukar sampul yang kurang lengkap dengan halaman galat.
    try:
        kop = await pengaturan_kop(source_act) or {}
    except Exception:                                  # noqa: BLE001
        logger.warning("Pengaturan kop tak terbaca untuk laporan satker %s",
                       activity_id, exc_info=True)
        kop = {}

    # ── HALAMAN ANALISIS DISUSUN DENGAN MENGUKUR ────────────────────────
    #
    # Permintaan pemilik: *"perkategori dan lokasi juga buat jangan dibatasi
    # biarkan saja mengalir dan buat smart mengatur dan berbagi posisi dengan
    # bagian lainnya hingga benar benar 1 kertas penuh tidak bisa menampung
    # tataletak yang ada lagi, baru pindah lanjut kekertas berikutnya."*
    #
    # Sebelumnya jumlah panel per halaman ditetapkan di template (dua baris,
    # dua kolom, selesai) dan daftarnya dipangkas 10 teratas agar cukup. Kini
    # panelnya boleh sepanjang datanya, dan penyusun di
    # backend/laporan_tataletak.py yang memutuskan apa masuk halaman mana —
    # dengan MENGUKUR tinggi tiap panel, bukan menebak cacahnya.
    # Judul menyebut SELURUH jenjang yang dipilih, berurutan — pembacanya
    # perlu tahu kedalaman apa yang sedang ia lihat sebelum membaca angkanya,
    # dan panel berjenjang tanpa keterangan itu terbaca sebagai daftar rata
    # yang kebetulan menjorok.
    judul_kategori = "Per Kategori — " + " › ".join(
        kod.LEVEL_LABELS[lv] for lv in kat_levels)
    judul_lokasi = (("Per Lokasi — " + " › ".join(
        _LABEL_DENAH.get(lv, lv) for lv in lok_levels))
        if lok_levels else "Per Lokasi (teks bebas)")
    # Judul menyebut jenjangnya DAN, bila ada, berapa aset yang jatuh di luar
    # lingkup kegiatannya. Angka itu tak boleh hanya jadi satu batang di antara
    # batang lain: ia menunjukkan lingkup yang belum lengkap atau aset yang
    # salah kegiatan, dan keduanya perlu ditanyakan, bukan sekadar dibaca.
    judul_eselon = "Per Unit Organisasi — " + " › ".join(
        _LABEL_ESELON.get(lv, str(lv)) for lv in es_levels)
    if di_luar_lingkup:
        judul_eselon += f" ({len(di_luar_lingkup)} di luar lingkup)"

    panel_analisis = [
        ltl.panel_batang("Kondisi Barang (Ditemukan)", chart_kondisi,
                         "", kolom_nilai="count"),
        ltl.panel_batang("Status Inventarisasi", chart_status,
                         "", kolom_nilai="count"),
        ltl.panel_batang(judul_kategori, chart_kategori,
                         "#1e40af", kolom_nilai="val_fmt"),
        ltl.panel_batang(judul_lokasi, chart_lokasi,
                         "#059669", kolom_nilai="count"),
        ltl.panel_batang(judul_eselon, chart_eselon,
                         "#7c3aed", kolom_nilai="val_fmt"),
    ]
    # Panel yang warnanya kosong memakai warna per-baris (`c.color`); dua
    # panel pertama memang mewarnai tiap batangnya sendiri.
    halaman_analisis = ltl.susun(panel_analisis)

    # ── ANALISIS DATA PER KEGIATAN ──────────────────────────────────────
    #
    # Permintaan pemilik: *"analisis data dan Personil Terlibat masih gabungan
    # semua, itu bagus akan tetapi bagi juga per kegiatannya sehingga tahu
    # jelas pembagiannya seperti apa."*
    #
    # Bagian gabungan TETAP ADA dan tetap lebih dulu — ia menjawab "satker ini
    # seperti apa". Bagian ini menjawab yang berbeda: "sumbangan tiap kegiatan
    # bentuknya seperti apa". Menggantikan yang satu dengan yang lain akan
    # menukar pertanyaan, bukan menjawab keduanya.
    #
    # Persentasenya relatif terhadap kegiatan itu SENDIRI, bukan terhadap
    # satker. Batang "60%" pada kegiatan berisi 5 NUP yang diam-diam dihitung
    # atas 500 NUP satker akan tergambar nyaris tak terlihat, dan pembacanya
    # menyimpulkan kegiatan itu kosong.
    #
    # Eselon I/II sengaja TIDAK diulang di sini: keduanya sifat organisasi,
    # nyaris sama di tiap kegiatan pada satker yang sama, dan mengulangnya
    # menggandakan halaman tanpa menambah keterangan. Keduanya tetap utuh di
    # bagian gabungan.
    def _panel_kegiatan(aset_keg):
        n_keg = len(aset_keg)
        temu_k = [a for a in aset_keg if a.get("inventory_status") == "Ditemukan"]
        kondisi = [{"name": nm,
                    "count": sum(1 for a in temu_k if a.get("condition") == nm),
                    "color": cond_colors[nm]}
                   for nm in ("Baik", "Rusak Ringan", "Rusak Berat")]
        for c in kondisi:
            c["pct"] = pct(c["count"], len(temu_k)) if temu_k else 0
        st_counter = Counter((a.get("inventory_status") or "Belum Diinventarisasi")
                             for a in aset_keg)
        status = [{"name": nm[:18], "count": cnt, "pct": pct(cnt, n_keg),
                   "color": stat_colors.get(nm.split()[0] if nm.startswith("Belum")
                                            else nm, "#64748b")}
                  for nm, cnt in st_counter.most_common()]
        # JENJANG YANG SAMA DENGAN BAGIAN GABUNGAN.
        #
        # Versi pertama bagian ini mengelompokkan menurut field `category` dan
        # `location` yang RATA, sementara bagian gabungan sudah berjenjang.
        # Akibatnya pemilih Jenjang Kategori/Lokasi tak berpengaruh sama sekali
        # di sini — pemilik melaporkannya sebagai "analisis per kegiatan masih
        # tidak berdampak" — dan lebih buruk lagi, dua bagian pada satu laporan
        # mengelompokkan hal yang sama dengan dua cara berbeda. Angkanya lalu
        # tak dapat dibandingkan, dan tak ada satu pun tanda bahwa keduanya
        # memang tak sebanding.
        # Perakit yang SAMA dengan bagian gabungan — hanya asetnya dan angka
        # acuan persentasenya yang berbeda. Dua perakit terpisah adalah cara
        # tercepat membuat kedua bagian diam-diam berbeda lagi.
        return [
            ltl.panel_batang("Kondisi Barang (Ditemukan)", kondisi, "",
                             kolom_nilai="count"),
            ltl.panel_batang("Status Inventarisasi", status, "",
                             kolom_nilai="count"),
            ltl.panel_batang(judul_kategori, _chart_kategori(aset_keg, n_keg),
                             "#1e40af", kolom_nilai="val_fmt"),
            ltl.panel_batang(judul_lokasi, _chart_lokasi(aset_keg, n_keg),
                             "#059669", kolom_nilai="count"),
        ]

    analisis_kegiatan = []
    for act in satker_acts:
        aid = act.get("id", "")
        aset_keg = [a for a in all_assets if a.get("activity_id") == aid]
        # Kegiatan tanpa aset tak diberi halaman: empat panel kosong berturut
        # hanya memakan kertas. Ia tetap tercantum di Capaian per Kegiatan
        # dengan angkanya sendiri, yaitu nol.
        if not aset_keg:
            continue
        analisis_kegiatan.append({
            "nama": act.get("nama_kegiatan", "-"),
            "nomor": act.get("nomor_surat", "-"),
            "count": len(aset_keg),
            "value_fmt": fmt(sum(sp(a) for a in aset_keg)),
            "halaman": ltl.susun(_panel_kegiatan(aset_keg)),
        })
    # Pada satu kegiatan, isinya sama persis dengan bagian gabungan.
    analisis_kegiatan_ada = len(analisis_kegiatan) > 1

    # ── SIMPULAN PER KEGIATAN ───────────────────────────────────────────
    #
    # Permintaan pemilik: *"simpulan juga tidak spesifik terorganisasir dengan
    # baik per kegiatannya."*
    #
    # Simpulan lama hanya berbicara pada tingkat SATKER: "dari 1.240 NUP, 62%
    # ditemukan". Pada satker dengan enam kegiatan, kalimat itu benar tetapi
    # tak dapat ditindaklanjuti — ia tak memberi tahu kegiatan MANA yang
    # tertinggal, dan pembacanya harus membalik halaman untuk mencarinya
    # sendiri. Simpulan yang tak menunjuk tak menutup apa pun.
    #
    # Tiap kegiatan karenanya membawa satu blok simpulannya sendiri: capaian,
    # apa yang menahannya, dan status pengesahannya. Urutannya menurut capaian
    # TERENDAH lebih dulu — yang paling perlu perhatian dibaca lebih dulu,
    # bukan terkubur di bawah kegiatan yang sudah tuntas.
    simpulan_kegiatan = []
    for k in kegiatan_list:
        n = k["count"]
        if n <= 0:
            catatan = "Belum ada BMN tercatat pada kegiatan ini."
            warna, nada = "#94a3b8", "kosong"
        else:
            bagian = [f"<strong>{k['ditemukan']} dari {n} NUP</strong> "
                      f"ditemukan (<strong>{k['pct']}%</strong>)"]
            if k["tidak"]:
                bagian.append(f"<strong>{k['tidak']} NUP</strong> tidak ditemukan")
            if k["belum"]:
                bagian.append(f"<strong>{k['belum']} NUP</strong> belum diperiksa")
            catatan = "; ".join(bagian) + "."
            if k["pct"] >= 90 and not k["belum"]:
                warna, nada = "#059669", "tuntas"
            elif k["pct"] >= 60:
                warna, nada = "#d97706", "berjalan"
            else:
                warna, nada = "#dc2626", "tertinggal"
        # Pengesahan disebut apa adanya: kegiatan dengan capaian 100% yang
        # belum disahkan BELUM selesai secara administratif, dan simpulan yang
        # diam soal itu menyatakan selesai lebih awal dari kenyataannya.
        simpulan_kegiatan.append({
            "nama": k["nama_kegiatan"], "nomor": k["nomor_surat"],
            "periode": k["periode"], "pj": k["pj"],
            "pct": k["pct"], "count": n, "value_fmt": k["value_fmt"],
            "warna": warna, "nada": nada, "disahkan": k["disahkan"],
            "sah": "sudah disahkan" if k["disahkan"] else "belum disahkan",
            "teks": Markup(catatan),
        })
    simpulan_kegiatan.sort(key=lambda x: (x["pct"], -x["count"]))

    # Simpulan
    simpulan = []
    if tc > 0:
        simpulan.append({"color": "#1e40af", "text": f"Dari <strong>{tc} NUP</strong> BMN senilai <strong>Rp {fmt(tv)}</strong>, sebanyak <strong>{pct(len(ditemukan), tc)}%</strong> berhasil ditemukan."})
        if tidak: simpulan.append({"color": "#dc2626", "text": f"<strong>{len(tidak)} NUP</strong> tidak ditemukan senilai <strong>Rp {fmt(sum(sp(a) for a in tidak))}</strong>."})
        if berlebih: simpulan.append({"color": "#d97706", "text": f"<strong>{len(berlebih)} NUP</strong> BMN berlebih senilai <strong>Rp {fmt(sum(sp(a) for a in berlebih))}</strong>."})
        if sengketa: simpulan.append({"color": "#7c3aed", "text": f"<strong>{len(sengketa)} NUP</strong> BMN dalam sengketa."})
        simpulan.append({"color": "#059669", "text": f"Stiker terpasang pada <strong>{st_terpasang} dari {tc}</strong> NUP (<strong>{st_pct}%</strong>)."})
        simpulan.append({"color": "#0ea5e9", "text": f"Rata-rata kelengkapan dokumen: <strong>{dok_pct}%</strong>."})

    return {
        "kode_satker": source_act.get("kode_satker") or "-",
        "nama_satker": source_act.get("nama_satker") or "-",
        "alamat_satker": source_act.get("alamat_satker") or "-",
        "logo_url": kop.get("logo_url") or "",
        "nama_instansi": (kop.get("nama_instansi") or "").strip(),
        "nama_unit": (kop.get("nama_unit_organisasi") or "").strip(),
        "alamat_instansi": (kop.get("alamat_instansi") or "").strip(),
        "tanggal_cetak": _fmt_tanggal_id(datetime.now()),
        "total_kegiatan": len(satker_acts), "total_count": tc, "total_value_fmt": fmt(tv),
        "cnt_ditemukan": len(ditemukan), "pct_ditemukan": pct(len(ditemukan), tc),
        "cnt_tidak": len(tidak), "pct_tidak": pct(len(tidak), tc),
        "cnt_berlebih": len(berlebih), "pct_berlebih": pct(len(berlebih), tc),
        "cnt_sengketa": len(sengketa), "pct_sengketa": pct(len(sengketa), tc),
        "cnt_belum": len(belum), "pct_belum": pct(len(belum), tc),
        "stiker_terpasang": st_terpasang, "stiker_belum": st_belum, "stiker_pct": st_pct, "dok_pct": dok_pct,
        "eselon_list": eselon_list, "kegiatan_list": kegiatan_list,
        "struktur_eselon": struktur_eselon, "struktur_maks": struktur_maks,
        "struktur_sisa": struktur_sisa,
        "pilihan": pilihan,
        "kat_levels": [str(v) for v in kat_levels],
        "pilihan_kat_level": pilihan_kat_level,
        "lok_levels": [str(v) for v in lok_levels],
        "pilihan_lok_level": pilihan_lok_level,
        "lok_sumber": lok_sumber,
        "filter_dipilih": filter_dipilih or {},
        "filter_aktif": lfil.ada_yang_aktif(filter_dipilih),
        "linimasa": linimasa, "linimasa_ada": linimasa_ada,
        "tahun_linimasa": tahun_linimasa,
        "linimasa_pct_stempel": linimasa_pct_stempel,
        "linimasa_perkiraan": linimasa_perkiraan,
        "linimasa_bulan_terakhir": linimasa_bulan_terakhir,
        "linimasa_tahun_berjalan": linimasa_tahun_berjalan,
        "linimasa_stok_awal": linimasa_stok_awal,
        "linimasa_tambah_tahun": linimasa_tambah_tahun,
        "linimasa_akhir_tercatat": linimasa_akhir_tercatat,
        "linimasa_akhir_diperiksa": linimasa_akhir_diperiksa,
        "linimasa_akhir_belum": linimasa_akhir_belum,
        "linimasa_janggal": linimasa_janggal,
        "linimasa_keg": linimasa_keg, "linimasa_keg_ada": linimasa_keg_ada,
        "legenda_kegiatan": legenda_kegiatan,
        "analisis_kegiatan": analisis_kegiatan,
        "analisis_kegiatan_ada": analisis_kegiatan_ada,
        "personil_kegiatan": personil_kegiatan,
        "personil_kegiatan_ada": personil_kegiatan_ada,
        "kategori_lapangan": kategori_lapangan, "per_tahun": per_tahun,
        "chart_kondisi": chart_kondisi, "chart_status": chart_status,
        "chart_kategori": chart_kategori, "chart_lokasi": chart_lokasi,
        "chart_eselon": chart_eselon,
        "es_levels": [str(v) for v in es_levels],
        "pilihan_es_level": pilihan_es_level,
        "label_es_bawaan": label_es_bawaan,
        "n_di_luar_lingkup": len(di_luar_lingkup),
        "chart_per_kegiatan": chart_per_kegiatan,
        "halaman_analisis": halaman_analisis,
        "assets": asset_rows, "dok_headers": dok_headers, "dok_rows": dok_rows,
        "dok_note": dok_note,
        "personil": personil,
        # Trusted server-built HTML → Markup so autoescape keeps the <strong> tags.
        "simpulan": [{**s, "text": Markup(s["text"])} for s in simpulan],
        "simpulan_kegiatan": simpulan_kegiatan,
        "tim": [_member_dict(t) for act in satker_acts for t in (act.get("tim_peneliti", []) or [])],
        "tim_pendukung": [_member_dict(t) for act in satker_acts for t in (act.get("tim_pendukung", []) or [])],
        "tim_inti": [_member_dict(t) for act in satker_acts for t in (act.get("tim_inti", []) or [])],
        "tim_pembantu": [_member_dict(t) for act in satker_acts for t in (act.get("tim_pembantu", []) or [])],
        "kesimpulan": source_act.get("kesimpulan", ""),
    }


#: Nama parameter yang DIKELOLA formulir filter. Sisanya — token autentikasi,
#: satker aktif, apa pun yang ditambahkan kemudian — harus ikut terbawa.
_PARAM_FILTER = ("kegiatan", "tahun", "status", "kondisi", "lokasi",
                 "dari", "sampai", "kat_level", "lok_level", "es_level")


def _param_bukan_filter(request: Request) -> list:
    """Parameter query yang BUKAN milik formulir filter, sebagai (nama, nilai).

    Formulir `method="get"` MENGGANTI seluruh query string dengan isiannya
    sendiri — itu perilaku HTML, bukan kekeliruan peramban. Pratinjau laporan
    dibuka dengan `?token=<jwt>&sa=<satker>` karena `window.open` tak bisa
    mengirim header Authorization; tanpa dititipkan kembali sebagai input
    tersembunyi, menekan "Terapkan Filter" membuang tokennya dan server
    menjawab 401 "Autentikasi diperlukan".

    Dikembalikan sebagai daftar UMUM, bukan daftar nama yang dihafal: parameter
    baru yang ditambahkan kelak ikut selamat tanpa memperbaiki cacat yang sama
    untuk kedua kalinya.
    """
    return [(k, v) for k, v in request.query_params.multi_items()
            if k not in _PARAM_FILTER]


def _filter_laporan_satker(kegiatan, tahun, status, kondisi, lokasi,
                           dari: str = "", sampai: str = "",
                           kat_level=None, lok_level=None,
                           es_level=None) -> dict:
    """Rakit filter laporan dari query string.

    Tiap dimensi menerima parameter BERULANG (`?tahun=2023&tahun=2024`) —
    itulah bentuk "dua pilihan pada filter yang sama" yang diminta. FastAPI
    menyerahkannya sebagai list, dan `laporan_filter.bersihkan` membuang
    nilai kosong supaya formulir yang dikirim tanpa centang tak berubah makna
    menjadi "hanya yang bernilai kosong".
    """
    return {"kegiatan": kegiatan, "tahun": tahun, "status": status,
            "kondisi": kondisi, "lokasi": lokasi,
            "dari": dari or "", "sampai": sampai or "",
            # Pilihan TAMPILAN, bukan penyaring: ia mengubah jenjang
            # pengelompokan panel kategori, tidak membuang satu aset pun.
            # Karena itu ia sengaja TIDAK ikut `ada_yang_aktif()` — laporan
            # yang menyatakan dirinya "tersaring" hanya karena jenjangnya
            # diganti akan berbohong tentang cakupannya.
            # Jenjang menerima BEBERAPA nilai, sama seperti dimensi filter
            # lain: memilih Golongan dan Bidang sekaligus menghasilkan dua
            # panel berdampingan.
            "kat_level": kat_level or [], "lok_level": lok_level or [],
            "es_level": es_level or []}


@reports_router.get("/inventory-activities/{activity_id}/laporan-satker-html")
async def laporan_satker_html(activity_id: str, request: Request,
                              kegiatan: List[str] = Query(default=[]),
                              tahun: List[str] = Query(default=[]),
                              status: List[str] = Query(default=[]),
                              kondisi: List[str] = Query(default=[]),
                              lokasi: List[str] = Query(default=[]),
                              dari: str = "", sampai: str = "",
                              kat_level: List[str] = Query(default=[]),
                              lok_level: List[str] = Query(default=[]),
                              es_level: List[str] = Query(default=[]),
                              _user: dict = Depends(require_user_or_query_token)):
    """Pratinjau HTML laporan gabungan satker — interaktif, dengan filter."""
    await pastikan_akses_kegiatan_id(_user, activity_id)
    from jinja2 import Environment, FileSystemLoader
    data = await _build_satker_report_v2(activity_id, _filter_laporan_satker(
        kegiatan, tahun, status, kondisi, lokasi, dari, sampai, kat_level,
        lok_level, es_level))
    if not data:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    data["preview"] = True
    # Token & satker-aktif dititipkan kembali ke formulir filter; lihat
    # `_param_bukan_filter`.
    data["param_bawaan"] = _param_bukan_filter(request)
    env = _jinja_env()
    template = env.get_template("laporan_satker_v2.html")
    html = template.render(**data)
    return HTMLResponse(content=html)


@reports_router.get("/inventory-activities/{activity_id}/laporan-satker-pdf")
@limiter.limit("4/minute")
async def laporan_satker_pdf(request: Request, activity_id: str,
                             kegiatan: List[str] = Query(default=[]),
                             tahun: List[str] = Query(default=[]),
                             status: List[str] = Query(default=[]),
                             kondisi: List[str] = Query(default=[]),
                             lokasi: List[str] = Query(default=[]),
                             dari: str = "", sampai: str = "",
                             kat_level: List[str] = Query(default=[]),
                             lok_level: List[str] = Query(default=[]),
                             es_level: List[str] = Query(default=[]),
                             _user: dict = Depends(require_user_or_query_token)):
    """Generate Laporan per Satker as PDF using weasyprint.

    Render weasyprint SANGAT berat (CPU-bound, bisa berdetik-detik) —
    di-offload ke thread agar event loop tak terblokir + rate-limit
    (REVIEW-9 R4; pola AUTH-D endpoint mahal)."""
    await pastikan_akses_kegiatan_id(_user, activity_id)
    from jinja2 import Environment, FileSystemLoader
    import weasyprint
    # Filter yang SAMA dengan pratinjau. Tanpa ini, tombol "Cetak" pada
    # laporan tersaring akan menghasilkan PDF berisi seluruh satker —
    # dokumen yang isinya berbeda dari yang barusan dibaca di layar.
    data = await _build_satker_report_v2(activity_id, _filter_laporan_satker(
        kegiatan, tahun, status, kondisi, lokasi, dari, sampai, kat_level,
        lok_level, es_level))
    if not data:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    data["preview"] = False
    env = _jinja_env()
    template = env.get_template("laporan_satker_v2.html")
    html_content = template.render(**data)

    def _render_pdf() -> bytes:
        return weasyprint.HTML(string=html_content).write_pdf()

    pdf_bytes = await asyncio.to_thread(_render_pdf)
    output = io.BytesIO(pdf_bytes)
    filename = f"Laporan_Inventarisasi_{data['kode_satker']}_{activity_id[:8]}.pdf"
    return StreamingResponse(output, media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="{filename}"'})


# ============================================================================
# DAFTAR PEMEGANG ASET — dokumen pendukung per kegiatan
# ============================================================================


async def _unit_luar_pemegang(activity, rekap) -> dict:
    """{nip: "instansi — satker — unit"} untuk pemegang orang luar (PGW-09).
    Internal menang (Master Pegawai satker kegiatan); internal tak berubah."""
    import direktori_pegawai as dp
    ks = str((activity or {}).get("kode_satker") or "").strip()

    def scope(q):
        return {**q, "kode_satker": {"$in": [ks, "", None]}} if ks else q
    return await dp.unit_orang_luar_per_nip([p.get("nip") for p in rekap], scope,
                                            database=db)


def _jabatan_pemegang(p, unit_luar, esc, pemisah) -> str:
    """Sel Jabatan; pemegang orang luar ditambah instansinya (label_unit_orang)."""
    jab = esc(str(p.get("jabatan") or "-"))
    unit = unit_luar.get(str(p.get("nip") or "").strip())
    return f"{jab}{pemisah}{esc(unit)}" if unit else jab

@reports_router.get("/inventory-activities/{activity_id}/daftar-pemegang-pdf")
async def generate_daftar_pemegang_pdf(activity_id: str,
                                       _user: dict = Depends(require_user_or_query_token)):
    """Daftar Pemegang Aset per kegiatan (dokumen pendukung): rekap per
    pemegang (jumlah aset + kelengkapan BAST terunggah) diikuti rincian aset
    per pemegang. Sumber data = field pemegang modul inventarisasi, digrup
    dengan logika yang sama seperti halaman Aset per Pemegang
    (`penggunaan_utils.rekap_pemegang`)."""
    from xml.sax.saxutils import escape
    from reportlab.platypus import Paragraph, Spacer, Table
    from reportlab.lib.units import mm as rl_mm
    from penggunaan_utils import kunci_pemegang, rekap_pemegang

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)
    settings = await pengaturan_kop(activity)

    assets = await baca_laporan_lengkap(db.assets.find(
        {"activity_id": activity_id},
        {"_id": 0, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
         "user": 1, "pengguna_nip": 1, "pengguna_melekat_ke": 1,
         "pengguna_jabatan": 1, "operasional_jenis": 1, "nomor_bast": 1,
         "bast_file_id": 1, "location": 1},
    ), 100000, "Data aset laporan")
    # Kolom nomor mencetak jenisnya (NIP/NI PPPK/NRP/NIK) — bukan angka telanjang.
    (rekap,) = await _stempel_nomor_berlabel(rekap_pemegang(assets))
    tanpa_pemegang = [a for a in assets if kunci_pemegang(a) is None]
    unit_luar = await _unit_luar_pemegang(activity, rekap)

    # Rincian aset per pemegang — kunci sama dengan rekap_pemegang
    per_kunci = {}
    for a in assets:
        k = kunci_pemegang(a)
        if k is not None:
            per_kunci.setdefault(k, []).append(a)

    buffer = io.BytesIO()
    doc = _std_doc(buffer)
    st = _get_report_styles()
    cell = st['Cell']
    cellc = st['CellCenter']
    header_style = st['TableHeader']

    elements = []
    elements.extend(_kop_surat_flowables(settings, doc.width))
    elements.extend(_title_block("DAFTAR PEMEGANG ASET"))
    elements.append(_info_kegiatan_2kolom(activity, settings, doc.width))
    elements.append(Spacer(1, 2.5 * rl_mm))
    elements.append(Paragraph(
        f"Jumlah pemegang: <b>{len(rekap)}</b> · Aset ber-pemegang: "
        f"<b>{len(assets) - len(tanpa_pemegang)}</b> · Aset tanpa pemegang: "
        f"<b>{len(tanpa_pemegang)}</b> (dari {len(assets)} aset kegiatan). "
        "Kolom BAST menghitung dokumen BAST TERUNGGAH per aset.", st['Meta']))
    elements.append(Spacer(1, 2.5 * rl_mm))

    # ── Tabel A: rekap per pemegang ──
    data_a = [[Paragraph(h, header_style) for h in
               ("No", "Nama Pemegang", "No. Identitas", "Melekat Ke", "Jabatan",
                "Jml\nAset", "BAST", "Status")]]
    for i, p in enumerate(rekap, 1):
        data_a.append([
            Paragraph(str(i), cellc),
            Paragraph(escape(str(p["nama"])), cell),
            Paragraph(escape(p["nip_berlabel"] or "-"), cellc),
            Paragraph(escape(str(p["melekat_ke"] or "-")), cellc),
            Paragraph(_jabatan_pemegang(p, unit_luar, escape, "<br/>"), cell),
            Paragraph(str(p["jumlah_aset"]), cellc),
            Paragraph(f"{p['jumlah_bast']}/{p['jumlah_aset']}", cellc),
            Paragraph("Lengkap" if p["lengkap"] else "Belum", cellc),
        ])
    if not rekap:
        data_a.append([Paragraph("-", cellc)]
                      + [Paragraph("Belum ada aset ber-pemegang", cell)]
                      + [Paragraph("-", cellc) for _ in range(6)])
    ta = Table(data_a, colWidths=_fit_col_widths(
        [20, 100, 78, 58, 88, 30, 36, 44], doc.width), repeatRows=1)
    ta.setStyle(_std_table_style(zebra=True))
    elements.append(ta)

    # ── Tabel B: rincian aset per pemegang (urutan mengikuti rekap) ──
    if rekap:
        elements.append(Spacer(1, 5 * rl_mm))
        elements.append(Paragraph("<b>Rincian Aset per Pemegang</b>", st['Heading']))
        elements.append(Spacer(1, 1.5 * rl_mm))
        data_b = [[Paragraph(h, header_style) for h in
                   ("No", "Pemegang", "Kode Barang", "NUP", "Nama Barang",
                    "No. BAST")]]
        n = 0
        for p in rekap:
            kunci = (" ".join(str(p["nama"]).split()).lower(),
                     str(p["nip"] or "").strip())
            for a in per_kunci.get(kunci, []):
                n += 1
                bast = str(a.get("nomor_bast") or "").strip() or "-"
                if a.get("bast_file_id"):
                    bast += " (terunggah)"
                data_b.append([
                    Paragraph(str(n), cellc),
                    Paragraph(escape(str(p["nama"])), cell),
                    Paragraph(escape(str(a.get("asset_code") or "-")), cellc),
                    Paragraph(escape(str(a.get("NUP") or "-")), cellc),
                    Paragraph(escape(str(a.get("asset_name") or "-")), cell),
                    Paragraph(escape(bast), cell),
                ])
        tb = Table(data_b, colWidths=_fit_col_widths(
            [20, 92, 76, 30, 120, 96], doc.width), repeatRows=1)
        tb.setStyle(_std_table_style(zebra=True))
        elements.append(tb)

    elements.append(Spacer(1, 8 * rl_mm))
    # per_iso hari ini WAJIB — tanpa tanggal, rentang berlaku SK pejabat
    # tidak dicek sehingga KPB kedaluwarsa bisa terpilih (temuan #41).
    ttd = await _penandatangan_kpb(
        settings, datetime.now(timezone.utc).date().isoformat(),
        kode_satker_user(_user))
    elements.extend(_signature_block([
        {'pre': [_tempat_tanggal_laporan(settings)],
         'header': _header_kpb(ttd),
         'nama': ttd["nama"],
         'after': await _baris_nip_ttd(ttd['nip'])},
    ], doc.width))

    footer = _page_footer_factory("Daftar Pemegang Aset")
    await asyncio.to_thread(doc.build, elements, onFirstPage=footer, onLaterPages=footer)
    buffer.seek(0)
    return StreamingResponse(
        buffer, media_type="application/pdf",
        headers={"Content-Disposition":
                 f'attachment; filename="Daftar_Pemegang_Aset_{activity_id[:8]}.pdf"'})


def _info_kegiatan_rows(activity, ident):
    """Baris info kegiatan (Label, Nilai) untuk meta_table Word."""
    periode = (f"{_fmt_tanggal_id(activity.get('tanggal_mulai')) or '-'} s.d. "
               f"{_fmt_tanggal_id(activity.get('tanggal_selesai')) or '-'}")
    return [
        ("Satuan Kerja", ident["satker_name"]),
        ("Nomor SK", activity.get("nomor_surat") or "-"),
        ("Kegiatan", activity.get("nama_kegiatan") or "-"),
        ("Periode Inventarisasi", periode),
    ]


@reports_router.get("/inventory-activities/{activity_id}/daftar-pemegang-docx")
async def generate_daftar_pemegang_docx(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Versi Word (.docx) editable Daftar Pemegang Aset."""
    import docx_utils as DX
    from penggunaan_utils import kunci_pemegang, rekap_pemegang

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)
    settings = await pengaturan_kop(activity)
    ident = _activity_identity(activity, settings)

    assets = await baca_laporan_lengkap(db.assets.find(
        {"activity_id": activity_id},
        {"_id": 0, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
         "user": 1, "pengguna_nip": 1, "pengguna_melekat_ke": 1,
         "pengguna_jabatan": 1, "operasional_jenis": 1, "nomor_bast": 1,
         "bast_file_id": 1, "location": 1},
    ), 100000, "Data aset laporan")
    # Kolom nomor mencetak jenisnya (NIP/NI PPPK/NRP/NIK) — bukan angka telanjang.
    (rekap,) = await _stempel_nomor_berlabel(rekap_pemegang(assets))
    tanpa_pemegang = [a for a in assets if kunci_pemegang(a) is None]
    unit_luar = await _unit_luar_pemegang(activity, rekap)
    per_kunci = {}
    for a in assets:
        k = kunci_pemegang(a)
        if k is not None:
            per_kunci.setdefault(k, []).append(a)

    d = DX.doc_baru()
    DX.page_footer(d, "Daftar Pemegang Aset")
    DX.kop_surat(d, settings)
    DX.title_block(d, "DAFTAR PEMEGANG ASET")
    DX.meta_table(d, _info_kegiatan_rows(activity, ident))
    DX.para(d, f"Jumlah pemegang: {len(rekap)} · Aset ber-pemegang: "
               f"{len(assets) - len(tanpa_pemegang)} · Aset tanpa pemegang: "
               f"{len(tanpa_pemegang)} (dari {len(assets)} aset kegiatan). Kolom BAST "
               f"menghitung dokumen BAST TERUNGGAH per aset.", size=9, space_before=4)

    rows_a = [[str(i), p["nama"], p["nip_berlabel"] or "-", str(p["melekat_ke"] or "-"),
               _jabatan_pemegang(p, unit_luar, str, "\n"), str(p["jumlah_aset"]),
               f"{p['jumlah_bast']}/{p['jumlah_aset']}",
               "Lengkap" if p["lengkap"] else "Belum"]
              for i, p in enumerate(rekap, 1)]
    if not rows_a:
        rows_a = [["-", "Belum ada aset ber-pemegang", "-", "-", "-", "-", "-", "-"]]
    DX.data_table(d, ["No", "Nama Pemegang", "No. Identitas", "Melekat Ke", "Jabatan",
                      "Jml Aset", "BAST", "Status"], rows_a,
                  align_center={0, 5, 6, 7}, font_size=8)

    if rekap:
        DX.para(d, "Rincian Aset per Pemegang", bold=True, justify=False, space_before=6, space_after=2)
        rows_b = []
        n = 0
        for p in rekap:
            kunci = (" ".join(str(p["nama"]).split()).lower(), str(p["nip"] or "").strip())
            for a in per_kunci.get(kunci, []):
                n += 1
                bast = str(a.get("nomor_bast") or "").strip() or "-"
                if a.get("bast_file_id"):
                    bast += " (terunggah)"
                rows_b.append([str(n), p["nama"], str(a.get("asset_code") or "-"),
                               str(a.get("NUP") or "-"), str(a.get("asset_name") or "-"), bast])
        DX.data_table(d, ["No", "Pemegang", "Kode Barang", "NUP", "Nama Barang", "No. BAST"],
                      rows_b, align_center={0, 3}, font_size=8)

    ttd = await _penandatangan_kpb(settings, datetime.now(timezone.utc).date().isoformat(),
                                   kode_satker_user(_user))
    peta = await _peta_status_kepegawaian([ttd.get("nip")])
    DX.signature_single(d, nama=ttd["nama"], header=_header_kpb(ttd),
                        pre_lines=[_tempat_tanggal_laporan(settings)],
                        nip=ttd["nip"], status=peta.get(str(ttd.get("nip") or "").strip(), ""))

    return StreamingResponse(io.BytesIO(DX.to_bytes(d)), media_type=_DOCX_MIME,
                             headers={"Content-Disposition": f'attachment; filename="Daftar_Pemegang_Aset_{activity_id[:8]}.docx"'})


# ============================================================================
# LHI - LAPORAN HASIL INVENTARISASI LENGKAP
# ============================================================================

async def _get_pdf_buffer_from_response(response):
    """Extract BytesIO buffer from StreamingResponse body_iterator"""
    content = b""
    async for chunk in response.body_iterator:
        if isinstance(chunk, bytes):
            content += chunk
        else:
            content += chunk.encode()
    return io.BytesIO(content)


@reports_router.get("/inventory-activities/{activity_id}/lhi-pdf")
async def generate_lhi_pdf(activity_id: str, _user: dict = Depends(require_user_or_query_token)):
    """Generate LHI (Laporan Hasil Inventarisasi BMN) - Complete package PDF
    Combines: Cover Page + BAHI + RHI + 6 DBHI + DBKP per Golongan +
    SP Hasil + SP Pelaksanaan
    """
    from pypdf import PdfWriter

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)

    settings = await pengaturan_kop(activity)

    merger = PdfWriter()
    merger.add_metadata({"/Title": "Laporan Hasil Inventarisasi BMN", "/Creator": "AMAN IKN"})

    # 1. Cover page
    sections_added = 0
    sampul_gagal = False
    try:
        cover_buffer = await _generate_cover_page(activity, settings)
        if cover_buffer.getbuffer().nbytes > 0:
            merger.append(cover_buffer)
            sections_added += 1
        else:
            sampul_gagal = True
    except Exception as e:
        logger.warning(f"LHI: Failed to generate cover page: {e}")
        sampul_gagal = True

    # 2. Generate all PDFs in order as per LKPP 85/2025.
    # PENTING: `_user` WAJIB diteruskan ke tiap generator — dipanggil
    # internal (bukan lewat FastAPI), sehingga tanpa ini parameter _user
    # berisi objek Depends mentah dan guard satker di dalam generator
    # melempar error → bagian laporan hilang DIAM-DIAM dari LHI (bug
    # "LHI tidak terunduh keseluruhan").
    pdf_sections = [
        ("BAHI", generate_bahi_pdf, {"activity_id": activity_id}),
        ("RHI", generate_rhi_pdf, {"activity_id": activity_id}),
        ("DBHI Kondisi Baik", generate_dbhi_pdf, {"activity_id": activity_id, "dbhi_type": "kondisi-baik"}),
        ("DBHI Rusak Ringan", generate_dbhi_pdf, {"activity_id": activity_id, "dbhi_type": "kondisi-rusak-ringan"}),
        ("DBHI Rusak Berat", generate_dbhi_pdf, {"activity_id": activity_id, "dbhi_type": "kondisi-rusak-berat"}),
        ("DBHI Berlebih", generate_dbhi_pdf, {"activity_id": activity_id, "dbhi_type": "berlebih"}),
        ("DBHI Tidak Ditemukan", generate_dbhi_pdf, {"activity_id": activity_id, "dbhi_type": "tidak-ditemukan"}),
        ("DBHI Sengketa", generate_dbhi_pdf, {"activity_id": activity_id, "dbhi_type": "sengketa"}),
        ("DBKP per Golongan", generate_dbkp_pdf, {"activity_id": activity_id}),
        ("SP Hasil", generate_sp_hasil_pdf, {"activity_id": activity_id}),
        ("SP Pelaksanaan", generate_sp_pelaksanaan_pdf, {"activity_id": activity_id}),
    ]

    bagian_gagal = ["Sampul"] if sampul_gagal else []
    for section_name, gen_func, kwargs in pdf_sections:
        try:
            response = await gen_func(**kwargs, _user=_user)
            pdf_buffer = await _get_pdf_buffer_from_response(response)
            if pdf_buffer.getbuffer().nbytes > 0:
                merger.append(pdf_buffer)
                sections_added += 1
            else:
                bagian_gagal.append(section_name)
        except Exception as e:
            logger.warning(f"LHI: Failed to generate {section_name}: {e}")
            bagian_gagal.append(section_name)
            continue

    # Semua bagian selalu bisa dirender (tabel kosong pun tetap tercetak),
    # jadi kegagalan = bug nyata. Jangan kirim LHI parsial diam-diam —
    # beri tahu bagian mana yang gagal agar bisa dilaporkan/diperbaiki.
    if bagian_gagal:
        merger.close()
        raise HTTPException(
            status_code=500,
            detail="Gagal menyusun LHI lengkap — bagian bermasalah: "
                   + ", ".join(bagian_gagal))

    output = io.BytesIO()
    merger.write(output)
    merger.close()
    output.seek(0)

    if sections_added == 0:
        raise HTTPException(status_code=500, detail="Gagal generate LHI - tidak ada bagian yang berhasil dibuat")

    filename = f"LHI_Lengkap_{activity_id[:8]}.pdf"
    return StreamingResponse(output, media_type="application/pdf",
                             headers={"Content-Disposition": f'attachment; filename="{filename}"'})


# ============================================================================
# BATCH PDF ZIP DOWNLOAD
# ============================================================================

class BatchPDFRequest(BaseModel):
    types: List[str]
    # Kolom tambahan PDF Eksekutif (SPM/Perolehan/BAST dll.) — supaya isi
    # ZIP identik dengan unduhan tunggal yang memakai pilihan yang sama.
    detail_fields: str = ""
    data_group_by: str = ""
    sort_by: str = "newest"
    # Filter daftar aset yang sedang aktif di layar (nama kunci = nama query
    # param GET /assets). Ikut diterapkan ke laporan Eksekutif / Barang
    # Serupa / Data Aset di dalam ZIP supaya isinya sama dengan unduhan
    # tunggal saat filter menyala.
    filter: dict = {}

BATCH_PDF_MAP = {
    "rhi": ("RHI", generate_rhi_pdf),
    "bahi": ("BAHI", generate_bahi_pdf),
    "sp-hasil": ("SP_Hasil", generate_sp_hasil_pdf),
    "sp-pelaksanaan": ("SP_Pelaksanaan", generate_sp_pelaksanaan_pdf),
    "berita-acara": ("Berita_Acara", generate_berita_acara_pdf),
    "sptjm": ("SPTJM", generate_sptjm_pdf),
    "surat-koreksi": ("Surat_Koreksi", generate_surat_koreksi_pdf),
    "executive-summary": ("Laporan_Eksekutif", generate_executive_summary_pdf),
    "dbkp": ("DBKP", generate_dbkp_pdf),
    "daftar-pemegang": ("Daftar_Pemegang_Aset", generate_daftar_pemegang_pdf),
}

BATCH_DBHI_TYPES = [
    "kondisi-baik", "kondisi-rusak-ringan", "kondisi-rusak-berat",
    "berlebih", "tidak-ditemukan", "kesalahan-pencatatan",
    "tidak-ditemukan-lainnya", "sengketa"
]


@reports_router.post("/inventory-activities/{activity_id}/batch-pdf-zip")
@limiter.limit("3/minute")
async def batch_download_pdf_zip(request: Request, activity_id: str,
                                 payload: BatchPDFRequest,
                                 _user: dict = Depends(require_user)):
    """Generate a ZIP file containing multiple selected PDF reports"""
    import zipfile

    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan_id(_user, activity_id)

    # Dedup + batasi jumlah tipe: batch kini memuat tipe super-berat (lhi =
    # 12 sub-laporan; executive-data = semua halaman) — tanpa batas, body
    # {"types": ["lhi"]*100} membakar CPU menit-menit per request.
    types = list(dict.fromkeys(payload.types or []))
    if not types:
        raise HTTPException(status_code=400, detail="Pilih minimal satu laporan")
    if len(types) > 40:
        raise HTTPException(status_code=400,
                            detail="Terlalu banyak laporan dalam satu batch (maks. 40)")
    detail_fields = str(payload.detail_fields or "")
    f_aset = filter_laporan_dari_map(payload.filter or {})
    try:
        dap.validasi_pilihan(payload.data_group_by, payload.sort_by)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    zip_buffer = io.BytesIO()
    generated = []
    errors = []
    failure_statuses = []

    # PENTING: `_user` WAJIB diteruskan ke tiap generator — dipanggil
    # internal (bukan lewat FastAPI), tanpa ini guard satker di dalam
    # generator melempar error dan laporan hilang DIAM-DIAM dari ZIP.
    with zipfile.ZipFile(zip_buffer, 'w', zipfile.ZIP_DEFLATED) as zf:
        for report_type in types:
            try:
                if report_type.startswith("dbhi-"):
                    dbhi_type = report_type[5:]
                    if dbhi_type in BATCH_DBHI_TYPES:
                        response = await generate_dbhi_pdf(activity_id, dbhi_type, _user=_user)
                        pdf_buffer = await _get_pdf_buffer_from_response(response)
                        filename = f"DBHI_{dbhi_type.replace('-', '_')}_{activity_id[:8]}.pdf"
                        zf.writestr(filename, pdf_buffer.getvalue())
                        generated.append(filename)
                    else:
                        # Kunci tak dikenal TIDAK boleh hilang diam-diam —
                        # kelas bug yang sama dgn #482.
                        errors.append(f"{report_type}: tipe DBHI tidak dikenal")
                    continue

                if report_type == "cover":
                    settings = await pengaturan_kop(activity)
                    cover_buffer = await _generate_cover_page(activity, settings)
                    if cover_buffer.getbuffer().nbytes > 0:
                        zf.writestr(f"Sampul_LHI_{activity_id[:8]}.pdf", cover_buffer.getvalue())
                        generated.append("Sampul_LHI.pdf")
                    continue

                if report_type == "lhi":
                    # Paket LHI Lengkap (gabungan semua bagian) ikut ZIP.
                    response = await generate_lhi_pdf(activity_id, _user=_user)
                    pdf_buffer = await _get_pdf_buffer_from_response(response)
                    filename = f"LHI_Lengkap_{activity_id[:8]}.pdf"
                    zf.writestr(filename, pdf_buffer.getvalue())
                    generated.append(filename)
                    continue

                if report_type == "executive-grouped":
                    # Susunan PDF yang sama dengan Data Aset ikut diteruskan.
                    response = await generate_executive_grouped_pdf(
                        activity_id, detail_fields=detail_fields,
                        filter_aset=f_aset, _user=_user,
                        data_group_by=payload.data_group_by)
                    pdf_buffer = await _get_pdf_buffer_from_response(response)
                    filename = f"Eksekutif_Barang_Serupa_{activity_id[:8]}.pdf"
                    zf.writestr(filename, pdf_buffer.getvalue())
                    generated.append(filename)
                    continue

                if report_type == "executive-data":
                    # Seluruh halaman Data Aset (499 aset per halaman).
                    info = await executive_data_info(
                        activity_id, filter_aset=f_aset, _user=_user)
                    for p in info.get("pages", []):
                        response = await generate_executive_data_pdf(
                            activity_id, page=p["page"],
                            detail_fields=detail_fields,
                            data_group_by=payload.data_group_by, sort_by=payload.sort_by,
                            filter_aset=f_aset, _user=_user)
                        pdf_buffer = await _get_pdf_buffer_from_response(response)
                        filename = (f"Data_Aset_{p['start']}-{p['end']}"
                                    f"_{activity_id[:8]}.pdf")
                        zf.writestr(filename, pdf_buffer.getvalue())
                        generated.append(filename)
                    continue

                if report_type in BATCH_PDF_MAP:
                    label, gen_func = BATCH_PDF_MAP[report_type]
                    # Laporan Eksekutif ikut filter; laporan resmi lain
                    # (RHI/BAHI/DBKP dst.) SELALU utuh — dokumen legal
                    # tak boleh tersaring diam-diam.
                    if report_type == "executive-summary":
                        response = await gen_func(activity_id,
                                                  filter_aset=f_aset, _user=_user)
                    else:
                        response = await gen_func(activity_id, _user=_user)
                    pdf_buffer = await _get_pdf_buffer_from_response(response)
                    filename = f"{label}_{activity_id[:8]}.pdf"
                    zf.writestr(filename, pdf_buffer.getvalue())
                    generated.append(filename)
                else:
                    errors.append(f"{report_type}: tipe laporan tidak dikenal")

            except HTTPException as e:
                failure_statuses.append(e.status_code)
                logger.warning(f"Batch ZIP: Failed to generate {report_type}: {e.detail}")
                errors.append(f"{report_type}: {e.detail}")
            except Exception as e:
                # Jangan bocorkan string error internal ke pengguna.
                logger.warning(f"Batch ZIP: Failed to generate {report_type}: {e}")
                errors.append(f"{report_type}: gagal dibuat (galat internal — cek log server)")

        # Kegagalan JANGAN diam-diam: sertakan daftarnya di dalam ZIP agar
        # pengguna tahu laporan mana yang tidak ikut dan bisa melaporkannya.
        if errors:
            zf.writestr(
                "_LAPORAN-GAGAL.txt",
                "Laporan berikut GAGAL dibuat dan tidak ada dalam ZIP ini:\n"
                + "\n".join(f"- {e}" for e in errors) + "\n")

    if not generated:
        if failure_statuses and len(failure_statuses) == len(errors) and all(code == 413 for code in failure_statuses):
            raise HTTPException(413, "Dataset laporan terlalu besar. Buat laporan per kegiatan atau gunakan ekspor CSV; tidak ada laporan parsial yang dibuat.")
        raise HTTPException(status_code=500, detail="Tidak ada laporan yang berhasil di-generate")

    zip_buffer.seek(0)
    filename = f"Laporan_Batch_{activity_id[:8]}.zip"
    return StreamingResponse(
        zip_buffer,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'}
    )

