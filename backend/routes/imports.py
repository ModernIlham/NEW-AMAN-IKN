"""Asset import from CSV/Excel with validation."""
import io
import asyncio
import uuid
import logging
import zipfile
from datetime import datetime, timezone
from typing import List
from fastapi import APIRouter, HTTPException, UploadFile, File, Request, Header, Depends
import csv as csv_module

from asset_fields import ASSET_SCALAR_FIELDS, import_row_value
from jenis_dokumen_pengadaan import (
    normalisasi_jenis_dokumen_pengadaan, pertahankan_jenis_dokumen_lama,
)
from spasial_utils import (terapkan_geo, sisip_geo_ke_update,
                           normalisasi_koordinat_doc)
from impor_tanggal import normalkan_tanggal_baris
from db import db
from models import AssetCreate
from auth_utils import require_user, require_writer
from shared_utils import (
    limiter, invalidate_asset_cache, log_audit, create_thumbnail,
    VALID_INVENTORY_STATUSES, VALID_KLASIFIKASI, VALID_SUB_KLASIFIKASI_ALL,
    VALID_SUB_KLASIFIKASI_PENCATATAN, VALID_SUB_KLASIFIKASI_LAINNYA,
    VALID_CONDITIONS, VALID_STATUSES, VALID_STIKER_STATUSES, VALID_STIKER_SIZES
)
from meili_utils import jadwalkan_sync

logger = logging.getLogger(__name__)
imports_router = APIRouter()

# ============================================================================
# IMPORT ROUTES
# ============================================================================

import re

# Required fields for import
REQUIRED_IMPORT_FIELDS = ["asset_code", "asset_name", "category"]

def validate_asset_code(code: str) -> str:
    """Validate asset_code: must be exactly 10 digits"""
    if not code:
        return "asset_code wajib diisi"
    code = str(code).strip()
    if not re.match(r'^\d{10}$', code):
        return f"asset_code '{code}' harus tepat 10 digit angka"
    return ""

def validate_kode_register(kode: str) -> str:
    """Validate kode_register: must be exactly 32 characters alphanumeric"""
    if not kode:
        return ""  # optional
    kode = str(kode).strip()
    if len(kode) != 32:
        return f"kode_register '{kode}' harus tepat 32 karakter (saat ini {len(kode)} karakter)"
    if not re.match(r'^[A-Fa-f0-9]{32}$', kode):
        return f"kode_register '{kode}' harus berisi karakter hex (0-9, A-F)"
    return ""

def validate_nomor_spm(nomor: str) -> str:
    """Validate nomor_spm: format like 02847T/621001/2024"""
    if not nomor:
        return ""  # optional
    nomor = str(nomor).strip()
    # Pattern: digits+letter(s)/digits/digits (year)
    if not re.match(r'^\d+[A-Za-z]*/\d+/\d{4}$', nomor):
        return f"nomor_spm '{nomor}' harus sesuai format (contoh: 02847T/621001/2024)"
    return ""

def validate_import_row(row_data: dict, valid_categories: list, row_num: int, category_map: dict = None) -> list:
    """Validate a single import row. Returns list of error messages.
    category_map: dict mapping kode_aset -> label (deskripsi) for validation
    """
    errors = []
    try:
        normalisasi_jenis_dokumen_pengadaan(row_data.get("jenis_dokumen_pengadaan"))
    except ValueError as exc:
        errors.append(f"Baris {row_num}: {exc}")
    
    # Required fields check
    for field in REQUIRED_IMPORT_FIELDS:
        val = str(row_data.get(field, '')).strip()
        if not val:
            errors.append(f"Baris {row_num}: Kolom '{field}' wajib diisi")
    
    # asset_code validation
    asset_code = str(row_data.get('asset_code', '')).strip()
    ac_err = validate_asset_code(asset_code)
    if ac_err:
        errors.append(f"Baris {row_num}: {ac_err}")
    
    # category must be in valid list
    cat = str(row_data.get('category', '')).strip()
    if cat and cat not in valid_categories:
        errors.append(f"Baris {row_num}: category '{cat}' tidak ada dalam daftar kategori")
    
    # Validate asset_code matches category description (kode_aset -> label)
    if category_map and asset_code and cat:
        expected_label = category_map.get(asset_code)
        if expected_label:
            # asset_code found in categories, check if category matches the label
            if cat != expected_label:
                errors.append(f"Baris {row_num}: Kode aset '{asset_code}' terdaftar dengan deskripsi '{expected_label}', tetapi category diisi '{cat}'. Harap sesuaikan category dengan deskripsi yang benar.")
    
    # kode_register validation
    kr_err = validate_kode_register(row_data.get('kode_register', ''))
    if kr_err:
        errors.append(f"Baris {row_num}: {kr_err}")
    
    # nomor_spm validation
    spm_err = validate_nomor_spm(row_data.get('nomor_spm', ''))
    if spm_err:
        errors.append(f"Baris {row_num}: {spm_err}")
    
    # condition validation
    cond = str(row_data.get('condition', '')).strip()
    if cond and cond not in VALID_CONDITIONS:
        errors.append(f"Baris {row_num}: condition '{cond}' tidak valid. Pilihan: {', '.join(VALID_CONDITIONS)}")
    
    # status validation
    stat = str(row_data.get('status', '')).strip()
    if stat and stat not in VALID_STATUSES:
        errors.append(f"Baris {row_num}: status '{stat}' tidak valid. Pilihan: {', '.join(VALID_STATUSES)}")
    
    # stiker_status validation
    stiker_st = str(row_data.get('stiker_status', '')).strip()
    if stiker_st and stiker_st not in VALID_STIKER_STATUSES:
        errors.append(f"Baris {row_num}: stiker_status '{stiker_st}' tidak valid. Pilihan: {', '.join(VALID_STIKER_STATUSES)}")
    
    # stiker_ukuran validation
    stiker_uk = str(row_data.get('stiker_ukuran', '')).strip()
    if stiker_uk and stiker_uk not in VALID_STIKER_SIZES:
        errors.append(f"Baris {row_num}: stiker_ukuran '{stiker_uk}' tidak valid. Pilihan: {', '.join(VALID_STIKER_SIZES)}")
    
    # inventory_status validation
    inv_st = str(row_data.get('inventory_status', '')).strip()
    if inv_st and inv_st not in VALID_INVENTORY_STATUSES:
        errors.append(f"Baris {row_num}: inventory_status '{inv_st}' tidak valid. Pilihan: {', '.join(VALID_INVENTORY_STATUSES)}")
    
    # klasifikasi_tidak_ditemukan validation
    klas = str(row_data.get('klasifikasi_tidak_ditemukan', '')).strip()
    if klas and klas not in VALID_KLASIFIKASI:
        errors.append(f"Baris {row_num}: klasifikasi_tidak_ditemukan '{klas}' tidak valid. Pilihan: {', '.join(VALID_KLASIFIKASI)}")
    
    # sub_klasifikasi validation
    sub_klas = str(row_data.get('sub_klasifikasi', '')).strip()
    if sub_klas and sub_klas not in VALID_SUB_KLASIFIKASI_ALL:
        errors.append(f"Baris {row_num}: sub_klasifikasi '{sub_klas}' tidak valid.")
    
    return errors

def parse_csv_content(content: bytes) -> list:
    """Parse CSV content and return list of dicts"""
    # Try UTF-8, then latin-1
    try:
        csv_text = content.decode('utf-8-sig')
    except UnicodeDecodeError:
        csv_text = content.decode('latin-1')
    
    reader = csv_module.DictReader(io.StringIO(csv_text))
    rows = []
    for row in reader:
        cleaned = {}
        for key, val in row.items():
            if key:
                nama = key.strip().replace('"', '')
                isi = str(val or '').strip()
                # DictReader sudah melepas quoting CSV. Kutip dalam JSON desain
                # adalah DATA, bukan pembungkus, dan wajib dipertahankan.
                cleaned[nama] = isi if nama == "marker_pin" else isi.replace('"', '')
        if any(v for v in cleaned.values()):
            rows.append(cleaned)
    return rows

BATAS_IMPOR = 15 * 1024**2
BATAS_XML_IMPOR = 128 * 1024**2
BATAS_ENTRI_IMPOR = 512
BATAS_BARIS_ASET = 100_000
BATAS_KOLOM_ASET = 256


def _periksa_excel(content):
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as paket:
            entries = paket.infolist()
            if (len(entries) > BATAS_ENTRI_IMPOR
                    or sum(entry.file_size for entry in entries) > BATAS_XML_IMPOR):
                raise HTTPException(400, "Isi Excel terlalu besar. Bagi data ke beberapa berkas.")
            nama = {entry.filename.casefold() for entry in entries}
            tipe = paket.read("[Content_Types].xml").lower()
            if (b"macroenabled" in tipe or b"vbaproject" in tipe or any(
                    entry.endswith("vbaproject.bin") or entry.startswith(("xl/macrosheets/", "xl/activex/", "xl/embeddings/"))
                    for entry in nama)):
                raise HTTPException(400, "Simpan Sebagai Excel Workbook (.xlsx) tanpa makro sebelum mengunggah.")
    except (zipfile.BadZipFile, KeyError, RuntimeError, NotImplementedError) as exc:
        raise HTTPException(400, "Berkas Excel tidak sah atau terkunci. Simpan kembali sebagai .xlsx.") from exc


def parse_excel_content(content: bytes, nomor_baris=None) -> tuple:
    """Baca nilai saja, tanpa menyimpan VBA atau memuat tautan eksternal."""
    import openpyxl

    _periksa_excel(content)
    wb = openpyxl.load_workbook(io.BytesIO(content), read_only=True, data_only=True,
                                keep_vba=False, keep_links=False)
    try:
        ws = next((wb[name] for name in ("Data Import", "Data Aset") if name in wb.sheetnames), wb.active)
        ws.reset_dimensions()
        rows = iter(ws.iter_rows(max_col=BATAS_KOLOM_ASET, values_only=True))
        header_row = 1
        for header_row, row in enumerate(rows, 1):
            headers = [str(cell or "").strip().removesuffix("*").strip() for cell in row]
            if any(h.lower() == "asset_code" for h in headers):
                break
            if header_row >= 50:
                break
        else:
            return [], 2
        if not any(h.lower() == "asset_code" for h in headers):
            raise HTTPException(400, "Kolom asset_code tidak ditemukan. Gunakan template impor aset.")
        kolom = [(i, h) for i, h in enumerate(headers) if h]
        data = []
        for nomor, row in enumerate(rows, header_row + 1):
            nilai = {h: str(row[i]).strip() for i, h in kolom if row[i] is not None and row[i] != ""}
            if any(nilai.values()):
                data.append(nilai)
                if nomor_baris is not None:
                    nomor_baris.append(nomor)
                if len(data) > BATAS_BARIS_ASET:
                    raise HTTPException(400, "Maksimal 100.000 baris data per impor.")
        return data, header_row + 1
    finally:
        wb.close()

@imports_router.post("/import")
@limiter.limit("3/minute")
async def import_assets(request: Request, file: UploadFile = File(...), force_update: bool = False, activity_id: str = "", _user: dict = Depends(require_writer)):
    """Import assets from CSV or Excel file with comprehensive validation"""
    if not activity_id:
        raise HTTPException(status_code=400, detail="activity_id diperlukan untuk import")
    
    # Verify activity exists
    activity = await db.inventory_activities.find_one({"id": activity_id})
    if not activity:
        raise HTTPException(status_code=404, detail="Kegiatan inventarisasi tidak ditemukan")
    from shared_utils import pastikan_akses_kegiatan
    await pastikan_akses_kegiatan(_user, activity)
    if activity.get("status_pengesahan") == "disahkan":
        raise HTTPException(status_code=423, detail="Kegiatan sudah disahkan dan terkunci")

    filename = (file.filename or "").lower()
    if filename.endswith(".xlsm"):
        raise HTTPException(400, "Simpan Sebagai Excel Workbook (.xlsx) tanpa makro sebelum mengunggah.")
    if not (filename.endswith('.csv') or filename.endswith('.xlsx') or filename.endswith('.xls')):
        raise HTTPException(status_code=400, detail="File harus berformat CSV atau Excel (.xlsx)")

    try:
        content = await file.read(BATAS_IMPOR + 1)
        # Batas ukuran (cegah zip-bomb/decompression openpyxl & OOM).
        if len(content) > BATAS_IMPOR:
            raise HTTPException(status_code=400, detail="Berkas melebihi 15MB")
        
        nomor_baris = []
        # Parse file
        if filename.endswith('.csv'):
            rows = parse_csv_content(content)
            data_start_row = 2  # CSV: row 1 is header, data starts at row 2
        else:
            # Parsing openpyxl SINKRON -> thread (temuan C28). `iter_rows` di
            # dalamnya memateralisasi seluruh sheet; pada berkas 15 MB (batas
            # yang ditegakkan tepat di atas) itu bukan sepersekian detik.
            rows, data_start_row = await asyncio.to_thread(parse_excel_content, content, nomor_baris)
        
        if not rows:
            raise HTTPException(status_code=400, detail="File kosong atau tidak ada data valid")
        
        def baris_file(idx):
            return nomor_baris[idx] if nomor_baris else data_start_row + idx

        # Get valid categories and build mapping kode_aset -> label
        categories = await db.categories.find({}, {"_id": 0, "label": 1, "kode_aset": 1}).to_list(100000)
        valid_categories = [cat.get("label", "") for cat in categories] + [cat.get("kode_aset", "") for cat in categories if cat.get("kode_aset")]
        # Map kode_aset to label for validation
        category_map = {cat.get("kode_aset", ""): cat.get("label", "") for cat in categories if cat.get("kode_aset")}

        # Lengkapi kolom yang kosong dari katalog, termasuk pada template
        # tanpa makro. Nama dengan beberapa kode perlu diisi kodenya.
        _hitung_label = {}
        for cat in categories:
            lab = str(cat.get("label") or "").strip()
            if lab:
                _hitung_label[lab] = _hitung_label.get(lab, 0) + 1
        label_ke_kode = {}
        for cat in categories:
            lab = str(cat.get("label") or "").strip()
            kode = str(cat.get("kode_aset") or "").strip()
            if lab and kode and _hitung_label.get(lab) == 1:
                label_ke_kode[lab] = kode

        # Kolom gabungan lama tetap dibaca untuk template yang sudah beredar.
        for row in rows:
            kode = str(row.get("asset_code") or "").strip()
            kategori = str(row.get("category") or "").strip()
            masukan = str(row.pop("Kode barang atau nama kategori", "") or "").strip()
            if not kode and masukan and not validate_asset_code(masukan):
                kode = masukan
            if not kode:
                kode = label_ke_kode.get(kategori or masukan, "")
            if kode and not validate_asset_code(kode):
                row["asset_code"] = kode
                if not kategori:
                    row["category"] = category_map.get(kode, "")
        
        # Get existing assets in this activity ONCE — peta (kode, NUP) → doc
        # dipakai ulang oleh SEMUA loop di bawah (REVIEW-9 R4: dulu tiap baris
        # impor memanggil find_one dua kali → 2N query utk file N baris).
        existing_assets = await db.assets.find(
            {"activity_id": activity_id},
            {"_id": 0, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
             "purchase_price": 1, "kode_register": 1, "marker_pin": 1,
             "jenis_dokumen_pengadaan": 1}
        ).to_list(None)
        existing_map = {(str(a.get("asset_code") or ""), str(a.get("NUP") or "")): a
                        for a in existing_assets}
        existing_asset_keys = set(existing_map)
        
        # Validate ALL rows first
        all_errors = []
        
        # Check for duplicates WITHIN the imported file itself
        seen_keys = {}
        for idx, row in enumerate(rows):
            asset_code = str(row.get('asset_code', '')).strip()
            nup = str(row.get('NUP', '')).strip()
            kode_register = str(row.get('kode_register', '')).strip()
            
            # Check Kode Aset + NUP duplicate within file
            file_key = (asset_code, nup)
            if file_key in seen_keys and asset_code:
                prev_row = seen_keys[file_key]
                all_errors.append(f"Baris {baris_file(idx)}: Data ganda dalam file - Kode Aset '{asset_code}' + NUP '{nup}' sudah ada di Baris {prev_row}")
            elif asset_code:
                seen_keys[file_key] = baris_file(idx)
            
            # Check Kode Register duplicate within file
            if kode_register:
                kr_key = ("kr", kode_register)
                if kr_key in seen_keys:
                    prev_row = seen_keys[kr_key]
                    all_errors.append(f"Baris {baris_file(idx)}: Data ganda dalam file - Kode Register '{kode_register}' sudah ada di Baris {prev_row}")
                else:
                    seen_keys[kr_key] = baris_file(idx)
        
        # Kolom tanggal dibaca & DINORMALKAN sebelum validasi baris. Sebelum
        # ini tak ada pemeriksaan tanggal sama sekali — sel bertipe tanggal
        # masuk sebagai "2024-01-01 00:00:00", serial Excel masuk sebagai
        # "45658", dan tanggal mustahil ("32/13/2025") tersimpan apa adanya.
        # Sesuai keputusan pemilik: satu sel tanggal yang tak terbaca
        # MEMBATALKAN seluruh impor (lihat gerbang `all_errors` di bawah),
        # jadi tak ada tanggal salah yang menyelinap ke pembukuan.
        for idx, row in enumerate(rows):
            all_errors.extend(normalkan_tanggal_baris(row, baris_file(idx)))

        for idx, row in enumerate(rows):
            row_errors = validate_import_row(row, valid_categories, baris_file(idx), category_map)
            all_errors.extend(row_errors)
            # Validasi SEMUA desain sebelum satu baris pun ditulis. Satu ikon
            # rusak tidak boleh baru ditemukan setelah separuh impor tersimpan.
            from marker_pin import bersihkan_marker_doc
            try:
                await bersihkan_marker_doc(row)
            except HTTPException as exc:
                all_errors.append(f"Baris {baris_file(idx)}: {exc.detail}")
            
            # Check for duplicates within existing data in this activity
            asset_code = str(row.get('asset_code', '')).strip()
            nup = str(row.get('NUP', '')).strip()
            if (asset_code, nup) in existing_asset_keys:
                all_errors.append(f"Baris {baris_file(idx)}: Kode Barang '{asset_code}' dan NUP '{nup}' sudah ada dalam kegiatan ini. Data duplikat akan ditolak.")
        
        # If any errors, reject ALL data
        if all_errors:
            return {
                "success": False,
                "message": f"Validasi gagal: {len(all_errors)} kesalahan ditemukan. Semua data ditolak.",
                "errors": all_errors,
                "imported": 0,
                "skipped": len(rows),
                "duplicates": []
            }
        
        # Check for duplicates WITHIN THE SAME ACTIVITY only
        duplicates = []
        new_rows = []
        for idx, row in enumerate(rows):
            asset_code = str(row.get('asset_code', '')).strip()
            nup = str(row.get('NUP', '')).strip()
            existing = existing_map.get((asset_code, nup))
            if existing:
                duplicates.append({
                    "row": baris_file(idx),
                    "asset_code": asset_code,
                    "asset_name": row.get('asset_name', ''),
                    "existing_name": existing.get('asset_name', '')
                })
            else:
                new_rows.append(row)
        
        # If duplicates found and not force_update, return info
        if duplicates and not force_update:
            return {
                "success": False,
                "message": f"Ditemukan {len(duplicates)} data duplikat. Pilih untuk mengupdate atau membatalkan.",
                "errors": [],
                "imported": 0,
                "skipped": 0,
                "duplicates": duplicates,
                "total_new": len(new_rows)
            }
        
        # Setelan opt-in "wajib pegawai terdaftar" berlaku juga utk impor
        # (temuan #29). Set NIP dimuat SEKALI (bukan query per baris); baris
        # melanggar dilewati sebagai error baris — bukan menolak seluruh file.
        _settings = await db.report_settings.find_one(
            {"type": "global"}, {"_id": 0, "wajib_pegawai_terdaftar": 1}) or {}
        wajib_pegawai = bool(_settings.get("wajib_pegawai_terdaftar"))
        nip_terdaftar = set()
        if wajib_pegawai:
            # Gabungan Master Pegawai internal dan direktori orang luar (PGW-06).
            nip_terdaftar = {str(n).strip()
                             for kol in (db.pegawai, db.pegawai_luar)
                             for n in await kol.distinct("nip")
                             if str(n or "").strip()}
        pegawai_errors = []

        # Process import
        imported = 0
        updated = 0

        for row in rows:
            asset_code = str(row.get('asset_code', '')).strip()
            nup = str(row.get('NUP', '')).strip()
            existing = existing_map.get((asset_code, nup))

            # Semua field skalar dipetakan dari registry (asset_fields.py) —
            # field baru otomatis ikut ter-impor tanpa mengedit mapping ini.
            asset_data = {f.name: import_row_value(row, f) for f in ASSET_SCALAR_FIELDS}
            if existing:
                pertahankan_jenis_dokumen_lama(asset_data, existing, row)
            if existing and "marker_pin" not in row:
                asset_data["marker_pin"] = existing.get("marker_pin", "")
            asset_data["asset_code"] = asset_code
            asset_data["activity_id"] = activity_id
            # Excel Indonesia menuliskan koordinat dengan koma desimal, dan
            # impor adalah jalur yang PALING sering membawanya masuk.
            normalisasi_koordinat_doc(asset_data)

            _nip = str(asset_data.get("pengguna_nip") or "").strip()
            if wajib_pegawai and _nip and _nip not in nip_terdaftar:
                pegawai_errors.append(
                    f"{asset_code} NUP {nup}: NIP '{_nip}' belum terdaftar di Master Pegawai")
                continue
            
            if existing and force_update:
                # SPASIAL: `asset_data` SELALU memuat kedua sumbu koordinat —
                # import_row_value mengembalikan default "" untuk kolom yang tak
                # ada di berkas, sehingga impor memang sudah menimpa koordinat
                # dengan kosong. `geo` mengikuti: dihitung ulang bila koordinat
                # sah, DIBUANG bila kosong — agar aset yang koordinatnya terhapus
                # lewat impor tidak tetap memegang posisi lamanya di indeks.
                _geo_unset = sisip_geo_ke_update({}, asset_data)
                _ops = {"$set": asset_data, "$inc": {"version": 1}}
                if _geo_unset:
                    _ops["$unset"] = _geo_unset
                # Update existing within the same activity
                await db.assets.update_one(
                    {"asset_code": asset_code, "NUP": nup, "activity_id": activity_id},
                    _ops
                )
                updated += 1
                # Perubahan NILAI lewat impor ikut berjurnal Buku Barang
                # (204/205) — sama seperti PUT/PATCH/Ubah Massal/SIMAN; dan
                # dokumen barunya disinkronkan ke indeks pencarian.
                try:
                    from shared_utils import catat_jurnal_edit_harga
                    _harga_baru = asset_data.get("purchase_price")
                    if _harga_baru not in (None, "") and existing.get("id"):
                        await catat_jurnal_edit_harga(
                            {**existing, "activity_id": activity_id},
                            _harga_baru, _user.get("username"), sumber="import")
                    _doc_baru = await db.assets.find_one(
                        {"asset_code": asset_code, "NUP": nup,
                         "activity_id": activity_id}, {"_id": 0})
                    if _doc_baru:
                        jadwalkan_sync("assets", _doc_baru)
                except Exception as _e:
                    logger.debug(f"[import] jurnal/sync update dilewati: {_e}")
            elif not existing:
                # Create new
                asset_id = str(uuid.uuid4())
                now = datetime.now(timezone.utc).isoformat()
                asset_data["id"] = asset_id
                asset_data["photo"] = None
                asset_data["photos"] = []
                asset_data["thumbnail"] = None
                asset_data["document_checklist"] = []
                asset_data["stiker_photo_index"] = None
                asset_data["created_at"] = now
                terapkan_geo(asset_data)   # SPASIAL: turunkan `geo` utk indeks 2dsphere
                await db.assets.insert_one(asset_data)
                imported += 1
        
        logger.info(f"Import: {imported} new, {updated} updated")
        invalidate_asset_cache()
        
        return {
            "success": True,
            "message": f"Berhasil import {imported} aset baru"
                       + (f", {updated} aset diupdate" if updated else "")
                       + (f", {len(pegawai_errors)} baris dilewati (NIP tak terdaftar)"
                          if pegawai_errors else ""),
            "errors": pegawai_errors[:20],
            "imported": imported,
            "updated": updated,
            "duplicates": []
        }
    
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Import error: {e}")
        raise HTTPException(status_code=400, detail=f"Gagal import: {str(e)}")

