"""
Image compression routes with multi-service fallback chain.
Chain: Tinify → Compresto → Uploadcare → Local (Pillow)
Quota tracking stored in MongoDB.

Provides: POST /compress-image, GET /compression-stats, GET /compression-quotas
Dependencies: Pillow, httpx (Tinify memakai REST async bersama)
"""
import io
import os
import base64
import logging
import asyncio
from datetime import date, datetime, timedelta, timezone
from typing import Optional
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from PIL import Image as PILImage, ImageOps
import httpx

from db import db
from auth_utils import require_user, require_super_admin
from shared_utils import TINIFY_API_KEY

logger = logging.getLogger(__name__)
media_router = APIRouter()

# API Keys from environment
from kompresi_diagnostik import catat_percobaan, ringkas_layanan
from kompresi_rantai import URUTAN, batas_akun_tercapai, layanan_aktif, periode_tagihan
from tinify_service import optimalkan as optimalkan_tinify, status_kuota as status_tinify

COMPRESTO_API_KEY = os.environ.get("COMPRESTO_API_KEY", "")
UPLOADCARE_PUBLIC_KEY = os.environ.get("UPLOADCARE_PUBLIC_KEY", "")

# Service limits
SERVICE_LIMITS = {
    "tinify": 500,
    "compresto": 500,
    # Uploadcare Free: 1.000 OPERASI per siklus — bukan 1.000 kompresi. Satu
    # kompresi = unggah (1 operasi) + proses CDN `-/quality/smart/` yang belum
    # ter-cache (1 operasi), jadi kapasitas nyatanya ±500 foto. Penghitung
    # `used` layanan ini bersatuan OPERASI. (docs/billing: "Any incoming API
    # request … is considered as 1 operation"; "1 operation for a non-cached
    # request" pada CDN.)
    "uploadcare": 1000,
}

#: Satuan penghitung per layanan — ditampilkan apa adanya di panel kuota.
SATUAN_KUOTA = {"compresto": "kompresi", "uploadcare": "operasi"}


def _tanggal_siklus(service: str) -> int:
    """Tanggal reset kuota penyedia. Uploadcare memakai tanggal pendaftaran
    akun (layar billing: "Current period: Nov 23 – Dec 23") — setel
    `UPLOADCARE_TANGGAL_SIKLUS=23`. Tanpa setelan: tanggal 1 (bulan kalender)."""
    if service != "uploadcare":
        return 1
    try:
        return int(os.environ.get("UPLOADCARE_TANGGAL_SIKLUS", "1") or 1)
    except ValueError:
        return 1


def periode_layanan(service: str, sekarang: datetime = None):
    """`(kunci_db, mulai, reset_berikut)` siklus kuota layanan saat ini.

    Kunci siklus tanggal 1 tetap "YYYY-MM" — dokumen kuota lama tetap terbaca.
    """
    hari_ini = (sekarang or datetime.now(timezone.utc)).date()
    tanggal = _tanggal_siklus(service)
    mulai, reset = periode_tagihan(hari_ini, tanggal)
    kunci = mulai.strftime("%Y-%m") if mulai.day == 1 else mulai.isoformat()
    return kunci, mulai, reset


# ============================================================================
# QUOTA TRACKING
# ============================================================================
async def get_current_month():
    return datetime.now(timezone.utc).strftime("%Y-%m")


async def get_quota(service: str) -> dict:
    """Get quota usage for a service in current month."""
    if service == "tinify":
        q = await status_tinify()
        # Kontrak lama selalu numerik. Status tak diketahui BUKAN sisa gratis.
        return {**q, "service": service, "used": q["used"] if q["used"] is not None else 500}
    month = periode_layanan(service)[0]
    quota = await db.compression_quotas.find_one(
        {"service": service, "month": month}, {"_id": 0}
    )
    if not quota:
        return {"service": service, "month": month, "used": 0, "limit": SERVICE_LIMITS.get(service, 500)}
    return quota


async def increment_quota(service: str, jumlah: int = 1):
    """Tambah pemakaian layanan (satuan: lihat `SATUAN_KUOTA`)."""
    if service == "tinify":
        raise ValueError("Anggaran Tinify harus direservasi melalui tinify_service")
    month = periode_layanan(service)[0]
    await db.compression_quotas.update_one(
        {"service": service, "month": month},
        {
            "$inc": {"used": int(jumlah)},
            "$setOnInsert": {"limit": SERVICE_LIMITS.get(service, 500)},
        },
        upsert=True,
    )


def _ditahan_sampai(quota: dict):
    """Waktu akhir penahanan sementara (UTC) bila masih berlaku, else None."""
    nilai = (quota or {}).get("ditahan_sampai")
    if not isinstance(nilai, datetime):
        return None
    nilai = nilai.replace(tzinfo=timezone.utc) if nilai.tzinfo is None else nilai
    return nilai if nilai > datetime.now(timezone.utc) else None


async def is_quota_available(service: str) -> bool:
    """Check if quota is still available for a service."""
    quota = await get_quota(service)
    if _ditahan_sampai(quota):
        return False
    return quota["used"] < quota.get("limit", SERVICE_LIMITS.get(service, 500))


# Penghitung lokal hanyalah PERKIRAAN pemakaian penyedia. Laporan pemilik:
# Compresto berhenti melayani (HTTP 429) sementara layar masih menulis sisa
# 1/500 dan menandainya "dipakai" — rantai terus mencobanya lebih dulu dan
# indikator tak pernah beralih ke Uploadcare. Bila penyedia MENOLAK karena
# batas (429) atau tagihan (402) ketika sisa lokal tinggal sedikit, angka
# penyedialah yang benar: kuota bulan ini dianggap habis. Penolakan 429 saat
# sisa masih banyak = pembatasan laju sungguhan → layanan ditahan sebentar
# (rantai & indikator beralih), lalu dicoba lagi otomatis.
AMBANG_SISA_HABIS = 10
TAHAN_LAJU = timedelta(minutes=15)


async def tandai_penolakan_penyedia(service: str, kode_http: int,
                                    pasti_habis: bool = False) -> str:
    """Catat penolakan 429/402/403-batas-akun. Mengembalikan "habis" atau "ditahan".

    `pasti_habis`: penyedia MENYATAKAN akunnya mencapai batas (Uploadcare 403
    `AccountLimitsExceededError`) — habis sampai siklus berikutnya berapa pun
    sisa menurut penghitung lokal, karena hanya penyedia yang tahu angkanya.
    """
    month = periode_layanan(service)[0]
    quota = await get_quota(service)
    batas = int(quota.get("limit") or SERVICE_LIMITS.get(service, 500))
    sisa = batas - int(quota.get("used") or 0)
    if pasti_habis or kode_http == 402 or sisa <= AMBANG_SISA_HABIS:
        await db.compression_quotas.update_one(
            {"service": service, "month": month},
            {"$max": {"used": batas},
             "$set": {"ditutup_penyedia": kode_http},
             "$setOnInsert": {"limit": batas}},
            upsert=True)
        return "habis"
    await db.compression_quotas.update_one(
        {"service": service, "month": month},
        {"$set": {"ditahan_sampai": datetime.now(timezone.utc) + TAHAN_LAJU,
                  "ditahan_kode": kode_http},
         "$setOnInsert": {"used": 0, "limit": batas}},
        upsert=True)
    return "ditahan"


# Galat transport yang PASTI terjadi sebelum permintaan sampai ke penyedia.
# Selain ini (timeout baca, koneksi putus di tengah) penyedia mungkin sudah
# memproses — dan menagih — permintaannya. Tidak menghitungnya membuat
# penghitung lokal tertinggal dari penyedia: itulah "sisa 1" yang tak pernah
# bisa dipakai. Pola konservatif yang sama dengan anggaran Tinify.
_BELUM_TERKIRIM = (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout)


def _mungkin_ditagih(exc: Exception) -> bool:
    return isinstance(exc, httpx.TransportError) and not isinstance(exc, _BELUM_TERKIRIM)


# ============================================================================
# Plafon piksel: 50 MP didekode Pillow ~150 MB RGB. Tanpa plafon, satu
# unggahan bisa menahan ratusan MB per permintaan.
MAKS_PIKSEL = 40_000_000

# ============================================================================
# COMPRESSION METHODS
# ============================================================================
def compress_with_pillow(image_bytes: bytes, max_size_kb: int = 500) -> bytes:
    """Kompresi lokal dengan Pillow (selalu tersedia).

    Tiga cacat yang dulu merusak foto bukti inventarisasi, kini ditutup:

    1.  **Orientasi EXIF dibuang.** Kamera HP menyimpan foto dalam orientasi
        sensor lalu menandai putarannya di tag EXIF `Orientation`. Karena
        blok EXIF tak ikut disimpan, foto tersimpan MIRING permanen — dan
        tanpa tag itu tak ada lagi informasi untuk membetulkannya otomatis.
        `exif_transpose` memutar pikselnya lebih dulu, sehingga hasilnya
        benar tanpa bergantung pada tag apa pun.
    2.  **PNG transparan dipaksa JPEG.** Pindaian dokumen, tangkapan layar
        SIMAN, dan spesimen tanda tangan potong kehilangan transparansi dan
        mendapat artefak JPEG pada garis tipis serta huruf kecil. Kini PNG
        tetap PNG.
    3.  **Tanpa plafon piksel.** Berkas 50 megapiksel didekode utuh ke RAM
        (~150 MB RGB) sebelum apa pun diperiksa.
    """
    try:
        img = PILImage.open(io.BytesIO(image_bytes))
        # Plafon piksel SEBELUM dekode penuh — pertahanan terhadap
        # "decompression bomb" sekaligus penjaga memori.
        if (img.width * img.height) > MAKS_PIKSEL:
            raise ValueError(f"Gambar {img.width}x{img.height} melebihi plafon piksel")
        # Putar dulu menurut EXIF, SEBELUM konversi mode apa pun.
        try:
            img = ImageOps.exif_transpose(img) or img
        except Exception:
            pass

        # PNG/GIF ber-transparansi tetap PNG. Meratakannya ke putih adalah
        # kerusakan yang tak bisa dibatalkan pada dokumen pindaian.
        punya_alfa = img.mode in ("RGBA", "LA") or (
            img.mode == "P" and "transparency" in img.info)
        if punya_alfa:
            keluar_png = io.BytesIO()
            img.save(keluar_png, format="PNG", optimize=True)
            hasil_png = keluar_png.getvalue()
            # Hanya dipakai bila memang lebih kecil; kalau tidak, kembalikan
            # yang asli daripada membengkakkannya.
            return hasil_png if len(hasil_png) < len(image_bytes) else image_bytes

        if img.mode != "RGB":
            img = img.convert("RGB")

        current_size = len(image_bytes) / 1024
        if current_size > max_size_kb:
            ratio = (max_size_kb / current_size) ** 0.5
            new_width = int(img.width * ratio)
            new_height = int(img.height * ratio)
            img = img.resize((new_width, new_height), PILImage.LANCZOS)

        output = io.BytesIO()
        quality = 85
        img.save(output, format='JPEG', quality=quality, optimize=True)
        while output.tell() / 1024 > max_size_kb and quality > 30:
            output = io.BytesIO()
            quality -= 10
            img.save(output, format='JPEG', quality=quality, optimize=True)
        return output.getvalue()
    except Exception as e:
        logger.error(f"Pillow compression error: {e}")
        raise


async def compress_with_tinify(image_bytes: bytes) -> Optional[bytes]:
    """Gerbang async bersama unggahan dan worker; tidak ada counter kedua."""
    hasil = await optimalkan_tinify(image_bytes)
    return hasil.data


def _sekarang() -> str:
    """Cap waktu UTC ISO untuk catatan diagnostik."""
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat()


_BULAN_SINGKAT = ("Jan", "Feb", "Mar", "Apr", "Mei", "Jun",
                  "Jul", "Agu", "Sep", "Okt", "Nov", "Des")


def _tanggal_id(tgl) -> str:
    """'23 Des 2026' — tanggal reset kuota di kalimat layar."""
    return f"{tgl.day} {_BULAN_SINGKAT[tgl.month - 1]} {tgl.year}"


def _alasan_http(response) -> str:
    """Terjemahkan status HTTP jadi kalimat yang berguna bagi operator.

    Badan respons ikut dilampirkan (dipangkas) karena justru di situlah layanan
    biasanya menjelaskan penolakannya — dan tanpa itu, "gagal" tetap buntu.
    """
    kode = getattr(response, "status_code", None)
    try:
        cuplikan = (response.text or "")[:160].replace("\n", " ").strip()
    except Exception:
        cuplikan = ""
    dasar = {
        400: "Permintaan ditolak — format atau parameter tak sesuai kontrak layanan",
        401: "Kunci API ditolak (tidak sah)",
        402: "Layanan menolak: langganan/kuota berbayar bermasalah",
        403: "Kunci API tidak berhak atas operasi ini",
        404: "Alamat endpoint tidak ditemukan — kontrak API mungkin sudah berubah",
        413: "Berkas terlalu besar untuk layanan ini",
        429: "Batas laju layanan tercapai",
    }.get(kode)
    if dasar is None:
        dasar = ("Layanan sedang bermasalah" if (kode or 0) >= 500
                 else f"Layanan menjawab {kode}")
    return f"{dasar}{(' — ' + cuplikan) if cuplikan else ''}"


async def _catat_penolakan(service: str, response, pasti_habis: bool = False) -> None:
    """Penolakan batas/tagihan penyedia → tandai, lalu jelaskan di diagnostik."""
    kode = response.status_code
    hasil = await tandai_penolakan_penyedia(service, kode, pasti_habis=pasti_habis)
    reset = periode_layanan(service)[2]
    alasan = (f"Penyedia menyatakan kuota habis — beralih ke layanan berikutnya sampai "
              f"{_tanggal_id(reset)}"
              if hasil == "habis" else
              f"Batas laju layanan tercapai — ditahan {int(TAHAN_LAJU.total_seconds() // 60)} menit, "
              "sementara itu memakai layanan berikutnya")
    catat_percobaan(service, False, kode_http=kode, waktu=_sekarang(), alasan=alasan)


async def compress_with_compresto(image_bytes: bytes) -> Optional[bytes]:
    """Compress using Compresto API."""
    if not COMPRESTO_API_KEY:
        return None
    if not await is_quota_available("compresto"):
        logger.info("Compresto quota exhausted")
        catat_percobaan("compresto", False, waktu=_sekarang(),
                        alasan="Kuota bulanan sudah habis")
        return None
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.post(
                "https://api.compresto.app/v1/compress",
                headers={"X-API-Key": COMPRESTO_API_KEY},
                files={"image": ("photo.jpg", image_bytes, "image/jpeg")},
                data={"quality": "80", "format": "jpeg"},
            )
            if response.status_code == 200:
                await increment_quota("compresto")
                catat_percobaan("compresto", True, waktu=_sekarang())
                return response.content
            elif response.status_code in (402, 429):
                logger.warning(f"Compresto menolak {response.status_code}")
                await _catat_penolakan("compresto", response)
                return None
            else:
                logger.warning(f"Compresto error {response.status_code}: {response.text[:200]}")
                catat_percobaan("compresto", False, kode_http=response.status_code,
                                waktu=_sekarang(), alasan=_alasan_http(response))
                return None
    except Exception as e:
        logger.warning(f"Compresto error: {e}")
        if _mungkin_ditagih(e):
            await increment_quota("compresto")
        catat_percobaan("compresto", False, waktu=_sekarang(),
                        alasan=f"Tidak dapat menghubungi layanan: {type(e).__name__}: {e}")
        return None


async def compress_with_uploadcare(image_bytes: bytes) -> Optional[bytes]:
    """Kompresi via Upload API Uploadcare + transformasi CDN.

    Penghitung lokal bersatuan OPERASI, sama dengan meteran Uploadcare: tiap
    permintaan Upload API yang sampai ke penyedia = 1 operasi (termasuk yang
    ditolak — dasbor Uploadcare terus menghitung melewati 1.000), dan tiap
    permintaan CDN yang memproses gambar baru = 1 operasi. Dulu yang dihitung
    hanya kompresi SUKSES (1 per foto): layar menulis sisa 723 sementara
    Uploadcare mencatat 1.453 operasi dan menangguhkan akun.
    """
    if not UPLOADCARE_PUBLIC_KEY:
        return None
    if not await is_quota_available("uploadcare"):
        logger.info("Uploadcare quota exhausted")
        catat_percobaan("uploadcare", False, waktu=_sekarang(),
                        alasan="Kuota operasi siklus ini sudah habis")
        return None
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            # Upload to Uploadcare
            response = await client.post(
                "https://upload.uploadcare.com/base/",
                data={
                    "UPLOADCARE_PUB_KEY": UPLOADCARE_PUBLIC_KEY,
                    "UPLOADCARE_STORE": "0",  # Don't store permanently
                },
                files={"file": ("photo.jpg", image_bytes, "image/jpeg")},
            )
            await increment_quota("uploadcare")          # operasi unggah
            try:
                isi_tolak = response.text if response.status_code != 200 else ""
            except Exception:
                isi_tolak = ""
            if response.status_code in (402, 429) or batas_akun_tercapai(
                    response.status_code, isi_tolak):
                logger.warning(f"Uploadcare menolak {response.status_code}")
                await _catat_penolakan("uploadcare", response,
                                       pasti_habis=response.status_code == 403)
                return None
            if response.status_code != 200:
                logger.warning(f"Uploadcare upload error: {response.status_code}")
                catat_percobaan("uploadcare", False, kode_http=response.status_code,
                                waktu=_sekarang(), alasan=_alasan_http(response))
                return None

            file_id = response.json().get("file")
            if not file_id:
                catat_percobaan("uploadcare", False, kode_http=200, waktu=_sekarang(),
                                alasan="Respons unggah tak memuat id berkas — kontrak API berubah?")
                return None

            # Download compressed version via CDN with quality reduction
            cdn_url = f"https://ucarecdn.com/{file_id}/-/quality/smart/-/format/jpeg/"
            dl_response = await client.get(cdn_url)
            if dl_response.status_code == 200:
                await increment_quota("uploadcare")      # operasi proses CDN
                catat_percobaan("uploadcare", True, waktu=_sekarang())
                return dl_response.content
            else:
                logger.warning(f"Uploadcare CDN error: {dl_response.status_code}")
                catat_percobaan("uploadcare", False, kode_http=dl_response.status_code,
                                waktu=_sekarang(), alasan=f"CDN menolak: {_alasan_http(dl_response)}")
                return None
    except Exception as e:
        logger.warning(f"Uploadcare error: {e}")
        if _mungkin_ditagih(e):
            await increment_quota("uploadcare")
        catat_percobaan("uploadcare", False, waktu=_sekarang(),
                        alasan=f"Tidak dapat menghubungi layanan: {type(e).__name__}: {e}")
        return None


# ============================================================================
# MAIN COMPRESSION FUNCTION (Fallback Chain)
# ============================================================================
def _tipe_hasil(data: bytes) -> str:
    """Content-type dari bita hasil — bukan dari ekstensi, bukan dari label.

    Satu-satunya sumber kebenaran yang tak bisa berbohong. Dipakai bersama
    `gerbang_media._sniff_gambar`; keduanya diuji agar tak berbeda jawaban.
    """
    b = bytes(data[:16])
    if b.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if b.startswith(b"GIF87a") or b.startswith(b"GIF89a"):
        return "image/gif"
    if b.startswith(b"RIFF") and bytes(data[8:12]) == b"WEBP":
        return "image/webp"
    return "image/jpeg"


# Fungsi kompresi per layanan JARINGAN. `pillow` sengaja TIDAK di sini: ia
# jaring terakhir yang tak pernah mengembalikan None dan tak berkuota, jadi
# perlakuannya berbeda (dipanggil setelah seluruh rantai gagal).
_FUNGSI_KOMPRESI = {
    "tinify": compress_with_tinify,
    "compresto": compress_with_compresto,
    "uploadcare": compress_with_uploadcare,
}


async def auto_compress_image(image_data_b64: str) -> tuple:
    """
    Auto-compress image using fallback chain:
    Tinify → Compresto → Uploadcare → Pillow (local)
    Returns: (compressed_b64, method, original_size, compressed_size)
    """
    try:
        if ',' in image_data_b64:
            _, encoded = image_data_b64.split(',', 1)
        else:
            encoded = image_data_b64

        image_bytes = base64.b64decode(encoded)
        original_size = len(image_bytes)

        # CHAIN: Tinify → Compresto → Uploadcare → Pillow
        #
        # Urutannya diambil dari `kompresi_rantai.URUTAN` — SATU sumber
        # kebenaran yang dipakai bersama indikator kuota di layar. Dulu daftar
        # ini ditulis ulang di sini; rantai dan indikatornya lalu bisa berbeda
        # tanpa ada yang menyadarinya. Uji anti-drift menagih keduanya sejalan.
        sudah_optimal = False
        for method_name in URUTAN:
            compress_fn = _FUNGSI_KOMPRESI.get(method_name)
            if compress_fn is None:
                continue    # "pillow" bukan layanan jaringan — ditangani di bawah
            compressed = await compress_fn(image_bytes)
            if compressed and len(compressed) >= original_size:
                # Layanan BERHASIL tetapi foto tak bisa diperkecil: foto sudah
                # optimal. Mencoba layanan berikutnya hanya membakar kuota
                # Compresto/Uploadcare tanpa hasil — salah satu jalan "1
                # terhitung di Compresto padahal Tinify masih bersaldo".
                sudah_optimal = True
                break
            if compressed and len(compressed) < original_size:
                compressed_b64 = base64.b64encode(compressed).decode('utf-8')
                # Tipe diambil dari BITA HASIL. Label `image/jpeg` yang
                # dulu dikeraskan di sini berbohong ketika cabang alfa
                # `compress_with_pillow` mengembalikan PNG — dan label itulah
                # yang mengisi `metadata.content_type` di puluhan titik tulis,
                # sehingga penyaji mengirim header yang salah.
                return (f"data:{_tipe_hasil(compressed)};base64,{compressed_b64}",
                        method_name, original_size, len(compressed))

        # Final fallback: Pillow (always works).
        #
        # `asyncio.to_thread` BUKAN kerapian: Pillow itu CPU-bound dan dulu
        # dipanggil LANGSUNG di dalam coroutine ini — membekukan event loop
        # selama tiap unggahan foto, sementara jalur Tinify di atas sudah
        # dilempar ke thread sejak lama. Gejalanya tampak seperti "server
        # lambat", bukan seperti kompresi yang memblokir.
        compressed = await asyncio.to_thread(compress_with_pillow, image_bytes)
        if sudah_optimal and len(compressed) >= original_size:
            # Foto yang sudah optimal tak dibengkakkan ulang oleh Pillow.
            return image_data_b64, "none", original_size, original_size
        compressed_b64 = base64.b64encode(compressed).decode('utf-8')
        return (f"data:{_tipe_hasil(compressed)};base64,{compressed_b64}",
                "pillow", original_size, len(compressed))

    except Exception as e:
        logger.error(f"Auto-compress failed: {e}, using original")
        return image_data_b64, "none", 0, 0


# ============================================================================
# API ENDPOINTS
# ============================================================================
class CompressRequest(BaseModel):
    image_data: str

class CompressResponse(BaseModel):
    success: bool
    compressed_data: Optional[str] = None
    original_size: int = 0
    compressed_size: int = 0
    method: str = "none"
    error: Optional[str] = None


@media_router.post("/compress-image", response_model=CompressResponse)
async def compress_image(request: CompressRequest, _user: dict = Depends(require_user)):
    """Compress image using fallback chain: Tinify → Compresto → Uploadcare → Pillow"""
    try:
        compressed_b64, method, original_size, compressed_size = await auto_compress_image(request.image_data)
        return CompressResponse(
            success=True,
            compressed_data=compressed_b64,
            original_size=original_size,
            compressed_size=compressed_size,
            method=method,
        )
    except Exception:
        # Never leak internal exception detail to the client; log it server-side.
        logger.exception("Compression error")
        return CompressResponse(success=False, error="Gagal mengompres gambar")


@media_router.get("/compression-stats")
async def get_compression_stats(_user: dict = Depends(require_user)):
    """Get current Tinify compression usage stats (backward compatible)."""
    q = await status_tinify()
    return {
        "tinify_available": q["tersedia"],
        "tinify_api_key_set": bool(TINIFY_API_KEY),
        "monthly_limit": 500,
        "compressions_this_month": q["used"],
        "remaining": q["remaining"],
        "status": q["status"],
    }


@media_router.get("/photo-compression-progress")
async def get_photo_compression_progress(_user: dict = Depends(require_super_admin)):
    """Progres optimasi tersimpan, khusus admin utama; tidak membakar kuota."""
    from webp_converter import ringkasan_progres
    return await ringkasan_progres()


def _terapkan_penolakan(ringkas: dict, quota: dict) -> dict:
    """Bawa penolakan penyedia (habis / ditahan) ke ringkasan layar."""
    if not ringkas.get("terpasang"):
        return ringkas
    ditahan = _ditahan_sampai(quota)
    if ditahan:
        ringkas.update({
            "status": "sementara", "available": False, "tersedia": False,
            "ditahan_sampai": ditahan.isoformat(),
            "kode_http": quota.get("ditahan_kode"),
            "alasan": (f"Batas laju penyedia — ditahan sampai {ditahan.strftime('%H:%M')} UTC; "
                       "sementara memakai layanan berikutnya")})
    elif quota.get("ditutup_penyedia") and ringkas.get("remaining", 1) <= 0:
        reset = ringkas.get("reset_berikut")
        sampai = (f" sampai {_tanggal_id(date.fromisoformat(reset))}" if reset else "")
        ringkas.update({
            "status": "kuota", "available": False, "tersedia": False,
            "kode_http": quota.get("ditutup_penyedia"),
            "alasan": (f"Penyedia menyatakan batas paket tercapai — memakai layanan "
                       f"berikutnya{sampai}")})
    elif ringkas.get("terpasang") and ringkas.get("remaining", 1) <= 0 and ringkas.get("reset_berikut"):
        # Habis menurut penghitung lokal (penyedia belum sempat menolak).
        ringkas.update({
            "status": "kuota", "available": False, "tersedia": False,
            "alasan": (f"Kuota {ringkas.get('satuan', '')} siklus ini habis — memakai layanan "
                       f"berikutnya sampai {_tanggal_id(date.fromisoformat(ringkas['reset_berikut']))}")})
    return ringkas


def _info_siklus(service: str) -> dict:
    """Satuan + siklus tagihan untuk panel: "reset 23 Des" harus sama dengan
    tanggal di situs penyedia, bukan selalu tanggal 1."""
    _, mulai, reset = periode_layanan(service)
    return {"satuan": SATUAN_KUOTA.get(service, "kompresi"),
            "periode_mulai": mulai.isoformat(), "reset_berikut": reset.isoformat(),
            "tanggal_siklus": _tanggal_siklus(service)}


@media_router.get("/compression-quotas")
async def get_all_compression_quotas(_user: dict = Depends(require_user)):
    """Get quota status for ALL compression services."""
    month = await get_current_month()
    quotas = []

    # Tinify — SATU BAR untuk seluruh kunci (permintaan pemilik 30 Nov 2026:
    # "cukup buat 1 bar saja dengan jumlah seluruh quota, akan tetapi berikan
    # garis pada ruas barnya"). Batas = 500 × jumlah kunci; `segmen` membawa
    # pemakaian tiap kunci supaya layar menggambar satu ruas per akun — terlihat
    # sudah sampai kunci ke berapa. Rantai tetap memakai kunci berikutnya hanya
    # bila kunci sebelumnya habis (lihat tinify_service.optimalkan).
    from tinify_service import status_kuota_semua
    from kompresi_rantai import periode_tagihan
    _, reset_tinify = periode_tagihan(datetime.now(timezone.utc).date(), 1)
    akun_tinify = await status_kuota_semua()
    batas_akun = SERVICE_LIMITS["tinify"]
    segmen = [{"urutan": q["urutan"], "akhiran_kunci": q.get("akhiran_kunci", ""),
               "used": q["used"], "limit": batas_akun, "remaining": q["remaining"],
               "status": q["status"], "tersedia": q["tersedia"]} for q in akun_tinify]
    terpakai = [g["used"] for g in segmen if g["used"] is not None]
    tersedia_tinify = any(g["tersedia"] for g in segmen)
    if tersedia_tinify:
        status_tinify_gab = "ok"
    elif segmen and all(g["status"] == "kuota" for g in segmen):
        status_tinify_gab = "kuota"
    else:
        status_tinify_gab = next((g["status"] for g in segmen if g["status"] != "kuota"),
                                 "tidak_tersedia")
    quotas.append({
        "service": "tinify",
        "name": "Tinify",
        "used": sum(terpakai) if terpakai else None,
        "limit": batas_akun * max(1, len(segmen)),
        "remaining": sum(g["remaining"] for g in segmen),
        "tersedia": tersedia_tinify, "available": tersedia_tinify,
        "status": status_tinify_gab,
        "terpasang": bool(segmen),
        "segmen": segmen,
        "alasan": {"sementara": "Kuota belum dapat dipastikan; kompresi memakai layanan berikutnya",
                   "tidak_tersedia": "Tinify belum tersedia atau kunci ditolak",
                   "kuota": (f"Kuota seluruh kunci Tinify habis — memakai layanan berikutnya "
                             f"sampai {_tanggal_id(reset_tinify)}")}.get(status_tinify_gab, ""),
        "satuan": "kompresi", "reset_berikut": reset_tinify.isoformat(),
        "month": month,
        "anggaran_konservatif": True,
    })

    # Compresto
    # `available` DULU berarti "env var terisi" — kebohongan yang membuat layar
    # tampak sehat sementara kompresinya tak pernah jalan. Kini ia berarti
    # "percobaan terakhir memang berhasil", dan sebab kegagalan ikut dibawa
    # sampai ke layar (lihat kompresi_diagnostik.py).
    compresto_quota = await get_quota("compresto")
    r = ringkas_layanan("compresto", bool(COMPRESTO_API_KEY),
                        compresto_quota["used"], SERVICE_LIMITS["compresto"])
    r.update({"name": "Compresto", "available": r["tersedia"],
              "terpasang": bool(COMPRESTO_API_KEY), "month": month, **_info_siklus("compresto")})
    quotas.append(_terapkan_penolakan(r, compresto_quota))

    # Uploadcare
    uploadcare_quota = await get_quota("uploadcare")
    r = ringkas_layanan("uploadcare", bool(UPLOADCARE_PUBLIC_KEY),
                        uploadcare_quota["used"], SERVICE_LIMITS["uploadcare"])
    r.update({"name": "Uploadcare", "available": r["tersedia"],
              "terpasang": bool(UPLOADCARE_PUBLIC_KEY), "month": month, **_info_siklus("uploadcare")})
    quotas.append(_terapkan_penolakan(r, uploadcare_quota))

    # Pillow (always available, unlimited)
    quotas.append({
        "service": "pillow",
        "name": "Lokal (Pillow)",
        "used": 0,
        "limit": -1,  # Unlimited
        "remaining": -1,
        "available": True,
        "terpasang": True,   # jaring terakhir — selalu ada, tanpa kuota
        "month": month,
    })

    # Layanan yang AKAN melayani permintaan berikutnya.
    #
    # Dihitung di server, bukan di layar, karena hanya di sinilah syarat
    # sesungguhnya diketahui — dan supaya jawabannya tak bisa berbeda antara
    # rantai dan indikatornya. Ini BUKAN `available`: `available` menjawab
    # "sudah terbukti berhasil sejak proses ini hidup" (catatan diagnostik di
    # memori, hangus tiap restart). Indikator kuota yang memakainya menampilkan
    # 0/500 milik Tinify padahal Compresto masih menyisakan ratusan — laporan
    # lapangan yang memunculkan perubahan ini.
    # Counter diketahui tetapi provider sedang ditahan/gagal → jangan mengaku
    # Tinify akan dipakai. Kuota historis tetap ditampilkan apa adanya.
    # Layanan yang sedang DITAHAN penyedia (429) juga dilewati, sama seperti
    # rantainya — supaya "dipakai" tak menempel pada layanan yang menolak.
    pilihan_aktif = [q for q in quotas
                     if (not q["service"].startswith("tinify") or q["available"])
                     and not q.get("ditahan_sampai")]
    return {"quotas": quotas, "month": month,
            "aktif": layanan_aktif(pilihan_aktif), "urutan": list(URUTAN)}
