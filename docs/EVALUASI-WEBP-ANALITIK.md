# Evaluasi WebP dan analitik aset

13 Desember 2026 · Pengukuran lokal · Pillow 13.0.0 dan libwebp 1.6.0

## Keputusan

Pertahankan MongoDB dan agregasi sesuai permintaan untuk dasbor saat ini. Gunakan WebP lossless untuk grafis yang terdeteksi dan pengodean lossy satu kali untuk foto. Prioritaskan keterbacaan label dan keutuhan data. Ukur kapasitas layanan dengan beban yang representatif sebelum menambah indeks, koleksi ringkasan, atau layanan analitik terpisah.

## Mutu WebP

Ukuran dalam byte. Galat tepi adalah RMSE kanal RGB pada piksel yang luminansinya berbeda minimal 40 dari piksel di sebelah kiri atau atas. Nilai lebih rendah menandakan reproduksi warna di tepi lebih dekat dengan sumber. Gambar transparan dikompositkan di atas putih untuk pengukuran ini. Verifikasi aplikasi memeriksa alfa secara terpisah.

| Sampel | Sumber | Pillow lama Q82 | Pillow baru | CDN Tinify | Galat tepi lama / baru / CDN |
| --- | ---: | ---: | ---: | ---: | --- |
| Label sintetis 12–20 px | 18.367 | 12.446 | 9.252 | — | 17,778 / 0 / — |
| Foto PNG transparan | 1.703.351 | 177.266 | 155.684 | 141.626 | 4,867 / 5,752 / 6,701 |
| Grafis bg-removal | 175.250 | 69.550 | 50.804 | 42.088 | 9,346 / 0 / 4,626 |
| Grafis jxl | 166.571 | 65.728 | 51.834 | 41.006 | 9,123 / 0 / 4,136 |
| Tekstur JPEG aplikasi | 108.051 | 51.022 | 59.092 | — | 4,455 / 3,877 / — |

Pada foto PNG, Q78 menghemat 90,86% dan menghasilkan RMSE RGB 2,989. Q82 lama menghasilkan 2,600 dan CDN 3,375. Q75 mendekati ukuran CDN dengan RMSE 3,280. Q78 dipilih agar ada ruang untuk detail. Pada JPEG yang sudah pernah dikompresi, Q85 menurunkan RMSE dari 2,204 ke 2,013 dengan tambahan 8.070 byte. Hasil dapat berbeda pada kamera, cahaya, isi dan versi codec lain.

Pada kedua grafis dan label sintetis, RMSE RGB dan galat tepi hasil baru sama dengan nol. Tesseract membaca semua angka kode barang, NUP dan ruang pada lima baris label dengan hasil sama seperti sumber. Uji Chromium memeriksa jalur ImageBitmap dan cadangan HTMLImageElement. Ukuran lama pada tabel merupakan hasil encoder sebelum keputusan penyimpanan.

Tiga gambar pembanding berasal dari [foto](https://tinypng.com/assets/main/1765382568-initial.png), [grafis bg-removal](https://tinypng.com/assets/main/1794309629-bg-removal.png) dan [grafis jxl](https://tinypng.com/assets/main/1794311121-jxl.png). Varian [CDN Tinify](https://b4bkdh6p.tinifycdn.com/assets/main/1765382568-initial.png?format=webp) diambil dengan nama yang sama dan parameter `format=webp`. Angka ini hanya berlaku untuk respons CDN yang diukur. Tidak ada foto aset yang diunggah atau kuota API yang dipakai.

### Menjalankan evaluasi

Dari akar proyek dengan dependensi backend terpasang, gunakan perintah berikut. Untuk pembanding opsional, letakkan misalnya `label.webp` dalam folder pembanding untuk sumber `label.png`. Skrip membaca berkas lokal dan menghasilkan JSON per baris. Opsi Chromium menggunakan dependensi pengembangan dan label sintetis. Uji ini memeriksa dua jalur unggah, perubahan format saat ukuran dibatasi dan pembuatan thumbnail.

```sh
python scripts/evaluasi_webp.py frontend/src/assets/tekstur-cair-login.jpg
python scripts/evaluasi_webp.py --chromium /usr/bin/chromium
python scripts/evaluasi_webp.py --pembanding /tmp/pembanding /tmp/sumber/label.png
```

### Alur penyimpanan

1. Peramban membatasi sisi panjang menjadi 1.920 px dan menargetkan 900 KiB. PNG diprioritaskan untuk grafis PNG/WebP yang muat. Jika perlu, peramban mencoba WebP lalu JPEG bila WebP tidak tersedia. Detail yang sudah hilang pada sumber tidak dapat dipulihkan.
2. Saat unggah, Pillow menjaga PNG, mempertahankan WebP, dan tidak lagi mengurangi resolusi JPEG hanya karena ukurannya melewati 500 KiB. JPEG memakai tabel kuantisasi asal atau Q90 untuk berkas besar, dengan subsampling asal. Batas validasi unggahan tetap berlaku.
3. Konverter latar memproses foto GridFS dan inline setelah pemeriksaan sumber. Saat Tinify tidak tersedia atau kuota habis, Pillow memakai sampel maksimum 160 × 160 untuk memilih profil. Gambar utama tetap beresolusi penuh. Palet, jumlah warna terbatas atau satu warna yang mendominasi minimal 30% area terlihat menjadi petunjuk grafis. Ini heuristik, sehingga teks kecil di tengah foto bisa tetap masuk jalur lossy.
4. `WEBP_LOKAL_KUALITAS` kosong memilih profil otomatis. Nilai 1–100 menimpa mutu lossy saja. Profil ICC dan kanal alfa dijaga. Orientasi EXIF yang belum dinormalisasi, CMYK, animasi atau PNG 16 bit dilewati encoder lokal. Grafis PNG/WebP harus mempertahankan setiap piksel terlihat. Untuk foto, batas RMS per kanal tetap 12 secara global dan 24 per blok 128 × 128.
5. Worker menolak hasil yang menghemat kurang dari 1% atau gagal verifikasi. Verifikasi kandidat lokal yang sama cukup sekali. GridFS tetap dibaca balik sebelum referensi dipindah dengan pemeriksaan versi. Konversi lokal tidak mengulang WebP menjadi WebP. Data lama tidak ditulis ulang oleh evaluasi ini.

## Kontrak data dasbor

Satu dokumen aset dalam lingkup akun dan kegiatan dihitung satu kali. Foto, checklist dan dokumen tidak menambah jumlah. Kode barang dan NUP disimpan sebagai teks. Harga diproyeksikan dari `purchase_price` menggunakan `ekspresi_harga` dan dihitung dengan Decimal128. Harga kosong, tidak sah atau nonfinite dibaca sebagai nol sesuai kontrak lama. Nilai negatif historis dipertahankan.

| Pembaca | Lingkup | Semantik |
| --- | --- | --- |
| `/assets/stats` | Filter daftar aktif dan satker | Total dan nilai eksak dari seluruh hasil filter |
| `/assets/analytics` | Kegiatan dan satker | `total_assets` sebelum pembatasan peringkat, perincian per dimensi |
| Snapshot luring | Baris yang lolos filter lokal | Parser harga sama dengan filter lokal. Akumulator desimal 34 digit lintas batch dan format eksak untuk kartu |

Pada kartu luring, `decimal.js` memakai pembulatan ke genap dan 34 digit signifikan. Data pada setiap batch diteruskan ke akumulator yang sama. Nilai yang sudah dibulatkan oleh sumber sebelum masuk snapshot tetap terbatas pada presisi sumber. Jika hasil melebihi jangkauan, kartu menampilkan peringatan.

Aturan di `backend/asset_analytics.py` menjadi acuan nama kolom, label kosong, peringkat dan serialisasi. Urutan seri memakai nama menaik ketika nilai utama sama. Nama dipangkas sebelum pengelompokan. Kategori kosong digabung sebagai “Lainnya” dan dimensi kosong lain sebagai “Tidak Diketahui”.

| Kunci API | Sumber | Maksimum | Urutan |
| --- | --- | ---: | --- |
| `by_category` | `category` | 15 | Jumlah menurun, dengan nilai |
| `by_condition` | `condition` | 20 | Jumlah menurun |
| `by_status` | `status` | 20 | Jumlah menurun |
| `by_location` | `location` | 10 | Jumlah menurun |
| `by_eselon` | `eselon1` | 10 | Nilai menurun |

Diagram kategori menggunakan delapan kategori terbanyak ditambah sisa dari `total_assets`. Batang nilai mengikuti kategori teratas yang sama. Kartu daring dan keterangan nilai memakai `total_value_exact` atau `value_exact` jika tersedia. Angka untuk menggambar sumbu tetap berupa nilai pendekatan. Respons lama dibatalkan saat kegiatan berubah. Cache analitik memakai sidik kueri setelah pembatasan akses dan TTL 120 detik.

## Performa dan prioritas berikutnya

Pada MongoDB 7.0.30 lokal, 20.000 aset sintetis dibagi dua kegiatan. Satu permintaan memilih 10.000 aset dengan indeks `activity_id`. Kedua query memeriksa 10.000 kunci dan dokumen. Median delapan pengukuran bergantian dari klien lokal turun dari 262,5 ms ke 245 ms. Mesin juga menjalankan tes lain sehingga selisih ini belum membuktikan perbaikan latensi produksi. Manfaat yang pasti adalah satu ekspresi harga sebelum percabangan, satu agregasi, peringkat stabil dan penyebut yang lengkap.

Build produksi lokal berhasil. Ukuran setelah gzip untuk JavaScript utama 163,63 kB, modul dasbor aset 149,93 kB dan CSS utama 41,25 kB. JavaScript utama bertambah 13,61 kB dibanding hasil build yang sudah tersimpan di mesin ini. Perbandingan ini belum mengisolasi satu perubahan. Peta sumber menunjukkan `decimal.js` dimuat saat aplikasi memuat pengelola snapshot, sedangkan panel grafik, kompresi gambar dan GeoTIFF berada di modul terpisah. Grafik sudah dimuat sesuai permintaan saat panel dibuka.

- Ukur waktu interaksi pertama pada HP kelas rendah dan cache kosong. Kandidat berikutnya adalah pemisahan pengelolaan pemilik snapshot dari pemrosesan harga agar halaman masuk lebih ringan. Sebelum mengubahnya, uji akses luring sejak aplikasi dibuka dan pastikan data akun sebelumnya tetap dibersihkan saat ganti pengguna.
- Ukur p50 dan p95 permintaan analitik berdasarkan rentang jumlah aset dan cache hit/miss. Periksa jumlah dokumen yang dibaca dan biaya konversi harga pada cache miss sebelum menambah indeks.
- Catat ukuran sumber dan hasil, waktu CPU, profil dan alasan penolakan sebagai agregat per hari. Pisahkan throughput foto dari jumlah percobaan ulang. Hindari nama berkas, NIP, koordinat dan isi foto dalam metrik.
- Perluas evaluasi dengan sampel anonim label kecil di lapangan, foto malam dan dokumen campuran. Ukur OCR dan ukuran hasil per kelompok. Lacak kesalahan harga serta proporsi label kosong agar perbaikan kualitas data bisa ditargetkan.
- Uji pemulihan cadangan pada host terpisah dan ukur beban di staging. Belum ada pengukuran produksi dalam evaluasi ini.

## Pemeriksaan kode frontend

Pengukuran 13 Desember 2026 menggunakan Node 22.23.2 dan Yarn 1.22.22. Ultracite 8.3.2 memuat ESLint 10.17.0 dengan preset core, React dan Jest, Prettier 3.10.2 dengan plugin Tailwind, serta Stylelint 18.2.0. Pengaturan referensi variabel, JSX, globals pengujian dan Hooks proyek tetap berlaku. Opsi type-aware dan js-plugins tidak diaktifkan.

| Pemeriksaan | Hasil |
| --- | --- |
| `yarn lint` sesuai CI | Lulus |
| `CI=false yarn build` | Lulus |
| `npx ultracite doctor` | 12 lulus, 0 peringatan, 0 gagal |
| `npx ultracite check` pada grafik-aset.js, grafik-aset.test.js, statistikAset.js dan imageCompression.js | Lulus |
| `npx ultracite check` seluruh frontend | 49.133 temuan ESLint, 328 temuan Stylelint dan 675 berkas perlu diformat Prettier |

Jumlah temuan lint adalah jumlah pelanggaran aturan. Satu baris dapat melanggar beberapa aturan. Lima aturan terbanyak ialah `no-magic-numbers` (9.751), `jest/padding-around-all` (3.541), `camelcase` (3.349), `curly` (3.285) dan `jest/padding-around-expect-groups` (3.251).

Percobaan `npx ultracite fix` menyeluruh pada salinan kerja mengubah 688 berkas sumber. Pengujian setelah perubahan massal menemukan ketidakcocokan dengan lingkungan Jest dan pengujian yang membaca kode sumber secara literal. Hanya perbaikan yang diperiksa yang diterapkan ke cabang kerja. Prioritas migrasi berikutnya adalah masalah perilaku pada Hooks dan tampilan, lalu pemformatan bertahap per modul. Perubahan nama harus menjaga nama kolom API dan data luring. [Panduan menjalankan pemeriksaan](../frontend/README.md#pemeriksaan-kode).

## Cakupan verifikasi lokal

- Semua 2.864 tes frontend lulus setelah pengulangan tes yang kehabisan waktu, dengan batas waktu bawaan. Build produksi dan pemeriksaan kredensial lulus.
- Dari 6.839 tes unit backend, 6.837 lulus pada putaran penuh dengan dependensi proyek. Tes denyut pekerjaan lulus pada pengulangan terpisah. Tes HTTP yang dilewati pada profil standar lulus dengan Locust 2.37.14 sesuai profil pengujian beban.
- Dari 158 tes kontrak API, 156 lulus pada putaran pertama. Tes pembatalan cache dan antrean ekspor lulus saat diulang dengan Redis 7.4.2 dan MongoDB 7.0.30 lokal. Kedua layanan sementara telah dihentikan.
- Hasil di atas menggabungkan beberapa putaran. Pengujian memakai data sintetis, aset publik pembanding dan tekstur aplikasi. Belum ada pengukuran beban produksi atau migrasi foto aset yang sudah tersimpan.

## Tindak lanjut pada antrean kamera

Saat koneksi putus atau layanan kompresi tidak merespons, formulir aset memeriksa dimensi dan ukuran hasil kamera sebelum memakai canvas lagi. JPEG, PNG dan WebP yang sudah memenuhi batas 1.920 piksel dan 900 KiB dipertahankan byte demi byte pada tahap ini. Unggahan awal tetap melalui pemrosesan orientasi dan batas ukuran. Pengujian mencakup tiga format, foto yang melampaui salah satu batas dan permintaan enkode ulang eksplisit.
