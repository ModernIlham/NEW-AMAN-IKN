"""Inventory activity CRUD routes."""
import io
import re
import uuid
import base64
import logging
import asyncio
import time
from datetime import datetime, timezone
from typing import List, Optional, Union
from fastapi import APIRouter, HTTPException, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from PIL import Image as PILImage
from bson import ObjectId  # noqa: F401  (kept for downstream import use)

from db import db
from asset_sorting import (ekspresi_harga, harga_json, harga_teks_eksak,
                           jumlah_harga_eksak, harga_desimal)
from auth_utils import require_admin, require_user, require_writer
from routes.media import auto_compress_image
import pdf_compress_utils as pcu
from shared_utils import (
    cache_get,
    cache_set,
    kunci_cache_dari_kueri,
    decode_data_url,
    eselon_satker,
    get_document_from_gridfs,
    delete_document_from_gridfs,
    delete_photo_from_gridfs,
    log_audit,
    kode_satker_user,
    scope_query_aset,
    scope_query_field_satker,
    pastikan_akses_kegiatan,
)
from routes.pengesahan import next_ticket_number, ensure_ticket_number
import organisasi_utils as org

logger = logging.getLogger(__name__)
activities_router = APIRouter()

# Per-activity upload limits (matches UI hint "X/10 Foto" and "Y/5 Dokumen")
MAX_ACTIVITY_PHOTOS = 10
MAX_ACTIVITY_DOCUMENTS = 5


def generate_thumbnail(image_data_b64: str, max_size: int = 200) -> str:
    """Generate a small thumbnail from a base64 image.

    SINKRON dan berat (dekode + resize LANCZOS). WAJIB dipanggil lewat
    `asyncio.to_thread` dari kode async — lihat catatan di
    `process_activity_photos`.
    """
    image_bytes = decode_data_url(image_data_b64)
    if not image_bytes:
        return image_data_b64  # Return original if decode failed
    try:
        img = PILImage.open(io.BytesIO(image_bytes))
        # Convert to RGB
        if img.mode in ('RGBA', 'LA', 'P'):
            bg = PILImage.new('RGB', img.size, (255, 255, 255))
            if img.mode == 'RGBA':
                bg.paste(img, mask=img.split()[-1])
            else:
                bg.paste(img)
            img = bg
        # Resize to thumbnail
        img.thumbnail((max_size, max_size), PILImage.LANCZOS)
        output = io.BytesIO()
        img.save(output, format='JPEG', quality=70, optimize=True)
        thumb_b64 = base64.b64encode(output.getvalue()).decode('utf-8')
        return f"data:image/jpeg;base64,{thumb_b64}"
    except Exception as e:
        logger.error(f"Thumbnail generation failed: {e}")
        return image_data_b64  # Return original if fails


async def process_activity_photos(photos: List[str]) -> tuple:
    """Compress photos and generate thumbnails in parallel.

    Returns (compressed_photos, thumbnails). On per-photo failure we keep
    the original bytes so the user never loses uploaded data.
    """
    if not photos:
        return [], []

    async def _process_one(photo: str):
        if not photo:
            return None, None
        try:
            compressed, method, orig_size, comp_size = await auto_compress_image(photo)
            thumb = await asyncio.to_thread(generate_thumbnail, compressed, 200)
            if method != "none":
                logger.info(f"Activity photo compressed: {orig_size//1024}KB -> {comp_size//1024}KB ({method})")
            return compressed, thumb
        except Exception as e:
            logger.error(f"Photo processing failed: {e}")
            return photo, await asyncio.to_thread(generate_thumbnail, photo, 200)

    # Semua pekerjaan per-foto berjalan bersamaan.
    #
    # `auto_compress_image` memang async, TETAPI `generate_thumbnail` adalah
    # Pillow SINKRON: sebelum diperbaiki ia dipanggil langsung di sini, jadi
    # resize LANCZOS 10 foto (±300-800 ms) MEMBEKUKAN event loop — seluruh
    # request lain di worker yang sama ikut berhenti, bukan cuma unggahan ini.
    # `to_thread` memindahkannya ke thread pool sehingga `gather` di bawah
    # benar-benar paralel, bukan sekadar tampak paralel.
    # (PR-OPT-C dulu memperbaiki jalur aset; berkas ini terlewat.)
    results = await asyncio.gather(*(_process_one(p) for p in photos))
    compressed_photos = [r[0] for r in results if r[0] is not None]
    thumbnails = [r[1] for r in results if r[1] is not None]
    return compressed_photos, thumbnails


async def _decode_doc_data_url(data_url: str) -> tuple:
    """Backwards-compatible wrapper around `shared_utils.decode_data_url`.

    Kept to not break call-sites that expect the (bytes, str) tuple shape.
    New code should prefer `decode_data_url` directly.
    """
    raw = decode_data_url(data_url)
    encoded = ""
    if data_url and isinstance(data_url, str):
        encoded = data_url.split("base64,", 1)[1] if "base64," in data_url else data_url
    return raw, encoded


async def process_activity_documents(documents: List[dict], existing_docs: Optional[List[dict]] = None) -> List[dict]:
    """Compress + persist activity PDFs to GridFS (concurrently).

    Input shape (from frontend):
        [{"name": "kontrak.pdf", "data": "data:application/pdf;base64,..."}]
    OR migrated docs that already contain a `gridfs_id`:
        [{"name": "kontrak.pdf", "gridfs_id": "<oid>", "size": 12345}]

    Output shape (stored in DB):
        [{"name": "kontrak.pdf", "gridfs_id": "<oid>", "size": <bytes>,
          "compression_method": "iloveapi|whipdoc|none"}]

    The fat `data` base64 is NEVER persisted in the parent activity document —
    only a GridFS reference. This avoids 16MB BSON limit issues when 5 PDFs
    of 5-10MB each are attached.

    Each PDF is compressed + uploaded concurrently via asyncio.gather so 5
    documents take O(slowest) time instead of O(sum). Without this, the
    HTTP request would commonly time out at the proxy layer.

    `existing_docs` lets us avoid re-compressing documents that were already
    migrated to GridFS in a previous save; we only process inputs that contain
    raw `data` (i.e. newly uploaded by the user).
    """
    if not documents:
        return []

    existing_by_id = {}
    if existing_docs:
        for d in existing_docs:
            gid = d.get("gridfs_id") if isinstance(d, dict) else None
            if gid:
                existing_by_id[gid] = d

    async def _process_one(d: dict) -> Optional[dict]:
        if not isinstance(d, dict):
            return None
        name = d.get("name") or f"document_{uuid.uuid4()}.pdf"

        # Case 1: client sent a kept document (already in GridFS) — pass through
        gid = d.get("gridfs_id")
        if gid and gid in existing_by_id:
            return existing_by_id[gid]

        # Case 2: client sent a new upload with raw `data`
        raw = d.get("data")
        if not raw:
            return None

        pdf_bytes, _ = await _decode_doc_data_url(raw)
        if not pdf_bytes:
            return None

        # PENJAGA YANG SAMA DENGAN /compress-pdf. Jalur ini adalah kembaran
        # endpoint itu, dan dulu berjalan TANPA satu pun penjaganya: tanpa batas
        # ukuran, tanpa cek magic byte. Akibatnya seluruh validasi bisa
        # dilewati hanya dengan mengirim dokumen sebagai base64 di payload
        # kegiatan — byte sembarang berukuran sembarang dikirim ke penyedia
        # berbayar lalu disimpan sebagai "dokumen". Satu pintu berpenjaga tak
        # ada gunanya bila pintu sebelahnya terbuka lebar.
        sah, alasan_tolak = pcu.pdf_valid(pdf_bytes)
        if not sah:
            logger.warning("Dokumen kegiatan '%s' ditolak: %s", name, alasan_tolak)
            return None

        # RANTAI KOMPRESI LEWAT GERBANG, bukan salinan rantai sendiri.
        #
        # Blok ini dulu memanggil iLovePDF LANGSUNG lalu jatuh ke pypdf —
        # tanpa satu pun penjaga tanda tangan digital, karena `pdf_valid` di
        # atas hanya memeriksa ukuran dan magic byte. Akibatnya PDF ber-TTE
        # yang diunggah sebagai dokumen kegiatan dikirim ke pihak ketiga dan
        # tanda tangannya batal. Penjaga itu hidup di dalam gerbang dan
        # berjalan sebelum penyedia mana pun.
        #
        # Sejak `store_document_to_gridfs` sendiri lewat gerbang, rantai
        # tangan sendiri di sini juga berarti kompresi GANDA: satu berkas
        # membakar kuota iLovePDF dua kali.
        from gerbang_media import tulis_media
        original_size = len(pdf_bytes)
        try:
            new_gid, meta = await tulis_media(
                pdf_bytes, nama=name, content_type="application/pdf")
        except Exception as e:
            logger.error(f"Failed to store document '{name}' in GridFS: {e}")
            return None

        final_method = (meta.get("kompresi") or {}).get("metode") or "none"
        if meta["size"] < original_size:
            logger.info(
                f"Activity PDF '{name}' compressed: "
                f"{original_size//1024}KB → {meta['size']//1024}KB ({final_method})"
            )

        return {
            "name": meta["filename"],
            "gridfs_id": new_gid,
            "size": meta["size"],
            "compression_method": final_method,
        }

    results = await asyncio.gather(*(_process_one(d) for d in documents))
    return [r for r in results if r is not None]

# ============================================================================
# INVENTORY ACTIVITY MANAGEMENT
# ============================================================================

class InventoryActivityCreate(BaseModel):
    nomor_surat: str
    tanggal_surat: Optional[str] = ""
    nama_kegiatan: str
    deskripsi: Optional[str] = ""
    tanggal_mulai: Optional[str] = ""
    tanggal_selesai: Optional[str] = ""
    penanggung_jawab: Optional[str] = ""
    penanggung_jawab_jabatan: Optional[str] = ""
    penanggung_jawab_nip: Optional[str] = ""
    # photos / documents use None as the "field not provided" sentinel so the
    # PUT handler can tell apart "user wants to wipe all photos/docs" ([]) from
    # "user saved the form without touching photos/docs" (None → keep existing).
    # This is critical after we made the list endpoint strip heavy fields — if
    # the frontend didn't explicitly reload them into the form, saving would
    # otherwise erase them from the DB.
    photos: Optional[List[str]] = None
    documents: Optional[List[dict]] = None
    asset_ids: Optional[List[str]] = []
    # === Satuan Kerja ===
    kode_satker: str = ""
    nama_satker: str = ""
    # Kode satker LENGKAP ±20 digit versi SIMAN V2 (AMAN memakai 6 digit) —
    # dipakai validasi satker saat impor/sinkron SIMAN agar aset kegiatan
    # ini terdeteksi tanpa peringatan "kode satker berbeda".
    kode_satker_lengkap: Optional[str] = ""
    # Konfirmasi pengguna atas KONFLIK konsistensi satker (kode↔nama):
    # True = input saat ini dijadikan kebenaran — rename nama / ganti kode
    # diterapkan serentak ke semua kegiatan terkait + Master Satker.
    # TIDAK ikut disimpan ke dokumen (di-pop sebelum insert/update).
    perbarui_satker: Optional[bool] = False
    eselon1: Optional[List[dict]] = []  # [{nama: str, eselon2: [str]}]
    # Lingkup unit organisasi kegiatan ini — daftar id pada master `unit_kerja`,
    # tingkat berapa pun (Eselon I–V). Menggantikan peran `eselon1` di atas
    # yang hanya teks bebas dua tingkat: id merujuk unit yang NYATA, dan satu
    # unit sudah mencakup seluruh keturunannya, sehingga lingkup sedalam apa
    # pun cukup ditulis sekali. Kosong = seluruh satker (lihat
    # `organisasi_utils.dalam_lingkup`), dan kegiatan lama yang belum dipetakan
    # tetap jatuh ke pencocokan teks `eselon1`-nya.
    lingkup_unit: Optional[List[str]] = []
    # === Tim Inventarisasi (Internal) ===
    tim_inti: Optional[List[dict]] = []  # [{nama, jabatan, nip, unit, is_ketua: bool}]
    tim_pembantu: Optional[List[dict]] = []  # [{nama, jabatan, nip, unit, is_ketua: bool}]
    # === Tim Eksternal ===
    tim_peneliti: Optional[List[dict]] = []  # [{nama, jabatan, nip}]
    tim_pendukung: Optional[List[dict]] = []  # [{nama, jabatan, nip, dari_pihak}]
    kasatker_nama: Optional[str] = ""
    kasatker_nip: Optional[str] = ""
    kasatker_jabatan: Optional[str] = ""
    alamat_satker: Optional[str] = ""
    nomor_berita_acara: Optional[str] = ""
    tanggal_berita_acara: Optional[str] = ""
    kesimpulan: Optional[str] = ""

class InventoryActivityResponse(BaseModel):
    id: str
    nomor_surat: str
    tanggal_surat: Optional[str] = ""
    nama_kegiatan: str
    deskripsi: Optional[str] = ""
    tanggal_mulai: Optional[str] = ""
    tanggal_selesai: Optional[str] = ""
    penanggung_jawab: Optional[str] = ""
    penanggung_jawab_jabatan: Optional[str] = ""
    penanggung_jawab_nip: Optional[str] = ""
    photos: Optional[List[str]] = []
    photo_thumbnails: Optional[List[str]] = []
    documents: Optional[List[dict]] = []
    asset_ids: Optional[List[str]] = []
    total_assets: int = 0
    total_value: Union[float, str] = 0
    total_value_exact: str = "0"
    summary: Optional[dict] = {}
    # === Satuan Kerja ===
    kode_satker: Optional[str] = ""
    nama_satker: Optional[str] = ""
    kode_satker_lengkap: Optional[str] = ""
    eselon1: Optional[List[dict]] = []  # [{nama: str, eselon2: [str]}]
    lingkup_unit: Optional[List[str]] = []
    # === Tim Inventarisasi (Internal) ===
    tim_inti: Optional[List[dict]] = []
    tim_pembantu: Optional[List[dict]] = []
    # === Tim Eksternal ===
    tim_peneliti: Optional[List[dict]] = []
    tim_pendukung: Optional[List[dict]] = []
    kasatker_nama: Optional[str] = ""
    kasatker_nip: Optional[str] = ""
    kasatker_jabatan: Optional[str] = ""
    alamat_satker: Optional[str] = ""
    nomor_berita_acara: Optional[str] = ""
    tanggal_berita_acara: Optional[str] = ""
    kesimpulan: Optional[str] = ""
    created_at: str

@activities_router.get("/inventory-activities")
async def get_inventory_activities(_user: dict = Depends(require_user)):
    """Get all inventory activities with dynamic asset counts
    
    OPTIMIZED: Uses single aggregation query instead of N+1 queries.
    Photos/documents themselves are stripped from the list (heavy base64);
    only their counts are exposed so the UI can show "X/10 Foto" buttons
    without downloading the actual bytes until the user opens the detail.
    """
    start = time.time()

    # Use an aggregation so we can compute $size of photos/documents server-side
    # without materializing them into the response.
    # ISOLASI SATKER (M-SCOPE): user ber-kode_satker hanya melihat kegiatan
    # satkernya; user lintas-satker (kode kosong) melihat semua.
    _kode = kode_satker_user(_user)
    activities = await db.inventory_activities.aggregate(
        ([{"$match": {"kode_satker": _kode}}] if _kode else []) + [
        {"$sort": {"created_at": -1}},
        {"$limit": 100},
        {"$addFields": {
            "photos_count": {"$size": {"$ifNull": ["$photos", []]}},
            "documents_count": {"$size": {"$ifNull": ["$documents", []]}},
        }},
        {"$project": {
            "_id": 0,
            # Heavy base64 fields stripped
            "photos": 0, "photo_thumbnails": 0, "documents": 0,
        }},
    ]).to_list(100)
    step1_time = time.time() - start

    if not activities:
        return []

    # Backfill malas nomor tiket: hanya menyentuh DB untuk kegiatan lama yang
    # belum punya ticket_number (startup backfill sudah menangani mayoritas).
    for act in activities:
        if not act.get("ticket_number"):
            await ensure_ticket_number(act)

    activity_ids = [act.get("id") for act in activities if act.get("id")]

    # Jumlah & nilai aset per kegiatan = agregasi atas SELURUH aset kegiatan
    # yang tampil (hingga 100). Hanya ringkasan angka yang di-cache — daftar
    # kegiatannya tetap dibaca segar, jadi kegiatan baru langsung muncul.
    # Kunci memuat himpunan id kegiatan; setiap tulis aset membersihkan
    # namespace ini (`invalidate_asset_cache`).
    cache_key = "ringkas|" + kunci_cache_dari_kueri(_user, {"ids": tuple(sorted(activity_ids))})
    stats_map = await cache_get("kegiatan", cache_key)
    if stats_map is None:
        stats_pipeline = [
            {"$match": {"activity_id": {"$in": activity_ids}}},
            {"$group": {
                "_id": "$activity_id",
                "count": {"$sum": 1},
                "total_value": {"$sum": ekspresi_harga()}
            }}
        ]
        all_stats = await db.assets.aggregate(stats_pipeline).to_list(None)
        # Nilai turunan siap-JSON (Redis menyimpan JSON; Decimal128 mentah
        # akan berubah jadi teks dan merusak format angka).
        stats_map = {s["_id"]: {"count": s.get("count", 0),
                                "total_value": harga_json(s.get("total_value", 0)),
                                "total_value_exact": harga_teks_eksak(s.get("total_value", 0))}
                     for s in all_stats}
        await cache_set("kegiatan", cache_key, stats_map)
    step2_time = time.time() - start - step1_time

    for act in activities:
        act_stats = stats_map.get(act.get("id")) or {}
        act["total_assets"] = act_stats.get("count", 0)
        act["total_value"] = act_stats.get("total_value", harga_json(0))
        act["total_value_exact"] = act_stats.get("total_value_exact", harga_teks_eksak(0))
    
    total_time = time.time() - start
    logger.info(f"get_inventory_activities: fetch={step1_time:.3f}s, aggregate={step2_time:.3f}s, total={total_time:.3f}s")
    
    return activities

@activities_router.get("/satker-list")
async def get_satker_list(_user: dict = Depends(require_user)):
    """Get unique satker pairs (kode_satker + nama_satker) for filter tabs"""
    _kode = kode_satker_user(_user)
    pipeline = [
        {"$match": ({"kode_satker": _kode} if _kode
                    else {"kode_satker": {"$exists": True, "$ne": ""}})},
        {"$group": {
            "_id": "$kode_satker",
            "nama_satker": {"$first": "$nama_satker"},
            "count": {"$sum": 1}
        }},
        {"$sort": {"_id": 1}},
        {"$project": {"_id": 0, "kode_satker": "$_id", "nama_satker": 1, "count": 1}}
    ]
    result = await db.inventory_activities.aggregate(pipeline).to_list(100)
    return result

async def _cek_atau_perbarui_satker(activity, exclude_id=None, user=None):
    """Konsistensi kode ↔ nama satker antar kegiatan.

    Tanpa konfirmasi (perbarui_satker=False): konflik → 409 ber-detail
    TERSTRUKTUR {konflik_satker, jenis, pesan} agar UI bisa menawarkan
    tombol "perbarui dengan input saat ini".
    Dengan konfirmasi (perbarui_satker=True): input saat ini dijadikan
    kebenaran —
    - RENAME NAMA (kode sama): semua kegiatan ber-kode itu + Master Satker
      + riwayat pengesahan (tampilan kartu) diganti nama barunya.
    - GANTI KODE (nama sama): semua kegiatan + Master Satker (re-key) +
      users terikat + SEMUA koleksi ber-stempel kode dimigrasi serentak
      (satker_referensi) — tanpa ini user terkunci dari datanya dan
      dokumen modul yatim di kode lama.
    Aset TIDAK disentuh: relasinya via activity_id (scoping saat query).

    BATAS WEWENANG (REVIEW-9 R11). Kedua jalur konfirmasi menulis MASSAL ke
    dokumen milik kode satker LAIN, dan jalur "ganti kode" bahkan memindahkan
    seluruh koleksi ber-stempel — termasuk `users`. Tanpa gerbang, user satker
    A cukup membuat kegiatan ber-NAMA satker B dengan kodenya sendiri lalu
    menyetel `perbarui_satker=True`: seluruh data DAN akun satker B berpindah
    menjadi milik A (pengambilalihan penuh). Karena itu migrasi lintas-kode
    hanya boleh dijalankan super-admin pusat.
    """
    from auth_utils import is_super_admin

    def _pastikan_boleh_migrasi(kode_lain: str, jenis: str):
        """Migrasi yang menyentuh kode satker SELAIN milik pemanggil = khusus
        super-admin. Pemanggil lintas-satker (kode kosong) tetap boleh."""
        if is_super_admin(user or {}):
            return
        milik = kode_satker_user(user)
        if not milik or str(kode_lain or "").strip() != milik:
            raise HTTPException(
                status_code=403,
                detail=(f"Perubahan {jenis} ini menyentuh data satker "
                        f"{kode_lain} — hanya super-admin pusat yang dapat "
                        "menjalankan migrasi lintas satker"))

    kode = activity.kode_satker.strip()
    nama = activity.nama_satker.strip()
    # Master juga harus diperiksa untuk satker dengan SATU kegiatan. Mengecualikan
    # kegiatan yang diedit dulu membuat perubahan identitasnya tidak tersinkron.
    ex_kode = (await db.satker.find_one(
        {"kode_satker": kode}, {"_id": 0, "nama_satker": 1})
        or await db.inventory_activities.find_one(
            {"kode_satker": kode}, {"_id": 0, "nama_satker": 1}))
    asal = (await db.inventory_activities.find_one({"id": exclude_id}, {"_id": 0})
            if exclude_id else None)
    if asal and asal.get("kode_satker") and asal.get("kode_satker") != kode and ex_kode:
        raise HTTPException(409, "Kode tujuan sudah dipakai satker lain. Penggabungan satker tidak dapat dilakukan lewat edit kegiatan.")
    ex_nama = (await db.satker.find_one(
        {"nama_satker": nama, "kode_satker": {"$nin": [kode, "", None]}},
        {"_id": 0, "kode_satker": 1})
        or await db.inventory_activities.find_one(
            {"nama_satker": nama, "kode_satker": {"$nin": [kode, "", None]}},
            {"_id": 0, "kode_satker": 1}))
    # Saat kode DAN nama berubah ke identitas baru, rujuk identitas kegiatan
    # lama; jangan meninggalkan seluruh referensi satkernya di kode lama.
    if not ex_nama and not ex_kode and exclude_id:
        lama = asal
        if lama and lama.get("kode_satker") and lama.get("kode_satker") != kode:
            ex_nama = lama
    if ex_nama:
        if ex_kode:
            raise HTTPException(409, "Kode tujuan sudah dipakai satker lain. Penggabungan satker tidak dapat dilakukan lewat edit kegiatan.")
        if not activity.perbarui_satker:
            raise HTTPException(status_code=409, detail={
                "konflik_satker": True, "jenis": "kode",
                "pesan": (f"Nama Satker '{nama}' sudah terdaftar dengan kode "
                          f"'{ex_nama['kode_satker']}'.")})
        kode_lama = ex_nama["kode_satker"]
        _pastikan_boleh_migrasi(kode_lama, "kode satker")
        from satker_referensi import ganti_kode_satker
        rincian = await ganti_kode_satker(db, kode_lama, kode, nama)
        logger.warning(
            f"GANTI KODE SATKER '{nama}': {kode_lama} → {kode} "
            f"(konfirmasi pengguna; migrasi: {rincian or 'tidak ada dokumen lain'})")
    elif ex_kode and ex_kode.get("nama_satker", "") != nama:
        if not activity.perbarui_satker:
            raise HTTPException(status_code=409, detail={
                "konflik_satker": True, "jenis": "nama",
                "pesan": (f"Kode Satker '{kode}' sudah terdaftar dengan nama "
                          f"'{ex_kode['nama_satker']}'.")})
        _pastikan_boleh_migrasi(kode, "nama satker")
        await db.inventory_activities.update_many(
            {"kode_satker": kode}, {"$set": {"nama_satker": nama}})
        await db.satker.update_one(
            {"kode_satker": kode}, {"$set": {"nama_satker": nama}})
        await db.inventory_history.update_many(
            {"kode_satker": kode}, {"$set": {"nama_satker": nama}})


async def _kode_lengkap_master(kode_satker: str) -> str:
    """Kode satker LENGKAP (±20 digit SIMAN V2) dari master satker, "" bila belum ada."""
    if not (kode_satker or "").strip():
        return ""
    m = await db.satker.find_one(
        {"kode_satker": kode_satker.strip()}, {"_id": 0, "kode_satker_lengkap": 1})
    return str((m or {}).get("kode_satker_lengkap") or "").strip()


async def _sinkron_kode_satker_lengkap(payload: dict):
    """Dua arah kegiatan ↔ master satker untuk kode_satker_lengkap:
    kosong di kegiatan → isi dari master; terisi di kegiatan → backfill
    master satker yang belum punya (best-effort, tidak menimpa yang ada)."""
    ksl = str(payload.get("kode_satker_lengkap") or "").strip()
    payload["kode_satker_lengkap"] = ksl
    kode = str(payload.get("kode_satker") or "").strip()
    if not kode:
        return
    try:
        if ksl:
            await db.satker.update_one(
                {"kode_satker": kode,
                 "$or": [{"kode_satker_lengkap": {"$exists": False}},
                         {"kode_satker_lengkap": ""}]},
                {"$set": {"kode_satker_lengkap": ksl}})
        else:
            payload["kode_satker_lengkap"] = await _kode_lengkap_master(kode)
    except Exception:
        logger.warning("Sinkron kode_satker_lengkap kegiatan↔master gagal (non-fatal)", exc_info=True)


_PROJ_LOOKUP = {"_id": 0, "kode_satker": 1, "nama_satker": 1, "eselon1": 1,
                "kode_satker_lengkap": 1}


async def _hasil_lookup(doc: dict) -> dict:
    kode = doc.get("kode_satker", "")
    # Master menyimpan eselon rata; form kegiatan membutuhkan bentuk bersarang.
    # Jangan kehilangan anak eselon hanya karena nama kini dibaca dari master.
    kegiatan = await db.inventory_activities.find_one({"kode_satker": kode}, {"_id": 0, "eselon1": 1})
    eselon = (kegiatan or {}).get("eselon1") or doc.get("eselon1") or []
    eselon = [{"nama": e, "eselon2": []} if isinstance(e, str) else e
              for e in eselon if isinstance(e, (str, dict))]
    # Tingkat satkernya SELALU dari master satker, tak pernah dari `doc`:
    # `doc` bisa jadi dokumen kegiatan, dan kegiatan tak menyimpan tingkat itu
    # — membacanya dari sana akan mengembalikan Eselon I untuk setiap satker
    # yang sudah punya kegiatan, yaitu justru yang datanya paling banyak.
    return {"kode_satker": kode,
            "nama_satker": doc.get("nama_satker", ""),
            "eselon1": eselon,
            "eselon_satker": await eselon_satker(kode),
            "kode_satker_lengkap": doc.get("kode_satker_lengkap")
            or await _kode_lengkap_master(kode)}


@activities_router.get("/satker-lookup")
async def satker_lookup(kode: str = "", nama: str = "", _user: dict = Depends(require_user)):
    """Lookup satker by kode or nama for auto-fill consistency (includes eselon1).

    Identitas master didahulukan; struktur eselon kegiatan tetap dipertahankan.
    Satker era lama yang belum terdaftar jatuh ke referensi kegiatan.
    """
    if kode:
        doc = (await db.satker.find_one({"kode_satker": kode.strip()}, _PROJ_LOOKUP)
               or await db.inventory_activities.find_one({"kode_satker": kode.strip()}, _PROJ_LOOKUP))
        if doc:
            return await _hasil_lookup(doc)
    if nama:
        # re.escape the user input so an exact (anchored) case-insensitive match
        # can't be abused for ReDoS or blow up on invalid regex metacharacters.
        q_nama = {"nama_satker": {"$regex": f"^{re.escape(nama)}$", "$options": "i"}}
        doc = (await db.satker.find_one(q_nama, _PROJ_LOOKUP)
               or await db.inventory_activities.find_one(q_nama, _PROJ_LOOKUP))
        if doc:
            return await _hasil_lookup(doc)
    return None

async def _validasi_lingkup_unit(activity, _user) -> None:
    """Pastikan tiap id lingkup benar-benar ada di master unit satker ini.

    Id yang tak dikenal TIDAK didiamkan. Lingkup adalah penyaring: id mati
    tidak menyaring apa pun, sehingga kegiatan yang dimaksudkan terbatas pada
    satu Biro justru menampilkan seluruh satker — melebar diam-diam, ke arah
    yang paling tak diinginkan, tanpa satu pun tanda pada laporannya.

    Id milik satker LAIN ditolak dengan alasan yang sama seperti id yang tak
    ada: dari sisi satker ini, keduanya sama-sama bukan unitnya.
    """
    ids = [str(i).strip() for i in (activity.lingkup_unit or []) if str(i).strip()]
    if not ids:
        activity.lingkup_unit = []
        return
    ada = await db.unit_kerja.find(
        scope_query_field_satker(_user, {"id": {"$in": ids}}),
        {"_id": 0, "id": 1}).to_list(len(ids))
    dikenal = {u["id"] for u in ada}
    hilang = [i for i in ids if i not in dikenal]
    if hilang:
        raise HTTPException(
            status_code=400,
            detail=(f"{len(hilang)} unit lingkup tidak dikenal di master unit "
                    f"satker ini — perbarui pilihannya di Kelola Unit"))
    # Duplikat dibuang, urutan pilihan dipertahankan.
    terlihat, unik = set(), []
    for i in ids:
        if i not in terlihat:
            terlihat.add(i)
            unik.append(i)
    activity.lingkup_unit = unik


@activities_router.post("/inventory-activities")
async def create_inventory_activity(activity: InventoryActivityCreate, _user: dict = Depends(require_writer)):
    """Create a new inventory activity"""
    # ISOLASI SATKER: user terikat satker hanya boleh membuat kegiatan untuk
    # satkernya sendiri. Bila kode kegiatan KOSONG, ambil dari satker user
    # (termasuk "Satker Aktif" super-admin) agar tak perlu diketik ulang. WAJIB
    # dilakukan SEBELUM validasi "kode wajib" di bawah — bila ditaruh sesudah,
    # 400 memicu lebih dulu dan auto-isi jadi kode mati (temuan tinjauan).
    activity.kode_satker = activity.kode_satker.strip()
    activity.nama_satker = activity.nama_satker.strip()
    _kode_user = kode_satker_user(_user)
    if _kode_user and not activity.kode_satker.strip():
        activity.kode_satker = _kode_user

    # Validate required satker fields
    if not activity.kode_satker.strip():
        raise HTTPException(status_code=400, detail="Kode Satker wajib diisi")
    if not activity.nama_satker.strip():
        raise HTTPException(status_code=400, detail="Nama Satker wajib diisi")
    from routes.satker import _valid_kode
    _valid_kode(activity.kode_satker)
    await _validasi_lingkup_unit(activity, _user)

    if _kode_user and activity.kode_satker.strip() != _kode_user:
        # Pesan sadar-konteks: super-admin yang sedang bertindak sebagai satu
        # satker BUKAN "terikat" — beri tahu ia harus memakai satker aktifnya.
        _pesan = (f"Anda sedang bertindak sebagai satker {_kode_user} — kegiatan "
                  "harus untuk satker itu (atau beralih ke 'Semua Satker')."
                  if _user.get("_satker_aktif")
                  else f"Akun Anda terikat satker {_kode_user} — tidak dapat "
                       "membuat kegiatan satker lain.")
        raise HTTPException(status_code=403, detail=_pesan)

    # Enforce max file counts
    if activity.photos is not None and len(activity.photos) > MAX_ACTIVITY_PHOTOS:
        raise HTTPException(status_code=400, detail=f"Maksimal {MAX_ACTIVITY_PHOTOS} foto kegiatan")
    if activity.documents is not None and len(activity.documents) > MAX_ACTIVITY_DOCUMENTS:
        raise HTTPException(status_code=400, detail=f"Maksimal {MAX_ACTIVITY_DOCUMENTS} dokumen kegiatan")
    
    # Konsistensi kode ↔ nama satker: konflik → 409 terstruktur (UI
    # menawarkan konfirmasi); perbarui_satker=True → rename/ganti kode
    # diterapkan serentak ke kegiatan lain + Master Satker lalu lolos.

    # Validate unique nomor_surat
    # Keunikan nomor surat PER SATKER (REVIEW-9 R15). Nomor surat diterbitkan
    # tiap satker sendiri, jadi cek global membuat satker B ditolak hanya karena
    # satker A memakai nomor yang sama — sekaligus jadi oracle keberadaan surat
    # satker lain. Dokumen era-lama tanpa stempel tetap ikut dicek (konvensi).
    existing = await db.inventory_activities.find_one(
        scope_query_field_satker(_user, {"nomor_surat": activity.nomor_surat}))
    if existing:
        raise HTTPException(status_code=400, detail=f"Nomor '{activity.nomor_surat}' sudah digunakan sebelumnya")
    
    activity_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc).isoformat()
    
    # Calculate summary from linked assets
    total_value = 0
    condition_summary = {}
    status_summary = {}
    category_summary = {}
    
    asset_ids_sah = list(activity.asset_ids or [])
    if activity.asset_ids:
        # Scope satker (REVIEW-9 R15): asset_ids datang dari KLIEN, jadi tanpa
        # scoping user satker A bisa menyodorkan id aset satker B dan membaca
        # nilai/kondisi/kategori mereka lewat ringkasan yang dikembalikan.
        assets = await db.assets.find(
            await scope_query_aset(_user, {"id": {"$in": activity.asset_ids}}),
            {"_id": 0, "id": 1, "purchase_price": 1, "condition": 1,
             "status": 1, "category": 1}
        ).to_list(None)
        # Hanya id yang lolos scope yang disimpan & dihitung (R15b) — kalau
        # tidak, header "total_assets" memakai daftar mentah klien dan tak
        # cocok dengan ringkasan di bawahnya.
        asset_ids_sah = [a["id"] for a in assets if a.get("id")]
        
        total_value = jumlah_harga_eksak(a.get("purchase_price") for a in assets)
        for a in assets:
            cond = a.get('condition', 'Tidak Diketahui')
            stat = a.get('status', 'Tidak Diketahui')
            cat = a.get('category', 'Lainnya')
            condition_summary[cond] = condition_summary.get(cond, 0) + 1
            status_summary[stat] = status_summary.get(stat, 0) + 1
            category_summary[cat] = category_summary.get(cat, 0) + 1
    
    summary = {
        "condition": condition_summary,
        "status": status_summary,
        "category": category_summary
    }
    
    # Process photos: compress + generate thumbnails
    photos_to_store = activity.photos or []
    photo_thumbnails = []
    if photos_to_store:
        logger.info(f"Processing {len(photos_to_store)} activity photos...")
        photos_to_store, photo_thumbnails = await process_activity_photos(photos_to_store)

    # Process documents: compress PDFs (iLoveAPI → WhipDoc) and store in GridFS
    documents_to_store = []
    if activity.documents:
        logger.info(f"Processing {len(activity.documents)} activity documents...")
        documents_to_store = await process_activity_documents(activity.documents)

    payload = activity.model_dump()
    payload.pop("perbarui_satker", None)  # flag konfirmasi — bukan data kegiatan
    # Replace user-supplied raw payload with our processed/persisted versions
    payload["photos"] = photos_to_store
    payload["documents"] = documents_to_store
    # Kode satker lengkap (±20 digit SIMAN V2): isi dari master bila kosong /
    # backfill master bila terisi — dipakai validasi satker impor SIMAN.
    await _sinkron_kode_satker_lengkap(payload)

    doc = {
        "id": activity_id,
        **payload,
        "photo_thumbnails": photo_thumbnails,
        # Dihitung dari aset yang BENAR-BENAR masuk ringkasan (REVIEW-9 R15b):
        # `asset_ids` datang dari klien dan kini di-scope satker, jadi memakai
        # panjang daftar mentah membuat header ("10 aset") tak cocok dengan
        # rekap di bawahnya (4 aset).
        "total_assets": len(asset_ids_sah),
        "total_value": harga_json(total_value),
        "total_value_exact": harga_teks_eksak(total_value),
        "summary": summary,
        # Nomor tiket: berurutan per tahun, atomik via counters (pengesahan.py)
        "ticket_number": await next_ticket_number(
            kode_satker=activity.kode_satker.strip()),
        "status_pengesahan": "draft",
        "created_at": now
    }
    
    await _cek_atau_perbarui_satker(activity, user=_user)
    await db.inventory_activities.insert_one(doc)
    logger.info(f"Inventory activity created: {activity.nomor_surat}")

    await _daftarkan_satker_kegiatan(activity)

    # Return the created document without MongoDB ObjectId
    created_doc = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    return _strip_doc_payload(created_doc)


async def _daftarkan_satker_kegiatan(activity):
    """CREATE dan EDIT sama-sama mendaftarkan satker baru, tanpa menimpa kop.

    Data lama yang belum terdaftar tetap dikenali pemilih/ikatan akun melalui
    referensi kegiatan; kegagalan registrasi tidak memperluas scope request.
    """
    now = datetime.now(timezone.utc).isoformat()
    try:
        await db.satker.update_one(
            {"kode_satker": activity.kode_satker.strip()},
            {"$setOnInsert": {
                "id": str(uuid.uuid4()),
                "kode_satker": activity.kode_satker.strip(),
                "nama_satker": activity.nama_satker.strip(),
                "kode_satker_lengkap": str(activity.kode_satker_lengkap or "").strip(),
                "nama_unit_organisasi": "", "nama_sub_unit": "",
                "alamat": str(activity.alamat_satker or "").strip()
                if hasattr(activity, "alamat_satker") else "",
                "tempat_laporan": "", "tembusan_laporan": "",
                "telepon": "", "email": "",
                # Satu bentuk saja yang disimpan — lihat
                # `organisasi_utils.normalkan_eselon_teks`.
                "eselon1": org.normalkan_eselon_teks(
                    getattr(activity, "eselon1", None)),
                "aktif": True, "created_at": now, "updated_at": now,
                "updated_by": "auto-kegiatan",
            }},
            upsert=True)
    except Exception:
        logger.warning("Auto-registrasi master satker gagal (non-fatal)", exc_info=True)

def _strip_doc_payload(activity: Optional[dict]) -> Optional[dict]:
    """Strip raw `data` base64 from any documents (including legacy inline ones)
    so the response stays small. The frontend reads `gridfs_id` (or for legacy
    inline docs, calls `/inventory-activities/{id}/documents/{idx}`) to fetch
    the bytes on demand.

    Idempotent + safe: tolerates malformed list entries by skipping them
    with a warning log.
    """
    if not activity:
        return activity
    if "total_value" in activity:
        value = harga_desimal(activity.get("total_value_exact", activity["total_value"]))
        activity["total_value"] = harga_json(value)
        activity["total_value_exact"] = harga_teks_eksak(value)
    docs = activity.get("documents") or []
    cleaned = []
    for i, d in enumerate(docs):
        if not isinstance(d, dict):
            logger.warning(f"Activity {activity.get('id')} doc[{i}] is not a dict — skipping")
            continue
        if d.get("gridfs_id"):
            cleaned.append({
                "name": d.get("name", ""),
                "gridfs_id": d["gridfs_id"],
                "size": d.get("size", 0),
                "compression_method": d.get("compression_method", "none"),
            })
        elif d.get("data"):
            # Legacy inline document — return a *metadata stub* (no raw base64)
            # so the UI shows a "Lihat" button which fetches via the streaming
            # endpoint. Never leak base64 in list/get responses.
            cleaned.append({
                "name": d.get("name", "document.pdf"),
                "size": 0,
                "compression_method": "legacy-inline",
            })
    activity["documents"] = cleaned
    return activity

@activities_router.get("/inventory-activities/{activity_id}")
async def get_inventory_activity(activity_id: str, _user: dict = Depends(require_user)):
    """Get a single inventory activity (documents stripped of raw bytes)."""
    activity = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan(_user, activity)
    activity = await ensure_ticket_number(activity)
    return _strip_doc_payload(activity)


@activities_router.get("/inventory-activities/{activity_id}/documents/{idx}")
async def get_inventory_activity_document(
    activity_id: str,
    idx: int,
    _user: dict = Depends(require_user),
):
    """Stream a single document by index from GridFS (or inline-base64 legacy).

    Frontend calls this to view/download a PDF on demand instead of inlining
    the bytes inside the activity JSON.

    SECURITY: Requires authenticated user. Previously this endpoint was public
    and could be enumerated to leak BAST/contract PDFs (with PII like nomor
    perkara and pihak bersengketa).
    """
    activity = await db.inventory_activities.find_one(
        {"id": activity_id}, {"_id": 0, "documents": 1, "kode_satker": 1}
    )
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    # Isolasi satker (REVIEW-9 R8): tanpa guard ini user satker lain dapat
    # men-stream PDF BAST/kontrak (ber-PII) kegiatan mana pun via id + idx.
    await pastikan_akses_kegiatan(_user, activity)
    docs = activity.get("documents") or []
    if idx < 0 or idx >= len(docs):
        raise HTTPException(status_code=404, detail="Dokumen tidak ditemukan")

    doc = docs[idx]
    name = (doc.get("name") if isinstance(doc, dict) else None) or "document.pdf"

    # Prefer GridFS
    gid = doc.get("gridfs_id") if isinstance(doc, dict) else None
    if gid:
        pdf_bytes = await get_document_from_gridfs(gid)
        if not pdf_bytes:
            raise HTTPException(status_code=404, detail="File dokumen tidak tersedia")
        return StreamingResponse(
            io.BytesIO(pdf_bytes),
            media_type="application/pdf",
            headers={"Content-Disposition": f'inline; filename="{name}"'},
        )

    # Legacy inline base64 fallback
    raw = doc.get("data") if isinstance(doc, dict) else None
    if raw:
        pdf_bytes, _ = await _decode_doc_data_url(raw)
        if pdf_bytes:
            return StreamingResponse(
                io.BytesIO(pdf_bytes),
                media_type="application/pdf",
                headers={"Content-Disposition": f'inline; filename="{name}"'},
            )

    raise HTTPException(status_code=404, detail="Konten dokumen tidak ditemukan")

@activities_router.put("/inventory-activities/{activity_id}")
async def update_inventory_activity(activity_id: str, activity: InventoryActivityCreate,
                                    _user: dict = Depends(require_writer)):
    """Update an existing inventory activity"""
    existing = await db.inventory_activities.find_one({"id": activity_id})
    if not existing:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan(_user, existing)

    activity.kode_satker = activity.kode_satker.strip()
    activity.nama_satker = activity.nama_satker.strip()

    # Validate required satker fields
    if not activity.kode_satker.strip():
        raise HTTPException(status_code=400, detail="Kode Satker wajib diisi")

    # ISOLASI SATKER: user terikat tidak boleh MEMINDAHKAN kegiatan ke
    # kode satker lain lewat PUT (guard existing saja tidak cukup).
    _kode_user = kode_satker_user(_user)
    if _kode_user and activity.kode_satker.strip() != _kode_user:
        raise HTTPException(
            status_code=403,
            detail=f"Akun Anda terikat satker {_kode_user} — tidak dapat memindahkan kegiatan ke satker lain")
    if not activity.nama_satker.strip():
        raise HTTPException(status_code=400, detail="Nama Satker wajib diisi")
    from routes.satker import _valid_kode
    _valid_kode(activity.kode_satker)
    await _validasi_lingkup_unit(activity, _user)

    # Enforce max file counts (only when the fields are actually being updated)
    if activity.photos is not None and len(activity.photos) > MAX_ACTIVITY_PHOTOS:
        raise HTTPException(status_code=400, detail=f"Maksimal {MAX_ACTIVITY_PHOTOS} foto kegiatan")
    if activity.documents is not None and len(activity.documents) > MAX_ACTIVITY_DOCUMENTS:
        raise HTTPException(status_code=400, detail=f"Maksimal {MAX_ACTIVITY_DOCUMENTS} dokumen kegiatan")

    # Konsistensi kode ↔ nama satker (kecualikan diri sendiri): konflik →
    # 409 terstruktur; perbarui_satker=True → rename/ganti kode serentak.
    
    # Check unique nomor_surat (exclude self)
    if activity.nomor_surat != existing.get("nomor_surat"):
        dup = await db.inventory_activities.find_one({
            **scope_query_field_satker(_user, {
                "nomor_surat": activity.nomor_surat}),
            "id": {"$ne": activity_id}
        })
        if dup:
            raise HTTPException(status_code=400, detail=f"Nomor '{activity.nomor_surat}' sudah digunakan sebelumnya")
    
    update_data = activity.model_dump()
    update_data.pop("perbarui_satker", None)  # flag konfirmasi — bukan data kegiatan
    update_data["created_at"] = existing.get("created_at")
    # Kode satker lengkap (±20 digit SIMAN V2): isi dari master bila kosong /
    # backfill master bila terisi.
    await _sinkron_kode_satker_lengkap(update_data)

    # ── Lazy-load friendly semantics ───────────────────────────────────────
    # When the frontend opens the edit form, it no longer eagerly loads photos
    # & documents (they can each be multi-MB base64). If the user saves the
    # form WITHOUT clicking the "Lihat & Kelola" button to fetch them, the
    # request omits those fields → Pydantic gives us None. In that case we
    # MUST NOT touch the existing DB values. An explicit `[]` still means
    # "wipe all" so the user can still clear everything intentionally.
    if activity.photos is None:
        # Keep existing photos + thumbnails untouched
        update_data.pop("photos", None)
        update_data.pop("photo_thumbnails", None)
    else:
        # Process photos: compress new ones, keep already-compressed
        new_photos = activity.photos
        old_photos = existing.get("photos", [])
        old_thumbnails = existing.get("photo_thumbnails", [])

        photos_to_process = []
        kept_photos = []
        kept_thumbnails = []

        for photo in new_photos:
            if photo in old_photos:
                idx = old_photos.index(photo)
                kept_photos.append(photo)
                if idx < len(old_thumbnails):
                    kept_thumbnails.append(old_thumbnails[idx])
                else:
                    kept_thumbnails.append(
                        await asyncio.to_thread(generate_thumbnail, photo, 200))
            else:
                photos_to_process.append(photo)

        if photos_to_process:
            logger.info(f"Processing {len(photos_to_process)} new activity photos...")
            compressed_new, thumbs_new = await process_activity_photos(photos_to_process)
            kept_photos.extend(compressed_new)
            kept_thumbnails.extend(thumbs_new)

        update_data["photos"] = kept_photos
        update_data["photo_thumbnails"] = kept_thumbnails

    if activity.documents is None:
        # Keep existing documents (already in GridFS) untouched
        update_data.pop("documents", None)
        deferred_doc_deletes = []
    else:
        # User explicitly sent the documents array. Diff against existing docs:
        #   - kept docs (with `gridfs_id` matching an existing one) → reuse as-is
        #   - new docs (with `data` base64) → compress + push to GridFS
        #   - removed docs → marked for deletion AFTER successful DB write
        #     (deleting before DB commit risks orphan reference if commit fails)
        old_docs = existing.get("documents") or []
        old_by_id = {d["gridfs_id"]: d for d in old_docs if isinstance(d, dict) and d.get("gridfs_id")}

        processed = await process_activity_documents(activity.documents, existing_docs=old_docs)

        # Identify GridFS IDs no longer referenced — defer actual deletion
        kept_ids = {d["gridfs_id"] for d in processed if isinstance(d, dict) and d.get("gridfs_id")}
        deferred_doc_deletes = [orphan_id for orphan_id in old_by_id if orphan_id not in kept_ids]

        update_data["documents"] = processed

    await _cek_atau_perbarui_satker(activity, exclude_id=activity_id, user=_user)
    await db.inventory_activities.update_one(
        {"id": activity_id},
        {"$set": update_data}
    )
    await _daftarkan_satker_kegiatan(activity)

    # Safe to delete orphan GridFS blobs only AFTER the DB write succeeded.
    # Failures here are non-fatal (we just have a temporary orphan blob, can
    # be cleaned up by a periodic GC job).
    for orphan_id in deferred_doc_deletes:
        await delete_document_from_gridfs(orphan_id)
        logger.info(f"Deleted orphan document GridFS blob: {orphan_id}")

    logger.info(f"Inventory activity updated: {activity.nomor_surat}")
    updated = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    return _strip_doc_payload(updated)

@activities_router.delete("/inventory-activities/{activity_id}")
async def delete_inventory_activity(activity_id: str, _admin: dict = Depends(require_admin)):
    """Delete an inventory activity and all its assets (admin only)"""
    _act_scope = await db.inventory_activities.find_one(
        {"id": activity_id}, {"_id": 0, "kode_satker": 1})
    if _act_scope:
        await pastikan_akses_kegiatan(_admin, _act_scope)
    # Kegiatan yang sudah disahkan terkunci — hapus kegiatan mengkaskade ke
    # semua asetnya, jadi wajib ditolak juga (konsisten dengan bulk-delete).
    sealed = await db.inventory_activities.find_one(
        {"id": activity_id, "status_pengesahan": "disahkan"}, {"_id": 0, "id": 1}
    )
    if sealed:
        raise HTTPException(status_code=423, detail="Kegiatan sudah disahkan dan terkunci")

    existing = await db.inventory_activities.find_one({"id": activity_id}, {"_id": 0})
    if not existing:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    pelaku = _admin.get("name") or _admin.get("username") or "admin"
    jumlah_aset = await db.assets.count_documents({"activity_id": activity_id})
    # Intent precedes every delete; children reconcile their durable receipts
    # and CAS individually before releasing any referenced media.
    await log_audit(
        "bulk_delete", activity_id, "", "", "", pelaku,
        detail=f"Permintaan hapus kegiatan beserta {jumlah_aset} aset", strict=True,
    )
    from asset_deletion import delete_activity_assets
    from shared_utils import invalidate_asset_cache
    assets = await delete_activity_assets(activity_id, db)
    invalidate_asset_cache()
    if assets["conflicts"] or await db.assets.count_documents({"activity_id": activity_id}):
        raise HTTPException(status_code=409, detail={
            "message": "Kegiatan dipertahankan karena sebagian aset berubah saat penghapusan. Muat ulang sebelum mencoba kembali.",
            **assets,
        })
    # Preserve newly replaced activity documents and a concurrent seal. A CAS
    # miss retains the parent and its documents, even if children were deleted.
    parent_filter = {"id": activity_id, "status_pengesahan": {"$ne": "disahkan"}}
    for key in ("updated_at", "documents"):
        parent_filter[key] = existing[key] if key in existing else {"$exists": False}
    result = await db.inventory_activities.delete_one(parent_filter)
    if not result.deleted_count:
        raise HTTPException(status_code=409, detail="Kegiatan berubah saat dihapus; muat ulang sebelum mencoba kembali.")
    for document in existing.get("documents", []) or []:
        gid = document.get("gridfs_id") if isinstance(document, dict) else None
        if gid:
            await delete_document_from_gridfs(gid)
    logger.info("Deleted activity %s and %s assets", activity_id, assets["deleted"])
    return {"message": f"Kegiatan berhasil dihapus beserta {assets['deleted']} data aset"}


@activities_router.get("/inventory-activities/{activity_id}/completion-status")
async def get_completion_status(activity_id: str, _user: dict = Depends(require_user)):
    """Validate whether an activity qualifies as 'Selesai'.

    Called ON-DEMAND when the user clicks the status ribbon on the activity
    card — NOT on every list render — because scanning every asset is
    relatively expensive compared to a lightweight date comparison.

    A kegiatan is `selesai` only if ALL of:
      1. tanggal_selesai has passed (date-based precondition);
      2. every linked asset has inventory_status != "Belum Diinventarisasi";
      3. every linked asset has at least one photo (inline or GridFS).

    Returns detail counts so the UI can surface WHY an activity is not yet
    complete (e.g. "2 aset belum diinventarisasi, 5 aset belum berfoto").
    """
    activity = await db.inventory_activities.find_one(
        {"id": activity_id},
        {"_id": 0, "tanggal_mulai": 1, "tanggal_selesai": 1, "kode_satker": 1}
    )
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan tidak ditemukan")
    await pastikan_akses_kegiatan(_user, activity)

    # Assets with inventory pending
    pending_filter = {
        "activity_id": activity_id,
        "$or": [
            {"inventory_status": {"$in": ["", "Belum Diinventarisasi", None]}},
            {"inventory_status": {"$exists": False}},
        ],
    }
    pending_count = await db.assets.count_documents(pending_filter)

    # Assets without any photo — check both legacy `photos` array and
    # GridFS-referenced `photo_gridfs_ids` so newer and older data both work.
    no_photo_filter = {
        "activity_id": activity_id,
        "$and": [
            {"$or": [{"photos": {"$exists": False}}, {"photos": {"$size": 0}}]},
            {"$or": [{"photo_gridfs_ids": {"$exists": False}}, {"photo_gridfs_ids": {"$size": 0}}]},
        ],
    }
    no_photo_count = await db.assets.count_documents(no_photo_filter)

    total_assets = await db.assets.count_documents({"activity_id": activity_id})

    from datetime import date
    today = date.today().isoformat()
    date_mulai = (activity.get("tanggal_mulai") or "").strip()
    date_selesai = (activity.get("tanggal_selesai") or "").strip()

    if not date_mulai:
        date_phase = "belum_dimulai"
    elif today < date_mulai:
        date_phase = "belum_dimulai"
    elif date_selesai and today > date_selesai:
        date_phase = "selesai_tanggal"
    else:
        date_phase = "berlangsung"

    all_inventoried = pending_count == 0 and total_assets > 0
    all_have_photos = no_photo_count == 0 and total_assets > 0

    if date_phase == "belum_dimulai":
        computed = "belum_dimulai"
    elif date_phase == "selesai_tanggal" and all_inventoried and all_have_photos:
        computed = "selesai"
    elif date_phase == "selesai_tanggal":
        computed = "belum_lengkap"
    else:
        computed = "berlangsung"

    return {
        "activity_id": activity_id,
        "date_phase": date_phase,
        "computed_status": computed,
        "total_assets": total_assets,
        "pending_inventory_count": pending_count,
        "no_photo_count": no_photo_count,
        "all_inventoried": all_inventoried,
        "all_have_photos": all_have_photos,
    }


