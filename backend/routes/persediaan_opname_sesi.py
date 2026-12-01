"""SESI OPNAME PERSEDIAAN ber-tanggal cut-off.

Masalah yang diselesaikan (review pemilik 1 Des 2026): opname semesteran
dihitung PER tanggal tertentu (mis. 31 Desember) tetapi sering baru dicatat
beberapa hari kemudian. Opname per barang (`/persediaan/{id}/opname`) selalu
bertanggal hari pencatatan dan membandingkan fisik dengan saldo buku HARI
ITU — jadi penyesuaian jatuh di semester yang salah, dan transaksi sesudah
penghitungan ikut terhitung sebagai selisih.

Alur sesi:
  1. Buka sesi: tanggal cut-off (≤ hari ini, periode pelaporan belum
     dikunci), opsional per lokasi/gudang. Satu sesi berjalan per satker+gudang.
  2. Cetak kertas kerja per cut-off (saldo buku direkonstruksi per tanggal itu).
  3. Isi hasil hitung per barang (sesuai maupun selisih) — draf, boleh diulang.
     Saldo buku per cut-off = stok kini − masuk sesudah cut-off + keluar
     sesudah cut-off (persediaan_utils.stok_buku_per_tanggal).
  4. Finalisasi (admin): seluruh barang sesi wajib sudah dihitung. Selisih
     = fisik − buku per cut-off; jurnal P01 bertanggal 23:59:59 WIB hari
     cut-off; stok KINI disesuaikan sebesar selisih yang sama (FIFO/layer
     penyesuaian seperti opname biasa). Hasil berstatus final → cakupan
     semester & BAOF (`/persediaan/opname/baof-pdf?tanggal=<cut-off>`).

Keterbatasan yang disengaja: kolom "Sisa" kartu barang adalah saldo yang
TERSIMPAN pada tiap jurnal; jurnal sesudah cut-off yang tercatat sebelum
finalisasi tetap menampilkan saldo lamanya. Saldo kini dan laporan mutasi
per periode (dihitung dari jurnal) sudah benar.
"""
import uuid
from datetime import date, datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from auth_utils import (require_admin, require_user, require_writer,
                        require_writer_satker)
from db import db
from persediaan_utils import (penyesuaian_opname, stok_buku_per_tanggal,
                              tanggal_wib, timestamp_akhir_hari_wib, today_wib)
from shared_utils import (ensure_periode_terbuka, kode_satker_user, log_audit,
                          pastikan_akses_dok_satker, scope_query_field_satker)

persediaan_opname_sesi_router = APIRouter()


class SesiIn(BaseModel):
    tanggal_cutoff: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    gudang: str = Field(default="", max_length=120)
    keterangan: str = Field(default="", max_length=500)


class HasilSesiIn(BaseModel):
    persediaan_id: str = Field(min_length=1)
    stok_fisik: int = Field(ge=0)
    alasan: str = Field(default="", max_length=500)
    # Saldo buku per cut-off yang dilihat petugas saat mengisi.
    stok_buku_cutoff: Optional[int] = Field(default=None, ge=0)


def _q_barang_sesi(sesi: dict) -> dict:
    q = {"kode_satker": sesi.get("kode_satker") or ""}
    if sesi.get("gudang"):
        import re
        q["lokasi"] = {"$regex": f"^{re.escape(sesi['gudang'])}$", "$options": "i"}
    return q


async def _sesi(sid: str, user: dict) -> dict:
    s = await db.opname_persediaan_sesi.find_one({"id": sid}, {"_id": 0})
    if not s:
        raise HTTPException(status_code=404, detail="Sesi opname tidak ditemukan")
    await pastikan_akses_dok_satker(user, s)
    return s


async def _buku_cutoff(item: dict, tanggal: str) -> int:
    rows = [r async for r in db.transaksi_persediaan.find(
        {"persediaan_id": item["id"], "arah": {"$in": ["masuk", "keluar"]}},
        {"_id": 0, "arah": 1, "jumlah": 1, "timestamp": 1})]
    return stok_buku_per_tanggal(item.get("stok", 0), rows, tanggal)


def _ada_saat_cutoff(item: dict, tanggal: str) -> bool:
    dibuat = tanggal_wib(item.get("created_at"))
    return not dibuat or dibuat <= tanggal


async def _barang_sesi(sesi: dict) -> list:
    items = [it async for it in db.persediaan.find(
        _q_barang_sesi(sesi), {"_id": 0, "batches": 0})]
    items = [it for it in items if _ada_saat_cutoff(it, sesi["tanggal_cutoff"])]
    items.sort(key=lambda x: (x.get("nama_barang") or "", x.get("kode_barang") or ""))
    return items


@persediaan_opname_sesi_router.get("/persediaan/opname/sesi")
async def daftar_sesi(_user: dict = Depends(require_user)):
    rows = [s async for s in db.opname_persediaan_sesi.find(
        scope_query_field_satker(_user), {"_id": 0}).sort("created_at", -1).limit(50)]
    return {"items": rows}


@persediaan_opname_sesi_router.post("/persediaan/opname/sesi")
async def buka_sesi(data: SesiIn, user: dict = Depends(require_writer_satker)):
    t = data.tanggal_cutoff
    try:
        date.fromisoformat(t)
    except ValueError:
        raise HTTPException(status_code=400, detail="Tanggal cut-off tidak valid")
    if t > today_wib():
        raise HTTPException(status_code=400,
                            detail="Tanggal cut-off tidak boleh melewati hari ini")
    ks = kode_satker_user(user)
    await ensure_periode_terbuka(t, kode_satker=ks)
    gudang = data.gudang.strip()
    aktif = await db.opname_persediaan_sesi.find_one(
        {"kode_satker": ks, "gudang": gudang, "status": "berjalan"}, {"_id": 0, "id": 1})
    if aktif:
        raise HTTPException(status_code=409, detail=(
            "Masih ada sesi opname berjalan untuk lingkup ini — selesaikan atau "
            "batalkan dulu"))
    now = datetime.now(timezone.utc).isoformat()
    sesi = {"id": str(uuid.uuid4()), "kode_satker": ks, "gudang": gudang,
            "tanggal_cutoff": t, "keterangan": data.keterangan.strip(),
            "status": "berjalan", "created_by": user.get("username"),
            "created_at": now, "updated_at": now}
    await db.opname_persediaan_sesi.insert_one({**sesi})
    await log_audit("opname_sesi_buka", "", sesi["id"],
                    username=user.get("username", "system"),
                    detail=f"Sesi opname cut-off {t}" + (f" · {gudang}" if gudang else ""))
    return sesi


@persediaan_opname_sesi_router.get("/persediaan/opname/sesi/{sid}")
async def detail_sesi(sid: str, _user: dict = Depends(require_user)):
    sesi = await _sesi(sid, _user)
    hasil = {h["persediaan_id"]: h async for h in db.opname_persediaan_hasil.find(
        {"sesi_id": sid}, {"_id": 0})}
    baris = []
    for it in await _barang_sesi(sesi):
        h = hasil.get(it["id"])
        baris.append({
            "persediaan_id": it["id"], "kode_barang": it.get("kode_barang"),
            "nup": it.get("nup"), "nama_barang": it.get("nama_barang"),
            "satuan": it.get("satuan"), "lokasi": it.get("lokasi"),
            "stok_kini": int(it.get("stok", 0) or 0),
            "stok_buku_cutoff": (h or {}).get("stok_buku") if sesi["status"] == "final"
            else await _buku_cutoff(it, sesi["tanggal_cutoff"]),
            "hasil": ({k: h.get(k) for k in ("stok_fisik", "selisih", "alasan", "status",
                                             "petugas", "jurnal_id")} if h else None),
        })
    return {"sesi": sesi, "items": baris,
            "dihitung": sum(1 for b in baris if b["hasil"]), "total": len(baris)}


@persediaan_opname_sesi_router.put("/persediaan/opname/sesi/{sid}/hasil")
async def isi_hasil(sid: str, data: HasilSesiIn, user: dict = Depends(require_writer)):
    sesi = await _sesi(sid, user)
    if sesi["status"] != "berjalan":
        raise HTTPException(status_code=409, detail="Sesi opname sudah tidak berjalan")
    item = await db.persediaan.find_one({"id": data.persediaan_id}, {"_id": 0, "batches": 0})
    if not item or (item.get("kode_satker") or "") != (sesi.get("kode_satker") or ""):
        raise HTTPException(status_code=404, detail="Barang tidak termasuk sesi ini")
    if not any(b["id"] == item["id"] for b in await _barang_sesi(sesi)):
        raise HTTPException(status_code=404, detail="Barang tidak termasuk lingkup sesi ini")
    buku = await _buku_cutoff(item, sesi["tanggal_cutoff"])
    if data.stok_buku_cutoff is not None and int(data.stok_buku_cutoff) != buku:
        raise HTTPException(status_code=409, detail=(
            f"Saldo buku per {sesi['tanggal_cutoff']} berubah ({data.stok_buku_cutoff} → "
            f"{buku}) — ada transaksi bertanggal sebelum/sama dengan cut-off yang baru "
            f"dicatat. Muat ulang lalu periksa hasil hitung."))
    selisih = int(data.stok_fisik) - buku
    if selisih and len(data.alasan.strip()) < 3:
        raise HTTPException(status_code=400,
                            detail="Alasan selisih wajib diisi (minimal 3 karakter) — bahan CaLK")
    now = datetime.now(timezone.utc).isoformat()
    rec = {"sesi_id": sid, "kode_satker": sesi.get("kode_satker") or "",
           "persediaan_id": item["id"], "kode_barang": item.get("kode_barang"),
           "nup": item.get("nup"), "nama_barang": item.get("nama_barang"),
           "satuan": item.get("satuan"), "lokasi": item.get("lokasi"),
           "tanggal": sesi["tanggal_cutoff"], "stok_buku": buku,
           "stok_fisik": int(data.stok_fisik), "selisih": selisih,
           "alasan": data.alasan.strip(), "status": "draf", "jurnal_id": "",
           "petugas": user.get("username") or "-", "updated_at": now}
    await db.opname_persediaan_hasil.update_one(
        {"sesi_id": sid, "persediaan_id": item["id"]},
        {"$set": rec, "$setOnInsert": {"id": str(uuid.uuid4()), "created_at": now}},
        upsert=True)
    return rec


@persediaan_opname_sesi_router.post("/persediaan/opname/sesi/{sid}/finalisasi")
async def finalisasi_sesi(sid: str, admin: dict = Depends(require_admin)):
    sesi = await _sesi(sid, admin)
    if sesi["status"] == "final":
        raise HTTPException(status_code=409, detail="Sesi opname sudah difinalisasi")
    if sesi["status"] != "berjalan":
        raise HTTPException(status_code=409, detail="Sesi opname sudah dibatalkan")
    t = sesi["tanggal_cutoff"]
    await ensure_periode_terbuka(t, kode_satker=sesi.get("kode_satker") or "")
    # Gerbang SEDIA-KPB: bila transaksi persediaan wajib disetujui, finalisasi
    # adalah persetujuannya — tak boleh oleh pembuka sesi sendiri.
    atur = await db.report_settings.find_one(
        {"type": "global"}, {"persediaan_wajib_persetujuan": 1}) or {}
    if atur.get("persediaan_wajib_persetujuan") and admin.get("username") == sesi.get("created_by"):
        raise HTTPException(status_code=403, detail=(
            "Transaksi persediaan wajib disetujui pihak lain — finalisasi sesi "
            "oleh admin selain pembuka sesi"))
    barang = await _barang_sesi(sesi)
    hasil = {h["persediaan_id"]: h async for h in db.opname_persediaan_hasil.find(
        {"sesi_id": sid}, {"_id": 0})}
    belum = [b for b in barang if b["id"] not in hasil]
    if belum:
        raise HTTPException(status_code=400, detail=(
            f"{len(belum)} dari {len(barang)} barang belum dihitung (contoh: "
            f"{belum[0].get('nama_barang')}). Opname harus mencakup seluruh barang sesi."))
    ts = timestamp_akhir_hari_wib(t)
    now = datetime.now(timezone.utc)
    from routes.persediaan import _insert_jurnal
    n_selisih = 0
    for b in barang:
        h = hasil[b["id"]]
        if h.get("status") == "final":
            continue  # ulang finalisasi setelah gagal sebagian
        item = await db.persediaan.find_one({"id": b["id"]}, {"_id": 0})
        buku = await _buku_cutoff(item, t)
        if buku != int(h.get("stok_buku", 0)):
            raise HTTPException(status_code=409, detail=(
                f"Saldo buku per {t} untuk {item.get('nama_barang')} berubah sejak "
                f"dihitung ({h.get('stok_buku')} → {buku}). Perbarui hasil hitung barang itu."))
        selisih = int(h["stok_fisik"]) - buku
        jurnal_id = ""
        if selisih:
            stok_kini = int(item.get("stok", 0) or 0)
            target = stok_kini + selisih
            if target < 0:
                raise HTTPException(status_code=409, detail=(
                    f"{item.get('nama_barang')}: kekurangan {abs(selisih)} per {t} melebihi "
                    f"stok kini ({stok_kini}) — periksa transaksi sesudah cut-off."))
            try:
                batches_baru, detail = penyesuaian_opname(
                    item.get("batches") or [], target, str(uuid.uuid4()), ts)
            except ValueError as e:
                raise HTTPException(status_code=400, detail=str(e))
            res = await db.persediaan.update_one(
                {"id": item["id"], "version": item.get("version")},
                {"$set": {"batches": batches_baru, "stok": target,
                          "updated_at": now.isoformat()}, "$inc": {"version": 1}})
            if not res.matched_count:
                raise HTTPException(status_code=409, detail=(
                    f"{item.get('nama_barang')} sedang diubah — ulangi finalisasi"))
            jurnal_id = str(uuid.uuid4())
            try:
                await _insert_jurnal({
                    "id": jurnal_id, "arah": detail["arah"], "jenis": "opname",
                    "jenis_label": "Hasil Opname Fisik", "kode_sakti": "P01",
                    "persediaan_id": item["id"], "kode_barang": item.get("kode_barang"),
                    "nup": item.get("nup"), "nama_barang": item.get("nama_barang"),
                    "jumlah": int(detail["jumlah"]),
                    "harga_satuan": (detail["nilai"] / detail["jumlah"]) if detail["jumlah"] else 0.0,
                    "total": float(detail["nilai"]),
                    "rincian_layer": detail.get("rincian", []),
                    # Saldo PADA cut-off (bahan BAOF); saldo kini dicatat terpisah.
                    "stok_sebelum": buku, "stok_sesudah": int(h["stok_fisik"]),
                    "stok_kini_sebelum": stok_kini, "stok_kini_sesudah": target,
                    "keterangan": h.get("alasan") or "",
                    "sesi_opname_id": sid, "tanggal_cutoff": t,
                    "dicatat_pada": now.isoformat(),
                    "petugas": admin.get("username") or "-",
                    "timestamp": ts,
                })
            except Exception:
                await db.persediaan.update_one(
                    {"id": item["id"]},
                    {"$set": {"batches": item.get("batches") or [], "stok": stok_kini},
                     "$inc": {"version": 1}})
                raise HTTPException(status_code=500, detail=(
                    "Gagal mencatat jurnal — penyesuaian barang ini dibatalkan; ulangi finalisasi"))
            n_selisih += 1
        await db.opname_persediaan_hasil.update_one(
            {"sesi_id": sid, "persediaan_id": b["id"]},
            {"$set": {"status": "final", "jurnal_id": jurnal_id,
                      "difinalisasi_pada": now.isoformat()}})
    await db.opname_persediaan_sesi.update_one(
        {"id": sid}, {"$set": {"status": "final", "difinalisasi_oleh": admin.get("username"),
                               "difinalisasi_pada": now.isoformat(),
                               "updated_at": now.isoformat()}})
    await log_audit("opname_sesi_final", "", sid, username=admin.get("username", "system"),
                    detail=f"Sesi opname cut-off {t}: {len(barang)} barang, {n_selisih} selisih")
    return {"message": f"Sesi opname per {t} difinalisasi — {len(barang)} barang, "
                       f"{n_selisih} penyesuaian dibukukan bertanggal {t}",
            "dihitung": len(barang), "selisih": n_selisih}


@persediaan_opname_sesi_router.post("/persediaan/opname/sesi/{sid}/batal")
async def batal_sesi(sid: str, user: dict = Depends(require_writer)):
    sesi = await _sesi(sid, user)
    if sesi["status"] != "berjalan":
        raise HTTPException(status_code=409, detail="Hanya sesi berjalan yang dapat dibatalkan")
    if await db.opname_persediaan_hasil.find_one({"sesi_id": sid, "status": "final"}):
        raise HTTPException(status_code=409, detail=(
            "Sebagian hasil sudah dibukukan — lanjutkan finalisasi, jangan batalkan"))
    await db.opname_persediaan_hasil.delete_many({"sesi_id": sid, "status": "draf"})
    now = datetime.now(timezone.utc).isoformat()
    await db.opname_persediaan_sesi.update_one(
        {"id": sid}, {"$set": {"status": "batal", "updated_at": now,
                               "dibatalkan_oleh": user.get("username")}})
    return {"message": "Sesi opname dibatalkan"}
