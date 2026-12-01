"""PEMANFAATAN — Fase 5 tahap awal: register perjanjian pemanfaatan BMN.

PMK 115/PMK.06/2020 (pustaka §6): register + arsip, bukan sistem uang —
persetujuan selalu di Pengelola Barang; PNBP disetor mitra langsung ke
Kas Negara. Status turunan menandai dokumen kurang / jatuh tempo ≤60
hari / berakhir. Kontribusi tahunan tercatat per tahun (NTPN) dengan
pengingat tunggakan; lampiran scan dokumen tersimpan di GridFS.
"""
import math
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator

from auth_utils import (
    require_admin, require_user, require_user_or_query_token, require_writer,
    require_writer_satker,
)
from db import db
from shared_utils import kode_satker_user, log_audit, scope_query_field_satker, pastikan_akses_dok_satker, delete_document_from_gridfs, get_document_from_gridfs
from pemanfaatan_utils import (
    cari_tumpang_tindih, perpanjangan_lewat_ubah, validate_tahun_kontribusi,
    BENTUK_PEMANFAATAN, DASAR_FASILITAS, DOK_USULAN_PEMANFAATAN,
    JENIS_USULAN_PEMANFAATAN, LABEL_STATUS_PERJANJIAN,
    STATUS_USULAN_PEMANFAATAN, STATUS_USULAN_TERMINAL,
    TRANSISI_USULAN_PEMANFAATAN, dokumen_kurang, peringatan_kontribusi,
    rekap_pemanfaatan, status_perjanjian, validate_fasilitas,
    validate_kontribusi, validate_pemanfaatan,
    validate_transisi_usulan_pemanfaatan, validate_usulan_perpanjangan,
)

pemanfaatan_router = APIRouter()

_PROJ = {"_id": 0}


class PemanfaatanIn(BaseModel):
    asset_id: str = ""            # opsional: tautan objek BMN
    bentuk: str
    mitra: str = Field(min_length=1)
    jenis_mitra: str = ""         # BUMN/BUMD/PT/koperasi/perorangan/Pemda...
    # Tautan opsional ke direktori instansi luar (PGW-11). Teks `mitra` tetap
    # disimpan apa adanya sebagai snapshot.
    mitra_instansi_id: str = ""
    mulai: str
    berakhir: str
    nilai: float = Field(default=0, ge=0)   # nilai sewa total / kontribusi
    nomor_persetujuan: str = ""   # persetujuan Pengelola Barang
    nomor_perjanjian: str = ""
    ntpn: str = ""                # bukti setor PNBP (wajib utk sewa aktif)
    kontribusi_tahunan: float = Field(default=0, ge=0)  # kewajiban PNBP/tahun
    # Fasilitas transaksi PMK 18/2024 / PMK 139/2022 (pendamping, opsional)
    # True = hanya SEBAGIAN objek yang dimanfaatkan (mis. satu ruang dari satu
    # gedung) — boleh berdampingan dengan perjanjian lain atas aset yang sama.
    objek_sebagian: bool = False
    dasar_fasilitas: str = "tanpa_fasilitas"
    nomor_penetapan_fasilitas: str = ""
    pelaksana_fasilitas: str = ""  # BUMN penugasan (mis. PT PII utk IKN)
    keterangan: str = ""

    @field_validator("nilai", "kontribusi_tahunan")
    @classmethod
    def _terhingga(cls, v: float) -> float:
        # Token JSON Infinity/NaN LOLOS ge=0 (inf >= 0 True; audit P4 #2) lalu
        # membuat GET /pemanfaatan 500 permanen (json.dumps allow_nan=False).
        if not math.isfinite(v):
            raise ValueError("nilai harus angka terhingga")
        return v


class KontribusiIn(BaseModel):
    tahun: str = Field(min_length=4, max_length=4)
    ntpn: str = Field(min_length=1)
    tanggal: str = ""             # tanggal setor (default hari ini)
    jumlah: float = Field(default=0, ge=0)  # 0 = pakai nilai kontribusi_tahunan

    @field_validator("jumlah")
    @classmethod
    def _terhingga(cls, v: float) -> float:
        if not math.isfinite(v):
            raise ValueError("jumlah harus angka terhingga")
        return v


class UsulanPemanfaatanIn(BaseModel):
    jenis: str = "baru"           # baru | perpanjangan
    pemanfaatan_id: str = ""      # wajib untuk perpanjangan (perjanjian induk)
    asset_id: str = ""            # opsional: tautan objek BMN (jenis baru)
    bentuk: str = ""              # wajib untuk baru; perpanjangan ikut induk
    mitra: str = ""
    jenis_mitra: str = ""
    mitra_instansi_id: str = ""   # PGW-11, opsional
    mulai: str = ""
    berakhir: str = ""            # perpanjangan: tanggal berakhir BARU
    nilai: float = Field(default=0, ge=0)
    kontribusi_tahunan: float = Field(default=0, ge=0)
    objek_sebagian: bool = False
    keterangan: str = ""

    @field_validator("nilai", "kontribusi_tahunan")
    @classmethod
    def _terhingga(cls, v: float) -> float:
        if not math.isfinite(v):
            raise ValueError("nilai harus angka terhingga")
        return v


class TransisiUsulanPemanfaatanIn(BaseModel):
    status: str
    nomor_dokumen: str = ""
    tanggal_dokumen: str = ""
    catatan: str = ""


_FIELD_TAUTAN_MITRA = ("mitra_instansi_id", "mitra_kelompok", "mitra_tataran",
                       "mitra_jenis_instansi")


async def _tautan_mitra(data: dict, lama: dict | None = None) -> tuple:
    """(field tautan, peringatan lunak) untuk mitra yang ditautkan ke
    direktori instansi luar (PGW-11; pola di `tautan_instansi`). Skema yang
    tak lazim bagi jenis mitranya hanya PERINGATAN — keputusan sahnya tetap
    pada persetujuan Pengelola Barang."""
    import kebijakan_penerima as kp
    import tautan_instansi as ti
    fields, ins = await ti.tautkan(db, data, "mitra", "Mitra", lama)
    if not ins:
        return fields, []
    skema = kp.SKEMA_DARI_BENTUK.get(str(data.get("bentuk") or ""))
    peringatan = kp.periksa_skema(skema, ins.get("jenis"))
    peringatan += ti.peringatan_nonaktif(ins, "Mitra")
    return fields, peringatan


async def _gerbang_objek(data: dict, kecuali_id: str = "",
                         kecuali_usulan: str = "") -> None:
    """Gerbang objek BMN untuk perjanjian/usulan pemanfaatan baru.

    - Aset yang sudah dihapus dari pembukuan tidak dapat dimanfaatkan.
    - Satu aset tidak boleh terikat dua perjanjian yang periodenya beririsan,
      kecuali salah satunya hanya atas SEBAGIAN objek (`objek_sebagian`).
      Usulan baru yang masih berjalan atas aset & periode yang sama juga
      dihitung — dua usulan sewa untuk satu ruangan pada waktu yang sama
      akan berujung dua perjanjian yang bertabrakan.
    """
    aid = str(data.get("asset_id") or "").strip()
    if not aid:
        return
    a = await db.assets.find_one({"id": aid}, {"_id": 0, "dihapus": 1,
                                               "asset_code": 1, "NUP": 1})
    if a and a.get("dihapus"):
        raise HTTPException(status_code=400, detail=(
            f"Aset {a.get('asset_code')} NUP {a.get('NUP')} sudah dihapus dari "
            f"pembukuan — tidak dapat dimanfaatkan"))
    proj = {"_id": 0, "id": 1, "asset_id": 1, "mulai": 1, "berakhir": 1,
            "objek_sebagian": 1, "mitra": 1, "bentuk": 1, "nomor_perjanjian": 1}
    pembanding = [p async for p in db.pemanfaatan.find({"asset_id": aid}, proj)]
    pembanding += [{**u, "id": f"usulan:{u['id']}", "_usulan": True}
                   async for u in db.pemanfaatan_usulan.find(
                       {"asset_id": aid, "jenis": "baru",
                        "status": {"$nin": sorted(STATUS_USULAN_TERMINAL)},
                        "id": {"$ne": kecuali_usulan}}, proj)]
    bentrok = cari_tumpang_tindih({**data, "id": kecuali_id}, pembanding)
    if bentrok:
        jenis = "usulan" if bentrok.get("_usulan") else "perjanjian"
        bentuk = BENTUK_PEMANFAATAN.get(bentrok.get("bentuk"), (bentrok.get("bentuk") or "",))[0]
        raise HTTPException(status_code=409, detail=(
            f"Aset sudah terikat {jenis} {bentuk} dengan {bentrok.get('mitra') or 'mitra lain'} "
            f"({bentrok.get('mulai')} s.d. {bentrok.get('berakhir')}) yang periodenya "
            f"beririsan. Bila yang dimanfaatkan hanya sebagian objek (mis. satu "
            f"ruang), centang 'Sebagian objek'."))


@pemanfaatan_router.get("/pemanfaatan/usulan")
async def daftar_usulan_pemanfaatan(_user: dict = Depends(require_user)):
    """Register usulan pemanfaatan & perpanjangan + peta transisi."""
    items = await (db.pemanfaatan_usulan
                   .find(scope_query_field_satker(_user), _PROJ)
                   .sort("created_at", -1).to_list(500))
    berjalan = sum(1 for u in items
                   if u.get("status") not in STATUS_USULAN_TERMINAL)
    return {"items": items,
            "label_status": STATUS_USULAN_PEMANFAATAN,
            "label_jenis": JENIS_USULAN_PEMANFAATAN,
            "transisi": {k: sorted(v)
                         for k, v in TRANSISI_USULAN_PEMANFAATAN.items()},
            "ringkasan": {"total": len(items), "berjalan": berjalan},
            "catatan": (
                "Keputusan pemanfaatan ada di Pengelola Barang (PMK 115/2020) "
                "— usulan merekam jejaknya: surat usulan KPB → persetujuan "
                "Pengelola → perjanjian. BGS/BSG tidak dapat diperpanjang; "
                "perpanjangan Pinjam Pakai diajukan ≥60 hari sebelum "
                "berakhir.")}


@pemanfaatan_router.post("/pemanfaatan/usulan")
async def buat_usulan_pemanfaatan(payload: UsulanPemanfaatanIn,
                                  user: dict = Depends(require_writer)):
    """Buka usulan pemanfaatan baru ATAU perpanjangan perjanjian."""
    data = payload.model_dump()
    jenis = str(data.get("jenis") or "").strip()
    if jenis not in JENIS_USULAN_PEMANFAATAN:
        pilihan = ", ".join(JENIS_USULAN_PEMANFAATAN)
        raise HTTPException(status_code=400,
                            detail=f"Jenis usulan tidak dikenal (pilihan: {pilihan})")
    today_iso = datetime.now(timezone.utc).date().isoformat()
    induk, objek = None, None
    if jenis == "perpanjangan":
        induk = await db.pemanfaatan.find_one(
            {"id": str(data.get("pemanfaatan_id") or "").strip()}, _PROJ)
        if not induk:
            raise HTTPException(status_code=404,
                                detail="Perjanjian induk tidak ditemukan")
        await pastikan_akses_dok_satker(user, induk)
        errors = validate_usulan_perpanjangan(data, induk, today_iso)
        if errors:
            raise HTTPException(status_code=400, detail="; ".join(errors))
        aktif = await db.pemanfaatan_usulan.find_one(
            {"pemanfaatan_id": induk["id"],
             "status": {"$nin": sorted(STATUS_USULAN_TERMINAL)}},
            {"_id": 0, "id": 1})
        if aktif:
            raise HTTPException(
                status_code=409,
                detail="Perjanjian ini sudah punya usulan perpanjangan yang "
                       "sedang berjalan")
    else:
        errors = validate_pemanfaatan(data)
        if errors:
            raise HTTPException(status_code=400, detail="; ".join(errors))
        if data.get("asset_id"):
            objek = await db.assets.find_one(
                {"id": data["asset_id"]},
                {"_id": 0, "id": 1, "asset_code": 1, "NUP": 1,
                 "asset_name": 1, "activity_id": 1})
            if not objek:
                raise HTTPException(status_code=404,
                                    detail="Aset tidak ditemukan")
            from shared_utils import pastikan_akses_aset
            await pastikan_akses_aset(user, objek)
        await _gerbang_objek(data)
    if induk:   # perpanjangan mewarisi tautan perjanjian induknya
        tautan_mitra = {k: str(induk.get(k) or "") for k in _FIELD_TAUTAN_MITRA}
        peringatan_kebijakan = []
    else:
        tautan_mitra, peringatan_kebijakan = await _tautan_mitra(data)
    now = datetime.now(timezone.utc).isoformat()
    record = {
        "id": str(uuid.uuid4()),
        "jenis": jenis,
        "pemanfaatan_id": induk["id"] if induk else "",
        "kode_satker": (str(induk.get("kode_satker") or "") if induk
                        else kode_satker_user(user)),
        "asset_id": (induk.get("asset_id") if induk
                     else (objek["id"] if objek else "")) or "",
        "asset_code": (induk.get("asset_code") if induk
                       else (objek.get("asset_code") if objek else "")) or "",
        "NUP": (induk.get("NUP") if induk
                else (objek.get("NUP") if objek else "")) or "",
        "asset_name": (induk.get("asset_name") if induk
                       else (objek.get("asset_name") if objek else "")) or "",
        "bentuk": induk["bentuk"] if induk else data["bentuk"],
        "mitra": (str(induk.get("mitra") or "") if induk
                  else str(data.get("mitra") or "")).strip(),
        "jenis_mitra": (str(induk.get("jenis_mitra") or "") if induk
                        else str(data.get("jenis_mitra") or "")).strip(),
        **tautan_mitra,
        "mulai": (str(induk.get("mulai") or "") if induk
                  else str(data.get("mulai") or "")).strip()[:10],
        # perpanjangan: `berakhir` = tanggal berakhir BARU yang diusulkan;
        # tanggal lama disimpan terpisah agar efeknya bisa diaudit.
        "berakhir": str(data.get("berakhir") or "").strip()[:10],
        "berakhir_lama": (str(induk.get("berakhir") or "").strip()[:10]
                          if induk else ""),
        "nilai": float(data.get("nilai") or 0),
        "kontribusi_tahunan": (float(data.get("kontribusi_tahunan") or 0)
                               or (float(induk.get("kontribusi_tahunan") or 0)
                                   if induk else 0)),
        "objek_sebagian": (bool(induk.get("objek_sebagian")) if induk
                           else bool(data.get("objek_sebagian"))),
        "status": "draf",
        "nomor_usulan": "", "tanggal_usulan": "",
        "nomor_persetujuan": "", "tanggal_persetujuan": "",
        "nomor_perjanjian": "", "tanggal_perjanjian": "",
        "keterangan": str(data.get("keterangan") or "").strip(),
        "riwayat": [{"status": "draf", "tanggal": now,
                     "oleh": user.get("username"), "catatan": ""}],
        "created_by": user.get("username"),
        "created_at": now,
        "updated_at": now,
    }
    await db.pemanfaatan_usulan.insert_one({**record})
    await log_audit("pemanfaatan_usulan_buat", "", record["id"],
                    username=user.get("username", "system"),
                    detail=(f"Usulan {JENIS_USULAN_PEMANFAATAN[jenis]} "
                            f"{record['bentuk']} — mitra {record['mitra']}"),
                    kode_satker=record["kode_satker"])
    return {**record, "peringatan_kebijakan": peringatan_kebijakan}


@pemanfaatan_router.post("/pemanfaatan/usulan/{usulan_id}/status")
async def transisi_usulan_pemanfaatan(usulan_id: str,
                                      payload: TransisiUsulanPemanfaatanIn,
                                      admin: dict = Depends(require_admin)):
    """Pindahkan status usulan; status `perjanjian` BEREFEK data:
    jenis baru → lahir dokumen register perjanjian; jenis perpanjangan →
    tanggal berakhir perjanjian induk maju + riwayat perpanjangan."""
    u = await db.pemanfaatan_usulan.find_one({"id": usulan_id}, _PROJ)
    if not u:
        raise HTTPException(status_code=404,
                            detail="Usulan tidak ditemukan")
    await pastikan_akses_dok_satker(admin, u)
    errors = validate_transisi_usulan_pemanfaatan(
        u["status"], payload.status, payload.model_dump())
    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))
    # Efek perjanjian butuh induk hidup — pastikan SEBELUM status diklaim
    # supaya usulan tidak terjebak berstatus perjanjian tanpa efek.
    induk = None
    if payload.status == "perjanjian" and u.get("jenis") != "perpanjangan":
        # Objek bisa berubah sejak usulan dibuat (dihapus, atau perjanjian
        # lain telanjur dicatat) — periksa ulang SEBELUM status diklaim.
        await _gerbang_objek(u, kecuali_usulan=usulan_id)
    if payload.status == "perjanjian" and u.get("jenis") == "perpanjangan":
        induk = await db.pemanfaatan.find_one(
            {"id": u.get("pemanfaatan_id")}, _PROJ)
        if not induk:
            raise HTTPException(
                status_code=409,
                detail="Perjanjian induk sudah tidak ada — usulan "
                       "perpanjangan tidak bisa dieksekusi")
    now = datetime.now(timezone.utc).isoformat()
    update = {"status": payload.status, "updated_at": now}
    dok = DOK_USULAN_PEMANFAATAN.get(payload.status)
    if dok:
        update[dok[0]] = payload.nomor_dokumen.strip()
        update[dok[1]] = str(payload.tanggal_dokumen or "").strip()[:10]
    res = await db.pemanfaatan_usulan.find_one_and_update(
        # Anti-balapan: status lama diikutkan di filter.
        {"id": usulan_id, "status": u["status"]},
        {"$set": update,
         "$push": {"riwayat": {"status": payload.status, "tanggal": now,
                               "oleh": admin.get("username"),
                               "catatan": str(payload.catatan or "").strip()}}},
        projection=_PROJ, return_document=True)
    if res is None:
        raise HTTPException(status_code=409,
                            detail="Status usulan berubah oleh proses lain — muat ulang")
    if payload.status == "perjanjian":
        if u.get("jenis") == "perpanjangan":
            await db.pemanfaatan.find_one_and_update(
                {"id": induk["id"]},
                {"$set": {"berakhir": res.get("berakhir"),
                          "nomor_persetujuan": res.get("nomor_persetujuan")
                          or induk.get("nomor_persetujuan"),
                          "nomor_perjanjian": res.get("nomor_perjanjian")
                          or induk.get("nomor_perjanjian"),
                          "updated_at": now},
                 "$push": {"perpanjangan": {
                     "usulan_id": res["id"],
                     "berakhir_lama": res.get("berakhir_lama"),
                     "berakhir_baru": res.get("berakhir"),
                     "nomor_persetujuan": res.get("nomor_persetujuan"),
                     "nomor_perjanjian": res.get("nomor_perjanjian"),
                     "tanggal": now, "oleh": admin.get("username")}}})
        else:
            perjanjian = {
                "id": str(uuid.uuid4()),
                "kode_satker": str(res.get("kode_satker") or ""),
                "asset_id": res.get("asset_id") or "",
                "asset_code": res.get("asset_code") or "",
                "NUP": res.get("NUP") or "",
                "asset_name": res.get("asset_name") or "",
                "bentuk": res.get("bentuk"),
                "mitra": res.get("mitra"),
                "jenis_mitra": res.get("jenis_mitra") or "",
                # Tautan direktori (PGW-11) ikut dari usulannya.
                **{k: str(res.get(k) or "") for k in _FIELD_TAUTAN_MITRA},
                "mulai": res.get("mulai"),
                "berakhir": res.get("berakhir"),
                "nilai": float(res.get("nilai") or 0),
                "nomor_persetujuan": res.get("nomor_persetujuan") or "",
                "nomor_perjanjian": res.get("nomor_perjanjian") or "",
                "ntpn": "",
                "kontribusi_tahunan": float(res.get("kontribusi_tahunan") or 0),
                "objek_sebagian": bool(res.get("objek_sebagian")),
                "dasar_fasilitas": "tanpa_fasilitas",
                "nomor_penetapan_fasilitas": "",
                "pelaksana_fasilitas": "",
                "kontribusi": [], "lampiran": [], "lampiran_wasdal": [],
                "keterangan": res.get("keterangan") or "",
                "usulan_id": res["id"],
                "created_by": admin.get("username"),
                "created_at": now, "updated_at": now,
            }
            await db.pemanfaatan.insert_one({**perjanjian})
            res = await db.pemanfaatan_usulan.find_one_and_update(
                {"id": usulan_id},
                {"$set": {"pemanfaatan_id": perjanjian["id"],
                          "updated_at": now}},
                projection=_PROJ, return_document=True) or res
    await log_audit("pemanfaatan_usulan_transisi", "", usulan_id,
                    username=admin.get("username", "system"),
                    detail=(f"{STATUS_USULAN_PEMANFAATAN.get(u['status'], u['status'])} → "
                            f"{STATUS_USULAN_PEMANFAATAN.get(payload.status, payload.status)}"
                            + (f" ({payload.nomor_dokumen})"
                               if payload.nomor_dokumen else "")),
                    kode_satker=str(u.get("kode_satker") or ""))
    return res


@pemanfaatan_router.get("/pemanfaatan/usulan/export")
async def export_usulan_pemanfaatan(_user: dict = Depends(require_user)):
    """Ekspor CSV register usulan pemanfaatan & perpanjangan."""
    import csv as csv_module
    import io

    buf = io.StringIO()
    w = csv_module.writer(buf)
    w.writerow(["jenis", "bentuk", "mitra", "kode_aset", "nup", "nama_aset",
                "mulai", "berakhir", "berakhir_lama", "status",
                "nomor_usulan", "nomor_persetujuan", "nomor_perjanjian",
                "nilai", "keterangan", "dibuat_oleh", "tanggal_buka"])
    async for u in db.pemanfaatan_usulan.find(
            scope_query_field_satker(_user), _PROJ).sort("created_at", -1):
        w.writerow([
            JENIS_USULAN_PEMANFAATAN.get(u.get("jenis"), u.get("jenis")),
            BENTUK_PEMANFAATAN.get(u.get("bentuk"), (u.get("bentuk"),))[0],
            u.get("mitra"), u.get("asset_code"), u.get("NUP"),
            u.get("asset_name"), u.get("mulai"), u.get("berakhir"),
            u.get("berakhir_lama"),
            STATUS_USULAN_PEMANFAATAN.get(u.get("status"), u.get("status")),
            u.get("nomor_usulan"), u.get("nomor_persetujuan"),
            u.get("nomor_perjanjian"), u.get("nilai", 0),
            u.get("keterangan"), u.get("created_by"),
            str(u.get("created_at") or "")[:10],
        ])
    return Response(content=buf.getvalue().encode("utf-8-sig"),
                    media_type="text/csv",
                    headers={"Content-Disposition":
                             'attachment; filename="register_usulan_pemanfaatan.csv"'})


@pemanfaatan_router.delete("/pemanfaatan/usulan/{usulan_id}")
async def hapus_usulan_pemanfaatan(usulan_id: str,
                                   admin: dict = Depends(require_admin)):
    """Hapus usulan — hanya status draf (belum jadi jejak proses)."""
    u = await db.pemanfaatan_usulan.find_one({"id": usulan_id}, _PROJ)
    if not u:
        raise HTTPException(status_code=404, detail="Usulan tidak ditemukan")
    await pastikan_akses_dok_satker(admin, u)
    if u.get("status") != "draf":
        raise HTTPException(
            status_code=400,
            detail="Hanya usulan berstatus Draf yang boleh dihapus — usulan "
                   "yang sudah diajukan adalah arsip proses")
    await db.pemanfaatan_usulan.delete_one({"id": usulan_id})
    await log_audit("pemanfaatan_usulan_hapus", "", usulan_id,
                    username=admin.get("username", "system"),
                    detail=f"Hapus usulan {u.get('bentuk')} — {u.get('mitra')}",
                    kode_satker=str(u.get("kode_satker") or ""))
    return {"message": "Usulan dihapus"}


@pemanfaatan_router.get("/pemanfaatan/bentuk")
async def daftar_bentuk(_user: dict = Depends(require_user)):
    """Daftar bentuk pemanfaatan + jangka maksimal untuk form."""
    return {"items": [
        {"key": k, "label": v[0], "maks_tahun": v[1], "dapat_perpanjang": v[2]}
        for k, v in BENTUK_PEMANFAATAN.items()
    ]}


@pemanfaatan_router.get("/pemanfaatan/kandidat-idle")
async def kandidat_idle_pemanfaatan(_user: dict = Depends(require_user)):
    """Integrasi Penggunaan → Pemanfaatan: aset BMN idle (PMK 120/2024) yang
    BELUM punya perjanjian pemanfaatan aktif = kandidat Sewa/Pinjam Pakai/KSP
    (PMK 115/2020). Aset menganggur ditawarkan untuk dimanfaatkan → potensi
    PNBP, bukan sekadar diserahkan ke Pengelola."""
    from shared_utils import scope_query_aset
    from penggunaan_utils import indikasi_idle

    # asset_id yang sudah terikat perjanjian pemanfaatan MASIH BERLAKU
    # (bukan berakhir/ditolak) — tak perlu ditawarkan lagi.
    # Status perjanjian TIDAK disimpan (diturunkan saat dibaca), jadi dulu
    # filter `status` selalu kosong dan aset yang perjanjiannya sudah berakhir
    # ikut tersembunyi selamanya. Kini diturunkan dari tanggal.
    today_iso = datetime.now(timezone.utc).date().isoformat()
    sudah = set()
    async for p in db.pemanfaatan.find(
            scope_query_field_satker(_user),
            {"_id": 0, "asset_id": 1, "berakhir": 1, "mulai": 1, "bentuk": 1,
             "nomor_persetujuan": 1, "nomor_perjanjian": 1, "ntpn": 1}):
        aid = str(p.get("asset_id") or "").strip()
        if aid and status_perjanjian(p, today_iso) != "berakhir":
            sudah.add(aid)

    proj = {"_id": 0, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
            "status": 1, "user": 1, "inventory_status": 1, "location": 1,
            "condition": 1, "purchase_price": 1, "category": 1}
    from shared_utils import filter_aset_perhitungan
    kandidat = []
    async for a in db.assets.find(
            await filter_aset_perhitungan(await scope_query_aset(_user, {})),
            proj):
        ya, alasan = indikasi_idle(a)
        if not ya or a.get("id") in sudah:
            continue
        kandidat.append({
            "asset_id": a["id"], "asset_code": a.get("asset_code"),
            "NUP": a.get("NUP"), "asset_name": a.get("asset_name"),
            "category": a.get("category"), "location": a.get("location"),
            "condition": a.get("condition"),
            "purchase_price": a.get("purchase_price"), "alasan": alasan})
    kandidat.sort(key=lambda x: (x["asset_name"] or "", x["asset_code"] or ""))
    return {"kandidat": kandidat, "jumlah": len(kandidat),
            "catatan": (
                "Aset terindikasi idle (Nonaktif/tanpa pengguna) yang belum "
                "terikat perjanjian pemanfaatan. PMK 120/2024 jo. 115/2020: "
                "BMN idle dapat dioptimalkan melalui pemanfaatan (Sewa/Pinjam "
                "Pakai/KSP) sebelum diserahkan ke Pengelola.")}


@pemanfaatan_router.get("/pemanfaatan/export")
async def export_pemanfaatan(_user: dict = Depends(require_user)):
    """Ekspor CSV seluruh register perjanjian pemanfaatan.

    Kolom register + status turunan + rekap kontribusi tercatat +
    jumlah lampiran — bahan olah lanjut/lampiran laporan (pola export
    persediaan; semua data nyata dari register).
    """
    import csv as csv_module
    import io

    today_iso = datetime.now(timezone.utc).date().isoformat()
    buf = io.StringIO()
    w = csv_module.writer(buf)
    w.writerow(["bentuk", "mitra", "jenis_mitra", "kode_aset", "nup",
                "nama_aset", "mulai", "berakhir", "status", "nilai",
                "kontribusi_tahunan", "kontribusi_tercatat_jumlah",
                "kontribusi_tercatat_total", "nomor_persetujuan",
                "nomor_perjanjian", "ntpn", "dasar_fasilitas",
                "nomor_penetapan_fasilitas", "jumlah_lampiran",
                "jumlah_lampiran_wasdal", "keterangan", "dibuat_oleh"])
    async for p in db.pemanfaatan.find(scope_query_field_satker(_user), {"_id": 0}).sort("berakhir", 1):
        kontribusi = p.get("kontribusi") or []
        status = status_perjanjian(p, today_iso)
        w.writerow([
            BENTUK_PEMANFAATAN.get(p.get("bentuk"), (p.get("bentuk"),))[0],
            p.get("mitra"), p.get("jenis_mitra"),
            p.get("asset_code"), p.get("NUP"), p.get("asset_name"),
            p.get("mulai"), p.get("berakhir"),
            LABEL_STATUS_PERJANJIAN.get(status, status),
            p.get("nilai", 0), p.get("kontribusi_tahunan", 0),
            len(kontribusi),
            sum(float(k.get("jumlah") or 0) for k in kontribusi),
            p.get("nomor_persetujuan"), p.get("nomor_perjanjian"),
            p.get("ntpn"),
            DASAR_FASILITAS.get(p.get("dasar_fasilitas") or "tanpa_fasilitas",
                                p.get("dasar_fasilitas")),
            p.get("nomor_penetapan_fasilitas"),
            len(p.get("lampiran") or []),
            len(p.get("lampiran_wasdal") or []),
            p.get("keterangan"), p.get("created_by"),
        ])
    return Response(content=buf.getvalue().encode("utf-8-sig"), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="register_pemanfaatan.csv"'})


@pemanfaatan_router.get("/pemanfaatan")
async def list_pemanfaatan(_user: dict = Depends(require_user)):
    """Register perjanjian + status turunan + ringkasan."""
    today_iso = datetime.now(timezone.utc).date().isoformat()
    items = [p async for p in db.pemanfaatan.find(scope_query_field_satker(_user), _PROJ)
             .sort("berakhir", 1).limit(500)]
    for p in items:
        p["status"] = status_perjanjian(p, today_iso)
        p["kekurangan"] = dokumen_kurang(p)
        p["peringatan_kontribusi"] = peringatan_kontribusi(p, today_iso)
    ringkasan = rekap_pemanfaatan(items, today_iso)
    return {"items": items, "ringkasan": ringkasan,
            "label_status": LABEL_STATUS_PERJANJIAN,
            "label_bentuk": {k: v[0] for k, v in BENTUK_PEMANFAATAN.items()},
            "label_dasar_fasilitas": DASAR_FASILITAS,
            "catatan": (
                "Register penatausahaan — persetujuan di Pengelola Barang; "
                "PNBP disetor mitra langsung ke Kas Negara (PMK 115/2020). "
                "Status Aktif menuntut nomor persetujuan + perjanjian "
                "(sewa: + NTPN).")}


@pemanfaatan_router.post("/pemanfaatan")
async def buat_pemanfaatan(payload: PemanfaatanIn, user: dict = Depends(require_writer_satker)):
    """Catat satu perjanjian pemanfaatan."""
    data = payload.model_dump()
    errors = validate_pemanfaatan(data) + validate_fasilitas(data)
    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))
    objek = None
    if data.get("asset_id"):
        objek = await db.assets.find_one(
            {"id": data["asset_id"]},
            {"_id": 0, "id": 1, "asset_code": 1, "NUP": 1, "asset_name": 1,
             "activity_id": 1})
        if not objek:
            raise HTTPException(status_code=404, detail="Aset tidak ditemukan")
        from shared_utils import pastikan_akses_aset
        await pastikan_akses_aset(user, objek)  # isolasi satker (REVIEW-9 R10)
        await _gerbang_objek(data)
    tautan_mitra, peringatan_kebijakan = await _tautan_mitra(data)
    now = datetime.now(timezone.utc).isoformat()
    record = {
        "id": str(uuid.uuid4()),
        "kode_satker": kode_satker_user(user),
        "asset_id": objek["id"] if objek else "",
        "asset_code": objek.get("asset_code") if objek else "",
        "NUP": objek.get("NUP") if objek else "",
        "asset_name": objek.get("asset_name") if objek else "",
        "bentuk": data["bentuk"],
        "mitra": data["mitra"].strip(),
        "jenis_mitra": str(data.get("jenis_mitra") or "").strip(),
        **tautan_mitra,
        "mulai": str(data["mulai"]).strip()[:10],
        "berakhir": str(data["berakhir"]).strip()[:10],
        "nilai": float(data.get("nilai") or 0),
        "nomor_persetujuan": str(data.get("nomor_persetujuan") or "").strip(),
        "nomor_perjanjian": str(data.get("nomor_perjanjian") or "").strip(),
        "ntpn": str(data.get("ntpn") or "").strip(),
        "kontribusi_tahunan": float(data.get("kontribusi_tahunan") or 0),
        "objek_sebagian": bool(data.get("objek_sebagian")),
        "dasar_fasilitas": str(data.get("dasar_fasilitas") or "tanpa_fasilitas").strip(),
        "nomor_penetapan_fasilitas": str(data.get("nomor_penetapan_fasilitas") or "").strip(),
        "pelaksana_fasilitas": str(data.get("pelaksana_fasilitas") or "").strip(),
        "kontribusi": [],
        "lampiran": [],
        "lampiran_wasdal": [],
        "keterangan": str(data.get("keterangan") or "").strip(),
        "created_by": user.get("username"),
        "created_at": now,
        "updated_at": now,
    }
    await db.pemanfaatan.insert_one({**record})
    await log_audit("pemanfaatan_buat", "", username=user.get("username", "system"),
                    detail=(f"Catat pemanfaatan {record['bentuk']} — mitra "
                            f"{record['mitra']}"),
                    kode_satker=record["kode_satker"])
    return {**record, "peringatan_kebijakan": peringatan_kebijakan}


@pemanfaatan_router.put("/pemanfaatan/{register_id}")
async def ubah_pemanfaatan(register_id: str, payload: PemanfaatanIn,
                           user: dict = Depends(require_writer)):
    """Perbarui perjanjian (melengkapi dokumen/nilai)."""
    existing = await db.pemanfaatan.find_one({"id": register_id}, _PROJ)
    if not existing:
        raise HTTPException(status_code=404, detail="Register tidak ditemukan")
    await pastikan_akses_dok_satker(user, existing)  # 403 bila milik satker lain
    data = payload.model_dump()
    errors = validate_pemanfaatan(data) + validate_fasilitas(data)
    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))
    galat_perpanjang = perpanjangan_lewat_ubah(existing, data)
    if galat_perpanjang:
        raise HTTPException(status_code=409, detail=galat_perpanjang)
    # Objek tetap (asset_id tidak diubah lewat suntingan); periode/sebagian
    # yang baru diperiksa terhadap perjanjian lain atas aset yang sama.
    await _gerbang_objek({**data, "asset_id": existing.get("asset_id")},
                         kecuali_id=register_id)
    tautan_mitra, peringatan_kebijakan = await _tautan_mitra(data, lama=existing)
    update = {k: (str(v).strip() if isinstance(v, str) else v)
              for k, v in data.items() if k != "asset_id"}
    update.update(tautan_mitra)
    update["mulai"] = update["mulai"][:10]
    update["berakhir"] = update["berakhir"][:10]
    update["nilai"] = float(data.get("nilai") or 0)
    update["kontribusi_tahunan"] = float(data.get("kontribusi_tahunan") or 0)
    update["updated_at"] = datetime.now(timezone.utc).isoformat()
    res = await db.pemanfaatan.find_one_and_update(
        {"id": register_id}, {"$set": update},
        projection=_PROJ, return_document=True)
    if not res:
        raise HTTPException(status_code=404, detail="Register tidak ditemukan")
    await log_audit("pemanfaatan_ubah", "", username=user.get("username", "system"),
                    detail=f"Ubah pemanfaatan — mitra {res.get('mitra')}",
                    kode_satker=str(res.get("kode_satker") or ""))
    return {**res, "peringatan_kebijakan": peringatan_kebijakan}


@pemanfaatan_router.post("/pemanfaatan/{register_id}/kontribusi")
async def catat_kontribusi(register_id: str, payload: KontribusiIn,
                           user: dict = Depends(require_writer)):
    """Catat pembayaran kontribusi tahunan satu tahun (NTPN wajib)."""
    p = await db.pemanfaatan.find_one({"id": register_id}, _PROJ)
    if not p:
        raise HTTPException(status_code=404, detail="Register tidak ditemukan")
    await pastikan_akses_dok_satker(user, p)  # 403 bila milik satker lain
    today_iso = datetime.now(timezone.utc).date().isoformat()
    data = payload.model_dump()
    errors = validate_kontribusi(data, p, today_iso) + validate_tahun_kontribusi(
        data.get("tahun"), p)
    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))
    entri = {
        "tahun": data["tahun"].strip(),
        "ntpn": data["ntpn"].strip(),
        "tanggal": (str(data.get("tanggal") or "").strip()[:10] or today_iso),
        "jumlah": float(data.get("jumlah") or 0)
                  or float(p.get("kontribusi_tahunan") or 0),
        "oleh": user.get("username"),
    }
    res = await db.pemanfaatan.find_one_and_update(
        {"id": register_id},
        {"$push": {"kontribusi": entri},
         "$set": {"updated_at": datetime.now(timezone.utc).isoformat()}},
        projection=_PROJ, return_document=True)
    await log_audit("pemanfaatan_kontribusi", "",
                    username=user.get("username", "system"),
                    detail=(f"Kontribusi tahun {entri['tahun']} NTPN "
                            f"{entri['ntpn']} — mitra {res.get('mitra')}"),
                    kode_satker=str(res.get("kode_satker") or ""))
    res["peringatan_kontribusi"] = peringatan_kontribusi(res, today_iso)
    return res


# Arsip lampiran per perjanjian (pustaka §6: dokumen persetujuan/
# perjanjian/bukti setor tercecer = temuan auditor). Pola sama dengan
# unggah BAST aset: GridFS + validasi tipe/ukuran.
_LAMPIRAN_MEDIA = {
    ".pdf": "application/pdf",
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".png": "image/png", ".webp": "image/webp",
}
_MAX_LAMPIRAN_BYTES = 10 * 1024 * 1024
_MAX_LAMPIRAN = 10


def _lampiran_ext(filename: str) -> str:
    name = (filename or "").lower()
    for ext in _LAMPIRAN_MEDIA:
        if name.endswith(ext):
            return ext
    return ""


async def _terima_lampiran(register_id: str, file: UploadFile, user: dict,
                           field: str, kind: str) -> dict:
    """Validasi + simpan satu lampiran GridFS lalu $push ke array `field`."""
    p = await db.pemanfaatan.find_one(
        {"id": register_id}, {"_id": 0, "id": 1, field: 1, "kode_satker": 1})
    if not p:
        raise HTTPException(status_code=404, detail="Register tidak ditemukan")
    await pastikan_akses_dok_satker(user, p)
    if len(p.get(field) or []) >= _MAX_LAMPIRAN:
        raise HTTPException(status_code=400,
                            detail=f"Maksimal {_MAX_LAMPIRAN} lampiran per perjanjian")
    filename = (file.filename or "dokumen.pdf").strip() or "dokumen.pdf"
    ext = _lampiran_ext(filename)
    if not ext:
        raise HTTPException(status_code=400,
                            detail="Lampiran harus PDF atau gambar (JPG/PNG/WEBP)")
    file_bytes = await file.read()
    if not file_bytes:
        raise HTTPException(status_code=400, detail="File kosong")
    if len(file_bytes) > _MAX_LAMPIRAN_BYTES:
        raise HTTPException(status_code=400, detail="Ukuran lampiran maksimal 10MB")
    if ext == ".pdf" and not file_bytes[:5].startswith(b"%PDF"):
        raise HTTPException(status_code=400, detail="File bukan PDF yang valid")
    # Cek magic byte gambar (cegah spoofing tipe via ekstensi).
    from shared_utils import cek_magic_gambar
    if ext != ".pdf" and not cek_magic_gambar(file_bytes, ext):
        raise HTTPException(status_code=400,
                            detail=f"Isi berkas tidak cocok dengan ekstensi {ext}")

    # GERBANG KOMPRESI — satu aturan untuk satu aplikasi utuh. Lampiran modul
    # siklus dulu ditulis apa adanya, jadi PDF hasil pindai dan foto bukti
    # masuk GridFS tanpa pernah menyentuh rantai berjenjang.
    #
    # `content_type` DAN `filename` entri diambil dari metadata yang
    # DIKEMBALIKAN gerbang, bukan dari ekstensi: rantai gambar mengembalikan
    # JPEG walau masukannya PNG, dan entri yang tetap menyebut `.png` membuat
    # pengguna mengunduh berkas yang isinya tak sesuai namanya.
    from gerbang_media import tulis_media
    file_id, _meta = await tulis_media(
        file_bytes, nama=filename, content_type=_LAMPIRAN_MEDIA[ext],
        metadata={"kind": kind, "register_id": register_id})

    entri = {"file_id": file_id, "filename": _meta["filename"],
             "content_type": _meta["content_type"],
             "oleh": user.get("username"),
             "tanggal": datetime.now(timezone.utc).isoformat()}
    res = await db.pemanfaatan.find_one_and_update(
        {"id": register_id},
        {"$push": {field: entri},
         "$set": {"updated_at": entri["tanggal"]}},
        projection={"_id": 0, field: 1}, return_document=True)
    if not res:
        await delete_document_from_gridfs(str(file_id))
        raise HTTPException(status_code=404, detail="Register tidak ditemukan")
    return {"message": "Lampiran terunggah", field: res.get(field) or []}


async def _stream_lampiran(register_id: str, file_id: str, request: Request,
                           field: str, user: dict) -> Response:
    """Stream satu lampiran dari array `field` (ETag + 304)."""
    p = await db.pemanfaatan.find_one(
        scope_query_field_satker(
            user, {"id": register_id, f"{field}.file_id": file_id}),
        {"_id": 0, f"{field}.$": 1})
    if not p or not p.get(field):
        raise HTTPException(status_code=404, detail="Lampiran tidak ditemukan")
    meta = p[field][0]
    etag = f'"lampiran-{file_id}"'
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag})
    data = await get_document_from_gridfs(file_id)
    if data is None:
        raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")
    return Response(content=data,
                    media_type=meta.get("content_type") or "application/octet-stream",
                    headers={"ETag": etag, "Cache-Control": "private, max-age=86400",
                             "Content-Disposition": f'inline; filename="{meta.get("filename") or "dokumen"}"'})


async def _buang_lampiran(register_id: str, file_id: str, field: str,
                          user: dict) -> dict:
    """$pull satu entri dari array `field` + hapus berkas GridFS-nya."""
    res = await db.pemanfaatan.update_one(
        scope_query_field_satker(user, {"id": register_id}),
        {"$pull": {field: {"file_id": file_id}},
         "$set": {"updated_at": datetime.now(timezone.utc).isoformat()}})
    if res.matched_count == 0:
        raise HTTPException(status_code=404, detail="Register tidak ditemukan")
    if res.modified_count:
        await delete_document_from_gridfs(file_id)
    return {"ok": True, "file_id": file_id}


@pemanfaatan_router.post("/pemanfaatan/{register_id}/lampiran")
async def unggah_lampiran(register_id: str, file: UploadFile = File(...),
                          user: dict = Depends(require_writer)):
    """Unggah scan dokumen perjanjian (PDF/gambar, maks 10MB, 10 berkas)."""
    return await _terima_lampiran(register_id, file, user,
                                  "lampiran", "pemanfaatan")


@pemanfaatan_router.get("/pemanfaatan/{register_id}/lampiran/{file_id}")
async def unduh_lampiran(register_id: str, file_id: str, request: Request,
                         _user: dict = Depends(require_user_or_query_token)):
    """Stream lampiran (dipakai window.open → menerima header ATAU ?token)."""
    return await _stream_lampiran(register_id, file_id, request, "lampiran",
                                  _user)


@pemanfaatan_router.delete("/pemanfaatan/{register_id}/lampiran/{file_id}")
async def hapus_lampiran(register_id: str, file_id: str,
                         _admin: dict = Depends(require_admin)):
    """Hapus lampiran salah unggah (khusus admin)."""
    return await _buang_lampiran(register_id, file_id, "lampiran", _admin)


# Lampiran wasdal per perjanjian (pustaka §8: pemanfaatan adalah salah satu
# dari 5 objek pemantauan KPB — laporan monitoring/BA peninjauan lapangan
# diarsipkan TERPISAH dari dokumen perjanjian agar jejak wasdal jelas).

@pemanfaatan_router.post("/pemanfaatan/{register_id}/wasdal")
async def unggah_lampiran_wasdal(register_id: str, file: UploadFile = File(...),
                                 user: dict = Depends(require_writer)):
    """Unggah laporan wasdal/BA peninjauan per perjanjian (PDF/gambar)."""
    return await _terima_lampiran(register_id, file, user,
                                  "lampiran_wasdal", "pemanfaatan_wasdal")


@pemanfaatan_router.get("/pemanfaatan/{register_id}/wasdal/{file_id}")
async def unduh_lampiran_wasdal(register_id: str, file_id: str, request: Request,
                                _user: dict = Depends(require_user_or_query_token)):
    """Stream lampiran wasdal (window.open → header ATAU ?token)."""
    return await _stream_lampiran(register_id, file_id, request,
                                  "lampiran_wasdal", _user)


@pemanfaatan_router.delete("/pemanfaatan/{register_id}/wasdal/{file_id}")
async def hapus_lampiran_wasdal(register_id: str, file_id: str,
                                _admin: dict = Depends(require_admin)):
    """Hapus lampiran wasdal salah unggah (khusus admin)."""
    return await _buang_lampiran(register_id, file_id, "lampiran_wasdal", _admin)


@pemanfaatan_router.delete("/pemanfaatan/{register_id}")
async def hapus_pemanfaatan(register_id: str, _admin: dict = Depends(require_admin)):
    """Hapus register salah input (khusus admin) + berkas lampirannya."""
    from shared_utils import scope_query_field_satker
    p = await db.pemanfaatan.find_one(
        scope_query_field_satker(_admin, {"id": register_id}),
        {"_id": 0, "lampiran": 1, "lampiran_wasdal": 1})
    res = await db.pemanfaatan.delete_one(
        scope_query_field_satker(_admin, {"id": register_id}))
    if res.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Register tidak ditemukan")
    semua = ((p or {}).get("lampiran") or []) + ((p or {}).get("lampiran_wasdal") or [])
    for lamp in semua:
        if lamp.get("file_id"):
            await delete_document_from_gridfs(lamp["file_id"])
    await log_audit("pemanfaatan_hapus", "",
                    username=_admin.get("username", "system"),
                    detail=f"Hapus register pemanfaatan {register_id}",
                    kode_satker=kode_satker_user(_admin))
    return {"ok": True, "id": register_id}
