import axios from "axios";
import { formatNilaiAset } from "./grafik-aset";
import { toast } from "sonner";
import { clearSnapshot, getSnapshotAssets, getSnapshotPage, snapshotMeta, isSnapshotExpired } from "@/lib/offlineSnapshot";
import { statistikUntukKartu } from "@/lib/statistikAset";
import { HASIL_USANG } from "@/hooks/usePenjagaPermintaan";
import { rekonsiliasiDaftar } from "./rekonsiliasiBaris";
import { revisiAntreanSnapshot } from "./cacheQuerySnapshot";
import { JENIS, jenisGalat } from "./muatAndal";

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

// Jalur yang sama dipakai Dashboard dan uji urutan respons. Konteks adalah
// satu render; penjaga menolak seluruh hasilnya begitu lingkup berubah.
export function buatPemuatDaftarAset(konteks) {
  const {
    activity, ownerId, kodeSatker, mobilePageCache, pagedSnapshot = true, filters, isOnlineRef, getPendingItems, serverHasPendingRow,
    filterSnapshotRows, sortSnapshotRows, buildFilterParams,
    mobileLoading, mobileCurrentPage, mobileFirstPage, totalPages, pageSize,
    debouncedSearch, filterCategory, sortBy, penjaga, lingkupPermintaan,
    setAssets, setTotalItems, setTotalPages, setCurrentPage, setStats,
    setMobileAssets, setMobileCurrentPage, setMobileFirstPage, setMobileLoading,
    setOfflineLastSync, setOfflineServed, setLoadingMessage, sebelumGantiJendela,
    // Opsional: tanda "offline & kegiatan ini belum punya data tersimpan"
    // agar layar tidak menampilkan "Belum ada aset" yang menyesatkan.
    setOfflineTanpaData = () => {},
  } = konteks;
  const tanganiPenolakanAkses = error => {
    if (jenisGalat(error) !== JENIS.IZIN) return false;
    void clearSnapshot(activity?.id, ownerId);
    mobilePageCache?.replaceWindow([]);
    setAssets([]);
    setMobileAssets([]);
    setTotalItems(0);
    setTotalPages(1);
    setStats(statistikUntukKartu([]));
    setOfflineServed(false);
    const pesan = "Akses ke data kegiatan ini ditolak";
    setLoadingMessage(pesan);
    toast.error(pesan, { id: "akses-aset-ditolak" });
    return true;
  };
  const commitMobilePage = (page, rows, replace = false) => {
    if (!mobilePageCache) return false;
    sebelumGantiJendela?.();
    if (replace) mobilePageCache.replace(page, rows);
    else mobilePageCache.put(page, rows);
    const cached = mobilePageCache.rows();
    const pending = getPendingItems();
    const creates = pending.filter(it => !it.isEdit && it.payload?.activity_id === activity?.id)
      .map(it => ({ ...it.payload, id: it.tempId, thumbnail: it.payload.photo || null, created_at: it.queuedAt }))
      .filter(row => !cached.some(a => serverHasPendingRow(a, row)));
    setMobileAssets(prev => rekonsiliasiDaftar(prev, [...creates, ...cached], pending));
    const range = mobilePageCache.range();
    setMobileFirstPage(range.first); setMobileCurrentPage(range.last);
    return true;
  };
  // === DATA FETCHING ===
  // OFFLINE READ PATH: serve the list from the local snapshot (filter/sort/
  // paginate client-side). Mengembalikan baris/false/HASIL_USANG. TTL >7 hari
  // diperlakukan seperti tidak ada snapshot (pesan kedaluwarsa).
  const serveFromSnapshot = async (tiket, page, size, search, category, sort, appendMobile = false, prependMobile = false, preserveMobile = false) => {
    if (!penjaga.berlaku(tiket)) return HASIL_USANG;
    if (!activity?.id) return false;
    try {
      const snapshotPage = pagedSnapshot ? await getSnapshotPage(activity.id, {
        ownerId, kodeSatker, search, category, filters, sort, page, size,
        pendingRevision: revisiAntreanSnapshot(getPendingItems()), signal: tiket.signal,
      }) : null;
      if (!penjaga.berlaku(tiket)) return HASIL_USANG;
      const rows = pagedSnapshot ? snapshotPage?.items : await getSnapshotAssets(activity.id, ownerId);
      if (!penjaga.berlaku(tiket)) return HASIL_USANG;
      // Seluruh await SEBELUM commit layar: metadata lambat tidak boleh
      // meninggalkan daftar separuh baru dan banner dari permintaan lama.
      const meta = snapshotPage?.meta || await snapshotMeta(activity.id, ownerId);
      if (!penjaga.berlaku(tiket)) return HASIL_USANG;
      if (!rows) {
        if (isSnapshotExpired(meta)) {
          toast.error("Data offline kedaluwarsa, hubungkan internet untuk sinkron ulang", { id: "snapshot-expired", duration: 6000 });
        }
        return false;
      }
      const filtered = snapshotPage ? null : sortSnapshotRows(filterSnapshotRows(rows, { search, category, filters }), sort);
      const totalFiltered = snapshotPage ? snapshotPage.total : filtered.length;
      const totalPg = snapshotPage ? snapshotPage.totalPages : Math.max(1, Math.ceil(totalFiltered / size));
      const pg = snapshotPage ? snapshotPage.currentPage : Math.max(1, Math.min(page, totalPg));
      const pageItems = snapshotPage ? snapshotPage.items : filtered.slice((pg - 1) * size, pg * size);
      // Unsynced offline CREATEs live only in the save queue — merge them on
      // page 1 exactly like doFetch does after a live refetch.
      const pendingRows = pg === 1 ? getPendingItems()
        .filter(it => !it.isEdit && it.payload && it.payload.activity_id === activity?.id)
        .map(it => ({ ...it.payload, id: it.tempId, thumbnail: it.payload.photo || null, created_at: it.queuedAt || new Date().toISOString() }))
        .filter(row => !pageItems.some(a => serverHasPendingRow(a, row))) : [];
      const merged = pendingRows.length ? [...pendingRows, ...pageItems] : pageItems;
      // Statistik daring yang berangkat sebelum snapshot ini sudah usang.
      penjaga.batalkan("statistik");
      const pending = getPendingItems();
      setAssets(prev => rekonsiliasiDaftar(prev, merged, pending));
      setTotalItems(totalFiltered);
      setTotalPages(totalPg);
      setCurrentPage(pg);
      // Kartu ringkasan dihitung dari BARIS TERSARING yang sama dengan daftar
      // ini, bukan ditinggal memakai angka daring terakhir. Dihitung atas
      // `filtered` (bukan `merged`) supaya Total Aset selalu sama dengan
      // `totalFiltered` yang baru saja dipasang di atas.
      setStats(snapshotPage ? snapshotPage.stats : statistikUntukKartu(filtered));
      if (!preserveMobile && commitMobilePage(pg, pageItems, !prependMobile && !appendMobile)) {
        // Halaman absolut + eviction menjaga jendela tetap berbatas.
      } else if (prependMobile) {
        setMobileAssets(prev => [...pageItems, ...prev]);   // PREPEND (scroll-atas dua arah)
        setMobileFirstPage(pg);
      } else if (appendMobile && pg > 1) {
        setMobileAssets(prev => [...prev, ...pageItems]);
        setMobileCurrentPage(pg);
      } else if (!preserveMobile) {
        setMobileAssets(prev => rekonsiliasiDaftar(prev, merged, pending));
        setMobileCurrentPage(pg);
        setMobileFirstPage(pg);
      }
      setOfflineLastSync(meta?.lastSync || null);
      setOfflineServed(true);
      setOfflineTanpaData(false);
      setLoadingMessage(`Mode offline — menampilkan ${merged.length} dari ${totalFiltered} aset tersimpan`);
      // Kembalikan baris halaman ini (append: hanya slice baru) agar pemanggil
      // seperti loadMoreMobile bisa membuka aset pertama halaman berikutnya
      // (alur simpan-lanjut lintas halaman). Array truthy → pemeriksaan
      // `if (served)` di pemanggil lama tetap benar.
      return prependMobile ? pageItems : (appendMobile && pg > 1) ? pageItems : merged;
    } catch {
      return penjaga.berlaku(tiket) ? false : HASIL_USANG;
    }
  };

  const doFetch = async (page, size, search, category, sort, appendMobile = false, preserveMobile = false) => {
    const tiket = penjaga.mulaiBaca("daftar", lingkupPermintaan);
    if (!tiket) return HASIL_USANG;
    const jendela = !preserveMobile ? penjaga.mulai("jendela", lingkupPermintaan) : null;
    if (!preserveMobile) {
      penjaga.batalkan("mobile");
      setMobileLoading(null);
    }
    try {
      // Offline: don't wait for a network timeout — serve the snapshot directly.
      if (!isOnlineRef.current) {
        const served = await serveFromSnapshot(tiket, page, size, search, category, sort, appendMobile, false, preserveMobile);
        if (!penjaga.berlaku(tiket)) return HASIL_USANG;
        if (served) return served;
      }
      try {
        setLoadingMessage(`Memuat halaman ${page}...`);
        // Clamp memakai tiket dan preserveMobile yang SAMA; bukan rekursi
        // yang merebut prioritas dari permintaan pengguna yang lebih baru.
        let r;
        while (true) {
          const params = new URLSearchParams({ dengan_masa_manfaat: "true" });
          if (search) params.append("search", search);
          params.append("sort_by", sort || "newest");
          params.append("page", String(page));
          params.append("page_size", String(size));
          if (activity?.id) params.append("activity_id", activity.id);
          buildFilterParams(params);
          r = await axios.get(`${API}/assets?${params.toString()}`, { signal: tiket.signal });
          if (!penjaga.berlaku(tiket)) return HASIL_USANG;
          // Halaman di luar rentang (mis. baris terakhir baru dihapus) → mundur ke
          // halaman terakhir yang berisi data alih-alih menampilkan layar kosong.
          const totalPagesResp = r.data.total_pages || 1;
          if ((r.data.total || 0) > 0 && !(r.data.items || []).length && page > totalPagesResp) {
            page = totalPagesResp;
            continue;
          }
          break;
        }
        const newItems = r.data.items || [];
        // Keep unsynced CREATE rows visible: a refetch replaces the list, but
        // rows still waiting in the save queue don't exist on the server yet.
        const pendingRows = getPendingItems()
          .filter(it => !it.isEdit && it.payload && it.payload.activity_id === activity?.id)
          .map(it => ({ ...it.payload, id: it.tempId, thumbnail: it.payload.photo || null, created_at: it.queuedAt || new Date().toISOString() }))
          .filter(row => !newItems.some(a => serverHasPendingRow(a, row)));
        const merged = pendingRows.length ? [...pendingRows, ...newItems] : newItems;
        const pending = getPendingItems();
        setAssets(prev => rekonsiliasiDaftar(prev, merged, pending));
        setTotalItems(r.data.total || 0);
        setTotalPages(r.data.total_pages || 1);
        setCurrentPage(r.data.page || 1);
        if (!preserveMobile && commitMobilePage(r.data.page || page, newItems, !appendMobile)) {
          // Komit melalui cache jendela berbatas.
        } else if (appendMobile && page > 1) {
          setMobileAssets(prev => [...prev, ...newItems]);
        } else if (!preserveMobile) {
          // Jendela galeri = [P, P]: JANGAN reset ke 1. Bila pindah dari halaman
          // tabel (mis. hal. 5) lalu ke galeri, jendela mulai di 5 sehingga
          // scroll-atas dapat memuat 4,3,2,1 (dua arah) dan scroll-bawah 6,7…
          setMobileAssets(prev => rekonsiliasiDaftar(prev, merged, pending));
          setMobileCurrentPage(r.data.page || 1);
          setMobileFirstPage(r.data.page || 1);
        }
        // preserveMobile: sengaja TIDAK menyentuh mobileAssets/halaman galeri —
        // jendela infinite-scroll + posisi scroll HP tetap; baris yang baru
        // disimpan sudah diperbarui optimis + via onRowSynced.
        setOfflineServed(false); // live data on screen again
        setOfflineTanpaData(false);
        setLoadingMessage(`Berhasil memuat ${newItems.length} dari ${r.data.total || 0} aset`);
        // Kembalikan baris halaman ini agar pemanggil (goToPage → alur simpan-
        // lanjut lintas halaman mode list/tabel) bisa membuka aset pertamanya.
        return merged;
      } catch (error) {
        if (!penjaga.berlaku(tiket)) return HASIL_USANG;
        if (tanganiPenolakanAkses(error)) return null;
        // Network failed (offline / server unreachable) → fall back to snapshot
        const served = await serveFromSnapshot(tiket, page, size, search, category, sort, appendMobile, false, preserveMobile);
        if (!penjaga.berlaku(tiket)) return HASIL_USANG;
        if (served) return Array.isArray(served) ? served : null;
        if (!served) {
          const meta = await snapshotMeta(activity?.id, ownerId);
          if (!penjaga.berlaku(tiket)) return HASIL_USANG;
          if (isSnapshotExpired(meta)) {
            // serveFromSnapshot already toasted "Data offline kedaluwarsa…"
            setLoadingMessage("Data offline kedaluwarsa — hubungkan internet untuk sinkron ulang");
          } else if (!isOnlineRef.current || !navigator.onLine) {
            // Offline with no snapshot yet — actionable message, not a generic error
            toast.error("Anda sedang offline dan data kegiatan ini belum tersimpan di perangkat. Buka kegiatan ini sekali saat online (di HP data disiapkan otomatis; di komputer aktifkan Mode Inventarisasi).", { id: "offline-no-snapshot", duration: 7000 });
            setLoadingMessage("Mode offline — data tersimpan belum tersedia");
            setOfflineTanpaData(true);
          } else {
            toast.error("Gagal memuat data");
          }
        }
      }
    } finally { penjaga.selesai(tiket); penjaga.selesai(jendela); }
  };

  // Sesudah ubah massal, seluruh jendela yang sudah dimuat harus disegarkan.
  // preserveMobile hanya cocok untuk simpan tunggal yang sudah direkonsiliasi;
  // memakai refresh biasa menyusutkan 200 kartu menjadi satu halaman 50 kartu.
  // Jangan commit satu per satu atau fallback ke snapshot lama setelah tulis:
  // filter/sort berubah oleh massal harus tetap mengikuti hasil server terbaru.
  const doFetchJendela = async (page, size, search, category, sort, { latar = false } = {}) => {
    const tiket = penjaga.mulaiBaca("daftar", lingkupPermintaan);
    if (!tiket) return HASIL_USANG;
    const jendela = penjaga.mulai("jendela", lingkupPermintaan);
    penjaga.batalkan("mobile");
    setMobileLoading(null);
    try {
      if (!isOnlineRef.current) throw new Error("luring");
      const ambil = async pg => {
        if (!penjaga.berlaku(tiket)) return HASIL_USANG;
        const params = new URLSearchParams({ dengan_masa_manfaat: "true" });
        if (search) params.append("search", search);
        params.append("sort_by", sort || "newest");
        params.append("page", String(pg));
        params.append("page_size", String(size));
        if (activity?.id) params.append("activity_id", activity.id);
        buildFilterParams(params);
        const { data } = await axios.get(`${API}/assets?${params.toString()}`, { signal: tiket.signal });
        return penjaga.berlaku(tiket) ? data : HASIL_USANG;
      };
      let awal = await ambil(page);
      if (awal === HASIL_USANG) return HASIL_USANG;
      let pg = Math.max(1, Math.min(page, awal.total_pages || 1));
      if (pg !== page) {
        awal = await ambil(pg);
        if (awal === HASIL_USANG) return HASIL_USANG;
      }
      const totalPg = awal.total_pages || 1;
      const retained = mobilePageCache?.refreshRange(totalPg);
      const pertama = retained?.first || Math.max(1, Math.min(mobileFirstPage, totalPg));
      const terakhir = retained?.last || Math.max(pertama, Math.min(mobileCurrentPage, totalPg));
      const halaman = new Map([[pg, awal.items || []]]);
      const antre = [];
      for (let i = pertama; i <= terakhir; i++) if (i !== pg) antre.push(i);
      // Batas paralel mencegah ratusan request serentak pada daftar panjang.
      let indeks = 0;
      await Promise.all(Array.from({ length: Math.min(4, antre.length) }, async () => {
        while (indeks < antre.length && penjaga.berlaku(tiket)) {
          const nomor = antre[indeks++];
          const data = await ambil(nomor);
          if (data === HASIL_USANG) return;
          if ((data.total_pages || 1) !== totalPg || data.total !== awal.total) {
            throw new Error("hasil berubah selama pemuatan");
          }
          halaman.set(nomor, data.items || []);
        }
      }));
      if (!penjaga.berlaku(tiket)) return HASIL_USANG;
      const itemDesktop = halaman.get(pg) || [];
      const terlihat = new Map();
      for (let i = pertama; i <= terakhir; i++) {
        for (const row of halaman.get(i) || []) terlihat.set(row.id, row);
      }
      const itemMobile = [...terlihat.values()];
      const pending = getPendingItems();
      const tambahPending = rows => {
        const belum = pending.filter(it => !it.isEdit && it.payload && it.payload.activity_id === activity?.id)
          .map(it => ({ ...it.payload, id: it.tempId, thumbnail: it.payload.photo || null, created_at: it.queuedAt || new Date().toISOString() }))
          .filter(row => !rows.some(a => serverHasPendingRow(a, row)));
        return [...belum, ...rows];
      };
      const desktop = tambahPending(itemDesktop);
      const mobile = pertama === 1 ? tambahPending(itemMobile) : itemMobile;
      sebelumGantiJendela?.();
      setAssets(prev => rekonsiliasiDaftar(prev, desktop, pending));
      if (mobilePageCache) {
        mobilePageCache.replaceWindow([...halaman].filter(([p]) => p >= pertama && p <= terakhir));
        setMobileAssets(prev => rekonsiliasiDaftar(prev, tambahPending(mobilePageCache.rows()), pending));
      } else setMobileAssets(prev => rekonsiliasiDaftar(prev, mobile, pending));
      setCurrentPage(pg);
      const committedRange = mobilePageCache?.range() || { first: pertama, last: terakhir };
      setMobileFirstPage(committedRange.first);
      setMobileCurrentPage(committedRange.last);
      setTotalItems(awal.total || 0);
      setTotalPages(totalPg);
      setOfflineServed(false);
      setOfflineTanpaData(false);
      return desktop;
    } catch (error) {
      if (!penjaga.berlaku(tiket)) return HASIL_USANG;
      if (tanganiPenolakanAkses(error)) return null;
      // Penyegaran LATAR (event rekan / tersambung ulang) tidak didahului
      // simpanan pengguna: pesan "Perubahan tersimpan" menyesatkan. Tampilan
      // dibiarkan apa adanya; event atau penyegaran berikutnya menyusul.
      if (!latar) toast.error("Perubahan tersimpan, tetapi daftar terbaru belum berhasil dimuat. Posisi dan data tampilan dipertahankan; tekan Muat ulang untuk mencoba lagi.");
      return null;
    } finally { penjaga.selesai(tiket); penjaga.selesai(jendela); }
  };

  // Mengembalikan array baris yang baru dimuat (halaman berikutnya) atau null
  // bila tak ada lagi/ gagal — dipakai alur simpan-lanjut lintas halaman untuk
  // membuka aset pertama halaman baru.
  const loadMoreMobile = async () => {
    if (mobileLoading || penjaga.sibuk("jendela")) return HASIL_USANG;
    const tiket = penjaga.mulaiBaca("mobile", lingkupPermintaan, true);
    if (!tiket) return HASIL_USANG;
    if (mobileCurrentPage >= totalPages) { penjaga.selesai(tiket); return null; }
    setMobileLoading("next");
    const nextPage = mobileCurrentPage + 1;
    try {
      // Offline: append the next page straight from the snapshot
      if (!isOnlineRef.current) {
        const served = await serveFromSnapshot(tiket, nextPage, pageSize, debouncedSearch, filterCategory, sortBy, true);
        if (!penjaga.berlaku(tiket)) return HASIL_USANG;
        if (served) return served;
      }
      try {
        const params = new URLSearchParams({ dengan_masa_manfaat: "true" });
        if (debouncedSearch) params.append("search", debouncedSearch);
        params.append("sort_by", sortBy || "newest");
        params.append("page", String(nextPage));
        params.append("page_size", String(pageSize));
        if (activity?.id) params.append("activity_id", activity.id);
        buildFilterParams(params);
        const r = await axios.get(`${API}/assets?${params.toString()}`, { signal: tiket.signal });
        if (!penjaga.berlaku(tiket)) return HASIL_USANG;
        const items = r.data.items || [];
        if (!commitMobilePage(nextPage, items)) {
          setMobileAssets(prev => [...prev, ...items]);
          setMobileCurrentPage(nextPage);
        }
        return items;
      } catch (error) {
        if (!penjaga.berlaku(tiket)) return HASIL_USANG;
        if (tanganiPenolakanAkses(error)) return null;
        const served = await serveFromSnapshot(tiket, nextPage, pageSize, debouncedSearch, filterCategory, sortBy, true);
        if (!penjaga.berlaku(tiket)) return HASIL_USANG;
        if (!served) toast.error("Gagal memuat data lanjutan");
        return Array.isArray(served) ? served : null;
      }
    } finally { if (penjaga.selesai(tiket)) setMobileLoading(null); }
  };

  // Muat halaman SEBELUMNYA (scroll ke atas di galeri) — cermin loadMoreMobile,
  // tetapi PREPEND agar urutan global & filter tetap terjaga. Tiket eksklusif
  // menyerialkan terhadap loadMore sehingga sentinel atas & bawah tak
  // saling memicu bersamaan. Mengembalikan baris baru (untuk anchor scroll).
  const loadPrevMobile = async () => {
    if (mobileLoading || penjaga.sibuk("jendela")) return HASIL_USANG;
    const tiket = penjaga.mulaiBaca("mobile", lingkupPermintaan, true);
    if (!tiket) return HASIL_USANG;
    if (mobileFirstPage <= 1) { penjaga.selesai(tiket); return null; }
    setMobileLoading("prev");
    const prevPage = mobileFirstPage - 1;
    try {
      if (!isOnlineRef.current) {
        const served = await serveFromSnapshot(tiket, prevPage, pageSize, debouncedSearch, filterCategory, sortBy, false, true);
        if (!penjaga.berlaku(tiket)) return HASIL_USANG;
        if (served) return served;
      }
      try {
        const params = new URLSearchParams({ dengan_masa_manfaat: "true" });
        if (debouncedSearch) params.append("search", debouncedSearch);
        params.append("sort_by", sortBy || "newest");
        params.append("page", String(prevPage));
        params.append("page_size", String(pageSize));
        if (activity?.id) params.append("activity_id", activity.id);
        buildFilterParams(params);
        const r = await axios.get(`${API}/assets?${params.toString()}`, { signal: tiket.signal });
        if (!penjaga.berlaku(tiket)) return HASIL_USANG;
        const items = r.data.items || [];
        if (!commitMobilePage(prevPage, items)) {
          setMobileAssets(prev => [...items, ...prev]);
          setMobileFirstPage(prevPage);
        }
        return items;
      } catch (error) {
        if (!penjaga.berlaku(tiket)) return HASIL_USANG;
        if (tanganiPenolakanAkses(error)) return null;
        const served = await serveFromSnapshot(tiket, prevPage, pageSize, debouncedSearch, filterCategory, sortBy, false, true);
        if (!penjaga.berlaku(tiket)) return HASIL_USANG;
        if (!served) toast.error("Gagal memuat data sebelumnya");
        return Array.isArray(served) ? served : null;
      }
    } finally { if (penjaga.selesai(tiket)) setMobileLoading(null); }
  };

  const doFetchStats = async (search) => {
    const tiket = penjaga.mulaiBaca("statistik", lingkupPermintaan);
    if (!tiket) return HASIL_USANG;
    try {
      if (!isOnlineRef.current) return;
      const params = new URLSearchParams();
      if (search) params.append("search", search);
      if (activity?.id) params.append("activity_id", activity.id);
      // Filter lanjutan ikut dikirim — perakit yang SAMA dengan daftar
      // (`buildFilterParams`). Sebelum ini kartu ringkasan hanya menerima
      // cari/kategori/kegiatan, sehingga memilih "Kondisi: Rusak Berat"
      // menyusutkan daftarnya tetapi Total Aset di atasnya tetap menyebut
      // angka seluruh kegiatan.
      buildFilterParams(params);
      const r = await axios.get(`${API}/assets/stats?${params.toString()}`, { signal: tiket.signal });
      if (!penjaga.berlaku(tiket)) return HASIL_USANG;
      setStats({ totalAssets: r.data.total_assets||0, totalValue: formatNilaiAset(r.data.total_value_exact ?? r.data.total_value), activeCount: r.data.active_count||0, maintenanceCount: r.data.maintenance_count||0 });
    } catch {
      if (!penjaga.berlaku(tiket)) return HASIL_USANG;
    } finally { penjaga.selesai(tiket); }
  };

  return { doFetch, doFetchJendela, doFetchStats, loadMoreMobile, loadPrevMobile };
}
