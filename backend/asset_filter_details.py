"""Filter lanjutan yang dipakai daftar aset dan seluruh keluaran terfilter."""
import re
from datetime import date

from fastapi import HTTPException, Query
from pydantic import BaseModel, Field


class DetailFilterAset(BaseModel):
    pegawai_nip: str = Field(default="", max_length=200)
    nomor_psp: str = Field(default="", max_length=200)
    pengguna_melekat_ke: list[str] = Field(default_factory=list, max_length=20)
    pengguna_jabatan: str = Field(default="", max_length=200)
    operasional_jenis: list[str] = Field(default_factory=list, max_length=20)
    stiker_ukuran: list[str] = Field(default_factory=list, max_length=20)
    garansi_dari: str = Field(default="", max_length=10)
    garansi_sampai: str = Field(default="", max_length=10)
    garansi_jenis: str = Field(default="", max_length=200)
    temuan_pencatatan: list[str] = Field(default_factory=list, max_length=20)


def baca_detail_filter_aset(
    pegawai_nip: str = Query(default="", max_length=200),
    nomor_psp: str = Query(default="", max_length=200),
    pengguna_melekat_ke: list[str] = Query(default=[], max_length=20),
    pengguna_jabatan: str = Query(default="", max_length=200),
    operasional_jenis: list[str] = Query(default=[], max_length=20),
    stiker_ukuran: list[str] = Query(default=[], max_length=20),
    garansi_dari: str = Query(default="", max_length=10),
    garansi_sampai: str = Query(default="", max_length=10),
    garansi_jenis: str = Query(default="", max_length=200),
    temuan_pencatatan: list[str] = Query(default=[], max_length=20),
) -> DetailFilterAset:
    return DetailFilterAset(**locals())


def nomor_psp_filter(detail) -> str:
    return detail.nomor_psp.strip() if isinstance(detail, DetailFilterAset) else ""


def _tanggal_filter(nilai):
    if not nilai:
        return ""
    try:
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", nilai):
            return date.fromisoformat(nilai).isoformat()
    except ValueError:
        pass
    raise HTTPException(400, "Tanggal garansi harus dalam format YYYY-MM-DD")


def filter_garansi(dari, sampai):
    awal, akhir = _tanggal_filter(dari), _tanggal_filter(sampai)
    if awal and akhir and awal > akhir:
        raise HTTPException(400, "Awal tanggal garansi tidak boleh melewati akhir tanggal garansi")
    if not (awal or akhir):
        return None
    # Tanggal ISO tersimpan sebagai teks. Akhiran ini mencakup nilai lama
    # yang masih membawa jam pada tanggal akhir, dan mengabaikan nilai kosong.
    batas = {"$regex": r"^\d{4}-\d{2}-\d{2}"}
    if awal:
        batas["$gte"] = awal
    if akhir:
        batas["$lte"] = akhir + "\uffff"
    return batas


def pola_operasional(nilai):
    if nilai == "Unit/Tempat/Tugas":
        return re.compile(r"^\s*(?:unit\s*/\s*tempat\s*/\s*tugas|kegiatan\s*/\s*acara\s*/\s*kebutuhan)\s*$", re.I)
    return re.compile(r"^\s*" + re.escape(nilai) + r"\s*$", re.I)
