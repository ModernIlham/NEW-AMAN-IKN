"""WebSocket routes for real-time notifications and sync.

Cross-worker fanout via event_bus (capped collection + tailable cursor) so that
multiple uvicorn workers / pods share notifications without Redis."""
import json
import time
import asyncio
import logging
from typing import Dict, Optional
from datetime import datetime, timezone
from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
import jwt
from cachetools import TTLCache

import event_bus
from db import db
from auth_utils import JWT_SECRET, JWT_ALGORITHM, pastikan_akun_dapat_masuk

logger = logging.getLogger(__name__)
ws_router = APIRouter()

# Presence snapshots from remote workers expire after this many seconds — a
# crashed/restarted worker stops publishing and its users drop off naturally.
PRESENCE_SNAPSHOT_TTL = 60
# How often each worker re-publishes its local presence (convergence after
# restarts/reconnects; must be < PRESENCE_SNAPSHOT_TTL).
PRESENCE_SNAPSHOT_INTERVAL = 30

# App-specific WebSocket close code for missing/invalid/expired token
# (4000-4999 is the range reserved for applications by RFC 6455).
WS_CLOSE_UNAUTHORIZED = 4401


class ConnectionManager:
    """Manages WebSocket connections per activity (in-memory, per worker process)."""

    def __init__(self):
        # { activity_id: { ws: { "user_id": str, "user_name": str } } }
        self.active: Dict[str, Dict[WebSocket, dict]] = {}
        # Latest presence snapshot per REMOTE worker:
        # { activity_id: { worker_id: { "users": [...], "received_at": float } } }
        self.remote_presence: Dict[str, Dict[str, dict]] = {}

    async def connect(self, ws: WebSocket, activity_id: str, user_id: str, user_name: str):
        await ws.accept()
        if activity_id not in self.active:
            self.active[activity_id] = {}
        self.active[activity_id][ws] = {"user_id": user_id, "user_name": user_name}
        # Broadcast online users (locally — presence is per-process; multi-worker
        # presence aggregation is handled via snapshot events on the bus)
        await self.broadcast_online_users(activity_id)
        # Share this worker's full local presence with other workers
        await self.publish_presence_snapshot(activity_id)

    async def disconnect(self, ws: WebSocket, activity_id: str):
        info = None
        if activity_id in self.active:
            info = self.active[activity_id].pop(ws, None)
            if not self.active[activity_id]:
                del self.active[activity_id]
        if info:
            # Publish the updated (possibly empty) local snapshot so other
            # workers drop this user unless they still see it elsewhere
            await self.publish_presence_snapshot(activity_id)

    def get_local_users(self, activity_id: str):
        """Users connected to THIS worker only (deduped by user_id)."""
        if activity_id not in self.active:
            return []
        seen = set()
        users = []
        for info in list(self.active[activity_id].values()):
            uid = info["user_id"]
            if uid not in seen:
                seen.add(uid)
                users.append({"user_id": uid, "user_name": info["user_name"]})
        return users

    def get_online_users(self, activity_id: str):
        """Union of local users + live presence snapshots from remote workers,
        deduped by user_id. Stale snapshots (> TTL) are pruned at read time."""
        users = self.get_local_users(activity_id)
        seen = {u["user_id"] for u in users}
        now = time.time()
        snaps = self.remote_presence.get(activity_id, {})
        for wid in list(snaps.keys()):
            snap = snaps[wid]
            if now - snap.get("received_at", 0) > PRESENCE_SNAPSHOT_TTL:
                del snaps[wid]
                continue
            for u in snap.get("users", []):
                uid = u.get("user_id")
                if uid and uid not in seen:
                    seen.add(uid)
                    users.append({"user_id": uid, "user_name": u.get("user_name", "")})
        if not snaps and activity_id in self.remote_presence:
            del self.remote_presence[activity_id]
        return users

    def update_remote_presence(self, activity_id: str, worker_id: Optional[str], users: list) -> bool:
        """Store the latest snapshot from a remote worker. Returns True when the
        worker was not known for this activity (first contact — caller may want
        to answer with its own snapshot so both sides converge quickly)."""
        if not worker_id or worker_id == event_bus.WORKER_ID:
            return False
        snaps = self.remote_presence.setdefault(activity_id, {})
        is_new = worker_id not in snaps
        if users:
            snaps[worker_id] = {"users": users, "received_at": time.time()}
        else:
            snaps.pop(worker_id, None)
        if not snaps:
            self.remote_presence.pop(activity_id, None)
        return is_new

    async def publish_presence_snapshot(self, activity_id: str):
        """Publish this worker's FULL local presence for an activity (not the
        union — remote users must never be echoed back onto the bus)."""
        await event_bus.publish(db, activity_id, {
            "type": "__presence_snapshot__",
            "worker": event_bus.WORKER_ID,
            "users": self.get_local_users(activity_id),
            "snapshot_ts": datetime.now(timezone.utc).isoformat(),
        })

    async def broadcast_online_users(self, activity_id: str):
        users = self.get_online_users(activity_id)
        await self.broadcast_local(activity_id, {
            "type": "online_users",
            "users": users,
            "count": len(users)
        })

    # Batas kirim per soket. 5 detik jauh di atas latensi WS yang wajar (bahkan
    # pada EDGE), sehingga hampir mustahil memutus klien yang sebenarnya sehat —
    # tetapi cukup pendek untuk mencegah satu soket setengah-mati menahan
    # seluruh bus. Angkanya sengaja dijadikan konstanta agar bisa dibaca uji.
    BATAS_KIRIM_DETIK = 5

    async def broadcast_local(self, activity_id: str, message: dict, exclude_ws: WebSocket = None, exclude_user_id: str = None):
        """Broadcast to LOCAL WebSocket connections only (this worker).

        PARALEL + BERBATAS WAKTU (temuan C24). Sebelumnya loop ini `await
        ws.send_json(...)` satu per satu tanpa `wait_for`. Satu klien dengan
        koneksi SETENGAH MATI — ponsel lapangan di area sinyal buruk, yang
        soketnya belum terputus tetapi buffernya tak lagi terkuras — cukup untuk
        menggantung seluruh loop.

        Akibatnya berbeda tergantung pemanggilnya, dan keduanya buruk:
          • `_on_remote_event` dijalankan dari SATU loop tail `event_bus`. Loop
            itu berhenti mengonsumsi, sehingga SELURUH notifikasi lintas-worker
            tertahan di worker ini — bukan hanya untuk kegiatan yang bermasalah.
          • `notify_asset_change` di-await inline pada enam jalur tulis aset.
            Penyimpan lain di kegiatan yang sama ikut menunggu ponsel itu.

        Ini cacat, bukan risiko skala: satu klien lambat sudah cukup.

        Soket yang gagal/kehabisan waktu DITUTUP, bukan sekadar di-`pop`.
        Mengeluarkannya dari `self.active` saja meninggalkan koneksi hidup
        beserta buffernya yang penuh — memori tertahan dan klien tak pernah
        tahu ia harus menyambung ulang.
        """
        if activity_id not in self.active:
            return
        sasaran = [
            ws for ws, info in list(self.active[activity_id].items())
            if ws != exclude_ws
            and not (exclude_user_id and info.get("user_id") == exclude_user_id)
        ]
        if not sasaran:
            return

        async def _kirim(ws):
            await asyncio.wait_for(ws.send_json(message),
                                   timeout=self.BATAS_KIRIM_DETIK)

        hasil = await asyncio.gather(*(_kirim(ws) for ws in sasaran),
                                     return_exceptions=True)
        mati = [ws for ws, r in zip(sasaran, hasil) if isinstance(r, Exception)]

        # Penutupannya JUGA sejajar dan berbatas waktu. Versi pertama menutup
        # berurutan tanpa `wait_for`, dan itu memindahkan cacatnya, bukan
        # menutupnya: `WebSocket.close()` di uvicorn diteruskan ke protokol
        # `websockets`, yang MENUNGGU handshake penutupan lalu teardown TCP —
        # kelasnya sendiri mendokumentasikan "close() completes in at most
        # 4 * close_timeout for servers", dan uvicorn tak meneruskan
        # close_timeout sehingga berlaku default 10 detik.
        #
        # Yang menentukan: soket yang ditutup di sini persis soket yang
        # `send_json`-nya baru saja kehabisan waktu — artinya buffer
        # transportnya memang TIDAK terkuras, keadaan terburuk bagi penutupan
        # yang harus `drain()` lebih dulu. Diukur dengan soket tiruan: 3 soket
        # gantung-kirim + tutup 2 dtk membuat `broadcast_local` memakan 6,06
        # detik meski batas KIRIM-nya dihormati. Di produksi: 5 dtk lalu
        # 3 × (10–40 dtk), berlipat dengan jumlah soket mati.
        for ws in mati:
            if activity_id in self.active:
                self.active[activity_id].pop(ws, None)

        async def _tutup(ws):
            # `websockets` menyarankan tak membatalkan close(), dan di sini itu
            # aman: uvicorn sudah mengantre {'type':'websocket.disconnect'}
            # untuk aplikasi SEBELUM menunggu handshake, jadi handler soketnya
            # tetap keluar lewat WebSocketDisconnect dan `finally`-nya
            # membereskan heartbeat; transportnya ditutup di latar.
            try:
                await asyncio.wait_for(ws.close(code=1011),
                                       timeout=self.BATAS_KIRIM_DETIK)
            except Exception:
                pass   # sudah tertutup / transport hilang — tak perlu dibereskan

        if mati:
            await asyncio.gather(*(_tutup(ws) for ws in mati),
                                 return_exceptions=True)
        if mati:
            logger.info("broadcast_local: %d soket ditutup (gagal/timeout %ds)",
                        len(mati), self.BATAS_KIRIM_DETIK)


manager = ConnectionManager()

# Strong-ref ke task publish fire-and-forget: asyncio hanya pegang weak ref,
# task bisa di-GC sebelum insert_one selesai → notifikasi lintas-worker hilang
# (pola sama seperti exports.py:_EKSPOR_TASKS).
_BG_TASKS: set = set()


# Handler invoked by event_bus when a REMOTE worker publishes an event for some activity.
# Forward it to local WS clients (excluding the original sender by user_id).
async def _on_remote_event(activity_id: str, payload: dict):
    msg_type = payload.get("type", "")
    if msg_type == "resync_required" and activity_id == "*":
        # The bus carries no tenant data in a gap marker. Only authenticated
        # connections already admitted to these rooms receive invalidation.
        await asyncio.gather(*(manager.broadcast_local(room, payload)
                               for room in list(manager.active)))
        return
    if msg_type == "__presence_snapshot__":
        # Store the remote worker's snapshot and re-broadcast the union locally.
        first_contact = manager.update_remote_presence(
            activity_id, payload.get("worker"), payload.get("users") or []
        )
        # First contact with that worker for this activity: answer with our own
        # snapshot so it also learns OUR users immediately (instead of waiting
        # up to PRESENCE_SNAPSHOT_INTERVAL). Bounded: once both sides know each
        # other, no further answers are triggered.
        if first_contact and manager.get_local_users(activity_id):
            await manager.publish_presence_snapshot(activity_id)
        await manager.broadcast_online_users(activity_id)
        return
    if msg_type == "__presence_join__" or msg_type == "__presence_leave__":
        # Legacy presence events (older workers during rolling deploys) — we
        # can't attribute them to a worker snapshot, just refresh the local view
        await manager.broadcast_online_users(activity_id)
        return
    exclude_uid = payload.get("user_id") or None
    await manager.broadcast_local(activity_id, payload, exclude_user_id=exclude_uid)


def _decode_ws_token(token: str) -> Optional[dict]:
    """Validate the JWT from the WS query string. Returns the payload or None.

    Deliberately a light jwt.decode (same secret/algorithm as auth_utils) — no
    DB lookup, so a burst of reconnecting clients can't hammer MongoDB. Cek yang
    butuh DB (nonaktif akun + revokasi sesi_epoch) ada di _ws_user_allowed."""
    if not token:
        return None
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except jwt.InvalidTokenError:  # covers expired, malformed, bad signature
        return None
    # Tolak token ber-scope "media" (umur 30 hari, hanya untuk URL media) —
    # sama seperti _decode_bearer menolaknya di API biasa. Klien WS memakai
    # token sesi (bukan media), jadi ini menutup jendela penyalahgunaan token
    # media tanpa biaya DB. (AUTH-C2)
    if payload.get("scope") == "media":
        return None
    if not payload.get("user_id"):
        return None
    return payload


# Cache status user untuk gerbang WS (aktif + sesi_epoch), TTL pendek: burst
# reconnect tak menghantam Mongo tiap sambung, tapi pencabutan (nonaktifkan akun
# / reset password → sesi_epoch naik) tetap berlaku dalam hitungan detik untuk
# koneksi BARU. (AUTH-C2)
_WS_USER_TTL = 30
_ws_user_cache = TTLCache(maxsize=4000, ttl=_WS_USER_TTL)


async def _ws_user_allowed(user_id: str, tok_epoch) -> bool:
    """Gerbang WS pasca-decode (butuh DB, di-cache TTL pendek): user masih ada
    & aktif DAN token belum dicabut (sesi_epoch token >= milik user). Melengkapi
    _decode_ws_token yang sengaja tanpa DB. Menutup temuan AUTH-C2: tanpa ini,
    /ws/{activity_id} melewati cek is_active & revokasi sesi_epoch."""
    cached = _ws_user_cache.get(user_id)
    if cached is None:
        u = await db.users.find_one(
            {"id": user_id}, {"_id": 0, "is_active": 1, "sesi_epoch": 1})
        if not u:
            cached = {"exists": False, "is_active": False, "sesi_epoch": 0}
        else:
            try:
                ep = int(u.get("sesi_epoch") or 0)
            except (TypeError, ValueError):
                ep = 0  # nilai rusak (mis. restore lama) → jangan tolak/500
            cached = {"exists": True, "is_active": u.get("is_active", True), "sesi_epoch": ep}
        _ws_user_cache[user_id] = cached
    if not cached["exists"] or not cached["is_active"]:
        return False
    try:
        te = int(tok_epoch or 0)
    except (TypeError, ValueError):
        te = 0
    return te >= cached["sesi_epoch"]


async def _ws_satker_allowed(user_id: str, activity_id: str) -> bool:
    """True bila user boleh masuk room kegiatan ini (isolasi satker R9).

    Super-admin (kode_satker kosong) lintas-satker; kegiatan era lama tanpa
    kode_satker tetap terbuka — konsisten dengan `pastikan_akses_kegiatan`.
    Gagal-baca DB ditutup (fail-closed) agar tak jadi celah senyap.
    """
    try:
        u = await db.users.find_one(
            {"id": user_id}, {"_id": 0, "kode_satker": 1, "role": 1, "is_active": 1})
        if not u:
            return False
        pastikan_akun_dapat_masuk(u)
        kode = str(u.get("kode_satker") or "").strip()
        if not kode:
            return True
        act = await db.inventory_activities.find_one(
            {"id": activity_id}, {"_id": 0, "kode_satker": 1})
        milik = str((act or {}).get("kode_satker") or "").strip()
        return (not milik) or milik == kode
    except HTTPException:
        return False
    except Exception:
        logger.exception("WS satker check gagal")
        return False


@ws_router.websocket("/ws/{activity_id}")
async def websocket_endpoint(ws: WebSocket, activity_id: str):
    # Authenticate BEFORE registering the connection. Identity comes from the
    # token payload — client-supplied user_id/user_name query params are ignored.
    token_payload = _decode_ws_token(ws.query_params.get("token", ""))
    # Gerbang berlapis (AUTH-C2): decode+scope (tanpa DB) LALU status user
    # (aktif + revokasi sesi_epoch, ber-cache). Short-circuit `or` menjaga
    # _ws_user_allowed tak dipanggil bila token sudah invalid.
    if token_payload is None or not await _ws_user_allowed(
            token_payload["user_id"], token_payload.get("sesi_epoch")):
        # Accept-then-close so the browser actually receives our app close code
        # (rejecting the handshake would surface as an opaque 1006 instead).
        await ws.accept()
        await ws.close(code=WS_CLOSE_UNAUTHORIZED, reason="Token tidak valid, kedaluwarsa, atau sesi dicabut")
        logger.info(f"WS rejected (invalid/revoked/inactive token) for activity {activity_id}")
        return
    user_id = token_payload["user_id"]
    user_name = token_payload.get("username") or "Unknown"

    # ISOLASI SATKER (REVIEW-9 R9). Token TIDAK membawa kode_satker, jadi
    # ikatan satker dibaca dari dokumen user lalu dibandingkan dengan kegiatan
    # room ini. Tanpa gerbang ini, siapa pun yang tahu sebuah activity_id ikut
    # menerima siaran perubahan aset (id/kode/nama) + daftar user online satker
    # lain, dan bisa menyuntik event lock/unlock palsu ke sesi kolaborasi mereka.
    if not await _ws_satker_allowed(user_id, activity_id):
        await ws.accept()
        await ws.close(code=WS_CLOSE_UNAUTHORIZED,
                       reason="Kegiatan milik satker lain")
        logger.info(f"WS rejected (satker lain) user={user_id} activity={activity_id}")
        return

    await manager.connect(ws, activity_id, user_id, user_name)
    logger.info(f"WS connected: {user_name} to activity {activity_id} (worker {event_bus.WORKER_ID})")

    # Server-initiated heartbeat — keeps WS alive through proxies (Cloudflare, nginx)
    # that may close idle connections after 30-60s.
    async def server_heartbeat():
        try:
            while True:
                await asyncio.sleep(25)
                try:
                    await ws.send_json({"type": "server_ping", "ts": datetime.now(timezone.utc).isoformat()})
                except Exception:
                    return
        except asyncio.CancelledError:
            return

    hb_task = asyncio.create_task(server_heartbeat())

    try:
        while True:
            data = await ws.receive_text()
            try:
                msg = json.loads(data)
                msg_type = msg.get("type", "")

                if msg_type == "ping":
                    await ws.send_json({"type": "pong"})

                elif msg_type == "lock":
                    # Local broadcast + remote publish
                    payload = {
                        "type": "asset_locked",
                        "asset_id": msg.get("asset_id"),
                        "user_id": user_id,
                        "user_name": user_name,
                    }
                    await manager.broadcast_local(activity_id, payload, exclude_ws=ws)
                    await event_bus.publish(db, activity_id, payload)

                elif msg_type == "unlock":
                    payload = {
                        "type": "asset_unlocked",
                        "asset_id": msg.get("asset_id"),
                        "user_id": user_id,
                        "user_name": user_name,
                    }
                    await manager.broadcast_local(activity_id, payload, exclude_ws=ws)
                    await event_bus.publish(db, activity_id, payload)

            except json.JSONDecodeError:
                pass
    except WebSocketDisconnect:
        await manager.disconnect(ws, activity_id)
        logger.info(f"WS disconnected: {user_name} from activity {activity_id}")
        await manager.broadcast_online_users(activity_id)
    except Exception as e:
        await manager.disconnect(ws, activity_id)
        logger.error(f"WS error: {e}")
        await manager.broadcast_online_users(activity_id)
    finally:
        hb_task.cancel()
        try:
            await hb_task
        except asyncio.CancelledError:
            pass


async def notify_asset_change(activity_id: str, event_type: str, asset_data: dict, user_name: str, user_id: str = None):
    """Called from asset CRUD routes to broadcast changes. Excludes the sender by user_id.

    Fanout strategy: local WS broadcast (immediate, in-process) + event_bus publish
    (async, reaches other workers/pods via tailable cursor)."""
    payload = {
        "type": event_type,
        "asset": asset_data,
        "user_name": user_name,
        "user_id": user_id or "",
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
    await manager.broadcast_local(activity_id, payload, exclude_user_id=user_id)
    # Fire-and-forget remote publish — don't block the request on this
    # (strong-ref agar task tak di-GC sebelum publish selesai)
    _t = asyncio.create_task(event_bus.publish(db, activity_id, payload))
    _BG_TASKS.add(_t)
    _t.add_done_callback(_BG_TASKS.discard)


# Periodic presence re-publish: keeps remote snapshots fresh (they expire after
# PRESENCE_SNAPSHOT_TTL) and lets restarted/reconnected workers converge without
# waiting for the next join/leave.
_presence_task: Optional[asyncio.Task] = None


async def _presence_snapshot_loop():
    while True:
        await asyncio.sleep(PRESENCE_SNAPSHOT_INTERVAL)
        try:
            for activity_id in list(manager.active.keys()):
                await manager.publish_presence_snapshot(activity_id)
        except Exception as e:
            logger.warning(f"[presence] periodic snapshot failed: {e}")


# Helper to start the event bus tail loop (called from server.py startup)
async def start_event_bus():
    global _presence_task
    await event_bus.start(db, _on_remote_event)
    if _presence_task is None or _presence_task.done():
        _presence_task = asyncio.create_task(_presence_snapshot_loop())


async def stop_event_bus():
    global _presence_task
    if _presence_task:
        _presence_task.cancel()
        try:
            await _presence_task
        except asyncio.CancelledError:
            pass
        _presence_task = None
    await event_bus.stop()
