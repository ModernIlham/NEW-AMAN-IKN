"""Aturan murni foto untuk kompresi bertahap, tanpa jaringan atau tulis berkas.

Satu persen adalah penghematan TAMBAHAN dibanding foto sebelum putaran ini,
bukan janji bahwa foto akhir tinggal satu persen ukuran unggahan awal.
Hasil yang meragukan ditolak: pemanggil wajib mempertahankan sumbernya.
"""
import io
import math

from PIL import Image, ImageChops, ImageStat


AMBANG_HEMAT_PERSEN = 1.0
MAKS_PIKSEL_FOTO = 40_000_000
KUALITAS_FOTO = 85
KUALITAS_FOTO_PNG = 78

# Penjaga perubahan besar, BUKAN ukuran perseptual/OCR atau bukti bahwa lossy
# identik dengan sumber. Bandingkan SEMUA piksel terlihat tanpa resize/sampling.
# Blok membatasi memori kerja dan mencegah kerusakan lokal tenggelam dalam
# rata-rata seluruh foto. Lebih konservatif = hasil ditolak, sumber tetap utuh.
SISI_BLOK = 128
MAKS_RMS_GLOBAL = 12.0
MAKS_RMS_BLOK = 24.0


def hemat_persen(ukuran_lama: int, ukuran_baru: int) -> float:
    """Persentase penghematan; negatif bila membesar, nol bila input tidak sah."""
    try:
        lama, baru = float(ukuran_lama), float(ukuran_baru)
    except (TypeError, ValueError, OverflowError):
        return 0.0
    if not math.isfinite(lama) or not math.isfinite(baru) or lama <= 0 or baru < 0:
        return 0.0
    hemat = (lama - baru) / lama * 100.0
    return hemat if math.isfinite(hemat) else 0.0


def _buka_foto(data: bytes, *, wajib_webp=False):
    """Periksa struktur lalu dekode penuh; pemanggil menutup objek hasil."""
    if not isinstance(data, (bytes, bytearray)) or not data:
        raise ValueError("Bita foto kosong atau tidak sah")
    # Pustaka lain bisa mengaktifkan LOAD_TRUNCATED_IMAGES secara global:
    # dekoder JPEG Pillow kemudian menyisipkan EOI sendiri saat input habis.
    # Jangan mengubah flag global di worker/thread. Foto JPEG tanpa penutup
    # nyata harus ditahan meskipun dekoder permisif bisa menampilkannya.
    if data[:2] == b"\xff\xd8" and not data.endswith(b"\xff\xd9"):
        raise ValueError("Kontainer JPEG tidak utuh")
    # RIFF menyatakan panjang utuh: jangan menerima WebP terpotong atau data
    # tambahan yang disembunyikan setelah kontainer yang terlihat valid.
    if wajib_webp and (
        len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP"
        or int.from_bytes(data[4:8], "little") + 8 != len(data)
    ):
        raise ValueError("Kontainer WebP tidak utuh")
    with Image.open(io.BytesIO(data)) as pemeriksaan:
        if wajib_webp and pemeriksaan.format != "WEBP":
            raise ValueError("Hasil bukan WebP")
        if (pemeriksaan.width * pemeriksaan.height > MAKS_PIKSEL_FOTO
                or pemeriksaan.width <= 0 or pemeriksaan.height <= 0):
            raise ValueError("Dimensi foto di luar batas pemeriksaan")
        if getattr(pemeriksaan, "is_animated", False) or getattr(pemeriksaan, "n_frames", 1) != 1:
            raise ValueError("Foto animasi tidak boleh dikonversi sebagai satu bingkai")
        # WebP keluaran hanya 8 bit per kanal. Konversi RGBA untuk membandingkan
        # PNG 16-bit atau floating point akan menjepit nilainya dan bisa
        # menyamarkan hilangnya detail; simpan sumber presisi tinggi apa adanya.
        # PNG RGB/RGBA 16-bit dibuka Pillow sebagai RGB/RGBA 8-bit.
        # IHDR menyimpan kedalaman per kanal tepat sesudah lebar dan tinggi.
        if pemeriksaan.format == "PNG" and data[24] > 8:
            raise ValueError("PNG presisi tinggi harus dipertahankan")
        if pemeriksaan.mode not in ("1", "L", "LA", "P", "RGB", "RGBA", "CMYK", "YCbCr"):
            raise ValueError("Presisi warna sumber tidak boleh diturunkan")
        pemeriksaan.verify()
    gambar = Image.open(io.BytesIO(data))
    try:
        gambar.load()
    except Exception:
        gambar.close()
        raise
    return gambar


def sumber_foto_valid(data: bytes) -> bool:
    """Preflight sebelum memakai kuota: foto statis JPEG/PNG/WebP/AVIF utuh.

    Format lain, animasi, atau presisi >8-bit dibiarkan tetap tersimpan utuh;
    jangan baru menolaknya setelah memanggil layanan kompresi berbayar.
    """
    try:
        with _buka_foto(data) as foto:
            return foto.format in {"JPEG", "PNG", "WEBP", "AVIF"}
    except Exception:
        return False


def verifikasi_foto(sumber: bytes, hasil: bytes) -> bool:
    """WebP utuh, resolusi/alfa identik, tanpa perubahan piksel yang besar.

    Transparansi dibandingkan persis, termasuk PNG palet dan gambar opak.
    Selisih RGB ditimbang alfa sehingga warna piksel yang sepenuhnya tidak
    terlihat tidak menyebabkan penolakan. Tidak mengubah orientasi, mengecilkan,
    atau mengodekan ulang salah satu gambar. Jalankan di thread pekerja karena
    dekode dan pemeriksaan piksel bersifat CPU-bound.
    """
    try:
        with _buka_foto(sumber) as awal, _buka_foto(hasil, wajib_webp=True) as akhir:
            if awal.info.get("icc_profile") != akhir.info.get("icc_profile"):
                return False
            if awal.size != akhir.size:
                return False
            # Cegah kompresi lanjutan mengaburkan huruf/garis dari grafis
            # yang sudah disimpan lossless. Periksa piksel terlihat saja.
            grafis = awal.format in ("PNG", "WEBP") and grafis_datar(awal)
            jumlah_kuadrat = [0.0, 0.0, 0.0]
            lebar, tinggi = awal.size
            for y in range(0, tinggi, SISI_BLOK):
                for x in range(0, lebar, SISI_BLOK):
                    kotak = (x, y, min(x + SISI_BLOK, lebar), min(y + SISI_BLOK, tinggi))
                    with awal.crop(kotak).convert("RGBA") as a, akhir.crop(kotak).convert("RGBA") as b:
                        alfa_a, alfa_b = a.getchannel("A"), b.getchannel("A")
                        try:
                            with ImageChops.difference(alfa_a, alfa_b) as beda_alfa:
                                if beda_alfa.getbbox() is not None:
                                    return False
                            if grafis:
                                # Bandingkan juga tepi antialias dengan alfa sekecil 1.
                                # Hanya piksel transparan penuh yang boleh diabaikan.
                                with alfa_a.point(lambda v: 0 if v else 255) as kosong:
                                    a.paste(0, mask=kosong)
                                    b.paste(0, mask=kosong)
                                if a.tobytes() != b.tobytes():
                                    return False
                                continue
                            with a.convert("RGB") as rgb_a, b.convert("RGB") as rgb_b:
                                with ImageChops.difference(rgb_a, rgb_b) as beda:
                                    # Selisih RGB premultiplied-alpha sama pada
                                    # latar apa pun bila alfa kedua gambar sama.
                                    with Image.merge("RGB", (alfa_a, alfa_a, alfa_a)) as bobot:
                                        with ImageChops.multiply(beda, bobot) as terlihat:
                                            statistik = ImageStat.Stat(terlihat)
                                            if max(statistik.rms) > MAKS_RMS_BLOK:
                                                return False
                                            for kanal, kuadrat in enumerate(statistik.sum2):
                                                jumlah_kuadrat[kanal] += kuadrat
                        finally:
                            alfa_a.close()
                            alfa_b.close()
            return max(math.sqrt(v / (lebar * tinggi)) for v in jumlah_kuadrat) <= MAKS_RMS_GLOBAL
    except Exception:
        return False


def grafis_datar(gambar: Image.Image) -> bool:
    """Kenali teks, ikon dan tabel tanpa memperkecil gambar yang akan disimpan.

    Sampel terdekat mempertahankan warna asli garis. Abaikan latar transparan
    agar foto potongan dengan ruang kosong luas tetap diperlakukan sebagai foto.
    """
    if gambar.mode in ("1", "P"):
        return True
    ukuran = (min(160, gambar.width), min(160, gambar.height))
    with gambar.resize(ukuran, Image.Resampling.NEAREST) as sampel:
        with sampel.convert("RGBA") as rgba:
            warna = rgba.getcolors(ukuran[0] * ukuran[1])
    jumlah = [n for n, (_, _, _, alfa) in warna if alfa]
    # Ambang relatif mencegah foto kecil otomatis dianggap grafis.
    terlihat = sum(jumlah)
    return (not terlihat or len(jumlah) <= min(512, terlihat // 8)
            or max(jumlah) >= terlihat * 0.30)


def enkode_webp(data: bytes, kualitas: int | None = None):
    """Kandidat WebP satu kali dari sumber utuh. Pemanggil memeriksa mutu dan ukuran."""
    try:
        with _buka_foto(data) as gambar:
            if gambar.format not in ("JPEG", "PNG") or gambar.mode == "CMYK":
                return None
            if gambar.getexif().get(274, 1) != 1:
                return None  # orientasi sensor tidak boleh hilang saat EXIF dibuang
            profil = gambar.info.get("icc_profile")
            if profil and gambar.mode in ("L", "LA"):
                return None  # profil abu-abu tidak dapat ditempelkan ke RGB
            lossless = grafis_datar(gambar)
            if kualitas is None:
                # JPEG kamera sudah pernah lossy. Beri lebih banyak ruang
                # daripada foto kontinu dari PNG yang belum kehilangan detail.
                kualitas = KUALITAS_FOTO if gambar.format == "JPEG" else KUALITAS_FOTO_PNG
            opsi = {
                "lossless": lossless,
                "quality": 75 if lossless else min(100, max(1, int(kualitas))),
                "method": 4 if lossless else 6,
                "alpha_quality": 100,
                "icc_profile": profil or b"",
            }
            out = io.BytesIO()
            # tRNS juga sah pada PNG RGB dan L. Pillow tidak otomatis
            # menerjemahkan kunci transparansi tersebut menjadi kanal alfa.
            if gambar.mode in ("RGB", "RGBA") and "transparency" not in gambar.info:
                gambar.save(out, format="WEBP", **opsi)
            else:
                with gambar.convert("RGBA") as rgba:
                    rgba.save(out, format="WEBP", **opsi)
            return out.getvalue()
    except (OSError, SyntaxError, ValueError, TypeError, Image.DecompressionBombError):
        return None
