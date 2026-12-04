import { useState, useEffect } from "react";
import { toast } from "sonner";
import { checkReachable, REACHABILITY_RETRY_MS } from "../lib/connectivity";

const KONFIRMASI_ULANG_MS = 1500;

// Respons probe lama tidak boleh mengubah status setelah jaringan putus lagi.
export function useOfflineSync() {
  const [statusKoneksi, setStatusKoneksi] = useState(() => navigator.onLine ? "online" : "offline");
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    let generation = 0;
    let retryTimer;
    let lastReachable = navigator.onLine;
    const verify = async (session, konfirmasi = false) => {
      const reachable = await checkReachable();
      if (session !== generation) return;
      const online = reachable && navigator.onLine;
      if (!online && navigator.onLine && lastReachable && !konfirmasi) {
        setStatusKoneksi("menyambung");
        retryTimer = setTimeout(() => verify(session, true), KONFIRMASI_ULANG_MS);
        return;
      }
      setStatusKoneksi(online ? "online" : "offline");
      setIsOnline(online);
      if (online && !lastReachable) toast.success("Koneksi internet kembali pulih.");
      lastReachable = online;
      if (navigator.onLine) retryTimer = setTimeout(() => verify(session), REACHABILITY_RETRY_MS);
    };
    const handleOnline = () => {
      if (!navigator.onLine) return;
      clearTimeout(retryTimer);
      if (!lastReachable) setStatusKoneksi("menyambung");
      verify(++generation);
    };
    const periksaSaatTampil = () => { if (!document.hidden) handleOnline(); };
    const handleOffline = () => {
      ++generation;
      clearTimeout(retryTimer);
      lastReachable = false;
      setStatusKoneksi("offline");
      setIsOnline(false);
      toast.warning("Koneksi terputus. Mode offline aktif.");
    };
    handleOnline();
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    document.addEventListener("visibilitychange", periksaSaatTampil);
    return () => {
      ++generation;
      clearTimeout(retryTimer);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      document.removeEventListener("visibilitychange", periksaSaatTampil);
    };
  }, []);
  return { isOnline, statusKoneksi };
}
