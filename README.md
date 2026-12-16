# AMAN - Aplikasi Manajemen Aset Negara

Rencana teknis terbaru (15 Oktober 2026): [review arsitektur](docs/REVIEW-ARSITEKTUR-2026-10.md),
[29 paket optimasi bertahap](docs/RENCANA-OPTIMASI-SKALABILITAS.md), dan
[panduan eksekusi GPT-6.1 Sol](docs/PANDUAN-EKSEKUSI-GPT-6.1-SOL.md).
Status implementasi dicatat per paket; dokumen rencana tidak menyatakan optimasi sudah dirilis.

> Sistem Inventarisasi Barang Milik Negara (BMN) berbasis web, standar pemerintah Indonesia (SE 17/SE/M/2024 & LKPP 85/2025)

**Versi:** 2.7 (Agustus 2026) — Setiap permohonan aset kini punya register & gerbangnya: gerbang persetujuan KPB untuk transaksi aset (reklasifikasi/KDP/revaluasi final) + persediaan, surat usulan resmi PDF ber-nomor (Nota Dinas Pemindahtanganan/Penghapusan, surat register Penggunaan), dan LIMA register yang dulu hilang total — TGR aset hilang (gerbang SK jalur Tidak Ditemukan), usulan pemanfaatan + perpanjangan (PMK 115/2020), usulan pemusnahan (PMK 83/2016, BA lahir dari usulan), transfer masuk alih status (aset lahir otomatis + jurnal 102), dan henti guna mandiri ber-SK/BA (jurnal 401/402). Ditambah fondasi SIMAK: registry 99 kode mutasi, barang bersejarah, modul KDP (502/503/505+105), amortisasi ATB, dan Persediaan ber-persetujuan KPB (45 kode transaksi + 7 laporan format SAKTI)

---

## Ringkasan

### Portal Pemegang — BMN Saya, otomatis dari BAST

Rumah pengelola: **Penggunaan → Aset per Pemegang → Portal Pemegang**.

**Kamera pemegang:** pada formulir laporan pilih **Kamera & scanner** untuk
memakai kamera inventarisasi (watermark waktu/identitas/GPS, rasio, zoom,
kecerahan, flash dan pilihan lensa sesuai kemampuan perangkat). Panel Laporan
mengisi pengamatan, tidak mengedit data induk. Scan stiker hanya mencocokkan
amanah aktif sendiri; kode ambigu meminta pemilihan NUP, isi laporan tidak
dibuang saat hendak berganti barang. Browser tanpa scanner menyediakan input
kode manual. **Kamera biasa** dihapus; **Pilih file/foto** tetap tersedia.
Rana kamera memerlukan GPS terbaru dengan akurasi **maksimal 8 meter** (nilai
asli, tidak dibulatkan). Fix lebih dari satu menit, izin dicabut, atau GPS belum
tersedia mengunci rana hingga memperoleh fix yang memenuhi syarat; scanner
tetap dapat digunakan. Waktu/GPS merupakan data perangkat yang perlu
ditinjau petugas, bukan penetapan lokasi resmi. Maksimal tiga foto/3 MB;
setelan kamera tidak memakai akun staf. Draf beserta metadata foto tetap
mengikuti persetujuan penyimpanan luring dan batas sesi portal.
Halaman pemegang: **`/bmn-saya`**, tanpa membuat akun staf/password.

**Pemantauan sehari-hari:** BMN Saya menyediakan mode terang/gelap, ringkasan
barang yang diamanahkan, pencarian/saringan, serta laporan terakhir dan arahan
petugas per barang. Kondisi/lokasi pada data induk dibedakan dari pengamatan
yang dilaporkan. Riwayat dapat difokuskan pada satu barang; tidak perlu menerima
ulang amanah yang sudah lengkap melalui BAST.

Portal Pemegang untuk operator/admin menampilkan ringkasan seluruh data sesuai
satker dan pegawai pilihan, pencarian laporan lintas halaman, serta pembaruan
terakhir per penugasan. Angka penugasan adalah **status tercatat**, bukan jumlah
izin akses yang pasti masih berlaku atau penilaian kepatuhan. Pengelolaan email
dan pengecualian lama berada dalam panel lanjutan; aturan validasi BAST, batas
satker, pencabutan akses, dan verifikasi laporan tetap berlaku.

1. Petugas membuat BAST, memilih penerima dari Master Pegawai dan barangnya.
   Untuk operasional unit, setiap PJ hanya menerima barang bagiannya; sisanya
   kepada pihak kedua. Saksi/penanda tangan lain tidak otomatis menjadi pemegang.
2. Setelah seluruh pihak wajib e-sign tervalidasi, PDF terikat dan QR siap,
   **pemegang administratif dan BMN Saya otomatis mengikuti BAST**. Untuk scan
   basah, petugas menyatakan seluruh tanda tangan/lampiran lengkap saat unggah.
   Unggah arsip saja dan draf revisi tidak mengubah amanah. Email unik yang layak
   mendapat akses awal; email kosong/ganda atau akses yang pernah dicabut perlu
   verifikasi admin. Riwayat BAST menampilkan hasil dan pengecualian per barang.
3. Pegawai membuka `/bmn-saya`, meminta tautan email, lalu menekan **Masuk**
   dari browser yang dipakai meminta tautan. Tautan berlaku 15 menit, sekali
   pakai. Jika terbuka pada browser berbeda, minta tautan baru di browser itu.
   Sesi terpisah dari staf; 30 menit tanpa permintaan atau maksimum 8 jam.
4. Penerimaan dari BAST tidak diminta ulang. Pemegang mengirim laporan berkala,
   kerusakan, kehilangan, perbaikan atau pengembalian dengan bukti. Kehilangan
   tidak mewajibkan foto barang saat ini. Kondisi, penggunaan dan lokasi yang
   dilaporkan terpisah dari catatan resmi.
5. Operator/admin membuka antrean, melihat bukti, mencatat hasil pemeriksaan,
   meminta perbaikan atau menolak. Tidak boleh memverifikasi laporan sendiri.
   Perbaikan adalah laporan lanjutan; bukti dan riwayat lama tidak ditimpa.

**Uraian laporan:** berkala dengan kondisi Baik dan status digunakan/tidak
digunakan boleh tanpa catatan. Kerusakan, kehilangan, perbaikan, pengembalian,
berkala dengan kondisi/operasional bermasalah atau belum diketahui, serta
semua klarifikasi laporan sebelumnya wajib uraian minimal 5 karakter.
Label/panduan mengikuti jenis laporan; pengembalian meminta alasan, bukan
kronologi insiden. Draf boleh belum lengkap, tetapi pengiriman daring maupun
antrean luring mengikuti aturan yang sama. Foto/GPS tidak wajib untuk mengirim
laporan, terutama kehilangan; batas 8 meter berlaku saat memakai rana kamera.
Catatan pemeriksaan operator/admin tetap wajib untuk setiap keputusan.

**Batas penting:** verifikasi laporan tidak otomatis mengganti pemegang,
kondisi resmi, lokasi manual/denah, nilai buku, penyusutan, jurnal, atau status
penghapusan. Insiden kehilangan bukan keputusan TGR. Dampak administratif dan
akuntansi tetap ditindaklanjuti melalui modul resmi dan pejabat berwenang.
Konfirmasi penerimaan portal bukan tanda tangan elektronik BAST.

| Peristiwa | Dampak pada amanah dan akses |
|---|---|
| Draf BAST/revisi | Pemegang aktif tidak berubah |
| BAST penyerahan/mutasi sah | Amanah baru aktif; akses pemegang lama ditutup, riwayat utuh |
| BAST pengembalian sah | Pemegang dikosongkan; tidak membuat KPB/ahli waris menjadi pemegang personal |
| Revisi sah | Menggantikan dasar lama untuk seluruh barang sumber; sebagian barang gunakan BAST mutasi/pengembalian terpisah |
| Pembatalan/pencabutan | Akses sumber ditahan; tidak otomatis mengembalikan barang atau menghidupkan pemegang sebelumnya |
| Pinjam belum mulai | Menunggu tanggal mulai; petugas sinkronkan kembali pada tanggal tersebut |
| Pinjam lewat batas | Ditandai perlu penyelesaian; tetap dapat melapor sampai pengembalian sah |
| Data induk berubah/duplikat antar-kegiatan | Ditahan untuk tinjauan, tidak menimpa data terbaru |

Penerapan atomik **per barang**, bukan transaksi lintas seluruh BAST. Jika
sebagian gagal, hasilnya terlihat dan tombol **Periksa / sinkronkan BMN Saya**
melanjutkan secara idempoten. Perubahan email/identitas dan restore tetap
memerlukan pemeriksaan akses; retry tidak menghidupkan revokasi admin.
BAST lama tanpa manifest/rencana terikat tidak dimigrasikan diam-diam.
Pemetaan manual dengan dasar terverifikasi tetap tersedia sebagai jalur legacy,
dengan konfirmasi/sanggahan; barang yang sudah mengikuti BAST tidak dapat
ditimpa lewat pemetaan manual. Bukti final hanya diperbaiki melalui revisi resmi.

Pemilih pegawai BAST/Portal Pemegang menyatukan pencarian dan pilihan; data
identitas terisi otomatis tanpa memilih lewat nama yang mungkin kembar.
Pengecualian legacy dapat memilih banyak barang lintas pencarian/halaman.
Daftar awal mengikuti NIP/NIK pegawai; penelusuran seluruh satker tetap hanya
satker aktif, dengan kegiatan acuan dan alasan untuk barang yang tidak layak.
Admin memilih dasar penugasan yang sudah diperiksa, bukan memindahkan pemegang.
Penyimpanan dilakukan per barang dengan hasil berhasil/gagal yang terlihat;
coba ulang mempertahankan kunci idempotensi untuk respons yang belum pasti.
Tidak ada klaim transaksi atomik seluruh pilihan atau perubahan akuntansi.

**Luring dan privasi:** setelah login daring, pengguna dapat mengizinkan
penyimpanan draf/antrean pada perangkat pribadi. Penyimpanan portal terpisah
dari staf, dibatasi pemegang/satker/masa sesi; pengiriman ulang memeriksa akses
dan versi penugasan lagi. Halaman yang sudah terbuka dapat digunakan saat
sinyal putus; membuka ulang portal tetap perlu validasi sesi daring. Keluar,
pergantian identitas atau sesi kedaluwarsa membersihkan data lokal. Jangan
aktifkan simpan luring di perangkat bersama; perangkat yang terputus tidak
dapat dibersihkan jarak jauh.
**Batas luring bukan delapan jam:** draf/foto lokal kedaluwarsa paling lambat
30 menit sejak pemeriksaan sesi daring terakhir (atau lebih cepat bila masa
sesi habis). Batas waktu ditampilkan di portal. Kirim sebelum batas tersebut;
draf yang kedaluwarsa/dihapus saat keluar tidak dapat dipulihkan oleh server.

**Bukti:** maksimal tiga gambar JPEG/PNG/WebP, total 3 MiB per laporan.
Versi yang diterima server disimpan utuh dengan hash SHA-256 dan tidak dikirim
ke Tinify/kompresi berulang; ini berbeda dari foto operasional aset. Bukti
tidak tersedia di tautan publik peta atau melalui token media staf. Riwayat
ikut backup; token/sesi tidak. Setelah pemulihan backup, admin memverifikasi
ulang akses portal. Tetapkan JRA/penahanan bukti bersama pengelola arsip dan
pejabat terkait sebelum menerapkan pembersihan otomatis.

**Tahap berikutnya:** penerusan kasus ber-FK ke Pemeliharaan/Pengamanan/Wasdal,
serta pengingat dan eskalasi. Rilis ini tidak mengaktifkan proses tersebut
secara otomatis. Kontrak
integrasi dan batas kewenangan ada di `docs/MASTERPLAN-SIKLUS-BMN.md` §5P.

### Kompresi foto bertahap: penghematan tambahan di bawah 1%

- Foto aset GridFS (JPEG/PNG/WebP), foto pegawai beserta sumber krop, foto
  aset lama inline, foto checklist, dan foto kegiatan mendapat giliran saat
  aplikasi sepi. Setelah hasil hemat **≥1%** diterapkan, foto masuk putaran
  berikutnya. Hasil hemat **<1%** menjadi titik berhenti (plateau); bukan
  target ukuran akhir 1% dari foto kamera. Tidak mengecilkan resolusi.
- Tanda selesai dari aturan lama tanpa catatan ambang diperiksa ulang sekali
  memakai batas 1%; foto yang belum diproses tetap mendapat prioritas.
- Kuota Tinify maksimal 500 **operasi** per bulan UTC: shrink satu operasi,
  konversi JPEG/PNG ke WebP dua operasi. WebP tidak dikonversi format lagi.
  Anggaran dicadangkan atomik sebelum HTTP, dipadukan counter penyedia, dan
  tidak dikembalikan sembarangan bila respons putus. Pakai API key khusus
  instalasi ini; pemakaian serentak dari aplikasi lain di luar kendali AMAN.
- Cadangan unggahan 50 operasi dilepas pada hari terakhir bulan UTC. Bila
  kuota habis, antrean lanjut bulan berikutnya. Kegagalan jaringan, kunci,
  atau kuota tidak lagi membuat foto dilewati permanen setelah tiga galat.
- Hasil harus WebP utuh, dimensi/transparansi sama, lolos penjaga perubahan
  piksel besar, serta benar-benar lebih kecil. Sumber yang meragukan tetap
  disimpan dengan status perlu diperiksa, bukan diklaim selesai. Kompresi
  lossy tidak menjamin detail identik; verifikasi visual tetap diperlukan.
- Dokumen/BA/pindaian, spesimen TTD, logo, ikon, dan overlay denah tidak
  ikut sapuan foto. Lampiran campuran scan BA/foto temuan belum memiliki
  penanda jenis yang cukup aman, sehingga juga tidak diubah. Thumbnail
  turunan dioptimalkan lokal tanpa membakar kuota Tinify.
- Super-admin dapat membaca `GET /api/photo-compression-progress` untuk
  status blob GridFS dan hash inline yang telah diamati. Angka ini **bukan**
  sertifikasi bahwa seluruh foto hidup sudah selesai; foto baru tetap
  disapu. Kuota tersedia di indikator kompresi; status tak diketahui tampil
  sebagai `—/500`, bukan kuota penuh/kosong yang ditebak.
- `WEBP_KONVERSI_AKTIF=0` menghentikan worker. Ambang 1% tetap; variabel lama
  `WEBP_HEMAT_MIN_PERSEN` tidak lagi mengubahnya. Progres disimpan di metadata
  GridFS/ledger hash; restore/reset tidak menolkan anggaran Tinify sebenarnya.

### Gulir dan muat ulang di HP

Geser daftar, galeri, atau peta tidak memicu refresh. Untuk memperbarui data
secara sengaja, buka **Menu aksi lainnya (ikon pengaturan) → Muat ulang data**.
Filter, urutan, dan halaman aktif tetap dipertahankan. Pada peta tersedia juga
tombol **Muat Ulang**. Sinkronisasi otomatis dan antrean luring tetap berjalan.

### Desain marker pin

- Di **Tambah/Edit Aset → Info Dasar → Desain marker pin**, pilih polos,
  ikon (421 pilihan dalam 25 kategori + pencarian), 1–3 huruf/angka, atau
  ikon custom. Judul pengaturan memakai ikon pin dan pensil, juga pada Edit
  Massal. Katalog ditampilkan 72 ikon per tahap agar ringan; pencarian tetap
  mencakup seluruh katalog. Atur warna ikon, isian lingkaran, serta warna/ketebalan garis.
  Input warna berupa satu kotak berwarna dengan kode HEX di dalamnya;
  ketuk ikon palet di kanan untuk memilih warna, atau ketik kode langsung.
  Warna teks otomatis hitam/putih sesuai latar agar terbaca.
  Warna bisa dipilih lewat palet atau diketik sebagai enam digit HEX,
  dengan/tanpa `#` (contoh `#2563EB`), pada editor tunggal maupun massal.
  Lengkapi kode yang tidak valid sebelum menyimpan. Lencana kamera tetap
  berbentuk kamera; bila ada komentar, lencananya tampil terpisah.
- Untuk banyak aset: seleksi baris atau pin peta → **Edit Massal** → centang
  **Ubah desain pin** → atur desain → **Terapkan**. Hanya ID yang diseleksi
  diubah; bidang lain tetap, kecuali ikut dipilih untuk diubah. Edit massal
  memerlukan koneksi; edit satu aset ikut antrean offline yang sudah ada.
- PNG/JPEG/WebP maksimal 2 MB dan 4096×4096 dinormalisasi menjadi PNG
  64×64, mempertahankan rasio, dengan ruang tepi dan maksimal 10 KB.
  SVG/GIF/URL eksternal ditolak; metadata dibuang server. Ikon tersimpan
  bersama aset, ikut backup, ekspor/impor, snapshot luring, dan peta dibagikan.
  Hindari data pribadi pada ikon karena ikut terlihat dalam peta dibagikan.
- Pengaturan berlaku pada gaya **Pin**; gaya **Foto** tetap menggunakan
  sampul. Warna status, penanda kelengkapan, seleksi, serta lencana komentar
  tetap bermakna. Pilih **Polos** untuk kembali ke desain awal.

**AMAN** (sebelumnya InventoryMaster Pro) adalah aplikasi full-stack untuk pengelolaan dan inventarisasi Barang Milik Negara (BMN). Mendukung proses inventarisasi lapangan, pencatatan aset, pelacakan status, manajemen tim, dan pembuatan 13+ jenis laporan resmi dalam format PDF.

**Live:** [https://amanikn-inventarisasi.com](https://amanikn-inventarisasi.com)

**Riwayat perubahan:** lihat [`CHANGELOG.md`](./CHANGELOG.md) untuk catatan lengkap
tiap rilis/PR (termasuk catatan teknis penting soal aturan tap-target 44px di ≤1023px).

---

## 🧭 Arah Pengembangan — Siklus Penuh Pengelolaan BMN

AMAN telah menjadi platform siklus penuh pengelolaan BMN (PP 27/2014).
**Beranda Modul** — halaman pertama setelah login — memetakan seluruh tahap
siklus: *Penatausahaan › Inventarisasi Aset* aktif penuh; **SEMUA modul
siklus lainnya aktif** (Persediaan, Pelaporan, Pembukuan, Perencanaan,
Penganggaran, Pengadaan, Penggunaan, Pemanfaatan, Penilaian, Pengamanan,
Pemeliharaan, Pemindahtanganan, Pemusnahan, Penghapusan, Wasdal) beserta
master pendukung (Kodefikasi, Pegawai, Pejabat, Ruangan, Unit Kerja,
Referensi Akun BAS, Satker). **Master Pegawai** mencakup tiga kelompok —
pegawai internal, pegawai **instansi eksternal** (pusat/K-L dan daerah/pemda)
dan **pihak ketiga** (wakil badan usaha, koperasi, yayasan, perorangan) —
dalam direktori luar yang dipakai bersama seluruh satker, dengan ikon kelompok
di layar dan di Laporan Eksekutif. Aplikasi berjalan **multi-satker terisolasi**
(data tiap satker terpisah; super-admin lintas-satker), dengan
**sinkronisasi SIMAN V2**, **tanda tangan elektronik**, **cetak stiker
label BMN**, dan **backup otomatis terjadwal**.

- Rencana induk & prinsip integrasi antar modul: [`docs/MASTERPLAN-SIKLUS-BMN.md`](./docs/MASTERPLAN-SIKLUS-BMN.md)
- **ATURAN SISTEM** — baris identitas pada blok tanda tangan seluruh dokumen
  PDF/Word (hanya NIP/NRP yang dicetak; kosong & Non-ASN & NIK → nama saja):
  [`docs/ATURAN-BLOK-TANDA-TANGAN.md`](./docs/ATURAN-BLOK-TANDA-TANGAN.md)
- Tata kelola koreksi, validasi E-sign, buka ulang satu penanda tangan, dan
  keputusan nomor surat/ralat:
  [`docs/TATA-KELOLA-KOREKSI-ESIGN.md`](./docs/TATA-KELOLA-KOREKSI-ESIGN.md)
- E-sign sebelum final: pembuat/admin satker dapat menambah atau menghapus
  peserta yang belum membubuhkan lewat **Kelola penanda tangan**. Alasan dan
  riwayat tampil di E-sign serta dialog TTD Riwayat BAST. PDF sumber dan nomor
  surat tidak diganti; terbitkan/bagikan tautan peserta baru setelah ditambahkan.
- Koreksi lokasi aset: buka **Denah** dari form, pilih **Gunakan koordinat
  terbaru** untuk memakai perubahan lintang/bujur di form, atau klik titik
  lain di peta. **Deteksi ulang titik ini** mengganti hasil deteksi lama;
  pilih lantai/ruangan lalu **Simpan Lokasi** untuk menyamakan koordinat,
  nama lokasi, dan penempatan denah. Isian lain di form tetap belum disimpan.
  Membuka dialog saja tetap mempertahankan lantai/ruangan lama. **Cabut
  Penempatan** hanya melepas tautan denah, bukan menghapus koordinat survei.
  Perubahan memerlukan jaringan; konflik versi meminta muat ulang, bukan
  menimpa suntingan pengguna lain. Kegiatan yang disahkan tetap terkunci.
- Rujukan regulasi & alur bisnis: [`docs/PUSTAKA-REGULASI-BMN.md`](./docs/PUSTAKA-REGULASI-BMN.md)
- Penggunaan BMN dari sisi PEMOHON (5 rezim + rezim khusus IKN, berkas &
  ambang kewenangan): [`docs/PENGGUNAAN-BMN-PEMOHON.md`](./docs/PENGGUNAAN-BMN-PEMOHON.md)
  — **188 klaim berstatus [F]**, terbaca langsung dari PDF resmi PMK 40/2024
  & PMK 53/2023 dengan kutipan verbatim + pasal + halaman. Yang masih di luar
  jangkauan kedua PMK (KMK pelimpahan DJKN, lampiran, SIMAN V2) tetap
  dinyatakan terbuka di §7
- Registry modul (konsep yang tampil di aplikasi): `frontend/src/lib/bmnModules.js`
- Proses baku pengembangan per fitur: `.claude/skills/aman-dev/SKILL.md`

**Progres Fase 2 (Juli 2026):** Referensi Kodefikasi 5 level (#73–74) ·
DBKP per golongan (#76) · **modul Inventarisasi Persediaan inti lengkap**
(#77–85): master ber-layer **FIFO** selaras SAKTI, transaksi masuk/keluar
berjurnal, peringatan + nota dinas, laporan posisi/mutasi, stock opname +
BAOF + pengingat semesteran (#128), impor/ekspor + template, **filter
Lokasi/Gudang + laporan posisi per gudang** (#152), **pindah gudang
ber-jurnal** (#154) · **Pelaporan inti lengkap**: hub arsip
lintas kegiatan (#86), **Posisi BMN di Neraca** (#93), ekspor
**rekonsiliasi XLSX** sandingan SAKTI (#94), **LBKP** semesteran/
tahunan per golongan dengan saldo awal–mutasi–akhir (#95), dan
**CaLBMN pra-isi bab I–V** per periode (struktur lampiran PMK 181,
bahan penyusunan — final via SAKTI) (#144), **LKB — Laporan Kondisi
Barang** per NUP + ringkasan B/RR/RB per golongan (#146), **periode
pelaporan ber-kunci** dengan penanda FINAL di LBKP/CaLBMN (#148), dan
**tenggat penyampaian konfigurabel per periode** dengan pengingat
lewat tenggat (#150) — semua dapat diakses dari Beranda Modul.

**Progres Fase 3 (Juli 2026):** Penggunaan — rekap aset per pemegang +
kelengkapan BAST (#87) + **Daftar Barang yang Digunakan per pemegang**
(PDF lampiran BAST, PMK 40/2024) (#125) + **daftar pantau BMN idle**
dengan tiket klarifikasi → usul serah → diserahkan (PMK 120/2024)
(#126) + **register SK penetapan penggunaan** 5 jenis dengan cakupan
aset ter-PSP (#129) + **arsip scan SK penetapan per register** (#137)
+ **tiket proses 4 rezim PMK 40/2024** (alih status, penggunaan
sementara, dioperasikan pihak lain, penggunaan bersama) dengan
pengingat tenggat/perpanjangan (#181, #183) + **BAST penetapan status
penggunaan PDF siap tanda tangan per SK** (#192) + **alur pengajuan PSP
berstatus** draf usulan → diajukan → ditetapkan/ditolak (#194 — daftar
"menyusul" Penggunaan tuntas) + **ekspor CSV seluruh register
Penggunaan** (BMN idle #212, proses penggunaan #218, SK PSP #219)
· Pengamanan — dasbor tertib administrasi + daftar
pantau sengketa (#88) + **register BMN bermasalah berstatus**
identifikasi → mediasi → blokir → litigasi → selesai (PP 27/2014
Ps. 42, pustaka §11) (#169) + **arsip dokumen kepemilikan per aset**
(sertipikat/BPKB/STNK/IMB-PBG + lokasi penyimpanan Ps. 43 + scan +
penanda kedaluwarsa) (#171) + **status sertipikasi tanah** belum/
proses/K1–K4/SHP terbit per dokumen sertipikat (#173) + **checklist
pengamanan per aset** butir fisik/administrasi/hukum per jenis objek
dengan skor (#175) + **register polis Asuransi BMN** dengan pengingat
masa berlaku (PMK 43/2025, mencabut PMK 97/2019) (#177) + **ekspor CSV
seluruh register Pengamanan** (polis #205, kasus bermasalah #213,
dokumen kepemilikan #214, checklist #216) · Pemeliharaan — riwayat & biaya per aset dengan
telaah kapitalisasi PMK 181 (#89) + **DHPB PDF** semesteran/tahunan
(Ps. 47 PP 27/2014) (#90) + jadwal berkala dengan status jatuh tempo (#92)
+ **ekspor CSV riwayat** (#167).

**Progres Fase 4 (Juli 2026):** Perencanaan — **kandidat RKBMN
pemeliharaan** (saringan kelayakan PMK 153/2021 dari kondisi aset +
riwayat biaya Pemeliharaan) (#99) + **kertas kerja XLSX** siap diisi
satker untuk dibawa ke SIMAN (#100) + **usulan RKBMN per unit
berstatus** draft → diajukan → disetujui PB → dikirim Pengelola →
hasil penelaahan, dengan penanda SPTJM/reviu APIP (PMK 153/2021 +
KMK 128/KM.6/2022) (#179) · Penganggaran — **register
usulan berstatus** diusulkan → disetujui telaah → masuk DIPA →
terealisasi, nilai per tahap + serapan (PMK 62/2023 + 153/2021)
(#115) + **sanding rencana vs realisasi per akun BAS** (#123) +
**ekspor CSV register** (#163) + **kalender tenggat konfigurabel dengan
pengingat** (#165) + **sanding realisasi per triwulan per tahun
anggaran** (kumulatif + serapan kumulatif vs DIPA) (#186 — daftar
"menyusul" Penganggaran tuntas) ·
Pengadaan — **register perolehan per BAST/kontrak** dengan
checklist dokumen sumber, tautan barang ke aset master, dan penanda
ekstrakomptabel PMK 181 (Perpres 16/2018 jo. 46/2025) (#117) +
**arsip scan berkas per perolehan** (BAST/kontrak/faktur) (#135) +
**ekspor CSV register** (#161) + **tautan paket perolehan → usulan
Penganggaran** (jembatan #117↔#115) (#199).
Pelaporan Fase 2 juga tuntas inti:
Posisi BMN di Neraca (#93), rekonsiliasi XLSX (#94), LBKP mutasi (#95),
Kartu Barang (#97), transaksi massal persediaan (#98).

**Progres Fase 5–6 (Juli 2026):** Penilaian — **penyusutan garis lurus
semesteran** (PMK 65/2017; masa manfaat KMK 295/2019 jo. 266/2023) dengan
halaman posisi per golongan + daftar telaah (#102–#103) + referensi masa
manfaat dapat dikelola (#107) + **register koreksi nilai** (revaluasi
LHIP/koreksi inventarisasi/temuan/pencatatan, dampak masa manfaat, status
pencatatan SAKTI; Perpres 75/2017, PMK 118/2017 jo. perubahannya, PMK 99/2024)
(#184) · Pemanfaatan — **register perjanjian 6
bentuk** dengan penjaga dokumen persetujuan/NTPN + jatuh tempo ≤60 hari
(PMK 115/2020) (#108) + **kontribusi tahunan ber-NTPN dengan pengingat
tunggakan** (#121) + **arsip scan dokumen per perjanjian** (#131) +
**ekspor CSV register** (#158) + **lampiran wasdal terpisah per
perjanjian** (laporan monitoring/BA peninjauan lapangan) (#188) +
**atribut fasilitas transaksi** pada perjanjian KSP/BGS-BSG (PMK 18/2024;
khusus IKN PMK 139/PMK.08/2022 — pendampingan, bukan bentuk pemanfaatan)
(#190 — daftar "menyusul" Pemanfaatan tuntas)
· Penghapusan — **kandidat usul hapus** per jalur
PMK 83/2016 (#104) + **tiket usulan berstatus** usul → proses → SK (#106)
+ **arsip scan SK/berkas per usulan** (#134) + **ekspor CSV** (#159) +
**Jejak Aset Terhapus** (arsip read-only dari log audit — aset yang
dihapus permanen tetap tertelusur) (#197)
· Pemusnahan — **register BA multi-aset** (#110) + **PDF Berita Acara
siap tanda tangan** (#119) + **usulan penghapusan otomatis per aset BA**
(#120) + **lampiran bukti pelaksanaan** (#132) + **ekspor CSV** (#161)
· Pemindahtanganan — **register usulan 4 bentuk** dengan dokumen
wajib per tahap + tenggat lelang 6 bulan (PMK 111/2016 jo. 165/2021)
(#111) + **arsip scan dokumen per usulan** (#138) + **ekspor CSV**
(#159) · Wasdal — **dasbor pemantauan 5 objek** PMK 207/2021, temuan
otomatis dari register yang ada (#113) + **Laporan Hasil Pemantauan PDF
pra-isi** untuk SIMAN v2 (#122) + **register penertiban ber-tenggat
15 hari kerja** dengan peringatan lewat tenggat (#140) + **pemantauan
insidentil 10+5 hari kerja dengan PDF Berita Acara** (#142) + **arsip
lampiran per tiket insidentil** (#156).
**Seluruh kartu modul siklus kini bisa dimasuki dari Beranda Modul.**

---

## 🆕 Highlight Rilis v2.7 (Agustus 2026)

Gelombang **"permohonan & register aset"** — audit menyeluruh (`CHANGELOG [#841]`)
memetakan permohonan/persetujuan yang selama ini terjadi di luar aplikasi, lalu
sembilan PR menutup SELURUH peta defisitnya (entri `[#841]`–`[#849]` + perbaikan
`[#850]`):

- 🔐 **Gerbang persetujuan KPB untuk transaksi aset** — mesin permohonan generik:
  reklasifikasi, siklus KDP, dan **finalisasi revaluasi/koreksi nilai (204/205)**
  kini harus lewat permohonan operator → persetujuan KPB (bukan langsung jadi),
  dengan Surat Persetujuan PDF; menyusul Persediaan ber-persetujuan KPB untuk
  perubahan transaksi (`[#832]`–`[#833]`, `[#841]`–`[#842]`).
- 📄 **Surat usulan resmi ber-nomor** — Nota Dinas Usulan PDF untuk register
  Pemindahtanganan & Penghapusan, Surat Usulan Penyerahan BMN Idle, dan Surat
  Permohonan Proses Penggunaan — semua ber-booking nomor Persuratan (`[#843]`–`[#844]`).
- 🕵️ **Register TGR aset hilang** (PP 38/2016) — penelusuran → telaah TPKN →
  TGR ditetapkan (SKTJM/SK Pembebanan + nilai) / bebas TGR → lunas; **gerbang SK**:
  SK penghapusan jalur Tidak Ditemukan DITOLAK selama TGR belum berkeputusan (`[#845]`).
- 🤝 **Usulan pemanfaatan berstatus + perpanjangan** (PMK 115/2020) — draf →
  diajukan → disetujui Pengelola → perjanjian lahir otomatis; aturan perpanjangan
  ditegakkan: BGS/BSG ditolak, Pinjam Pakai wajib ≥60 hari sebelum berakhir,
  induk kedaluwarsa harus usulan baru (`[#846]`).
- 🔥 **Usulan pemusnahan berstatus** (PMK 83/2016) — jejak usulan → persetujuan →
  dilaksanakan; register BA pemusnahan lahir otomatis dari usulan yang disetujui,
  kelayakan Rusak Berat divalidasi per aset (`[#847]`).
- 📦 **Transfer masuk alih status** — barang kiriman Pengguna Barang lain
  dibukukan lewat daftar barang manual; saat tiket selesai, **aset lahir otomatis**
  (jejak `perolehan_transfer`) + **jurnal 102 Transfer Masuk** — kembaran jurnal
  302 sisi keluar (`[#848]`).
- ⏸️ **Henti guna mandiri ber-SK/BA** — penghentian penggunaan di luar jalur BMN
  idle kini ber-register: Dihentikan (jurnal 401) → Digunakan Kembali (jurnal
  402), dengan pagar anti-jurnal-ganda terhadap jalur idle (`[#849]`).
- 🔎 **Perbaikan temuan investigasi** — nama mitra kini terbawa ke temuan Wasdal
  pemanfaatan (proyeksi & pembaca diselaraskan ke field `mitra`, bentuk API
  stabil) (`[#850]`).

Fondasi pembukuan SIMAK di gelombang yang sama: registry **99 kode mutasi aset
tetap** + layar referensi (`[#835]`), penanda **barang bersejarah** hidup sampai
seksi h LBP (`[#836]`), **modul KDP** — perolehan 502, pengembangan 503,
penyelesaian 505+105 (`[#837]`), **amortisasi ATB golongan 8** + jurnal henti
guna (`[#838]`), dan **Persediaan ber-persetujuan KPB** di atas 45 kode
transaksi + 7 laporan format SAKTI (`[#831]`–`[#834]`).

## 🆕 Highlight Rilis v2.6 (Agustus 2026)

- 📐 **Penyusutan & mutasi selaras SIMAN V2** — mesin garis lurus semesteran
  dibuktikan cocok 175/175 baris ekspor SIMAN asli; kolom "Umur Aset" SIMAN
  ternyata **sisa masa manfaat dalam semester** (bukan tahun) — derivasi baru
  `masa_sem = perolehan × sisa / nilai buku` mereproduksi tabel KMK persis,
  dan skrip pemulih membersihkan referensi yang telanjur teracuni. Basis
  mutasi LBKP/CaLBMN/LBP kini tanggal PEROLEHAN; aset impor SIMAN otomatis
  berjurnal 100, dan "terapkan nilai SIMAN" berjurnal 204/205.
- 🛡️ **Isolasi satker aset pemegang & PSP** — stempel `kode_satker` efektif
  diderivasi dari kegiatan aset untuk dokumen buatan super-admin (PSP, idle,
  proses, BAST + surat booking), kop per-satker pada PDF daftar pemegang,
  6 sumber timeline diseragamkan, plus skrip backfill data lama.
- 🔍 **Audit modul jarang tersentuh (14 temuan)** — escape PDF Wasdal +
  `trustedSchemes` anti-SSRF, penolakan `Infinity`/`NaN` di Pemanfaatan/
  Perencanaan/Penilaian, kompensasi CAS transisi SAKTI, referensi nasional
  (masa manfaat & SBSK) khusus super-admin, seeding SBSK idempoten, XLSX
  anti injeksi formula, nomor BA manual anti-kembar.
- ⚙️ **Operasional** — 5 indeks komposit `assets` (filter berat per
  kegiatan), aturan main logging (JSON-lines default, stdout, redaksi
  password/token/JWT/NIK, request-id), `docs/OPTIMASI-VPS.md` (swap,
  WiredTiger, keamanan dasar, nasihat OLTP/OLAP bertangga) &
  `docs/LOGGING.md`.
- 📱 **UI** — toolbar daftar aset tak pernah geser samping (dua grup
  melipat), popup Struktur Organisasi rapi di HP.

## 🆕 Highlight Rilis v2.5 (Juli 2026)

Seri **audit menyeluruh 6 dimensi (REVIEW-9)** — 57 temuan ditriase menjadi 7
gelombang perbaikan (PR #608–#612), ditutup pembaruan dokumentasi ini:

- 🛡️ **Sapu IDOR & guard lintas modul** — modul TTD elektronik kini terisolasi
  per satker (dulu admin satker lain bisa melihat & membatalkan permintaan);
  10 endpoint hapus + 10 endpoint transisi status ter-scope satker; foto
  pegawai ber-guard; penugasan aset ke pegawai almarhum ditolak sisi server;
  `POST /bast` ber-Idempotency-Key; OCC `PUT /pegawai`; 14 titik mutasi
  Wasdal/Pemanfaatan/Pemusnahan kini menulis log audit (#609).
- 📚 **Jurnal Buku Barang lengkap** — revaluasi Penilaian (204/205), alih
  status keluar & serah BMN idle (302) kini berjurnal; guard anti jurnal
  ganda terpusat; indeks unik persediaan dimigrasi per satker; ekspor/lookup
  persediaan ter-scope; guard hapus register yang sudah berjurnal (#610).
- ⚡ **Backend bebas render berat** — laporan weasyprint + 18 generator PDF
  reportlab di-offload ke thread (dulu SATU unduhan membekukan seluruh
  server); impor aset Excel bebas N+1; dasbor Wasdal ber-cache; indeks
  `audit_logs(action)` (#611).
- 🖥️ **Frontend Master Pegawai & Pembukuan** — avatar tak lagi berkedip/
  refetch tiap render, daftar 1.300+ pegawai berjendela render, filter
  jurnal Buku Barang memakai pencarian nama/kode (bukan UUID manual) (#612).
- 💾 **Keandalan backup/restore/reset** — retensi tak lagi menghapus backup
  MANUAL (bug urut leksikografis); manifest GridFS diparse sebelum wipe;
  job macet dideteksi dari denyut progres; safety snapshot ke disk (anti
  OOM); reindex Meilisearch otomatis pasca-restore/reset (#612).
- 🔎 **Meilisearch & Redis (opsional, ber-feature-flag)** — pencarian kilat
  typo-toleran pada daftar aset/surat/persediaan (`MEILI_URL`) dan cache
  ringkasan + rate-limit bersama lintas worker (`REDIS_URL`); tanpa env
  tersebut aplikasi berjalan persis seperti sebelumnya (#587–#588).
  Panduan: [`docs/MEILISEARCH.md`](./docs/MEILISEARCH.md) & [`docs/REDIS.md`](./docs/REDIS.md).
- ⚰️ **Penanganan pemegang BMN meninggal dunia** — status Meninggal di Master
  Pegawai (akta/ahli waris), BAST "Pengembalian — Pemegang Wafat" bersaksi
  ≥2, temuan Wasdal ber-jam 3 tahun (UU 1/2004 Ps. 66(2) jo. PP 38/2016),
  blok almarhum sebagai penerima/penanda tangan (#604–#607).

Detail lengkap per PR di [`CHANGELOG.md`](./CHANGELOG.md) (#604–#614).

---

## 🆕 Highlight Rilis v2.4 (Juli 2026)

- 🔄 **Sinkronisasi SIMAN V2 tangguh** — impor ekspor "Master Aset" dengan deteksi header di semua sheet, unggah andal (progres %, timeout longgar, coba-ulang otomatis saat koneksi putus), **pencocokan berdasarkan satker, kode barang, dan NUP** (kode 6 digit memakai segmen satker resmi pada kode lengkap 20 karakter; dua kode lengkap berbeda tetap terpisah, termasuk jalur kode register dan pembuatan draft), tanda "≠ SIMAN" per aset + sinkron 1-klik dari galeri/list; baris SIMAN belum tercatat bisa **diunduh CSV atau dibuat aset draft massal 1-klik** (#405, #462–#463).
- 🏷️ **Cetak Stiker Label BMN** — 3 ukuran (besar/sedang/kecil) × kertas A4/A3 penuh-halaman, ikut filter & kelompok, QR ber-payload kode register + logo di tengah (level H), header nama/kode satker, rekap jumlah per ukuran (#397–#402).
  Panduan **Font dan ukuran teks** menampilkan font, ukuran pt, dan dimensi aktual
  sesuai pilihan cetak; lihat [tipografi dan contoh cetak](docs/TIPOGRAFI-STIKER.md).
- ✍️ **Tanda Tangan Elektronik** — TTD via link per penanda tangan (kanvas mulus / foto→PNG transparan), **dibubuhkan langsung ke dokumen PDF unggahan dengan LETAK & UKURAN yang diatur sendiri di pratinjau halaman** (atau slot otomatis), QR + hash verifikasi publik (NIP di-masking), token sekali-pakai; pembubuhan masuk antrean validasi operator/admin, mendukung deklarasi jumlah TTD yang berlebih dan buka ulang satu orang tanpa mengulang semua penanda tangan; halaman publik responsif + tahan rotasi/reload/jaringan putus (#398, #468).
- 👥 **Master SDM & Referensi** — Master Pegawai (impor Excel massal, **foto pegawai ber-krop persegi** geser/zoom + avatar di daftar), Referensi Pejabat, Unit Kerja berjenjang yang **berpuncak di tingkat satkernya sendiri** (Ditjen = Eselon I, Kanwil = Eselon II, Lapas/KPP Pratama = Eselon III — bukan semuanya dipaksa mulai Eselon I), keterkaitan aset↔pegawai (panel Perlu Serah Terima BMN), **Referensi Akun BAS per makna digit 1–6** (KEP-211/PB/2018), **Kartu Pegawai UID e-KTP/NFC** — tap kartu utk identifikasi cepat di form aset/BAST/TTD elektronik (hanya hash UID tersimpan, tanpa data chip kependudukan) (#391–#394, #460, #487).
- 🔐 **Isolasi multi-satker & keamanan** — jejak audit, kartu inventarisasi, dan dokumen e-sign ter-scope ketat per satker (tutup kebocoran & IDOR); reset melindungi seluruh master referensi; rate-limit e-sign (#408).
- ⚡ **Performa** — bilah progres inventarisasi memakai agregasi ringan, indeks database kunci (SIMAN/pemegang/persuratan/pegawai) (#409).
- 📧 **Konfigurasi email (OTP & e-sign)** — pendaftaran akun, lupa password, dan notifikasi link TTD memakai [Resend](https://resend.com): setel env `RESEND_API_KEY` **dan** `SENDER_EMAIL` dari **domain terverifikasi** di server. ⚠️ Default `onboarding@resend.dev` adalah alamat uji yang HANYA bisa mengirim ke email pemilik akun Resend — OTP ke pendaftar lain pasti gagal. Diagnosa cepat: `GET /api/auth/email-status`.
- 💾 **Backup otomatis** — terjadwal harian + arsip server + retensi + pulihkan langsung dari arsip; siklus data satu rumah di **Pengaturan › Sistem** (#407).
- 🎨 **Perombakan UI/UX menyeluruh 26 halaman** — nominal tak patah, tak berdesakan di HP, CTA alur menonjol, tooltip lengkap, empty-state ber-arah (#403–#404).

Detail lengkap per PR di [`CHANGELOG.md`](./CHANGELOG.md) (#403–#411).

---

## 🆕 Highlight Rilis v2.3 (Juli 2026)

- 🗺️ **Peta Aset interaktif** — lembar peta di halaman utama (leaflet + OpenStreetMap): pin berwarna status, badge foto, border hijau kelengkapan pengguna+BAST; **geser pin = koordinat tersimpan otomatis**; mengikuti pencarian/filter aktif + filter Barang Serupa; **aset terpilih di daftar menyaring pin peta** (dan unduh GIS); **foto di popup marker dapat diklik → lightbox** seperti mode galeri; **bar skala metrik + kompas arah utara + info skala 1:N & zoom**; jalan penuh saat offline (snapshot) (#217).
- 🌐 **Ekspor GIS** — unduh titik peta sebagai **KML / KMZ / SHP** (shapefile WGS84) lengkap 27 atribut, mengikuti filter aktif; **dibatasi ke aset terpilih** bila ada seleksi (#217).
- 📷 **Kamera lapangan penuh** — flash, gestur kecerahan (dibakar ke foto), stempel jam/GPS dan identitas yang ringkas, rasio **Asli / 3:4 / 9:16 / 1:1 / Full** dengan bingkai sesuai hasil, **Simpan & Baru instan** (tanpa menunggu jaringan), dan **Simpan & Scan**. Tombol **Makro** berpindah sumber kamera dan memeriksa ID lensa sebelum aktif; tekan lagi untuk kembali. Bila nama kamera tidak jelas, tentukan melalui **Setelan → Atur lensa / bantuan fokus**; pilihan hanya tersimpan di browser perangkat itu. **Bantuan fokus dekat** tersedia terpisah sesuai kontrol fokus browser, bukan perpindahan lensa atau deteksi jarak. Lensa yang tidak diekspos browser tidak dapat dipaksa; gunakan kamera bawaan HP lalu unggah lewat form aset. Rasio tersimpan per akun dengan cadangan luring.
- 📄 **Kop surat resmi 3 baris** (instansi / unit / sub-unit) + alamat multi-baris; seluruh tanda tangan memakai **Kuasa Pengguna Barang**; belasan perbaikan isi laporan (binding data, penomoran, tanggal Indonesia).
- 🚀 **CI/CD** — test + build otomatis di tiap PR (GitHub Actions), **auto-deploy ke VPS Hostinger** pada setiap merge ke `main`.
- 🧱 **Registry field aset** — menambah field baru kini ±3 titik sentuh (dulu 13+), dijaga test anti-drift; filter rentang tanggal input.

Detail lengkap per PR di [`CHANGELOG.md`](./CHANGELOG.md) (#38–#65).

---

## Highlight Rilis v2.2 (Juli 2026)

- 🎫 **Nomor tiket kegiatan** `INV-{tahun}-{seq}` otomatis + **alur pengesahan**: unggah PDF bertanda tangan → sahkan → kegiatan **terkunci permanen** (semua mutasi ditolak 423). Lihat [`docs/PENGESAHAN.md`](./docs/PENGESAHAN.md).
- 🗂️ **Kartu Inventarisasi** — riwayat pengesahan aset lintas kegiatan (per kode register / kode aset+NUP, terlingkup satker).
- 📷 **QR kode register** pada kartu cetak (`#{kode_register}`) + scanner kamera di dashboard.
- 📴 **Mode offline penuh** — snapshot list per kegiatan (IndexedDB, delta sync), antrian simpan persisten, edit dari cache; foto streaming URL cacheable (ETag/304).
- 👤 **Pengguna "melekat ke"** (Individual/Jabatan/Operasional) + **dokumen BAST** per aset (unggah & preview).
- 💾 **Backup mencakup semua koleksi** (termasuk riwayat pengesahan & counter tiket) + GridFS; restore membangun ulang index & counter tiket.

Detail lengkap per PR di [`CHANGELOG.md`](./CHANGELOG.md) (#25–#28).

---

## Highlight Rilis v2.1 (Juli 2025)

Perbaikan menyeluruh untuk kolaborasi multi-user & performa penyimpanan:

### Stabilitas Kolaborasi (Fase 1)
- ⚛️ **Atomic Row Locking** — 5+ user klik edit bersamaan, hanya 1 yang dapat lock (race-free, terbukti lewat test).
- 🔒 **Optimistic Concurrency Control (OCC)** — field `version` per aset + header `If-Match`. Mencegah _lost update_ saat 2 user simpan bersamaan. 409 Conflict → UI orange warning + auto-refresh.
- 🔁 **Idempotency-Key** pada POST/PATCH — retry jaringan tidak duplikat aset/foto.
- 🛡️ **GridFS Auto-Rollback** — foto yang sudah upload otomatis dihapus jika save akhirnya gagal.

### Performa Save (Fase 2)
- 📦 **Kompresi Gambar Client-Side** (Canvas API): resize 1920px + JPEG q=0.85. Payload 5MB → 500-800KB (**~10x lebih kecil**).
- ⚡ **GzipMiddleware** pada respons API.
- 🎯 **Version field** di list projection agar OCC bekerja end-to-end.
- 🧠 **Smart Tinify skip** — foto sudah <500KB tidak perlu dikompres lagi di server (hemat quota & waktu).

### Skalabilitas Multi-Worker (Fase 3)
- 🔀 **Cross-Worker WebSocket Fanout** via MongoDB _capped collection_ (`ws_events`, 10MB/20k docs) + _tailable cursor_.
- 💪 Mendukung `uvicorn --workers 4+` tanpa perlu Redis atau replica set.
- 💓 **Server-Initiated WS Heartbeat** (25s) — tahan terhadap proxy timeout (Cloudflare, nginx).
- 🎯 **Lock polling per-activity** (bukan global) — payload turun 90%+.

### UX Polish (Fase 5)
- 🟧 **Indikator konflik** per baris (ikon orange) saat terjadi 409.
- 📡 **Badge "WS"** di header saat WebSocket putus.
- ✅ Status save per baris: queued / saving / saved / failed / **conflict** (baru).

---

## Tech Stack

| Layer | Teknologi |
|-------|----------|
| **Frontend** | React 19 + TailwindCSS + Shadcn/UI + Recharts + Leaflet (peta) + Lucide Icons |
| **Backend** | FastAPI (Python 3.11) — 19 route modules + event_bus, ~10.500 baris |
| **Database** | MongoDB 7.0 (standalone) + Motor (async) + GridFS (foto) + Capped Collection (WS events) |
| **PDF Engine** | WeasyPrint + Jinja2 (template) + ReportLab (tabel) |
| **Real-time** | WebSocket + Cross-Worker Event Bus (tailable cursor) + Server Heartbeat |
| **Consistency** | Optimistic Concurrency Control + Idempotency-Key + Atomic Lock |
| **Deployment** | Hostinger VPS (Nginx + Supervisor + Let's Encrypt SSL) + Multi-worker uvicorn + CI/CD GitHub Actions (auto-deploy saat merge) |

---

## Fitur Utama

### Autentikasi & Otorisasi
- Login username/password + JWT token
- Registrasi dengan OTP email verification (via Resend API)
- Role-based: `admin` (full access) & `user` (limited)
- Heartbeat session & rate limiting

### Kegiatan Inventarisasi
- CRUD kegiatan inventarisasi dengan informasi lengkap
- Informasi Satker: kode, nama, alamat, Kasatker (nama/NIP/jabatan)
- Hirarki Eselon I → Eselon II (multiple)
- 4 jenis tim: Tim Inti, Tim Pembantu, Tim Peneliti, Tim Pendukung
- Penanggung jawab, berita acara, kesimpulan
- Upload foto & dokumen kegiatan

### Manajemen Aset
- 30+ field per aset: identitas, detail perolehan, organisasi, kondisi, stiker, inventarisasi, GPS, dokumen, foto
- 5 status inventarisasi: Belum Diinventarisasi, Ditemukan, Tidak Ditemukan (dengan klasifikasi detail), Berlebih, Sengketa
- Multiple foto per aset disimpan di MongoDB GridFS
- Kelengkapan dokumen checklist dengan foto bukti & file PDF
- Stiker tracking (status, ukuran, foto)
- Dirty-tracking & partial update (PATCH) — hanya kirim field yang berubah

### Real-time Collaboration (v2.1 — Production-ready Multi-User)
- **WebSocket + Cross-Worker Event Bus**: fanout ke semua worker via MongoDB capped collection (`ws_events`) + tailable cursor — mendukung `--workers 4+` tanpa Redis
- **Atomic Row Locking** (race-free): `find_one_and_update` + `insert_one` fallback dengan `DuplicateKeyError` — hanya 1 user bisa pegang lock pada satu waktu
- **Optimistic Concurrency Control (OCC)**: field `version` di setiap aset + header `If-Match` + atomic CAS. 409 Conflict saat bentrok, UI otomatis refresh + tampilkan warning orange
- **Idempotency-Key**: header pada POST/PATCH mencegah duplikasi saat retry setelah timeout jaringan (TTL 5 menit di Mongo)
- **Server Heartbeat**: server kirim `server_ping` tiap 25 detik untuk mencegah proxy idle timeout
- **Optimistic save queue**: background save, concurrent processing (max 3), deferred refresh
- **GridFS Auto-Rollback**: foto yang sudah upload dihapus otomatis jika DB write gagal — no orphan blobs

### Performa Upload & Save (v2.1)
- **Client-side image compression**: Canvas API resize ke 1920px + JPEG q=0.85 — payload 5MB → ~500KB (**~10x lebih kecil**)
- **Smart Tinify skip**: foto <500KB tidak dikompres lagi di server (hemat quota & latency)
- **GzipMiddleware** pada respons JSON
- **Version dalam list projection** untuk mendukung OCC end-to-end

### Import & Export
- **Import**: CSV/XLSX dengan validasi (kode aset, duplikasi, kategori)
- **Export CSV**: 46 kolom, streaming, UTF-8
- **Export XLSX**: 4 sheets (Data Aset + Kelengkapan Dokumen + Data Kegiatan + Tim Inventarisasi) dengan foto HD embedded
- **PDF Data Aset**: pilih susunan biasa atau satu pembagi: kode barang level 1–5,
  lokasi, pemegang, SPM, Eselon I–V, supplier, perolehan, atau PSP. Filter aktif
  tetap berlaku; sort daftar dipertahankan dalam setiap kelompok, dengan urutan
  kelompok mengikuti kemunculan pertama. Pilihan juga berlaku pada Data Aset
  dalam ZIP; data kosong/tanpa identitas tetap tampil. Batas 499 aset per berkas
  dipertahankan dan kelompok yang melintasinya diberi penanda lanjutan.
- **Export PDF**: Landscape A4 dengan foto thumbnail, summary box, color-coded

### 15+ Laporan PDF Resmi
| Laporan | Keterangan |
|---------|------------|
| DBHI (8 tipe) | Daftar Barang Hasil Inventarisasi — termasuk per klasifikasi Tidak Ditemukan (Kesalahan Pencatatan & Lainnya) |
| RHI | Ringkasan Hasil Inventarisasi |
| BAHI | Berita Acara Hasil Inventarisasi |
| SP Hasil | Surat Pernyataan Hasil |
| SP Pelaksanaan | Surat Pernyataan Pelaksanaan |
| Berita Acara | Berita Acara |
| SPTJM | Surat Pertanggungjawaban Mutlak |
| Surat Koreksi | Surat Koreksi Inventarisasi |
| Daftar Pemegang Aset | Rekap per pemegang + rincian aset & kelengkapan BAST |
| Executive Summary | Ringkasan eksekutif dengan chart |
| Executive Data | Data detail paginasi |
| Laporan Satker | Laporan per satuan kerja |
| LHI Package | Gabungan semua laporan (merged PDF) |
| Batch ZIP | Download SEMUA laporan per kegiatan sekaligus (termasuk LHI & Eksekutif) |
| Ekspor GIS | Titik peta aset: KML / KMZ / SHP (WGS84) + 27 atribut |

### Fitur Tambahan
- **Barang Serupa**: Pengelompokan aset per kode, NUP ranges, batch edit
- **KTP Card**: PDF kartu identitas aset (individual & bulk)
- **Kompresi Gambar**: Chain Tinify → Compresto → Uploadcare → Pillow
- **Kompresi PDF**: Chain iLoveAPI → WhipDoc
- **Dokumen Generator**: Presentasi PPT & Proposal DOCX otomatis
- **Backup & Restore**: Background job, ZIP format, auto-cleanup
- **Analytics**: Chart distribusi kondisi, status, kategori
- **Rekapitulasi**: Statistik lengkap per kegiatan
- **Audit Log**: Tracking semua perubahan (create/update/delete)
- **Report Settings**: Logo custom, cover page, info instansi
- **System Reset**: Hidden admin feature, hapus semua data (HAPUS SEMUA)
- **Halaman Info**: Panduan penggunaan, arsitektur, RAB, fitur lengkap

---

## Struktur Proyek

```
/app/
├── backend/                    # FastAPI Backend (10.000+ baris)
│   ├── server.py              # Entry point, router mounting, indexes
│   ├── db.py                  # MongoDB + GridFS connection
│   ├── models.py              # 16 Pydantic models
│   ├── auth_utils.py          # JWT token management
│   ├── shared_utils.py        # Cache, audit, thumbnail, OTP, constants
│   ├── routes/                # 19 route modules
│   │   ├── activities.py      # CRUD kegiatan + satker lookup
│   │   ├── assets.py          # CRUD aset + pagination + analytics
│   │   ├── audit.py           # Audit logs
│   │   ├── auth.py            # Register, login, OTP, heartbeat
│   │   ├── backup.py          # Background backup & restore
│   │   ├── batch.py           # Row locking, batch update, groups
│   │   ├── cards.py           # KTP card PDF generation
│   │   ├── categories.py      # CRUD kategori + bulk import
│   │   ├── documents.py       # PPT & Proposal DOCX generator
│   │   ├── exports.py         # CSV/PDF/XLSX export + bulk delete
│   │   ├── imports.py         # CSV/XLSX import + validation
│   │   ├── media.py           # Image compression (4 service chain)
│   │   ├── pdf_compress.py    # PDF compression (2 service chain)
│   │   ├── reports.py         # 13+ laporan PDF resmi (2.400 baris)
│   │   ├── templates.py       # CSV/XLSX template download
│   │   ├── users.py           # User management (admin)
│   │   ├── validation.py      # Asset data validation
│   │   └── websocket.py       # WebSocket real-time
│   ├── templates/             # Jinja2 HTML templates untuk PDF
│   │   ├── executive_summary.html
│   │   ├── executive_summary_data.html
│   │   ├── laporan_satker.html
│   │   └── laporan_satker_v2.html
│   └── uploads/               # File uploads (logos)
│
├── frontend/                   # React 19 Frontend
│   └── src/
│       ├── pages/             # 4 halaman utama
│       │   ├── LoginPage.jsx
│       │   ├── ActivitySelectionPage.jsx
│       │   ├── DashboardPage.jsx
│       │   └── InfoPage.jsx
│       ├── components/
│       │   ├── assets/        # 28+ komponen aset
│       │   │   ├── rekapitulasi/  # 5 sub-komponen rekapitulasi
│       │   │   └── ...
│       │   ├── ui/            # 47 komponen Shadcn/UI
│       │   └── BackgroundTaskBar.jsx
│       └── hooks/             # 9 custom hooks
│
├── scripts/                    # Deployment & maintenance scripts
│   ├── vps-fix.sh             # Diagnostik & perbaikan VPS
│   ├── vps-deploy.sh          # Deploy awal ke VPS
│   ├── vps-setup.sh           # Setup VPS
│   └── update-all.sh          # Update aplikasi
│
├── DEPLOYMENT_GUIDE_HOSTINGER.md  # Panduan deployment lengkap
└── memory/                     # Dokumentasi teknis
    ├── PRD.md                 # Product Requirements Document
    ├── CHANGELOG.md           # Riwayat perubahan
    ├── ROADMAP.md             # Rencana pengembangan
    └── REFACTORING_PLAN.md    # Rencana refactoring
```

---

## Quick Start (Development)

Baseline pengembangan: Python **3.11**, Node **22 LTS**, Yarn **1.22.22**.
[Dependency dan hash lock](backend/DEPENDENCIES.md) menjelaskan regenerasi dan
pemisahan runtime/dev. Environment berikut khusus pengembangan lokal.

### Backend
```bash
python3.11 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements-dev.txt
source .venv/bin/activate
cd backend
../.venv/bin/uvicorn server:app --host 127.0.0.1 --port 8001 --reload
```

### Frontend
```bash
cd frontend
corepack yarn install --frozen-lockfile --non-interactive
corepack yarn start
```

### Environment Variables

**Backend** (`backend/.env`):
```env
MONGO_URL="mongodb://localhost:27017"
DB_NAME="inventarisasi_bmn"
ADMIN_BOOTSTRAP_TOKEN=
TINIFY_API_KEY=xxx
# Kunci Tinify tambahan (opsional, akun terpisah @500 kompresi/bulan). Dipakai
# berurutan HANYA setelah kunci sebelumnya habis atau ditolak; tiap kunci tampil
# sebagai ruas pada satu bar "Tinify" di panel Kompresi Gambar. Hingga TINIFY_API_KEY_10.
TINIFY_API_KEY_2=
TINIFY_API_KEY_3=
TINIFY_API_KEY_4=
TINIFY_API_KEY_5=
TINIFY_API_KEY_6=
TINIFY_API_KEY_7=
RESEND_API_KEY=xxx
SENDER_EMAIL=noreply@domain.com
JWT_SECRET=your_secret_key
COMPRESTO_API_KEY=xxx
UPLOADCARE_PUBLIC_KEY=xxx
# Tanggal reset kuota Uploadcare (lihat "Current period" di app.uploadcare.com/billing).
# Kosong = tanggal 1. Kuota Uploadcare dihitung dalam OPERASI: 1 foto = 2 operasi.
UPLOADCARE_TANGGAL_SIKLUS=23
# Konversi foto ke WebP di latar: jatuh ke Pillow lokal bila Tinify habis
# WEBP_LOKAL_AKTIF=0 mematikan jalur ini. Biarkan WEBP_LOKAL_KUALITAS
# kosong untuk profil otomatis (JPEG 85, PNG foto 78, grafis lossless).
WEBP_LOKAL_AKTIF=1
WEBP_LOKAL_KUALITAS=
ILOVEAPI_PUBLIC_KEY=xxx
ILOVEAPI_SECRET_KEY=xxx
WHIPDOC_API_KEY=xxx
```

Lihat [pengukuran WebP dan kontrak data dasbor](docs/EVALUASI-WEBP-ANALITIK.md) untuk cara menguji perubahan kualitas dan ukuran.

`ADMIN_BOOTSTRAP_TOKEN` hanya diperlukan saat database pengguna masih kosong.
Buat dengan `openssl rand -hex 32`, restart backend, lalu pasang admin awal:

```bash
curl -X POST "https://domain-anda/api/auth/bootstrap" \
  -H "Content-Type: application/json" \
  -H "X-Admin-Bootstrap-Token: $ADMIN_BOOTSTRAP_TOKEN" \
  -d '{"username":"admin@domain.go.id","password":"GantiPassword123","name":"Admin Awal"}'
```

Setelah berhasil, hapus `ADMIN_BOOTSTRAP_TOKEN` dari `backend/.env` dan restart
backend. Endpoint menolak bootstrap kedua; pendaftaran publik selanjutnya selalu
membuat akun viewer nonaktif yang harus disetujui admin.

Bila pemasangan terputus setelah claim tetapi sebelum akun tersimpan, endpoint
sengaja tetap tertutup (fail-closed). Pemulihan harus dilakukan operator server:
matikan backend, pastikan koleksi `users` benar-benar kosong, rotasi token,
hapus hanya dokumen `_id: aman-admin-bootstrap-v1` dari koleksi
`admin_bootstrap_state`, lalu hidupkan backend dan ulangi bootstrap. Jangan
pernah menghapus marker jika satu akun pun sudah ada.

**Frontend** (`frontend/.env`):
```env
REACT_APP_BACKEND_URL=https://your-domain.com
```

### Menjalankan Test

```bash
# Test unit bebas-infra (tanpa MongoDB/server) — juga jalan otomatis di CI:
pytest

# Test integrasi (butuh backend hidup di :8001 + MongoDB):
TEST_BASE_URL=http://localhost:8001 pytest -m integration

# Lint frontend (aturan react-hooks; error menggagalkan CI):
cd frontend && yarn lint
```

Gerbang CI (`.github/workflows/ci.yml`) menjalankan `compileall` + test unit
backend serta `eslint` + `yarn build` frontend pada setiap PR.

#### Pengujian lokal Windows

Gunakan venv proyek dengan `backend/requirements.txt`, Git for Windows (Bash),
dan pustaka Pango UCRT64 dari [MSYS2 resmi](https://www.msys2.org/).
Ikuti [petunjuk Windows WeasyPrint](https://doc.courtbouillon.org/weasyprint/stable/first_steps.html#windows):
perbarui MSYS2 hingga tuntas, lalu pasang `mingw-w64-ucrt-x86_64-pango`.
Jangan mencampur DLL dari runtime lain atau menonaktifkan verifikasi paket.

Dari PowerShell di root repo (sesuaikan lokasi MSYS2):

```powershell
# Memeriksa Bash dan merender dokumen sungguhan sebelum menjalankan seluruh uji.
./scripts/uji_backend_windows.ps1 -DllDirectory 'C:/msys64/ucrt64/bin'

# Hanya pemeriksaan lingkungan; BUKAN pengganti pengujian lengkap.
./scripts/uji_backend_windows.ps1 -DllDirectory 'C:/msys64/ucrt64/bin' -PreflightOnly
```

Gunakan `-PythonPath` atau `-BashPath` jika executable tidak berada di lokasi
default/PATH. Skrip tidak memasang paket, tidak mengubah registry/PATH global,
dan mengembalikan variabel lingkungan setelah selesai atau gagal. Untuk uji
terfokus, berikan `-PytestArgs @('backend/tests/unit/test_topologi_utils.py', '-q')`.
Uji frontend tetap dijalankan dari `frontend` dengan
`corepack yarn test --watchAll=false --runInBand`.

Uji lokal Windows pernah diverifikasi memakai Python 3.13.5, WeasyPrint 68.1,
Pango 1.58.2, GLib 2.88.3, dan HarfBuzz 14.4.0; CI Linux tetap memakai Python
3.11. Paket MSYS2 bersifat rolling, jadi catat versi saat memasang ulang.
Uji topologi menggunakan proses nyata `spawn` di Windows untuk menguji tenggat;
fallback produksi Windows tanpa `fork` tetap dibatasi 20.000 titik dan diuji
terpisah. Ini tidak mengubah kebijakan geometri aplikasi di VPS Linux.

---

## Deployment

Lihat [DEPLOYMENT_GUIDE_HOSTINGER.md](./DEPLOYMENT_GUIDE_HOSTINGER.md) untuk panduan deployment lengkap ke Hostinger VPS.

**Update kode di VPS (otomatis):** setiap merge ke `main` memicu workflow
[Deploy ke Hostinger VPS](.github/workflows/deploy.yml) yang menjalankan
`scripts/deploy_vps.sh` lewat SSH. Sekali saja, isi secret repo
(Settings → Secrets and variables → Actions): `VPS_HOST`, `VPS_USER`,
`VPS_SSH_KEY` (opsional `VPS_PORT`). Bisa juga dipicu manual dari tab
Actions → Run workflow dengan memasukkan SHA lengkap commit `main` yang sudah
lulus CI. Workflow menolak branch, tag, SHA pendek, dan commit tanpa CI sukses.

**Rilis manual atau rollback:** jalankan workflow yang sama melalui
Actions → **Deploy ke Hostinger VPS** → Run workflow pada `main`, dengan
`deploy_sha` berupa SHA lengkap yang sudah lulus CI `push/main`. Workflow
memverifikasi target dan controller secara terpisah; rollback tetap memakai
controller baru yang memahami environment versi lama.

[Runbook environment produksi](scripts/releases/README.md)
menjelaskan pemilihan controller, symlink `backend/venv`, environment per rilis,
retensi rollback, dan pemulihan. Controller menyiapkan runtime bersih beserta
pemeriksaan native sebelum pergantian; ia juga memeriksa SHA API/frontend dan
mempertahankan chunk lama. Perubahan kode, dependency, atau konfigurasi build
produksi diterapkan melalui jalur tersebut. Layout aplikasi/nginx immutable
masih merupakan pekerjaan staging terpisah.

---

## Tidak Ada Kredensial Bawaan

AMAN tidak menyediakan username maupun password bawaan. Pada instalasi baru,
administrator pertama HANYA dapat dibuat sekali lewat endpoint bootstrap
ber-token (`POST /auth/bootstrap`, lihat konfigurasi backend di atas). Setelah
bootstrap berhasil, hapus `ADMIN_BOOTSTRAP_TOKEN` dari environment server lalu
restart backend — jalurnya menutup diri dan tidak dapat dibuka lagi.

Bagian ini dulu mencantumkan sepasang kredensial contoh sebagai "Default
Credentials". Runtime tidak pernah membuat akun itu, sehingga yang tertulis
bukan sekadar tidak aman melainkan TIDAK BENAR: pembaca yang mencobanya gagal
masuk tanpa tahu sebabnya, dan pembaca yang mempercayainya justru membuat akun
bertebak-tebakan itu dengan tangannya sendiri.

---

*Dikembangkan dengan Emergent.sh — Juli 2025*
*Domain: amanikn-inventarisasi.com*
