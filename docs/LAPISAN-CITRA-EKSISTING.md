# Lapisan Eksisting pada Peta

Peta dasar OpenStreetMap di kawasan yang sedang dibangun tertinggal dari kondisi
lapangan. Lapisan eksisting menumpangkan dua hal di atasnya, dan bisa ditampilkan
atau disembunyikan kapan saja:

- **Citra**: foto udara terbaru (GeoTIFF drone/ortofoto).
- **Gambar**: titik, garis, dan area yang digambar langsung di peta, lengkap dengan
  warna, tebal, opasitas, dan label.

## Cara pakai (admin)

**Hierarki Spasial → Lapisan Eksisting.**

1. **Unggah citra** → pilih `.tif` atau `.tiff`, periksa nama dan tanggal rekam,
   lalu tekan **Unggah**. Simpan tab aplikasi tetap terbuka selama pengiriman.
   Anda boleh menutup dialog atau berpindah halaman di dalam aplikasi.
2. **Gambar baru** → beri nama → editor terbuka di atas citra. Pakai tombol di kiri
   peta untuk menggambar titik, garis, atau area. Ketuk objek untuk mengatur warna,
   tebal, opasitas, putus-putus, warna isi, dan labelnya (teks, warna, ukuran, tebal,
   garis tepi, posisi).
3. **Urutan**: tombol ▲/▼ per jenis; yang di atas tampil paling depan. Gambar selalu
   di atas citra.
4. **Sakelar** menampilkan/menyembunyikan lapisan untuk semua pengguna.

5. Tombol **Unduh** tersedia untuk admin pengelola lapisan. GeoTIFF asli tersedia selama 24 jam setelah citra siap. Setelah itu, unduhan tersedia dalam ZIP berisi ubin XYZ
   dan `metadata.json` dengan batas dan rentang zoom. Gambar menjadi GeoJSON
   WGS84 berisi geometri, gaya dan label.

## Melanjutkan unggahan

- Aplikasi memeriksa isi berkas secara bertahap, kemudian mengirim potongan 4 MiB.
  Angka mengunggah menunjukkan byte yang telah dikonfirmasi server.
  Gunakan **Jeda** dan **Lanjutkan** untuk menghentikan sementara pengiriman.
- Saat jaringan putus, percobaan diulang dengan jeda hingga 30 detik.
  Progres pemeriksaan dan pengiriman dihitung sebagai aktivitas. Menunggu jaringan
  tidak memperpanjang sesi. Setelah sesi habis, masuk lagi dengan akun dan satker
  awal. Sistem melanjutkan dari bagian terakhir yang diterima.
- Peramban dapat menangguhkan tab latar. Setelah tab ditutup atau perangkat
  mati, buka aplikasi kembali. Aplikasi memulihkan berkas bila izin baca masih
  berlaku. Jika diminta, pilih berkas asli di **Lapisan Eksisting → Lanjutkan**.
  Pemeriksaan isi diulang secara lokal untuk mencegah dua berkas tercampur.
- Setelah berkas lengkap, server mengolah ubin meskipun tab ditutup. Saat
  pengolahan terhenti karena ruang kurang, kosongkan ruang lalu pilih
  **Proses ulang**. Bila sumber rusak, hapus unggahan dan pilih berkas yang benar.
  **Hapus** menghilangkan sumber, progres dan ubin lapisan.

Pengguna menyalakan lapisan lewat tombol **Eksisting** di Peta Aset, atau tombol
satelit di Peta Kolaborasi, Editor Denah, dan Lokasi Temuan.

## Berkas citra yang diterima

GeoTIFF atau BigTIFF dengan georeferensi internal yang dapat diproyeksikan
ke Web Mercator oleh Rasterio. Contohnya UTM 50S (EPSG:32750) untuk IKN,
WGS84 (EPSG:4326) dan Web Mercator (EPSG:3857). Utamakan COG atau TIFF
bertile dengan overview internal agar pembacaan blok tetap efisien.
Lampiran terpisah seperti `.tfw` tidak dibaca. Gunakan RGB, abu-abu,
alfa 8/16 bit tanpa tanda, atau palet 8 bit. Maksimal 16 kanal dan 256 GiB
per berkas, dibatasi pula oleh ruang kosong server. Sumber asli tetap utuh.

Batas satu citra adalah **60.000 ubin**. Bila lebih, zoom maksimum diturunkan
otomatis (resolusi dikorbankan, wilayahnya tidak). Sebagai gambaran, citra 5 cm
seluas 5×5 km menjadi zoom 20 (±15 cm per piksel di layar).

## Cara kerjanya

| Bagian | Lokasi |
|---|---|
| Registri, unggah & sajikan ubin | `backend/routes/peta_lapisan.py`, validasi `backend/peta_lapisan_utils.py`, koleksi `peta_lapisan` |
| Proyeksi (UTM ↔ WGS84 ↔ Web Mercator, ubin XYZ) | `frontend/src/lib/proyeksiCitra.js` (murni, teruji silang dengan pustaka `utm`) |
| Pratinjau metadata dan pengiriman | `frontend/src/lib/ubinCitra.js`, `frontend/src/lib/unggah-citra.js` |
| Penyimpanan dan unduhan | `backend/citra_transfer.py` |
| Antrean dan pengolahan ubin | `backend/citra_worker.py`, `backend/citra_raster.py` |
| Gambar & label | `frontend/src/lib/gambarPeta.js`, editor `frontend/src/components/spasial/EditorGambarPeta.jsx` |
| Tampil di peta | `frontend/src/lib/lapisanCitra.js` (pane citra z 250, gambar z 390, label z 395; pin aset 600) |

- **Integritas.** Satu UUID untuk memulai unggahan, termasuk saat permintaan
  diulang. Server memeriksa SHA-256 tiap potongan dan rantai hash seluruh
  berkas. Posisi baru dicatat di MongoDB setelah `fsync`. Konfirmasi yang
  hilang dapat diminta ulang tanpa menulis byte yang sama dua kali.
- **Antrean.** Urutan fase `unggah → antre → proses → siap` disimpan pada
  `peta_lapisan.transfer`. Fase `gagal` menyimpan alasan dan dapat diulang.
  Operasi tulis dilindungi kunci berkas POSIX. Semua worker aplikasi harus
  menggunakan direktori yang sama di VPS Linux. Saat restart, antrean
  melanjutkan pekerjaan dari progres yang tersimpan. Ubin jadi ditulis atomik.
- **Beban.** Satu proses raster berprioritas rendah per VPS, satu utas GDAL,
  batas ruang alamat 1,5 GiB dan cache GDAL 64 MiB. Rasterio menggunakan GDAL
  dari wheel Python terkunci. Zoom tertinggi dibaca per jendela 256 × 256
  piksel. Zoom lebih rendah disusun dari empat ubin anak.
- **Penyimpanan.** Direktori privat `AMAN_UBIN_DIR` (bawaan
  `backend/data_ubin`) menampung `<id>/sumber.tif` beserta ubin
  `<id>/z/x/y.webp`. Sisakan minimal 3 GiB dan ruang untuk ubin. Pembersihan otomatis memeriksa berkas setiap lima menit. GeoTIFF asli
  dilepas setelah 24 jam bila jumlah dan ukuran total ubin cocok dengan
  registri. Ubin lapisan siap tetap tersimpan. Unggahan terputus atau gagal
  kedaluwarsa setelah 30 hari tanpa progres. Antrean dan pekerjaan raster
  yang sedang berlangsung dipertahankan. Direktori
  ini di luar backup aplikasi. Cadangkan terpisah bersama registri MongoDB
  dan pertahankan salinan GeoTIFF asli.

- **Ubin hanya untuk pengguna login.** Token HMAC harian dibagikan lewat daftar
  lapisan, jadi tidak ada kueri DB per ubin. Cache peramban 30 hari (`immutable`):
  citra baru selalu menjadi lapisan baru dengan id baru.
- **Performa peta**: saat lapisan mati, tidak ada permintaan sama sekali. Ubin hanya
  diminta di dalam batas citra. Label gambar tampil mulai zoom yang diatur per lapisan
  (bawaan 15). Gambar dibatasi 2.000 objek / 100.000 titik sudut / 2 MB per lapisan.
- **Label garis "ikut garis"** ditaruh di ruas lurus terpanjang bila teksnya muat
  (teks yang melintasi tikungan tajam sulit dibaca) dan selalu terbaca dari kiri ke
  kanan. Label area ada di tengah area; untuk bentuk cekung, dipakai titik tengah
  potongan terpanjang.

## Hak akses

- **Baca**: semua pengguna login, lintas satker. Citra dan gambar adalah rekaman
  geografis, sama seperti OSM.
- **Tulis**: admin satker pembuatnya atau super-admin. Lapisan buatan super-admin
  tidak bisa diubah admin satker. Ubah memakai versi (OCC).
- **Urutan**: admin mana pun (kosmetik, tercatat di audit).
