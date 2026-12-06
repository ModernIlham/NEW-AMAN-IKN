"""User management routes (admin functions)."""
import logging
from datetime import datetime, timezone
from fastapi import APIRouter, HTTPException, Depends

from db import db
from models import UserUpdate
from auth_utils import hash_password, is_super_admin, pastikan_kelola_akun, require_admin
from shared_utils import kode_satker_user, scope_query_field_satker

logger = logging.getLogger(__name__)
users_router = APIRouter()


def _keadaan_akun(user: dict) -> dict:
    # Tolak perubahan berdasarkan otorisasi yang sudah basi, misalnya dua
    # admin satker sedang mengikat atau mengubah pendaftar yang sama.
    return {k: user.get(k) for k in ("id", "kode_satker", "role", "is_active")}


async def _ubah_akun(user: dict, fields: dict) -> None:
    res = await db.users.update_one(_keadaan_akun(user), {"$set": fields})
    if not res.matched_count:
        raise HTTPException(status_code=409, detail="Akun berubah. Muat ulang daftar pengguna dan coba lagi.")

# ============================================================================
# USER MANAGEMENT (admin only)
# ============================================================================

@users_router.get("/users")
async def get_all_users(admin_id: str = "", _admin: dict = Depends(require_admin)):
    """Get all users (admin only — ditegakkan lewat JWT, bukan param).

    Temuan review keamanan: dulu cek admin hanya berjalan bila param `admin_id`
    dikirim, sehingga GET /users tanpa param bocor tanpa autentikasi. Param
    `admin_id` dipertahankan demi kompatibilitas pemanggil lama, tetapi
    otorisasi kini dari token (require_admin).
    """
    if admin_id:
        admin_user = await db.users.find_one({"id": admin_id})
        if not admin_user or admin_user.get("role") != "admin":
            raise HTTPException(status_code=403, detail="Hanya admin yang dapat mengakses daftar user")
    # Isolasi satker (REVIEW-9 R9): admin SATKER hanya melihat direktori
    # akun satkernya. Tanpa ini ia memetakan seluruh akun satker lain dan
    # memakainya sebagai sasaran endpoint tulis di bawah.
    _q = scope_query_field_satker(_admin)
    if not is_super_admin(_admin):
        # Akun PUSAT disembunyikan (REVIEW-9 R11). `scope_query_field_satker`
        # ikut mencocokkan kode_satker kosong — yang pada AKUN justru berarti
        # super-admin lintas-satker. Tanpa pengecualian ini, setiap admin
        # satker melihat username & email pemegang hak tertinggi: sasaran
        # empuk, padahal mengelolanya sudah 403 (pastikan_kelola_akun).
        # Akun BARU tanpa ikatan (role viewer) tetap tampil agar bisa
        # di-onboard.
        _q = {"$and": [_q, {"$or": [
            {"kode_satker": kode_satker_user(_admin)},
            {"kode_satker": {"$in": ["", None]}, "role": {"$ne": "admin"}, "is_active": False},
        ]}]}
    users = await db.users.find(_q, {"_id": 0, "password": 0}).to_list(100)
    now = datetime.now(timezone.utc)
    for u in users:
        if u.get("role") == "user":
            u["role"] = "operator"
        # Calculate online status (active within last 5 minutes)
        last_active = u.get("last_active", "")
        if last_active:
            try:
                la_dt = datetime.fromisoformat(last_active.replace("Z", "+00:00"))
                diff = (now - la_dt).total_seconds()
                u["is_online"] = diff < 300  # 5 minutes
            except (ValueError, TypeError):
                u["is_online"] = False
        else:
            u["is_online"] = False
    return users

@users_router.put("/users/{user_id}/toggle-active")
async def toggle_user_active(user_id: str, admin_id: str = "", _admin: dict = Depends(require_admin)):
    """Toggle user active status (admin only, cannot toggle self)"""
    # Guard "self" dari identitas TERAUTENTIKASI — bukan param opsional yang
    # bisa dikosongkan pemanggil (temuan audit keandalan Jul 2026).
    if _admin.get("id") == user_id:
        raise HTTPException(status_code=400, detail="Admin tidak dapat menonaktifkan dirinya sendiri")

    user = await db.users.find_one({"id": user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User tidak ditemukan")
    pastikan_kelola_akun(_admin, user)  # isolasi satker (REVIEW-9 R9)

    current_active = user.get("is_active", True)
    kode = kode_satker_user(user)
    fields = {"is_active": not current_active}
    if not current_active and not kode and user.get("role") != "admin":
        kode = kode_satker_user(_admin)
        if not kode:
            raise HTTPException(status_code=400, detail="Pilih satker untuk akun ini sebelum mengaktifkannya.")
        fields["kode_satker"] = kode
    await _ubah_akun(user, fields)
    return {"message": f"User {'dinonaktifkan' if current_active else 'diaktifkan'}",
            "is_active": not current_active, "kode_satker": kode}

@users_router.put("/users/{user_id}/change-password")
async def change_user_password(user_id: str, data: dict, _admin: dict = Depends(require_admin)):
    """Change user password"""
    new_password = data.get("new_password", "")
    if not new_password or len(new_password) < 8:
        raise HTTPException(status_code=400, detail="Password minimal 8 karakter")
    
    user = await db.users.find_one({"id": user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User tidak ditemukan")
    # Isolasi satker (REVIEW-9 R9): tanpa guard ini admin satker A mereset
    # password admin satker B lalu login sebagai dia — pengambilalihan penuh.
    pastikan_kelola_akun(_admin, user)

    hashed = hash_password(new_password)
    # Naikkan sesi_epoch (AUTH-C): admin mengganti password → sesi lama user
    # tersebut dicabut (token akses & media gugur), memaksa login ulang. Baca
    # epoch lalu $set (bukan $inc) agar nilai rusak (mis. string dari restore
    # lama) dinormalkan ke int — $inc pada tipe non-numerik melempar WriteError.
    try:
        epoch_baru = int(user.get("sesi_epoch") or 0) + 1
    except (TypeError, ValueError):
        epoch_baru = 1
    await _ubah_akun(user, {"password": hashed, "sesi_epoch": epoch_baru})
    return {"message": "Password berhasil diubah"}

@users_router.put("/users/{user_id}/update-name")
async def update_user_name(user_id: str, data: UserUpdate, admin_id: str = "", _admin: dict = Depends(require_admin)):
    """Update user name (admin only, or self)"""
    user = await db.users.find_one({"id": user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User tidak ditemukan")
    pastikan_kelola_akun(_admin, user)  # isolasi satker (REVIEW-9 R9)

    new_name = data.name.strip()
    if not new_name:
        raise HTTPException(status_code=400, detail="Nama tidak boleh kosong")
    
    await _ubah_akun(user, {"name": new_name})
    return {"message": "Nama berhasil diubah", "name": new_name}

@users_router.delete("/users/{user_id}")
async def delete_user(user_id: str, admin_id: str = "", _admin: dict = Depends(require_admin)):
    """Delete a user (admin only, cannot delete self)"""
    if _admin.get("id") == user_id:
        raise HTTPException(status_code=400, detail="Admin tidak dapat menghapus dirinya sendiri")

    user = await db.users.find_one({"id": user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User tidak ditemukan")
    pastikan_kelola_akun(_admin, user)  # isolasi satker (REVIEW-9 R9)

    res = await db.users.delete_one(_keadaan_akun(user))
    if not res.deleted_count:
        raise HTTPException(status_code=409, detail="Akun berubah. Muat ulang daftar pengguna dan coba lagi.")
    return {"message": "User berhasil dihapus"}

@users_router.put("/users/{user_id}/satker")
async def set_user_satker(user_id: str, data: dict, _admin: dict = Depends(require_admin)):
    """Ikat user ke satu satker (M-SATKER, multi-satker DB bersama).

    `kode_satker` terisi = user bekerja untuk satker itu (isolasi data
    ditegakkan bertahap di M-SCOPE); KOSONG = lintas-satker. Admin dengan
    kode_satker kosong berperan sebagai SUPER-ADMIN (melihat semua satker) —
    pola ini dipilih alih-alih role kelima agar tidak menyentuh seluruh
    permukaan role yang ada.

    BATAS WEWENANG (REVIEW-9 R9). Ikatan satker ADALAH batas isolasi itu
    sendiri, jadi hanya super-admin yang boleh menggesernya bebas. Admin
    satker dibatasi mengikat ke SATKERNYA SENDIRI (onboarding akun baru):
    tanpa batas ini ia cukup memanggil endpoint ini atas dirinya sendiri
    dengan kode_satker kosong untuk naik pangkat jadi super-admin — lolos ke
    backup/restore/reset SELURUH satker — atau menarik akun satker lain ke
    satkernya."""
    kode = str(data.get("kode_satker") or "").strip()
    user = await db.users.find_one(
        {"id": user_id}, {"_id": 0, "id": 1, "role": 1, "kode_satker": 1, "is_active": 1})
    if not user:
        raise HTTPException(status_code=404, detail="User tidak ditemukan")
    if not is_super_admin(_admin):
        pastikan_kelola_akun(_admin, user)
        if kode != kode_satker_user(_admin):
            raise HTTPException(
                status_code=403,
                detail=("Admin satker hanya dapat mengikat akun ke satkernya "
                        "sendiri — melepas ikatan (lintas-satker) khusus "
                        "super-admin pusat"))
    if not kode and user.get("role") != "admin":
        raise HTTPException(status_code=400, detail="Akun operator dan viewer wajib terikat satker.")
    if kode:
        from auth_utils import _satker_terdaftar
        ada = await _satker_terdaftar(kode, database=db)
        if not ada:
            raise HTTPException(
                status_code=400,
                detail=f"Satker {kode} belum terdaftar di Master Satker — daftarkan dulu")
    await _ubah_akun(user, {"kode_satker": kode})
    return {"message": ("User diikat ke satker " + kode) if kode
            else "User dilepas dari ikatan satker (lintas-satker)",
            "kode_satker": kode}


@users_router.put("/users/{user_id}/change-role")
async def change_user_role(user_id: str, data: dict, _admin: dict = Depends(require_admin)):
    """Change user role (admin only; tidak boleh menurunkan role diri sendiri)"""
    new_role = data.get("new_role") or data.get("role", "user")

    # Admin men-demote dirinya = satker bisa kehilangan admin terakhir.
    if _admin.get("id") == user_id and new_role != "admin":
        raise HTTPException(status_code=400,
                            detail="Admin tidak dapat menurunkan role dirinya sendiri")

    if new_role not in ["admin", "operator", "viewer"]:
        raise HTTPException(status_code=400, detail="Role harus admin, operator, atau viewer")
    
    user = await db.users.find_one({"id": user_id})
    if not user:
        raise HTTPException(status_code=404, detail="User tidak ditemukan")
    pastikan_kelola_akun(_admin, user)  # isolasi satker (REVIEW-9 R9)

    # ESKALASI (REVIEW-9 R10). `pastikan_kelola_akun` sengaja MENGIZINKAN akun
    # tanpa ikatan satker (pendaftar baru) supaya admin satker bisa meng-onboard.
    # Tanpa cek tambahan di sini, jalur itu menjadi tangga naik pangkat: admin
    # satker mempromosikan pendaftar TANPA ikatan menjadi role "admin" → akun
    # itu memenuhi definisi SUPER-ADMIN (admin + kode_satker kosong) → lolos ke
    # backup/restore/reset seluruh satker. Akun baru harus DIIKAT dulu.
    if (not is_super_admin(_admin) and new_role == "admin"
            and not kode_satker_user(user)):
        raise HTTPException(
            status_code=400,
            detail=("Ikat akun ini ke satker Anda dulu sebelum dijadikan admin "
                    "— admin tanpa ikatan satker berarti super-admin pusat"))
    if (new_role != "admin" and user.get("is_active", True)
            and not kode_satker_user(user)):
        raise HTTPException(status_code=400, detail="Ikat akun ini ke satker sebelum mengubah perannya.")

    await _ubah_akun(user, {"role": new_role})
    return {"message": f"Role user diubah menjadi {new_role}", "role": new_role}

