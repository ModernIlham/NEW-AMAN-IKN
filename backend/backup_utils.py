"""Kebijakan koleksi backup/restore/reset — LOGIKA MURNI (tanpa Mongo/IO).

Dipisah agar daftar koleksi di-ENUMERASI dinamis dari database (bukan hardcode)
sehingga SETIAP koleksi/modul baru otomatis ikut ter-backup, ter-restore, &
ter-reset tanpa memutakhirkan daftar manual — mudah diuji unit tanpa DB.

GridFS (`fs.files`/`fs.chunks`) ditangani terpisah oleh routes/backup.py.
"""
import re

# Transient/derivable — TIDAK di-backup & TIDAK relevan direset:
#   row_locks (lock edit TTL), otp_store (OTP TTL), backup_jobs (progress job
#   backup/restore itu sendiri), idempotency_keys (dedup replay TTL — membawanya
#   ke DB hasil restore bisa menelan save sah), ws_events (bus realtime capped),
#   media_previews (cache JPEG hasil-resize ber-TTL, derivable dari GridFS asli).
SKIP_COLLECTIONS = {
    # Sesi/login portal bukan arsip penatausahaan. Mengembalikannya dari
    # backup dapat menghidupkan token atau browser yang telah dicabut.
    "portal_pemegang_tokens", "portal_pemegang_sesi", "portal_pemegang_batas",
    "row_locks", "otp_store", "backup_jobs", "idempotency_keys",
    # Durable recovery gate and transient request leases must never be restored.
    "restore_control", "restore_write_leases",
    "dataset_state", "batch_operations", "meili_sync_state", "export_resource_budget",
    "ws_events", "media_previews",
    # Kontrol keamanan lokal instalasi: jangan pernah ditimpa oleh arsip data
    # (terutama backup lama/kustom yang dapat membuka kembali bootstrap admin).
    # Karena masuk SKIP, reset-all juga mempertahankannya.
    "admin_bootstrap_state",
    # Progress job latar bersama (ekspor async dll.) — sama transiennya dengan
    # backup_jobs; membawanya ke DB hasil restore = job "running" hantu.
    "background_jobs",
    # Download-center jobs/claims/TTL timestamps are runtime state. Replaying
    # them from JSON would revive ghosts and lose BSON TTL types. GridFS bytes
    # remain in the media archive for separately authorized orphan cleanup.
    "unduhan",
    # Kursor migrasi thumbnail WebP + stempel waktu activity-tracker —
    # runtime murni yang dibangun ulang sendiri; membawanya ke DB hasil
    # restore mengembalikan kursor migrasi ke posisi lama (audit kesegaran).
    "app_runtime",
    # Pengeluaran Tinify adalah keadaan akun penyedia, bukan data arsip.
    # Restore/reset tak boleh mengembalikan reservasi biaya ambigu ke nol.
    "tinify_budget",
    # Ledger berbasis hash turunan foto; tidak berisi foto/data induk.
    "foto_kompresi_status",
    # Observasi posisi IoT (Fase 11) — DIKECUALIKAN demi RETENSI, bukan demi
    # ukuran arsip. Retensi 30/90/365 hari ditegakkan TTL index; kalau observasi
    # ikut masuk arsip backup yang disimpan bertahun, jejak lokasi perangkat
    # perorangan bertahan jauh melewati batas yang dijanjikan DPIA — kepatuhan
    # yang benar di database tetapi bocor lewat pintu backup. Data ini juga
    # telemetri yang terus mengalir, bukan catatan penatausahaan yang wajib
    # dipulihkan. Registry perangkatnya (`iot_perangkat`) tetap di-backup.
    "iot_observasi",
    # Status mesin histeresis geofence (Fase 12) — DERIVABLE: ia hanya cermin
    # posisi terkini, dan observasi yang membentuknya pun tak ikut arsip. Yang
    # dipulihkan hanya akan menyatakan "aset ada di dalam area" berdasarkan
    # keadaan berbulan lalu — lebih menyesatkan daripada mulai dari nol.
    # ATURAN dan RIWAYAT PERINGATAN tetap di-backup (keduanya bukan transien).
    "iot_geofence_state",
}

# Koleksi yang _id-nya BERMAKNA (bukan ObjectId acak) → wajib dipertahankan saat
# backup/restore: counters (_id = "inventory_activity_ticket_{tahun}").
KEEP_ID_COLLECTIONS = {"counters", "galeri_rambu", "galeri_rambu_config"}

# Reset "HAPUS SEMUA": wipe seluruh data OPERASIONAL + GridFS, TAPI pertahankan
# akun & seluruh KONFIGURASI/pemetaan/MASTER REFERENSI agar pasca-reset admin
# tetap bisa login, kop surat tak hilang, dan referensi yang disusun payah-payah
# (pemetaan akun BAS, kodefikasi barang impor Excel, master pegawai/pejabat/
# ruangan/unit kerja, override masa manfaat, format nomor, kode klasifikasi)
# tidak perlu di-setup ulang manual. `akun_bas`/`persediaan_akun`/`kodefikasi`
# KHUSUSNYA tidak punya seed otomatis — kehilangannya = lenyap permanen.
# CATATAN GridFS: reset (server.py reset_all_data) menghapus fs.files/fs.chunks
# KECUALI berkas ber-`metadata.jenis: "foto_pegawai"` — koleksi `pegawai`
# dipertahankan, jadi fotonya juga harus tetap ada (hindari foto_file_id yatim).
RESET_KEEP_COLLECTIONS = {
    "users", "report_settings", "compression_quotas", "pdf_compression_quotas",
    # Penghitung kuota kirim email (lingkup, periode) — kuota sebenarnya ada
    # di penyedia; reset yang me-nol-kannya membuat indikator kuota BERBOHONG
    # (mengaku sisa penuh padahal jatah harian/bulanan sudah terpakai) —
    # alasan yang sama dengan compression_quotas di atas (audit kesegaran).
    "email_usage",
    "persuratan_settings", "klasifikasi_arsip", "masa_manfaat",
    "akun_bas", "persediaan_akun", "referensi_akun", "satker",
    "sbsk_standar",
    # Master referensi (ditambah saat audit backup/restore/reset — #407):
    "kodefikasi", "categories", "referensi_akun_hierarki",
    "unit_kerja", "pegawai", "pejabat", "ruangan",
    # Direktori pegawai LUAR (instansi eksternal & pihak ketiga) — master
    # bersama seluruh instansi, sama sifatnya dengan pegawai/unit_kerja.
    "instansi_luar", "satker_luar", "unit_kerja_luar", "pegawai_luar",
    # Penanda versi seed referensi akun — ikut dipertahankan agar konsisten
    # dengan `referensi_akun` (tanpa ini seed ter-replay; tidak merusak,
    # tapi inkonsisten — audit W7).
    "referensi_akun_meta",
    # Kalender penganggaran (jadwal siklus yang disusun manual) = konfigurasi
    # perencanaan, bukan data transaksi — REVIEW-9 R6.
    "penganggaran_kalender",
    # Hierarki spasial (Fase 2): registry level + denah kawasan berlapis.
    # Denah adalah hasil survei lapangan + impor SHP yang TIDAK bisa dibuat ulang
    # dengan mudah — memperlakukannya seperti master referensi (ruangan), bukan
    # data transaksi yang boleh direset.
    "spasial_level", "spasial_node",
    # Registri citra eksisting peta = konfigurasi (alamat ubin, batas, tanggal
    # rekam) yang disusun manual; ubinnya sendiri berkas statis di luar DB.
    "peta_lapisan",
    # Registry perangkat pelacak (Fase 11) = konfigurasi lapangan, bukan
    # transaksi. Token hanya ada sebagai HASH dan tak bisa dilihat ulang, jadi
    # reset yang menghapusnya memaksa provisioning ulang SETIAP perangkat di
    # lapangan satu per satu — biaya yang tak sebanding dengan "membersihkan
    # data". Observasinya sendiri tetap ikut terhapus (bukan RESET_KEEP).
    "iot_perangkat",
    # Aturan geofence = konfigurasi pengawasan yang disusun manual (perangkat
    # mana dipagari area mana), sekelas master referensi. Peringatan yang sudah
    # terbit TIDAK ikut dipertahankan — itu data transaksi.
    "iot_geofence_aturan",
    # Register izin darurat (Fase 14) = JEJAK AKUNTABILITAS pembukaan presisi
    # atas data perorangan. Justru catatan seperti inilah yang paling tak boleh
    # lenyap saat reset: kehilangannya menghapus bukti siapa membuka apa, kapan,
    # atas persetujuan siapa — sementara datanya sendiri sudah terlanjur dibuka.
    "iot_izin_darurat",
}

# Legacy name → canonical (untuk membaca backup lama; mis. activities.json).
LEGACY_COLLECTION_ALIASES = {"activities": "inventory_activities"}

# GridFS yang DIPERTAHANKAN saat reset "HAPUS SEMUA" — berkas yang tertaut ke
# koleksi RESET_KEEP (pegawai/pejabat) sehingga menghapusnya = referensi yatim:
#   • foto_pegawai / foto_pegawai_asli → pegawai.foto_file_id/foto_asli_file_id
#     (foto krop tampil + foto asli utk atur-ulang posisi — jenis di metadata)
#   • ttd_spesimen → pegawai/pejabat.ttd_file_id (spesimen tanda tangan; kind)
# CATATAN: berkas OPERASIONAL (ttd_sign, dokumen e-sign, foto aset, lampiran)
# TIDAK dipertahankan — koleksi induknya memang ikut direset.
RESET_KEEP_GRIDFS_JENIS = {"foto_pegawai", "foto_pegawai_asli",
                           "foto_pegawai_luar", "foto_pegawai_luar_asli"}
RESET_KEEP_GRIDFS_KIND = {"ttd_spesimen"}


def gridfs_dipertahankan_saat_reset(metadata) -> bool:
    """True bila satu berkas GridFS harus SELAMAT dari reset-all (tertaut koleksi
    yang dipertahankan: foto & spesimen TTD pegawai/pejabat). MURNI.

    Penanda dibaca dari `metadata`: `jenis` (foto) atau `kind` (spesimen ttd).
    """
    m = metadata or {}
    return (str(m.get("jenis") or "") in RESET_KEEP_GRIDFS_JENIS
            or str(m.get("kind") or "") in RESET_KEEP_GRIDFS_KIND)


def collections_to_process(all_names, skip=None):
    """Saring daftar nama koleksi → hanya koleksi DATA aplikasi.

    Buang GridFS (`fs.*`), koleksi sistem (`system.*`), & transient (SKIP).
    """
    skip = SKIP_COLLECTIONS if skip is None else skip
    return sorted(n for n in (all_names or [])
                  if n not in skip
                  and not n.startswith("fs.")
                  and not n.startswith("system."))


def collections_to_reset(all_names, keep=None, skip=None):
    """Koleksi yang DIHAPUS saat reset-all = koleksi aplikasi minus yang dipertahankan."""
    keep = RESET_KEEP_COLLECTIONS if keep is None else keep
    return [n for n in collections_to_process(all_names, skip) if n not in keep]


def collections_from_backup(zip_names):
    """Nama koleksi yang ADA di dalam ZIP backup (file `<name>.json` di root,
    kecuali metadata dan koleksi lokal/transien dalam ``SKIP_COLLECTIONS``).
    Restore mengiterasi INI agar koleksi data aplikasi di backup ikut
    dipulihkan meski DB tujuan masih kosong, tanpa dapat menimpa kontrol
    keamanan lokal instalasi."""
    return sorted(n[:-5] for n in (zip_names or [])
                  if n.endswith(".json") and n not in {"metadata.json", "backup-manifest.json"}
                  and "/" not in n and n[:-5] not in SKIP_COLLECTIONS)


# ── Arsip backup di server + jadwal otomatis (audit backup #407) ──

# Nama berkas arsip yang SAH: dibuat aplikasi sendiri — menolak traversal/injeksi
# saat unduh/hapus/restore-dari-arsip lewat parameter nama.
_NAMA_ARSIP_RE = re.compile(r"^backup_(otomatis|manual)_\d{8}_\d{6}\.zip$")


def nama_arsip_valid(nama) -> bool:
    """True hanya untuk nama berkas arsip buatan aplikasi (anti path-traversal)."""
    return bool(_NAMA_ARSIP_RE.match(str(nama or "")))


def _waktu_arsip(nama) -> str:
    """Kunci urut WAKTU dari nama arsip: potongan `YYYYMMDD_HHMMSS`. MURNI."""
    return str(nama)[-19:-4]


def arsip_untuk_dihapus(daftar_nama, retensi):
    """Nama arsip OTOMATIS terlama yang melebihi kuota retensi.

    `retensi` = jumlah arsip otomatis yang dipertahankan (min 1).
    REVIEW-9 R6 — dua perbaikan sekaligus:
    1. Urut berdasarkan STEMPEL WAKTU di nama (bukan seluruh nama): urut
       leksikografis nama penuh menempatkan semua `backup_manual_*` sebelum
       `backup_otomatis_*` ("m" < "o") sehingga justru backup MANUAL — termasuk
       yang baru dibuat — terhapus lebih dulu.
    2. Retensi hanya menyentuh arsip OTOMATIS; backup manual tidak pernah
       dihapus otomatis (dihapus lewat aksi eksplisit di UI).
    Nama tak-valid diabaikan (bukan buatan aplikasi — jangan pernah dihapus).
    """
    sah = sorted((n for n in (daftar_nama or [])
                  if nama_arsip_valid(n) and str(n).startswith("backup_otomatis_")),
                 key=_waktu_arsip)
    retensi = max(1, int(retensi or 1))
    return sah[:-retensi] if len(sah) > retensi else []


def saat_jadwal_tiba(jam_setelan, waktu_wib, tanggal_terakhir) -> bool:
    """True bila backup otomatis harian HARUS jalan sekarang.

    jam_setelan   : "HH:MM" (WIB) dari setelan.
    waktu_wib     : datetime zona WIB saat pengecekan.
    tanggal_terakhir: "YYYY-MM-DD" backup otomatis terakhir (atau ""/None).

    Jalan bila hari ini belum pernah jalan DAN waktu sudah >= jam setelan —
    toleran terhadap server sempat mati pada jam persisnya (jalan begitu
    hidup kembali di hari yang sama).
    """
    s = str(jam_setelan or "").strip()
    if not re.match(r"^\d{2}:\d{2}$", s):
        return False
    if str(tanggal_terakhir or "")[:10] == waktu_wib.strftime("%Y-%m-%d"):
        return False
    return waktu_wib.strftime("%H:%M") >= s
