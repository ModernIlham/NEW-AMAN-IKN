/**
 * useRowLocking - Manages asset row locking for concurrent editing.
 * Supports MULTIPLE concurrent locks so save-and-navigate flows work smoothly.
 * Each lock has its own heartbeat. Unlocking one lock doesn't affect others.
 */
import { useState, useEffect, useRef, useCallback } from "react";
import axios from "axios";
import { toast } from "sonner";
import { usePenjagaPermintaan } from "./usePenjagaPermintaan";
import { getSatkerAktif } from "@/lib/satkerAktif";

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

export function useRowLocking({ activityId, user, wsSend }) {
  const [rowLocks, setRowLocks] = useState({});
  const scope = JSON.stringify([activityId, user?.id, String(user?.kode_satker || "").trim() || getSatkerAktif()]);
  const penjaga = usePenjagaPermintaan(scope);
  const activeLocksRef = useRef(new Map());
  const [sessionId] = useState(() => {
    const baru = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      // A new tab can inherit sessionStorage from its opener. Reuse a key
      // only on a reload, so a reload can still renew its own existing lease.
      const reload = performance.getEntriesByType?.("navigation")[0]?.type === "reload";
      const sesi = (reload && sessionStorage.getItem("inv_session_id")) || baru;
      sessionStorage.setItem("inv_session_id", sesi);
      return sesi;
    } catch { return baru; }
  });

  const refreshLocks = useCallback(async () => {
    if (!activityId) return;
    const tiket = penjaga.mulaiBaca("locks", scope);
    if (!tiket) return;
    try {
      const res = await axios.get(`${API}/assets/locks`, { signal: tiket.signal, params: { activity_id: activityId } });
      if (!penjaga.berlaku(tiket)) return;
      const next = res.data.locks || {};
      setRowLocks(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
    } catch (error) {
      if (penjaga.berlaku(tiket) && process.env.NODE_ENV !== "production") {
        console.warn("[useRowLocking] Failed to fetch active locks:", error?.message);
      }
    } finally { penjaga.selesai(tiket); }
  }, [activityId, penjaga, scope]);
  useEffect(() => {
    setRowLocks({});
    refreshLocks();
    const interval = setInterval(refreshLocks, 30000);
    return () => clearInterval(interval);
  }, [refreshLocks]);

  const lockAsset = useCallback(async (assetId, { otomatis = false, signal } = {}) => {
    if (!navigator.onLine && !otomatis) return true;
    const headers = { "x-user-id": user?.id, "x-user-name": user?.name || user?.username, "x-session-id": sessionId };
    try {
      const res = await axios.post(`${API}/assets/lock`, { asset_id: assetId }, {
        headers, signal, timeout: 5000,
      });
      if (res.data.locked) {
        if (!activeLocksRef.current.has(assetId)) {
          let berjalan = false;
          const pemegang = { timer: null, async perpanjang() {
            if (berjalan || !navigator.onLine) return;
            berjalan = true;
            try {
              const hasil = await axios.post(`${API}/assets/heartbeat`, { asset_id: assetId }, { headers, timeout: 5000 });
              if (hasil.data?.renewed === false && activeLocksRef.current.get(assetId) === pemegang) {
                clearInterval(pemegang.timer);
                activeLocksRef.current.delete(assetId);
                refreshLocks();
              }
            } catch { /* Coba lagi saat koneksi pulih. */ }
            finally { berjalan = false; }
          } };
          pemegang.timer = setInterval(pemegang.perpanjang, 15000);
          activeLocksRef.current.set(assetId, pemegang);
          wsSend({ type: "lock", asset_id: assetId });
        }
        return true;
      }
      if (!otomatis) toast.error(`Aset sedang diedit oleh ${res.data.locked_by}`);
      return false;
    } catch (e) {
      if (otomatis) throw e;
      const status = e?.response?.status;
      if (status >= 400 && status < 500 && ![408, 429].includes(status)) {
        toast.error("Kunci edit tidak dapat diambil. Periksa sesi dan akses aset.");
        return false;
      }
      if (navigator.onLine) {
        toast.info("Kunci edit belum terkonfirmasi. Perubahan tetap disimpan di perangkat sebelum dikirim.", { id: "kunci-edit-menunggu" });
      }
      return true;
    }
  }, [user, wsSend, sessionId, refreshLocks]);

  useEffect(() => {
    const periksa = () => {
      if (!document.hidden) {
        for (const pemegang of activeLocksRef.current.values()) pemegang.perpanjang();
        refreshLocks();
      }
    };
    window.addEventListener("online", periksa);
    document.addEventListener("visibilitychange", periksa);
    return () => {
      window.removeEventListener("online", periksa);
      document.removeEventListener("visibilitychange", periksa);
    };
  }, [refreshLocks]);

  const unlockAsset = useCallback(async (assetId) => {
    // Clear ONLY this asset's heartbeat
    const pemegang = activeLocksRef.current.get(assetId);
    if (pemegang) {
      clearInterval(pemegang.timer);
      activeLocksRef.current.delete(assetId);
    }

    try {
      await axios.post(`${API}/assets/unlock`, { asset_id: assetId }, {
        headers: { "x-user-id": user?.id, "x-session-id": sessionId }
      });
      // Broadcast only AFTER the server confirmed the unlock — otherwise peers
      // see the row as free while the lock is still held server-side.
      wsSend({ type: "unlock", asset_id: assetId });
    } catch (e) {
      // Unlock best-effort — server TTL will auto-expire the lock anyway.
      if (process.env.NODE_ENV !== "production") {
        console.warn("[useRowLocking] Unlock request failed (TTL will clean up):", e?.message);
      }
    }
  }, [user, wsSend, sessionId]);

  // Cleanup ALL locks on unmount
  useEffect(() => {
    const activeLocks = activeLocksRef.current;
    return () => {
      for (const [assetId, pemegang] of activeLocks) {
        clearInterval(pemegang.timer);
        axios.post(`${API}/assets/unlock`, { asset_id: assetId }, {
          headers: { "x-user-id": user?.id, "x-session-id": sessionId }
        }).catch((e) => {
          if (process.env.NODE_ENV !== "production") {
            console.warn("[useRowLocking] Cleanup unlock failed on unmount:", e?.message);
          }
        });
      }
      activeLocks.clear();
    };
  }, [user, sessionId]);

  return { rowLocks, setRowLocks, sessionId, lockAsset, unlockAsset, refreshLocks };
}
