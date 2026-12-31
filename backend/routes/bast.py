"""BAST SERAH TERIMA PENGGUNA — generator BA serah terima BMN lintas modul.

Format mengikuti contoh resmi satker (BAST Rumga & BA Robot Kit — dua docx
pemilik; intisari di scratchpad/format_bast.md) + PMK Nomor 40 Tahun 2024
(tata cara pelaksanaan penggunaan BMN — menggantikan PMK 246/2014 jo.
76/2019) & PMK 53/2023 (BMN di IKN):
kop → judul per jenis → nomor → narasi tanggal terbilang → identitas PIHAK
KESATU (penyerah) & PIHAK KEDUA (penerima) → dasar hukum → PASAL 1 + tabel
MULTI-ASET → pasal-pasal sesuai jenis → penutup → ttd 2 pihak → tembusan →
lampiran foto aset (opsional, sesuai setelan `sertakan_foto`).

Tujuh jenis serah terima (kebutuhan lapangan):
- penggunaan_melekat    : BAST ke pegawai (aset "Melekat ke" perorangan)
- mutasi_pengguna       : alih pemegang — PIHAK KESATU pemegang lama,
                          PIHAK KEDUA pemegang baru (diterapkan sesudah
                          dokumen lengkap melalui gerbang finalisasi)
- operasional_unit      : penanggung jawab operasional per unit/tempat/tugas
                          (+ daftar penanggung jawab tambahan opsional)
- penggunaan_sementara  : pinjam pakai internal ber-jangka waktu
- pengembalian          : arah balik (PIHAK KEDUA mengembalikan ke satker)
- pengembalian_almarhum : pengembalian BMN pemegang MENINGGAL DUNIA —
                          penyerah ahli waris/atasan, wajib blok dasar
                          (akta kematian) + saksi min. 2 (pola BA pihak
                          berhalangan tetap)
- lainnya               : jenis bebas (judul manual)

Register `bast_serah_terima` menyimpan tiap BAST (riwayat per aset dan per
pengguna terlacak); PDF dirender ulang kapan pun dari register.
"""
import asyncio
import hashlib
import io
import json
import logging
import uuid
from datetime import datetime, timezone
from typing import List, Literal, Optional

from fastapi import (APIRouter, Depends, File, Form, HTTPException, Request,
                     UploadFile)
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, ValidationError

import bast_naskah
import sppbmn
import penugasan_unit

from bast_pasal import validate_pj_tambahan
import kebijakan_penerima as kp
from auth_utils import (
    require_user, require_user_or_query_token, require_writer,
    require_writer_satker,
)
from db import db
from shared_utils import (
    cek_magic_gambar, get_idempotent_response, kode_satker_user, kunci_idem,
    log_audit, pastikan_akses_aset, pastikan_akses_dok_satker,
    reserve_idempotency_key, scope_query_field_satker, store_idempotent_response,
)

logger = logging.getLogger(__name__)

bast_router = APIRouter()

_PROJ = {"_id": 0}

JENIS_BAST = {
    "penggunaan_melekat": "Penggunaan Barang Milik Negara (Melekat ke Pengguna)",
    "mutasi_pengguna": "Mutasi/Alih Pemegang Barang Milik Negara",
    "operasional_unit": "Operasional Penggunaan Barang Milik Negara pada Unit/Tempat/Tugas",
    "penggunaan_sementara": "Operasional Penggunaan Sementara Barang Milik Negara",
    "pengembalian": "Pengembalian Barang Milik Negara",
    "pengembalian_almarhum": ("Pengembalian Barang Milik Negara — "
                              "Pemegang Meninggal Dunia"),
    "lainnya": "Serah Terima Barang Milik Negara",
}

# Jenis ber-ARAH BALIK (PIHAK KEDUA menyerahkan, PIHAK KESATU menerima).
# `pengembalian_almarhum` ikut keluarga ini: yang menyerahkan bukan almarhum
# melainkan AHLI WARIS/ATASAN LANGSUNG — karena itu ia butuh blok dasar
# (akta kematian) dan SAKSI, pola berita acara "pihak berhalangan tetap".
_JENIS_PENGEMBALIAN = frozenset({"pengembalian", "pengembalian_almarhum"})

# Celah tanda tangan basah BAST (mm) — dokumen ber-batas 2 halaman sehingga
# tak bisa memakai default _signature_block yang lebih lega. Ruang tambahan
# celah diambil dari jarak antar-baris blok TTD (pemisah visual, bukan area
# pena): pasangan ini yang terbesar yang masih lolos uji batas 2 halaman
# pada muatan terberat (test_semua_jenis_bast_maksimal_dua_halaman).
_CELAH_TTD_BAST = 14
_JARAK_BARIS_TTD_BAST = 3

# Dasar hukum BAST penggunaan BMN — dimutakhirkan (audit resmi): rezim
# PMK 246/PMK.06/2014 jo. 76/2019 telah DICABUT dan digantikan PMK Nomor 40
# Tahun 2024 tentang Tata Cara Pelaksanaan Penggunaan BMN.
DASAR_HUKUM = (
    "Undang-Undang Nomor 17 Tahun 2003 tentang Keuangan Negara;",
    "Peraturan Pemerintah Nomor 27 Tahun 2014 tentang Pengelolaan Barang "
    "Milik Negara/Daerah jo. PP Nomor 28 Tahun 2020;",
    "Peraturan Presiden Nomor 62 Tahun 2022 tentang Otorita Ibu Kota "
    "Nusantara;",
    "Peraturan Menteri Keuangan Nomor 40 Tahun 2024 tentang Tata Cara "
    "Pelaksanaan Penggunaan Barang Milik Negara;",
    "Peraturan Menteri Keuangan Nomor 53 Tahun 2023 tentang Pengelolaan "
    "Barang Milik Negara dan Aset Dalam Penguasaan di Ibu Kota Nusantara.",
)

# Bentuk RINGKAS dasar hukum untuk badan naskah — satu kalimat mengalir,
# rujukan hukum yang sama persis dengan DASAR_HUKUM di atas (yang tetap
# dipertahankan sebagai rujukan lengkap/dokumentasi).
DASAR_HUKUM_RINGKAS = (
    "Undang-Undang Nomor 17 Tahun 2003; Peraturan Pemerintah Nomor 27 Tahun "
    "2014 jo. Peraturan Pemerintah Nomor 28 Tahun 2020; Peraturan Presiden "
    "Nomor 62 Tahun 2022; Peraturan Menteri Keuangan Nomor 40 Tahun 2024; dan "
    "Peraturan Menteri Keuangan Nomor 53 Tahun 2023"
)


class PihakIn(BaseModel):
    pegawai_id: str = ""
    nama: str = ""
    nip: str = ""
    jabatan: str = ""
    alamat: str = ""
    # Kelompok pihak (PGW-06) — DIISI SERVER dari direktori lewat NIP dan
    # dibekukan pada BAST; kiriman klien ditimpa.
    kelompok: str = ""
    tataran: str = ""
    instansi_nama: str = ""


class PjTambahanIn(BaseModel):
    """Penanggung jawab tambahan pada BAST Operasional Unit/Tempat/Tugas.

    `nip` dan `asset_ids` ditambahkan atas permintaan pemilik: tanpa keduanya,
    Pasal 2 menamai orang tanpa pengenal yang bisa diverifikasi, dan tak
    pernah menyebut barang mana yang menjadi tanggung jawab siapa — padahal
    justru itu yang dicari orang saat membuka BAST setahun kemudian.
    """
    pegawai_id: str = ""
    nama: str = ""
    # NIP (ASN) atau NIK (non-ASN) — satu kolom, karena dokumen ini dipakai
    # keduanya dan memisahkannya hanya melahirkan kolom yang selalu kosong.
    nip: str = ""
    # Kelompok (PGW-06) — diisi server dari direktori, dibekukan.
    kelompok: str = ""
    tataran: str = ""
    instansi_nama: str = ""
    unit_tempat_tugas: str = ""
    # Unit eselon TERDALAM tempat orang ini bekerja — terisi otomatis saat
    # namanya dipilih dari Master Pegawai. Tetap bisa diketik manual: tidak
    # semua penanggung jawab terdaftar di sana (tenaga alih daya, mitra).
    unit_eselon: str = ""
    # Bagian dari `asset_ids` BAST yang melekat pada orang ini. Bukan daftar
    # bebas: divalidasi harus termasuk aset yang diserahterimakan, dan satu
    # aset hanya boleh melekat pada satu orang.
    asset_ids: List[str] = []
    peran_unit: Literal["operasional", "koordinator"] = "operasional"
    cakupan_semua: bool = False


class AlmarhumIn(BaseModel):
    """Identitas pemegang yang meninggal — DASAR berita acara pengembalian.
    Bukan penanda tangan; ia disebut di blok dasar bersama akta kematiannya."""
    nama: str = ""
    nip: str = ""
    tanggal_meninggal: str = ""
    nomor_akta_kematian: str = ""


class SaksiIn(BaseModel):
    """Saksi berita acara — WAJIB (min. 2) pada pengembalian almarhum, karena
    pihak yang seharusnya menyerahkan berhalangan tetap."""
    nama: str = ""
    jabatan: str = ""
    nip: str = ""


class BastIn(BaseModel):
    jenis: str
    judul_lainnya: Optional[str] = ""
    asset_ids: List[str]
    pihak_kedua: PihakIn
    kapasitas_penerima: Literal["perorangan", "unit_kerja"] = "perorangan"
    unit_kerja_penerima: str = Field(default="", max_length=160)
    pihak_pertama: Optional[PihakIn] = None   # default: kasatker/KPB pengaturan
    # Penyerah (Pihak Kesatu) adalah pejabat pengelola BMN yang bertindak
    # ATAS NAMA KPB (mis. Petugas Penatausahaan/Pengelola BMN Satker) — bila
    # true, dokumen ditandai "a.n. Kuasa Pengguna Barang". Baris Mengetahui
    # mengikuti _perlu_mengetahui agar wakil unit tidak tanda tangan ganda.
    penyerah_atas_nama_kpb: Optional[bool] = False
    nomor: Optional[str] = ""                 # bisa dari Booking Nomor persuratan
    tanggal: Optional[str] = ""               # default hari ini
    jangka_dari: Optional[str] = ""           # khusus penggunaan_sementara
    jangka_sampai: Optional[str] = ""
    # Penerima di luar satker (PGW-10): skema + dokumen dasar yang
    # dilaksanakan BAST fisik ini. Diperiksa `kebijakan_penerima`.
    skema: Optional[str] = ""
    dokumen_dasar_nomor: Optional[str] = ""
    dokumen_dasar_tanggal: Optional[str] = ""
    penanggung_jawab_tambahan: Optional[List[PjTambahanIn]] = None
    # Khusus `pengembalian_almarhum`: identitas almarhum (dasar BA) + saksi.
    almarhum: Optional[AlmarhumIn] = None
    saksi: Optional[List[SaksiIn]] = None
    tembusan: Optional[str] = ""              # override; default pengaturan
    sertakan_foto: Optional[bool] = False
    # Tampilkan kolom Nilai Perolehan pada PDF? None = ikut KEBIJAKAN satker
    # (Pengaturan/Master Satker); True/False = keputusan dokumen ini sendiri —
    # banyak satker menutup nilai pada naskah yang dipegang pegawai.
    tampilkan_nilai: Optional[bool] = None
    keterangan: Optional[str] = ""
    # Kompatibilitas klien lama. BAST baru SELALU menunggu bukti lengkap;
    # gerbang finalisasi yang menerapkan penyerahan, bukan operasi create.
    terapkan_ke_aset: Optional[bool] = False
    # Pesan nomor otomatis dari Registrasi Persuratan (tercatat di buku
    # agenda berstatus dibooking).
    # Kode klasifikasi arsip PILIHAN OPERATOR untuk dokumen ini.
    #
    # Keluhan pemilik: *"ketika buat BAST dan klik nomor otomatis dari
    # registrasi persuratan, bagian klasifikasi arsip tidak ada dan tidak ada
    # pilihan memilih klasifikasi arsip yang ada"*. Memang: jalur otomatis
    # lintas modul hanya pernah punya SATU sumber kode — aturan pemetaan
    # (modul + jenis naskah). Tak ada aturan yang cocok berarti slot
    # {kode_klasifikasi} pada nomor terbit KOSONG, tanpa satu pun galat, dan
    # tanpa cara memperbaikinya dari layar tempat dokumennya dibuat.
    kode_klasifikasi: str = ""
    booking_otomatis: Optional[bool] = False
    # Lampiran Surat Pernyataan Tanggung Jawab (opsional) — satu lembar per
    # penanggung jawab individual, ditandatangani orangnya sendiri.
    surat_pernyataan: Optional[bool] = False
    sertakan_sppbmn: bool = False
    nomor_sppbmn: str = Field("", max_length=120)
    dasar_sppbmn: str = Field("", max_length=500)
    tujuan_sppbmn: str = Field("", max_length=350)
    # ── REVISI BAST (mandat SURAT-3C) ──────────────────────────────────────
    # BAST yang sudah sah TIDAK PERNAH diedit: revisi = BAST BARU bernomor
    # baru yang menggantikan yang lama. `revisi_dari` = id BAST yang
    # digantikan; mode "mengubah" (koreksi isi, serah terima tetap terjadi)
    # atau "mencabut" (serah terimanya sendiri dibatalkan). Arsip lama utuh
    # dan PDF-nya diberi penanda telah direvisi; nomor agenda lama otomatis
    # ber-status keberlakuan lewat relasi antar surat (SURAT-3B).
    revisi_dari: Optional[str] = ""
    revisi_mode: Optional[str] = "mengubah"
    revisi_alasan: Optional[str] = ""
    # Pasal hasil suntingan DOCX (dibaca `bast_naskah`). Kosong = naskah baku.
    naskah: Optional[bast_naskah.NaskahIn] = None


async def _bekukan_kelompok(user, pihak: dict) -> dict:
    """Isi kelompok/tataran/instansi satu pihak dari direktori lewat NIP-nya
    (PGW-06) — internal satker pengguna dulu, lalu orang luar. Nilai kiriman
    klien selalu ditimpa; pihak tanpa NIP atau tak dikenal → kosong."""
    from functools import partial
    import direktori_pegawai as _dp
    d = dict(pihak or {})
    orang = await _dp.cari_orang(partial(scope_query_field_satker, user),
                                 d.get("nip"), database=db)
    d["kelompok"] = (orang or {}).get("kelompok", "")
    d["tataran"] = (orang or {}).get("tataran", "")
    d["instansi_nama"] = (orang or {}).get("instansi_nama", "")
    return d


@bast_router.get("/bast/referensi")
async def referensi_bast(_user: dict = Depends(require_user)):
    return {"jenis": [{"kode": k, "uraian": v} for k, v in JENIS_BAST.items()]}


@bast_router.get("/bast")
async def daftar_bast(asset_id: str = "", q: str = "", nip: str = "",
                      page: int = 1, page_size: int = 30,
                      _user: dict = Depends(require_user)):
    """Riwayat BAST (filter per aset / cari nama penerima & nomor).

    `nip` mengunci hasil pada identitas penerima (pihak_kedua.nip) — riwayat
    per pemegang tidak lagi tercampur nama mirip (audit G2 #7).
    """
    page, page_size = max(1, page), min(max(1, page_size), 100)
    query = {}
    if asset_id.strip():
        query["asset_ids"] = asset_id.strip()
    if nip.strip():
        query["pihak_kedua.nip"] = nip.strip()
    if q.strip():
        import re as _re
        rx = {"$regex": _re.escape(q.strip()), "$options": "i"}
        query["$or"] = [{"nomor": rx}, {"pihak_kedua.nama": rx},
                        {"unit_kerja_penerima": rx}, {"jenis": rx}]
    from shared_utils import scope_query_field_satker
    query = scope_query_field_satker(_user, query)
    total = await db.bast_serah_terima.count_documents(query)
    items = await (db.bast_serah_terima.find(
        query, {**_PROJ, "naskah_riwayat": 0, "operasi_naskah": 0})
                   .sort("created_at", -1)
                   .skip((page - 1) * page_size).limit(page_size)
                   .to_list(page_size))
    # STATUS TTD ELEKTRONIK ikut, satu kueri untuk sehalaman. Tanpa ini
    # Riwayat BAST tak punya cara menjawab "sudah ditandatangani belum?" —
    # dan tombol "Kirim ke TTD" tampak seperti satu-satunya jalan, sehingga
    # ditekan lagi dan lagi sementara permintaan yang lama menua sampai
    # tautannya mati.
    from ttd_penautan import lampirkan_status_ttd
    await lampirkan_status_ttd(db, "bast", items)
    return {"items": items, "total": total, "page": page,
            "total_pages": max(1, -(-total // page_size)),
            "label_jenis": JENIS_BAST}


def _orang_sama(a, b):
    def identitas(p, key):
        v = " ".join(str(p.get(key) or "").split()).casefold()
        return "" if v == "-" else v

    from identitas_bast import nomor_baku
    for key in ("nip", "pegawai_id", "nama"):
        x, y = identitas(a, key), identitas(b, key)
        if key == "nip":
            x, y = nomor_baku(x), nomor_baku(y)
        if x and y:
            return x == y
    return False


def _perlu_mengetahui(b):
    # Bekukan perangkapan pada tanggal penerbitan, termasuk saat cetak ulang.
    if b.get("kapasitas_penerima") == "unit_kerja" and b.get("penerima_merangkap_kpb"):
        return False
    return b.get("jenis") == "mutasi_pengguna" or bool(b.get("penyerah_atas_nama_kpb"))


async def _validasi_penerima_internal(payload, penyerah, kpb, satker, tanggal):
    """Hanya penempatan internal. Jangan percaya flag rangkap dari klien."""
    wakil = payload.kapasitas_penerima == "unit_kerja"
    if wakil and payload.jenis != "operasional_unit":
        raise HTTPException(400, "Penerimaan mewakili unit kerja hanya untuk BAST Operasional Unit.")
    if payload.jenis not in {"penggunaan_melekat", "operasional_unit", "penggunaan_sementara", "mutasi_pengguna"}:
        return {}
    p2 = payload.pihak_kedua
    p2.nip = p2.nip.strip()
    pihak = p2.model_dump()
    if _orang_sama(penyerah, pihak):
        raise HTTPException(400, "Penyerah dan penerima harus berbeda. Pilih petugas penyerah lain.")
    rangkap = _orang_sama(kpb, pihak)
    if not wakil:
        if rangkap:
            raise HTTPException(400, "KPB tidak dapat menjadi penerima perorangan.")
        return {}

    unit = " ".join(payload.unit_kerja_penerima.split())
    if not unit or p2.nip in ("", "-") or not p2.jabatan.strip():
        raise HTTPException(400, "Lengkapi unit kerja, nomor identitas, dan jabatan wakil unit.")
    if not satker or kpb.get("nip") in (None, "", "-") or kpb.get("nama") in (None, "", "-"):
        raise HTTPException(400, "Lengkapi identitas KPB satker pada tanggal BAST.")
    peg = await db.pegawai.find_one({"kode_satker": satker, "nip": p2.nip})
    if p2.pegawai_id and p2.pegawai_id != (peg or {}).get("id"):
        raise HTTPException(400, "Identitas wakil unit tidak sesuai Master Pegawai satker dokumen.")
    if rangkap:
        # Gunakan jabatan struktural, bukan kapasitas penandatangan kop KPB.
        p2.nama, p2.nip = kpb["nama"], kpb["nip"]
        jabatan = kpb.get("jabatan_dasar") or ""
        if jabatan and jabatan.casefold() != "kuasa pengguna barang":
            p2.jabatan = jabatan
    else:
        if not peg:
            raise HTTPException(400, "Pilih wakil unit dari Master Pegawai satker dokumen.")
        p2.nama = peg["nama"]
        p2.pegawai_id = peg["id"]
    if not penyerah.get("nip"):
        raise HTTPException(400, "Lengkapi nomor identitas penyerah di Referensi Pejabat.")
    if not _orang_sama(penyerah, kpb):
        from pejabat_utils import pejabat_berlaku_untuk_peran, peran_penyerah_bast
        from shared_utils import _q_pejabat_satker
        daftar = await db.pejabat.find(_q_pejabat_satker(satker)).to_list(2000)
        petugas = next((pj for peran in peran_penyerah_bast()
                        for pj in pejabat_berlaku_untuk_peran(daftar, peran, tanggal)
                        if pj.get("nip") == penyerah["nip"]), None)
        if not petugas:
            raise HTTPException(400, "Pilih pejabat penyerah BMN yang berlaku pada tanggal BAST.")
        penyerah.update(nama=petugas["nama"], jabatan=petugas.get("jabatan") or "")
        payload.penyerah_atas_nama_kpb = True
    else:
        from pejabat_utils import jabatan_kapasitas_kpb
        penyerah.update(nama=kpb["nama"], jabatan=jabatan_kapasitas_kpb(kpb))
        payload.penyerah_atas_nama_kpb = False
    await penugasan_unit.siapkan(db, payload, satker, kpb, penyerah)
    return {"unit_kerja_penerima": unit, "penerima_merangkap_kpb": rangkap, "versi_penugasan_unit": 1}


async def _penanda_tangan_bast(b: dict, user: dict) -> list:
    """Daftar penanda tangan BAST untuk e-sign — SINKRON dengan blok TTD
    yang dicetak `bast_pdf`: Pihak Pertama & Kedua, lalu "Mengetahui" KPB
    (pada mutasi pengguna / penyerah a.n. KPB — kaidah §11B), lalu seluruh
    saksi. Kondisi & resolver KPB-nya SAMA dengan cetakan; bila blok TTD
    PDF berubah, fungsi ini wajib ikut — tautan TTD yang lebih sedikit dari
    kolom di kertasnya membuat dokumen tak pernah bisa lengkap diteken.

    → list[dict {nama, nip, jabatan}] terurut sesuai dokumen.
    """
    hasil = []
    for p, peran in ((b.get("pihak_pertama") or {}, "Pihak Pertama"),
                     (b.get("pihak_kedua") or {}, "Pihak Kedua")):
        nama = str((p or {}).get("nama") or "").strip()
        if not nama:
            continue
        hasil.append({"nama": nama,
                      "nip": str((p or {}).get("nip") or "").strip(),
                      "jabatan": str((p or {}).get("jabatan") or peran).strip()})

    if _perlu_mengetahui(b):
        from pejabat_utils import jabatan_kapasitas_kpb
        from shared_utils import pengaturan_kop, resolve_penandatangan_kpb
        settings = await pengaturan_kop(kode_satker=b.get("kode_satker")) or {}
        kpb = (b.get("sppbmn") or {}).get("kpb") or await resolve_penandatangan_kpb(
            settings, b.get("tanggal"),
            str(b.get("kode_satker") or "").strip() or kode_satker_user(user)) or {}
        nama_kpb = str(kpb.get("nama") or "").strip()
        nip_kpb = str(kpb.get("nip") or "").strip()

        if nama_kpb and nama_kpb != "-" and not any(_orang_sama(kpb, p) for p in hasil):
            hasil.append({"nama": nama_kpb, "nip": nip_kpb,
                          "jabatan": f"Mengetahui — {jabatan_kapasitas_kpb(kpb)}"})

    for i, s in enumerate(
            [s for s in (b.get("saksi") or [])
             if str((s or {}).get("nama") or "").strip()], 1):
        hasil.append({"nama": str(s.get("nama")).strip(),
                      "nip": str(s.get("nip") or "").strip(),
                      "jabatan": str(s.get("jabatan") or "").strip()
                      or f"Saksi {i}"})
    return hasil


class KirimTtdIn(BaseModel):
    """Pilihan pengirim saat melempar BAST ke e-sign.

    Keduanya BERBAWAAN sama dengan perilaku lama, jadi klien yang belum tahu
    kolom ini (atau tombol yang dipakai tanpa membuka dialog) tetap berjalan
    persis seperti sebelumnya.
    """
    mode: str = "paralel"              # "paralel" | "berurutan"
    sifat_urgensi: str = "biasa"       # biasa | segera | sangat_segera


@bast_router.post("/bast/{bast_id}/kirim-ttd")
async def kirim_bast_ke_ttd(bast_id: str, payload: KirimTtdIn | None = None,
                            user: dict = Depends(require_writer)):
    """Buat permintaan TTD elektronik untuk sebuah BAST — dengan penaut
    TERSTRUKTUR (`doc_ref` = id BAST) + penanda tangan otomatis dari SEMUA
    kolom TTD dokumen (`_penanda_tangan_bast`: pihak, Mengetahui KPB, saksi).
    Ini titik masuk yang menautkan dunia BAST ke dunia e-sign secara
    terstruktur (fondasi propagasi otomatis: back-link signature_request_id
    ke BAST saat selesai, lalu cascade saat dibatalkan)."""
    from shared_utils import scope_query_field_satker
    b = await db.bast_serah_terima.find_one(
        scope_query_field_satker(user, {"id": bast_id}), _PROJ)
    if not b:
        raise HTTPException(status_code=404, detail="BAST tidak ditemukan")
    from routes.ttd import PermintaanIn, SignerIn, buat_permintaan
    # SURAT PERNYATAAN TANGGUNG JAWAB MENAMBAH TEMPAT TEKEN.
    #
    # BAST ber-SPTJ mencetak SATU LEMBAR TERSENDIRI untuk tiap penyata, dan
    # lembar itu menuntut tanda tangan orangnya sendiri. Selama `jumlah_ttd`
    # selalu 1, lembar pernyataan terbit KOSONG — dokumen resmi yang tampak
    # lengkap padahal belum diteken.
    #
    # Jumlahnya diturunkan dari `daftar_penyata`, fungsi YANG SAMA yang
    # dipakai `bast_pdf` mencetak lembarnya; menghitung sendiri di sini akan
    # melahirkan dua pendapat tentang "berapa lembar".
    _penyata = penugasan_unit.penyata(b) if b.get("surat_pernyataan") else []
    from ttd_lembar_pernyataan import terapkan_lembar_pernyataan
    dasar = terapkan_lembar_pernyataan(await _penanda_tangan_bast(b, user), _penyata)
    signers = [SignerIn(**s) for s in sppbmn.peserta(b, dasar, _penyata)]
    if not signers:
        raise HTTPException(
            status_code=400,
            detail="BAST belum memiliki pihak yang dapat menandatangani")
    # Jenis dokumen disimpan di ``doc_type`` dan ditampilkan sebagai badge di
    # registrasi TTD. Jangan menjejalkannya lagi ke judul: nomor BAST lazimnya
    # sudah berawalan "BAST-", sehingga data lama terbaca "BAST BAST-035/...".
    judul = str(b.get("nomor") or bast_id).strip()
    _pil = payload or KirimTtdIn()
    payload = PermintaanIn(judul=judul, doc_type="bast", doc_ref=str(bast_id),
                           mode=_pil.mode, sifat_urgensi=_pil.sifat_urgensi,
                           signers=signers)
    # buat_permintaan mengembalikan {id, judul, mode, links:[...]} + mencatat audit.
    # Untuk operator lintas satker, ikat permintaan ke satker dokumen
    # yang sudah lolos pengecekan akses, termasuk saat memeriksa manifest.
    penerbit = {**user, "kode_satker": b["kode_satker"]} if b.get("sppbmn") or b.get("versi_penugasan_unit") else user
    hasil = await buat_permintaan(payload=payload, user=penerbit)

    # LAMPIRKAN PDF BAST-nya (pola sama dengan LPB): tanpa ini penanda tangan
    # hanya melihat kanvas kosong — tak bisa MEMBACA yang ditandatanganinya
    # dan tak bisa MENGATUR letak pembubuhannya, dan dokumen ber-TTD tak bisa
    # diunduh sama sekali. PDF DIBEKUKAN sekarang (bukan dibangun ulang saat
    # diteken) supaya kop/pejabat/nomor tak berubah di antara "dikirim" dan
    # "diteken" — yang bersangkutan meneken persis dokumen yang ia baca.
    try:
        _resp = await bast_pdf(bast_id, _user=user)
        _buf = io.BytesIO()
        async for _potong in _resp.body_iterator:
            _buf.write(_potong if isinstance(_potong, bytes) else _potong.encode())
        _data = _buf.getvalue()
        from pypdf import PdfReader
        _n_hal = len(PdfReader(io.BytesIO(_data)).pages)
        _nama = f"BAST_{str(b.get('nomor') or bast_id)[:40].replace('/', '_')}.pdf"
        # GERBANG KOMPRESI. Sama seperti LPB: ditulis SEBELUM QR & spesimen
        # dibubuhkan, jadi yang dikompres masih naskah vektor polos.
        from gerbang_media import tulis_media as _tulis
        _fid, _ = await _tulis(_data, nama=_nama, content_type="application/pdf",
                               metadata={"kind": "bast", "bast_id": bast_id})
        lampiran = {"dok_file_id": str(_fid), "dok_nama": _nama, "dok_halaman": _n_hal}
        if b.get("sppbmn") or _resp.halaman_sptj:
            sr = await db.signature_requests.find_one({"id": hasil["id"]}, {"signers": 1})
        if b.get("versi_penugasan_unit") and not b.get("saksi") and (b.get("sppbmn") or _resp.halaman_sptj):
            lampiran["halaman_bast_unit"] = _resp.halaman_kpb
        if _resp.halaman_sptj:
            lampiran["halaman_sptj"] = penugasan_unit.peta_ttd(
                b, sr["signers"], _resp.halaman_sptj, _resp.awal_sppbmn or _n_hal + 1)
        if b.get("sppbmn"):
            lampiran["sppbmn"] = sppbmn.aturan_ttd(
                b["sppbmn"], sr["signers"], _resp.awal_sppbmn, _n_hal, _resp.halaman_kpb)
        await db.signature_requests.update_one({"id": hasil["id"]}, {"$set": lampiran})
        hasil = {**hasil, "dok_nama": _nama, "dok_halaman": _n_hal}
        if b.get("portal_otomasi"):
            from portal_bast_validitas import bekukan_manifest_bast
            await bekukan_manifest_bast(db, b, hasil["id"])
    except HTTPException:
        raise
    except Exception:
        # Lampiran gagal (mis. render PDF) TIDAK menggugurkan permintaan yang
        # sudah terbit + link yang sudah dikirim — penanda tangan tetap bisa
        # meneken (mode tanpa dokumen, perilaku lama).
        logger.warning("Lampiran PDF BAST %s ke permintaan TTD gagal", bast_id,
                       exc_info=True)
        if b.get("portal_otomasi"):
            raise HTTPException(409, "Dokumen atau manifest BAST belum berhasil "
                                "dibekukan. Permintaan belum dapat mengaktifkan BMN Saya.")
    return hasil


async def _periksa_bast_luar(payload, user):
    """BAST kepada/dari penerima di luar satker (PGW-10, kerangka).

    PIHAK KEDUA harus orang luar dari direktori (bukan diketik bebas): jenis
    instansi dan kapasitas bertindaknya dibaca dari sana, bukan dari klien.
    Galat kelengkapan → 400 dengan rinciannya; lolos → 409 selama butir
    pasalnya belum disahkan (`kebijakan_penerima.NASKAH_LUAR_SIAP`)."""
    nip = str(payload.pihak_kedua.nip or "").strip()
    orang = await db.pegawai_luar.find_one(
        {"nip": nip}, {"_id": 0, "jenis_instansi": 1, "kapasitas_bertindak": 1,
                       "kelompok": 1}) if nip else None
    if not orang:
        raise HTTPException(status_code=400, detail=(
            "PIHAK KEDUA BAST penerima luar harus dipilih dari direktori orang "
            "luar (instansi eksternal atau pihak ketiga)"))
    galat = kp.periksa_penyerahan(
        payload.skema, orang.get("jenis_instansi"), orang.get("kapasitas_bertindak"),
        {"nomor": payload.dokumen_dasar_nomor, "tanggal": payload.dokumen_dasar_tanggal,
         "jangka_dari": payload.jangka_dari, "jangka_sampai": payload.jangka_sampai})
    if galat:
        raise HTTPException(status_code=400, detail="; ".join(galat))
    if not kp.NASKAH_LUAR_SIAP:
        raise HTTPException(status_code=409, detail=kp.PESAN_GERBANG)


def _gerbang_pinjaman(jenis, aset, sumber_revisi=None):
    """Aturan penggunaan sementara (pinjam pakai internal) — MURNI, 409.

    1. Barang yang SEDANG dipinjam hanya boleh menerima BAST Pengembalian
       (atau revisi BAST pinjamannya sendiri). Mutasi/penggunaan melekat ke
       orang lain di tengah pinjaman diam-diam mengubah pinjaman menjadi
       penyerahan tetap.
    2. Barang yang MASIH dipegang pegawai (amanah BAST, atau NIP pemegang
       tercatat) tidak boleh langsung dipinjamkan ke orang lain: finalisasi
       BAST menimpa pemegang, lalu BAST pengembalian mengosongkannya —
       pemegang semula hilang dan amanah BMN Saya-nya dicabut permanen.
       Kembalikan dulu ke satker (BAST Pengembalian), atau gunakan Mutasi
       Pemegang bila memang dialihkan permanen.
    """
    from shared_utils import info_pinjaman_aktif
    id_revisi = (sumber_revisi or {}).get("id")
    for a in aset or []:
        label = f"{a.get('asset_code') or ''} NUP {a.get('NUP') or ''}".strip()
        pinjam = info_pinjaman_aktif(a)
        if pinjam and jenis not in _JENIS_PENGEMBALIAN and pinjam["bast_id"] != id_revisi:
            raise HTTPException(status_code=409, detail=(
                f"Aset {label} sedang dipinjam {pinjam['peminjam'] or 'pegawai'} "
                f"(BAST {pinjam['nomor'] or pinjam['bast_id']}). Buat BAST "
                f"Pengembalian dahulu."))
        if jenis != "penggunaan_sementara":
            continue
        amanah = a.get("amanah_bast") or {}
        dipegang = ((amanah.get("aksi") == "serah" and amanah.get("bast_id") != id_revisi)
                    or str(a.get("pengguna_nip") or "").strip())
        if dipegang and not pinjam:
            raise HTTPException(status_code=409, detail=(
                f"Aset {label} masih dipegang {a.get('user') or 'pegawai'}. "
                f"Penggunaan sementara hanya untuk barang yang tidak sedang "
                f"dipegang: buat BAST Pengembalian dahulu, atau gunakan BAST "
                f"Mutasi Pemegang bila barang memang dialihkan permanen."))


async def _siapkan_bast(payload: BastIn, user: dict):
    """Validasi dan susun snapshot tanpa menulis register atau memesan nomor."""
    if payload.jenis in kp.JENIS_BAST_LUAR:
        await _periksa_bast_luar(payload, user)
    if payload.jenis not in JENIS_BAST:
        raise HTTPException(status_code=400,
                            detail=f"Jenis BAST tidak dikenal: {payload.jenis}")
    # ── Validasi REVISI (SURAT-3C): rantai lurus, beralasan, satu pengganti ─
    sumber_revisi = None
    if str(payload.revisi_dari or "").strip():
        sumber_revisi = await db.bast_serah_terima.find_one(
            {"id": str(payload.revisi_dari).strip()}, _PROJ)
        if not sumber_revisi:
            raise HTTPException(status_code=404,
                                detail="BAST yang direvisi tidak ditemukan")
        await pastikan_akses_dok_satker(user, sumber_revisi)
        if str(payload.revisi_mode or "") not in ("mengubah", "mencabut"):
            raise HTTPException(status_code=400, detail=(
                "Mode revisi tidak dikenal (pilihan: mengubah, mencabut)"))
        if not str(payload.revisi_alasan or "").strip():
            raise HTTPException(status_code=400, detail=(
                "Alasan revisi wajib diisi — tercatat pada dokumen pengganti "
                "dan jejak audit"))
        if sumber_revisi.get("direvisi_oleh"):
            # Rantai revisi harus LURUS: BAST yang sudah punya pengganti tak
            # boleh direvisi lagi (dua pengganti = dua kebenaran). Revisi
            # berikutnya dibuat dari pengganti TERBARU.
            raise HTTPException(status_code=409, detail=(
                "BAST ini sudah punya pengganti — buat revisi dari BAST "
                "penggantinya (revisi terbaru), bukan dari arsip lama"))
        if set(payload.asset_ids) != set(sumber_revisi.get("asset_ids") or []):
            raise HTTPException(409, "Revisi harus mencakup seluruh barang BAST sumber; "
                                "gunakan BAST mutasi/pengembalian terpisah untuk sebagian barang.")
    if not payload.asset_ids:
        raise HTTPException(status_code=400, detail="Pilih minimal satu aset")
    if not str(payload.pihak_kedua.nama or "").strip():
        raise HTTPException(status_code=400, detail="Nama PIHAK KEDUA wajib diisi")
    if payload.jenis == "penggunaan_sementara" and not (
            str(payload.jangka_dari or "").strip()
            and str(payload.jangka_sampai or "").strip()):
        raise HTTPException(status_code=400, detail=(
            "Penggunaan sementara wajib ber-jangka waktu (dari & sampai)"))
    if payload.jenis == "penggunaan_sementara":
        try:
            awal = datetime.strptime(str(payload.jangka_dari).strip(), "%Y-%m-%d").date()
            akhir = datetime.strptime(str(payload.jangka_sampai).strip(), "%Y-%m-%d").date()
        except ValueError:
            raise HTTPException(400, "Tanggal penggunaan sementara harus valid (YYYY-MM-DD)")
        if awal > akhir:
            raise HTTPException(400, "Tanggal mulai penggunaan sementara tidak boleh setelah tanggal berakhir")
    _saksi = [s for s in (payload.saksi or []) if str(s.nama or "").strip()]
    if payload.jenis == "pengembalian_almarhum":
        # Dasar BA: identitas almarhum WAJIB — tanpanya dokumen tak menjelaskan
        # mengapa yang menyerahkan bukan pemegang tercatat.
        if not str((payload.almarhum.nama if payload.almarhum else "") or "").strip():
            raise HTTPException(status_code=400, detail=(
                "Nama pemegang yang meninggal wajib diisi (dasar berita acara)"))
        if not str((payload.almarhum.tanggal_meninggal if payload.almarhum else "")
                   or "").strip():
            raise HTTPException(status_code=400, detail=(
                "Tanggal meninggal wajib diisi (dasar berita acara)"))
        # Saksi WAJIB min. 2 — pihak yang seharusnya menyerahkan berhalangan
        # tetap, sehingga keabsahan bertumpu pada kesaksian (pola BA berhalangan
        # tetap; tak diatur norma nasional → dikodifikasi di sini).
        if len(_saksi) < 2:
            raise HTTPException(status_code=400, detail=(
                "Pengembalian BMN almarhum wajib disaksikan minimal 2 saksi"))

    aset = await db.assets.find(
        {"id": {"$in": payload.asset_ids}, "dihapus": {"$ne": True}},
        {"_id": 0, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
         "brand": 1, "model": 1, "serial_number": 1, "condition": 1,
         "purchase_date": 1, "purchase_price": 1, "activity_id": 1,
         "kode_satker": 1, "user": 1, "pengguna_nip": 1,
         "pengguna_jabatan": 1, "pengguna_melekat_ke": 1, "kode_register": 1,
         "version": 1, "bast_terakhir": 1, "amanah_bast": 1,
         "photos": 1, "photo_gridfs_ids": 1, "thumbnail_index": 1},
    ).to_list(500)
    wakil = payload.kapasitas_penerima == "unit_kerja"
    if not wakil and any(p.peran_unit == "koordinator" or p.cakupan_semua
                         for p in payload.penanggung_jawab_tambahan or []):
        raise HTTPException(400, "Koordinator hanya untuk penerimaan unit kerja.")
    if wakil and payload.revisi_mode == "mencabut" and payload.surat_pernyataan:
        raise HTTPException(400, "Pencabutan tidak menerbitkan SPTJ baru.")
    abaikan_peran = set() if wakil else {"peran_unit", "cakupan_semua"}
    _galat_pj = validate_pj_tambahan(
        [p.model_dump(exclude=abaikan_peran) for p in (payload.penanggung_jawab_tambahan or [])],
        payload.asset_ids)
    if _galat_pj:
        raise HTTPException(status_code=400, detail="; ".join(_galat_pj))
    if len(aset) != len(set(payload.asset_ids)):
        raise HTTPException(status_code=404,
                            detail="Sebagian aset tidak ditemukan/terhapus")
    for a in aset:
        await pastikan_akses_aset(user, a)
    if wakil and payload.penanggung_jawab_tambahan and payload.revisi_mode != "mencabut":
        if any(not str(a.get("asset_code") or "").strip() or not str(a.get("NUP") or "").strip()
               for a in aset):
            raise HTTPException(400, "Lengkapi kode barang dan NUP sebelum membagi tugas unit.")
    _gerbang_pinjaman(payload.jenis, aset, sumber_revisi)

    # Stempel efektif SATU kali untuk BAST + surat booking + default pihak
    # pertama: dokumen buatan super-admin pusat ikut satker aset yang
    # diserahterimakan — stempel "" tampil di riwayat & buku agenda SEMUA
    # satker (kebocoran yang dilaporkan pemilik).
    from shared_utils import (kode_satker_efektif_dari_aset, pengaturan_kop,
                              resolve_penandatangan_kpb)
    from satker_utils import tampilkan_nilai_dokumen
    ks_efektif = await kode_satker_efektif_dari_aset(
        user, [a["id"] for a in aset])
    settings = await pengaturan_kop(kode_satker=ks_efektif) or {}
    now = datetime.now(timezone.utc)
    tanggal = str(payload.tanggal or "").strip()[:10] or now.date().isoformat()
    surat_penunjukan = (await sppbmn.siapkan(db, payload, ks_efektif, tanggal, aset)
                        if payload.sertakan_sppbmn else None)
    kpb = (surat_penunjukan["kpb"] if surat_penunjukan else
           await resolve_penandatangan_kpb(settings, tanggal, ks_efektif))
    p1 = payload.pihak_pertama
    # Default alamat pihak = SEMUA baris alamat kantor digabung "; " — setelan
    # multi-baris (2+ alamat kantor) tidak boleh terpotong ke baris pertama
    # saja pada identitas pihak; isian manual dari form selalu menang.
    alamat_p1 = (p1.alamat.strip() if p1 and p1.alamat.strip()
                 else "; ".join(
                     ln.strip() for ln in
                     str(settings.get("alamat_instansi") or "").splitlines()
                     if ln.strip()))
    if p1 and p1.nama.strip() and (not surat_penunjukan or payload.penyerah_atas_nama_kpb):
        # Identitas diketik di form (pemegang lama mutasi / pejabat penyerah)
        # dipakai APA ADANYA — NIP/jabatan kosong tidak boleh diisi silang
        # dengan data KPB (identitas campur-aduk pada dokumen resmi).
        pihak_pertama = {"nama": p1.nama.strip(), "nip": p1.nip.strip(),
                         "jabatan": p1.jabatan.strip(), "alamat": alamat_p1,
                         "pegawai_id": p1.pegawai_id.strip()}
    else:
        # Kosong = otomatis KPB aktif dari REFERENSI PEJABAT satker aset pada
        # tanggal BAST (fallback setelan kasatker) — bukan setelan mentah yang
        # bisa kosong/kedaluwarsa. Placeholder "-" dinormalkan ke "" agar PDF
        # tetap mencetak garis titik untuk diisi manual.
        from pejabat_utils import jabatan_kapasitas_kpb

        def _isi(v):
            v = str(v or "").strip()
            return "" if v == "-" else v

        pihak_pertama = {
            "nama": _isi(kpb["nama"]),
            "nip": _isi(kpb["nip"]),
            # Kapasitas mengikuti KOP dokumen: BAST ber-kop KPB → ia bertindak
            # "(Plt./Plh.) Kuasa Pengguna Barang", bukan jabatan strukturalnya
            # (mis. "Direktur ...") yang berlaku pada naskah kop unitnya sendiri.
            "jabatan": jabatan_kapasitas_kpb(kpb),
            "alamat": alamat_p1,
        }
    if payload.jenis == "mutasi_pengguna" and not (
            payload.pihak_pertama and str(payload.pihak_pertama.nama or "").strip()):
        raise HTTPException(status_code=400, detail=(
            "Mutasi pemegang: isi PIHAK KESATU (pemegang lama) — "
            "PIHAK KEDUA adalah pemegang baru"))
    # PIHAK KESATU meninggal dunia → TOLAK untuk SEMUA jenis: almarhum tak
    # dapat menandatangani penyerahan. Termasuk pengembalian_almarhum — di
    # sana penyerah justru ahli waris/atasan (yang hidup); identitas almarhum
    # dicatat di blok `almarhum`, bukan sebagai PIHAK KESATU.
    nip1 = str(pihak_pertama.get("nip") or "").strip()
    if nip1:
        from pegawai_utils import is_meninggal
        # Scope satker (REVIEW-9 R15): Master Pegawai per-satker. Tanpa scope,
        # validasi ini membaca — dan pesan galatnya MEMBOCORKAN nama — pegawai
        # satker lain hanya dari tebakan NIP.
        peg1 = await db.pegawai.find_one(
            scope_query_field_satker(user, {"nip": nip1}),
            {"_id": 0, "nama": 1, "status": 1})
        if not peg1:
            # Orang luar (PGW-06): direktori bersama, tanpa scope satker.
            peg1 = await db.pegawai_luar.find_one(
                {"nip": nip1}, {"_id": 0, "nama": 1, "status": 1})
        if peg1 and is_meninggal(peg1):
            raise HTTPException(status_code=400, detail=(
                f"{peg1.get('nama') or nip1} berstatus Meninggal Dunia di "
                "Master Pegawai — tidak dapat menjadi PIHAK KESATU/"
                "penanda tangan. Gunakan BAST Pengembalian (Pemegang Wafat) "
                "dengan penyerah ahli waris/atasan; identitas almarhum diisi "
                "pada bagian dasar berita acara."))

    data_unit = await _validasi_penerima_internal(payload, pihak_pertama, kpb, ks_efektif, tanggal)
    lingkup_pegawai = {**user, "kode_satker": ks_efektif} if surat_penunjukan or data_unit else user
    record = {
        "id": str(uuid.uuid4()),
        "kode_satker": ks_efektif,
        "jenis": payload.jenis,
        "judul_lainnya": str(payload.judul_lainnya or "").strip(),
        "nomor": str(payload.nomor or "").strip(),
        "surat_id": "",
        "tanggal": tanggal,
        "kapasitas_penerima": payload.kapasitas_penerima,
        **data_unit,
        **({"sppbmn": surat_penunjukan} if surat_penunjukan else {}),
        "pihak_pertama": await _bekukan_kelompok(lingkup_pegawai, pihak_pertama),
        "pihak_kedua": await _bekukan_kelompok(lingkup_pegawai, payload.pihak_kedua.model_dump()),
        "asset_ids": [a["id"] for a in aset],
        # Snapshot identitas utk dokumen (foto TIDAK disnapshot — diambil
        # saat render bila sertakan_foto).
        "aset": [{k: a.get(k) for k in ("id", "asset_code", "NUP", "asset_name",
                                        "brand", "model", "serial_number",
                                        "condition", "purchase_date",
                                        "purchase_price")} for a in aset],
        "jangka_dari": str(payload.jangka_dari or "").strip()[:10],
        "jangka_sampai": str(payload.jangka_sampai or "").strip()[:10],
        "penanggung_jawab_tambahan": [
            await _bekukan_kelompok(lingkup_pegawai, p.model_dump(exclude=abaikan_peran))
            for p in (payload.penanggung_jawab_tambahan or [])
            if str(p.nama or "").strip()],
        # Pilihan lampiran DIBEKUKAN pada dokumen, bukan dibaca dari kebijakan
        # saat mencetak: BAST yang sudah ditandatangani harus tercetak sama
        # persis kapan pun diunduh ulang.
        "surat_pernyataan": bool(payload.surat_pernyataan),
        # Dasar & saksi (khusus pengembalian almarhum; kosong utk jenis lain)
        "almarhum": (payload.almarhum.model_dump()
                     if payload.jenis == "pengembalian_almarhum" and payload.almarhum
                     else {}),
        "saksi": [s.model_dump() for s in _saksi],
        "tembusan": str(payload.tembusan or "").strip(),
        # Delegasi penyerahan a.n. KPB hanya relevan pada non-mutasi (mutasi
        # sudah otomatis ber-"Mengetahui KPB").
        "penyerah_atas_nama_kpb": (bool(payload.penyerah_atas_nama_kpb)
                                   and payload.jenis != "mutasi_pengguna"),
        "sertakan_foto": bool(payload.sertakan_foto),
        # Keputusan penyajian nilai DIBEKUKAN bersama dokumen: kebijakan satker
        # boleh berubah kemudian, tetapi BAST yang sudah ditandatangani harus
        # tercetak ulang persis seperti saat diterbitkan.
        "tampilkan_nilai": tampilkan_nilai_dokumen(settings,
                                                   payload.tampilkan_nilai),
        "terapkan_ke_aset": bool(payload.terapkan_ke_aset),
        "keterangan": str(payload.keterangan or "").strip(),
        "created_by": user.get("username", "system"),
        "created_at": now.isoformat(),
    }
    if payload.naskah:
        record["naskah"] = _naskah_atau_422(bast_naskah.bersihkan, payload.naskah)
    if sumber_revisi:
        record.update({
            "revisi_dari": sumber_revisi["id"],
            "revisi_dari_nomor": sumber_revisi.get("nomor") or "",
            "revisi_ke": int(sumber_revisi.get("revisi_ke") or 0) + 1,
            "revisi_mode": str(payload.revisi_mode),
            "revisi_alasan": str(payload.revisi_alasan).strip(),
        })
    # Validasi penerima ke Master Pegawai — gerbang BERSAMA `penerima_utils`.
    # Aturannya lahir di sini, lalu dibutuhkan sama persis oleh pengeluaran
    # barang persediaan; disatukan supaya cabang penolakan almarhum — cabang
    # yang jarang dijalankan dan karena itu jarang diperiksa orang — tak
    # tercecer di salah satu salinan.
    #
    # Scope satker (REVIEW-9 R15): flag "terdaftar" + nama penerima harus dari
    # Master Pegawai SATKER INI, bukan seluruh instansi.
    from functools import partial as _partial

    from penerima_utils import PenerimaMeninggal, periksa_penerima

    nip2 = str(record["pihak_kedua"].get("nip") or "").strip()
    try:
        peg, peringatan_pegawai = await periksa_penerima(
            db, _partial(scope_query_field_satker, lingkup_pegawai), nip2)
    except PenerimaMeninggal as e:
        raise HTTPException(status_code=400, detail=e.pesan)
    if nip2:
        record["pihak_kedua_terdaftar"] = bool(peg)
    if record.get("naskah"):
        baku = await _cetak_pdf_bast(record, settings, user, keluaran="naskah")
        if baku["sidik_baku"] != record["naskah"]["sidik_baku"]:
            raise HTTPException(422, (
                "Isian BAST berubah setelah DOCX diunggah sehingga pasal bakunya ikut "
                "berubah. Lepas naskah DOCX, unduh DOCX baru, lalu sunting kembali."))
    return record, settings, aset, peringatan_pegawai


def _naskah_atau_422(fungsi, *args):
    try:
        return fungsi(*args)
    except bast_naskah.NaskahTidakTerbaca as exc:
        raise HTTPException(422, str(exc)) from exc


async def _baca_unggahan_docx(file: UploadFile):
    nama = str(file.filename or "").replace("\\", "/").rsplit("/", 1)[-1]
    nama = "".join(c for c in nama if c.isprintable())[:180]
    if not nama.lower().endswith(".docx"):
        raise HTTPException(422, "Pilih berkas Word berformat .docx")
    data = await file.read(bast_naskah.MAKS_BYTE + 1)
    naskah, terkunci = await asyncio.to_thread(
        _naskah_atau_422, bast_naskah.baca_docx, data)
    return data, nama, naskah, terkunci


async def _cocokkan_docx(b, settings, user, nama, naskah, terkunci):
    """Bandingkan DOCX terunggah dengan naskah BAST yang sedang berlaku."""
    baku = await _cetak_pdf_bast(b, settings, user, keluaran="naskah")
    acuan = await _cetak_pdf_bast(b, settings, user, keluaran="docx")
    _, seharusnya = await asyncio.to_thread(bast_naskah.baca_docx, acuan)
    return {
        "naskah": {**naskah, "sidik_baku": baku["sidik_baku"], "nama_berkas": nama},
        "perubahan": bast_naskah.ringkas_perubahan(b.get("naskah") or baku, naskah),
        "peringatan": bast_naskah.beda_terkunci(seharusnya, terkunci),
    }


def _respons_docx(data, nama):
    return StreamingResponse(io.BytesIO(data), media_type=bast_naskah.MIME_DOCX, headers={
        "Content-Disposition": f'attachment; filename="{nama}.docx"',
        "Cache-Control": "private, no-store"})


@bast_router.post("/bast/naskah-docx")
async def unduh_docx_isian(payload: BastIn, user: dict = Depends(require_writer_satker)):
    """DOCX dari isian yang belum disimpan, untuk disunting pasalnya."""
    record, settings, _, _ = await _siapkan_bast(payload, user)
    return _respons_docx(await _cetak_pdf_bast(record, settings, user, keluaran="docx"),
                         "Naskah_BAST")


@bast_router.post("/bast/naskah-docx/baca")
async def baca_docx_isian(payload: str = Form(..., max_length=2_000_000),
                          file: UploadFile = File(...),
                          user: dict = Depends(require_writer_satker)):
    """Kenali pasal pada DOCX terunggah tanpa menyimpan apa pun."""
    try:
        isian = BastIn.model_validate_json(payload)
    except ValidationError as exc:
        raise HTTPException(422, "Isian BAST tidak valid. Muat ulang formulir.") from exc
    _, nama, naskah, terkunci = await _baca_unggahan_docx(file)
    # Unggahan baru menggantikan suntingan sebelumnya, termasuk yang sudah
    # tidak cocok lagi dengan isian.
    record, settings, _, _ = await _siapkan_bast(
        isian.model_copy(update={"naskah": None}), user)
    return await _cocokkan_docx(record, settings, user, nama, naskah, terkunci)


@bast_router.get("/bast/{bast_id}/docx")
async def bast_docx(bast_id: str, user: dict = Depends(require_user_or_query_token)):
    """DOCX suntingan untuk BAST tersimpan; lampiran hanya dibuat pada PDF."""
    b, settings = await _sumber_pdf_bast(bast_id, user, _PROJ)
    return _respons_docx(await _cetak_pdf_bast(b, settings, user, keluaran="docx"),
                         f"BAST_{b['id'][:8]}")


async def _alasan_naskah_terkunci(b):
    """Isi dokumen hanya boleh berubah selama belum dipakai siapa pun."""
    if b.get("direvisi_oleh"):
        return "BAST ini sudah digantikan. Gunakan BAST penggantinya."
    if ((b.get("bukti") or {}).get("file_id") or b.get("dokumen_akhir")
            or (b.get("portal_otomasi") or {}).get("ever_applied")):
        return "BAST sudah memiliki bukti atau arsip. Perubahan isi melalui Revisi."
    # Permintaan yang dibatalkan tidak mengunci: justru dibatalkan agar isinya
    # dapat dibetulkan sebelum dikirim ulang.
    if await db.signature_requests.find_one(
            {"doc_type": "bast", "doc_ref": b["id"], "status": {"$ne": "batal"}}, {"_id": 1}):
        return "BAST sudah dikirim untuk ditandatangani. Perubahan isi melalui Revisi."
    return ""


@bast_router.post("/bast/{bast_id}/naskah")
async def unggah_naskah_bast(bast_id: str, request: Request, file: UploadFile = File(...),
                             user: dict = Depends(require_writer_satker)):
    """Ganti pasal BAST tersimpan dengan isi DOCX. PDF berikutnya memakainya."""
    b, settings = await _sumber_pdf_bast(bast_id, user, _PROJ)
    versi, operasi = _header_otomasi_bast(request, user, bast_id, "naskah")
    data, nama, naskah, terkunci = await _baca_unggahan_docx(file)
    sha = hashlib.sha256(data).hexdigest()
    sidik = _sidik_operasi_bast({"version": versi, "filename": nama, "sha256": sha})

    def ulang(dok):
        for op in dok.get("operasi_naskah") or []:
            if op["kunci"] == operasi:
                if op["sidik"] != sidik:
                    raise HTTPException(409, "Idempotency-Key sudah dipakai untuk unggahan berbeda")
                return op["hasil"]
        return None
    if lama := ulang(b):
        return lama
    alasan = await _alasan_naskah_terkunci(b)
    if alasan:
        raise HTTPException(409, alasan)
    if versi != int(b.get("naskah_version") or 1):
        raise HTTPException(409, "Naskah BAST berubah. Muat ulang riwayat sebelum mengunggah")
    cocok = await _cocokkan_docx(b, settings, user, nama, naskah, terkunci)
    hasil = {"ok": True, "version": versi, "perubahan": cocok["perubahan"],
             "peringatan": cocok["peringatan"]}
    if not cocok["perubahan"]["berubah"]:
        return hasil
    now = datetime.now(timezone.utc).isoformat()
    baru = {**cocok["naskah"], "sha256": sha, "diunggah_pada": now,
            "oleh": user.get("username") or "system"}
    # Pastikan naskahnya benar-benar dapat dicetak sebelum menggantikan yang lama.
    await _cetak_pdf_bast({**b, "naskah": baru}, settings, user)
    hasil["version"] = versi + 1
    kunci = ("naskah", "naskah_version", "bukti", "dokumen_akhir", "portal_otomasi",
             "signature_request_id", "direvisi_oleh", "tt_dicabut")
    query = {"id": bast_id, **{k: {"$eq": b[k]} if k in b else {"$exists": False}
                              for k in kunci}}
    push = {"operasi_naskah": {"kunci": operasi, "sidik": sidik, "hasil": hasil}}
    if b.get("naskah"):
        push["naskah_riwayat"] = b["naskah"]
    ubah = {"$set": {"naskah": baru, "naskah_version": versi + 1, "updated_at": now},
            "$push": push}
    if b.get("portal_otomasi"):
        # Unggahan bukti yang sedang berjalan harus kalah: isinya sudah berganti.
        ubah["$inc"] = {"portal_otomasi.version": 1}
    changed = await db.bast_serah_terima.update_one(query, ubah)
    if not changed.matched_count:
        terkini = await db.bast_serah_terima.find_one({"id": bast_id}, _PROJ) or {}
        if lama := ulang(terkini):
            return lama
        raise HTTPException(409, "BAST berubah selama proses. Muat ulang riwayat lalu coba lagi")
    r = cocok["perubahan"]
    await log_audit("naskah_bast", "", username=baru["oleh"],
                    detail=(f"Naskah BAST {b.get('nomor') or bast_id} diganti dari DOCX {nama}: "
                            f"{r['butir_baru']} butir baru/berubah, {r['butir_hilang']} dilepas"))
    return hasil


@bast_router.post("/bast/pratinjau")
async def pratinjau_bast(payload: BastIn, user: dict = Depends(require_writer_satker)):
    """Cetak isian sementara beserta lampiran sebelum konfirmasi pengguna."""
    record, settings, _, _ = await _siapkan_bast(payload, user)
    return await _cetak_pdf_bast(record, settings, user, pratinjau=True, belum_disimpan=True)


@bast_router.post("/bast")
async def buat_bast(payload: BastIn, request: Request = None,
                    user: dict = Depends(require_writer_satker)):
    """Simpan BAST ke register (multi-aset; snapshot identitas aset dibekukan
    agar dokumen historis tak berubah saat master aset berubah).
    Idempotency-Key opsional: klik ganda / retry jaringan tidak menggandakan
    BAST + nomor booking otomatis (pola sama dengan PATCH aset)."""
    idem_key = kunci_idem(
        request.headers.get("Idempotency-Key", "") if request else "", user)
    if idem_key:
        cached = await get_idempotent_response(idem_key)
        if cached and cached.get("response"):
            return cached["response"]
        _idem = await reserve_idempotency_key(idem_key)
        if _idem == "done":
            cached = await get_idempotent_response(idem_key)
            if cached and cached.get("response"):
                return cached["response"]
        elif _idem == "pending":
            raise HTTPException(
                status_code=409,
                detail="Permintaan dengan kunci idempotensi ini sedang "
                       "diproses, coba lagi sebentar")
    record, _, aset, peringatan_pegawai = await _siapkan_bast(payload, user)
    tujuan = record.get("unit_kerja_penerima") or payload.pihak_kedua.nama
    nomor_final = record["nomor"]
    surat_id = ""
    if payload.booking_otomatis and not nomor_final:
        # Booking nomor otomatis lewat modul Persuratan (buku agenda keluar).
        # Periode deret mengikuti setelan satker (bulanan/tahunan) — jalur
        # otomatis WAJIB sedertan dengan booking manual; dua deret yang
        # diam-diam berbeda tak bisa diperbaiki tanpa menomori ulang arsip.
        from persuratan_utils import bangun_nomor, periode_urut, pilih_klasifikasi
        from routes.persuratan import _no_agenda_berikut, _pengaturan
        tgl_surat = record["tanggal"]
        _ks = record["kode_satker"]
        atur = await _pengaturan(_ks)
        kode_klas = pilih_klasifikasi(
            atur["peta_klasifikasi"], "penggunaan", "Berita Acara",
            eksplisit=payload.kode_klasifikasi)
        tahun = int(tgl_surat[:4]) if tgl_surat[:4].isdigit() else int(record["created_at"][:4])
        periode = (periode_urut(atur.get("reset_urut"), tgl_surat)
                   or periode_urut(atur.get("reset_urut"),
                                   record["created_at"][:10]))
        no_agenda = await _no_agenda_berikut("keluar", periode, _ks)
        nomor_final = bangun_nomor(
            atur["format_nomor"], no_agenda, tgl_surat,
            kode_klasifikasi=kode_klas, kode_unit=atur["kode_unit"],
            kode_bawaan=atur["kode_klasifikasi_default"])
        surat_id = str(uuid.uuid4())
        await db.surat.insert_one({
            "id": surat_id, "jenis": "keluar", "no_agenda": no_agenda,
            "sisipan": 0,
            "tahun": tahun, "nomor": nomor_final, "status": "dibooking",
            # Stempel satker (REVIEW-9 R10): tanpa ini surat booking otomatis
            # muncul di buku agenda & arsip SEMUA satker, dan tak terhitung saat
            # counter per-satker di-seed.
            "kode_satker": _ks,
            "perihal": f"BAST {JENIS_BAST[payload.jenis]} — {tujuan}",
            "tujuan": tujuan, "jenis_naskah": "Berita Acara",
            "modul": "penggunaan", "kegiatan_id": "", "nama_kegiatan": "",
            "kode_klasifikasi": kode_klas, "kode_keamanan": "B",
            "tanggal_surat": tgl_surat, "referensi": "BAST",
            "nomor_eksternal": "", "keterangan": "booking otomatis dari BAST",
            "dibuat_oleh": user.get("username", "system"),
            "riwayat": [{"status": "dibooking", "tanggal": record["created_at"],
                         "oleh": user.get("username", "system"),
                         "catatan": "booking otomatis dari BAST"}],
            "created_at": record["created_at"], "updated_at": record["created_at"],
        })
        record.update(nomor=nomor_final, surat_id=surat_id)

    from portal_bast import siapkan_otomasi_bast
    # Penerima luar tidak memicu otomasi BMN Saya (PGW-10 butir 5): akses
    # portal hanya untuk pegawai internal; pemegang diperbarui lewat tinjauan.
    if record.get("jenis") not in kp.JENIS_BAST_LUAR:
        record["portal_otomasi"] = await siapkan_otomasi_bast(db, record, aset)
    await db.bast_serah_terima.insert_one({**record})

    if record.get("revisi_dari"):
        # Draf revisi belum menggantikan sumber atau mengubah keberlakuan
        # nomor agenda. Keduanya ditangani gerbang finalisasi sesudah sah.
        await log_audit(
            "revisi_bast", "", username=user.get("username", "system"),
            detail=(f"Draf revisi BAST {record['revisi_dari_nomor'] or record['revisi_dari']} "
                    f"mode {record['revisi_mode']} oleh {record['nomor'] or record['id']} "
                    "— belum berlaku, menunggu bukti lengkap "
                    f"(revisi ke-{record['revisi_ke']}: {record['revisi_alasan']})"))

    efek = " (belum diterapkan; menunggu bukti BAST lengkap dan finalisasi)"
    await log_audit("buat_bast", "", username=user.get("username", "system"),
                    detail=(f"BAST {JENIS_BAST[payload.jenis]} — "
                            f"{len(aset)} aset → {record['pihak_kedua']['nama']}"
                            f"{efek}" + (" + SPPBMN" if record.get("sppbmn") else "")
                            + (f"; nomor otomatis {nomor_final}" if surat_id else "")))
    respons = {**record, "peringatan_pegawai": peringatan_pegawai}
    if idem_key:
        await store_idempotent_response(idem_key, respons)
    return respons


def _header_otomasi_bast(request, user, bast_id, aksi):
    headers = request.headers if request else {}
    versi = str(headers.get("If-Match", "")).strip().strip('"')
    key = str(headers.get("Idempotency-Key", "")).strip()
    if (not versi.isascii() or not versi.isdigit() or len(versi) > 18
            or int(versi) < 1 or not key or len(key) > 200):
        raise HTTPException(428, "If-Match dan Idempotency-Key wajib disertakan")
    operasi = hashlib.sha256(kunci_idem(
        f"bast:{bast_id}:{aksi}:{key}", user).encode()).hexdigest()
    return int(versi), operasi


def _sidik_operasi_bast(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True,
                                    ensure_ascii=False).encode()).hexdigest()


def _ulang_bukti_bast(bast, operasi, sidik):
    for old in bast.get("operasi_bukti") or []:
        if old.get("kunci") == operasi:
            if old.get("sidik") != sidik:
                raise HTTPException(409, "Idempotency-Key sudah dipakai untuk unggahan berbeda")
            return old
    return None


async def _hasil_bukti_terkelola(bast_id, verifikasi_lengkap, user, operasi):
    if verifikasi_lengkap:
        from portal_bast import sinkronkan_bast
        summary = await sinkronkan_bast(db, bast_id, oleh=user.get("username") or "sistem")
    latest = await db.bast_serah_terima.find_one({"id": bast_id}, _PROJ) or {}
    if not verifikasi_lengkap:
        summary = latest.get("portal_otomasi") or {}
    surat = (await db.surat.find_one({"id": latest["surat_id"],
                                     "kode_satker": latest.get("kode_satker")})
             if latest.get("surat_id") else None)
    hasil = {"ok": True, "nomor_agenda_disahkan": bool(surat and surat.get("status") == "disahkan"),
             "portal_otomasi": summary}
    await db.bast_serah_terima.update_one(
        {"id": bast_id, "operasi_bukti.kunci": operasi},
        {"$set": {"operasi_bukti.$.hasil": hasil}})
    return hasil


async def _unggah_bukti_terkelola(b, file, data, verifikasi_lengkap, request, user):
    """Bukti baru ber-OCC; arsip lama utuh dan retry tidak menggandakan blob."""
    from gerbang_media import tulis_media
    from portal_bast_validitas import sidik_isi_bast
    from shared_utils import delete_document_from_gridfs, get_document_from_gridfs

    versi, operasi = _header_otomasi_bast(request, user, b["id"], "bukti")
    sidik = _sidik_operasi_bast({
        "version": versi, "filename": file.filename,
        "verifikasi_lengkap": verifikasi_lengkap,
        "sha256": hashlib.sha256(data).hexdigest(),
    })
    ulang = _ulang_bukti_bast(b, operasi, sidik)
    if ulang:
        return ulang.get("hasil") or await _hasil_bukti_terkelola(
            b["id"], ulang["verifikasi_lengkap"], user, operasi)
    plan = b["portal_otomasi"]
    if versi != int(plan.get("version") or 1):
        raise HTTPException(409, "BAST berubah. Muat ulang sebelum mengunggah bukti")
    if plan.get("ever_applied"):
        raise HTTPException(409, "BAST sudah diterapkan; unggah/ganti bukti tidak tersedia. "
                            "Periksa dokumen ber-TTD atau arsip bukti yang menjadi dasar. "
                            "Buat revisi resmi hanya jika isi dokumen perlu diubah")
    if (b.get("bukti") or {}).get("verifikasi_lengkap") is True:
        raise HTTPException(409, "Bukti tanda tangan basah sudah diverifikasi lengkap dan dikunci. "
                            "Buat revisi resmi jika isi dokumen perlu diubah; arsip bukti tetap utuh")
    lease = plan.get("lease") or {}
    if lease:
        expires = lease.get("expires_at")
        if isinstance(expires, datetime) and expires.tzinfo is None:
            expires = expires.replace(tzinfo=timezone.utc)
        if not isinstance(expires, datetime) or expires > datetime.now(timezone.utc):
            raise HTTPException(409, "Finalisasi BAST sedang berjalan. Tunggu sebelum mengganti bukti")

    nama = str(file.filename or "").lower()
    tipe = ("application/pdf" if nama.endswith(".pdf") else
            "image/png" if nama.endswith(".png") else "image/jpeg")
    fid, _ = await tulis_media(data, nama=file.filename, content_type=tipe)
    stored = await get_document_from_gridfs(str(fid))
    if not stored:
        await delete_document_from_gridfs(str(fid))
        raise HTTPException(503, "Bukti tersimpan belum dapat diverifikasi. Coba kembali")
    now = datetime.now(timezone.utc).isoformat()
    bukti = {"file_id": str(fid), "filename": file.filename, "content_type": tipe,
             "diunggah_pada": now, "oleh": user.get("username") or "system",
             "sha256": hashlib.sha256(stored).hexdigest(),
             "bast_sidik": sidik_isi_bast(b), "verifikasi_lengkap": verifikasi_lengkap}
    if verifikasi_lengkap:
        bukti.update(diverifikasi_oleh=user.get("username") or "system",
                     diverifikasi_pada=now)
    event = {"kunci": operasi, "sidik": sidik, "file_id": str(fid),
             "verifikasi_lengkap": verifikasi_lengkap, "pada": now}
    # CAS seluruh sumber: finalisasi/e-sign selama upload mengalahkan bukti basi.
    query = {"id": b["id"], "portal_otomasi": plan,
             "bukti": b.get("bukti", {"$exists": False})}
    for field in ("signature_request_id", "tt_dicabut", "direvisi_oleh"):
        query[field] = b.get(field, {"$exists": False})
    push = {"operasi_bukti": event}
    if b.get("bukti"):
        push["bukti_riwayat"] = b["bukti"]
    changed = await db.bast_serah_terima.update_one(query, {
        "$set": {"bukti": bukti, "updated_at": now},
        "$inc": {"portal_otomasi.version": 1}, "$push": push})
    if not changed.matched_count:
        await delete_document_from_gridfs(str(fid))
        current = await db.bast_serah_terima.find_one({"id": b["id"]}, _PROJ) or {}
        ulang = _ulang_bukti_bast(current, operasi, sidik)
        if ulang:
            return ulang.get("hasil") or await _hasil_bukti_terkelola(
                b["id"], ulang["verifikasi_lengkap"], user, operasi)
        raise HTTPException(409, "BAST berubah saat bukti diunggah. Muat ulang dan periksa kembali")
    await log_audit("bukti_bast", "", username=user.get("username") or "system",
                    detail=f"Bukti BAST {b.get('nomor') or b['id']} disimpan; "
                    + ("kelengkapan dinyatakan oleh petugas" if verifikasi_lengkap
                       else "belum dinyatakan lengkap, tanpa perubahan pemegang"))
    return await _hasil_bukti_terkelola(b["id"], verifikasi_lengkap, user, operasi)


@bast_router.post("/bast/{bast_id}/sinkronkan-bmn")
async def sinkronkan_bmn_bast(bast_id: str, request: Request,
                              user: dict = Depends(require_writer)):
    b = await db.bast_serah_terima.find_one({"id": bast_id}, _PROJ)
    if not b:
        raise HTTPException(404, "BAST tidak ditemukan")
    await pastikan_akses_dok_satker(user, b)
    if not b.get("portal_otomasi"):
        raise HTTPException(409, "BAST lama belum mempunyai rencana penugasan otomatis")
    versi, operasi = _header_otomasi_bast(request, user, bast_id, "sinkronkan")
    sidik = _sidik_operasi_bast({"version": versi, "bast_id": bast_id})
    cached = (await get_idempotent_response(operasi) or {}).get("response")
    if cached:
        if cached.get("sidik") != sidik:
            raise HTTPException(409, "Idempotency-Key sudah dipakai untuk versi berbeda")
        return cached["hasil"]
    if versi != int(b["portal_otomasi"].get("version") or 1):
        raise HTTPException(409, "BAST berubah. Muat ulang sebelum menyelaraskan BMN")
    from portal_bast import sinkronkan_bast
    hasil = await sinkronkan_bast(db, bast_id, oleh=user.get("username") or "sistem")
    await store_idempotent_response(operasi, {"sidik": sidik, "hasil": hasil})
    return hasil


@bast_router.post("/bast/{bast_id}/bukti")
async def unggah_bukti_bast(bast_id: str, file: UploadFile = File(...),
                            verifikasi_lengkap: bool = Form(False),
                            request: Request = None,
                            user: dict = Depends(require_writer)):
    """Arsip scan BAST. BAST baru hanya difinalisasi setelah petugas secara
    eksplisit menyatakan seluruh pihak/lampiran telah lengkap ditandatangani."""
    b = await db.bast_serah_terima.find_one({"id": bast_id}, _PROJ)
    if not b:
        raise HTTPException(status_code=404, detail="BAST tidak ditemukan")
    await pastikan_akses_dok_satker(user, b)
    nama = str(file.filename or "").lower()
    if not nama.endswith((".pdf", ".jpg", ".jpeg", ".png")):
        raise HTTPException(status_code=400,
                            detail="Berkas harus PDF/JPG/PNG")
    data = await file.read(10 * 1024 * 1024 + 1)
    if len(data) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Maksimal 10MB")
    if not data:
        raise HTTPException(400, "Berkas bukti tidak boleh kosong")
    if b.get("portal_otomasi"):
        return await _unggah_bukti_terkelola(
            b, file, data, verifikasi_lengkap is True, request, user)

    tipe = "application/pdf" if nama.endswith(".pdf") else "image/jpeg"
    # GERBANG KOMPRESI — bukti serah terima (pindaian PDF atau foto).
    from gerbang_media import tulis_media
    file_id, _meta = await tulis_media(
        data, nama=file.filename, content_type=tipe)

    now = datetime.now(timezone.utc).isoformat()
    perubahan = {"$set": {"bukti": {"file_id": str(file_id), "filename": file.filename,
                            "content_type": tipe,
                            "diunggah_pada": now,
                            "oleh": user.get("username", "system")},
                  # Bukti ttd baru = serah terima sah kembali → cabut penanda
                  # "TTD dibatalkan" dari pembatalan e-sign sebelumnya (sejajar
                  # jalur re-sign). Tanpa ini, unggah bukti valid justru
                  # membalik metrik jadi "TTD BAST dibatalkan".
                  "tt_dicabut": False}}
    if b.get("bukti"):
        perubahan["$push"] = {"bukti_riwayat": b["bukti"]}
    res = await db.bast_serah_terima.update_one(
        {"id": bast_id, "bukti": b.get("bukti", {"$exists": False})}, perubahan)
    if res.matched_count == 0:
        # BAST terhapus di sela — jangan tinggalkan blob yatim di GridFS.
        from shared_utils import delete_document_from_gridfs
        await delete_document_from_gridfs(str(file_id))
        raise HTTPException(status_code=409, detail="Bukti BAST berubah. Muat ulang dahulu")
    # Bukti lama tetap dirujuk bukti_riwayat, bukan dihapus dari arsip.

    # Bukti ttd = BAST sah → tautkan ke SEMUA aset objeknya (bast_file_id)
    # sehingga metrik kelengkapan pemegang ("BAST x/y", badge Lengkap) naik —
    # sebelumnya generator BAST tak pernah mengisi field ini (audit G2 #1).
    # Snapshot kode+nama per aset → deteksi BAST usang bila berubah kemudian.
    from pymongo import UpdateOne

    from penggunaan_utils import snapshot_bast
    _aset_bast = await db.assets.find(
        {"id": {"$in": b.get("asset_ids") or []}, "dihapus": {"$ne": True}},
        {"_id": 0, "id": 1, "asset_code": 1, "asset_name": 1}).to_list(100000)
    if _aset_bast:
        await db.assets.bulk_write([
            UpdateOne({"id": a["id"]},
                      {"$set": {"bast_file_id": str(file_id), "updated_at": now,
                                "bast_snapshot": snapshot_bast(a)},
                       "$inc": {"version": 1}})
            for a in _aset_bast], ordered=False)
    # Cabut penanda "TTD dibatalkan" pada aset yang BAST-terakhirnya BAST ini
    # (presisi — tak menyentuh aset dgn BAST lebih baru). Sejajar jalur re-sign.
    await db.assets.update_many(
        {"bast_terakhir.id": bast_id, "bast_terakhir.tt_dicabut": True},
        {"$set": {"bast_terakhir.tt_dicabut": False}})

    # Nomor agenda dibooking → otomatis disahkan (bukti ttd = pengesahan).
    disahkan = False
    if str(b.get("surat_id") or "").strip():
        res = await db.surat.find_one_and_update(
            {"id": b["surat_id"], "status": "dibooking"},
            {"$set": {"status": "disahkan", "disahkan_pada": now,
                      "disahkan_oleh": user.get("username", "system"),
                      "updated_at": now},
             "$push": {"riwayat": {"status": "disahkan", "tanggal": now,
                                   "oleh": user.get("username", "system"),
                                   "catatan": "bukti ttd BAST diunggah"}}})
        disahkan = res is not None
    await log_audit("bukti_bast", "", username=user.get("username", "system"),
                    detail=(f"Unggah bukti ttd BAST {b.get('nomor') or bast_id[:8]}"
                            + (" — nomor agenda disahkan" if disahkan else "")))
    return {"ok": True, "nomor_agenda_disahkan": disahkan}


@bast_router.post("/bast/{bast_id}/foto-serah-terima")
async def unggah_foto_serah_terima(bast_id: str, file: UploadFile = File(...),
                                   asset_id: str = Form(default=""),
                                   berlaku_semua: bool = Form(default=False),
                                   user: dict = Depends(require_writer)):
    """Unggah FOTO dokumentasi serah terima barang untuk lampiran BAST.

    Dua mode, sesuai kenyataan di lapangan:

    - **Per barang** (`asset_id` diisi) — tiap aset punya fotonya sendiri;
      di lampiran, foto ini berdampingan dengan foto sampul aset tersebut.
    - **Satu untuk semua** (`berlaku_semua=true`) — satu foto perwakilan
      mewakili seluruh barang dalam BAST ini; dicetak SEKALI di akhir
      lampiran, bukan diulang pada tiap aset.

    Berbeda dari `/bukti` yang menyimpan SCAN BAST BERTANDA TANGAN (dan
    karenanya mengesahkan nomor agenda), endpoint ini murni dokumentasi foto
    dan TIDAK menyentuh status persuratan.
    """
    b = await db.bast_serah_terima.find_one({"id": bast_id}, _PROJ)
    if not b:
        raise HTTPException(status_code=404, detail="BAST tidak ditemukan")
    await pastikan_akses_dok_satker(user, b)

    aid = str(asset_id or "").strip()
    if not aid and not berlaku_semua:
        raise HTTPException(
            status_code=400,
            detail="Pilih barangnya, atau tandai berlaku untuk semua barang")
    if aid and aid not in (b.get("asset_ids") or []):
        raise HTTPException(status_code=400,
                            detail="Aset itu bukan objek BAST ini")

    nama = str(file.filename or "").lower()
    if not nama.endswith((".jpg", ".jpeg", ".png", ".webp")):
        raise HTTPException(status_code=400,
                            detail="Foto harus JPG/PNG/WebP")
    data = await file.read()
    if len(data) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Maksimal 10MB")
    # `cek_magic_gambar(data, ext)` — WAJIB dua argumen (lihat shared_utils);
    # memanggilnya dengan satu argumen membuat SETIAP unggahan 500.
    import os as _os
    if not cek_magic_gambar(data, _os.path.splitext(nama)[1]):
        raise HTTPException(status_code=400,
                            detail="Berkas bukan gambar yang sah")

    tipe = "image/png" if nama.endswith(".png") else (
        "image/webp" if nama.endswith(".webp") else "image/jpeg")
    # GERBANG KOMPRESI — foto serah terima ikut rantai berjenjang.
    from gerbang_media import tulis_media
    file_id, _meta = await tulis_media(
        data, nama=file.filename, content_type=tipe,
        metadata={"kind": "foto_serah_terima", "bast_id": bast_id,
                  "asset_id": aid})

    lama = (str(b.get("foto_serah_terima_bersama") or "") if berlaku_semua
            else str((b.get("foto_serah_terima") or {}).get(aid) or ""))
    kunci = ("foto_serah_terima_bersama" if berlaku_semua
             else f"foto_serah_terima.{aid}")
    res = await db.bast_serah_terima.update_one(
        {"id": bast_id},
        {"$set": {kunci: str(file_id),
                  "updated_at": datetime.now(timezone.utc).isoformat()}})
    if res.matched_count == 0:
        from shared_utils import delete_document_from_gridfs
        await delete_document_from_gridfs(str(file_id))
        raise HTTPException(status_code=404, detail="BAST tidak ditemukan")
    # Ganti foto → buang blob lama supaya GridFS tidak menumpuk yatim.
    if lama and lama != str(file_id):
        from shared_utils import delete_document_from_gridfs
        await delete_document_from_gridfs(lama)

    await log_audit("foto_serah_terima_bast", "",
                    username=user.get("username", "system"),
                    detail=(f"Foto serah terima BAST {b.get('nomor') or bast_id[:8]}"
                            + (" (berlaku semua barang)" if berlaku_semua
                               else f" — aset {aid[:8]}")))
    return {"ok": True, "file_id": str(file_id),
            "berlaku_semua": bool(berlaku_semua), "asset_id": aid}


@bast_router.delete("/bast/{bast_id}/foto-serah-terima")
async def hapus_foto_serah_terima(bast_id: str, asset_id: str = "",
                                  berlaku_semua: bool = False,
                                  user: dict = Depends(require_writer)):
    """Hapus foto serah terima (per barang atau yang berlaku untuk semua)."""
    b = await db.bast_serah_terima.find_one({"id": bast_id}, _PROJ)
    if not b:
        raise HTTPException(status_code=404, detail="BAST tidak ditemukan")
    await pastikan_akses_dok_satker(user, b)
    aid = str(asset_id or "").strip()
    lama = (str(b.get("foto_serah_terima_bersama") or "") if berlaku_semua
            else str((b.get("foto_serah_terima") or {}).get(aid) or ""))
    if not lama:
        raise HTTPException(status_code=404, detail="Foto tidak ditemukan")
    kunci = ("foto_serah_terima_bersama" if berlaku_semua
             else f"foto_serah_terima.{aid}")
    await db.bast_serah_terima.update_one({"id": bast_id}, {"$unset": {kunci: ""}})
    from shared_utils import delete_document_from_gridfs
    await delete_document_from_gridfs(lama)
    return {"ok": True}


@bast_router.get("/bast/{bast_id}/foto-serah-terima/{file_id}")
async def lihat_foto_serah_terima(bast_id: str, file_id: str,
                                  user: dict = Depends(require_user_or_query_token)):
    """Stream satu foto serah terima (pratinjau di UI)."""
    b = await db.bast_serah_terima.find_one({"id": bast_id}, _PROJ)
    if not b:
        raise HTTPException(status_code=404, detail="BAST tidak ditemukan")
    await pastikan_akses_dok_satker(user, b)
    sah = set(str(v) for v in (b.get("foto_serah_terima") or {}).values() if v)
    if str(b.get("foto_serah_terima_bersama") or ""):
        sah.add(str(b["foto_serah_terima_bersama"]))
    if str(file_id) not in sah:
        # Cegah endpoint ini jadi pembaca GridFS serba-guna.
        raise HTTPException(status_code=404, detail="Foto tidak ditemukan")
    from shared_utils import get_document_from_gridfs
    data = await get_document_from_gridfs(str(file_id))
    if not data:
        raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")
    return StreamingResponse(io.BytesIO(data), media_type="image/jpeg",
                             headers={"Cache-Control": "private, max-age=3600",
                                      "X-Content-Type-Options": "nosniff"})


@bast_router.get("/bast/{bast_id}/bukti")
async def unduh_bukti_bast(bast_id: str,
                           _user: dict = Depends(require_user_or_query_token)):
    """Stream scan bukti ttd (dipakai pratinjau window.open ber-token)."""
    from shared_utils import get_document_from_gridfs
    b = await db.bast_serah_terima.find_one({"id": bast_id}, _PROJ)
    if not b or not (b.get("bukti") or {}).get("file_id"):
        raise HTTPException(status_code=404, detail="Bukti belum diunggah")
    await pastikan_akses_dok_satker(_user, b)
    data = await get_document_from_gridfs(b["bukti"]["file_id"])
    if not data:
        raise HTTPException(status_code=404, detail="Berkas bukti tidak ditemukan")
    return StreamingResponse(
        io.BytesIO(data), media_type=b["bukti"].get("content_type", "application/pdf"),
        headers={"Content-Disposition":
                 f'inline; filename="{b["bukti"].get("filename", "bukti.pdf")}"',
                 "X-Content-Type-Options": "nosniff"})


async def _sumber_pdf_bast(bast_id, user, proyeksi):
    from shared_utils import pastikan_akses_dok_satker, pengaturan_kop

    b = await db.bast_serah_terima.find_one({"id": bast_id}, proyeksi)
    if not b:
        raise HTTPException(status_code=404, detail="BAST tidak ditemukan")
    await pastikan_akses_dok_satker(user, b)
    settings = await pengaturan_kop(kode_satker=b.get("kode_satker"))
    return b, settings


def _nilai_pdf_bast(b, settings, nilai=""):
    from satker_utils import pilihan_nilai_dari_query, tampilkan_nilai_dokumen

    pilihan = pilihan_nilai_dari_query(nilai)
    if pilihan is None:
        pilihan = b.get("tampilkan_nilai")
    return tampilkan_nilai_dokumen(settings, pilihan)


def _status_salinan_bast(b):
    if b.get("direvisi_oleh"):
        return "BAST dicabut" if b.get("direvisi_mode") == "mencabut" else "BAST sudah diganti"
    if b.get("tt_dicabut") and not (b.get("bukti") or {}).get("file_id"):
        return "TTD elektronik dibatalkan"
    return ""


def _boleh_sptj_unit(b):
    return bool(b.get("versi_penugasan_unit") and b.get("penanggung_jawab_tambahan")
                and b.get("revisi_mode") != "mencabut")


def _alasan_sppbmn(b):
    """Arsip yang sudah ada tetap dapat dicetak, termasuk pada BAST lama."""
    if b.get("sppbmn"):
        return ""
    if b.get("kapasitas_penerima") == "unit_kerja" and not b.get("versi_penugasan_unit"):
        return "BAST lama belum memuat pembagian peran unit. Gunakan revisi untuk penunjukan baru."
    if b.get("jenis") not in sppbmn.JENIS:
        return "Hanya untuk penyerahan perorangan atau operasional."
    if b.get("direvisi_oleh") or b.get("revisi_mode") == "mencabut":
        return "Gunakan BAST yang masih berlaku."
    if not b.get("kode_satker") or not b.get("tanggal") or not (b.get("pihak_kedua") or {}).get("nama"):
        return "Satker, tanggal, atau penerima BAST belum lengkap."
    return ""


async def _draf_sppbmn(b):
    """Cetak dari snapshot BAST. Hanya isi blok KPB bila seluruh validasi penunjukan lolos."""
    alasan = _alasan_sppbmn(b)
    if alasan:
        raise HTTPException(422, alasan)
    try:
        payload = BastIn(
            jenis=b["jenis"], asset_ids=b.get("asset_ids") or [],
            kapasitas_penerima=b.get("kapasitas_penerima", "perorangan"),
            unit_kerja_penerima=b.get("unit_kerja_penerima", ""),
            pihak_pertama=b.get("pihak_pertama"), pihak_kedua=b["pihak_kedua"],
            penyerah_atas_nama_kpb=b.get("penyerah_atas_nama_kpb", False),
            penanggung_jawab_tambahan=b.get("penanggung_jawab_tambahan"),
        )
        return await sppbmn.siapkan(db, payload, b["kode_satker"], b["tanggal"], b.get("aset") or [])
    except (ValidationError, HTTPException) as exc:
        if isinstance(exc, HTTPException) and exc.status_code != 400:
            raise
        # BAST lama dapat mendahului Master Pegawai atau Referensi Pejabat.
        # Jangan menebak KPB dari penyerah, pejabat saat ini, atau spesimen.
        return {"nomor": "", "dasar": "", "tujuan": "",
                "kpb": {"nama": "…………………………", "nip": "", "sk_nomor": ""}}


@bast_router.get("/bast/{bast_id}/opsi-pdf")
async def opsi_pdf_bast(bast_id: str, _user: dict = Depends(require_user)):
    """Pilihan awal salinan mengikuti dokumen, termasuk kebijakan satker untuk BAST lama."""
    b, settings = await _sumber_pdf_bast(bast_id, _user, {
        "kode_satker": 1, "nomor": 1, "tanggal": 1, "jenis": 1, "asset_ids": 1,
        "versi_penugasan_unit": 1, "penanggung_jawab_tambahan.peran_unit": 1,
        "kapasitas_penerima": 1, "pihak_kedua.nama": 1, "sertakan_foto": 1, "surat_pernyataan": 1,
        "sppbmn": 1, "tampilkan_nilai": 1, "direvisi_oleh": 1, "tt_dicabut": 1,
        "direvisi_mode": 1, "revisi_mode": 1, "bukti.file_id": 1,
    })
    return {
        "nomor": b.get("nomor") or "", "tanggal": b.get("tanggal") or "",
        "penerima": (b.get("pihak_kedua") or {}).get("nama") or "",
        "jumlah": len(b.get("asset_ids") or []),
        "jenis": b.get("jenis"), "peringatan": _status_salinan_bast(b),
        "kapasitas_penerima": b.get("kapasitas_penerima", "perorangan"),
        "alasan_sppbmn": _alasan_sppbmn(b),
        "sptj_unit_tersedia": _boleh_sptj_unit(b),
        "sertakan_sppbmn": bool(b.get("sppbmn")), "sertakan_foto": bool(b.get("sertakan_foto")),
        "surat_pernyataan": bool(b.get("surat_pernyataan")),
        "tampilkan_nilai": _nilai_pdf_bast(b, settings),
    }


@bast_router.get("/bast/{bast_id}/pdf")
async def bast_pdf(bast_id: str, nilai: str = "",
                   _user: dict = Depends(require_user_or_query_token),
                   pratinjau: bool = False, sertakan_foto: Optional[bool] = None,
                   surat_pernyataan: Optional[bool] = None, sertakan_sppbmn: Optional[bool] = None):
    """Cetak BAST atau salinan dengan lampiran pilihan, tanpa menulis ke register.

    Tanpa parameter, termasuk saat membuat paket TTD, gunakan pilihan dokumen.
    Surat tambahan yang belum tercatat hanya dibuat sebagai draf untuk salinan ini.
    """
    b, settings = await _sumber_pdf_bast(bast_id, _user, _PROJ)
    return await _cetak_pdf_bast(b, settings, _user, nilai=nilai, pratinjau=pratinjau,
                                 sertakan_foto=sertakan_foto, surat_pernyataan=surat_pernyataan,
                                 sertakan_sppbmn=sertakan_sppbmn)


async def _cetak_pdf_bast(b, settings, _user, *, nilai="", pratinjau=False,
                          sertakan_foto=None, surat_pernyataan=None, sertakan_sppbmn=None,
                          belum_disimpan=False, keluaran="pdf"):
    """`keluaran`: "pdf" (respons unduhan), "docx" (bytes, tanpa lampiran), atau
    "naskah" (pasal baku untuk dibandingkan dengan suntingan)."""
    from reportlab.lib.units import mm as rl_mm
    from reportlab.platypus import PageBreak, Paragraph, Spacer, Table, Image as RLImage

    from pelaporan_utils import narasi_hari_tanggal
    from kodefikasi_utils import kelompokkan_per_bidang as _kelompokkan_per_bidang
    from routes.reports import (
        _baris_sekat_bidang, _blok_tembusan, _fit_col_widths, _fmt_tanggal_id,
        _get_report_styles, _gaya_sekat_bidang,
        _identity_table, _kop_surat_flowables, _page_footer_factory,
        _peta_subsub_kelompok, _peta_uraian_bidang, _sel_identitas_barang,
        _sel_uraian_barang, _signature_block, _std_doc, _std_table_style,
        _tempat_tanggal_laporan, _title_block,
    )

    tampil_nilai = _nilai_pdf_bast(b, settings, nilai)
    if b.get("kapasitas_penerima") == "unit_kerja" and surat_pernyataan and not _boleh_sptj_unit(b):
        raise HTTPException(422, "SPTJ memerlukan penugasan unit yang berlaku.")
    draf_sppbmn = bool(sertakan_sppbmn and not b.get("sppbmn"))
    surat_penunjukan = await _draf_sppbmn(b) if draf_sppbmn else b.get("sppbmn")
    cetak_sppbmn = bool(surat_penunjukan) and sertakan_sppbmn is not False
    draf_pernyataan = bool(surat_pernyataan and not b.get("surat_pernyataan"))
    cetak_foto = b.get("sertakan_foto") if sertakan_foto is None else sertakan_foto
    cetak_surat = b.get("surat_pernyataan") if surat_pernyataan is None else surat_pernyataan
    if keluaran != "pdf":
        # Lampiran dibuat sistem dari data, bukan bagian yang disunting di Word.
        cetak_sppbmn = cetak_foto = cetak_surat = False
    salinan = any(v is not None for v in (sertakan_foto, surat_pernyataan, sertakan_sppbmn))

    from xml.sax.saxutils import escape as _esc
    judul_jenis = (b.get("judul_lainnya") or JENIS_BAST.get(b.get("jenis"), "")
                   if b.get("jenis") == "lainnya"
                   else JENIS_BAST.get(b.get("jenis"), ""))
    unit = b.get("unit_kerja_penerima") if b.get("kapasitas_penerima") == "unit_kerja" else ""
    if unit:
        judul_jenis = f"Barang Milik Negara untuk Penempatan pada {unit}"
    # Baris kedua judul: hindari dobel "SERAH TERIMA SERAH TERIMA ..." bila
    # judul kustom sudah diawali frasa itu.
    judul_baris2 = judul_jenis
    if judul_baris2.lower().startswith("serah terima"):
        judul_baris2 = judul_baris2[len("serah terima"):].strip() or judul_jenis
    buffer = io.BytesIO()
    doc = _std_doc(buffer)
    st = _get_report_styles()
    body = st['Body']

    # Gaya khusus naskah BAST: isi pasal HITAM rata kiri-kanan (bukan Small
    # abu-abu metadata) + judul pasal tebal-tengah ber-jarak — resmi & lega.
    from reportlab.lib.colors import HexColor
    from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY
    from reportlab.lib.styles import ParagraphStyle
    # Kerapatan naskah: jarak antar butir/pasal dipadatkan (bukan ukuran
    # huruf — keterbacaan dokumen resmi dijaga) agar seluruh jenis BAST muat
    # 2 halaman termasuk tanda tangan.
    isi = ParagraphStyle('BastIsi', parent=body, fontSize=8.6, leading=11.0,
                         alignment=TA_JUSTIFY, textColor=HexColor("#111827"),
                         spaceAfter=0.6)
    lbl_pasal = ParagraphStyle('BastPasal', parent=body, fontSize=9,
                               leading=11.0, alignment=TA_CENTER,
                               spaceBefore=2.5, spaceAfter=1.0,
                               textColor=HexColor("#111827"))
    ket = ParagraphStyle('BastKet', parent=isi, fontSize=8.2, leading=10.4)

    el = []
    el.extend(_kop_surat_flowables(settings, doc.width))
    el.extend(_title_block("BERITA ACARA SERAH TERIMA\n"
                           + _esc(judul_baris2.upper()),
                           nomor=b.get("nomor") or "......./......./........"))

    # ── Penanda RANTAI REVISI (SURAT-3C) — dokumen bercerita jujur ─────────
    # BAST tergantikan mencetak peringatan (cetakan lama yang beredar tak
    # boleh dikira masih berlaku); BAST pengganti menyebut revisi ke-berapa
    # atas nomor lama beserta alasannya.
    if b.get("direvisi_oleh"):
        _mode_lbl = ("DICABUT" if b.get("direvisi_mode") == "mencabut"
                     else "DIREVISI")
        el.append(Paragraph(
            f"<b>DOKUMEN INI TELAH {_mode_lbl}</b> — digantikan oleh BAST "
            f"Nomor {_esc(b.get('direvisi_oleh_nomor') or '(tanpa nomor)')} "
            f"tanggal {_esc(_fmt_tanggal_id(str(b.get('direvisi_pada') or '')[:10]) or '-')}. "
            "Gunakan dokumen penggantinya.",
            ParagraphStyle('BastRevisiWarn', parent=isi,
                           textColor=HexColor("#b91c1c"),
                           alignment=TA_CENTER, spaceAfter=3)))
    if b.get("revisi_dari"):
        el.append(Paragraph(
            f"Revisi ke-{int(b.get('revisi_ke') or 1)} — "
            f"{'mencabut' if b.get('revisi_mode') == 'mencabut' else 'mengubah'} "
            f"BAST Nomor {_esc(b.get('revisi_dari_nomor') or '(tanpa nomor)')}"
            + (f". Alasan: {_esc(b.get('revisi_alasan'))}"
               if b.get("revisi_alasan") else ""),
            ParagraphStyle('BastRevisiInfo', parent=ket,
                           alignment=TA_CENTER, spaceAfter=3)))

    jenis_awal = b.get("jenis")
    nar = narasi_hari_tanggal(b.get("tanggal"))
    tempat = str(settings.get("tempat_laporan")
                 or settings.get("alamat_instansi") or "").strip()
    frasa = (f"Pada hari ini, {nar['hari']}, tanggal {nar['tanggal_terbilang']}, "
             f"bulan {nar['bulan']}, tahun {nar['tahun_terbilang']} "
             f"({_fmt_tanggal_id(b.get('tanggal'))})" if nar else "Pada hari ini")
    if tempat:
        frasa += f", bertempat di {_esc(tempat.splitlines()[0])}"
    el.append(Paragraph(f"{frasa}, kami yang bertanda tangan di bawah ini:", isi))
    el.append(Spacer(1, 1.5 * rl_mm))

    p1, p2 = b.get("pihak_pertama") or {}, b.get("pihak_kedua") or {}
    from reportlab.platypus import TableStyle as _TS
    _garis = HexColor("#9aa5b1")

    # Rata kiri: alamat panjang di kolom sempit melebar spasinya bila dijustify.
    ket_kiri = ParagraphStyle("BastKetKiri", parent=ket, alignment=0)

    def _kolom_pihak(peran, sebutan, ph):
        """Identitas satu pihak: label SEJAJAR (tabel label:nilai) + baris
        'selanjutnya disebut ...' — mengikuti anatomi BAST resmi.

        Label nomor identitas PINTAR: NRP terdeteksi → 'NRP'; NIK Non-ASN
        TIDAK dicetak (baris dilewati — privasi, permintaan pemilik)."""
        from pegawai_utils import deteksi_identitas, label_nomor_identitas
        nomor = str(ph.get("nip") or "").strip()
        det = deteksi_identitas(nomor)
        if det["jenis"] == "nik":
            baris_nomor = None  # NIK tidak dicetak di BAST
        else:
            lbl_pintar = label_nomor_identitas(nomor) if nomor else ""
            # Nomor berformat TAK DIKENAL tak lagi ditebak "NIP": deteksinya
            # sendiri menyediakan label netral ("No. Identitas"). Menebak di
            # sini berarti dokumen resmi menamai nomor orang dengan nama yang
            # bukan namanya — cacat yang sama dengan garis tanda tangan kosong.
            baris_nomor = (lbl_pintar or det["label"], ph.get("nip"))
        rows = []
        pasangan = [("Nama", ph.get("nama"))]
        if baris_nomor:
            pasangan.append(baris_nomor)
        pasangan += [("Jabatan", ph.get("jabatan")),
                     ("Alamat", ph.get("alamat"))]
        for lbl, val in pasangan:
            rows.append([Paragraph(lbl, ket), Paragraph(":", ket),
                         Paragraph(f"<b>{_esc(str(val or '-'))}</b>", ket_kiri)])
        dalam = Table(rows, colWidths=[52, 8, doc.width * 0.5 - 60 - 14])
        dalam.setStyle(_TS([('VALIGN', (0, 0), (-1, -1), 'TOP'),
                            ('LEFTPADDING', (0, 0), (-1, -1), 0),
                            ('RIGHTPADDING', (0, 0), (-1, -1), 2),
                            ('TOPPADDING', (0, 0), (-1, -1), 0.5),
                            ('BOTTOMPADDING', (0, 0), (-1, -1), 0.5)]))
        return [Paragraph(f"<b>{peran}</b>", ket), dalam,
                Paragraph(f"<i>— selanjutnya disebut <b>{sebutan}</b> —</i>", ket)]

    tp = Table([[
        _kolom_pihak("PIHAK KESATU (yang menyerahkan)"
                     if jenis_awal not in _JENIS_PENGEMBALIAN
                     else "PIHAK KESATU (yang menerima)", "PIHAK KESATU", p1),
        _kolom_pihak("PIHAK KEDUA (yang menerima)"
                     if jenis_awal not in _JENIS_PENGEMBALIAN
                     else "PIHAK KEDUA (yang menyerahkan)", "PIHAK KEDUA", p2),
    ]], colWidths=[doc.width * 0.5, doc.width * 0.5])
    tp.setStyle(_TS([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('LEFTPADDING', (0, 0), (-1, -1), 7),
        ('BOX', (0, 0), (-1, -1), 0.4, _garis),
        ('LINEBEFORE', (1, 0), (1, -1), 0.4, _garis),
        ('TOPPADDING', (0, 0), (-1, -1), 3),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 3),
        ('RIGHTPADDING', (0, 0), (-1, -1), 6),
    ]))
    el.append(tp)
    el.append(Spacer(1, 1.5 * rl_mm))
    arah = ("PIHAK KEDUA mengembalikan kepada PIHAK KESATU"
            if jenis_awal in _JENIS_PENGEMBALIAN
            else "PIHAK KESATU dan PIHAK KEDUA — secara bersama-sama disebut "
                 "PARA PIHAK — sepakat melakukan serah terima")
    naskah = b.get("naskah")
    pembuka_baku = []
    if unit:
        pembuka_baku.append(
            f"PIHAK KEDUA selaku {_esc(p2['jabatan'])} bertindak untuk dan atas nama "
            f"<b>{_esc(unit)}</b>. PIHAK KESATU dan PIHAK KEDUA selanjutnya disebut PARA PIHAK.")
        arah = "PIHAK KESATU menyerahkan dan PIHAK KEDUA menerima"
    # Dasar hukum dirapatkan menjadi SATU paragraf mengalir (dulu daftar
    # bernomor 5 baris): isi hukumnya sama persis, ruang yang dihemat dipakai
    # agar seluruh naskah muat 2 halaman.
    pembuka_baku.append(
        f"{arah} {_esc(judul_jenis)}, berdasarkan {DASAR_HUKUM_RINGKAS}.")
    el.extend(Paragraph(t, isi) for t in (
        map(bast_naskah.ke_markup, naskah["pembuka"]) if naskah else pembuka_baku))
    el.append(Spacer(1, 1.2 * rl_mm))

    # PASAL 1 — objek serah terima (tabel multi-aset + nilai + total)
    el.append(Paragraph("<b>PASAL 1 — OBJEK SERAH TERIMA</b>", lbl_pasal))
    kalimat1 = ("PIHAK KEDUA menyerahkan kembali dan PIHAK KESATU menerima"
                if b.get("jenis") in _JENIS_PENGEMBALIAN
                else "PIHAK KESATU menyerahkan dan PIHAK KEDUA menerima penyerahan")
    el.append(Paragraph(
        f"{kalimat1} Barang Milik Negara dengan rincian sebagai berikut:", isi))
    # Sekat pembagi per BIDANG kode barang; di dalam kelompok barang terurut
    # menurut kode barang lalu NUP TERKECIL (dulu urutan pilih pengguna).
    # Uraian SUB-SUB KELOMPOK ditampilkan hanya bila TABEL masih pendek —
    # diukur dari jumlah BARIS (aset + sekat), bukan jumlah aset saja. Kalau
    # diukur dari aset saja, BAST 4 barang di 4 bidang (8 baris) justru lebih
    # tinggi daripada BAST 6 barang di 2 bidang dan menembus halaman ketiga.
    # Maknanya TIDAK hilang saat dilepas: sub-sub kelompok adalah turunan
    # (lookup) kode barang yang tetap tercetak pada tiap baris.
    # Ambang ini DIUKUR, bukan dikira-kira: dengan sub-sub kelompok tercetak
    # pada tiap baris, BAST 13 aset lintas 5 bidang (18 baris) masih dua
    # halaman; 14 aset (19 baris) menembus halaman ketiga. Muatan wajib mandat
    # 12 aset karena itu SELALU membawa sub-sub kelompoknya.
    #
    # Sebelumnya ambangnya 6 baris — jauh lebih ketat daripada yang sebenarnya
    # muat, sehingga BAST 6 aset satu bidang (7 baris) sudah kehilangan nama
    # sub-sub kelompoknya sementara JUDUL KOLOMNYA tetap menjanjikannya.
    # Itulah yang dilaporkan pemilik.
    _AMBANG_BARIS_SUBSUB = 18
    from kodefikasi_utils import normalize_kode as _norm
    from pembukuan_utils import parse_harga as _ph
    # Gaya SEL KHUSUS tabel BAST: sedikit lebih kecil & rapat dari gaya
    # laporan umum (8.5/11 → 7.8/9.6). Hanya berlaku pada tabel objek serah
    # terima dokumen ini — laporan lain tak tersentuh — dan inilah yang
    # membuat BAST ber-banyak aset tetap 2 halaman tanpa membuang kolom.
    st = dict(st)
    # BAST yang membawa tabel penanggung jawab tambahan (Pasal 2) merapatkan
    # tabel asetnya SATU TAKIK lagi. Alasannya diukur, bukan dikira-kira: pada
    # muatan wajib 12 aset, sisa ruang di kaki halaman kedua hanya ~25 pt —
    # tak cukup bahkan untuk kepala tabel plus satu baris. Merapatkan tabel
    # aset mendorong satu butir Pasal 2 naik ke halaman pertama, dan ruang
    # yang ditinggalkannya di halaman kedua itulah tempat tabel penanggung
    # jawab berdiri. Inilah "memaksimalkan kekosongan yang ada" yang diminta.
    _rapat_pj = bool(b.get("penanggung_jawab_tambahan"))
    _ukuran_sel = 7.2 if _rapat_pj else 7.8
    _leading_sel = 8.7 if _rapat_pj else 9.6
    for _k in ('Cell', 'CellCenter', 'CellRight'):
        if _k in st:
            st[_k] = ParagraphStyle(f'BastSel{_k}', parent=st[_k],
                                    fontSize=_ukuran_sel, leading=_leading_sel)
    st['TableHeader'] = ParagraphStyle('BastSelHead', parent=st['TableHeader'],
                                       fontSize=_ukuran_sel,
                                       leading=_leading_sel)
    # Baris sekat kelompok bidang: satu baris pendek, tak boleh memakan ruang
    # sebesar baris barang (batas 2 halaman).
    st['CellSekat'] = ParagraphStyle('BastSekat', parent=st['Cell'],
                                     fontSize=7.4, leading=8.8)
    async def _tabel_objek(daftar):
        """Tabel objek BMN berkelompok per BIDANG → (flowable, peta_urut).

        Pasal 1, SPTJ, dan SPPBMN memakai pembangun tabel yang sama. Menyalinnya berarti dua
        tabel yang menyusut berbeda saat kolom berubah — dan yang membaca
        pernyataan tak punya cara tahu tabel mana yang benar.

        `peta_urut` memetakan id aset → nomor urut SEBAGAIMANA TERCETAK pada
        tabel itu; kolom "No. BMN" tabel penanggung jawab memakainya supaya
        cukup menulis "1, 4, 7". Direkam di dalam loop yang benar-benar
        mencetak nomornya — menghitung ulang urutan pengelompokan bidang di
        tempat kedua adalah cara paling pasti melahirkan rujukan yang menunjuk
        barang yang SALAH tanpa satu pun galat.
        """
        daftar = list(daftar or [])
        _klp = _kelompokkan_per_bidang(daftar)
        # Uraian SUB-SUB KELOMPOK hanya bila TABEL masih pendek — diukur dari
        # jumlah BARIS (aset + sekat), bukan jumlah aset saja. Kalau diukur
        # dari aset saja, BAST 4 barang di 4 bidang (8 baris) justru lebih
        # tinggi daripada BAST 6 barang di 2 bidang dan menembus halaman
        # ketiga. Maknanya TIDAK hilang saat dilepas: sub-sub kelompok adalah
        # turunan (lookup) kode barang yang tetap tercetak pada tiap baris.
        _kode = [x.get("asset_code") for x in daftar]
        _subsub = ({} if len(daftar) + len(_klp) > _AMBANG_BARIS_SUBSUB
                   else await _peta_subsub_kelompok(_kode))
        _uraian_bidang = await _peta_uraian_bidang(_kode)
        # JUDUL kolom mengikuti isi tabel INI, bukan janji tetap. Judul yang
        # menyebut "Sub-sub Kelompok" di atas kolom yang tak memuatnya membuat
        # pembaca mengira datanya hilang — dan pada dokumen resmi, mengira
        # data hilang sama buruknya dengan data yang benar-benar hilang.
        # Dihitung di DALAM sini karena lampiran Surat Pernyataan memakai
        # pembangun yang sama dengan daftar yang lebih pendek: satu tabel bisa
        # memuat sub-sub sementara tabel lain di dokumen yang sama tidak.
        kepala = ["No",
                  ("Identitas Barang<br/>(Sub-sub Kelompok · Kode · NUP)"
                   if _subsub else "Identitas Barang<br/>(Kode · NUP)"),
                  "Uraian Barang<br/>(Nama · Merk/Tipe/Spesifikasi)", "Tahun",
                  "Kondisi"]
        lebar = [24, 130, 168, 36, 50]
        if tampil_nilai:
            kepala.append("Nilai Perolehan (Rp)")
            lebar.append(78)
        data = [[Paragraph(h, st['TableHeader']) for h in kepala]]
        total_nilai = 0.0
        _baris_sekat, urut, i = [], {}, 0
        for _kode_bidang, _isi in _klp:
            _baris_sekat.append(len(data))
            data.append(_baris_sekat_bidang(_kode_bidang,
                                            _uraian_bidang.get(_kode_bidang, ""),
                                            len(_isi), len(kepala), st))
            for a in _isi:
                i += 1
                urut[str(a.get("id") or "")] = i
                tgl = str(a.get("purchase_date") or "")
                tahun = tgl[:4] if len(tgl) >= 4 and tgl[:4].isdigit() else (
                    tgl[-4:] if len(tgl) >= 4 and tgl[-4:].isdigit() else "-")
                nilai = _ph(a.get("purchase_price"))
                total_nilai += nilai
                baris = [
                    Paragraph(str(i), st['CellCenter']),
                    _sel_identitas_barang(
                        a, _subsub.get(_norm(a.get("asset_code")), ""), st),
                    _sel_uraian_barang(a, st),
                    Paragraph(tahun, st['CellCenter']),
                    Paragraph(a.get("condition") or "-", st['CellCenter']),
                ]
                if tampil_nilai:
                    baris.append(Paragraph(
                        f"{nilai:,.0f}".replace(",", ".") if nilai else "-",
                        st['CellRight'] if 'CellRight' in st else st['CellCenter']))
                data.append(baris)
        if tampil_nilai:
            data.append([Paragraph("", st['Cell']),
                         Paragraph("<b>JUMLAH</b>", st['Cell']), Paragraph("", st['Cell']),
                         Paragraph("", st['Cell']), Paragraph("", st['Cell']),
                         Paragraph(f"<b>{total_nilai:,.0f}</b>".replace(",", "."),
                                   st['CellRight'] if 'CellRight' in st else st['CellCenter'])])
        t = Table(data, colWidths=_fit_col_widths(lebar, doc.width), repeatRows=1)
        # Padding baris dirapatkan KHUSUS tabel BAST (3 → 1.5) — tiap baris
        # aset hemat ~1,5 mm sehingga BAST ber-banyak aset tetap muat 2 halaman.
        _pad_sel = 0.4 if _rapat_pj else 1.2
        t.setStyle(_std_table_style(zebra=True, total_row=tampil_nilai, extra=[
            ('TOPPADDING', (0, 0), (-1, -1), _pad_sel),
            ('BOTTOMPADDING', (0, 0), (-1, -1), _pad_sel),
        ] + _gaya_sekat_bidang(_baris_sekat, padding=0.3)))
        return t, urut

    _t_objek, _urut_cetak = await _tabel_objek(b.get("aset") or [])
    el.append(_t_objek)
    if not tampil_nilai:
        # Nyatakan terus terang MENGAPA kolom nilai absen — pembaca dokumen
        # resmi tak boleh menduga-duga apakah nilainya nihil atau disembunyikan.
        el.append(Paragraph(
            "Nilai perolehan BMN tidak ditampilkan pada salinan ini sesuai "
            "kebijakan penyajian dokumen satuan kerja; data nilai tetap "
            "tercatat pada Daftar Barang Kuasa Pengguna.", ket))

    # PASAL 2+ — ketentuan sesuai jenis. Tiap pasal dibungkus KeepTogether
    # agar judul tidak yatim terpisah dari isinya saat pecah halaman.
    from reportlab.platypus import KeepTogether
    pasal_baku = []

    def pasal(judul, isi_list):
        """Kumpulkan dahulu; dicetak setelah diketahui apakah suntingan DOCX
        menggantikan naskah baku."""
        pasal_baku.append((judul, isi_list))

    def cetak_pasal(nomor, judul, isi_list, *, satu_blok=False):
        butir = [Paragraph((f"({i}) {teks}" if len(isi_list) > 1 else teks), isi)
                 for i, teks in enumerate(isi_list, 1)]
        # Yang WAJIB menyatu hanya judul dengan butir PERTAMANYA — judul pasal
        # yang yatim di kaki halaman memang tak boleh terjadi. Mengunci
        # SELURUH pasal justru mahal: satu pasal berbutir panjang yang tak
        # muat di sisa halaman melompat utuh ke halaman berikutnya dan
        # meninggalkan ruang kosong sebesar apa pun sisa itu. Pada naskah yang
        # dibatasi dua halaman, ruang terbuang itulah yang lebih dulu habis.
        kepala = f"PASAL {nomor}" + (f" — {judul}" if judul else "")
        awal = [Paragraph(f"<b>{kepala}</b>", lbl_pasal), *butir[:1]]
        el.extend(awal if satu_blok else [KeepTogether(awal)])
        el.extend(butir[1:])

    jenis = b.get("jenis")
    # ── PASAL 2 — TANGGUNG JAWAB DAN PENGGUNAAN ────────────────────────────
    # Gabungan dari lima pasal lama yang bermakna sama/bersambung: keadaan
    # barang, tanggung jawab per jenis, status pencatatan, jangka waktu, dan
    # konteks waktu penggunaan. Isi hukumnya utuh; yang dibuang hanya
    # pengulangan — syarat agar seluruh naskah muat 2 halaman.
    from bast_pasal import (baris_pj_tambahan, bmn_tanpa_pj, butir_khusus_bidang,
                            butir_risiko, butir_waktu, label_unit,
                            rujukan_pasal1, sisa_bidang)

    _pj_baris, _ada_bmn = [], False
    tj = ["Serah terima meliputi fisik barang beserta kelengkapan/dokumen "
          "pendukungnya dalam keadaan sebagaimana kolom Kondisi pada Pasal 1, "
          "yang telah diperiksa bersama oleh PARA PIHAK sebelum Berita Acara "
          "ini ditandatangani."]
    if jenis == "mutasi_pengguna":
        tj.append(
            "Terhitung sejak penandatanganan, tanggung jawab penggunaan, "
            "pengamanan, dan pemeliharaan BMN beralih dari PIHAK KESATU "
            "kepada PIHAK KEDUA; BMN tetap tercatat sebagai Barang Milik "
            "Negara pada satuan kerja dan mutasi ini hanya mengubah "
            "pencatatan pemegang pada daftar barang/DBR/KIB.")
    elif jenis == "operasional_unit":
        # Dulu daftar penanggung jawab dirangkai jadi ekor kalimat ini —
        # tanpa NIP/NIK dan tanpa menyebut barang siapa yang mana. Kini ia
        # tabel tersendiri (dirakit di bawah, ikut ke dalam pasal yang sama).
        _pj_baris = baris_pj_tambahan(b.get("penanggung_jawab_tambahan"),
                                      b.get("aset"))
        _ada_bmn = any(r["aset"] for r in _pj_baris)
        if unit:
            tj = [
                f"BMN pada Pasal 1 ditempatkan pada {_esc(unit)} untuk pelaksanaan tugas dan fungsi "
                "unit sesuai kondisi dan kelengkapan yang diperiksa saat serah terima.",
                "PIHAK KEDUA mengoordinasikan penggunaan, pengamanan, pemeliharaan dan pelaporan "
                "kondisi BMN sesuai kewenangannya. Penerimaan untuk unit kerja ini tidak dengan "
                "sendirinya menetapkan PIHAK KEDUA sebagai pemegang fisik perorangan.",
                "Petugas BMN mencatat lokasi dan pemegang fisik sesuai keadaan sebenarnya. "
                "BMN tetap tercatat pada satuan kerja yang sama tanpa pengalihan penggunaan "
                "antar-Kuasa Pengguna Barang. Kewenangan dan tanggung jawab KPB tetap melekat.",
            ]
            if b.get("versi_penugasan_unit") and _pj_baris:
                tj.append("Pembagian tugas mengacu pada nomor urut BMN pada Pasal 1. Koordinator "
                          "memantau penggunaan bersama tanpa otomatis menjadi pemegang fisik. "
                          "BMN tanpa PJ operasional tetap menjadi tanggung jawab unit.")
            elif _pj_baris:
                tj.append("Penanggung jawab operasional tercantum dalam tabel berikut."
                          + (" Nomor BMN mengacu pada Pasal 1." if _ada_bmn else ""))
        else:
            tj.append(
                "Terhitung sejak penandatanganan, PIHAK KEDUA selaku penanggung "
                "jawab unit bertanggung jawab atas penggunaan, pengamanan, dan "
                "pemeliharaan BMN yang dipakai bersama; BMN tetap berada pada "
                "unit/tempat kerja, pemakaian bergilir diatur PIHAK KEDUA dengan "
                "kejelasan penguasa barang pada satu waktu, dan pergantian "
                "penanggung jawab dilakukan melalui serah terima baru."
                + ("" if not _pj_baris else
                   " Penanggung jawab pada unit/tempat tugas tercantum dalam "
                   "tabel berikut" + ("; kolom No. BMN merujuk nomor urut BMN "
                                      "pada Pasal 1." if _ada_bmn else ".")))
    elif jenis == "penggunaan_sementara":
        tj.append(
            "Penggunaan sementara TIDAK mengalihkan status penggunaan — BMN "
            "tetap tercatat pada Daftar Barang Pengguna PIHAK KESATU — "
            f"berlaku {_fmt_tanggal_id(b.get('jangka_dari')) or '…'} s.d. "
            f"{_fmt_tanggal_id(b.get('jangka_sampai')) or '…'} dan dapat "
            "diperpanjang atas persetujuan pejabat berwenang; biaya "
            "pemeliharaan dan pengamanan selama jangka waktu tersebut "
            "dibebankan kepada PIHAK KEDUA kecuali diperjanjikan lain, dan "
            "pada saat berakhir BMN diserahkan kembali dalam keadaan baik "
            "melalui Berita Acara pengembalian.")
    elif jenis in _JENIS_PENGEMBALIAN:
        tj.append(
            "PIHAK KEDUA menyatakan telah mengembalikan seluruh BMN tersebut "
            "dan PIHAK KESATU telah memeriksa fisiknya; terhitung sejak "
            "penandatanganan, tanggung jawab penggunaan, pengamanan, dan "
            "pemeliharaan beralih kepada PIHAK KESATU dan pencatatan pemegang "
            "pada daftar barang satuan kerja dimutakhirkan.")
    else:   # penggunaan_melekat & lainnya
        tj.append(
            "Terhitung sejak penandatanganan, PIHAK KEDUA bertanggung jawab "
            "penuh atas penggunaan, pengamanan, dan pemeliharaan BMN untuk "
            "kepentingan kedinasan, dan wajib mengembalikannya dalam kondisi "
            "baik apabila berpindah tugas/berhenti.")
    if not unit and jenis not in _JENIS_PENGEMBALIAN:
        tj.append(
            "PIHAK KEDUA dilarang memindahtangankan, mengubah bentuk, "
            "membebani, atau mengalihkan BMN kepada pihak lain tanpa "
            "persetujuan tertulis PIHAK KESATU.")
        tj.extend(butir_waktu(jenis))

    # ── Tabel penanggung jawab tambahan (khusus operasional unit) ──────────
    # Dirakit di sini supaya ikut MASUK ke dalam KeepTogether pasalnya. Gaya
    # selnya meminjam gaya sel BAST yang sudah dirapatkan untuk Pasal 1 —
    # naskah ini dibatasi dua halaman, dan tabel kedua dengan gaya laporan
    # umum akan memakan jatah baris tabel asetnya.
    _tabel_pj = []
    if jenis == "operasional_unit" and _pj_baris:
        # Sel tabel ini LEBIH RAPAT lagi daripada tabel aset (7,8 → 7,2).
        # Isinya nama, nomor, dan lokasi — pendek-pendek — sementara jatah
        # halamannya sisa dari tabel aset yang mana pun besarnya. Merapatkan
        # di sini jauh lebih murah daripada memotong barisnya.
        st_pj = ParagraphStyle('BastPjSel', parent=st['Cell'],
                               fontSize=7.2, leading=8.6)
        st_pj_c = ParagraphStyle('BastPjSelC', parent=st['CellCenter'],
                                 fontSize=7.2, leading=8.6)
        st_pj_h = ParagraphStyle('BastPjHead', parent=st['TableHeader'],
                                 fontSize=7.2, leading=8.6)
        # Kolom BMN hanya dipasang bila memang ADA yang dilekatkan. Kolom
        # berisi tanda hubung dari atas ke bawah cuma memakan lebar yang bisa
        # dipakai nama dan unit — inilah "memaksimalkan kekosongan yang ada".
        from pegawai_utils import nomor_identitas_berlabel as _nib
        # Kolom nomor menyebut JENISNYA (NIP/NI PPPK/NRP/NIK) — kolom tabel,
        # bukan blok tanda tangan, jadi nomornya tetap dicetak.
        _kepala_pj = ["No.", "Nama", "No. Identitas", "Unit/Tempat/Tugas"]
        # Kolom nomor 104pt: "NI PPPK" + 18 digit tetap sebaris, supaya baris
        # tak berlipat dua dan batas dua lembar tetap terjaga.
        _lebar_pj = [16, 92, 104, 188]
        if _ada_bmn:
            _kepala_pj.append("No. BMN")
            _lebar_pj = [16, 80, 104, 152, 48]
            if b.get("versi_penugasan_unit"):
                _kepala_pj = ["No.", "Nama dan peran", "No. Identitas", "Unit/Tempat/Tugas", "No. urut Pasal 1"]
                _lebar_pj = [24, 100, 104, 120, 52]
        _data_pj = [[Paragraph(h, st_pj_h) for h in _kepala_pj]]
        for r in _pj_baris:
            baris_pj = [
                Paragraph(str(r["no"]), st_pj_c),
                Paragraph(_esc(r["nama"]) + ("<br/>" + penugasan_unit.PERAN[r["peran_unit"]]
                                             if r.get("peran_unit") else ""), st_pj),
                Paragraph(_esc(_nib(r["nip"]) or r["nip"]), st_pj_c),
                Paragraph(_esc(unit if r.get("peran_unit") and label_unit(r) == "-" else label_unit(r)), st_pj),
            ]
            if _ada_bmn:
                baris_pj.append(Paragraph(
                    _esc(rujukan_pasal1(r["aset"], _urut_cetak)) or "—",
                    st_pj_c))
            _data_pj.append(baris_pj)
        _t_pj = Table(_data_pj, colWidths=_fit_col_widths(_lebar_pj, doc.width),
                      repeatRows=1)
        _t_pj.setStyle(_std_table_style(zebra=True, extra=[
            ('TOPPADDING', (0, 0), (-1, -1), 1),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 1),
        ]))
        _tabel_pj.append(_t_pj)
        _sisa_bmn = (bmn_tanpa_pj(b.get("penanggung_jawab_tambahan"),
                                  b.get("aset")) if _ada_bmn else [])
        if _sisa_bmn and not unit:
            # Hanya bermakna bila SEBAGIAN barang memang dilekatkan: pembaca
            # yang melihat 3 dari 10 barang di tabel akan menduga-duga ke mana
            # 7 sisanya. Bila tak satu pun dilekatkan, kalimat ini hanya
            # mengulang isi pasal di atasnya — dan mengulang berarti membuang
            # baris pada naskah yang dibatasi dua halaman.
            _tabel_pj.append(Paragraph(
                f"{len(_sisa_bmn)} BMN Pasal 1 lainnya: tanggung jawab PIHAK "
                "KEDUA.", ket))
    pasal("TANGGUNG JAWAB DAN PENGGUNAAN", tj)

    # ── PASAL 3 — KETENTUAN KHUSUS SESUAI JENIS BARANG ─────────────────────
    # SATU pasal berisi satu butir per BIDANG kode barang (dulu satu pasal
    # per bidang) — sistem tetap membedakan aturan per jenis barang, tetapi
    # naskahnya jauh lebih ringkas.
    _MAKS_BIDANG = 4
    _kode_aset = [a.get("asset_code") for a in (b.get("aset") or [])]
    _btr_bidang = butir_khusus_bidang(_kode_aset, maks=_MAKS_BIDANG)
    if _btr_bidang:
        _dipakai, _sisa_nama = sisa_bidang(_kode_aset, maks=_MAKS_BIDANG)
        if _sisa_nama:
            # Pemotongan TIDAK senyap: naskah menyebut bidang yang tak dicetak.
            _btr_bidang.append(
                "Terhadap BMN bidang " + _esc(", ".join(_sisa_nama))
                + " pada Berita Acara ini berlaku pula ketentuan teknis "
                "pengelolaan masing-masing bidang tersebut.")
        pasal("KETENTUAN KHUSUS SESUAI JENIS BARANG", _btr_bidang)

    # ── PASAL 4 — dasar pengembalian almarhum (khusus) ─────────────────────
    if jenis == "pengembalian_almarhum":
        alm = b.get("almarhum") or {}
        _nm = _esc(str(alm.get("nama") or "-"))
        _nip = str(alm.get("nip") or "").strip()
        _tgl = str(alm.get("tanggal_meninggal") or "").strip()
        _akta = str(alm.get("nomor_akta_kematian") or "").strip()
        # Nomor identitas almarhum tunduk aturan privasi blok TTD: NIK Non-ASN
        # TIDAK dicetak; NIP/NRP dicetak dengan label pintar.
        from pegawai_utils import (
            deteksi_identitas as _dj, label_nomor_identitas as _lni,
        )
        _det_alm = _dj(_nip)
        _frasa_id = ("" if not _nip or _det_alm["jenis"] == "nik"
                     # Format tak dikenal → label netral dari deteksinya
                     # sendiri, bukan tebakan "NIP".
                     else f" ({_esc(_lni(_nip) or _det_alm['label'])} "
                          f"{_esc(_nip)})")
        pasal("DASAR PENGEMBALIAN (PEMEGANG MENINGGAL DUNIA)", [
            f"BMN ini sebelumnya tercatat pada pemegang <b>{_nm}</b>"
            + _frasa_id
            + (f" yang meninggal dunia pada {_esc(_fmt_tanggal_id(_tgl))}"
               if _tgl else " yang telah meninggal dunia")
            + (f", Akta/Surat Keterangan Kematian Nomor {_esc(_akta)}" if _akta else "")
            + ". Karena pemegang tercatat berhalangan tetap, penyerahan "
            "dilakukan PIHAK KEDUA selaku ahli waris/atasan langsung dan "
            "disaksikan para saksi yang menandatangani Berita Acara ini.",
            "Berita Acara Serah Terima terdahulu atas nama pemegang tersebut "
            "TETAP SAH sebagai bukti rantai penguasaan barang dan tidak "
            "dibatalkan oleh Berita Acara ini.",
        ])

    # ── PASAL 5 — KEHILANGAN, KERUSAKAN, DAN GANTI RUGI ────────────────────
    _btr_risiko = butir_risiko(jenis)
    if unit:
        _btr_risiko = [
            "PIHAK KEDUA mengoordinasikan pelaporan kehilangan atau kerusakan kepada pejabat "
            "berwenang. Penentuan tanggung jawab dan penyelesaian kerugian negara dilakukan "
            "sesuai ketentuan peraturan perundang-undangan."]
    if _btr_risiko:
        pasal("KEHILANGAN, KERUSAKAN, DAN GANTI RUGI", _btr_risiko)

    if b.get("keterangan"):
        # Isi dari textarea: tiap baris tak-kosong → satu butir pasal
        # (di-escape — teks bebas berkarakter '&'/'<' tak boleh merusak PDF).
        butir = [_esc(ln.strip())
                 for ln in str(b["keterangan"]).splitlines() if ln.strip()]
        pasal("KETENTUAN TAMBAHAN", butir or [_esc(str(b["keterangan"]))])
    kolektif = bool(b.get("versi_penugasan_unit"))
    pasal("PENUTUP", [
        "Demikian Berita Acara ini dibuat dengan sebenarnya dalam rangkap "
        "2 (dua) yang masing-masing mempunyai kekuatan hukum sama; apabila "
        "di kemudian hari terdapat kekeliruan akan diperbaiki sebagaimana "
        "mestinya.",
    ])
    if keluaran == "naskah":
        return bast_naskah.naskah_baku(pembuka_baku, pasal_baku)
    daftar_pasal = ([(_esc(p["judul"]), [bast_naskah.ke_markup(t) for t in p["butir"]])
                     for p in naskah["pasal"]] if naskah else pasal_baku)
    awal_penutup = len(el)
    for urut_pasal, (judul_pasal, butir_pasal) in enumerate(daftar_pasal, 2):
        if urut_pasal > 2:
            awal_penutup = len(el)
        cetak_pasal(urut_pasal, judul_pasal, butir_pasal,
                    satu_blok=kolektif and urut_pasal == len(daftar_pasal) + 1)
        if urut_pasal == 2 and _tabel_pj:
            # Tabel penanggung jawab selalu menempel pada Pasal 2.
            el.append(KeepTogether(_tabel_pj))

    el.append(Spacer(1, 1.5 * rl_mm))
    # KPB yang menerima sebagai wakil unit hanya menandatangani PIHAK KEDUA.
    # SINKRON dengan _penanda_tangan_bast (daftar tautan e-sign): perubahan
    # susunan kolom TTD di sini wajib dicerminkan ke sana.
    an_kpb = bool(b.get("penyerah_atas_nama_kpb")) and jenis != "mutasi_pengguna"
    signers_mengetahui = []
    if _perlu_mengetahui(b):
        # KPB dari REGISTRY pejabat yang berlaku pada tanggal BAST (bukan
        # setelan mentah yang bisa kedaluwarsa) — fallback ke setelan kasatker.
        # Spesimen TTD digital KPB ikut tersemat (konsisten laporan lain).
        from pegawai_utils import baris_identitas_ttd as _baris_ttd
        from shared_utils import ambil_ttd_img, resolve_penandatangan_kpb
        # KPB melekat ke SATKER DOKUMEN (kode_satker BAST-nya sendiri), bukan
        # satker peminta — kop di atas sudah ikut satker dokumen; kalau KPB
        # ikut peminta, unduhan super-admin/lintas-satker mencetak KPB satker
        # lain (atau "-" padahal Referensi Pejabat satker itu punya KPB).
        kpb = (b.get("sppbmn") or {}).get("kpb") or await resolve_penandatangan_kpb(
            settings, b.get("tanggal"),
            str(b.get("kode_satker") or "").strip() or kode_satker_user(_user))
        # Ia "Mengetahui" DALAM KAPASITAS KPB (dokumen ber-kop KPB) — jabatan
        # strukturalnya (mis. "Direktur ...") tidak dicetak di sini; kaidah
        # rangkap jabatan: kapasitas mengikuti kop surat.
        from pejabat_utils import jabatan_kapasitas_kpb
        signers_mengetahui = [{'header': 'Mengetahui,',
                               'role': f"{jabatan_kapasitas_kpb(kpb)},",
                               'nama': kpb["nama"],
                               # Non-ASN: baris NIP/NIK tidak dicetak
                               'after': _baris_ttd(
                                   kpb['nip'], kpb.get("status_kepegawaian")),
                               # Spesimen TTD tidak pernah ikut ke berkas Word
                               # yang dapat disunting.
                               'ttd_img': (await ambil_ttd_img(kpb.get("ttd_file_id"))
                                           if keluaran == "pdf" else None)}]
    peran_kesatu = ('Yang Menyerahkan,' if jenis not in _JENIS_PENGEMBALIAN
                    else 'Yang Menerima,')
    if an_kpb:
        peran_kesatu = peran_kesatu.rstrip(',') + ' a.n. Kuasa Pengguna Barang,'
    from pegawai_utils import baris_identitas_ttd
    from shared_utils import status_kepegawaian_by_nip
    halaman_sppbmn = {}
    penanda_kpb = [sppbmn.penanda(halaman_sppbmn, "bast")] if cetak_sppbmn or (kolektif and cetak_surat) else []
    el.extend(_signature_block([
        {'header': 'PIHAK KEDUA,',
         'role': (f"Yang Menerima untuk {_esc(unit)},<br/>{_esc(p2['jabatan'])}," if unit else
                  'Yang Menerima,' if jenis not in _JENIS_PENGEMBALIAN
                  else 'Yang Menyerahkan,'),
         'nama': p2.get("nama") or "................................",
         # Label pintar (NIP/NRP); Non-ASN/NIK/kosong → tak ada baris
         'after': baris_identitas_ttd(
             p2.get("nip"),
             await status_kepegawaian_by_nip(p2.get("nip")))},
        {'pre': [_tempat_tanggal_laporan(settings, b.get("tanggal"))],
         'header': 'PIHAK KESATU,', 'role': peran_kesatu,
         'nama': p1.get("nama") or "................................",
         'after': baris_identitas_ttd(
             p1.get("nip"), await status_kepegawaian_by_nip(p1.get("nip")))},
    ] + signers_mengetahui, doc.width, celah_mm=_CELAH_TTD_BAST,
        jarak_baris_mm=_JARAK_BARIS_TTD_BAST, pengantar=penanda_kpb, satu_blok=kolektif))
    if unit:
        # Jangan biarkan halaman tanda tangan terlepas dari isi berita acara.
        el[awal_penutup:] = [KeepTogether(el[awal_penutup:])]
    # Blok SAKSI — wajib pada pengembalian almarhum (pihak yang seharusnya
    # menyerahkan berhalangan tetap), opsional bila diisi pada jenis lain.
    _saksi_doc = [s for s in (b.get("saksi") or [])
                  if str((s or {}).get("nama") or "").strip()]
    if _saksi_doc:
        el.append(Spacer(1, 2 * rl_mm))
        el.append(Paragraph("<b>SAKSI-SAKSI:</b>", isi))
        kolom_saksi = []
        for i, s in enumerate(_saksi_doc, 1):
            kolom_saksi.append({
                'header': f'Saksi {i}.',
                'role': _esc(str(s.get("jabatan") or "").strip()) or ' ',
                'nama': _esc(str(s.get("nama") or "").strip()),
                'after': baris_identitas_ttd(
                    s.get("nip"),
                    await status_kepegawaian_by_nip(s.get("nip")))})
        # Dirender BERPASANGAN (2 per baris): _signature_block hanya menangani
        # 1–3 penanda tangan dan MEMBUANG sisanya bila diberi ≥4 — memecah
        # sendiri memastikan seluruh saksi benar-benar tercetak.
        for i in range(0, len(kolom_saksi), 2):
            el.extend(_signature_block(kolom_saksi[i:i + 2], doc.width,
                                       celah_mm=_CELAH_TTD_BAST))
    el.extend(_blok_tembusan(
        {"tembusan_laporan": b.get("tembusan") or settings.get("tembusan_laporan", "")}))
    if keluaran == "docx":
        return await asyncio.to_thread(
            bast_naskah.docx_dari_flowable, el, judul=f"BAST {b.get('nomor') or ''}".strip())

    # ── LAMPIRAN: SURAT PERNYATAAN TANGGUNG JAWAB (opsional) ───────────────
    #
    # Terpisah dari Berita Acara dan ditandatangani SATU ORANG. Berita Acara
    # membuktikan serah terima terjadi dan ditandatangani dua pihak;
    # pernyataan ini mengikat orangnya sendiri. Pada BAST operasional dengan
    # lima penanggung jawab, tanpa lembar tersendiri empat di antaranya tak
    # pernah membubuhkan tanda tangan apa pun pada dokumen yang membebani
    # mereka.
    halaman_sptj = {}
    if cetak_surat:
        from bast_pasal import butir_pernyataan
        _nomor_ba = str(b.get("nomor") or "").strip() or "…………"
        _tgl_ba = _fmt_tanggal_id(b.get("tanggal")) or "…………"
        for idx, _pen in enumerate(penugasan_unit.penyata(b)):
            el.append(PageBreak())
            koordinator = _pen["peran"] == "koordinator"
            topik = ("KOORDINASI PENGGUNAAN BMN" if koordinator else "PENGGUNAAN OPERASIONAL BMN")
            el.extend(_title_block("SURAT PERNYATAAN TANGGUNG JAWAB\n"
                                   + (topik if unit else "BARANG MILIK NEGARA"),
                                   subjudul="DRAF — Belum ditandatangani" if draf_pernyataan else None))
            el.append(Paragraph("Yang bertanda tangan di bawah ini:", isi))
            _baris_id = [("Nama", _pen["nama"] or "…………………………")]
            if _pen["nip"]:
                from pegawai_utils import label_identitas_cetak as _lic
                # Blok identitas: label = jenis nomornya, bukan label gabungan NIP/NIK.
                _baris_id.append((_lic(_pen["nip"]), _pen["nip"]))
            if _pen["jabatan"]:
                _baris_id.append(("Peran" if unit else "Jabatan", _pen["jabatan"]))
            if _pen["unit"]:
                _baris_id.append(("Unit/Tempat Tugas", _pen["unit"]))
            el.append(_identity_table(_baris_id))
            el.append(Spacer(1, 2 * rl_mm))
            if unit:
                dasar = "BAST Nomor " + _esc(_nomor_ba)
                if b.get("sppbmn"):
                    no = b["sppbmn"].get("nomor")
                    dasar += " dan SPPBMN " + ("Nomor " + _esc(no) if no else "terlampir")
                el.append(Paragraph(f"Berdasarkan {dasar}, saya menyatakan hal-hal berikut.", isi))
                butir_sptj = penugasan_unit.isi_pernyataan(_pen["peran"])
            else:
                el.append(Paragraph("dengan ini menyatakan dengan sesungguhnya bahwa:", isi))
                butir_sptj = butir_pernyataan(_pen["peran"], _pen["unit"])
            for _i, _t in enumerate(butir_sptj, 1):
                el.append(Paragraph(f"({_i}) {_esc(_t)}", isi))
            el.append(Spacer(1, 2 * rl_mm))
            # Daftar BMN dibangun pembangun YANG SAMA dengan tabel Pasal 1 —
            # berkelompok per bidang, kolom identik. Yang menandatangani
            # pernyataan ini harus melihat barang yang sama persis dengan yang
            # tercantum pada Berita Acaranya.
            if _pen["aset"]:
                el.append(Paragraph(
                    "<b>Daftar BMN dalam cakupan koordinasi saya</b>" if koordinator else
                    "<b>Daftar Barang Milik Negara yang menjadi tanggung jawab saya:</b>", isi))
                _t_pen, _ = await _tabel_objek(_pen["aset"])
                el.append(_t_pen)
            else:
                # Daftar kosong DINYATAKAN, bukan didiamkan: lembar tanpa
                # daftar dan lembar yang daftarnya lupa diisi terlihat sama.
                el.append(Paragraph(
                    "<i>Tidak ada BMN yang dilekatkan secara khusus kepada "
                    "saya; tanggung jawab saya mengikuti BMN pada unit/tempat "
                    "tugas tersebut sebagaimana Pasal 1 Berita Acara.</i>",
                    isi))
            el.append(Spacer(1, 2 * rl_mm))
            el.append(Paragraph(
                "Surat pernyataan ini saya buat dengan sebenar-benarnya tanpa "
                "paksaan dari pihak mana pun, dan merupakan bagian yang "
                "<b>TIDAK TERPISAHKAN</b> dari Berita Acara Serah Terima "
                f"Nomor {_esc(_nomor_ba)} tanggal {_esc(_tgl_ba)}.", isi))
            el.append(Spacer(1, 2 * rl_mm))
            el.extend(_signature_block([
                {'pre': [_tempat_tanggal_laporan(settings, "…………" if draf_pernyataan else b.get("tanggal"))],
                 'header': 'Yang Menyatakan,', 'role': ' ',
                 'nama': _pen["nama"] or "................................",
                 'after': baris_identitas_ttd(
                     _pen["nip"],
                     await status_kepegawaian_by_nip(_pen["nip"]))},
            ], doc.width, celah_mm=_CELAH_TTD_BAST,
                jarak_baris_mm=_JARAK_BARIS_TTD_BAST,
                pengantar=[sppbmn.penanda(halaman_sptj, idx)] if unit else []))
            el.append(Paragraph(
                "<i>Ditandatangani di atas meterai sesuai ketentuan peraturan "
                "perundang-undangan apabila dipersyaratkan.</i>", ket))

    # Lampiran foto (opsional): (A) foto BARANG (sampul tiap aset) + (B) foto
    # SERAH TERIMA (scan bukti ttd BAST). Sebelumnya hanya foto barang yang
    # disematkan sehingga bukti serah terima tak pernah ikut tercetak.
    if cetak_foto:
        import base64
        from PIL.Image import DecompressionBombError
        from reportlab.platypus import KeepInFrame, TableStyle
        from lampiran_foto_utils import (
            KOLOM, SEL_PER_HALAMAN, bagi_baris, ringkas_lampiran, susun_sel_lampiran,
            siapkan_foto_lampiran,
        )
        from shared_utils import get_document_from_gridfs, get_photo_from_gridfs

        # Identitas mengikuti tabel barang pada BAST. Master menyediakan foto
        # terkini dan identitas cadangan untuk dokumen lama tanpa snapshot.
        snapshot = {a["id"]: a for a in b.get("aset") or [] if a.get("id")}
        asset_ids = b.get("asset_ids") or list(snapshot)
        async def _bytes_sampul(a):
            """Foto sampul aset → bytes (inline base64 atau GridFS)."""
            photos = a.get("photos") or []
            try:
                idx = max(0, int(a.get("thumbnail_index") or 0))
            except (TypeError, ValueError, OverflowError):
                idx = 0
            url = photos[idx] if photos and idx < len(photos) else (
                photos[0] if photos else None)
            if not url:
                gids = a.get("photo_gridfs_ids") or []
                if gids:
                    gidx = min(idx, len(gids) - 1)
                    return await get_photo_from_gridfs(gids[gidx]) if gids[gidx] else None
            if not url or "base64," not in str(url):
                return None
            try:
                return base64.b64decode(str(url).split("base64,", 1)[1])
            except Exception:
                return None

        async def _siapkan_foto(raw):
            # None = sumber tak tersedia, b"" = gambar gagal dibaca.
            if raw:
                try:
                    return await asyncio.to_thread(siapkan_foto_lampiran, raw)
                except (OSError, ValueError, SyntaxError, DecompressionBombError):
                    return b""
            return None

        # Foto serah terima: (a) PER BARANG lewat `foto_serah_terima`
        # {asset_id: file_id}, dan/atau (b) SATU perwakilan untuk semua barang.
        # Bukti ttd lama yang berupa gambar tetap dihormati sebagai perwakilan
        # supaya BAST terdahulu tidak kehilangan lampirannya.
        foto_st = {k: v for k, v in (b.get("foto_serah_terima") or {}).items() if v}
        _bukti = b.get("bukti") or {}
        _bukti_gambar = bool(
            _bukti.get("file_id")
            and str(_bukti.get("content_type") or "").lower().startswith("image/"))
        st_bersama_id = str(b.get("foto_serah_terima_bersama") or "").strip()
        if not st_bersama_id and _bukti_gambar:
            st_bersama_id = str(_bukti["file_id"])

        # Lepaskan dokumen master berisi foto inline setelah dibaca. Yang
        # ditahan sampai ReportLab selesai hanya identitas dan JPEG siap cetak.
        master_per_id = {}
        sampul_bytes = {}
        async for a in db.assets.find(
            {"id": {"$in": asset_ids}},
            {"_id": 0, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
             "photos": 1, "photo_gridfs_ids": 1, "thumbnail_index": 1},
        ).batch_size(12):
            aid = a["id"]
            master_per_id[aid] = {field: a.get(field) for field in ("asset_code", "NUP", "asset_name")}
            foto = await _siapkan_foto(await _bytes_sampul(a))
            if foto is not None:
                sampul_bytes[str(aid)] = foto

        aset_lampiran = [{**master_per_id.get(aid, {}), **snapshot.get(aid, {}), "id": aid}
                         for aid in asset_ids]

        sel = susun_sel_lampiran(aset_lampiran, foto_st,
                                 foto_st_bersama=bool(st_bersama_id),
                                 id_ber_sampul=set(sampul_bytes))
        # Bukti ttd berupa PDF tak bisa disematkan sebagai gambar, tetapi
        # keberadaannya tetap perlu dicatat — halaman lampiran harus terbit
        # walau TIDAK ada satu pun foto (dulu blok ini dilewati seluruhnya).
        _catatan_bukti_pdf = bool(_bukti.get("file_id")) and not _bukti_gambar
        if sel or _catatan_bukti_pdf:
            kecil = ParagraphStyle(
                "LampiranSel", parent=body, fontSize=8.5, leading=10.5,
                alignment=TA_CENTER, spaceAfter=0)
            lebar_grid = doc.width - 12  # padding Frame ReportLab, 6 pt per sisi
            lebar_sel = lebar_grid / KOLOM
            lebar_kotak = lebar_sel - 4 * rl_mm
            lebar_isi = lebar_kotak - 6 * rl_mm
            tinggi_judul = 16 * rl_mm
            tinggi_foto = 53 * rl_mm
            label_foto = {"sampul": "Foto barang", "serah": "Foto serah terima",
                          "serah_bersama": "Foto perwakilan"}
            warna_bingkai = HexColor("#475569")
            gaya_kotak = TableStyle([
                ("BOX", (0, 0), (-1, -1), 1, warna_bingkai),
                ("BACKGROUND", (0, 0), (-1, 0), HexColor("#f1f5f9")),
                ("LINEBELOW", (0, 0), (-1, 0), 0.75, warna_bingkai),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("ALIGN", (0, 0), (-1, -1), "CENTER"),
                ("LEFTPADDING", (0, 0), (-1, -1), 3 * rl_mm),
                ("RIGHTPADDING", (0, 0), (-1, -1), 3 * rl_mm),
                ("TOPPADDING", (0, 0), (-1, -1), 2 * rl_mm),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 2 * rl_mm),
            ])

            async def _bytes_serah(s):
                if s["jenis"] == "serah_bersama":
                    fid = st_bersama_id
                else:
                    fid = str(s.get("kunci") or "")
                if not fid:
                    return None
                try:
                    return await get_document_from_gridfs(fid)
                except Exception:
                    return None

            def _kotak(s, raw):
                judul = f"{label_foto[s['jenis']]}<br/><b>{_esc(s['judul'])}</b>"
                if s["nama"]:
                    judul += f"<br/>{_esc(s['nama'])}"
                keterangan = KeepInFrame(lebar_isi, tinggi_judul - 4 * rl_mm,
                                          [Paragraph(judul, kecil)])
                foto = Paragraph("<i>Foto tidak tersedia.</i>", kecil)
                if raw == b"":
                    foto = Paragraph("<i>Foto tidak terbaca.</i>", kecil)
                if raw:
                    try:
                        im = RLImage(io.BytesIO(raw))
                        sk = min(lebar_isi / im.imageWidth,
                                 (tinggi_foto - 4 * rl_mm) / im.imageHeight)
                        im.drawWidth = im.imageWidth * sk
                        im.drawHeight = im.imageHeight * sk
                        im.hAlign = "CENTER"
                        foto = im
                    except Exception:
                        foto = Paragraph("<i>Foto tidak terbaca.</i>", kecil)
                return Table([[keterangan], [foto]], colWidths=[lebar_kotak],
                             rowHeights=[tinggi_judul, tinggi_foto], style=gaya_kotak)

            data_sel = []
            for s in sel:
                if s is None:
                    data_sel.append(None)   # penyeimbang agar pasangan utuh
                    continue
                raw = (sampul_bytes.get(s["asset_id"]) if s["jenis"] == "sampul"
                       else await _siapkan_foto(await _bytes_serah(s)))
                data_sel.append(_kotak(s, raw))

            halaman_foto = [data_sel[i:i + SEL_PER_HALAMAN]
                            for i in range(0, len(data_sel), SEL_PER_HALAMAN)] or [[]]
            r = ringkas_lampiran(sel)
            for halaman, sel_halaman in enumerate(halaman_foto, 1):
                el.append(PageBreak())
                el.extend(_title_block("LAMPIRAN\nFOTO BUKTI SERAH TERIMA BARANG"))
                if len(halaman_foto) > 1:
                    el.append(Paragraph(f"Halaman lampiran {halaman} dari {len(halaman_foto)}", kecil))
                if halaman == 1 and sel:
                    el.append(Paragraph(
                        f"{r['aset']} foto barang · {r['foto_serah_terima']} foto serah terima"
                        + (" · 1 foto perwakilan" if r["ada_foto_bersama"] else ""), kecil))
                if halaman == 1 and _catatan_bukti_pdf:
                    el.append(KeepInFrame(lebar_grid, 12 * rl_mm, [Paragraph(
                        "<i>Scan BAST bertanda tangan tersimpan sebagai berkas terpisah "
                        f"({_esc(str(_bukti.get('filename') or 'bukti.pdf'))}).</i>", kecil)]))
                if sel_halaman:
                    el.append(Spacer(1, 2 * rl_mm))
                    baris_foto = bagi_baris(sel_halaman)
                    el.append(Table(
                        [[c if c is not None else "" for c in baris]
                         for baris in baris_foto],
                        colWidths=[lebar_sel] * KOLOM, hAlign="CENTER",
                        rowHeights=[tinggi_judul + tinggi_foto + 4 * rl_mm] * len(baris_foto),
                        splitByRow=0,
                        style=TableStyle([
                            ("VALIGN", (0, 0), (-1, -1), "TOP"),
                            ("LEFTPADDING", (0, 0), (-1, -1), 2 * rl_mm),
                            ("RIGHTPADDING", (0, 0), (-1, -1), 2 * rl_mm),
                            ("BOTTOMPADDING", (0, 0), (-1, -1), 2 * rl_mm),
                            ("TOPPADDING", (0, 0), (-1, -1), 2 * rl_mm),
                        ])))

    if cetak_sppbmn:
        tabel, urut = await _tabel_objek(b.get("aset") or [])
        el.extend(sppbmn.lampiran({**b, "sppbmn": surat_penunjukan}, settings, doc.width,
                                  isi, tabel, urut, halaman_sppbmn, draf=draf_sppbmn))
    label = "PRATINJAU BAST (BELUM DISIMPAN)" if belum_disimpan else "BAST"
    if salinan:
        label = "SALINAN CETAK BAST"
        status = _status_salinan_bast(b)
        if status:
            label += f" ({status.upper()})"
        draf = [nama for nama, baru in (("SPPBMN", draf_sppbmn), ("SPTJ", draf_pernyataan)) if baru]
        if draf:
            label += " — DRAF " + " / ".join(draf)
    footer = _page_footer_factory(f"{label} — Penempatan BMN pada unit kerja" if kolektif else f"{label} — {judul_jenis[:60]}")
    await asyncio.to_thread(doc.build, el, onFirstPage=footer,
                            onLaterPages=footer)
    buffer.seek(0)
    disposisi = "inline" if pratinjau else "attachment"
    bast_id = b["id"]
    nama = "Salinan_BAST" if salinan else "BAST"
    respons = StreamingResponse(buffer, media_type="application/pdf",
                             headers={"Content-Disposition":
                                      f'{disposisi}; filename="{nama}_{bast_id[:8]}.pdf"'})
    if belum_disimpan:
        respons.headers["Cache-Control"] = "private, no-store"
    respons.halaman_sptj = [halaman_sptj[i] for i in range(len(halaman_sptj))]
    respons.halaman_kpb = halaman_sppbmn.get("bast")
    respons.awal_sppbmn = halaman_sppbmn.get("awal")
    return respons
