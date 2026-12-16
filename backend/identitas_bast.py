"""Pencocokan penerima BAST tanpa menebak orang dari nama."""
import re
import unicodedata

from pegawai_utils import (is_aktif, kode_satker_lengkap_sah, nama_lengkap,
                           normalisasi_kode_satker_lengkap)


def nomor_baku(value):
    teks = unicodedata.normalize("NFKC", str(value or "")).strip()
    # NIP lama dari lembar kerja biasa dipisah spasi, titik atau strip.
    # Jangan membuang huruf pada nomor identitas asing.
    if re.fullmatch(r"[0-9.\s\-\u200b]+", teks):
        return re.sub(r"[^0-9]", "", teks)
    return teks


def _nama(value):
    teks = unicodedata.normalize("NFKC", str(value or "")).casefold()
    return " ".join(re.sub(r"[.,\u200b]", " ", teks).split())


async def pegawai_satker(database, kode, pihak):
    """Rekaman lama perlu bukti kode lokasi satker yang sama."""
    if not kode:
        return [(None, "Satker penerbit belum diketahui.") for _ in pihak]
    nomor = {nomor_baku(p.get("nip")) for p in pihak}
    mentah = {str(p.get("nip") or "").strip() for p in pihak}
    ids = [p["pegawai_id"] for p in pihak if p.get("pegawai_id")]
    lingkup = {"kode_satker": {"$in": [kode, None, ""]}}
    # Temukan variasi penulisan dan duplikat tanpa memuat profil lengkap
    # pegawai lain. Kueri utama memakai indeks nip dan id.
    if any(n.isdigit() for n in nomor):
        q = {**lingkup, "nip": {"$regex": "[.\\s\\-\u200b]"}}
        async for m in database.pegawai.find(q, {"_id": 0, "nip": 1}):
            if nomor_baku(m.get("nip")) in nomor:
                mentah.add(m["nip"])
    query = {**lingkup, "$or": [{"nip": {"$in": list(nomor | mentah)}}, {"id": {"$in": ids}}]}
    rows = await database.pegawai.find(query, {"_id": 0}).to_list(None)
    lengkap = ""
    if any(not m.get("kode_satker") for m in rows):
        satker = await database.satker.find_one({"kode_satker": kode}, {"kode_satker_lengkap": 1})
        lokasi = normalisasi_kode_satker_lengkap((satker or {}).get("kode_satker_lengkap"))
        if kode_satker_lengkap_sah(lokasi):
            lengkap = lokasi
    hasil = []
    for p in pihak:
        n = nomor_baku(p.get("nip"))
        calon = [m for m in rows if n and nomor_baku(m.get("nip")) == n]
        cocok = [m for m in calon if m.get("kode_satker") == kode or
                 (lengkap and normalisasi_kode_satker_lengkap(m.get("kode_satker_lengkap")) == lengkap)]
        if not cocok:
            alasan = ("Kode satker pegawai belum terhubung. Lengkapi satker di Master Pegawai." if calon
                      else "NIP/NIK belum ditemukan di satker aset. Pilih pegawai dari Master Pegawai satker ini.")
        elif len(cocok) != 1:
            alasan = "NIP/NIK tercatat lebih dari sekali di satker ini. Periksa duplikat Master Pegawai."
        elif p.get("pegawai_id") and str(p["pegawai_id"]) != str(cocok[0].get("id")):
            alasan = "Tautan pegawai tidak sesuai dengan NIP/NIK. Pilih ulang dari Master Pegawai."
        elif not cocok[0].get("id") or not cocok[0].get("nama"):
            alasan = "Identitas Master Pegawai belum lengkap. Periksa ID dan nama pegawai."
        elif not is_aktif(cocok[0]):
            alasan = "Status pegawai belum aktif di Master Pegawai."
        elif not _nama(p.get("nama")) or _nama(p["nama"]) not in {
                _nama(cocok[0].get("nama")), _nama(nama_lengkap(cocok[0]))}:
            alasan = "Nama pada aset berbeda dari Master Pegawai. Periksa dan pilih kembali pegawai yang benar."
        else:
            hasil.append((cocok[0], ""))
            continue
        hasil.append((None, alasan))
    return hasil
