"""
Export routes (CSV, PDF, XLSX), document file serving, bulk delete.
Extracted from assets.py for clean separation of concerns.
"""
import io
from pegawai_utils import label_identitas_cetak
import asyncio
from decimal import Decimal
import os
import base64
import logging
from datetime import datetime, timedelta, timezone
from typing import Annotated, List, Optional
from pathlib import Path
from fastapi import APIRouter, HTTPException, Query, Request, Depends
from auth_utils import (create_docfile_token, require_admin, require_user,
                        require_user_docfile)
from fastapi.responses import StreamingResponse

from reportlab.lib.pagesizes import A4
from reportlab.lib import colors
from reportlab.lib.units import mm
from reportlab.platypus import SimpleDocTemplate, Table, TableStyle, Paragraph, Spacer, Image as RLImage, Frame
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
import xlsxwriter
from PIL import Image as PILImage

from asset_filter_details import DetailFilterAset, baca_detail_filter_aset, nomor_psp_filter
from asset_fields import SCALAR_FIELD_NAMES
from checklist_storage import photo_count as checklist_photo_count, safe_checklist
from operasional_utils import nama_jenis_operasional
from marker_export import (DaftarTiang, PosisiGambar, TataLetakAset, desain_rambu, gambar_pin,
                           gambar_tiang, muat_galeri, warna_aset)
from marker_report import sisipkan_gambar, tabel_marker_khusus, tulis_lembar_marker
from routes.assets import build_asset_search_query, array_field, terapkan_filter_psp
import organisasi_utils as org
from db import db
from asset_sorting import ekspresi_harga, harga_float
from shared_utils import (limiter, invalidate_asset_cache, log_audit,
                          get_photo_from_gridfs, kode_satker_user,
                          pastikan_akses_aset,
                          pastikan_akses_kegiatan_id, scope_query_aset, sel_csv)


def _token_media(user: dict) -> str:
    """Token untuk DITANAM di tautan doc-file dalam berkas ekspor.

    Tautan itu dibuka belakangan dari spreadsheet — tak ada header
    Authorization di sana. Token membuatnya tetap bisa dibuka pemiliknya
    TANPA mengembalikan endpoint ke anonim.

    Memakai token ber-scope "docfile" (7 hari, HANYA sah untuk rute ini),
    bukan token media (30 hari, diterima ~30 endpoint) — berkas ekspor rutin
    dikirim ke KPKNL/auditor, jadi kredensial di dalamnya harus sesempit
    mungkin (REVIEW-9 R10).
    """
    return create_docfile_token(
        str((user or {}).get("id") or ""),
        str((user or {}).get("username") or ""),
        int((user or {}).get("sesi_epoch") or 0))

logger = logging.getLogger(__name__)
exports_router = APIRouter()

# Batas aman jumlah aset untuk ekspor BERFOTO (XLSX embed gambar & PDF thumbnail).
# Build-nya sinkron & menahan seluruh workbook/dokumen + semua bytes gambar di
# RAM sampai selesai — tanpa cap, ribuan aset berfoto bisa meng-OOM & meng-crash
# proses backend (dampak lintas-pengguna). Di atas ambang → arahkan ke Ekspor
# CSV (streaming, ringan, tanpa foto) atau persempit filter/kegiatan.
MAX_FOTO_EXPORT_ASSETS = 5000

def _safe_price_float(val) -> float:
    """purchase_price berupa string bebas — nilai tak numerik dihitung 0
    (selaras $convert onError:0 pada agregasi ringkasan), bukan error 500."""
    try:
        return harga_float(val)
    except (ValueError, TypeError):
        return 0.0


# Default nilai kolom CSV saat field tidak ada di dokumen (dokumen lama).
_CSV_ROW_DEFAULTS = {
    "stiker_status": "Belum Terpasang",
    "inventory_status": "Belum Diinventarisasi",
}

# Header sheet "Data Aset" pada ekspor XLSX. Kolom skalar memakai label dari
# registry (asset_fields.py); test registry menagih bila ada field baru yang
# belum punya kolom di sini.
ASSET_SHEET_HEADERS = ['Foto', 'Foto Stiker', 'Kode Aset', 'NUP', 'Nama Aset', 'Kategori', 'Brand', 'Model',
                       'Kode Register', 'Serial Number', 'Tgl Beli', 'Harga', 'Lokasi', 'Eselon I', 'Eselon II',
                       'Eselon III', 'Eselon IV', 'Eselon V',
                       'Pengguna', 'Melekat Ke', 'Jabatan Pengguna', 'NIP/NIK Pegawai', 'Jenis Operasional', 'Nomor BAST',
                       'Kondisi', 'Status', 'Stiker Status', 'Ukuran Stiker',
                       'Nomor SPM', 'Perolehan Dari',
                       'Nomor Kontrak', 'Bukti Perolehan', 'Supplier', 'Catatan',
                       'Status Inventarisasi', 'Klasifikasi', 'Sub Klasifikasi', 'Uraian Tidak Ditemukan', 'Tindak Lanjut',
                       'Latitude', 'Longitude', 'Kronologis',
                       'Keterangan Berlebih', 'Asal Usul Berlebih', 'Nomor Perkara', 'Pihak Bersengketa', 'Keterangan Sengketa',
                       'Garansi Hingga', 'Jenis Garansi', 'Cara Bayar Kontrak', 'Barang Bersejarah',
                       'Jumlah Foto', 'Tanggal Input',
                       'Temuan Pencatatan', 'Desain Marker Pin', 'Jenis Dokumen Pengadaan']


def _xlsx_image_buffer(img_data: str, max_px: int, quality: int = 70) -> io.BytesIO:
    """Fast image prep for embedding photos in XLSX exports.

    Decodes base64, uses PIL ``draft()`` for a cheap partial JPEG decode,
    flattens any alpha channel onto white, downsizes with a fast BILINEAR
    filter and re-encodes as JPEG. Replaces the previous lossless-PNG path
    (~375 ms/asset) with a ~31 ms/asset path so large exports finish well
    inside the nginx 120 s timeout.
    """
    raw = img_data.split(",", 1)[1] if "," in img_data else img_data
    img = PILImage.open(io.BytesIO(base64.b64decode(raw)))
    # Cheap partial decode for JPEG sources (no-op for PNG).
    img.draft("RGB", (max_px, max_px))
    # Flatten transparency onto white because JPEG has no alpha channel.
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        img = img.convert("RGBA")
        background = PILImage.new("RGB", img.size, (255, 255, 255))
        background.paste(img, mask=img.split()[-1])
        img = background
    else:
        img = img.convert("RGB")
    img.thumbnail((max_px, max_px), PILImage.BILINEAR)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=quality, optimize=False)
    buf.seek(0)
    return buf


# ============================================================================

def format_document_checklist_for_csv(checklist: list, asset_id: str, base_url: str = "",
                                      token: str = "") -> dict:
    """Format document_checklist for CSV export - returns dict with separate fields"""
    result = {
        "kelengkapan_items": "",
        "kelengkapan_foto_links": "",
        "kelengkapan_pdf_links": ""
    }
    
    if not isinstance(checklist, list) or not checklist:
        return result
    
    items = []
    foto_links = []
    pdf_links = []
    
    for idx, item in enumerate(checklist):
        if not isinstance(item, dict):
            continue
        name = item.get('name', '')
        checked = "✓" if item.get('checked') else "✗"
        notes = item.get('notes', '')
        photos = item.get('photos', []) if isinstance(item.get('photos', []), list) else []
        documents = item.get('documents', []) if isinstance(item.get('documents', []), list) else []
        
        # Item info
        item_str = f"{name}:{checked}"
        if notes:
            item_str += f"({notes})"
        items.append(item_str)
        
        # Photo links
        if checklist_photo_count(item) and base_url:
            for pi in range(checklist_photo_count(item)):
                foto_links.append(_docfile_url(base_url, asset_id, idx, "photo", pi, token))
        
        # Document links
        if documents and base_url:
            for di in range(len(documents)):
                doc_name = documents[di].get('name', f'doc_{di}.pdf') if isinstance(documents[di], dict) else f'doc_{di}.pdf'
                pdf_links.append(
                    f"{doc_name}=" + _docfile_url(base_url, asset_id, idx, "document", di, token))
    
    result["kelengkapan_items"] = " | ".join(items)
    result["kelengkapan_foto_links"] = " | ".join(foto_links)
    result["kelengkapan_pdf_links"] = " | ".join(pdf_links)
    
    return result

def format_document_checklist_for_xlsx(checklist: list, asset_id: str, base_url: str = "",
                                       token: str = "") -> list:
    """Format document_checklist for XLSX export - returns list of dicts for separate sheet"""
    rows = []
    
    if not isinstance(checklist, list) or not checklist:
        return rows
    
    for idx, item in enumerate(checklist):
        if not isinstance(item, dict):
            continue
        name = item.get('name', '')
        checked = item.get('checked', False)
        notes = item.get('notes', '')
        photos = item.get('photos', []) if isinstance(item.get('photos', []), list) else []
        documents = item.get('documents', []) if isinstance(item.get('documents', []), list) else []
        
        row = {
            "asset_id": asset_id,
            "item_name": name,
            "status": "✓ Ada" if checked else "✗ Tidak Ada",
            "catatan": notes,
            "jumlah_foto": checklist_photo_count(item),
            "jumlah_dokumen": len(documents),
            "foto_links": [],
            "dokumen_links": []
        }
        
        if checklist_photo_count(item) and base_url:
            row["foto_links"] = [_docfile_url(base_url, asset_id, idx, "photo", pi, token)
                                 for pi in range(checklist_photo_count(item))]
        
        if documents and base_url:
            row["dokumen_links"] = [_docfile_url(base_url, asset_id, idx, "document", di, token)
                                    for di in range(len(documents))]
        
        rows.append(row)
    
    return rows

# NOTE (auth posture, REVIEW-9 R9): dulu stream ini PUBLIK penuh — siapa pun
# yang memegang UUID aset dapat mengunduh dokumen kepemilikan & foto checklist
# tanpa login, dan UUID itu justru DITANAM aplikasi ke dalam CSV/XLSX yang
# beredar. Kini endpoint memakai gerbang yang sama dengan saudaranya di
# assets.py: gate berautentikasi (menerima Bearer ATAU `?token=`)
# plus `pastikan_akses_aset`. Tautan di dalam ekspor kini membawa token
# ber-scope media, sehingga skenario "buka dari spreadsheet" tetap jalan.
# Hardening lama dipertahankan: Content-Type diturunkan dari JENIS berkas
# (bukan MIME data-URL tersimpan) + nosniff.
_DOCFILE_NOSNIFF = {"X-Content-Type-Options": "nosniff"}


def _docfile_url(base_url: str, asset_id: str, idx: int, kind: str, i: int,
                 token: str = "") -> str:
    """URL berkas checklist + token media opsional (dipakai di ekspor)."""
    url = f"{base_url}/api/assets/{asset_id}/doc-file/{idx}/{kind}/{i}"
    return f"{url}?token={token}" if token else url


@exports_router.get("/assets/{asset_id}/doc-file/{item_idx}/{file_type}/{file_idx}")
async def get_asset_doc_file(asset_id: str, item_idx: int, file_type: str, file_idx: int,
                             _user: dict = Depends(require_user_docfile)):
    """Serve legacy inline or owned-reference files behind the existing gate."""
    from urllib.parse import quote
    from db import fs_bucket
    from checklist_storage import read_media
    asset = await db.assets.find_one({"id": asset_id}, {"_id": 0, "id": 1,
        "document_checklist": 1, "activity_id": 1})
    if not asset:
        raise HTTPException(404, "Aset tidak ditemukan")
    await pastikan_akses_aset(_user, asset)
    if file_type not in {"photo", "document"}:
        raise HTTPException(400, "Tipe file tidak valid")
    raw, content_type, name = await read_media(asset, item_idx, file_idx, file_type, db, fs_bucket)
    disposition = "attachment" if file_type == "document" else "inline"
    return StreamingResponse(io.BytesIO(raw), media_type=content_type, headers={
        "Content-Disposition": disposition + "; filename*=UTF-8''" + quote(name, safe=""),
        **_DOCFILE_NOSNIFF})


@exports_router.delete("/assets/bulk-delete/{activity_id}")
@limiter.limit("3/minute")
async def bulk_delete_assets(request: Request, activity_id: str,
                             jumlah_konfirmasi: Annotated[Optional[int], Query(ge=0)] = None,
                             _admin: dict = Depends(require_admin)):
    """Delete all assets for a specific activity (admin only — hapus permanen
    massal setara/di atas hapus satu aset yang juga admin-only).

    `jumlah_konfirmasi` (opsional): jumlah aset yang DILIHAT & dikonfirmasi
    operator. Bila diisi dan tidak sama dengan jumlah di server → 409 tanpa
    menghapus apa pun. Tinjauan mutu Nov 2026 membuktikan dialog lama
    menampilkan jumlah aset TERFILTER (mis. 248) sementara endpoint ini
    menghapus SELURUH kegiatan (600) — operator mengonfirmasi angka yang
    salah. Penjaga ini menolak konfirmasi yang tidak sesuai kenyataan,
    termasuk bila rekan menambah aset di antara dialog dibuka dan dikonfirmasi.
    Endpoint ini TIDAK mengikuti filter daftar; tanpa parameter perilakunya
    tetap seperti dulu (kompatibel mundur)."""
    activity = await db.inventory_activities.find_one({"id": activity_id})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan inventarisasi tidak ditemukan")
    from shared_utils import pastikan_akses_kegiatan
    await pastikan_akses_kegiatan(_admin, activity)
    if activity.get("status_pengesahan") == "disahkan":
        raise HTTPException(status_code=423, detail="Kegiatan sudah disahkan dan terkunci")

    count = await db.assets.count_documents({"activity_id": activity_id})
    if jumlah_konfirmasi is not None and jumlah_konfirmasi != count:
        raise HTTPException(status_code=409, detail=(
            f"Jumlah aset kegiatan ini sekarang {count}, bukan {jumlah_konfirmasi} seperti yang "
            "dikonfirmasi. Tidak ada yang dihapus — buka ulang dialog untuk melihat jumlah terbaru."))
    if count == 0:
        return {"message": "Tidak ada aset untuk dihapus", "deleted": 0}
    
    # Write the deletion intent before the first irreversible mutation. Every
    # asset then reconciles batch proofs and uses CAS before releasing media.
    audit_user = _admin.get("name") or _admin.get("username") or "admin"
    await log_audit("bulk_delete", activity_id, "", "", "", audit_user,
                    detail=f"Permintaan hapus massal {count} aset", strict=True)
    from asset_deletion import delete_activity_assets
    result = await delete_activity_assets(activity_id, db)
    invalidate_asset_cache()
    logger.info("Bulk deleted %s assets for activity %s", result["deleted"], activity_id)
    if result["conflicts"]:
        raise HTTPException(status_code=409, detail={
            "message": "Sebagian aset berubah saat penghapusan; aset tersebut beserta medianya dipertahankan.",
            **result,
        })
    
    return {
        "message": f"Berhasil menghapus {result['deleted']} aset dari kegiatan ini",
        "deleted": result["deleted"]
    }

# ============================================================================
# EKSPOR GEO (KML / KMZ / SHP) — titik koordinat aset + atribut lengkap.
# Mengikuti filter yang SAMA dengan daftar & Peta Aset (build_asset_search_query).
# ============================================================================

_GEO_MEDIA_EXCLUDE = {"_id": 0, "photos": 0, "photo": 0, "photo_thumbnails": 0,
                      "thumbnail": 0, "gallery_thumbnail": 0, "document_checklist": 0}

# Warna KML per status inventarisasi (format KML: aabbggrr)
_KML_STATUS_COLORS = {
    "Ditemukan": "ffeb6325",             # #2563eb
    "Tidak Ditemukan": "ff2626dc",       # #dc2626
    "Berlebih": "ff0677d9",              # #d97706
    "Sengketa": "ffed3a7c",              # #7c3aed
    "Belum Diinventarisasi": "ff8b7464", # #64748b
}


def _geo_coord(v, limit=180.0):
    """Delegasi ke helper kanonik (spasial_utils) — dulu parser terpisah yang
    tidak memeriksa NaN/inf. Perilaku pada masukan lazim tidak berubah."""
    from spasial_utils import parse_koordinat
    return parse_koordinat(v, limit)


def _geo_attrs(a: dict) -> list:
    """Pasangan (label, nilai) atribut informasi untuk KML/SHP."""
    # photo_count dihitung pipeline (GridFS-first, fallback foto inline legacy)
    photo_count = a.get("photo_count")
    if photo_count is None:
        photo_count = len([g for g in (a.get("photo_gridfs_ids") or []) if g])
    return [
        ("Kode Aset", a.get("asset_code") or ""),
        ("NUP", a.get("NUP") or ""),
        ("Nama Aset", a.get("asset_name") or ""),
        ("Kategori", a.get("category") or ""),
        ("Merk", a.get("brand") or ""),
        ("Model", a.get("model") or ""),
        ("Serial Number", a.get("serial_number") or ""),
        ("Kode Register", a.get("kode_register") or ""),
        ("Lokasi", a.get("location") or ""),
        ("Kondisi", a.get("condition") or ""),
        ("Status", a.get("status") or ""),
        ("Status Inventarisasi", a.get("inventory_status") or "Belum Diinventarisasi"),
        ("Pengguna", a.get("user") or ""),
        ("Jabatan Pengguna", a.get("pengguna_jabatan") or ""),
        ("NIP/NIK Pegawai", a.get("pengguna_nip") or ""),
        ("Nomor BAST", a.get("nomor_bast") or ""),
        ("BAST Terunggah", "Ya" if (a.get("bast_file_id") or "") else "Tidak"),
        ("Tgl Perolehan", a.get("purchase_date") or ""),
        ("Harga", str(a.get("purchase_price") or "")),
        ("Eselon I", a.get("eselon1") or ""),
        ("Eselon II", a.get("eselon2") or ""),
        ("Eselon III", a.get("eselon3") or ""),
        ("Eselon IV", a.get("eselon4") or ""),
        ("Eselon V", a.get("eselon5") or ""),
        ("Stiker", a.get("stiker_status") or ""),
        ("Jumlah Foto", str(photo_count)),
        ("Tanggal Input", str(a.get("created_at") or "")[:19]),
        ("Latitude", str(a.get("koordinat_latitude") or "")),
        ("Longitude", str(a.get("koordinat_longitude") or "")),
        ("Catatan", a.get("notes") or ""),
    ]


def _build_kml(doc_name: str, features: list) -> str:
    from xml.sax.saxutils import escape
    styles = []
    style_ids = {}
    for i, (status, color) in enumerate(_KML_STATUS_COLORS.items()):
        sid = f"st{i}"
        style_ids[status] = sid
        styles.append(
            f'<Style id="{sid}"><IconStyle><color>{color}</color><scale>1.1</scale>'
            f'<Icon><href>http://maps.google.com/mapfiles/kml/paddle/wht-blank.png</href></Icon>'
            f'</IconStyle></Style>'
        )
    pms = []
    for f in features:
        data = "".join(
            f'<Data name="{escape(k)}"><value>{escape(str(v))}</value></Data>'
            for k, v in f["attrs"]
        )
        sid = style_ids.get(f["status"], style_ids["Belum Diinventarisasi"])
        pms.append(
            f'<Placemark><name>{escape(f["name"])}</name><styleUrl>#{sid}</styleUrl>'
            f'<ExtendedData>{data}</ExtendedData>'
            f'<Point><coordinates>{f["lng"]},{f["lat"]},0</coordinates></Point></Placemark>'
        )
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>'
        f'<name>{escape(doc_name)}</name>{"".join(styles)}{"".join(pms)}'
        '</Document></kml>'
    )


# Nama field DBF maks 10 karakter — mapping label atribut → nama kolom SHP.
_SHP_FIELDS = [
    ("KODE_ASET", "Kode Aset"), ("NUP", "NUP"), ("NAMA", "Nama Aset"),
    ("KATEGORI", "Kategori"), ("MERK", "Merk"), ("MODEL", "Model"),
    ("SERIAL", "Serial Number"), ("REGISTER", "Kode Register"),
    ("LOKASI", "Lokasi"), ("KONDISI", "Kondisi"), ("STATUS", "Status"),
    ("STAT_INV", "Status Inventarisasi"), ("PENGGUNA", "Pengguna"),
    ("JABATAN", "Jabatan Pengguna"), ("NIP_NIK", "NIP/NIK Pegawai"),
    ("NO_BAST", "Nomor BAST"), ("BAST", "BAST Terunggah"),
    ("TGL_BELI", "Tgl Perolehan"), ("HARGA", "Harga"),
    ("ESELON1", "Eselon I"), ("ESELON2", "Eselon II"),
    ("ESELON3", "Eselon III"), ("ESELON4", "Eselon IV"),
    ("ESELON5", "Eselon V"),
    ("STIKER", "Stiker"), ("JML_FOTO", "Jumlah Foto"),
    ("TGL_INPUT", "Tanggal Input"), ("CATATAN", "Catatan"),
]

_WGS84_PRJ = ('GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",'
              'SPHEROID["WGS_1984",6378137.0,298.257223563]],'
              'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]')


def _build_shp_zip(features: list) -> bytes:
    """Shapefile titik (POINT, WGS84) + atribut DBF, dizip beserta prj/cpg."""
    import tempfile
    import zipfile
    import shapefile  # pyshp

    with tempfile.TemporaryDirectory() as tmp:
        base = os.path.join(tmp, "peta_aset")
        w = shapefile.Writer(base, shapeType=shapefile.POINT, encoding="utf-8")
        for name, _label in _SHP_FIELDS:
            w.field(name, "C", size=254)
        for f in features:
            attrs = dict(f["attrs"])
            w.point(f["lng"], f["lat"])
            w.record(*[str(attrs.get(label, ""))[:254] for _name, label in _SHP_FIELDS])
        w.close()

        zbuf = io.BytesIO()
        with zipfile.ZipFile(zbuf, "w", zipfile.ZIP_DEFLATED) as zf:
            for ext in ("shp", "shx", "dbf"):
                zf.write(f"{base}.{ext}", f"peta_aset.{ext}")
            zf.writestr("peta_aset.prj", _WGS84_PRJ)
            zf.writestr("peta_aset.cpg", "UTF-8")
        zbuf.seek(0)
        return zbuf.getvalue()


MAX_GEO_FEATURES = 100000
MAX_GEO_SELECTED_IDS = 5000


@exports_router.get("/export/geo")
@limiter.limit("10/minute")
async def export_geo(
    request: Request,
    format: str = "kml",
    search: str = "",
    category: List[str] = Query(default=[]),
    activity_id: str = "",
    # Multi-nilai (parameter berulang) — SAMA dengan GET /assets supaya ekspor
    # peta tak pernah berbeda isi dari daftar yang sedang dilihat pengguna.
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
    price_min: Decimal = None,
    price_max: Decimal = None,
    nomor_spm: str = "",
    perolehan_dari: str = "",
    user_filter: str = "",
    pengguna_nip: str = "",
    beli_dari: str = "",
    beli_sampai: str = "",
    ids: str = "",
    tambahan: DetailFilterAset = Depends(baca_detail_filter_aset),
    _user: dict = Depends(require_user),
):
    """Ekspor titik koordinat aset (mengikuti filter aktif) sebagai KML/KMZ/SHP.

    Bila `ids` diisi (daftar id dipisah koma — mis. aset yang DIPILIH di peta),
    ekspor dibatasi ke irisan filter aktif ∩ pilihan tersebut."""
    fmt = (format or "kml").lower()
    if fmt not in ("kml", "kmz", "shp"):
        raise HTTPException(status_code=400, detail="Format harus kml, kmz, atau shp")

    # Refuse overflow rather than silently exporting only part of a selection.
    id_list = [x for x in ids.split(",") if x] if ids else None
    if id_list is not None and len(id_list) > MAX_GEO_SELECTED_IDS:
        raise HTTPException(413, "Maksimal 5000 aset terpilih per ekspor peta. Kurangi pilihan atau ekspor per kegiatan.")

    query = build_asset_search_query(
        search=search, category=category, activity_id=activity_id,
        condition=condition, status=status, location=location,
        eselon1_filter=eselon1_filter, eselon2_filter=eselon2_filter,
        eselon3_filter=eselon3_filter, eselon4_filter=eselon4_filter,
        eselon5_filter=eselon5_filter,
        stiker_status=stiker_status, inventory_status=inventory_status,
        price_min=price_min, price_max=price_max, nomor_spm=nomor_spm,
        perolehan_dari=perolehan_dari, user_filter=user_filter, pengguna_nip=pengguna_nip,
        beli_dari=beli_dari, beli_sampai=beli_sampai,
        ids=id_list, tambahan=tambahan,
    )
    await pastikan_akses_kegiatan_id(_user, activity_id)
    query = await scope_query_aset(_user, query)
    query = await terapkan_filter_psp(_user, query, nomor_psp_filter(tambahan))
    # Streaming cursor (bukan to_list) + photo_count GridFS-first dengan
    # fallback foto inline legacy — konsisten dengan badge kamera di peta.
    pipeline = [
        {"$match": query},
        {"$addFields": {"photo_count": {"$cond": [
            {"$gt": [{"$size": array_field("$photo_gridfs_ids")}, 0]},
            {"$size": array_field("$photo_gridfs_ids")},
            {"$size": array_field("$photos")},
        ]}}},
        {"$project": _GEO_MEDIA_EXCLUDE},
        {"$sort": {"created_at": -1, "id": 1}},
    ]
    features = []
    async for a in db.assets.aggregate(pipeline):
        lat = _geo_coord(a.get("koordinat_latitude"), limit=90.0)   # lintang maks +-90
        lng = _geo_coord(a.get("koordinat_longitude"), limit=180.0)
        if lat is None or lng is None:
            continue
        if len(features) >= MAX_GEO_FEATURES:
            raise HTTPException(413, "Ekspor peta melebihi batas titik. Persempit filter atau ekspor per kegiatan.")
        features.append({
            "name": a.get("asset_name") or a.get("asset_code") or "Aset",
            "lat": lat, "lng": lng,
            "status": a.get("inventory_status") or "Belum Diinventarisasi",
            "attrs": _geo_attrs(a),
        })
    if not features:
        raise HTTPException(status_code=404, detail="Tidak ada aset dengan titik koordinat sesuai filter")

    doc_name = "Peta Aset"
    if activity_id:
        act = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0, "nama_kegiatan": 1})
        if act and act.get("nama_kegiatan"):
            doc_name = f"Peta Aset — {act['nama_kegiatan']}"

    suffix = activity_id[:8] if activity_id else "semua"
    if fmt == "kml":
        data = _build_kml(doc_name, features).encode("utf-8")
        media, fname = "application/vnd.google-earth.kml+xml", f"peta_aset_{suffix}.kml"
    elif fmt == "kmz":
        import zipfile
        zbuf = io.BytesIO()
        with zipfile.ZipFile(zbuf, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("doc.kml", _build_kml(doc_name, features))
        data = zbuf.getvalue()
        media, fname = "application/vnd.google-earth.kmz", f"peta_aset_{suffix}.kmz"
    else:
        data = _build_shp_zip(features)
        media, fname = "application/zip", f"peta_aset_{suffix}_shp.zip"

    logger.info(f"Geo export {fmt}: {len(features)} titik (activity={activity_id or '-'})")
    return StreamingResponse(io.BytesIO(data), media_type=media,
                             headers={"Content-Disposition": f'attachment; filename="{fname}"'})


def filter_aset_ekspor(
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
    price_min: Decimal = None,
    price_max: Decimal = None,
    nomor_spm: str = "",
    perolehan_dari: str = "",
    user_filter: str = "",
    pengguna_nip: str = "",
    beli_dari: str = "",
    beli_sampai: str = "",
    tambahan: DetailFilterAset = Depends(baca_detail_filter_aset),
) -> dict:
    """Dependency: potongan query filter aset untuk endpoint EKSPOR BERKAS.

    Nama parameternya SAMA persis dengan GET /assets, dan pembangunnya pun
    sama (`build_asset_search_query`) — ekspor tak bisa drift dari daftar.

    Sebelum ini keempat ekspor berkas (CSV, PDF, XLSX sinkron, XLSX job
    latar) HANYA menerima `activity_id`: menyaring layar ke "Rusak Berat di
    Gedung A" lalu menekan Ekspor tetap menghasilkan berkas berisi SELURUH
    aset kegiatan. Kegagalannya senyap — berkasnya sah, hanya isinya jauh
    lebih luas daripada yang diminta.

    `activity_id` sengaja TIDAK di sini: pemanggil sudah memilikinya untuk
    `pastikan_akses_kegiatan_id` dan menyisipkannya sendiri.
    """
    return build_asset_search_query(
        search=search, category=category, condition=condition, status=status,
        location=location, eselon1_filter=eselon1_filter,
        eselon2_filter=eselon2_filter, eselon3_filter=eselon3_filter,
        eselon4_filter=eselon4_filter, eselon5_filter=eselon5_filter,
        stiker_status=stiker_status,
        inventory_status=inventory_status, price_min=price_min,
        price_max=price_max, nomor_spm=nomor_spm,
        perolehan_dari=perolehan_dari, user_filter=user_filter,
        pengguna_nip=pengguna_nip, beli_dari=beli_dari,
        beli_sampai=beli_sampai, tambahan=tambahan)


def _query_ekspor(filter_aset: dict, activity_id) -> dict:
    """Gabungkan filter aktif dengan lingkup kegiatan (sebelum scope satker)."""
    query = dict(filter_aset or {})
    if activity_id:
        query["activity_id"] = activity_id
    return query


@exports_router.get("/export/csv")
@limiter.limit("5/minute")
async def export_csv(request: Request, activity_id: Optional[str] = None, base_url: str = "",
                     filter_aset: dict = Depends(filter_aset_ekspor),
                     tambahan: DetailFilterAset = Depends(baca_detail_filter_aset),
                     _user: dict = Depends(require_user)):
    """Export assets to CSV format - streaming for large datasets with document checklist"""
    _tok = _token_media(_user)   # tautan doc-file di CSV berjalan tanpa header
    await pastikan_akses_kegiatan_id(_user, activity_id)
    query = await scope_query_aset(_user, _query_ekspor(filter_aset, activity_id))
    query = await terapkan_filter_psp(_user, query, nomor_psp_filter(tambahan))
    total = await db.assets.count_documents(query)
    if total == 0:
        raise HTTPException(status_code=404, detail="Tidak ada data untuk diexport")
    
    async def generate_csv():
        # Fetch activity data if activity_id provided
        act_data = None
        if activity_id:
            act_data = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
        
        # Activity header info
        if act_data:
            yield f"# Kegiatan: {act_data.get('nama_kegiatan','')}\n"
            yield f"# Nomor Surat: {act_data.get('nomor_surat','')}\n"
            yield f"# Kode Satker: {act_data.get('kode_satker','')} - {act_data.get('nama_satker','')}\n"
            yield f"# Periode: {act_data.get('tanggal_mulai','')} s/d {act_data.get('tanggal_selesai','')}\n"
            yield f"# Penanggung Jawab: {act_data.get('penanggung_jawab','')}\n"
            for es in org.normalkan_eselon_teks(act_data.get('eselon1')):
                yield (f"# Eselon I: {es['nama']} | "
                       f"Eselon II: {', '.join(es['eselon2'])}\n")
            yield "#\n"
        
        # Kolom skalar diambil dari registry (asset_fields.py) supaya field
        # baru otomatis ikut ter-ekspor; sisanya kolom turunan/kelengkapan.
        yield ",".join([*SCALAR_FIELD_NAMES, "jumlah_foto", "tanggal_input",
                        "kelengkapan_items", "link_foto_kelengkapan", "link_pdf_kelengkapan"]) + "\n"
        
        # Ambil HANYA yang dipakai formatter CSV. document_checklist bisa memuat
        # foto base64 (item.photos) + byte PDF inline (documents.data) —
        # multi-MB/baris yang TAK PERNAH ditulis ke CSV. Buang di server via
        # aggregation $project agar tak ditransfer DB→app; panjang array foto &
        # nama dokumen dipertahankan (formatter hanya butuh JUMLAH foto + NAMA
        # dokumen, bukan isinya). Lihat test_csv_projection_setara_penuh.
        _proj = {n: 1 for n in SCALAR_FIELD_NAMES}
        _proj.update({
            "_id": 0, "id": 1, "created_at": 1, "photo_gridfs_ids": 1,
            "photo_count": {"$cond": [
                {"$gt": [{"$size": array_field("$photo_gridfs_ids")}, 0]},
                {"$size": array_field("$photo_gridfs_ids")}, {"$size": array_field("$photos")}]},
            "document_checklist": {"$map": {
                "input": array_field("$document_checklist"), "as": "it",
                "in": {
                    "name": "$$it.name", "checked": "$$it.checked", "notes": "$$it.notes",
                    "photos": {"$map": {"input": array_field("$$it.photos"),
                                        "as": "p", "in": 1}},
                    "photo_gridfs_ids": {"$map": {"input": array_field("$$it.photo_gridfs_ids"),
                                                  "as": "p", "in": 1}},
                    "documents": {"$map": {"input": array_field("$$it.documents"),
                                           "as": "d", "in": {"name": "$$d.name"}}},
                }}},
        })
        cursor = db.assets.aggregate([{"$match": query}, {"$project": _proj}])

        async for asset in cursor:
            # Format document checklist into separate columns
            doc_data = format_document_checklist_for_csv(
                asset.get('document_checklist', []),
                asset.get('id', ''),
                base_url,
                _tok
            )
            
            # Photo count from photo_gridfs_ids or photos array
            photo_count = asset.get("photo_count", 0)
            
            row = [
                *[nama_jenis_operasional(asset.get(n)) if n == 'operasional_jenis'
                  else asset.get(n, _CSV_ROW_DEFAULTS.get(n, '')) for n in SCALAR_FIELD_NAMES],
                str(photo_count),
                asset.get('created_at', ''),
                doc_data.get('kelengkapan_items', ''),
                doc_data.get('kelengkapan_foto_links', ''),
                doc_data.get('kelengkapan_pdf_links', '')
            ]
            yield ','.join(sel_csv(item) for item in row) + '\n'
    
    logger.info(f"📤 Streaming CSV export ({total} assets, activity_id={activity_id})")
    
    return StreamingResponse(
        generate_csv(),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=inventory.csv"}
    )

@exports_router.get("/export/pdf")
@limiter.limit("3/minute")
async def export_pdf(request: Request, activity_id: Optional[str] = None,
                     filter_aset: dict = Depends(filter_aset_ekspor),
                     tambahan: DetailFilterAset = Depends(baca_detail_filter_aset),
                     tata_letak: TataLetakAset = "aset",
                     _user: dict = Depends(require_user)):
    """Export assets to professional PDF report with HD photos"""
    await pastikan_akses_kegiatan_id(_user, activity_id)
    query = await scope_query_aset(_user, _query_ekspor(filter_aset, activity_id))
    query = await terapkan_filter_psp(_user, query, nomor_psp_filter(tambahan))
    total = await db.assets.count_documents(query)
    if total == 0:
        raise HTTPException(status_code=404, detail="Tidak ada data untuk diexport")
    if total > MAX_FOTO_EXPORT_ASSETS:
        raise HTTPException(
            status_code=400,
            detail=(f"Terlalu banyak aset ({total}) untuk ekspor PDF berfoto "
                    f"(maks {MAX_FOTO_EXPORT_ASSETS}). Persempit filter/kegiatan, "
                    "atau gunakan Ekspor CSV (ringan, tanpa foto)."))

    khusus = tata_letak == "marker_khusus"
    daftar_tiang, galeri = DaftarTiang(), {}

    # Statistik WAJIB memakai `query` yang sama dengan count_documents di atas.
    #
    # Dulu baris ini bercabang pada activity_id dan memakai matcher KOSONG bila
    # kegiatan tidak dipilih — seluruh penyaringan satker DIBUANG dan
    # agregasi menjumlahkan purchase_price SELURUH koleksi. Akibatnya kotak
    # ringkasan PDF mencetak nilai BMN seluruh satker sementara tabel di
    # bawahnya hanya berisi aset satker sendiri — dan dokumen itu rutin dikirim
    # ke KPKNL. Filter layar (kondisi/lokasi/harga) pun ikut terabaikan,
    # sehingga angkanya salah sekaligus bocor.
    stats_pipeline = [{"$match": query}, {"$group": {
        "_id": None,
        "total_value": {"$sum": ekspresi_harga()},
        "active": {"$sum": {"$cond": [{"$eq": ["$status", "Aktif"]}, 1, 0]}},
        "maintenance": {"$sum": {"$cond": [{"$eq": ["$status", "Maintenance"]}, 1, 0]}},
        "idle": {"$sum": {"$cond": [{"$eq": ["$status", "Idle"]}, 1, 0]}},
        "nonaktif": {"$sum": {"$cond": [{"$eq": ["$status", "Nonaktif"]}, 1, 0]}}
    }}]
    stats_result = await db.assets.aggregate(stats_pipeline).to_list(1)
    sr = stats_result[0] if stats_result else {}
    total_value = harga_float(sr.get("total_value", 0))
    
    from reportlab.lib.pagesizes import landscape
    from xml.sax.saxutils import escape
    
    buffer = io.BytesIO()
    
    # Page number callback
    def add_page_number(cvs, doc_obj):
        page_num = cvs.getPageNumber()
        text = f"Halaman {page_num}"
        cvs.saveState()
        cvs.setFont('Helvetica', 7)
        cvs.setFillColor(colors.HexColor('#94a3b8'))
        cvs.drawRightString(doc_obj.pagesize[0] - 15*mm, 10*mm, text)
        cvs.restoreState()
    
    doc = SimpleDocTemplate(
        buffer, pagesize=landscape(A4),
        leftMargin=15*mm, rightMargin=15*mm,
        topMargin=15*mm, bottomMargin=15*mm
    )
    elements = []
    styles = getSampleStyleSheet()
    
    # Custom styles
    title_style = ParagraphStyle('PDFTitle', parent=styles['Heading1'],
        fontSize=22, textColor=colors.HexColor('#0f172a'),
        spaceAfter=4, alignment=1, fontName='Helvetica-Bold')
    subtitle_style = ParagraphStyle('PDFSubtitle', parent=styles['Normal'],
        fontSize=10, textColor=colors.HexColor('#64748b'),
        spaceAfter=16, alignment=1)
    stat_style = ParagraphStyle('PDFStat', parent=styles['Normal'],
        fontSize=9, textColor=colors.HexColor('#334155'))
    cell_style = ParagraphStyle('PDFCell', parent=styles['Normal'],
        fontSize=7, leading=9, textColor=colors.HexColor('#1e293b'))
    cell_small = ParagraphStyle('PDFCellSmall', parent=styles['Normal'],
        fontSize=6, leading=8, textColor=colors.HexColor('#64748b'))
    
    # === HEADER ===
    judul = "LAPORAN INVENTARIS ASET · MARKER KHUSUS" if khusus else "LAPORAN INVENTARIS ASET"
    elements.append(Paragraph(judul, title_style))
    now_str = datetime.now(timezone(timedelta(hours=7))).strftime("%d %B %Y, %H:%M WIB")
    elements.append(Paragraph(f"Dicetak pada: {now_str}", subtitle_style))
    
    # === SUMMARY BOX ===
    summary_data = [[
        Paragraph(f"<b>Total Aset</b><br/>{total:,}", stat_style),
        Paragraph(f"<b>Total Nilai</b><br/>Rp {total_value:,.0f}", stat_style),
        Paragraph(f"<b>Aktif</b><br/>{sr.get('active', 0):,}", stat_style),
        Paragraph(f"<b>Maintenance</b><br/>{sr.get('maintenance', 0):,}", stat_style),
        Paragraph(f"<b>Idle</b><br/>{sr.get('idle', 0):,}", stat_style),
        Paragraph(f"<b>Nonaktif</b><br/>{sr.get('nonaktif', 0):,}", stat_style),
    ]]
    summary_table = Table(summary_data, colWidths=[44*mm]*6)
    summary_table.setStyle(TableStyle([
        ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor('#f1f5f9')),
        ('BOX', (0, 0), (-1, -1), 1, colors.HexColor('#e2e8f0')),
        ('INNERGRID', (0, 0), (-1, -1), 0.5, colors.HexColor('#e2e8f0')),
        ('ALIGN', (0, 0), (-1, -1), 'CENTER'),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('TOPPADDING', (0, 0), (-1, -1), 8),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
    ]))
    elements.append(summary_table)
    elements.append(Spacer(1, 14))
    
    # === DATA TABLE ===
    header_row = [
        Paragraph('<b>Foto</b>', cell_style),
        Paragraph('<b>Kode Aset</b>', cell_style),
        Paragraph('<b>Nama Aset</b>', cell_style),
        Paragraph('<b>Kategori</b>', cell_style),
        Paragraph('<b>Brand / Model</b>', cell_style),
        Paragraph('<b>Lokasi</b>', cell_style),
        Paragraph('<b>Kondisi</b>', cell_style),
        Paragraph('<b>Status</b>', cell_style),
        Paragraph('<b>Stiker</b>', cell_style),
        Paragraph('<b>Harga Beli</b>', cell_style),
    ]
    if khusus:
        header_row.insert(0, Paragraph("<b>ID Tiang</b>", cell_style))
        header_row[2] = Paragraph("<b>Kode Aset / NUP</b>", cell_style)
    table_data = []

    def teks(nilai):
        return escape(str(nilai) if nilai is not None else "")

    # Use thumbnail for fast PDF generation - skip loading full photos array
    projection = {"_id": 0, "asset_code": 1, "asset_name": 1, "category": 1,
                  "brand": 1, "model": 1, "location": 1, "eselon1": 1, "eselon2": 1,
                  "condition": 1, "status": 1, "purchase_price": 1,
                  "thumbnail": 1, "photo_thumbnails": 1, "thumbnail_index": 1,
                  "stiker_status": 1, "stiker_ukuran": 1}
    if khusus:
        projection.update(dict.fromkeys(("id", "activity_id", "kode_satker", "NUP", "inventory_status",
            "marker_pin", "koordinat_latitude", "koordinat_longitude"), 1))
    cursor = db.assets.find(query, projection).batch_size(200)
    if khusus:
        cursor = cursor.sort([("asset_code", 1), ("NUP", 1), ("id", 1)])

    async for asset in cursor:
        id_tiang = ""
        if khusus and (desain := desain_rambu(asset)):
            await muat_galeri(db, galeri, asset.get("marker_pin"))
            id_tiang = daftar_tiang.tambah(asset, desain)
        photo_element = ''
        # Use thumbnail for fast PDF - try photo_thumbnails first, then thumbnail field
        img_data = None
        thumbnails = asset.get('photo_thumbnails', [])
        tidx = max(0, int(asset.get('thumbnail_index') or 0))
        if thumbnails and tidx < len(thumbnails):
            img_data = thumbnails[tidx]
        elif thumbnails:
            img_data = thumbnails[0]
        if not img_data:
            img_data = asset.get('thumbnail')
        if img_data:
            try:
                if "base64," in img_data:
                    encoded = img_data.split("base64,", 1)[1]
                else:
                    encoded = img_data
                image_bytes = base64.b64decode(encoded)
                img = PILImage.open(io.BytesIO(image_bytes))
                # Small thumbnail for PDF table: 80x80 max for speed
                img.thumbnail((80, 80), PILImage.LANCZOS)
                img_buf = io.BytesIO()
                img.save(img_buf, format="JPEG", quality=60)
                img_buf.seek(0)
                photo_element = RLImage(img_buf, width=18*mm, height=18*mm)
            except Exception:
                photo_element = ''
        
        brand_model = "<br/>".join(teks(asset[k]) for k in ("brand", "model") if asset.get(k))

        # Color-coded condition
        cond = asset.get('condition', '')
        cond_color = '#16a34a' if cond == 'Baik' else '#d97706' if cond == 'Rusak Ringan' else '#dc2626'
        
        # Color-coded status
        stat = asset.get('status', '')
        if stat == 'Aktif':
            stat_color = '#16a34a'
        elif stat == 'Idle':
            stat_color = '#0284c7'  # sky-600 — distinguishes idle (paused) from maintenance
        elif stat == 'Maintenance':
            stat_color = '#d97706'
        else:
            stat_color = '#dc2626'
        
        cond_style = ParagraphStyle('CondStyle', parent=cell_style, textColor=colors.HexColor(cond_color))
        stat_style_row = ParagraphStyle('StatStyle', parent=cell_style, textColor=colors.HexColor(stat_color))
        
        kode = teks(asset.get("asset_code"))
        if khusus and asset.get("NUP") is not None:
            kode += f"<br/>NUP {teks(asset['NUP'])}"
        baris = [
            photo_element,
            Paragraph(kode, cell_style),
            Paragraph(teks(asset.get("asset_name")), cell_style),
            Paragraph(teks(asset.get("category")), cell_small),
            Paragraph(brand_model, cell_small),
            Paragraph(teks(asset.get("location")), cell_small),
            Paragraph(f"<b>{teks(cond)}</b>", cond_style),
            Paragraph(f"<b>{teks(stat)}</b>", stat_style_row),
            Paragraph(teks(asset.get("stiker_status", "Belum Terpasang")) + (
                f"<br/>({teks(asset['stiker_ukuran'])})" if asset.get("stiker_ukuran") else ""), cell_small),
            Paragraph(f"Rp {_safe_price_float(asset.get('purchase_price')):,.0f}", cell_style),
        ]
        if khusus:
            baris.insert(0, Paragraph(id_tiang or "—", cell_style))
        table_data.append((id_tiang, baris))

    col_widths = (22, 26, 42, 25, 30, 30, 18, 16, 22, 28)
    if khusus:
        col_widths = (16, 20, 24, 37, 22, 26, 28, 17, 17, 22, 27)
        table_data.sort(key=lambda item: (not item[0], item[0]))
        bagian = ParagraphStyle("PDFBagian", parent=styles["Heading2"], fontSize=13,
                                textColor=colors.HexColor("#1e40af"), spaceBefore=11, spaceAfter=6, keepWithNext=True)
        if daftar_tiang:
            ringkasan, rincian = await asyncio.to_thread(tabel_marker_khusus, daftar_tiang, galeri)
            elements.extend([Paragraph("Ringkasan Tiang", bagian),
                             Paragraph("ID Tiang menghubungkan gambar marker, aset, dan rincian daun.", cell_style),
                             Spacer(1, 8), ringkasan])
        else:
            elements.append(Paragraph("Tidak ada marker khusus pada hasil filter ini.", cell_style))
        elements.append(Paragraph("Detail per Aset", bagian))

    table = Table([header_row, *(baris for _, baris in table_data)],
                  colWidths=[w * mm for w in col_widths], repeatRows=1)
    table.setStyle(TableStyle([
        # Header - professional dark blue
        ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor('#1e40af')),
        ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
        ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
        ('FONTSIZE', (0, 0), (-1, 0), 8),
        ('TOPPADDING', (0, 0), (-1, 0), 8),
        ('BOTTOMPADDING', (0, 0), (-1, 0), 8),
        # Body
        ('ALIGN', (0, 0), (-1, -1), 'LEFT'),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('FONTSIZE', (0, 1), (-1, -1), 7),
        ('TOPPADDING', (0, 1), (-1, -1), 4),
        ('BOTTOMPADDING', (0, 1), (-1, -1), 4),
        ('LEFTPADDING', (0, 0), (-1, -1), 4),
        ('RIGHTPADDING', (0, 0), (-1, -1), 4),
        # Borders - lighter, cleaner
        ('GRID', (0, 0), (-1, -1), 0.5, colors.HexColor('#e2e8f0')),
        ('LINEBELOW', (0, 0), (-1, 0), 1.5, colors.HexColor('#1e40af')),
        # Alternating rows - subtle
        ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, colors.HexColor('#f8fafc')]),
    ]))
    
    elements.append(table)
    if khusus and daftar_tiang:
        elements.extend([Paragraph("Rincian Daun dan Papan Tambahan", bagian), rincian])

    # Footer note
    elements.append(Spacer(1, 12))
    footer_style = ParagraphStyle('Footer', parent=styles['Normal'],
        fontSize=7, textColor=colors.HexColor('#94a3b8'), alignment=1)
    elements.append(Paragraph(f"Dokumen ini digenerate otomatis oleh Sistem Inventaris Aset | Total {total} aset", footer_style))
    
    # Dokumen kecil mendapat footer "Halaman N dari M" via overlay di bawah;
    # menulis nomor halaman ganda di titik yang sama membuat teks bertumpuk.
    if total <= 500:
        await asyncio.to_thread(doc.build, elements)
    else:
        await asyncio.to_thread(doc.build, elements, onFirstPage=add_page_number, onLaterPages=add_page_number)

    # Add total pages to each page (skip for large docs to save memory/time)
    buffer.seek(0)
    
    if total <= 500:
        from reportlab.pdfgen import canvas as pdf_canvas
        from pypdf import PdfReader, PdfWriter
        try:
            reader = PdfReader(buffer)
            total_pages = len(reader.pages)
            writer = PdfWriter()
            if reader.metadata:
                writer.add_metadata(reader.metadata)
            
            for page_idx, page in enumerate(reader.pages):
                page = writer.add_page(page)
                overlay_buf = io.BytesIO()
                overlay_canvas = pdf_canvas.Canvas(overlay_buf, pagesize=landscape(A4))
                overlay_canvas.setFont('Helvetica', 7)
                overlay_canvas.setFillColor(colors.HexColor('#94a3b8'))
                text = f"Halaman {page_idx + 1} dari {total_pages}"
                overlay_canvas.drawRightString(landscape(A4)[0] - 15*mm, 10*mm, text)
                overlay_canvas.save()
                overlay_buf.seek(0)
                
                overlay_reader = PdfReader(overlay_buf)
                page.merge_page(overlay_reader.pages[0])
            
            final_buffer = io.BytesIO()
            writer.write(final_buffer)
            final_buffer.seek(0)
        except Exception:
            buffer.seek(0)
            final_buffer = buffer
    else:
        final_buffer = buffer
    
    logger.info(f"Exported {total} assets to PDF")
    
    nama_berkas = "laporan_marker_khusus.pdf" if khusus else "laporan_inventaris.pdf"
    return StreamingResponse(
        final_buffer,
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename={nama_berkas}"}
    )

def _tutup_dan_ambil(workbook, buffer):
    """Tutup workbook lalu ambil bitanya — SINKRON, panggil lewat `to_thread`.

    `close()` bukan sekadar tutup berkas: xlsxwriter merakit dan men-deflate
    SELURUH arsip di sini. `in_memory=False` (lihat pemanggil) memindahkan
    lembar sementara ke disk, tetapi `close()` tetap harus membacanya kembali
    dan mengompres semuanya — sinkron, di event loop.

    Yang membuat ini layak diperbaiki meski ekspor sudah berjalan sebagai job
    latar (temuan C27): job itu `asyncio.create_task` di event loop yang SAMA.
    "Dipindahkan ke latar" hanya berarti pemanggilnya tak menunggu — event
    loopnya tetap berhenti selama `close()` berjalan.

    Penyisipan gambar di jalur yang sama sudah `await asyncio.to_thread`
    sejak lama; ini menutup satu-satunya titik sinkron yang tersisa.
    """
    workbook.close()
    buffer.seek(0)
    return buffer.getvalue()


async def bangun_xlsx_bytes(query, activity_id="", base_url="", token="", *,
                            posisi_gambar: PosisiGambar = "di_luar", gambar_marker=False,
                            tata_letak: TataLetakAset = "aset"):
    """Rakit workbook XLSX aset (Data Aset + foto + Kelengkapan Dokumen +
    Data Kegiatan + Tim) menjadi bytes. Diekstrak dari endpoint /export/xlsx
    agar dipakai ULANG oleh worker job latar (ekspor async) TANPA menduplikasi
    logika. MURNI membangun — pemanggil yang urus auth/scope/cap/response."""
    buffer = io.BytesIO()
    # in_memory=False → xlsxwriter merakit arsip di berkas temp disk (bukan RAM),
    # menekan puncak memori saat menyisipkan banyak gambar.
    workbook = xlsxwriter.Workbook(buffer, {'in_memory': False, 'constant_memory': False,
                                     'strings_to_formulas': False,
                                     'strings_to_urls': False})
    
    khusus = tata_letak == "marker_khusus"
    daftar_tiang, galeri = DaftarTiang(), {}
    if khusus:
        baris_aset, baris_tiang = {}, {}
        ringkasan = workbook.add_worksheet("Ringkasan Tiang")
        rincian = workbook.add_worksheet("Rincian Daun")
    worksheet = workbook.add_worksheet('Data Aset')
    if khusus:
        worksheet.freeze_panes(1, 5)
    
    header_format = workbook.add_format({
        'bold': True, 'bg_color': '#3b82f6', 'font_color': 'white',
        'align': 'center', 'valign': 'vcenter', 'border': 1
    })
    cell_format = workbook.add_format({
        'align': 'left', 'valign': 'vcenter', 'border': 1, 'text_wrap': True
    })
    link_format = workbook.add_format({
        'align': 'left', 'valign': 'vcenter', 'border': 1, 'font_color': 'blue', 'underline': 1
    })
    
    headers = list(ASSET_SHEET_HEADERS)
    col_marker = len(headers)
    if gambar_marker:
        headers.extend(("Marker Pin", "Marker Foto Sampul", "Marker Khusus"))
        worksheet.set_column(col_marker, col_marker + 2, 21)
    col_id_tiang = len(headers)
    if khusus:
        headers.append("ID Tiang")
        worksheet.set_column(col_id_tiang, col_id_tiang, 14)

    for col, header in enumerate(headers):
        worksheet.write(0, col, header, header_format)

    worksheet.set_column(0, 0, 20)  # Foto
    worksheet.set_column(1, 1, 20)  # Foto Stiker
    worksheet.set_column(2, 2, 15)  # Kode Aset
    worksheet.set_column(3, 3, 8)   # NUP
    worksheet.set_column(4, 4, 25)  # Nama Aset
    worksheet.set_column(5, 46, 14)
    worksheet.set_column(47, 47, 12) # Jumlah Foto (bergeser sejak +Garansi/Cara Bayar)
    worksheet.set_column(48, 48, 18) # Tanggal Input
    
    # === SHEET 2: Kelengkapan Dokumen ===
    doc_sheet = workbook.add_worksheet('Kelengkapan Dokumen')
    # Headers with separate columns for each photo link (max 3) and 1 PDF
    doc_headers = ['Kode Aset', 'NUP', 'Nama Aset', 'Item Kelengkapan', 'Catatan', 
                   'Foto 1', 'Foto 2', 'Foto 3', 'PDF']
    
    for col, header in enumerate(doc_headers):
        doc_sheet.write(0, col, header, header_format)
    
    doc_sheet.set_column(0, 0, 15)
    doc_sheet.set_column(1, 1, 8)
    doc_sheet.set_column(2, 2, 25)
    doc_sheet.set_column(3, 3, 30)
    doc_sheet.set_column(4, 4, 25)
    doc_sheet.set_column(5, 7, 15)  # Foto 1-3 columns - thumbnail + link
    doc_sheet.set_column(8, 8, 25)  # PDF column
    
    doc_thumbnail_format = workbook.add_format({
        'align': 'center', 'valign': 'vcenter', 'border': 1
    })
    
    # Stream data
    projection = {"_id": 0}
    cursor = db.assets.find(query, projection).batch_size(200)
    if khusus:
        cursor = cursor.sort([("activity_id", 1), ("asset_code", 1), ("NUP", 1), ("id", 1)])
    row = 1
    doc_row = 1
    
    async for asset in cursor:
        worksheet.set_row(row, 120)
        asset_code = asset.get('asset_code', '')
        asset_nup = asset.get('NUP', '')
        asset_name = asset.get('asset_name', '')
        asset_id = asset.get('id', '')
        
        # HD Photo - use selected cover photo at higher resolution.
        # URUTAN: inline full-res → GridFS full-res → cover 'photo' →
        # thumbnail 100px paling akhir. Dokumen ter-migrasi selalu punya
        # thumbnail, jadi bila thumbnail dicoba lebih dulu, fallback GridFS
        # tak pernah jalan dan kolom "HD Photo" berisi gambar 100px buram.
        photos_list = asset.get('photos') or []
        tidx = asset.get('thumbnail_index', 0) or 0
        img_data = None
        if photos_list and tidx < len(photos_list) and photos_list[tidx]:
            img_data = photos_list[tidx]
        gids = [g for g in (asset.get('photo_gridfs_ids') or []) if g]
        if not img_data and gids:
            # Blob sampul GridFS (indeks di-clamp) → data-URI agar jalur embed
            # inline di bawah tetap bekerja tanpa perubahan.
            try:
                gidx = max(0, min(int(tidx), len(gids) - 1))
                raw = await get_photo_from_gridfs(gids[gidx])
                if raw:
                    img_data = 'data:image/jpeg;base64,' + base64.b64encode(raw).decode('ascii')
            except Exception as e:
                logger.error(f"GridFS cover fetch failed for {asset_id}: {e}")
        if not img_data:
            img_data = asset.get('photo') or asset.get('thumbnail')
        if img_data:
            try:
                thumb_buffer = await asyncio.to_thread(_xlsx_image_buffer, img_data, 640, quality=70)
                sisipkan_gambar(worksheet, row, 0, thumb_buffer, posisi_gambar, cell_format, (134, 149))
            except Exception as e:
                logger.error(f"Error adding image: {e}")
                worksheet.write(row, 0, '', cell_format)
        else:
            worksheet.write(row, 0, '', cell_format)

        # Stiker Photo - use selected stiker photo at best quality
        stiker_idx = asset.get('stiker_photo_index')
        stiker_data = None
        if stiker_idx is not None and photos_list and stiker_idx < len(photos_list):
            stiker_data = photos_list[stiker_idx]
        elif stiker_idx is not None and not photos_list and gids:
            # Fallback GridFS: foto stiker pada indeks yang sama (di-clamp);
            # dilewati bila stiker_photo_index tidak diset (None).
            try:
                sidx = max(0, min(int(stiker_idx), len(gids) - 1))
                raw = await get_photo_from_gridfs(gids[sidx])
                if raw:
                    stiker_data = 'data:image/jpeg;base64,' + base64.b64encode(raw).decode('ascii')
            except Exception as e:
                logger.error(f"GridFS stiker fetch failed for {asset_id}: {e}")
        if stiker_data:
            try:
                stiker_buffer = await asyncio.to_thread(_xlsx_image_buffer, stiker_data, 900, quality=75)
                sisipkan_gambar(worksheet, row, 1, stiker_buffer, posisi_gambar, cell_format, (134, 149))
            except Exception as e:
                logger.error(f"Error adding stiker image: {e}")
                worksheet.write(row, 1, '', cell_format)
        else:
            worksheet.write(row, 1, '', cell_format)
        
        worksheet.write(row, 2, asset_code, cell_format)
        worksheet.write(row, 3, asset_nup, cell_format)
        worksheet.write(row, 4, asset_name, cell_format)
        worksheet.write(row, 5, asset.get('category', ''), cell_format)
        worksheet.write(row, 6, asset.get('brand', ''), cell_format)
        worksheet.write(row, 7, asset.get('model', ''), cell_format)
        worksheet.write(row, 8, asset.get('kode_register', ''), cell_format)
        worksheet.write(row, 9, asset.get('serial_number', ''), cell_format)
        worksheet.write(row, 10, asset.get('purchase_date', ''), cell_format)
        worksheet.write(row, 11, str(asset.get('purchase_price', '')), cell_format)
        worksheet.write(row, 12, asset.get('location', ''), cell_format)
        worksheet.write(row, 13, asset.get('eselon1', ''), cell_format)
        worksheet.write(row, 14, asset.get('eselon2', ''), cell_format)
        worksheet.write(row, 15, asset.get('eselon3', ''), cell_format)
        worksheet.write(row, 16, asset.get('eselon4', ''), cell_format)
        worksheet.write(row, 17, asset.get('eselon5', ''), cell_format)
        worksheet.write(row, 18, asset.get('user', ''), cell_format)
        worksheet.write(row, 19, asset.get('pengguna_melekat_ke', ''), cell_format)
        worksheet.write(row, 20, asset.get('pengguna_jabatan', ''), cell_format)
        worksheet.write(row, 21, asset.get('pengguna_nip', ''), cell_format)
        worksheet.write(row, 22, nama_jenis_operasional(asset.get('operasional_jenis')), cell_format)
        worksheet.write(row, 23, asset.get('nomor_bast', ''), cell_format)
        worksheet.write(row, 24, asset.get('condition', ''), cell_format)
        worksheet.write(row, 25, asset.get('status', ''), cell_format)
        worksheet.write(row, 26, asset.get('stiker_status', 'Belum Terpasang'), cell_format)
        worksheet.write(row, 27, asset.get('stiker_ukuran', ''), cell_format)
        worksheet.write(row, 28, asset.get('nomor_spm', ''), cell_format)
        worksheet.write(row, 29, asset.get('perolehan_dari_nama', ''), cell_format)
        worksheet.write(row, 30, asset.get('nomor_kontrak', ''), cell_format)
        worksheet.write(row, 31, asset.get('nomor_bukti_perolehan', ''), cell_format)
        worksheet.write(row, 32, asset.get('supplier', ''), cell_format)
        worksheet.write(row, 33, asset.get('notes', ''), cell_format)
        worksheet.write(row, 34, asset.get('inventory_status', 'Belum Diinventarisasi'), cell_format)
        worksheet.write(row, 35, asset.get('klasifikasi_tidak_ditemukan', ''), cell_format)
        worksheet.write(row, 36, asset.get('sub_klasifikasi', ''), cell_format)
        worksheet.write(row, 37, asset.get('uraian_tidak_ditemukan', ''), cell_format)
        worksheet.write(row, 38, asset.get('tindak_lanjut', ''), cell_format)
        worksheet.write(row, 39, asset.get('koordinat_latitude', ''), cell_format)
        worksheet.write(row, 40, asset.get('koordinat_longitude', ''), cell_format)
        worksheet.write(row, 41, asset.get('kronologis', ''), cell_format)
        worksheet.write(row, 42, asset.get('keterangan_berlebih', ''), cell_format)
        worksheet.write(row, 43, asset.get('asal_usul_berlebih', ''), cell_format)
        worksheet.write(row, 44, asset.get('nomor_perkara', ''), cell_format)
        worksheet.write(row, 45, asset.get('pihak_bersengketa', ''), cell_format)
        worksheet.write(row, 46, asset.get('keterangan_sengketa', ''), cell_format)
        worksheet.write(row, 47, asset.get('garansi_hingga', ''), cell_format)
        worksheet.write(row, 48, asset.get('garansi_jenis', ''), cell_format)
        worksheet.write(row, 49, asset.get('cara_bayar_kontrak', ''), cell_format)
        worksheet.write(row, 50, asset.get('barang_bersejarah', ''), cell_format)

        # Jumlah Foto
        refs = asset.get("photo_gridfs_ids")
        inline = asset.get("photos")
        photo_count = len(refs if isinstance(refs, list) else []) or len(inline if isinstance(inline, list) else [])
        worksheet.write(row, 51, photo_count, cell_format)
        # Tanggal Input
        worksheet.write(row, 52, asset.get('created_at', ''), cell_format)
        # Temuan Pencatatan — ditambahkan di ujung; lihat catatan header.
        worksheet.write(row, 53, asset.get('temuan_pencatatan', ''), cell_format)
        worksheet.write(row, 54, asset.get('marker_pin') or '', cell_format)
        worksheet.write(row, 55, asset.get('jenis_dokumen_pengadaan') or '', cell_format)
        
        if khusus or gambar_marker:
            rambu = desain_rambu(asset)
            if rambu:
                await muat_galeri(db, galeri, asset.get("marker_pin"))
                if khusus:
                    id_tiang = daftar_tiang.tambah(asset, rambu)
                    baris_aset[asset_id] = row + 1
                    tujuan = baris_tiang.setdefault(id_tiang, len(baris_tiang) + 2)
                    worksheet.write_url(row, col_id_tiang, f"internal:'Ringkasan Tiang'!A{tujuan}",
                                        link_format, id_tiang)
            if gambar_marker:
                # Rasterisasi dan decode foto dijalankan di thread renderer,
                # termasuk saat diakses melalui antrean XLSX durable.
                def gambar_baris():
                    return (gambar_pin(asset, img_data), gambar_pin(asset, img_data, mode_foto=True),
                            gambar_tiang(rambu, rambu["daun"], galeri, warna=warna_aset(asset)) if rambu else None)
                for i, hasil in enumerate(await asyncio.to_thread(gambar_baris)):
                    if hasil:
                        sisipkan_gambar(worksheet, row, col_marker + i, hasil, posisi_gambar, cell_format, (136, 148))
                    else:
                        worksheet.write_blank(row, col_marker + i, None, cell_format)

        # Write document checklist to separate sheet - ONLY items with checked=True (✓ Ada)
        checklist = safe_checklist(asset.get('document_checklist'))
        for idx, item in enumerate(checklist):
            checked = item.get('checked', False)
            
            # Skip items that are NOT available (✗ Tidak Ada)
            if not checked:
                continue
            
            item_name = item.get('name', '')
            notes = item.get('notes', '')
            photos = item.get('photos', [])
            documents = item.get('documents', [])
            
            # Set row height for thumbnails if there are photos
            if checklist_photo_count(item):
                doc_sheet.set_row(doc_row, 80)  # Height for thumbnail
            
            doc_sheet.write(doc_row, 0, asset_code, cell_format)
            doc_sheet.write(doc_row, 1, asset_nup, cell_format)
            doc_sheet.write(doc_row, 2, asset_name, cell_format)
            doc_sheet.write(doc_row, 3, item_name, cell_format)
            doc_sheet.write(doc_row, 4, notes, cell_format)
            
            # Photo columns (Foto 1, Foto 2, Foto 3) - with thumbnails and clickable links
            for pi in range(3):  # Max 3 photos
                col_idx = 5 + pi  # Columns 5, 6, 7
                if pi < checklist_photo_count(item):
                    photo_url = _docfile_url(base_url, asset_id, idx, "photo", pi, token) if base_url else ""
                    try:
                        thumbs = item.get("photo_thumbnails") or []
                        source = (photos[pi] if pi < len(photos) else "") or (thumbs[pi] if pi < len(thumbs) else "")
                        if not source:
                            from checklist_storage import read_media
                            from db import fs_bucket
                            raw, _, _ = await read_media(asset, idx, pi, "photo", db, fs_bucket)
                            source = base64.b64encode(raw).decode("ascii")
                        thumb_buf = await asyncio.to_thread(_xlsx_image_buffer, source, 110, quality=60)
                        sisipkan_gambar(doc_sheet, doc_row, col_idx, thumb_buf, posisi_gambar,
                                        doc_thumbnail_format, (97, 98), url=photo_url)
                    except Exception as e:
                        logger.warning("Tidak dapat menyisipkan foto checklist: %s", e)
                        if photo_url:
                            doc_sheet.write_url(doc_row, col_idx, photo_url, link_format, f"Foto {pi+1}")
                        else:
                            doc_sheet.write_blank(doc_row, col_idx, None, doc_thumbnail_format)
                else:
                    doc_sheet.write(doc_row, col_idx, "", doc_thumbnail_format)
            
            # PDF column (only 1 PDF max)
            if documents and len(documents) > 0 and documents[0] and base_url:
                doc_obj = documents[0]
                doc_name = doc_obj.get('name', 'PDF') if isinstance(doc_obj, dict) else 'PDF'
                pdf_url = _docfile_url(base_url, asset_id, idx, "document", 0, token)
                doc_sheet.write_url(doc_row, 8, pdf_url, link_format, doc_name)
            else:
                doc_sheet.write(doc_row, 8, "", cell_format)
            
            doc_row += 1
        
        row += 1
        # Yield to the event loop periodically so large exports don't
        # starve other tasks (WS heartbeats, etc.).
        if row % 50 == 0:
            await asyncio.sleep(0)
    
    # === SHEET 3: Data Kegiatan ===
    if activity_id:
        act_data = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
        if act_data:
            act_sheet = workbook.add_worksheet('Data Kegiatan')
            label_fmt = workbook.add_format({'bold': True, 'bg_color': '#10b981', 'font_color': 'white', 'border': 1, 'align': 'left', 'valign': 'vcenter'})
            val_fmt = workbook.add_format({'border': 1, 'text_wrap': True, 'valign': 'vcenter'})
            section_fmt = workbook.add_format({'bold': True, 'bg_color': '#059669', 'font_color': 'white', 'border': 1, 'align': 'left', 'valign': 'vcenter', 'font_size': 11})
            act_sheet.set_column(0, 0, 28)
            act_sheet.set_column(1, 1, 55)
            
            ar = 0
            # Section: Informasi Kegiatan
            act_sheet.merge_range(ar, 0, ar, 1, 'INFORMASI KEGIATAN', section_fmt)
            ar += 1
            info_rows = [
                ("Nama Kegiatan", act_data.get('nama_kegiatan', '')),
                ("Nomor Surat", act_data.get('nomor_surat', '')),
                ("Deskripsi", act_data.get('deskripsi', '')),
                ("Tanggal Mulai", act_data.get('tanggal_mulai', '')),
                ("Tanggal Selesai", act_data.get('tanggal_selesai', '')),
            ]
            for lbl, val in info_rows:
                act_sheet.write(ar, 0, lbl, label_fmt)
                act_sheet.write(ar, 1, val, val_fmt)
                ar += 1
            
            # Section: Satuan Kerja
            ar += 1
            act_sheet.merge_range(ar, 0, ar, 1, 'SATUAN KERJA', section_fmt)
            ar += 1
            satker_rows = [
                ("Kode Satker", act_data.get('kode_satker', '')),
                ("Nama Satker", act_data.get('nama_satker', '')),
                ("Alamat Satker", act_data.get('alamat_satker', '')),
                ("Nama Kasatker", act_data.get('kasatker_nama', '')),
                ("NIP Kasatker", act_data.get('kasatker_nip', '')),
                ("Jabatan Kasatker", act_data.get('kasatker_jabatan', '')),
            ]
            for lbl, val in satker_rows:
                act_sheet.write(ar, 0, lbl, label_fmt)
                act_sheet.write(ar, 1, val, val_fmt)
                ar += 1
            
            # Eselon data
            for es in org.normalkan_eselon_teks(act_data.get('eselon1')):
                act_sheet.write(ar, 0, "Eselon I", label_fmt)
                act_sheet.write(ar, 1, es['nama'], val_fmt)
                ar += 1
                for e2 in es['eselon2']:
                    act_sheet.write(ar, 0, "  - Eselon II", label_fmt)
                    act_sheet.write(ar, 1, e2, val_fmt)
                    ar += 1
            
            # Section: Penanggung Jawab
            ar += 1
            act_sheet.merge_range(ar, 0, ar, 1, 'PENANGGUNG JAWAB', section_fmt)
            ar += 1
            pj_rows = [
                ("Nama", act_data.get('penanggung_jawab', '')),
                ("Jabatan", act_data.get('penanggung_jawab_jabatan', '')),
                (label_identitas_cetak(act_data.get("penanggung_jawab_nip", "")),
                 act_data.get("penanggung_jawab_nip", "")),
            ]
            for lbl, val in pj_rows:
                act_sheet.write(ar, 0, lbl, label_fmt)
                act_sheet.write(ar, 1, val, val_fmt)
                ar += 1
            
            # Section: Berita Acara
            ar += 1
            act_sheet.merge_range(ar, 0, ar, 1, 'BERITA ACARA', section_fmt)
            ar += 1
            ba_rows = [
                ("Nomor Berita Acara", act_data.get('nomor_berita_acara', '')),
                ("Tanggal Berita Acara", act_data.get('tanggal_berita_acara', '')),
                ("Kesimpulan", act_data.get('kesimpulan', '')),
            ]
            for lbl, val in ba_rows:
                act_sheet.write(ar, 0, lbl, label_fmt)
                act_sheet.write(ar, 1, val, val_fmt)
                ar += 1
            
            # === SHEET 4: Tim Inventarisasi (detailed) ===
            tim_sheet = workbook.add_worksheet('Tim Inventarisasi')
            tim_header_fmt = workbook.add_format({
                'bold': True, 'bg_color': '#7c3aed', 'font_color': 'white',
                'align': 'center', 'valign': 'vcenter', 'border': 1
            })
            tim_section_fmt = workbook.add_format({
                'bold': True, 'bg_color': '#6d28d9', 'font_color': 'white',
                'border': 1, 'align': 'left', 'font_size': 11
            })
            tim_cell_fmt = workbook.add_format({'border': 1, 'text_wrap': True, 'valign': 'vcenter'})
            tim_ketua_fmt = workbook.add_format({'border': 1, 'text_wrap': True, 'valign': 'vcenter', 'bold': True, 'bg_color': '#fef3c7'})
            
            tim_sheet.set_column(0, 0, 5)   # No
            tim_sheet.set_column(1, 1, 30)  # Nama
            tim_sheet.set_column(2, 2, 25)  # Jabatan
            tim_sheet.set_column(3, 3, 22)  # NIP
            tim_sheet.set_column(4, 4, 20)  # Unit/Asal
            tim_sheet.set_column(5, 5, 14)  # Peran
            
            tr = 0
            
            def write_tim_section(sheet, start_row, title, members, fields, has_ketua=False, has_dari_pihak=False, has_dari_satker=False):
                """Write a team section with header + members"""
                r = start_row
                sheet.merge_range(r, 0, r, 5, title, tim_section_fmt)
                r += 1

                # Column headers — kolom ke-5 menyesuaikan jenis tim
                col5 = 'Unit'
                if has_dari_pihak:
                    col5 = 'Dari Pihak'
                elif has_dari_satker:
                    col5 = 'Dari Satker'
                headers_tim = ['No', 'Nama', 'Jabatan', 'NIP/NIK', col5, 'Peran']
                for c, h in enumerate(headers_tim):
                    sheet.write(r, c, h, tim_header_fmt)
                r += 1

                if not members:
                    sheet.merge_range(r, 0, r, 5, '(tidak ada data)', tim_cell_fmt)
                    return r + 1

                for idx, m in enumerate(members):
                    if not isinstance(m, dict):
                        continue
                    is_ketua = m.get('is_ketua', False)
                    fmt = tim_ketua_fmt if is_ketua else tim_cell_fmt
                    sheet.write(r, 0, idx + 1, fmt)
                    sheet.write(r, 1, m.get('nama', ''), fmt)
                    sheet.write(r, 2, m.get('jabatan', ''), fmt)
                    sheet.write(r, 3, m.get('nip', ''), fmt)
                    if has_dari_pihak:
                        sheet.write(r, 4, m.get('dari_pihak', ''), fmt)
                    elif has_dari_satker:
                        sheet.write(r, 4, m.get('dari_satker', ''), fmt)
                    else:
                        sheet.write(r, 4, m.get('unit', ''), fmt)
                    peran = 'Ketua' if is_ketua else 'Anggota'
                    sheet.write(r, 5, peran, fmt)
                    r += 1
                return r + 1  # extra spacing
            
            # Tim Inti (Internal)
            tr = write_tim_section(tim_sheet, tr, 'TIM INTI (INTERNAL)', act_data.get('tim_inti', []), 
                                   ['nama', 'jabatan', 'nip', 'unit'], has_ketua=True)
            # Tim Pembantu (Internal)
            tr = write_tim_section(tim_sheet, tr, 'TIM PEMBANTU (INTERNAL)', act_data.get('tim_pembantu', []),
                                   ['nama', 'jabatan', 'nip', 'unit'], has_ketua=True)
            # Tim Peneliti (External)
            tr = write_tim_section(tim_sheet, tr, 'TIM PENELITI (EKSTERNAL)', act_data.get('tim_peneliti', []),
                                   ['nama', 'jabatan', 'nip', 'dari_satker'], has_dari_satker=True)
            # Tim Pendukung (External)
            tr = write_tim_section(tim_sheet, tr, 'TIM PENDUKUNG (EKSTERNAL)', act_data.get('tim_pendukung', []),
                                   ['nama', 'jabatan', 'nip', 'dari_pihak'], has_dari_pihak=True)
    
    if khusus:
        await asyncio.to_thread(tulis_lembar_marker, ringkasan, rincian, daftar_tiang,
                                galeri, posisi_gambar, header_format, cell_format, baris_aset)
    return await asyncio.to_thread(_tutup_dan_ambil, workbook, buffer)


@exports_router.get("/export/xlsx")
@limiter.limit("3/minute")
async def export_xlsx(request: Request, activity_id: Optional[str] = None, base_url: str = "",
                      posisi_gambar: PosisiGambar = "di_luar", gambar_marker: bool = False,
                      tata_letak: TataLetakAset = "aset",
                      filter_aset: dict = Depends(filter_aset_ekspor),
                      tambahan: DetailFilterAset = Depends(baca_detail_filter_aset),
                      _user: dict = Depends(require_user)):
    """Export assets to Excel format with thumbnails and document checklist - optimized for large datasets"""
    await pastikan_akses_kegiatan_id(_user, activity_id)
    query = await scope_query_aset(_user, _query_ekspor(filter_aset, activity_id))
    query = await terapkan_filter_psp(_user, query, nomor_psp_filter(tambahan))
    total = await db.assets.count_documents(query)
    if total == 0:
        raise HTTPException(status_code=404, detail="Tidak ada data untuk diexport")
    if total > MAX_FOTO_EXPORT_ASSETS:
        raise HTTPException(
            status_code=400,
            detail=(f"Terlalu banyak aset ({total}) untuk ekspor Excel berfoto "
                    f"(maks {MAX_FOTO_EXPORT_ASSETS}). Persempit filter/kegiatan, "
                    "atau gunakan Ekspor CSV (ringan, tanpa foto)."))

    data = await bangun_xlsx_bytes(query, activity_id, base_url, _token_media(_user),
                                  posisi_gambar=posisi_gambar, gambar_marker=gambar_marker, tata_letak=tata_letak)
    logger.info(f"📤 Exported {total} assets to Excel (activity_id={activity_id})")
    return StreamingResponse(
        io.BytesIO(data),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=inventory.xlsx"}
    )


_XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

# Simpan STRONG reference ke task worker: asyncio hanya memegang weak ref, task
# fire-and-forget bisa di-GC saat suspended → ekspor mati diam-diam.
_EKSPOR_TASKS: set = set()
# Batasi jumlah build ekspor berat yang berjalan bersamaan (tiap build menahan
# workbook penuh di RAM) agar beberapa ekspor besar tak meng-OOM worker.
_EKSPOR_SEM = asyncio.Semaphore(2)


@exports_router.post("/export/xlsx/async")
@limiter.limit("6/minute")
async def export_xlsx_async(request: Request, activity_id: Optional[str] = None,
                            base_url: str = "",
                            posisi_gambar: PosisiGambar = "di_luar", gambar_marker: bool = False,
                            tata_letak: TataLetakAset = "aset",
                            filter_aset: dict = Depends(filter_aset_ekspor),
                            tambahan: DetailFilterAset = Depends(baca_detail_filter_aset),
                            _user: dict = Depends(require_user)):
    """Ekspor XLSX sebagai JOB LATAR (submit→poll→unduh) — untuk dataset berfoto
    besar yang bisa melewati batas timeout ~120s pada ekspor sinkron. Kembalikan
    job_id; klien polling GET /api/jobs/{id} lalu unduh /api/jobs/{id}/download."""
    await pastikan_akses_kegiatan_id(_user, activity_id)
    query = await scope_query_aset(_user, _query_ekspor(filter_aset, activity_id))
    query = await terapkan_filter_psp(_user, query, nomor_psp_filter(tambahan))
    total = await db.assets.count_documents(query)
    if total == 0:
        raise HTTPException(status_code=404, detail="Tidak ada data untuk diexport")
    if total > MAX_FOTO_EXPORT_ASSETS:
        raise HTTPException(
            status_code=400,
            detail=(f"Terlalu banyak aset ({total}) untuk ekspor Excel berfoto "
                    f"(maks {MAX_FOTO_EXPORT_ASSETS}). Persempit filter/kegiatan, "
                    "atau gunakan Ekspor CSV (ringan, tanpa foto)."))
    from export_worker import enabled as durable_enabled, parameters_from_query, submit
    if durable_enabled():
        from export_budget import enabled as budget_enabled
        if not budget_enabled():
            raise HTTPException(503, "Worker ekspor memerlukan budget global yang telah diverifikasi.")
        from pydantic import ValidationError
        try:
            parameters = parameters_from_query(request.query_params, activity_id or "", base_url,
                                               posisi_gambar=posisi_gambar, gambar_marker=gambar_marker, tata_letak=tata_letak)
        except ValidationError:
            raise HTTPException(422, "Parameter ekspor tidak valid atau melebihi batas.")
        return await submit(parameters, _user, total, db)
    from jobs import buat_job
    nama = f"inventory_{(activity_id or 'semua')[:8]}.xlsx"
    job_id = await buat_job(
        "ekspor_xlsx", _user.get("username", ""),
        # Stempel satker (REVIEW-9 R15): artifact ekspor memuat register
        # lengkap satker ini — izin unduhnya ikut satker, bukan sekadar role.
        kode_satker=kode_satker_user(_user),
        status="queued", progress=0, done=False, total=total, nama_file=nama)
    t = asyncio.create_task(
        _jalankan_ekspor_xlsx(job_id, query, activity_id or "", base_url, nama,
                              _token_media(_user), str(_user.get("id") or _user.get("username")), kode_satker_user(_user),
                              posisi_gambar=posisi_gambar, gambar_marker=gambar_marker, tata_letak=tata_letak))
    _EKSPOR_TASKS.add(t)
    t.add_done_callback(_EKSPOR_TASKS.discard)
    return {"job_id": job_id, "total": total,
            "message": f"Ekspor Excel dimulai untuk {total} aset."}


async def _jalankan_ekspor_xlsx(job_id, query, activity_id, base_url, nama, token="", owner_id="", kode_satker="",
                               **opsi):
    """Worker job latar: rakit XLSX (reuse bangun_xlsx_bytes) → GridFS."""
    from log_setup import set_job_id
    from jobs import update_job, simpan_artifact, denyut_job
    set_job_id(job_id)   # korelasi log ke JOB (task latar mewarisi konteks request)
    try:
        # Denyut membungkus SEMAPHORE-nya juga, bukan hanya build-nya: job yang
        # mengantre di belakang build lain bisa duduk bermenit-menit tanpa satu
        # pun pembaruan, dan sapuan job macet akan membunuhnya justru karena ia
        # sabar menunggu giliran.
        async with denyut_job(job_id):
            # Batasi konkurensi build berat (workbook penuh di RAM per build).
            async with _EKSPOR_SEM:
                await update_job(job_id, status="running", progress=10,
                                 message="Merakit workbook Excel...")
                from export_budget import run_budgeted
                data = await run_budgeted(
                    lambda: bangun_xlsx_bytes(query, activity_id, base_url, token, **opsi),
                    owner_id or job_id, kode_satker, wait_seconds=1800)
                await update_job(job_id, progress=90, message="Menyimpan hasil...")
                await simpan_artifact(job_id, data, nama, _XLSX_MIME)
        await update_job(job_id, status="done", done=True, progress=100,
                         message="Ekspor Excel selesai.")
        logger.info(f"📤 Ekspor XLSX job {job_id} selesai ({len(data)} bytes)")
    except asyncio.CancelledError:
        # Task dibatalkan (shutdown/GC) — tandai job agar klien tak polling abadi.
        try:
            await update_job(job_id, status="error", done=True,
                             error_message="Ekspor dibatalkan")
        except Exception:
            pass
        raise
    except Exception as e:
        logger.error(f"Ekspor XLSX job {job_id} gagal: {e}")
        await update_job(job_id, status="error", done=True,
                         error_message=str(e)[:300])

