# ============================================================================
# BACKEND SERVER - MODULAR ENTRY POINT
# ============================================================================
# Framework: FastAPI
# Database: MongoDB (Motor)
# Features: JWT Auth, CRUD Assets, Categories, Export (CSV/PDF/Excel), Import
# Optimizations: GZip, Connection Pooling, Indexing, Caching, Pagination
# ============================================================================

from pillow_guard import block_image_math

block_image_math()

import os
import logging
from pathlib import Path
from dotenv import load_dotenv

from fastapi import FastAPI, APIRouter, Depends
from fastapi.responses import JSONResponse
from fastapi.middleware.gzip import GZipMiddleware
from starlette.middleware.cors import CORSMiddleware
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

# Load environment
ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

# Shared modules
from db import db, client
from shared_utils import limiter
from release_info import RELEASE_SHA

# Logging terstruktur + korelasi request-id (observability) — ganti basicConfig.
# Format & level dari env (LOG_FORMAT=plain|json, LOG_LEVEL); tiap baris membawa
# request_id. Lihat log_setup.py.
from log_setup import configure_logging, RequestContextMiddleware
configure_logging()
logger = logging.getLogger(__name__)

# ReportLab: JANGAN pernah mengambil URL jaringan dari markup Paragraph —
# default-nya skema http/https/ftp dipercaya, sehingga teks pengguna berisi
# <img src="http://host-internal/..."> membuat server melakukan permintaan
# keluar saat PDF dibangun (SSRF buta; audit P4). Cukup data: (gambar inline)
# dan file lokal (logo kop).
import reportlab.rl_config as _rl_config
_rl_config.trustedSchemes = ["data", "file"]

# ReportLab: satu sel tabel yang lebih tinggi dari satu halaman (mis. nama
# barang ±2.500 karakter) dulu menggagalkan SELURUH laporan dengan 500. Bila
# itu terjadi, dokumen kini dibangun ulang dengan baris terbelah antarhalaman;
# laporan normal tidak berubah (lihat pdf_tata_letak_tahan.py).
import pdf_tata_letak_tahan  # noqa: E402
from reportlab.platypus.doctemplate import LayoutError as _LayoutError  # noqa: E402
pdf_tata_letak_tahan.pasang()

# Initialize FastAPI
app = FastAPI()
api_router = APIRouter(prefix="/api")

# Rate Limiter
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)


async def _tata_letak_pdf_gagal(_request, exc):
    """Sisa LayoutError (penyebab di luar tabel) → 422 berpesan jelas, bukan
    "Internal Server Error" tanpa petunjuk apa pun bagi operator."""
    logging.getLogger("server").warning("PDF gagal ditata: %s", str(exc)[:300])
    return JSONResponse(status_code=422, content={"detail": pdf_tata_letak_tahan.PESAN_422})


app.add_exception_handler(_LayoutError, _tata_letak_pdf_gagal)

# GZip compression
# Level 6, bukan bawaan Starlette (9): pada JSON daftar aset 2,6 MB level 9
# memakan ±60 ms CPU vs ±31 ms untuk hasil hanya ±1,7% lebih kecil
# (diukur 26 Nov 2026). Mesin produksi 2 vCPU berbagi CPU dengan mongod.
app.add_middleware(GZipMiddleware, minimum_size=1000, compresslevel=6)

# CORS — env-driven allowlist (never wildcard while allow_credentials=True).
# Reads ALLOWED_ORIGINS (comma-separated); falls back to the legacy CORS_ORIGINS
# used by the Hostinger deployment, then to a safe default that covers the prod
# domain (amanikn-inventarisasi.com, http+https) and local dev.
_default_origins = [
    "https://amanikn-inventarisasi.com",
    "http://amanikn-inventarisasi.com",
    "https://www.amanikn-inventarisasi.com",
    "http://localhost:3000",
]
_origins_env = os.environ.get("ALLOWED_ORIGINS") or os.environ.get("CORS_ORIGINS") or ""
ALLOWED_ORIGINS = [o.strip() for o in _origins_env.split(",") if o.strip()] or _default_origins
logger.info(f"CORS allowed origins: {ALLOWED_ORIGINS}")

# Mode pemeliharaan saat restore (C30). URUTAN INI BAGIAN DARI PERBAIKAN:
# Starlette membangun tumpukan terbalik (yang ditambahkan TERAKHIR jadi
# terluar), jadi menambahkannya SEBELUM CORS menempatkannya DI DALAM CORS —
# respons 503-nya membawa header CORS. Dipindah ke setelah CORS = peramban
# melaporkan kegagalan JARINGAN, bukan SERVER, dan PWA salah menafsirkannya.
from pemeliharaan import PemeliharaanMiddleware
app.add_middleware(PemeliharaanMiddleware)

# Keep the writer lease alive until a shielded renderer has actually finished,
# even when its HTTP client disconnects. Starlette's last-added layer is outer.
from export_budget import ExportBudgetMiddleware
app.add_middleware(ExportBudgetMiddleware)

from asset_body_limit import AssetBodyLimitMiddleware
app.add_middleware(AssetBodyLimitMiddleware)

from portal_middleware import PortalPemegangMiddleware
app.add_middleware(PortalPemegangMiddleware)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Korelasi request-id + access log terstruktur. Ditambahkan TERAKHIR agar jadi
# lapisan TERLUAR: request_id ter-set sebelum middleware lain & durasi mencakup
# seluruh penanganan. ASGI murni → aman untuk StreamingResponse (foto/PDF/ekspor).
app.add_middleware(RequestContextMiddleware)

# Pelacak aktivitas request (lintas-worker, ASGI murni) — dipakai konverter
# WebP latar agar HANYA bekerja saat aplikasi benar-benar sepi.
from activity_tracker import AktivitasMiddleware
app.add_middleware(AktivitasMiddleware)

# Optional bounded per-process metrics; disabled until overhead is measured.
from runtime_observability import RuntimeMetricsMiddleware,start_observability,stop_observability
app.add_middleware(RuntimeMetricsMiddleware)


# Log config status
from shared_utils import TINIFY_API_KEY, RESEND_API_KEY
if TINIFY_API_KEY:
    logger.info("Tinify API configured")
if RESEND_API_KEY:
    logger.info("Resend API configured for OTP emails")


# ============================================================================
# DATABASE INDEXES
# ----------------------------------------------------------------------------
# Moved to /app/backend/indexes.py to break a circular import with
# routes/backup.py (which re-creates indexes after a restore).
# ============================================================================

from indexes import create_indexes  # noqa: E402  (re-exported for back-compat)


# ============================================================================
# STARTUP & SHUTDOWN
# ============================================================================

async def jalankan_backfill_startup():
    """Tiga backfill data lama — SEKALI seumur hidup DB, bukan tiap boot (S6).

    Dua yang pertama dulu collscan penuh `assets` pada setiap boot × jumlah
    worker (filter `$exists`/nilai-lama tak tertopang indeks). Kini tiap
    backfill digerbangi penanda `migrasi:*` di `app_runtime` — kunci TERPISAH
    per migrasi supaya migrasi keempat kelak tak terlewat diam-diam, ditandai
    HANYA setelah kerjanya sukses supaya kegagalan tetap diulang boot
    berikutnya. Multi-worker sengaja tak diserialisasi: boot pertama semua
    worker menjalankan backfill yang sama (idempoten, biaya persis hari ini,
    sekali saja); boot berikutnya tinggal find_one per kunci.
    """
    from shared_utils import sudah_dimigrasi, tandai_migrasi

    # Backfill OCC version untuk aset lama (pra-OCC / arsip lama). Restore
    # kini menormalkan `version` saat insert dan _build_cas_filter() menerima
    # dokumen tanpa version pada versi 1, tapi pembaca CAS mentah (mis.
    # webp_converter._thumb_batch) tetap butuh field-nya ada.
    if not await sudah_dimigrasi("occ_version_v1"):
        try:
            res = await db.assets.update_many(
                {"version": {"$exists": False}},
                {"$set": {"version": 1}},
            )
            if res.modified_count:
                logger.info(f"OCC backfill: set version=1 on {res.modified_count} legacy asset(s)")
            await tandai_migrasi("occ_version_v1")
        except Exception as e:
            logger.warning(f"OCC version backfill failed (non-fatal): {e}")
    # Normalisasi status inventarisasi YATIM: nilai lama "Sudah Diinventarisasi"
    # tidak ada di daftar pilihan resmi (Belum/Ditemukan/Tidak Ditemukan/
    # Berlebih/Sengketa) sehingga tak terseleksi di UI & gagal validasi impor.
    # Aset ber-status itu memang ber-foto = ditemukan → ubah ke "Ditemukan".
    # SATU-SATUNYA dari ketiganya yang tak punya jalur lazy — penandanya
    # wajib dibersihkan pasca-restore (bersihkan_penanda_migrasi).
    if not await sudah_dimigrasi("status_inventaris_v1"):
        try:
            res_stat = await db.assets.update_many(
                {"inventory_status": "Sudah Diinventarisasi"},
                {"$set": {"inventory_status": "Ditemukan"}},
            )
            if res_stat.modified_count:
                logger.info(f"Status normalize: 'Sudah Diinventarisasi' → 'Ditemukan' pada {res_stat.modified_count} aset")
            await tandai_migrasi("status_inventaris_v1")
        except Exception as e:
            logger.warning(f"Normalisasi status inventarisasi gagal (non-fatal): {e}")
    # Backfill nomor tiket kegiatan (INV-{tahun}-{seq}) untuk kegiatan lama.
    # Idempotent & aman multi-worker (guard $exists per dokumen).
    if not await sudah_dimigrasi("tiket_kegiatan_v1"):
        try:
            from routes.pengesahan import backfill_ticket_numbers
            await backfill_ticket_numbers()
            await tandai_migrasi("tiket_kegiatan_v1")
        except Exception as e:
            logger.warning(f"Ticket number backfill failed (non-fatal, lazy backfill covers it): {e}")
    # Proyeksi `penghentian` untuk aset yang sudah dihentikan (jurnal 401)
    # sebelum proyeksi ini ada — agar DBKP/LBKP/CaLBMN menyajikannya sebagai
    # Aset Lain-lain. Idempoten ($exists per aset).
    if not await sudah_dimigrasi("penghentian_v1"):
        try:
            from shared_utils import backfill_penghentian_dari_jurnal
            n_henti = await backfill_penghentian_dari_jurnal()
            if n_henti:
                logger.info(f"Backfill penghentian: {n_henti} aset ditandai dihentikan")
            await tandai_migrasi("penghentian_v1")
        except Exception as e:
            logger.warning(f"Backfill penghentian gagal (non-fatal): {e}")


@app.on_event("startup")
async def startup_event():
    start_observability(app)
    await create_indexes()
    await jalankan_backfill_startup()
    from citra_worker import start_citra
    start_citra()
    # Start cross-worker WebSocket event bus (capped collection + tailable cursor)
    try:
        from routes.websocket import start_event_bus
        await start_event_bus()
    except Exception as e:
        logger.warning(f"Event bus startup failed (real-time fanout limited to single worker): {e}")
    # Scheduler backup otomatis harian (arsip server + retensi) — klaim tanggal
    # atomik di DB sehingga aman dijalankan di banyak worker sekaligus.
    try:
        from routes.backup import start_backup_scheduler
        start_backup_scheduler()
    except Exception as e:
        logger.warning(f"Scheduler backup otomatis gagal start (non-fatal): {e}")
    # Pemeliharaan job latar: relabel job macet + sapu artifact ekspor yatim di
    # GridFS (dokumen job auto-hapus via TTL, blob GridFS perlu disapu terpisah).
    try:
        from jobs import start_job_maintenance
        start_job_maintenance()
    except Exception as e:
        logger.warning(f"Scheduler pemeliharaan job gagal start (non-fatal): {e}")
    # Konverter foto → WebP latar: bertahap, hanya saat aplikasi idle, satu
    # worker (lease atomik), berhenti saat sisa kuota Tinify <= 50. Aman:
    # verifikasi berlapis sebelum hapus blob lama.
    try:
        from webp_converter import start_webp_converter
        start_webp_converter()
    except Exception as e:
        logger.warning(f"Konverter WebP gagal start (non-fatal): {e}")
    # Meilisearch (OPSIONAL, ber-feature-flag): siapkan indeks + setelan bila
    # MEILI_URL/MEILI_MASTER_KEY di-set. Nonaktif → no-op (pencarian pakai regex
    # Mongo seperti biasa). Tidak me-reindex data di sini (itu tugas endpoint/
    # skrip reindex massal agar startup tetap ringan).
    try:
        from meili_utils import meili_aktif, pastikan_indeks
        if meili_aktif():
            await pastikan_indeks()
            logger.info("Meilisearch aktif — indeks siap")
    except Exception as e:
        logger.warning(f"Penyiapan indeks Meilisearch gagal (non-fatal, fallback regex): {e}")
    logger.info("Application started successfully")
    logger.info(f"MongoDB connected: {os.environ['DB_NAME']}")

@app.on_event("shutdown")
async def shutdown_event():
    await stop_observability()
    try:
        from routes.websocket import stop_event_bus
        await stop_event_bus()
    except Exception:
        pass
    try:
        from meili_utils import tutup_client
        await tutup_client()
    except Exception:
        pass
    try:
        from redis_utils import tutup_client as tutup_redis
        await tutup_redis()
    except Exception:
        pass
    # Hentikan penjadwal latar SEBELUM koneksi Mongo ditutup (temuan U22).
    #
    # Tanpa ini, `client.close()` di bawah mencabut koneksi dari bawah loop
    # yang mungkin sedang di tengah kuerinya: hasilnya traceback menakutkan di
    # log tiap kali shutdown, dan — lebih buruk — sebuah loop bisa terpotong di
    # antara dua tulisan tanpa sempat menjalankan blok `except`-nya sendiri.
    #
    # Hanya LOOP PERIODIK yang dihentikan. Job backup/restore yang sedang
    # berjalan sengaja dibiarkan: membatalkannya di tengah jalan adalah
    # keputusan integritas data, bukan kebersihan shutdown (lihat
    # `stop_backup_scheduler`).
    for _modul, _fn in (("citra_worker", "stop_citra"),
                        ("jobs", "stop_job_maintenance"),
                        ("webp_converter", "stop_webp_converter"),
                        ("routes.backup", "stop_backup_scheduler")):
        try:
            _m = __import__(_modul, fromlist=[_fn])
            await getattr(_m, _fn)()
        except Exception as e:      # noqa: BLE001
            logger.warning("Hentikan %s.%s (non-fatal): %s", _modul, _fn, e)
    client.close()
    logger.info("Application shutdown complete")


# ============================================================================
# HEALTH CHECK
# ============================================================================

@app.get("/health")
async def root_health_check():
    """Root-level health check for Kubernetes load balancer probes"""
    return {"status": "ok", "release_sha": RELEASE_SHA}

@api_router.get("/health")
async def api_health_check():
    """Sonde keterjangkauan ringan untuk deteksi luring frontend
    (lib/connectivity.js). Tanpa auth; satu-satunya dependensinya kini
    pembacaan status pemeliharaan ber-cache 3 detik di middleware (C30).

    SENGAJA TIDAK dikecualikan dari mode pemeliharaan: connectivity.js
    memeriksa status HTTP dan `{ "ok": true }`; 503 di sini memberi
    tahu PWA untuk menahan antrean simpan luringnya selama restore —
    "memperbaikinya" agar selalu 200 membuat flushPending menembakkan
    seluruh antrean ke server yang 503."""
    from export_budget import runtime_capabilities
    return {"ok": True, "release_sha": RELEASE_SHA,
            "capabilities": {"export_global_budget": runtime_capabilities()}}

@api_router.get("/")
async def health_check():
    return {
        "status": "ok",
        "message": "Inventory API is running",
        "version": "3.0.0",
        "architecture": "modular"
    }

@api_router.get("/user/")
async def user_health_check():
    return {"status": "ok"}


@api_router.get("/health/deep")
async def deep_health_check():
    """Probe kesehatan MENDALAM: verifikasi AKTIF konektivitas MongoDB + GridFS
    (bukan sekadar proses hidup). Untuk pemantauan & gerbang deploy — berbeda
    dari /api/health yang sengaja instan tanpa dependensi. Balas HTTP 503 bila
    ada dependensi tak sehat agar monitor/skrip deploy mendeteksinya. Operasi
    ringan (ping + satu baca ber-proyeksi), tanpa auth, aman untuk probe internal.
    """
    import time
    checks = {}
    ok = True

    t0 = time.perf_counter()
    try:
        await db.command("ping")
        checks["mongodb"] = {"ok": True,
                             "latency_ms": round((time.perf_counter() - t0) * 1000, 1)}
    except Exception as e:
        ok = False
        checks["mongodb"] = {"ok": False, "error": str(e)[:200]}
        logger.error("health/deep: MongoDB ping gagal: %s", e)

    t1 = time.perf_counter()
    try:
        # Baca ringan metadata GridFS (fs.files) — verifikasi storage foto/
        # dokumen terjangkau. Koleksi kosong (belum ada unggahan) → None, tetap
        # sehat (konektivitas terbukti).
        await db["fs.files"].find_one({}, {"_id": 1})
        checks["gridfs"] = {"ok": True,
                            "latency_ms": round((time.perf_counter() - t1) * 1000, 1)}
    except Exception as e:
        ok = False
        checks["gridfs"] = {"ok": False, "error": str(e)[:200]}
        logger.error("health/deep: GridFS tak terjangkau: %s", e)

    # Redis (OPSIONAL): hanya diperiksa bila diaktifkan (REDIS_URL di-set). Redis
    # tak sehat TIDAK menjatuhkan status keseluruhan (cache jatuh-balik ke Mongo/
    # in-memory) — dilaporkan sebagai info degradasi, bukan kegagalan gerbang.
    try:
        from redis_utils import redis_aktif, ping as redis_ping
        if redis_aktif():
            t2 = time.perf_counter()
            r_ok = await redis_ping()
            checks["redis"] = {"ok": bool(r_ok),
                               "latency_ms": round((time.perf_counter() - t2) * 1000, 1)}
            if not r_ok:
                logger.warning("health/deep: Redis aktif tapi tak merespons PING (cache fallback)")
    except Exception as e:
        checks["redis"] = {"ok": False, "error": str(e)[:200]}

    # INDEKS (temuan C31): pembuatan indeks kini per-indeks berpenjaga, jadi
    # satu kegagalan tidak lagi membatalkan sisanya — tetapi kegagalan yang
    # SELAMAT itu harus TERLIHAT. Tanpa ini, sistem tetap hidup dan tetap
    # menjawab sementara sebagian kuerinya diam-diam berubah jadi pemindaian
    # koleksi penuh, dan satu-satunya jejaknya baris log saat boot.
    #
    # SENGAJA tidak menjatuhkan `ok` (503): aplikasi memang masih melayani, dan
    # menjatuhkan gerbang deploy karena indeks yang butuh perbaikan data manual
    # justru membuat tim membiasakan diri melewati gerbangnya. Ia dilaporkan
    # sebagai degradasi yang bisa dilihat monitor, bukan sebagai mati.
    try:
        from indexes import kegagalan_indeks
        gagal = kegagalan_indeks()
        checks["indexes"] = {"ok": not gagal, "gagal": len(gagal)}
        if gagal:
            checks["indexes"]["detail"] = gagal[:10]
            logger.warning("health/deep: %d indeks gagal dibuat", len(gagal))
    except Exception as e:
        checks["indexes"] = {"ok": False, "error": str(e)[:200]}

    # MODE PEMELIHARAAN (C30): informasional saja — endpoint ini ada di
    # JALUR_BEBAS supaya gerbang deploy & monitor tetap bisa membacanya
    # selama restore, dan status pemeliharaan TIDAK menjatuhkan `ok` (yang
    # menjatuhkan restore bukan Mongo mati).
    try:
        from pemeliharaan import pemeliharaan_aktif
        checks["pemeliharaan"] = {"aktif": await pemeliharaan_aktif()}
    except Exception as e:
        checks["pemeliharaan"] = {"aktif": False, "error": str(e)[:200]}

    # DISK (temuan C4b): disk penuh mematikan hampir semua hal sekaligus —
    # unggah foto, backup, log, bahkan Mongo — dan gejalanya di layar tampak
    # seperti sepuluh bug berbeda. Ambangnya diletakkan di 15% bebas: cukup
    # longgar untuk tidak berisik, cukup awal untuk masih sempat ditindaki.
    # Memakai pola yang sudah ada di backup.py.
    #
    # Ini SATU-SATUNYA cek di sini yang bisa dijawab pemilik tanpa menyentuh
    # kode — karena itu ia dilaporkan dengan angka, bukan sekadar ok/tidak.
    try:
        import shutil as _shutil
        from pathlib import Path as _Path
        du = _shutil.disk_usage(str(_Path(__file__).parent))
        persen_bebas = round(du.free / du.total * 100, 1) if du.total else 0.0
        bebas_mb = du.free // (1024 * 1024)
        # PERINGATAN (dilaporkan, TIDAK menjatuhkan gerbang) vs KRITIS (503).
        #
        # Versi pertama menjatuhkan `ok` pada 15% dan itu KELIRU — bukan karena
        # ambangnya salah, melainkan karena tak memperhitungkan siapa pembaca
        # 503-nya. `scripts/deploy_vps.sh` mem-poll endpoint ini sebagai gerbang
        # deploy; 503 memanggil `pulihkan`, yang `git reset --hard` ke commit
        # sebelumnya. Jadi VPS berisi 86% — bukan penuh, aplikasi melayani
        # normal, Mongo & GridFS sehat — akan me-ROLLBACK setiap merge ke main,
        # berulang selamanya, termasuk merge yang membawa perbaikannya sendiri.
        #
        # Ambang kritisnya kini ABSOLUT, bukan rasio, karena yang sebenarnya
        # rusak juga absolut: `yarn build` dan `pip install` butuh sekian ratus
        # MB untuk selesai, dan Mongo butuh ruang untuk menulis. Persentase
        # salah di kedua ujung — 3% dari 1 TB masih 30 GB (sehat), 15% dari
        # 20 GB hanya 3 GB (mepet). Peringatan 15% tetap dilaporkan sebagai
        # sinyal yang dipantau, persis perlakuan `checks["indexes"]`.
        KRITIS_MB = 1024
        disk_ok = persen_bebas >= 15.0
        disk_kritis = bebas_mb < KRITIS_MB
        checks["disk"] = {
            "ok": disk_ok,
            "kritis": disk_kritis,
            "bebas_persen": persen_bebas,
            "bebas_mb": bebas_mb,
            "total_mb": du.total // (1024 * 1024),
        }
        if disk_kritis:
            ok = False
            logger.error("health/deep: disk KRITIS, tinggal %d MB (%.1f%%)",
                         bebas_mb, persen_bebas)
        elif not disk_ok:
            logger.warning("health/deep: disk tinggal %.1f%% bebas (%d MB) — "
                           "belum kritis, deploy TIDAK diblokir",
                           persen_bebas, bebas_mb)
    except Exception as e:
        checks["disk"] = {"ok": False, "error": str(e)[:200]}

    try:
        from routes.backup import APP_VERSION as _ver
    except Exception:
        _ver = None
    body = {"ok": ok, "checks": checks}
    if _ver:
        body["version"] = _ver
    return JSONResponse(status_code=200 if ok else 503, content=body)


# ============================================================================
# INCLUDE ALL ROUTE MODULES
# ============================================================================

from routes.auth import auth_router
from routes.galeri_rambu import galeri_rambu_router
from routes.categories import categories_router
from routes.assets import assets_router
from routes.imports import imports_router
from routes.templates import templates_router
from routes.validation import validation_router
from routes.cards import cards_router
from routes.activities import activities_router
from routes.users import users_router
from routes.reports import reports_router
from routes.websocket import ws_router
from routes.backup import backup_router
from routes.audit import audit_router
from routes.media import media_router
from routes.exports import exports_router
from routes.jobs import jobs_router
from routes.unduhan import unduhan_router
from routes.pdf_compress import pdf_compress_router
from routes.batch import batch_router
from routes.documents import documents_router
from routes.pengesahan import pengesahan_router
from routes.kodefikasi import kodefikasi_router
from routes.persediaan import persediaan_router
from routes.persediaan_laporan import persediaan_laporan_router
from routes.persediaan_permohonan import persediaan_permohonan_router
from routes.persediaan_opname_sesi import persediaan_opname_sesi_router
from routes.aset_permohonan import aset_permohonan_router
from routes.tgr import tgr_router
from routes.penggunaan import penggunaan_router
from routes.portal_auth import portal_auth_router
from routes.portal_pemegang import portal_pemegang_router
from routes.syarat_dokumen import syarat_dokumen_router
from routes.pengamanan import pengamanan_router
from routes.pemeliharaan import pemeliharaan_router
from routes.perencanaan import perencanaan_router
from routes.penilaian import penilaian_router
from routes.pejabat import pejabat_router
from routes.ruangan import ruangan_router
from routes.peta_lapisan import peta_lapisan_router
from routes.spasial import spasial_router
from routes.iot import iot_router
from routes.geofence import geofence_router
from routes.opname import opname_router
from routes.akun_bas import akun_bas_router
from routes.persediaan_akun import persediaan_akun_router
from routes.pegawai import pegawai_router
from routes.unit_kerja import unit_kerja_router
from routes.organisasi_luar import organisasi_luar_router
from routes.pegawai_luar import pegawai_luar_router
from routes.unit_kerja_luar import unit_kerja_luar_router
from routes.direktori_pegawai import direktori_pegawai_router
from routes.stiker import stiker_router
from routes.penghapusan import penghapusan_router
from routes.pemanfaatan import pemanfaatan_router
from routes.pemusnahan import pemusnahan_router
from routes.satker import satker_router
from routes.pemindahtanganan import pemindahtanganan_router
from routes.wasdal import wasdal_router
from routes.penganggaran import penganggaran_router
from routes.pengadaan import pengadaan_router
from routes.pelaporan import pelaporan_router
from routes.siman import siman_router
from routes.mutasi_bmn import mutasi_bmn_router
from routes.ttd import ttd_router
from routes.persuratan import persuratan_router
from routes.referensi_akun import referensi_akun_router
from routes.bast import bast_router
from routes.bast_dokumen_akhir import bast_dokumen_akhir_router
from routes.timeline import timeline_router
from routes.lbp import lbp_router
from routes.email_monitor import email_monitor_router
from routes.peta_kolaborasi import peta_kolaborasi_router
from routes.search_admin import search_router
from routes.tautan_pendek import tautan_pendek_router
from routes.observability import observability_router

api_router.include_router(observability_router)
api_router.include_router(auth_router)
api_router.include_router(categories_router)
api_router.include_router(galeri_rambu_router)
api_router.include_router(batch_router)      # MUST be before assets_router (specific routes before {asset_id} catch-all)
api_router.include_router(exports_router)    # MUST be before assets_router
api_router.include_router(jobs_router)       # status/unduh job latar (ekspor async)
api_router.include_router(unduhan_router)    # Pusat Unduhan (unduhan berat + retensi 30 hari)
api_router.include_router(pengesahan_router)  # MUST be before assets_router (/assets/kartu-inventarisasi)
api_router.include_router(assets_router)
api_router.include_router(imports_router)
api_router.include_router(templates_router)
api_router.include_router(validation_router)
api_router.include_router(cards_router)
api_router.include_router(activities_router)
api_router.include_router(users_router)
api_router.include_router(reports_router)
api_router.include_router(ws_router)
api_router.include_router(backup_router)
api_router.include_router(audit_router)
api_router.include_router(media_router)
api_router.include_router(pdf_compress_router)
api_router.include_router(documents_router)
api_router.include_router(kodefikasi_router)
# URUTAN PENTING: router yang punya jalur LITERAL di bawah "/persediaan/..."
# harus didaftarkan SEBELUM `persediaan_router`, sebab router itu memuat
# `/persediaan/{item_id}` yang cocok dengan segmen apa pun. Tanpa urutan ini,
# `GET /persediaan/permohonan` ditangkap sebagai "ambil item ber-id
# 'permohonan'" dan menjawab 404 — panel Permohonan tampak rusak padahal
# endpoint-nya ada. (POST tidak terpengaruh karena `/persediaan/{item_id}`
# hanya punya GET/PUT/DELETE — itulah kenapa permohonan bisa DIBUAT tetapi
# tak bisa DITAMPILKAN.)
api_router.include_router(persediaan_permohonan_router)
api_router.include_router(persediaan_opname_sesi_router)
api_router.include_router(persediaan_router)
api_router.include_router(persediaan_laporan_router)
api_router.include_router(aset_permohonan_router)
api_router.include_router(tgr_router)
api_router.include_router(penggunaan_router)
api_router.include_router(portal_auth_router)
api_router.include_router(portal_pemegang_router)
api_router.include_router(syarat_dokumen_router)
api_router.include_router(pengamanan_router)
api_router.include_router(pemeliharaan_router)
api_router.include_router(perencanaan_router)
api_router.include_router(penilaian_router)
api_router.include_router(pejabat_router)
api_router.include_router(ruangan_router)
api_router.include_router(spasial_router)
api_router.include_router(peta_lapisan_router)  # registri citra eksisting peta
api_router.include_router(iot_router)          # ingest posisi perangkat (Fase 11)
api_router.include_router(geofence_router)     # pagar area & peringatan (Fase 12)
api_router.include_router(opname_router)       # scan stiker → rekonsiliasi opname
api_router.include_router(akun_bas_router)
api_router.include_router(persediaan_akun_router)
api_router.include_router(pegawai_router)
api_router.include_router(unit_kerja_router)
api_router.include_router(organisasi_luar_router)
api_router.include_router(pegawai_luar_router)
api_router.include_router(unit_kerja_luar_router)
api_router.include_router(direktori_pegawai_router)
api_router.include_router(stiker_router)
api_router.include_router(penghapusan_router)
api_router.include_router(pemanfaatan_router)
api_router.include_router(pemusnahan_router)
api_router.include_router(satker_router)
api_router.include_router(pemindahtanganan_router)
api_router.include_router(wasdal_router)
api_router.include_router(penganggaran_router)
api_router.include_router(pengadaan_router)
api_router.include_router(pelaporan_router)
api_router.include_router(siman_router)
api_router.include_router(mutasi_bmn_router)
api_router.include_router(ttd_router)
api_router.include_router(persuratan_router)
api_router.include_router(referensi_akun_router)
api_router.include_router(bast_router)
api_router.include_router(bast_dokumen_akhir_router)
api_router.include_router(timeline_router)
api_router.include_router(lbp_router)
api_router.include_router(email_monitor_router)  # pemantauan kuota email Resend
api_router.include_router(peta_kolaborasi_router)  # peta kolaboratif via link publik
api_router.include_router(search_router)  # administrasi Meilisearch (opsional)
# Penukaran tautan pendek /s/{kode} — publik, ber-batas laju.
api_router.include_router(tautan_pendek_router)


# ============================================================================
# INVENTORY CLASSIFICATIONS (uses constants from shared_utils)
# ============================================================================

from shared_utils import (
    VALID_INVENTORY_STATUSES, VALID_KLASIFIKASI,
    VALID_SUB_KLASIFIKASI_PENCATATAN, VALID_SUB_KLASIFIKASI_LAINNYA
)

@api_router.get("/inventory-classifications")
async def get_inventory_classifications():
    return {
        "inventory_statuses": VALID_INVENTORY_STATUSES,
        "klasifikasi": VALID_KLASIFIKASI,
        "sub_klasifikasi": {
            "Kesalahan Pencatatan": VALID_SUB_KLASIFIKASI_PENCATATAN,
            "Tidak Ditemukan Lainnya": VALID_SUB_KLASIFIKASI_LAINNYA
        },
        "berlebih_info": {
            "pengertian": "BMN yang ditemukan secara fisik saat inventarisasi tetapi tidak tercatat dalam Daftar BMN.",
            "contoh": ["BMN tidak tercatat dalam SIMAK-BMN", "BMN dari satker lain tanpa proses administrasi", "Barang hibah yang belum dicatatkan", "Jumlah fisik lebih dari catatan pembukuan"],
            "tindak_lanjut": ["Daftarkan ke dalam Daftar BMN jika sah", "Proses serah terima resmi jika dari satker lain", "Pemindahtanganan jika melebihi SBSK", "Laporkan ke KPKNL/DJKN untuk penertiban"]
        },
        "sengketa_info": {
            "pengertian": "BMN yang sedang dalam perselisihan hukum mengenai status kepemilikan, penguasaan, atau keberadaannya.",
            "contoh": ["Tanah/bangunan yang digugat pihak lain di pengadilan", "BMN diklaim lebih dari satu instansi", "Sertifikat tanah tumpang tindih", "BMN disita/diblokir terkait perkara hukum"],
            "tindak_lanjut": ["Koordinasi dengan bagian hukum instansi", "Pantau perkembangan putusan pengadilan", "Tindak lanjut sesuai putusan inkracht", "Laporkan ke DJKN untuk penanganan"]
        }
    }


# ============================================================================
# SYSTEM RESET (KHUSUS super-admin pusat — fitur tersembunyi)
# Reset menghapus data SELURUH satker, jadi hanya boleh dijalankan super-admin
# lintas-satker (admin dengan kode_satker kosong), bukan admin satker.
# ============================================================================

from models import ResetConfirmation
from auth_utils import require_super_admin, is_super_admin, _buang_efemeral

@api_router.delete("/system/reset-all")
async def reset_all_data(data: ResetConfirmation, _admin: dict = Depends(require_super_admin)):
    admin_user = await db.users.find_one({"id": data.admin_id})
    # `admin_id` dipilih klien → dokumennya MENTAH: buang field efemeral agar
    # `_super_admin_asli` yang mungkin terselundup (restore backup luar) tak
    # meracuni is_super_admin (temuan tinjauan; require_super_admin sudah
    # menjaga pemanggil, ini lapis kedua).
    if admin_user:
        _buang_efemeral(admin_user)
    if not admin_user or not is_super_admin(admin_user):
        raise HTTPException(status_code=403, detail="Hanya super-admin pusat yang dapat melakukan reset sistem")
    # Footgun "Satker Aktif" (temuan tinjauan): bila super-admin sedang
    # bertindak sebagai satu satker, SELURUH UI-nya ter-scope satker itu —
    # namun reset ini menghapus SEMUA satker. Tolak agar model mentalnya tak
    # keliru; ia harus beralih ke "Semua Satker" dulu secara sadar.
    if _admin.get("_satker_aktif"):
        raise HTTPException(
            status_code=400,
            detail=("Anda sedang bertindak sebagai satker "
                    f"{_admin['_satker_aktif']}. Reset menghapus SELURUH satker "
                    "— beralih ke 'Semua Satker' dulu."))
    if data.confirmation != "HAPUS SEMUA":
        raise HTTPException(status_code=400, detail="Kata konfirmasi tidak valid")

    from reset_service import reset_system
    result = await reset_system(admin_user.get("username"))
    logger.warning("SYSTEM RESET by admin %s: %s", admin_user.get("username"), result["deleted"])
    return result


# ============================================================================
# MOUNT ROUTER & RUN
# ============================================================================

from fastapi import HTTPException

app.include_router(api_router)

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "server:app",
        host="0.0.0.0",
        port=8001,
        log_level="info"
    )
