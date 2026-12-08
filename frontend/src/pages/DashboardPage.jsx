// ============================================================================
// DASHBOARD PAGE - FULL FEATURED VERSION WITH ACTIVITY-BASED WORKFLOW
// OPTIMIZED: Virtual scrolling for large datasets (1M+ assets)
// REFACTORED: Custom hooks extracted to /hooks/ for maintainability
// ============================================================================
import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, memo, useReducer, lazy, Suspense } from "react";
import {
  Package, Plus, X, ChevronDown, ChevronUp, Loader2, Star,
  Users, PanelLeftClose, PanelLeftOpen, Lock, Pen, CheckSquare,
  BarChart3, ClipboardList, Layers, WifiOff,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import axios from "axios";
import { getSatkerAktif } from "@/lib/satkerAktif";
import { statusSeleksiHalaman, toggleSeleksiHalaman } from "@/lib/seleksiHalaman";
import { getApiError } from "@/lib/utils";
import { downloadFileWithProgress, makeDownloadProgress, pesanGalatRespons } from "@/lib/downloadFile";
import { authMediaUrl } from "@/lib/mediaUrl";
import { exportViaJob } from "@/lib/jobExport";
import { reserveDummyNup, cariKategoriDummy } from "@/lib/dummyNup";
import { buatTempId, apakahTempId } from "@/lib/idAntrean";
import { titikSah } from "@/lib/titikDenah";
import { filterSnapshotRows, sortSnapshotRows } from "@/lib/querySnapshotAset";
import { useDragSelect } from "@/lib/useDragSelect";
import { idsCetakKartu, galatPlafonKartu } from "@/lib/cakupanCetak";
import { kodeRambuTidakBersuar } from "@/lib/markerRambu";
import { syncSnapshot, upsertSnapshotAsset, removeSnapshotAsset } from "@/lib/offlineSnapshot";

// Import refactored components
import {
  VirtualizedAssetTable,
  VirtualizedMobileCards,
  CategoryManagerDialog,
  BulkDeleteDialog,
  AssetGalleryView,
} from "@/components/assets";
import AssetFormSidebar from "@/components/assets/AssetFormSidebar";
import CetakStikerDialog from "@/components/assets/CetakStikerDialog";
// Heavy panels - lazy loaded (only when user opens them)
const BatchEditPanel = lazy(() => import("@/components/assets/BatchEditPanel"));
const AnalyticsPanel = lazy(() => import("@/components/assets/AnalyticsPanel"));
const RekapitulasiPanel = lazy(() => import("@/components/assets/RekapitulasiPanel"));
const AuditLogPanel = lazy(() => import("@/components/assets/AuditLogPanel"));
const AssetGroupsPanel = lazy(() => import("@/components/assets/AssetGroupsPanel"));
const OpsiEksporAset = lazy(() => import("@/components/assets/OpsiEksporAset"));
const AssetMapFullView = lazy(() => import("@/components/assets/AssetMapFullView"));
const BagikanPetaDialog = lazy(() => import("@/components/assets/BagikanPetaDialog"));
import PhotoLightbox from "@/components/assets/PhotoLightboxLoader";
import DashboardHeader from "@/components/assets/DashboardHeader";
import PanelPerluTindakan from "@/components/assets/PanelPerluTindakan";
import { daftarPerluTindakan } from "@/lib/perluTindakan";
import { hasMediaMutation } from "@/lib/saveOutbox";
import { ASSET_FIELD_REGISTRY } from "@/lib/assetFields";
import StatsBar from "@/components/assets/StatsBar";
import InventoryProgressBar from "@/components/assets/InventoryProgressBar";
import DashboardToolbar from "@/components/assets/DashboardToolbar";
import SelectionToolbar from "@/components/assets/SelectionToolbar";
import AssetPagination from "@/components/assets/AssetPagination";
import ScrollToTop from "@/components/assets/ScrollToTop";
import ListLoadingSkeleton from "@/components/assets/ListLoadingSkeleton";
import ActivitySelectionPage from "@/pages/ActivitySelectionPage";

import { TooltipProvider } from "@/components/ui/tooltip";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useWebSocket } from "@/hooks/useWebSocket";
import { useOfflineSync } from "@/hooks/useOfflineSync";
import { useOptimisticQueue } from "@/hooks/useOptimisticQueue";
import { haptic } from "@/lib/haptics";
import { useUnsyncedGuard } from "@/hooks/useUnsyncedGuard";
import { useRowLocking } from "@/hooks/useRowLocking";
import { useAssetFilters } from "@/hooks/useAssetFilters";
import { buatCacheHalamanAset } from "@/lib/cacheHalamanAset";
import { buatPemuatDaftarAset } from "@/lib/pemuatDaftarAset";
import { bacaModeInventarisasi, perluSiapOfflineOtomatis, simpanModeInventarisasi } from "@/lib/siapOffline";
import { bacaKegiatanTersimpan, cadanganKegiatanLuring, hapusKegiatanTersimpan, simpanKegiatanTersimpan } from "@/lib/kegiatanTersimpan";
import { HASIL_USANG, usePenjagaPermintaan } from "@/hooks/usePenjagaPermintaan";
import { useOperasiBatch } from "@/hooks/useOperasiBatch";
import { ringkasBatch, pesanGalatBatch, terapkanHasilBatchKeTampilan } from "@/lib/operasiBatch";
import BatchOperationStatus from "@/components/assets/BatchOperationStatus";
import { useMuatUlangManual } from "@/hooks/useMuatUlangManual";
import { useDragDropImport } from "@/hooks/useDragDropImport";
import { useBackGuard } from "@/hooks/useBackGuard";
import { muatIndeksDraf } from "@/lib/drafAset";
import { usePenyegaranAset } from "@/hooks/usePenyegaranAset";
import { useRekonsiliasiBaris } from "@/hooks/useRekonsiliasiBaris";
import { usePosisiDaftarAset } from "@/hooks/usePosisiDaftarAset";
import { gabungVersiBaris, versiBaris } from "@/lib/rekonsiliasiBaris";

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

// Satu segmen dari kontrol gabungan (Analytics/Rekapitulasi/Barang Serupa).
// Tiga segmen berbagi satu kartu ber-divider → tampil sebagai satu kesatuan
// desain menyamping (bukan tiga tombol/kartu terpisah), hemat ruang di semua
// viewport dan memperlebar area data. Badge jumlah dibuat seperti NOTIFIKASI:
// mengambang di atas-tengah, sedikit menjorok keluar kotak, agar tidak
// menutupi teks label (label kini punya ruang penuh).
function PanelSegment({ active, onClick, testid, icon: Icon, label, badge, activeCls, iconCls, badgeCls, roundedL, roundedR }) {
  return (
    <button
      type="button" onClick={onClick} data-testid={testid} aria-pressed={active}
      className={`relative flex-1 min-w-0 flex items-center justify-center gap-1.5 px-2 py-2 text-[11px] sm:text-xs font-semibold transition-colors ${roundedL ? "rounded-l-xl" : ""} ${roundedR ? "rounded-r-xl" : ""} ${active ? activeCls : "text-foreground hover:bg-muted"}`}
    >
      {badge != null && (
        <span
          className={`absolute -top-2 left-1/2 -translate-x-1/2 z-10 text-[9px] leading-none px-1.5 py-0.5 rounded-full font-bold shadow-sm ring-2 ring-card whitespace-nowrap pointer-events-none ${badgeCls || "bg-teal-700 text-white"}`}
          data-testid={`${testid}-badge`}
        >
          {badge}
        </span>
      )}
      <Icon className={`w-3.5 h-3.5 flex-shrink-0 ${active ? "" : iconCls}`} />
      <span className="truncate">{label}</span>
      {active
        ? <ChevronUp className="w-3.5 h-3.5 flex-shrink-0" />
        : <ChevronDown className="w-3.5 h-3.5 flex-shrink-0 opacity-60" />}
    </button>
  );
}

// ============================================================================
// OFFLINE READ PATH — client-side filter/sort over the local snapshot.
// Mirrors the server behavior of GET /assets (routes/assets.py) as closely
// as feasible so switching between live and cached data feels identical.
// ============================================================================

// Lazy-loaded dialogs (loaded on demand when user opens them)
const LazyImportDialog = lazy(() => import("@/components/assets/ImportDialog"));
const LazyUserManagementDialog = lazy(() => import("@/components/assets/UserManagementDialog"));
const LazyKartuInventarisasiDialog = lazy(() => import("@/components/assets/KartuInventarisasiDialog"));
const LazyAssetTimelineDialog = lazy(() => import("@/components/assets/AssetTimelineDialog"));
// Dialog penanda denah dipakai bersama dengan Wasdal — kontrak PUT-nya sama
// ({lat, lon, node_id} / {hapus:true}), hanya kata-katanya yang di-parameterkan.
const LazyLokasiDenahDialog = lazy(() => import("@/components/wasdal/LokasiTemuanDialog"));
// Pengesahan (finalisasi kegiatan) hanya di halaman Kegiatan
// (ActivitySelectionPage), tidak di halaman data.

// Baris CREATE optimistik (id = tempId) dianggap SUDAH terwakili oleh baris
// server bila id-nya sama ATAU kode aset + NUP-nya cocok. Ini mencegah baris
// KEMBAR (temp + baris server) muncul saat sebuah refetch (mis. dipicu event
// WebSocket) berlomba dengan konfirmasi simpan: server sudah mengembalikan
// baris asli (id nyata), tetapi baris pending masih ber-id tempId sehingga
// dedup lama yang hanya membandingkan id gagal mengenalinya sebagai aset sama.
function serverHasPendingRow(serverRow, pendingRow) {
  if (!serverRow || !pendingRow) return false;
  if (serverRow.id === pendingRow.id) return true;
  const code = (pendingRow.asset_code || "").trim();
  if (
    code &&
    serverRow.asset_code === pendingRow.asset_code &&
    String(serverRow.NUP ?? "") === String(pendingRow.NUP ?? "")
  ) return true;
  return false;
}

// ============================================================================
// ASSET MANAGEMENT DASHBOARD (within Activity context)
// ============================================================================
function AssetManagementPage({ user, onLogout, activity, onBack, onActivityRefresh, dark, toggleDark, onShowInfo }) {
  // Kegiatan yang sudah disahkan: seluruh mutasi aset terkunci (backend
  // menolak dengan 423; UI menyembunyikan aksi tulis lewat perms di bawah).
  const sealed = activity?.status_pengesahan === "disahkan";
  const isAdmin = (user?.role || "viewer") === "admin";
  const { confirm, confirmDialog } = useConfirm();

  // RBAC permissions based on user role (+ sealed gating)
  const perms = useMemo(() => {
    const role = user?.role || "viewer";
    return {
      canEdit: (role === "admin" || role === "operator") && !sealed,
      canDelete: (role === "admin" || role === "operator") && !sealed,
      canImport: role === "admin" && !sealed,
      canBulkDelete: role === "admin" && !sealed,
      canManageUsers: role === "admin",
      canManageCategories: role === "admin",
      role,
    };
  }, [user?.role, sealed]);

  // Set audit user header for all axios requests
  useEffect(() => {
    const id = axios.interceptors.request.use(config => {
      let auditName = "unknown";
      let auditId = "";
      try {
        const storedUser = localStorage.getItem('user');
        if (storedUser) {
          const parsedUser = JSON.parse(storedUser);
          auditName = parsedUser?.name || parsedUser?.username || "unknown";
          auditId = parsedUser?.id || "";
        }
      } catch {}
      if (user?.name || user?.username) auditName = user.name || user.username;
      if (user?.id) auditId = user.id;
      config.headers["X-Audit-User"] = auditName;
      config.headers["X-Audit-User-Id"] = auditId;
      return config;
    });
    return () => axios.interceptors.request.eject(id);
  }, [user]);

  // === CORE DATA STATE ===
  const [assets, setAssets] = useState([]);
  const [mobileAssets, setMobileAssets] = useState([]);
  const [categories, setCategories] = useState([]);
  const [pageLoading, setPageLoading] = useState(true);
  const [mobileLoading, setMobileLoading] = useState(null);
  const [loadingMessage, setLoadingMessage] = useState("Memuat data...");
  const [currentPage, setCurrentPage] = useState(1);
  const [mobileCurrentPage, setMobileCurrentPage] = useState(1); // halaman TERAKHIR yang dimuat di galeri/kartu
  const [mobileFirstPage, setMobileFirstPage] = useState(1);     // halaman PERTAMA yang dimuat (untuk scroll-atas dua arah)
  const [pageSize, setPageSize] = useState(50);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [stats, setStats] = useState({ totalAssets: 0, totalValue: 0, activeCount: 0, maintenanceCount: 0 });

  // === CUSTOM HOOKS ===
  const filterHook = useAssetFilters({ activityId: activity?.id, userId: user?.id, kodeSatker: String(user?.kode_satker || "").trim() || getSatkerAktif() });
  const {
    searchInput, setSearchInput, filterCategory, setFilterCategory,
    sortBy, setSortBy, debouncedSearch, showAdvancedFilter, setShowAdvancedFilter,
    filters, filterOptions, opsiEselon, fetchFilterOptions, buildFilterParams,
    activeFilterCount, handleAdvancedFilterChange, toggleFilterValue,
    handleCategoryReset, resetAdvancedFilters, resetAllFilters, searchResetKey,
  } = filterHook;

  // Query filter aktif untuk LAPORAN EKSEKUTIF (nama param = GET /assets).
  // Laporan Eksekutif / Barang Serupa / Data Aset ikut tersaring seperti daftar
  // di layar; dokumen resmi (RHI/BAHI/DBKP dst.) tetap utuh.
  const filterLaporan = useMemo(() => {
    const p = new URLSearchParams();
    if (debouncedSearch) p.append("search", debouncedSearch);
    buildFilterParams(p);
    return p.toString();
  }, [debouncedSearch, buildFilterParams]);

  // Halaman bukan bagian lingkup: fetch sendiri boleh mengubah currentPage.
  // Semua filter API (termasuk multi-nilai), kegiatan, akun dan satker ikut.
  const lingkupPermintaan = JSON.stringify([activity?.id, user?.id, String(user?.kode_satker || "").trim() || getSatkerAktif(), filterLaporan, sortBy, pageSize]);
  const penjaga = usePenjagaPermintaan(lingkupPermintaan);
  const mobilePageCache = useMemo(() => buatCacheHalamanAset({ scope: lingkupPermintaan }), [lingkupPermintaan]);

  // === FORM / EDIT STATE ===
  const [editAssetForForm, setEditAssetForForm] = useState(null);
  // Gerbang keluar milik AssetForm (dialog "perubahan belum disimpan" / draf).
  const formGuardRef = useRef(null);
  // Indeks chip "Draf" (perubahan tersimpan di perangkat, belum dikirim).
  useEffect(() => { muatIndeksDraf(user?.id); }, [user?.id]);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [formPanelVisible, setFormPanelVisible] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(null);

  // === UI PANEL STATE ===
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [rekapOpen, setRekapOpen] = useState(false);
  const [fokusLaporanAset, setFokusLaporanAset] = useState(0);
  const [analyticsPanelHeight, setAnalyticsPanelHeight] = useState(240);
  const isDragging = useRef(false);
  const dragStartY = useRef(0);
  const dragStartHeight = useRef(0);
  const [inventoryMode, setInventoryMode] = useState(false);
  // Pilihan Mode Inventarisasi DIINGAT per pengguna + kegiatan (temuan F7).
  // Dulu useState(false) murni: muat ulang di lapangan mematikan mode dan
  // petugas harus menemukan ikon kecil itu lagi. Simpan hanya SETELAH nilai
  // kegiatan ini dimuat — kalau tidak, nilai awal `false` menimpa pilihan
  // tersimpan sebelum sempat terbaca.
  //
  // DIPULIHKAN HANYA DI LAYAR <1024px. Di layar lebar panel form "Tambah Aset
  // Baru" selalu terbuka, dan AssetForm menawarkan dialog kamera setiap kali
  // form aset baru terbuka dalam mode inventarisasi — memulihkan mode di sana
  // memunculkan dialog itu di SETIAP muat ulang. Desktop tetap seperti dulu
  // (mode mati saat dibuka); lebar layar dibaca sekali saat pemulihan, bukan
  // dari state, agar mengubah ukuran jendela tidak menyalakan mode diam-diam.
  const idPengguna = user?.id;
  const idKegiatan = activity?.id;
  const kunciMode = idPengguna && idKegiatan ? `${idPengguna}|${idKegiatan}` : null;
  const [modeDimuatUntuk, setModeDimuatUntuk] = useState(null);
  useEffect(() => {
    if (!kunciMode) return;
    let layarLebar = false;
    try { layarLebar = !!window.matchMedia?.('(min-width: 1024px)').matches; } catch { /* abaikan */ }
    setInventoryMode(!layarLebar && bacaModeInventarisasi(idPengguna, idKegiatan));
    setModeDimuatUntuk(kunciMode);
  }, [kunciMode, idPengguna, idKegiatan]);
  useEffect(() => {
    if (kunciMode && modeDimuatUntuk === kunciMode) {
      simpanModeInventarisasi(idPengguna, idKegiatan, inventoryMode);
    }
  }, [inventoryMode, kunciMode, modeDimuatUntuk, idPengguna, idKegiatan]);
  // Perangkat lapangan (HP/tablet, tanpa Save-Data) menyiapkan data offline
  // OTOMATIS saat kegiatan dibuka — tak lagi bergantung pada petugas yang
  // ingat menekan ikon. Dievaluasi sekali per mount.
  const siapOfflineOtomatis = useMemo(() => perluSiapOfflineOtomatis(), []);
  const [groupsOpen, setGroupsOpen] = useState(false);
  // Hitungan dilaporkan panel (saat pertama dibuka) → tampil sebagai badge di
  // kontrol segmented gabungan meski panel tertutup.
  const [rekapTotal, setRekapTotal] = useState(null);
  const [groupsCount, setGroupsCount] = useState(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [asetTujuanPeta, setAsetTujuanPeta] = useState(null);
  const [viewMode, setViewMode] = useState('list');
  const mainContentRef = useRef(null);
  const daftarContentRef = useRef(null);
  const { daftarkan: daftarkanGulir, rekamPosisi, simpanTampilan } = usePosisiDaftarAset(
    mainContentRef, daftarContentRef, mapOpen ? null : viewMode,
  );
  const handleMapToggle = useCallback(() => {
    simpanTampilan();
    setMapOpen(p => !p);
  }, [simpanTampilan]);
  const bukaLokasiAset = useCallback((asset) => {
    simpanTampilan();
    setAsetTujuanPeta(asset);
    setMapOpen(true);
  }, [simpanTampilan]);
  const gantiViewMode = useCallback((mode) => {
    if (mode !== viewMode) simpanTampilan();
    setViewMode(mode);
    setMapOpen(false);
  }, [simpanTampilan, viewMode]);
  const [shareMapOpen, setShareMapOpen] = useState(false); // dialog Bagikan Peta Kolaboratif
  // Lingkup yang dibagikan, DIBEKUKAN saat tombol Bagikan ditekan. Kalau
  // dialog membacanya langsung dari peta, mengubah filter selagi dialog
  // terbuka akan diam-diam mengubah apa yang akan dibagikan — sedangkan yang
  // dibaca operator di dialog adalah angka dari saat ia menekan tombol.
  const [shareScope, setShareScope] = useState(null);
  // KEEP-ALIVE peta: sekali dibuka, komponen peta tetap ter-mount (hanya
  // disembunyikan display:none saat pindah mode) → posisi/zoom & data
  // dipertahankan tanpa refetch dari awal saat bolak-balik mode/seleksi. Data
  // terbaru diambil hanya lewat tombol "Muat Ulang" di peta.
  const [mapEverOpened, setMapEverOpened] = useState(false);
  const [revisiRambuPeta, setRevisiRambuPeta] = useState(0);
  useEffect(() => {
    if (mapOpen) setMapEverOpened(true);
    else setAsetTujuanPeta(null);
  }, [mapOpen]);
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditAssetId, setAuditAssetId] = useState("");
  const [auditAssetCode, setAuditAssetCode] = useState("");
  // Kartu Inventarisasi: identitas aset yang riwayatnya sedang dibuka
  const [kartuIdentity, setKartuIdentity] = useState(null);
  // Timeline Aset — riwayat perlakuan lintas modul per identitas aset (W5)
  const [timelineAssetId, setTimelineAssetId] = useState(null);
  // Penempatan aset pada node denah: {id, nama, lokasi}. `lokasi` diambil
  // lewat GET terpisah karena baris daftar tak membawa `lokasi_spasial`.
  const [lokasiDenahAset, setLokasiDenahAset] = useState(null);
  const urutanLokasiDenahRef = useRef(0);
  const [photoLightboxAsset, setPhotoLightboxAsset] = useState(null); // foto baris list → lightbox

  // Dialog visibility - consolidated into single reducer
  const [dialogs, dispatchDialog] = useReducer((state, action) => {
    if (action.type === 'OPEN') return { ...state, [action.name]: true };
    if (action.type === 'CLOSE') return { ...state, [action.name]: false };
    if (action.type === 'SET') return { ...state, [action.name]: action.value };
    return state;
  }, { categoryManager: false, import: false, userManagement: false, bulkDelete: false });
  const openDialog = useCallback(name => dispatchDialog({ type: 'OPEN', name }), []);
  const closeDialog = useCallback(name => dispatchDialog({ type: 'CLOSE', name }), []);
  const setDialog = useCallback((name, value) => dispatchDialog({ type: 'SET', name, value }), []);

  // === WEBSOCKET & OFFLINE ===
  const editAssetRef = useRef(null);
  editAssetRef.current = editAssetForForm;
  const wsNeedsRefreshRef = useRef(false);
  const wsRefreshTimerRef = useRef(null);
  const refreshLocksRef = useRef(null);
  const pendingItemsRef = useRef(() => []);
  const { terapkanBaris, muatBaris } = useRekonsiliasiBaris({
    ownerId: user?.id,
    activityId: activity?.id, lingkupPermintaan, penjaga,
    setAssets, setMobileAssets, pendingItemsRef, editAssetRef, wsNeedsRefreshRef, mobilePageCache,
  });

  const onWsAssetChange = useCallback((eventType, assetInfo) => {
    // PATCH TERTARGET: update oleh rekan cukup mengganti SATU baris (fetch
    // ringan tanpa media) — bukan refetch 50 baris + statistik per event.
    // Aset yang tak ada di halaman/filter saat ini cukup diabaikan (posisinya
    // di halaman lain); snapshot offline tetap disegarkan.
    if (eventType === "asset_updated" && assetInfo?.id) {
      // Baris yang sedang DIEDIT pengguna ini jangan ditimpa — tunda ke refresh.
      if (editAssetRef.current?.id === assetInfo.id) { wsNeedsRefreshRef.current = true; return; }
      muatBaris(assetInfo.id, true);
      return;
    }
    if (eventType === "asset_deleted" && assetInfo?.id) {
      penjaga.batalkan(`baris:${assetInfo.id}`);
      setAssets(prev => prev.filter(a => a.id !== assetInfo.id));
      mobilePageCache.removeRow(assetInfo.id);
      setMobileAssets(prev => prev.filter(a => a.id !== assetInfo.id));
      setTotalItems(prev => Math.max(0, prev - 1));
      if (activity?.id) removeSnapshotAsset(activity.id, assetInfo.id, user?.id);
      return;
    }
    // Create rekan / reconnect / sync selesai → refetch penuh (ber-debounce).
    // Deferred refresh: if user is editing, defer the refresh until form closes
    if (editAssetRef.current) {
      wsNeedsRefreshRef.current = true;
      return;
    }
    // Debounce (trailing 2s): a burst of WS events collapses into one refetch
    if (wsRefreshTimerRef.current) clearTimeout(wsRefreshTimerRef.current);
    wsRefreshTimerRef.current = setTimeout(() => {
      wsRefreshTimerRef.current = null;
      if (editAssetRef.current) {
        wsNeedsRefreshRef.current = true; // editing started during the debounce window
      } else {
        // SIMPUL MELINGKAR — dibiarkan sadar, bukan kelalaian. `useWebSocket`
        // (b.375) butuh `setRowLocks` yang lahir dari `useRowLocking` (b.529),
        // sedangkan `useRowLocking` butuh `wsSend` yang lahir dari
        // `useWebSocket`. Tak satu pun bisa berada di atas yang lain; memutusnya
        // menuntut indireksi ref dan uji render (backlog #320), bukan penataan
        // urutan. Ditandai satu per satu agar jumlahnya terlihat & terhitung.
        // refreshWindow: segarkan halaman yang TERLIHAT (±1) dan jangkar
        // gulirnya. Refresh biasa meruntuhkan jendela HP/galeri ke SATU
        // halaman (`currentPage`, di HP hampir selalu 1) — pengguna yang
        // sedang menggulir jauh di bawah terlempar ke posisi lain tiap kali
        // rekan menambah aset.
        // eslint-disable-next-line no-use-before-define
        refreshData(undefined, { refreshWindow: true, latar: true });
      }
    }, 2000);
  }, [activity?.id, user?.id, muatBaris, penjaga, mobilePageCache]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (wsRefreshTimerRef.current) clearTimeout(wsRefreshTimerRef.current); }, []);
  const { onlineUsers, connected: wsConnected, sendMessage: wsSend } = useWebSocket({
    activityId: activity?.id, userId: user?.id,
    userName: user?.name || user?.username,
    onAssetChange: onWsAssetChange,
    onResync: () => { onWsAssetChange("resync_required"); refreshLocksRef.current?.(); },
    // eslint-disable-next-line no-use-before-define
    onLocksUpdate: (locks) => setRowLocks(locks),
  });
  const { isOnline, statusKoneksi } = useOfflineSync();

  // === OFFLINE READ CACHE (snapshot) ===
  // snapshotState → progres sinkron di InventoryProgressBar
  // offlineServed → banner "Mode offline — menampilkan data tersimpan"
  const [snapshotState, setSnapshotState] = useState(null);
  const [offlineServed, setOfflineServed] = useState(false);
  // Offline & kegiatan ini belum punya data tersimpan di perangkat → layar
  // kosong khusus, bukan "Belum ada aset — Tambah aset pertama" (F7).
  const [offlineTanpaData, setOfflineTanpaData] = useState(false);
  const [offlineLastSync, setOfflineLastSync] = useState(null);
  // Ref mirrors so plain fetch functions / stale closures read fresh values
  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;
  const offlineServedRef = useRef(false);
  offlineServedRef.current = offlineServed;

  // Kegiatan yang SEDANG tampil — dibaca callback antrean yang hidup lebih
  // lama daripada render (handleRowSynced ber-deps []), jadi lewat ref.
  // Harus tetap DI ATAS handleRowSynced: dipakai di dalam badannya.
  const activityIdRef = useRef(null);
  activityIdRef.current = activity?.id || null;

  // Targeted row update after save (no full refresh while editing!)
  const handleRowSynced = useCallback((assetKey, serverData, isEdit) => {
    if (!serverData) return;
    if (kodeRambuTidakBersuar(serverData.asset_code)) setRevisiRambuPeta(n => n + 1);
    // Keep the offline snapshot fresh with the confirmed server row (no-op
    // when no snapshot exists; heavy fields are stripped before writing).
    if (isEdit) {
      terapkanBaris(serverData);
    } else {
      if (serverData.activity_id) upsertSnapshotAsset(serverData.activity_id, serverData, user?.id);
      // For new items, replace the temp item with the server row — dan pastikan
      // HANYA ADA SATU baris ber-id server. Sebuah refetch yang berlomba (mis.
      // dipicu WebSocket) bisa sudah menyisipkan baris server (id nyata) di
      // samping baris temp; tanpa dedup ini hasilnya 2 baris kembar untuk aset
      // yang sama sampai refresh manual. NUP untuk kategori auto-nomor diberi
      // server, jadi dedup kode+NUP saja tak cukup — di sinilah kepastiannya.
      const serverId = serverData.id;
      if (serverId) {
        // CREATE luring milik kegiatan A bisa baru sukses saat pengguna sudah
        // membuka kegiatan B (temuan audit G3). Baris temp-nya memang tak ada
        // di daftar B (disaring per kegiatan), tetapi cabang fallback-sisip di
        // bawah dulu menyisipkannya TANPA memeriksa kegiatan — aset A muncul
        // di daftar B, ikut terhitung, dan membingungkan operator. Snapshot
        // tetap benar (di-upsert per activity_id di atas); yang dijaga di sini
        // hanya DAFTAR yang sedang tampil.
        const kegiatanCocok = !serverData.activity_id
          || !activityIdRef.current
          || serverData.activity_id === activityIdRef.current;
        const dedupeReplace = (prev) => {
          // Refetch/WS mungkin sudah membawa versi lebih baru daripada respons
          // CREATE yang tertahan jaringan. Dedup tidak boleh memundurkannya.
          const confirmed = gabungVersiBaris(prev.find(a => a.id === serverId), serverData);
          const withoutDupServer = prev.filter(a => a.id !== serverId || a.id === assetKey);
          const mapped = withoutDupServer.map(a => a.id === assetKey ? { ...a, ...confirmed, id: serverId } : a);
          if (mapped.some(a => a.id === serverId)) return mapped;
          return kegiatanCocok ? [{ ...confirmed }, ...mapped] : mapped;
        };
        setAssets(dedupeReplace);
        setMobileAssets(dedupeReplace);
      }
    }
  }, [terapkanBaris, user?.id]);

  // Latest known row versions — conflict retries and serialized same-asset
  // saves must send the freshest If-Match, not the version captured at submit.
  const assetsStateRef = useRef([]);
  assetsStateRef.current = assets;
  const mobileAssetsStateRef = useRef([]);
  mobileAssetsStateRef.current = mobileAssets;
  const getLatestVersion = useCallback((assetId) => {
    const versions = [assetsStateRef.current, mobileAssetsStateRef.current]
      .map(rows => versiBaris(rows.find(a => a.id === assetId))).filter(v => v != null);
    return versions.length ? Math.max(...versions) : null;
  }, []);

  // Throttle toast konflik per-aset: tanpa ini, flush berulang / beberapa antrian
  // atas aset yang sama memunculkan toast "diubah pengguna lain" bertubi-tubi.
  const conflictToastAtRef = useRef({});

  // Rehydrated offline CREATEs need their temp rows back so the retry UI has a row
  const handleQueueRehydrate = useCallback((items) => {
    const rows = items
      .filter(it => !it.isEdit && it.payload && it.payload.activity_id === activity?.id)
      .map(it => ({ ...it.payload, id: it.tempId, thumbnail: it.payload.photo || null, created_at: it.queuedAt || new Date().toISOString() }));
    if (rows.length === 0) return;
    setAssets(prev => [...rows.filter(r => !prev.some(a => serverHasPendingRow(a, r))), ...prev]);
    setMobileAssets(prev => [...rows.filter(r => !prev.some(a => serverHasPendingRow(a, r))), ...prev]);
    setTotalItems(prev => prev + rows.length);
  }, [activity?.id]);

  const { rowLocks, setRowLocks, sessionId, lockAsset, unlockAsset, refreshLocks } = useRowLocking({
    activityId: activity?.id, user, wsSend,
  });
  refreshLocksRef.current = refreshLocks;
  const {
    syncStatuses, enqueue: enqueueOptimistic, enqueueBatch, retry: retrySync, dismiss: dismissSync,
    queueLength, consumeRefreshFlag, pendingCount, isSyncing, actionCount, flushPending, getPendingItems,
  } = useOptimisticQueue({
    pastikanKunci: (assetId, signal) => lockAsset(assetId, { otomatis: true, signal }),
    onItemSaved: (assetId) => unlockAsset(assetId),
    onItemFailed: (assetId) => unlockAsset(assetId),
    onRowSynced: handleRowSynced,
    onConflict: (assetId, conflictDetail) => {
      // Another user modified this asset before our save landed.
      // Toast di-throttle per-aset (≥8 dtk) agar tidak bertubi-tubi saat beberapa
      // percobaan sinkron atas aset yang sama gagal berturut-turut.
      const now = Date.now();
      if (now - (conflictToastAtRef.current[assetId] || 0) > 8000) {
        conflictToastAtRef.current[assetId] = now;
        haptic("error"); // getar "perhatian": data diubah pengguna lain (throttle sama dgn toast)
        toast.error(conflictDetail?.message || "Data telah diubah pengguna lain. Memuat versi terbaru...", { duration: 4500 });
      }
      // Fetch the fresh row to update the local state with the winning version
      muatBaris(assetId);
    },
    onItemDismissed: (tempId, item) => {
      // EDIT yang di-"Abaikan" (temuan audit G3): nilai optimistis yang
      // dibatalkan masih menempel di baris daftar DAN di snapshot luring —
      // pulihkan dari kebenaran server. Jalur yang sama dengan pemulihan
      // konflik di atas; snapshot ikut dibetulkan karena merge-write
      // upsertSnapshotAsset kini aman untuk baris parsial.
      if (item?.isEdit) {
        const assetId = item.editId || tempId;
        if (navigator.onLine) {
          muatBaris(assetId);
        }
        // Luring: payload hanya berisi patch, kebenaran server tak tersedia —
        // baris terpaksa menampilkan nilai yang dibatalkan sampai sinkron
        // berikutnya. needsRefresh sudah ditandai oleh dismiss().
        return;
      }
      // User discarded a failed CREATE — remove its optimistic temp row
      setAssets(prev => prev.filter(a => a.id !== tempId));
      setMobileAssets(prev => prev.filter(a => a.id !== tempId));
      setTotalItems(prev => Math.max(0, prev - 1));
    },
    onRehydrate: handleQueueRehydrate,
    getLatestVersion,
    // Penyimpanan perangkat penuh saat MENULIS antrean simpan. Bedakan dari
    // toast cache luring di bawah: yang itu soal data BACA yang selalu bisa
    // ditarik ulang; ini soal pekerjaan lapangan yang BELUM terkirim dan
    // hanya ada di perangkat ini. Karena itu `duration: 0` — menetap sampai
    // ditutup sendiri, bukan berkedip lalu hilang di saku.
    onKuotaPenuh: () => {
      haptic("error");
      toast.error(
        "Penyimpanan perangkat PENUH — simpanan yang belum tersinkron tidak bisa dicadangkan ke perangkat. Jangan tutup aplikasi: sambungkan internet dan sinkronkan sekarang, atau kosongkan ruang penyimpanan.",
        { duration: 0 }
      );
    },
  });
  pendingItemsRef.current = getPendingItems;

  // Muat-ulang ramah tapi aman: bila masih ada antrian & ONLINE → otomatis
  // sinkron (best-effort) lalu reload lancar tanpa dialog; bila OFFLINE → tahan
  // dgn konfirmasi; bila tak ada antrian → reload biasa (lihat useUnsyncedGuard).
  const flushForUnload = useCallback(() => flushPending(false), [flushPending]);
  useUnsyncedGuard({ pendingCount, actionCount, isOnline, onFlush: flushForUnload });

  // Progres inventarisasi: bump refreshKey saat ada save yang baru selesai
  // (transisi status → 'saved') agar InventoryProgressBar refetch rekapitulasi.
  const [progressRefreshKey, setProgressRefreshKey] = useState(0);
  const prevSavedIdsRef = useRef(new Set());
  useEffect(() => {
    const savedIds = Object.keys(syncStatuses).filter(id => syncStatuses[id]?.status === 'saved');
    const hasNew = savedIds.some(id => !prevSavedIdsRef.current.has(id));
    prevSavedIdsRef.current = new Set(savedIds);
    if (hasNew) setProgressRefreshKey(k => k + 1);
  }, [syncStatuses]);


  // === DRAG & DROP IMPORT ===
  const { isDragOverImport, dropFile, handleDragEnter, handleDragLeave, handleDragOver, handleDrop, clearDropFile } = useDragDropImport({
    onFileDropped: () => openDialog('import'),
  });
  const handleImportClose = useCallback(() => { closeDialog('import'); clearDropFile(); }, [closeDialog, clearDropFile]);

  // === BATCH SELECTION ===
  const [selectedAssets, setSelectedAssets] = useState(new Set());
  const [desktopSelection, setDesktopSelection] = useState(() =>
    typeof window !== 'undefined' && !!window.matchMedia?.('(min-width: 1024px)').matches);
  useEffect(() => {
    const media = window.matchMedia?.('(min-width: 1024px)');
    if (!media) return undefined;
    const update = () => setDesktopSelection(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);
  const visibleSelectionAssets = desktopSelection && viewMode !== 'gallery' ? assets : mobileAssets;
  const visibleSelectionIds = useMemo(() => visibleSelectionAssets.map(asset => asset.id), [visibleSelectionAssets]);
  const visibleSelection = statusSeleksiHalaman(selectedAssets, visibleSelectionIds);
  const [showBatchPanel, setShowBatchPanel] = useState(false);
  const [batchDraftRevision, setBatchDraftRevision] = useState(0);
  const tutupPanelMassal = useCallback(() => {
    rekamPosisi();
    setShowBatchPanel(false);
  }, [rekamPosisi]);
  const [batchUpdating, setBatchUpdating] = useState(false);
  const batchFlow = useOperasiBatch({ owner: user?.id || user?.username,
    satker: String(user?.kode_satker || "").trim() || getSatkerAktif(), activityId: activity?.id, sessionId });
  const batchSummary = ringkasBatch(batchFlow.operation);
  const batchNeedsReview = !!batchFlow.operation && (!batchSummary.done || batchSummary.attention > 0);
  const batchSubmitRef = useRef(false);
  // Drag-to-select: tekan-tahan kotak select lalu geser → seleksi rentang
  // (mouse; sentuh tetap menggulir). Dipasang lewat containerProps di pembungkus
  // daftar/galeri + atribut data-select-box pada tiap kotak.
  const { containerProps: dragSelectProps } = useDragSelect(selectedAssets, setSelectedAssets);

  const toggleSelectAsset = useCallback((assetId) => {
    setSelectedAssets(prev => {
      const next = new Set(prev);
      if (next.has(assetId)) next.delete(assetId); else next.add(assetId);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelectedAssets(prev => toggleSeleksiHalaman(prev, assets.map(a => a.id)));
  }, [assets]);

  const selectAllPages = useCallback(async () => {
    const tiket = penjaga.mulaiBaca("seleksi-semua", lingkupPermintaan);
    if (!tiket) return;
    try {
      const params = new URLSearchParams();
      params.append("activity_id", activity?.id || "");
      if (debouncedSearch) params.append("search", debouncedSearch);
      buildFilterParams(params);
      const r = await axios.get(`${API}/assets/all-ids?${params.toString()}`, { signal: tiket.signal });
      if (!penjaga.berlaku(tiket)) return;
      const allIds = r.data.ids || [];
      setSelectedAssets(prev => new Set([...prev, ...allIds]));
      toast.success(`${allIds.length} aset dipilih dari semua halaman`);
    } catch { if (penjaga.berlaku(tiket)) toast.error("Gagal memilih semua aset"); }
    finally { penjaga.selesai(tiket); }
  }, [activity?.id, debouncedSearch, buildFilterParams, penjaga, lingkupPermintaan]);

  const clearSelection = useCallback(() => { penjaga.batalkan("seleksi-semua"); setSelectedAssets(new Set()); setShowBatchPanel(false); }, [penjaga]);

  // Pilih/kosongkan SEMUA aset yang tampil di viewport aktif (desktop = tabel
  // `assets`; galeri/HP/tablet = `mobileAssets`) — memberi select-all/deselect
  // di semua tampilan, bukan hanya header tabel desktop.
  const toggleSelectAllVisible = useCallback(() => {
    setSelectedAssets(prev => toggleSeleksiHalaman(prev, visibleSelectionIds));
  }, [visibleSelectionIds]);

  // Panel "Ubah Massal" muncul otomatis saat seleksi PERTAMA (0 → >0) dan
  // hilang saat seleksi dikosongkan; tapi menutup panel (X/Batal) hanya
  // menciutkannya — seleksi TETAP dipertahankan (bug: dulu ikut terhapus).
  const prevSelSizeRef = useRef(0);
  useEffect(() => {
    if (prevSelSizeRef.current === 0 && selectedAssets.size > 0) setShowBatchPanel(true);
    else if (selectedAssets.size === 0) setShowBatchPanel(false);
    prevSelSizeRef.current = selectedAssets.size;
  }, [selectedAssets]);

  // Verifikasi hasil scan barcode/QR terhadap kegiatan yang sedang dibuka.
  // Bug sebelumnya: scan SELALU memunculkan notifikasi "berhasil" walau barang
  // sebenarnya milik kegiatan lain (tidak ada di kegiatan ini). Kini kode yang
  // terbaca dicek keberadaannya di kegiatan aktif dulu, baru beri notifikasi
  // sukses/gagal yang akurat. Daftar tetap disaring seperti sebelumnya.
  const handleScannedCode = useCallback(async (code) => {
    const term = (code || "").trim();
    if (!term) return;
    setSearchInput(term);
    if (!activity?.id) { toast.info(`Kode terbaca: ${term}`); return; }
    const tId = toast.loading(`Memverifikasi ${term}…`);
    try {
      const r = await axios.get(`${API}/assets`, {
        params: { activity_id: activity.id, search: term, page: 1, page_size: 10 },
      });
      if ((r.data?.total || 0) > 0) {
        const a = (r.data.items || [])[0];
        const nama = a?.asset_name || a?.asset_code || term;
        toast.success(`Barang ditemukan: ${nama}`, { id: tId });
      } else {
        toast.error(`Barang "${term}" tidak ada di kegiatan ini`, { id: tId });
      }
    } catch {
      // Offline / gagal jaringan: jangan klaim berhasil — beri info netral.
      toast.info(`Kode terbaca: ${term} — periksa daftar hasil`, { id: tId });
    }
  }, [activity?.id, setSearchInput]);

  const selesaiOperasiMassal = useCallback(async (operation, tiketTampilan) => {
    const summary = ringkasBatch(operation);
    if (summary.done && summary.attention === 0) {
      toast.success(`${summary.applied} aset diperbarui; ${summary.unchanged} sudah sesuai`);
    } else {
      toast.info(`${summary.success}/${summary.total} aset selesai. Periksa hasil konflik, gagal, atau menunggu di status ubah massal.`);
    }
    return terapkanHasilBatchKeTampilan({ operation, penjaga, ticket: tiketTampilan, activityId: activity?.id,
      resetDraft: () => setBatchDraftRevision(revision => revision + 1), hidePanel: tutupPanelMassal,
      // eslint-disable-next-line no-use-before-define
      refresh: (...args) => refreshDataRef.current?.(...args),
    });
  }, [penjaga, activity?.id, tutupPanelMassal]);

  const handleBatchUpdate = useCallback(async (updates, idsArg, plan) => {
    if (batchSubmitRef.current) return;
    if (!plan) throw new Error("Periksa target dan versi sebelum menerapkan perubahan.");
    batchSubmitRef.current = true;
    const tiketTampilan = penjaga.mulai("massal", plan.context || lingkupPermintaan);
    setBatchUpdating(true);
    try {
      const operation = await batchFlow.start(plan);
      await selesaiOperasiMassal(operation, tiketTampilan);
    } catch (error) { toast.error(pesanGalatBatch(error)); }
    finally { batchSubmitRef.current = false; penjaga.selesai(tiketTampilan); setBatchUpdating(false); }
  }, [batchFlow, penjaga, lingkupPermintaan, selesaiOperasiMassal]);

  const lanjutkanOperasiMassal = async () => {
    if (batchSubmitRef.current) return;
    batchSubmitRef.current = true;
    const tiket = penjaga.mulai("massal", lingkupPermintaan);
    setBatchUpdating(true);
    try { await selesaiOperasiMassal(await batchFlow.resume(), tiket); }
    catch (error) { toast.error(pesanGalatBatch(error)); }
    finally { batchSubmitRef.current = false; penjaga.selesai(tiket); setBatchUpdating(false); }
  };
  const tinjauOperasiMassal = async () => {
    if (batchFlow.operation?.activityId !== activity?.id) {
      toast.info("Buka kegiatan pada rincian operasi untuk meninjau aset yang bermasalah."); return;
    }
    const ids = batchSummary.results.filter(r => ["conflict", "failed"].includes(r.status)).map(r => r.id);
    if (!await confirm({ title: "Siapkan draf baru untuk aset bermasalah?",
      description: `${batchSummary.success} aset yang sudah selesai tetap tersimpan. Draf sebelumnya akan dikosongkan; periksa ${ids.length} aset konflik/gagal sebelum membuat perubahan baru.`,
      confirmLabel: "Siapkan draf baru" })) return;
    batchFlow.clear();
    setSelectedAssets(new Set(ids)); setBatchDraftRevision(n => n + 1); setShowBatchPanel(ids.length > 0);
  };

  const handleGroupBatchEdit = useCallback((assetIds) => {
    if (!assetIds || assetIds.length === 0) return;
    setSelectedAssets(new Set(assetIds));
    setShowBatchPanel(true);
  }, []);

  // Peta → Edit Massal: tutup peta lalu tampilkan panel Edit Massal untuk aset
  // yang dipilih di peta (himpunan `selectedAssets` sama dgn daftar, kunci=id).
  const handleMapBatchEdit = useCallback(() => {
    setMapOpen(false);
    setShowBatchPanel(true);
  }, []);

  // === DATA FETCHING ===
  const { doFetch, doFetchJendela, doFetchStats, loadMoreMobile, loadPrevMobile } = buatPemuatDaftarAset({
    activity, ownerId: user?.id, kodeSatker: String(user?.kode_satker || "").trim() || getSatkerAktif(),
    pagedSnapshot: process.env.REACT_APP_OFFLINE_QUERY_CACHE !== "false", mobilePageCache,
    filters, isOnlineRef, getPendingItems, serverHasPendingRow,
    filterSnapshotRows, sortSnapshotRows, buildFilterParams,
    mobileLoading, mobileCurrentPage, mobileFirstPage, totalPages, pageSize,
    debouncedSearch, filterCategory, sortBy, penjaga, lingkupPermintaan,
    setAssets, setTotalItems, setTotalPages, setCurrentPage, setStats,
    setMobileAssets, setMobileCurrentPage, setMobileFirstPage, setMobileLoading,
    setOfflineLastSync, setOfflineServed, setLoadingMessage, setOfflineTanpaData,
    sebelumGantiJendela: () => rekamPosisi(true),
  });
  const loadMoreMobileRef = useRef(loadMoreMobile);
  loadMoreMobileRef.current = loadMoreMobile;
  const loadPrevMobileRef = useRef(loadPrevMobile);
  loadPrevMobileRef.current = loadPrevMobile;

  // Kategori di-cache ke localStorage agar "pilih kategori" (wajib isi) TETAP
  // bisa dipakai saat OFFLINE — sehingga input aset baru bisa masuk antrean
  // walau sinyal hilang. Cache diperbarui tiap berhasil ambil dari server.
  const doFetchCategories = async () => {
    try {
      const r = await axios.get(`${API}/categories/all`);
      const list = Array.isArray(r.data) ? r.data : [];
      setCategories(list);
      try { localStorage.setItem("aman_categories_cache", JSON.stringify(list)); } catch { /* penuh/diblokir — abaikan */ }
    } catch {
      // Offline / gagal → pakai cache terakhir supaya kategori tetap tampil.
      try {
        const cached = JSON.parse(localStorage.getItem("aman_categories_cache") || "null");
        setCategories(Array.isArray(cached) ? cached : []);
      } catch { setCategories([]); }
    }
  };

  // showLoading: user-initiated refetches (filter/sort/page-size) show the
  // list skeleton; background refreshes (post-save sync, WS) stay silent so
  // they never flash an overlay while someone is working.
  const refreshData = usePenyegaranAset({
    doFetch, doFetchJendela, doFetchStats, debouncedSearch, filterCategory, sortBy,
    pageSize, currentPage, setPageLoading, lingkupPermintaan,
  });
  const refreshDataRef = useRef(refreshData);
  refreshDataRef.current = refreshData;

  // === OFFLINE SNAPSHOT SYNC ===
  // Runs when inventory mode turns ON — or AUTOMATICALLY on field devices
  // (siapOfflineOtomatis, F7) — and again on every 'online' recovery
  // (isOnline false→true re-runs the effect). Background + non-blocking;
  // progress shows in InventoryProgressBar. syncSnapshot is single-flight per
  // activity and delta after the first run, so re-running is cheap.
  const siapkanOffline = inventoryMode || siapOfflineOtomatis;
  useEffect(() => {
    if (!siapkanOffline || !isOnline || !activity?.id || !user?.id) return;
    let cancelled = false;
    setSnapshotState({ phase: "syncing", pct: 0 });
    syncSnapshot(activity.id, user.id, (p) => {
      if (!cancelled) setSnapshotState({ phase: "syncing", pct: p.pct });
    })
      .then(({ count, lastSync, partial }) => {
        if (cancelled) return;
        setSnapshotState({ phase: "ready", count, lastSync, partial: !!partial });
        setOfflineLastSync(lastSync);
        // Penyimpanan perangkat penuh: cache offline hanya sebagian tersimpan,
        // tapi aplikasi tidak crash & antrian simpan tetap utuh. Beri tahu sekali.
        if (partial) {
          toast.warning(
            `Penyimpanan perangkat hampir penuh — hanya ${count} aset tersimpan untuk mode offline. Kosongkan ruang lalu sinkron ulang.`,
            { duration: 7000 }
          );
        }
      })
      .catch((e) => {
        if (cancelled) return;
        setSnapshotState({ phase: "error" });
        if (process.env.NODE_ENV !== "production") {
          console.warn("[dashboard] Snapshot sync failed:", e?.message);
        }
      });
    return () => { cancelled = true; };
  }, [siapkanOffline, isOnline, activity?.id, user?.id]);

  // On reconnect while the list is showing snapshot data: the save queue
  // already auto-flushes (useOptimisticQueue) and the effect above runs the
  // delta sync — here we swap the visible list back to live server data.
  useEffect(() => {
    // Jendela gulir HP dipertahankan (lihat penyegaran WS di atas).
    if (isOnline && offlineServedRef.current) refreshDataRef.current?.(undefined, { refreshWindow: true, latar: true });
  }, [isOnline]);

  // Satu permintaan halaman pertama untuk setiap perubahan kueri efektif.
  useLayoutEffect(() => {
    setLoadingMessage("Memuat data aset...");
    refreshData(1, { showLoading: true });
  }, [lingkupPermintaan, refreshData]);

  useEffect(() => {
    doFetchCategories();
    fetchFilterOptions();
  }, [fetchFilterOptions]);

  const goToPage = async (p) => {
    const np = Math.max(1, Math.min(p, totalPages));
    const [items] = await refreshData(np, { showLoading: true, hanyaDaftar: true });
    return items;   // baris halaman baru (untuk alur simpan-lanjut mode list)
  };
  const goToPageRef = useRef(goToPage);
  goToPageRef.current = goToPage;

  // Gulir daftar/galeri dan pan/zoom peta tidak boleh menjadi pemicu refresh.
  const { refreshing, onRefreshData } = useMuatUlangManual(refreshData);

  // === FORM HANDLERS ===
  const handleEdit = useCallback(async (asset) => {
    // Only unlock previous row if it's NOT still saving in the queue
    if (editAssetForForm?.id && editAssetForForm.id !== asset.id) {
      const prevStatus = syncStatuses[editAssetForForm.id]?.status;
      if (!prevStatus || prevStatus === 'saved' || prevStatus === 'failed') {
        await unlockAsset(editAssetForForm.id);
      }
      // If 'queued' or 'saving', the lock will be released by onItemSaved after save completes
    }
    const lock = rowLocks[asset.id];
    if (lock && lock.session_id !== sessionId) { toast.error(`Aset sedang diedit oleh ${lock.user_name}`); return false; }
    const locked = await lockAsset(asset.id);
    if (!locked) return false;
    setEditAssetForForm(asset);
    setIsSidebarOpen(true);
    if (!formPanelVisible) setFormPanelVisible(true);
    return true;
  }, [rowLocks, sessionId, lockAsset, formPanelVisible, editAssetForForm, unlockAsset, syncStatuses]);

  // === PANEL "PERLU TINDAKAN" (lencana oranye header) ===
  // Dulu lencana hanya angka tanpa aksi — pengguna harus menggulir mencari
  // baris oranye/merah sendiri (bisa di halaman yang belum termuat, atau di
  // kegiatan lain). Panel ini mendaftar tiap simpanan macet beserta sebabnya
  // dan aksi langsung: Lihat aset · Kirim ulang · Abaikan.
  const [panelTindakanOpen, setPanelTindakanOpen] = useState(false);
  const daftarTindakan = useMemo(() => {
    if (!panelTindakanOpen) return [];
    const cariAset = id => assets.find(a => a.id === id) || mobileAssets.find(a => a.id === id);
    return daftarPerluTindakan({ syncStatuses, items: getPendingItems(), activityId: activity?.id,
      cariAset, adaMedia: hasMediaMutation });
  }, [panelTindakanOpen, syncStatuses, getPendingItems, activity?.id, assets, mobileAssets]);

  // Versi server terbaru satu aset (tanpa media). null bila luring/gagal atau
  // aset milik kegiatan lain.
  const ambilBarisTerbaru = useCallback(async (assetId) => {
    if (!navigator.onLine) return null;
    try {
      const { data: fresh } = await axios.get(`${API}/assets/${assetId}?exclude_media=true`);
      if (!fresh?.id || (fresh.activity_id && activity?.id && fresh.activity_id !== activity.id)) return null;
      terapkanBaris(fresh);
      return fresh;
    } catch { return null; }
  }, [activity?.id, terapkanBaris]);

  const lihatTindakan = useCallback(async (entri) => {
    const termuat = assets.find(a => a.id === entri.assetId) || mobileAssets.find(a => a.id === entri.assetId);
    // Konflik: tampilkan versi SERVER agar perubahan pengguna lain terlihat.
    const fresh = await ambilBarisTerbaru(entri.assetId);
    const target = fresh ? { ...termuat, ...fresh } : termuat;
    if (!target) {
      toast.error("Aset ini belum termuat dan tidak dapat diambil dari server. Periksa koneksi lalu coba lagi.");
      return;
    }
    setPanelTindakanOpen(false);
    const ok = await handleEdit(target);
    if (ok) {
      toast.info("Simpanan aset ini masih tertahan. Selesaikan dulu lewat lencana oranye (Kirim ulang / Abaikan) — simpanan baru untuk aset ini akan menunggu di belakangnya.",
        { id: `tindakan-lihat-${entri.assetId}`, duration: 7000 });
    }
  }, [assets, mobileAssets, ambilBarisTerbaru, handleEdit]);

  const ulangTindakan = useCallback(async (entri) => {
    if (entri.jenis !== "konflik") { retrySync(entri.statusKey); return; }
    const item = getPendingItems().find(it => it.statusKey === entri.statusKey && it.state?.status === "conflict");
    if (!item) return;
    if (hasMediaMutation(item.payload)) { retrySync(entri.statusKey); return; }
    const fresh = await ambilBarisTerbaru(entri.assetId);
    const version = fresh?.version;
    if (version == null) {
      toast.error("Versi terbaru aset belum bisa diambil. Sambungkan internet lalu coba lagi.");
      return;
    }
    const teks = nilai => String(nilai ?? "").slice(0, 100) || "(kosong)";
    const perbedaan = Object.entries(item.payload).filter(([key, nilai]) => String(fresh[key] ?? "") !== String(nilai ?? ""));
    const ringkasan = perbedaan.slice(0, 6).map(([key, nilai]) =>
      `${ASSET_FIELD_REGISTRY[key]?.label || key}\nServer — ${teks(fresh[key])}\nAnda — ${teks(nilai)}`).join("\n\n");
    if (!await confirm({ title: "Kirim perubahan Anda ke versi terbaru?",
      description: `${ringkasan || "Nilai yang dikirim sudah sama dengan versi server."}${perbedaan.length > 6 ? `\n\n+ ${perbedaan.length - 6} kolom lainnya.` : ""}`,
      confirmLabel: "Kirim perubahan saya", variant: "danger" })) return;
    retrySync(entri.statusKey, version);
  }, [ambilBarisTerbaru, confirm, getPendingItems, retrySync]);

  const abaikanTindakan = useCallback((entri) => { dismissSync(entri.statusKey); }, [dismissSync]);

  const handleFormClose = useCallback(() => {
    if (editAssetForForm?.id) {
      const prevStatus = syncStatuses[editAssetForForm.id]?.status;
      if (!prevStatus || prevStatus === 'saved' || prevStatus === 'failed') {
        unlockAsset(editAssetForForm.id);
      }
    }
    setIsSidebarOpen(false);
    // Capture WHICH row this close belongs to. If the user opens another row
    // within the 300ms window (fast row-to-row input), this stale timer must
    // not clear that newer edit nor refresh the list under it — that was
    // wiping in-progress input whenever the previous row's background save
    // completed around the same moment.
    const closingId = editAssetForForm?.id ?? null;
    setTimeout(() => {
      // editAssetRef mirrors editAssetForForm on every render, so it reflects
      // whatever edit is open NOW (state updaters can't be read synchronously).
      const activeEdit = editAssetRef.current;
      if (activeEdit && activeEdit.id !== closingId) {
        // A newer edit opened within the window — leave its form untouched and
        // don't consume the refresh flags; they're handled on its own close.
        return;
      }
      setEditAssetForForm(null);
      // Deferred refresh: sync with server now that editing is done.
      // preserveMobile: rekonsiliasi hitungan/daftar desktop TANPA menyusun
      // ulang jendela galeri HP → posisi scroll & baris terselect tetap di
      // tempat (fokus pengguna ke data terjaga). Baris yang baru disimpan sudah
      // diperbarui optimis + via onRowSynced, jadi tak perlu muat ulang HP.
      const queueNeedsRefresh = consumeRefreshFlag();
      const wsNeedsRefresh = wsNeedsRefreshRef.current;
      wsNeedsRefreshRef.current = false;
      // preserveMobile mempertahankan jendela HP; baris yang WS-nya ditunda
      // selama edit harus disegarkan tersendiri pada KEDUA daftar.
      if (wsNeedsRefresh && closingId) muatBaris(closingId, true);
      if (queueNeedsRefresh || wsNeedsRefresh) refreshData(undefined, { preserveMobile: true });
    }, 300);
  }, [editAssetForForm, unlockAsset, syncStatuses, consumeRefreshFlag, refreshData, muatBaris]);

  const handleFormSubmitSuccess = useCallback(() => {
    if (editAssetForForm?.id) unlockAsset(editAssetForForm.id);
    setEditAssetForForm(null);
    wsNeedsRefreshRef.current = false;
    refreshData(undefined, { refreshWindow: true });
  }, [editAssetForForm, unlockAsset, refreshData]);

  // tempId aset yang ditambah via PETA → {adaFoto}, dipantau efek kegagalan sync.
  const petaAddRef = useRef(new Map());

  const handleOptimisticSubmit = useCallback(async (payload, isEdit, editId, usePatch = false, asalEdit) => {
    const assetId = isEdit ? editId : buatTempId();
    if (isEdit && editId) {
      setAssets(prev => prev.map(a => a.id === editId ? { ...a, ...payload, thumbnail: payload.photo || a.thumbnail } : a));
      setMobileAssets(prev => prev.map(a => a.id === editId ? { ...a, ...payload, thumbnail: payload.photo || a.thumbnail } : a));
      // Offline: mirror the optimistic edit into the read snapshot so a
      // reload (served from snapshot) still shows it. Heavy fields (photo,
      // checklist) are stripped by the lib; the queue holds the real payload.
      if (!isOnlineRef.current && activity?.id) {
        const cached = assetsStateRef.current.find(a => a.id === editId);
        upsertSnapshotAsset(activity.id, { ...(cached || {}), ...payload, id: editId }, user?.id);
      }
      // Row stays locked until save completes (unlocked by onItemSaved callback)
    } else {
      const tempAsset = { ...payload, id: assetId, thumbnail: payload.photo || null, created_at: new Date().toISOString() };
      setAssets(prev => [tempAsset, ...prev]);
      setMobileAssets(prev => [tempAsset, ...prev]);
      setTotalItems(prev => prev + 1);
    }
    const saving = enqueueOptimistic({ tempId: assetId, payload, isEdit, editId: isEdit ? editId : undefined, usePatch, ...asalEdit, nama_kegiatan: activity?.nama_kegiatan });
    saving.catch(() => {
      // Save failed — KEEP the optimistic row so the retry/dismiss UI stays
      // attached to it (syncStatuses[assetId] shows 'failed'). The temp row is
      // removed only via dismissSync → onItemDismissed.
    });
    try { await saving.persisted; } catch (error) {
      saving.discardUncommitted(); // form/draf masih memegang data; lepaskan hanya percobaan ini yang gagal commit
      throw error;
    }
    setEditAssetForForm(null);
    setIsSidebarOpen(false);
    toast.info(isEdit ? "Menyimpan perubahan..." : "Menambahkan aset...", { duration: 1500 });
    return assetId; // tempId — dipakai pemanggil (tambah via peta) memantau status
  }, [enqueueOptimistic, activity?.id, activity?.nama_kegiatan, user?.id]);

  // TAMBAH CEPAT dari peta (klik kanan / tekan lama di area peta): aset
  // terbentuk di titik yang dipilih dengan default halaman tambah aset —
  // kategori DUMMY + kode aset + NUP berurutan otomatis + "Belum
  // Diinventarisasi" — pengguna cukup mengetik nama barang. Lewat antrean
  // optimistis yang sama dengan form (offline-first).
  const handleQuickAddPeta = useCallback(async (lat, lng, nama, fotos = []) => {
    const dummy = cariKategoriDummy(categories);
    const nup = await reserveDummyNup(activity?.id, dummy?.kode_aset, dummy?.label || "Dummy");
    const daftarFoto = Array.isArray(fotos) ? fotos.slice(0, 6) : [];
    const payload = {
      asset_code: dummy?.kode_aset || "",
      NUP: nup,
      asset_name: String(nama || "").trim(),
      category: dummy?.label || "Dummy",
      condition: "Baik", status: "Aktif",
      stiker_status: "Belum Terpasang",
      // Aturan sama dengan form aset: ada foto → barang terbukti DITEMUKAN.
      inventory_status: daftarFoto.length ? "Ditemukan" : "Belum Diinventarisasi",
      koordinat_latitude: Number(lat).toFixed(7),
      koordinat_longitude: Number(lng).toFixed(7),
      photos: daftarFoto,
      photo: daftarFoto[0] || null,
      thumbnail_index: 0,
      activity_id: activity?.id || null,
    };
    const tempId = await handleOptimisticSubmit(payload, false);
    // Pantau hasil simpan aset yang ditambah lewat PETA. Peta tak menampilkan
    // daftar chip sync, jadi bila gagal (mis. foto ke server) efek di bawah
    // memunculkan galat + tombol "Coba Lagi" agar TIDAK senyap.
    if (tempId) petaAddRef.current.set(tempId, { adaFoto: daftarFoto.length > 0 });
  }, [categories, activity?.id, handleOptimisticSubmit]);

  // Pemantau kegagalan simpan aset yang ditambah via PETA: bila status sync
  // baris jadi 'failed', tampilkan toast galat persisten + tombol Coba Lagi
  // (mengulang item YANG SAMA — server dedup, tak dobel) dan Buang. Tutup toast
  // saat sudah tersimpan. Repeatable: retry yang gagal lagi memunculkannya lagi.
  useEffect(() => {
    petaAddRef.current.forEach((info, id) => {
      const st = syncStatuses[id]?.status;
      if (st === "failed") {
        toast.error(info.adaFoto ? "Aset & foto gagal tersimpan ke server"
          : "Aset gagal tersimpan ke server", {
          id: `peta-gagal-${id}`,
          duration: Infinity,
          description: "Tersimpan di antrean lokal. Coba lagi hingga berhasil.",
          action: { label: "Coba Lagi", onClick: () => retrySync(id) },
          cancel: {
            label: "Buang",
            onClick: () => { dismissSync(id); petaAddRef.current.delete(id); toast.dismiss(`peta-gagal-${id}`); },
          },
        });
      } else if (st === "saved") {
        toast.dismiss(`peta-gagal-${id}`);
        petaAddRef.current.delete(id);
      }
    });
  }, [syncStatuses, retrySync, dismissSync]);

  // Peta mengikuti filter aktif: builder query yang SAMA dengan daftar aset
  // (search + kategori + filter lanjutan), tanpa paging — peta yang paging.
  const buildMapParams = useCallback(() => {
    const params = new URLSearchParams();
    if (debouncedSearch) params.append("search", debouncedSearch);
    if (activity?.id) params.append("activity_id", activity.id);
    buildFilterParams(params);
    return params;
  }, [debouncedSearch, activity?.id, buildFilterParams]);

  // Filter yang sama untuk data snapshot saat offline.
  const mapClientFilter = useCallback(
    (rows) => filterSnapshotRows(rows, { search: debouncedSearch, category: filterCategory, filters }),
    [debouncedSearch, filterCategory, filters]
  );

  // Geser pin di Peta Aset → simpan koordinat baru otomatis lewat antrean
  // simpan yang sama dengan form (If-Match + Idempotency-Key + retry offline).
  const handleMapPatchRows = useCallback(async (rows, payload) => {
    for (const row of rows) {
      // Tolak seluruh geseran sebelum menulis antrean bila salah satu aset
      // sedang dibuka di form atau terkunci oleh sesi lain.
      if (editAssetRef.current?.id === row.id) {
        toast.error("Aset sedang dibuka di form edit. Simpan atau tutup form terlebih dahulu.");
        throw new Error("row-open-in-form");
      }
      const lock = rowLocks[row.id];
      if (lock && lock.session_id !== sessionId) {
        toast.error(`Aset sedang diedit oleh ${lock.user_name}`);
        throw new Error("row-locked");
      }
    }
    const savings = enqueueBatch(rows.map(row => ({
      tempId: row.id, payload, isEdit: true, editId: row.id, usePatch: true, baseVersion: row.version ?? 1,
    })));
    try {
      await savings[0].persisted;
    } catch (error) {
      for (const saving of savings) saving.discardUncommitted();
      throw error;
    }
    const ids = new Set(rows.map(row => row.id));
    const perbarui = prev => prev.map(a => ids.has(a.id) ? { ...a, ...payload } : a);
    setAssets(perbarui);
    setMobileAssets(perbarui);
    if (activity?.id) {
      for (const row of rows) upsertSnapshotAsset(activity.id, { ...row, ...payload }, user?.id);
    }
    return savings.map(confirmation => ({ confirmation }));
  }, [enqueueBatch, activity?.id, user?.id, rowLocks, sessionId]);

  const handleMapPatch = useCallback(async (row, payload) => (await handleMapPatchRows([row], payload))[0],
    [handleMapPatchRows]);
  const handleMapCoordsSave = useCallback((row, lat, lng) =>
    handleMapPatch(row, { koordinat_latitude: lat, koordinat_longitude: lng }), [handleMapPatch]);
  const handleMapGroupCoordsSave = useCallback((rows, lat, lng) =>
    handleMapPatchRows(rows, { koordinat_latitude: lat, koordinat_longitude: lng }), [handleMapPatchRows]);
  const handleMapMarkerSave = useCallback((row, marker_pin) =>
    handleMapPatch(row, { marker_pin }), [handleMapPatch]);

  // Save current asset in background + navigate to next/prev row
  const handleSaveAndNavigate = useCallback(async (payload, isEdit, editId, direction, usePatch = false, asalEdit) => {
    const assetId = isEdit ? editId : buatTempId();
    const isScan = typeof direction === "string" && direction.startsWith("camera:scan:");
    const isStay = direction === "camera:stay"; // simpan tanpa pindah aset (alur Simpan & Scan)
    // PATCH kosong (tidak ada perubahan) → tak perlu simpan, langsung navigasi.
    const hasChanges = !isEdit || !usePatch || (payload && Object.keys(payload).length > 0);
    // 1) Optimistic local update (row stays locked until save completes via onItemSaved)
    if (!hasChanges) { /* lewati update optimistik & antrean */ } else if (isEdit && editId) {
      setAssets(prev => prev.map(a => a.id === editId ? { ...a, ...payload, thumbnail: payload.photo || a.thumbnail } : a));
      setMobileAssets(prev => prev.map(a => a.id === editId ? { ...a, ...payload, thumbnail: payload.photo || a.thumbnail } : a));
      // Offline: mirror the optimistic edit into the read snapshot (see
      // handleOptimisticSubmit for rationale).
      if (!isOnlineRef.current && activity?.id) {
        const cached = assetsStateRef.current.find(a => a.id === editId);
        upsertSnapshotAsset(activity.id, { ...(cached || {}), ...payload, id: editId }, user?.id);
      }
    } else {
      const tempAsset = { ...payload, id: assetId, thumbnail: payload.photo || null, created_at: new Date().toISOString() };
      setAssets(prev => [tempAsset, ...prev]);
      setMobileAssets(prev => [tempAsset, ...prev]);
      setTotalItems(prev => prev + 1);
    }
    // 2) Enqueue background save
    if (hasChanges) {
      const saving = enqueueOptimistic({ tempId: assetId, payload, isEdit, editId: isEdit ? editId : undefined, usePatch, ...asalEdit, nama_kegiatan: activity?.nama_kegiatan });
      saving.catch(() => {
        // Save failed — KEEP the optimistic row (retry/dismiss UI needs it);
        // removed only via dismissSync → onItemDismissed.
      });
      try { await saving.persisted; } catch (error) {
        saving.discardUncommitted(); // isian tetap di form; lepaskan hanya percobaan gagal commit
        throw error;
      }
      toast.info("Menyimpan di background...", { duration: 1200 });
    } else if (isEdit && editId && !isScan && !isStay) {
      // Tanpa perubahan tidak ada antrean yang akan melepas kunci baris
      // (biasanya onItemSaved) — lepaskan sekarang sebelum pindah aset.
      // (Alur scan melepasnya nanti HANYA bila benar-benar pindah aset.)
      unlockAsset(editId);
    }

    // 3a-awal) Simpan tanpa pindah: form/kamera tetap pada aset yang sama —
    //     scanner dibuka lagi oleh FullCameraSheet setelah tombol ditekan.
    if (isStay) return;

    // 3a) Alur scan QR dari Mode Kamera (edit inventarisasi): cari aset hasil
    //     scan di kegiatan ini, kunci, lalu buka untuk diedit — kamera tetap
    //     terbuka karena editAsset hanya berganti (sama seperti prev/next).
    //     Pencarian substring bisa mengenai banyak baris (satu kode aset utk
    //     banyak NUP) — hanya buka otomatis bila cocok EKSAK dan tunggal.
    if (isScan) {
      const code = direction.slice("camera:scan:".length).trim();
      if (!code || !activity?.id) return;
      const tId = toast.loading(`Mencari "${code}"…`);
      try {
        const r = await axios.get(`${API}/assets`, {
          params: { activity_id: activity.id, search: code, page: 1, page_size: 50 },
        });
        const items = r.data?.items || [];
        const codeLc = code.toLowerCase();
        const exact = items.filter(a =>
          [a.kode_register, a.asset_code, a.serial_number]
            .some(v => String(v || "").toLowerCase() === codeLc));
        let found = null;
        if (exact.length === 1) found = exact[0];
        else if (exact.length === 0 && (r.data?.total || 0) === 1) found = items[0];
        if (!found) {
          if ((r.data?.total || 0) === 0) {
            toast.error(`Barang "${code}" tidak ada di kegiatan ini`, { id: tId });
          } else {
            setSearchInput(code);
            toast.info(`${exact.length > 1 ? exact.length : r.data.total} aset cocok dengan "${code}" — pilih dari daftar`, { id: tId, duration: 5000 });
          }
          return; // kunci aset yang sedang dibuka tetap dipegang
        }
        if (found.id === editId) { toast.info("QR menunjuk aset yang sedang dibuka", { id: tId }); return; }
        const lock = rowLocks[found.id];
        if (lock && lock.session_id !== sessionId) { toast.error(`Aset sedang diedit oleh ${lock.user_name}`, { id: tId }); return; }
        const locked = await lockAsset(found.id);
        if (!locked) { toast.dismiss(tId); return; }
        // Benar-benar pindah: bila tak ada perubahan tersimpan (tidak ada
        // antrean yang akan melepasnya), lepaskan kunci aset lama sekarang.
        if (!hasChanges && editId) unlockAsset(editId);
        setEditAssetForForm(found);
        toast.success(`${found.asset_name || found.asset_code}: siap diedit`, { id: tId });
      } catch {
        toast.error("Gagal mencari aset hasil scan — periksa koneksi", { id: tId });
      }
      return;
    }

    // 3) Navigate to next/prev asset. Pakai `mobileAssets` (bukan `assets`):
    //    di tabel (≥lg) isinya sama dgn halaman aktif, di galeri/kartu ia
    //    superset yang memuat baris halaman 2+ — sehingga navigasi konsisten
    //    dengan gerbang tombol Simpan (assetIndex/totalAssetsInView juga dari
    //    mobileAssets). Tanpa ini, di galeri halaman 2+ baris tak ditemukan
    //    (-1) dan form tutup alih-alih lanjut ke aset berikutnya.
    const navList = mobileAssets;
    const currentIndex = navList.findIndex(a => a.id === editId);
    const nextIndex = direction === 'next' ? currentIndex + 1 : currentIndex - 1;

    if (currentIndex !== -1 && nextIndex >= 0 && nextIndex < navList.length) {
      const nextAsset = navList[nextIndex];
      const lock = rowLocks[nextAsset.id];
      if (lock && lock.session_id !== sessionId) {
        toast.error(`Aset berikutnya sedang diedit oleh ${lock.user_name}`);
        setEditAssetForForm(null);
        setIsSidebarOpen(false);
        return;
      }
      const locked = await lockAsset(nextAsset.id);
      if (locked) {
        setEditAssetForForm(nextAsset);
      } else {
        setEditAssetForForm(null);
        setIsSidebarOpen(false);
      }
    } else if (direction === 'next' && currentIndex !== -1 && mobileCurrentPage < totalPages) {
      // Di ujung daftar yang sudah dimuat tapi masih ada halaman berikutnya:
      // muat halaman berikutnya lalu buka aset PERTAMA-nya — ritme input
      // lintas halaman tak terputus. Kedua loader mengembalikan baris baru
      // (tak bergantung state async).
      //  • Mode LIST + desktop (≥lg): tabel BERPAGINASI → geser HALAMAN tabel
      //    via goToPage supaya tampilan tabel + kontrol paginasi ikut pindah
      //    (bukan sekadar menambah baris tersembunyi yang bikin "page tak
      //    berpindah").
      //  • Galeri (semua) & kartu mobile (<lg): infinite scroll → loadMoreMobile
      //    (append).
      const isDesktopList = viewModeRef.current !== 'gallery'
        && typeof window !== 'undefined'
        && window.matchMedia('(min-width: 1024px)').matches;
      const fresh = isDesktopList
        ? await goToPageRef.current(currentPage + 1)
        : await loadMoreMobileRef.current();
      if (fresh === HASIL_USANG) return;
      const nextAsset = (fresh && fresh.length) ? fresh[0] : null;
      if (!nextAsset) {
        // Gagal memuat / halaman kosong (loadMoreMobile sudah beri tahu bila gagal)
        setEditAssetForForm(null);
        setIsSidebarOpen(false);
        return;
      }
      const lock = rowLocks[nextAsset.id];
      if (lock && lock.session_id !== sessionId) {
        toast.error(`Aset berikutnya sedang diedit oleh ${lock.user_name}`);
        setEditAssetForForm(null);
        setIsSidebarOpen(false);
        return;
      }
      const locked = await lockAsset(nextAsset.id);
      if (locked) setEditAssetForForm(nextAsset);
      else { setEditAssetForForm(null); setIsSidebarOpen(false); }
    } else {
      toast.info(direction === 'next' ? "Sudah di aset terakhir" : "Sudah di aset pertama halaman ini");
      setEditAssetForForm(null);
      setIsSidebarOpen(false);
    }
  }, [mobileAssets, mobileCurrentPage, currentPage, totalPages, lockAsset, unlockAsset, enqueueOptimistic, rowLocks, sessionId, activity?.id, activity?.nama_kegiatan, setSearchInput, user?.id]);

  // Mode Kamera Penuh — "tinjau aset tersimpan": simpan aset saat ini lalu muat
  // aset yang tersimpan sebelumnya (paling atas daftar) ke form untuk ditinjau/
  // diperbaiki, tanpa keluar dari kamera. Setelah itu tombol ◀/▶ memakai
  // navigasi standar (onSaveAndNavigate) antar aset yang sudah ada.
  const handleCameraReviewSaved = useCallback(async (payload, isEdit, editId, usePatch = false, navigateOnly = false, asalEdit) => {
    // navigateOnly = pindah ke aset sebelumnya TANPA menyimpan aset saat ini
    // (dipakai saat aset baru masih kosong — hindari validasi/simpan).
    if (!navigateOnly) {
      const assetId = isEdit ? editId : buatTempId();
      if (isEdit && editId) {
        setAssets(prev => prev.map(a => a.id === editId ? { ...a, ...payload, thumbnail: payload.photo || a.thumbnail } : a));
        setMobileAssets(prev => prev.map(a => a.id === editId ? { ...a, ...payload, thumbnail: payload.photo || a.thumbnail } : a));
      } else {
        const tempAsset = { ...payload, id: assetId, thumbnail: payload.photo || null, created_at: new Date().toISOString() };
        setAssets(prev => [tempAsset, ...prev]);
        setMobileAssets(prev => [tempAsset, ...prev]);
        setTotalItems(prev => prev + 1);
      }
      const saving = enqueueOptimistic({ tempId: assetId, payload, isEdit, editId: isEdit ? editId : undefined, usePatch, ...asalEdit });
      saving.catch(() => {});
      try { await saving.persisted; } catch (error) {
        saving.discardUncommitted(); // isian tetap di form; lepaskan hanya percobaan gagal commit
        throw error;
      }
    }
    // Aset yang ditinjau = aset terbaru SEBELUM simpan ini (kalau tadi kita
    // meng-edit aset itu sendiri, ambil tetangga di atasnya).
    const target = assets.find(a => a.id !== editId) || null;
    if (!target) { toast.info("Belum ada aset lain untuk ditinjau"); return; }
    // Aset sebelumnya masih PROSES PENYIMPANAN (antrean/temp) → belum bisa
    // dibuka untuk diedit; beri notifikasi yang sesuai.
    const st = syncStatuses[target.id]?.status;
    if (apakahTempId(String(target.id)) || st === "queued" || st === "saving" || st === "failed") {
      toast.info("Aset sebelumnya masih dalam proses penyimpanan — tunggu sebentar lalu coba lagi.");
      return;
    }
    const lock = rowLocks[target.id];
    if (lock && lock.session_id !== sessionId) { toast.error(`Aset sedang diedit oleh ${lock.user_name}`); return; }
    const locked = await lockAsset(target.id);
    if (locked) setEditAssetForForm(target);
    else toast.error("Aset sedang dikunci pengguna lain");
  }, [assets, lockAsset, enqueueOptimistic, rowLocks, sessionId, syncStatuses]);

  const handleDelete = useCallback(async id => {
    // Aset yang BELUM tersinkron (id "temp_") → batalkan dari antrean simpan.
    // JANGAN kirim DELETE (id itu tak ada di server) — itu gagal lalu CREATE-nya
    // tetap lolos belakangan → "aset hantu". dismissSync membuang baris temp +
    // item antrean + salinan persist sekaligus.
    if (apakahTempId(String(id))) {
      const ok = await confirm({
        title: "Batalkan Aset", description: "Aset ini belum tersimpan ke server. Batalkan penambahannya?",
        confirmLabel: "Batalkan", variant: "danger",
      });
      if (!ok) return false;
      dismissSync(id);
      toast.success("Dibatalkan");
      return true;
    }
    const ok = await confirm({
      title: "Hapus Aset",
      description: "Aset ini akan dihapus permanen. Lanjutkan?",
      confirmLabel: "Hapus",
      variant: "danger",
    });
    if (!ok) return false;
    // Hapus butuh koneksi (belum ada antrean hapus offline). Tanpa guard ini,
    // saat offline axios.delete gagal → refetch menyajikan snapshot yang masih
    // berisi baris tadi → baris "muncul lagi" & hapus hilang diam-diam.
    if (!isOnlineRef.current) {
      toast.error("Hapus aset memerlukan koneksi internet. Coba lagi saat online.");
      return false;
    }
    setIsDeleting(id);
    // Optimistis: baris langsung HILANG dari layar (tak perlu tunggu server /
    // refresh manual). refreshData() di bawah hanya rekonsiliasi hitungan.
    setAssets(prev => prev.filter(a => a.id !== id));
    mobilePageCache.removeRow(id);
    setMobileAssets(prev => prev.filter(a => a.id !== id));
    setTotalItems(prev => Math.max(0, prev - 1));
    setSelectedAssets(prev => { if (!prev.has(id)) return prev; const n = new Set(prev); n.delete(id); return n; });
    try {
      await axios.delete(`${API}/assets/${id}`);
      if (activity?.id) removeSnapshotAsset(activity.id, id, user?.id);
      toast.success("Dihapus");
      // Rekonsiliasi jendela yang terlihat (halaman kosong ikut dijepit) —
      // refresh biasa meruntuhkan daftar HP ke satu halaman dan melempar gulir.
      refreshDataRef.current(undefined, { refreshWindow: true });
      return true; // pemanggil (mis. popup peta) perlu tahu hapus benar terjadi
    } catch (err) {
      toast.error(getApiError(err, "Gagal hapus"));
      refreshDataRef.current(); // rollback: muat ulang agar baris kembali bila hapus gagal
      return false;
    } finally { setIsDeleting(null); }
  }, [confirm, activity?.id, user?.id, dismissSync, mobilePageCache]);

  // Kartu Inventarisasi — riwayat pengesahan lintas kegiatan per identitas aset.
  // kode_satker kegiatan aktif ikut dikirim agar riwayat dibatasi pada satuan
  // kerja yang sama (identitas aset yang sama di satker lain tidak tampil).
  const handleOpenKartu = useCallback((asset) => {
    if (!asset) return;
    setKartuIdentity({
      kode_register: asset.kode_register || "",
      asset_code: asset.asset_code || "",
      NUP: asset.NUP || "",
      asset_name: asset.asset_name || "",
      kode_satker: activity?.kode_satker || "",
      nama_satker: activity?.nama_satker || "",
    });
  }, [activity?.kode_satker, activity?.nama_satker]);

  // Timeline Aset lintas modul — cukup id; identitas & saudara dicari backend.
  const handleOpenTimeline = useCallback((assetId) => {
    if (assetId) setTimelineAssetId(assetId);
  }, []);

  // Tempatkan aset pada ruangan di denah. Lokasi yang BERLAKU diambil dulu
  // supaya peta terbuka di posisi sekarang dan tombol "Cabut Penempatan"
  // hanya muncul bila memang ada penempatan — respons daftar tak memuatnya.
  // Aset yang BELUM ditempatkan tapi sudah punya koordinat GPS diumpankan
  // sebagai `titikAwal`: peta terbuka tepat di posisinya dan langsung
  // terdeteksi, bukan kosong di pusat kawasan menunggu diklik manual.
  const handleOpenLokasiDenah = useCallback(async (assetId, namaAset, form = {}) => {
    if (!assetId) return;
    const sesi = ++urutanLokasiDenahRef.current;
    try {
      const r = await axios.get(`${API}/assets/${assetId}?exclude_media=true`);
      if (sesi !== urutanLokasiDenahRef.current) return;
      const lokasi = r.data?.lokasi_spasial || null;
      const version = Number(r.data?.version) || 1;
      if (form.version != null && form.version !== version) {
        toast.error("Data aset sudah berubah. Simpan salinan isian Anda lalu muat ulang form sebelum membuka denah.");
        return;
      }
      const sumber = form.version == null ? r.data : form;
      const p = titikSah([sumber.koordinat_longitude, sumber.koordinat_latitude]);
      setLokasiDenahAset({ id: assetId, sesi, nama: namaAset || "Aset", lokasi,
        titik: p ? [p.lon, p.lat] : null, version,
        onSaved: (lokasiBaru, respons) => {
          if (!respons?.asset) return;
          const fresh = { ...respons.asset, activity_id: r.data.activity_id };
          handleRowSynced(assetId, fresh, true);
          setEditAssetForForm(a => a?.id === assetId ? { ...a, ...fresh } : a);
          form.onSaved?.(fresh);
        } });
    } catch {
      if (sesi === urutanLokasiDenahRef.current) toast.error("Lokasi terbaru gagal dimuat. Periksa jaringan lalu buka denah kembali.");
    }
  }, [handleRowSynced]);

  // === UI HANDLERS ===
  const handleAnalyticsToggle = useCallback(() => setAnalyticsOpen(prev => !prev), []);
  const handleAuditToggle = useCallback(() => setAuditOpen(prev => !prev), []);
  const handleViewAssetAudit = useCallback((assetId, assetCode) => { setAuditAssetId(assetId); setAuditAssetCode(assetCode); setAuditOpen(true); }, []);
  const handleClearAuditFilter = useCallback(() => { setAuditAssetId(""); setAuditAssetCode(""); }, []);

  const handleAnalyticsDragStart = useCallback((e) => {
    e.preventDefault(); e.stopPropagation();
    isDragging.current = true;
    dragStartY.current = e.touches ? e.touches[0].clientY : e.clientY;
    dragStartHeight.current = analyticsPanelHeight;
    const onMove = (ev) => { if (!isDragging.current) return; const clientY = ev.touches ? ev.touches[0].clientY : ev.clientY; const delta = clientY - dragStartY.current; setAnalyticsPanelHeight(Math.max(150, Math.min(500, dragStartHeight.current + delta))); };
    const onEnd = () => { isDragging.current = false; document.removeEventListener("mousemove", onMove); document.removeEventListener("mouseup", onEnd); document.removeEventListener("touchmove", onMove); document.removeEventListener("touchend", onEnd); };
    document.addEventListener("mousemove", onMove); document.addEventListener("mouseup", onEnd);
    document.addEventListener("touchmove", onMove, { passive: false }); document.addEventListener("touchend", onEnd);
  }, [analyticsPanelHeight]);

  const handlePrintCard = useCallback(async assetId => {
    const progress = makeDownloadProgress("kartu inventaris");
    try {
      const r = await axios.get(`${API}/assets/${assetId}/card`, { responseType: 'blob', onDownloadProgress: progress.onDownloadProgress });
      const blob = new Blob([r.data], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const newWindow = window.open(url, '_blank');
      if (!newWindow) { const a = document.createElement('a'); a.href = url; a.download = `kartu_inventaris_${assetId}.pdf`; document.body.appendChild(a); a.click(); document.body.removeChild(a); progress.success("Kartu inventaris berhasil diunduh"); }
      else progress.success("Kartu inventaris berhasil dibuat (ukuran KTP)");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) { console.error('Print card error:', err); progress.error(getApiError(err, "Gagal cetak kartu")); }
  }, []);

  // ── Cetak Stiker Label BMN (3 ukuran × A4/A3, ikut filter aktif) ──
  const [stikerOpen, setStikerOpen] = useState(false);
  const handleCetakStiker = useCallback(() => setStikerOpen(true), []);
  // Daftar id terpilih dibekukan sebagai array agar dialog stiker tak
  // memuat-ulang rekap ukurannya tiap render (Set baru = referensi baru).
  const idsTerpilih = useMemo(() => Array.from(selectedAssets), [selectedAssets]);
  const buildStikerParams = useCallback(() => {
    const params = new URLSearchParams();
    if (debouncedSearch) params.append("search", debouncedSearch);
    if (activity?.id) params.append("activity_id", activity.id);
    buildFilterParams(params);
    return params;
  }, [debouncedSearch, activity, buildFilterParams]);

  // Seleksi aktif → cetak HANYA aset yang ditandai (bisa lintas halaman lewat
  // "Pilih semua N aset"); tanpa seleksi → seisi halaman seperti sebelumnya.
  const handlePrintBulkCards = useCallback(async () => {
    const ids = idsCetakKartu(selectedAssets, assets);
    if (ids.length === 0) { toast.error("Tidak ada aset untuk dicetak"); return; }
    // Plafon dicek DI SINI, sebelum permintaan dikirim — server juga menolak,
    // tetapi tolakannya memakan satu jatah rate-limit (3/menit) yang lalu
    // menghalangi percobaan berikutnya yang sudah dipersempit dengan benar.
    const galatPlafon = galatPlafonKartu(ids.length);
    if (galatPlafon) { toast.error(galatPlafon); return; }
    const progress = makeDownloadProgress(`${ids.length} kartu inventaris`);
    try {
      const r = await axios.post(`${API}/assets/cards/bulk`, ids, { responseType: 'blob', onDownloadProgress: progress.onDownloadProgress });
      const url = URL.createObjectURL(new Blob([r.data]));
      const newWindow = window.open(url, '_blank');
      if (!newWindow) { const a = document.createElement('a'); a.href = url; a.download = `kartu_inventaris_massal_${ids.length}.pdf`; document.body.appendChild(a); a.click(); document.body.removeChild(a); progress.success(`${ids.length} kartu inventaris berhasil diunduh`); }
      else progress.success(`${ids.length} kartu inventaris berhasil dibuat`);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      console.error('Bulk print error:', err);
      // BUKAN getApiError: permintaan ini `responseType: 'blob'`, jadi badan
      // galatnya pun Blob dan `.detail` selalu undefined — alasan penolakan
      // server (plafon, rate-limit) tak akan pernah sampai ke layar.
      progress.error(await pesanGalatRespons(err, "Gagal cetak kartu massal"));
    }
  }, [assets, selectedAssets]);

  const [formatEkspor, setFormatEkspor] = useState("");
  const handleExport = useCallback(async (fmt, opsi = {}) => {
    if (!activity?.id) { toast.error("Pilih kegiatan inventarisasi terlebih dahulu"); return; }
    if (totalItems === 0) { toast.error("Tidak ada data aset untuk diexport"); return; }
    setExporting(true);
    try {
      const base = encodeURIComponent(process.env.REACT_APP_BACKEND_URL || '');
      // Berkas ekspor mengikuti filter yang sedang aktif di layar. Sebelumnya
      // hanya activity_id yang dikirim: menyaring daftar ke "Rusak Berat di
      // Gedung A" lalu menekan Ekspor tetap menghasilkan berkas berisi SELURUH
      // aset kegiatan — berkasnya sah, hanya jauh lebih luas dari yang diminta.
      const q = new URLSearchParams();
      if (debouncedSearch) q.append("search", debouncedSearch);
      buildFilterParams(q);
      for (const [kunci, nilai] of Object.entries(opsi)) q.set(kunci, String(nilai));
      const qs = q.toString() ? `&${q.toString()}` : "";
      if (fmt === 'xlsx') {
        // Excel berfoto berat → JOB LATAR (submit→poll→unduh otomatis) agar tak
        // kena timeout ~120s pada dataset besar. CSV tetap sinkron (ringan/stream).
        await exportViaJob(
          `${API}/export/xlsx/async?activity_id=${activity.id}&base_url=${base}${qs}`,
          { label: "Export Excel" }
        );
      } else {
        await downloadFileWithProgress(
          `${API}/export/${fmt}?activity_id=${activity.id}&base_url=${base}${qs}`,
          `inventory_${activity.nama_kegiatan || 'export'}.${fmt}`,
          {
            label: `Export ${fmt.toUpperCase()}`,
            timeout: 300000,
            timeoutMessage: 'Export timeout - data terlalu besar. Coba export dengan filter kategori.',
          }
        );
      }
    } catch (err) {
      console.error('Export error:', err); // toast error sudah ditangani helper
    } finally { setExporting(false); }
  }, [activity, totalItems, debouncedSearch, buildFilterParams]);

  const bukaOpsiEkspor = useCallback(fmt => {
    if (fmt === "csv") return handleExport(fmt);
    if (!activity?.id) { toast.error("Pilih kegiatan inventarisasi terlebih dahulu"); return; }
    if (totalItems === 0) { toast.error("Tidak ada data aset untuk diekspor"); return; }
    if (fmt === "pdf") {
      setMapOpen(false);
      setInventoryMode(false);
      setRekapOpen(true);
      setFokusLaporanAset(ke => ke + 1);
      return;
    }
    setFormatEkspor(fmt);
  }, [activity?.id, totalItems, handleExport]);

  const handlePreviewExecutive = useCallback(() => {
    if (!activity?.id) { toast.error("Pilih kegiatan inventarisasi terlebih dahulu"); return; }
    window.open(authMediaUrl(`${process.env.REACT_APP_BACKEND_URL}/api/inventory-activities/${activity.id}/executive-summary-html`), '_blank');
  }, [activity]);

  // Compute current edit position for navigation.
  // Navigasi form ("Simpan → aset berikutnya") memakai `mobileAssets`, BUKAN
  // `assets`: di layout tabel (≥lg) keduanya berisi halaman yang sama, tetapi
  // di tampilan galeri/kartu (infinite scroll) `mobileAssets` adalah SUPERSET
  // yang memuat baris halaman 2+ sedangkan `assets` beku di halaman 1. Bila
  // indeks dihitung dari `assets`, baris galeri halaman 2+ tak ditemukan
  // (indeks -1) → gerbang tombol Simpan gagal → form jatuh ke jalur tutup +
  // refresh (kolaps ke halaman 1), bukan lanjut ke aset berikutnya.
  const editAssetIndex = useMemo(() => {
    if (!editAssetForForm?.id) return -1;
    return mobileAssets.findIndex(a => a.id === editAssetForForm.id);
  }, [editAssetForForm?.id, mobileAssets]);

  // Tombol Back/Undo browser: jangan keluar aplikasi — tutup overlay teratas
  // dulu, dan bila tak ada, kembali ke daftar kegiatan (tetap di aplikasi).
  const handleAppBack = useCallback(() => {
    if (kartuIdentity) { setKartuIdentity(null); return; }
    if (formatEkspor) { setFormatEkspor(""); return; }
    if (dialogs.import) { closeDialog('import'); return; }
    if (dialogs.userManagement) { closeDialog('userManagement'); return; }
    if (dialogs.categoryManager) { closeDialog('categoryManager'); return; }
    if (dialogs.bulkDelete) { setDialog('bulkDelete', false); return; }
    if (auditOpen) { setAuditOpen(false); return; }
    if (selectedAssets.size > 0) { clearSelection(); return; }
    // Form edit versi mobile adalah overlay (di desktop selalu tampil) — tutup
    // hanya di layar kecil agar tidak mengganggu panel desktop.
    // Ada perubahan belum disimpan → gerbang form (dialog/draf) yang memutuskan.
    const lewatGerbangForm = (aksi) => (formGuardRef.current ? formGuardRef.current(aksi) : aksi());
    if (isSidebarOpen && typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches) {
      lewatGerbangForm(handleFormClose); return;
    }
    if (showAdvancedFilter) { setShowAdvancedFilter(false); return; }
    // Desktop: panel form selalu tampil — keluar ke daftar kegiatan juga lewat gerbang.
    lewatGerbangForm(onBack);
  }, [kartuIdentity, dialogs, formatEkspor, auditOpen, selectedAssets, isSidebarOpen, showAdvancedFilter, closeDialog, setDialog, clearSelection, handleFormClose, setShowAdvancedFilter, onBack]);
  useBackGuard(handleAppBack);

  // === RENDER ===
  // h-screen + overflow-hidden mengunci app-shell tepat setinggi viewport
  // (header + baris h-[calc(100vh-53px)] = 100vh). Tanpa ini, sisa sub-piksel
  // membuat DOKUMEN bisa ter-scroll saat roda mouse di atas header (yang bukan
  // area scroll) → muncul "efek turun sedikit" yang mengganggu.
  return (
    <div
      className="h-screen bg-background text-foreground overflow-hidden"
      onDragEnter={perms.canImport && !dialogs.categoryManager ? handleDragEnter : undefined}
      onDragLeave={perms.canImport && !dialogs.categoryManager ? handleDragLeave : undefined}
      onDragOver={perms.canImport && !dialogs.categoryManager ? handleDragOver : undefined}
      onDrop={perms.canImport && !dialogs.categoryManager ? handleDrop : undefined}
    >
      {/* Drag & Drop Overlay */}
      {isDragOverImport && perms.canImport && !dialogs.categoryManager && (
        <div className="fixed inset-0 z-[90] bg-teal-700/20 backdrop-blur-sm flex items-center justify-center pointer-events-none" data-testid="drag-drop-overlay">
          <div className="bg-card rounded-2xl shadow-2xl border-4 border-dashed border-blue-500 px-12 py-10 flex flex-col items-center gap-3">
            <div className="w-16 h-16 rounded-full bg-blue-100 dark:bg-blue-900/40 flex items-center justify-center">
              <Package className="w-8 h-8 text-blue-600 animate-bounce" />
            </div>
            <p className="text-lg font-bold text-blue-800 dark:text-blue-300">Drop File Import</p>
            <p className="text-sm text-muted-foreground">CSV atau Excel (.xlsx / .xls)</p>
          </div>
        </div>
      )}
      {/* Export progress is surfaced non-blockingly via the download toast
          (downloadFileWithProgress) + BackgroundTaskBar — no redundant
          full-screen blocking overlay. `exporting` still disables the toolbar
          export buttons to prevent double-submits. */}
      {/* HEADER */}
      <DashboardHeader
        activity={activity} user={user} perms={perms}
        onBack={onBack} onLogout={onLogout}
        auditOpen={auditOpen} onAuditToggle={handleAuditToggle}
        onOpenUserManagement={() => openDialog('userManagement')}
        isOnline={isOnline} statusKoneksi={statusKoneksi} wsConnected={wsConnected} onlineUsers={onlineUsers}
        pendingCount={pendingCount} syncing={isSyncing} actionCount={actionCount} onSync={() => flushPending(false)}
        onOpenActionPanel={() => setPanelTindakanOpen(true)}
        dark={dark} toggleDark={toggleDark}
        onShowInfo={onShowInfo}
      />

      <PanelPerluTindakan
        open={panelTindakanOpen} onOpenChange={setPanelTindakanOpen} daftar={daftarTindakan}
        onLihat={lihatTindakan} onUlang={ulangTindakan} onAbaikan={abaikanTindakan}
      />
      <div className="flex h-[calc(100vh-53px)] overflow-x-hidden">
        {/* Toggle Button for Form Panel (Desktop only) */}
        {perms.canEdit && (
          <button
            onClick={() => setFormPanelVisible(prev => !prev)}
            className={`hidden lg:flex fixed top-1/2 -translate-y-1/2 z-50 bg-card border border-border rounded-r-lg items-center justify-center text-muted-foreground hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/30 transition-all shadow-md hover:shadow-lg ${formPanelVisible ? 'border-l-0 w-5 h-14 flex-col' : 'w-7 h-28 flex-col gap-1'}`}
            style={{ left: formPanelVisible ? '319px' : '0px', transition: 'left 0.3s ease' }}
            title={formPanelVisible ? 'Sembunyikan Form' : 'Tampilkan Form Tambah Aset'}
            data-testid="form-panel-toggle"
          >
            {formPanelVisible ? <PanelLeftClose className="w-3.5 h-3.5" /> : (
              <>
                <PanelLeftOpen className="w-3.5 h-3.5" />
                {/* Saat terlipat, sliver diberi label vertikal agar jalan
                    kembali ke form terlihat (audit G6 #13). */}
                <span className="text-[9px] font-bold tracking-wider" style={{ writingMode: 'vertical-rl' }}>FORM</span>
              </>
            )}
          </button>
        )}

        {/* Satu form persisten: draf, tab, media, dan fokus mengikuti resize. */}
        {perms.canEdit && (
            <AssetFormSidebar isDesktop={desktopSelection} panelVisible={formPanelVisible} isOpen={isSidebarOpen} onClose={handleFormClose} activity={activity} categories={categories} editAsset={editAssetForForm} onSubmitSuccess={handleFormSubmitSuccess} onOptimisticSubmit={handleOptimisticSubmit} onSaveAndNavigate={handleSaveAndNavigate} onCameraReviewSaved={handleCameraReviewSaved} onExitToNewAsset={() => setEditAssetForForm(null)} assetIndex={editAssetIndex} totalAssetsInView={mobileAssets.length} hasMoreToLoad={mobileCurrentPage < totalPages} saveQueueLength={queueLength} inventoryMode={inventoryMode} onShowCategoryManager={perms.canManageCategories ? () => openDialog('categoryManager') : undefined} onOpenKartu={handleOpenKartu} onOpenTimeline={handleOpenTimeline} onOpenLokasiDenah={perms.canEdit ? handleOpenLokasiDenah : undefined} closeGuardRef={formGuardRef} />
        )}

        {/* MAIN CONTENT */}
        <main data-testid="asset-main-content" className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden overscroll-y-contain" ref={mainContentRef} style={{ contain: 'layout style', willChange: 'width' }}>
          <div className="p-1.5 sm:p-3 space-y-1.5 sm:space-y-2">
            {/* Banner kegiatan disahkan — seluruh data terkunci */}
            {sealed && (
              <div className="flex items-start gap-2.5 bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-300 dark:border-emerald-700 rounded-xl px-3 py-2" data-testid="sealed-banner">
                <Lock className="w-4 h-4 text-emerald-600 dark:text-emerald-400 flex-shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-emerald-800 dark:text-emerald-300">
                    Kegiatan telah disahkan{activity?.ticket_number ? ` (tiket ${activity.ticket_number})` : ""} — data terkunci
                  </p>
                  <p className="text-xs text-emerald-700/80 dark:text-emerald-400/80">
                    Data aset tidak dapat ditambah, diubah, atau dihapus. Riwayat tercatat di Kartu Inventarisasi.
                  </p>
                </div>
              </div>
            )}
            <StatsBar stats={stats} inventoryMode={inventoryMode} setInventoryMode={setInventoryMode} isOnline={isOnline} pendingCount={pendingCount} snapshotServed={offlineServed} snapshotLastSync={offlineLastSync} />
            {inventoryMode && (
              <InventoryProgressBar
                activityId={activity?.id}
                inventoryStatusFilter={filters.inventoryStatus}
                onFilterChange={handleAdvancedFilterChange}
                onToggleFilter={toggleFilterValue}
                isOnline={isOnline} pendingCount={pendingCount}
                rowLocks={rowLocks} sessionId={sessionId}
                refreshKey={progressRefreshKey}
                snapshotState={snapshotState}
              />
            )}
            <DashboardToolbar
              searchInput={searchInput} setSearchInput={setSearchInput} searchResetKey={searchResetKey} onScanCode={handleScannedCode} onOpenMap={handleMapToggle} mapOpen={mapOpen} categories={categories} filterCategory={filterCategory} setFilterCategory={setFilterCategory}
              activeFilterCount={activeFilterCount} showAdvancedFilter={showAdvancedFilter} setShowAdvancedFilter={setShowAdvancedFilter}
              sortBy={sortBy} setSortBy={setSortBy} exporting={exporting} handleExport={bukaOpsiEkspor}
              handlePreviewExecutive={handlePreviewExecutive} perms={perms} openDialog={openDialog} handlePrintBulkCards={handlePrintBulkCards}
              onCetakStiker={handleCetakStiker} selectedCount={selectedAssets.size}
              assetsCount={assets.length} filters={filters} filterOptions={filterOptions} opsiEselon={opsiEselon} handleAdvancedFilterChange={handleAdvancedFilterChange}
              resetAdvancedFilters={resetAdvancedFilters} handleCategoryReset={handleCategoryReset}
              viewMode={viewMode} setViewMode={gantiViewMode}
              inventoryMode={inventoryMode} setInventoryMode={setInventoryMode}
              onRefreshData={onRefreshData} refreshing={refreshing}
            />

            <BatchOperationStatus operation={batchFlow.operation} busy={batchUpdating || batchFlow.busy} error={batchFlow.error}
              onDismiss={operation => { try { batchFlow.clear(operation); } catch (error) { toast.error(pesanGalatBatch(error)); } }}
              onRefresh={() => batchFlow.refresh().catch(() => {})}
              onResume={perms.canEdit ? lanjutkanOperasiMassal : undefined}
              onReview={tinjauOperasiMassal}
              onAbandon={() => batchFlow.abandonPreparation().catch(error => toast.error(pesanGalatBatch(error)))} />

            {/* Tiga panel (Analytics/Rekapitulasi/Barang Serupa) disatukan jadi
                SATU kontrol segmented menyamping di semua viewport — hemat ruang
                (dulu tiga bar bertumpuk ~120px) & memperlebar area data. Isi
                panel dirender di bawah baris ini saat segmennya aktif. */}
            {/* Tanpa overflow-hidden + margin atas → badge notifikasi bisa
                menjorok keluar tepi atas kotak tanpa terpotong. */}
            {!mapOpen && (
            <div className="flex items-stretch rounded-xl border border-border bg-card shadow-sm divide-x divide-border mt-2" data-testid="panel-segmented">
              {!inventoryMode && (
                <PanelSegment
                  active={analyticsOpen} onClick={handleAnalyticsToggle} testid="chip-analytics"
                  icon={BarChart3} label="Analytics" roundedL
                  activeCls="bg-teal-700 text-white" iconCls="text-blue-600" />
              )}
              {!inventoryMode && (
                <PanelSegment
                  active={rekapOpen} onClick={() => setRekapOpen(p => !p)} testid="chip-rekap"
                  icon={ClipboardList} label="Rekapitulasi"
                  badge={rekapTotal != null ? `${rekapTotal} BMN` : null}
                  badgeCls="bg-teal-700 text-white"
                  activeCls="bg-teal-700 text-white" iconCls="text-blue-600" />
              )}
              <PanelSegment
                active={groupsOpen} onClick={() => setGroupsOpen(p => !p)} testid="chip-groups"
                icon={Layers} label="Barang Serupa" roundedR roundedL={inventoryMode}
                badge={groupsCount ? `${groupsCount} grup` : null}
                badgeCls="bg-violet-600 text-white"
                activeCls="bg-violet-600 text-white" iconCls="text-violet-600" />
            </div>
            )}
            {!inventoryMode && !mapOpen && analyticsOpen && <Suspense fallback={null}><AnalyticsPanel embedded activityId={activity?.id} isOpen={analyticsOpen} onToggle={handleAnalyticsToggle} panelHeight={analyticsPanelHeight} onDragStart={handleAnalyticsDragStart} /></Suspense>}
            {!inventoryMode && !mapOpen && rekapOpen && <Suspense fallback={null}><RekapitulasiPanel embedded activityId={activity?.id} isOpen={rekapOpen} onToggle={() => setRekapOpen(p => !p)} onTotal={setRekapTotal} filterLaporan={filterLaporan} sortBy={sortBy} fokusLaporanAset={fokusLaporanAset} filterAktifCount={activeFilterCount + (debouncedSearch ? 1 : 0)} /></Suspense>}
            {!mapOpen && groupsOpen && <Suspense fallback={null}><AssetGroupsPanel embedded activityId={activity?.id} isOpen={groupsOpen} onToggle={() => setGroupsOpen(p => !p)} onCount={setGroupsCount} onBatchEdit={perms.canEdit ? handleGroupBatchEdit : undefined} /></Suspense>}

            {/* Peta KEEP-ALIVE (di luar ternary): sekali dibuka tetap ter-mount,
                hanya disembunyikan (display:none) saat pindah ke mode lain — posisi
                & data dipertahankan tanpa refetch dari awal. */}
            {mapEverOpened && (
              <div style={{ display: mapOpen ? undefined : "none" }}>
                <Suspense fallback={<div className="py-16 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-teal-600" /></div>}>
                  <AssetMapFullView
                    visible={mapOpen}
                    asetTujuan={asetTujuanPeta}
                    revisiRambu={revisiRambuPeta}
                    activityId={activity?.id}
                    ownerId={user?.id}
                    activityName={activity?.nama_kegiatan}
                    onClose={() => setMapOpen(false)}
                    canEdit={perms.canEdit}
                    onEditAsset={perms.canEdit ? handleEdit : undefined}
                    onAssetUpdated={updated => onWsAssetChange("asset_updated", updated)}
                    onDeleteAsset={perms.canDelete ? handleDelete : undefined}
                    onSaveCoords={handleMapCoordsSave}
                    onSaveGroupCoords={handleMapGroupCoordsSave}
                    onSaveMarkerStyle={handleMapMarkerSave}
                    buildParams={buildMapParams}
                    clientFilter={mapClientFilter}
                    // Kata kunci berubah → peta dibawa ke hasilnya. Sengaja HANYA
                    // pencarian: filter lain tak boleh mengacak posisi/zoom.
                    fitKey={debouncedSearch}
                    activeFilterCount={activeFilterCount + (debouncedSearch ? 1 : 0)}
                    selectedIds={selectedAssets}
                    onQuickAdd={perms.canEdit ? handleQuickAddPeta : undefined}
                    onSelectionChange={perms.canEdit ? setSelectedAssets : undefined}
                    onBatchEditSelected={perms.canEdit ? handleMapBatchEdit : undefined}
                    onShare={perms.canEdit && activity?.id
                      ? (lingkup) => { setShareScope(lingkup); setShareMapOpen(true); }
                      : undefined}
                  />
                </Suspense>
              </div>
            )}
            {shareMapOpen && (
              <Suspense fallback={null}>
                <BagikanPetaDialog open={shareMapOpen} onClose={() => setShareMapOpen(false)}
                  activity={activity} lingkup={shareScope} />
              </Suspense>
            )}
            {mapOpen ? null : pageLoading && !assets.length ? (
              <ListLoadingSkeleton rows={6} message={loadingMessage} variant={viewMode} />
            ) : assets.length === 0 ? (
              (offlineTanpaData && !isOnline) ? (
                /* Offline dan data kegiatan ini belum tersimpan di perangkat —
                   BUKAN berarti kegiatan kosong (F7). Jangan tawarkan
                   "Tambah aset pertama" yang menyesatkan. */
                <div className="text-center py-16 px-4" data-testid="empty-offline-no-data">
                  <WifiOff className="w-12 h-12 mx-auto mb-3 text-muted-foreground" />
                  <p className="text-foreground/80 font-medium mb-1">Data kegiatan ini belum tersedia offline</p>
                  <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                    Daftar aset tidak bisa ditampilkan karena perangkat sedang offline dan data
                    kegiatan ini belum pernah disimpan di sini. Hubungkan internet, lalu buka
                    kegiatan ini sekali: di HP data disiapkan otomatis, di komputer aktifkan
                    Mode Inventarisasi.
                  </p>
                </div>
              ) : (activeFilterCount > 0 || searchInput.trim()) ? (
                /* Filter/pencarian aktif → hasil kosong, bukan berarti belum ada aset */
                <div className="text-center py-16" data-testid="empty-filtered">
                  <Package className="w-12 h-12 mx-auto mb-3 text-muted-foreground" />
                  <p className="text-muted-foreground mb-3">Tidak ada aset yang cocok dengan filter</p>
                  <Button
                    variant="outline" size="sm"
                    onClick={resetAllFilters}
                    data-testid="empty-reset-filter-btn"
                  >
                    Reset filter
                  </Button>
                </div>
              ) : (
                /* Benar-benar belum ada aset pada kegiatan ini */
                <div className="text-center py-16" data-testid="empty-no-assets">
                  <Package className="w-12 h-12 mx-auto mb-3 text-muted-foreground" />
                  <p className="text-foreground/80 font-medium mb-1">Belum ada aset</p>
                  <p className="text-xs text-muted-foreground mb-3">Tambah aset pertama untuk kegiatan ini.</p>
                  {perms.canEdit && (
                    <Button
                      size="sm" className="bg-teal-700 hover:bg-teal-800 text-white gap-1"
                      onClick={() => { setEditAssetForForm(null); setIsSidebarOpen(true); }}
                      data-testid="empty-add-asset-btn"
                    >
                      <Plus className="w-4 h-4" />Tambah Aset
                    </Button>
                  )}
                </div>
              )
            ) : (<div className="relative">
              {/* Skeleton overlay for page-size / pagination / filter / sort
                  requests. The relative wrapper scopes it to the list area
                  (previously inset-0 resolved against the viewport because
                  no ancestor was positioned). */}
              {pageLoading && (
                <ListLoadingSkeleton rows={Math.min(pageSize, 10)} message={loadingMessage} variant={viewMode} overlay />
              )}

              {selectedAssets.size > 0 && (<>
                {/* Toolbar seleksi — tampil di SEMUA viewport (HP/tablet/desktop):
                    hitungan + pilih-semua/kosongkan + buka-tutup Ubah Massal. */}
                {perms.canEdit && (
                  <SelectionToolbar count={selectedAssets.size} expanded={showBatchPanel}
                    onSelectAll={toggleSelectAllVisible} onClear={clearSelection} disabled={batchUpdating || batchFlow.busy}
                    onTogglePanel={() => showBatchPanel ? tutupPanelMassal() : setShowBatchPanel(true)} />
                )}
                {visibleSelection.all && totalItems > visibleSelection.total && (
                  <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-1.5 flex items-center justify-between text-xs">
                    <span className="text-amber-800 dark:text-amber-300">{visibleSelection.count} aset di tampilan ini dipilih. Total ada <b>{totalItems}</b> aset.</span>
                    <button onClick={selectAllPages} className="text-blue-600 dark:text-blue-400 hover:underline font-semibold ml-2" data-testid="select-all-pages-btn">Pilih semua {totalItems} aset</button>
                  </div>
                )}
                {/* Sembunyikan tanpa unmount agar isian massal tidak hilang. */}
                {perms.canEdit && (
                  <div id="asset-batch-panel" hidden={!showBatchPanel}>
                    <Suspense fallback={null}>
                      <BatchEditPanel key={batchDraftRevision} attached selectedCount={selectedAssets.size} categories={categories} onPrepare={async (updates, ids, versions) => { const plan = await batchFlow.plan(ids, updates, versions); return { ...plan, context: lingkupPermintaan, metadata: { ...plan.metadata, activityName: activity?.nama_kegiatan } }; }} onApply={handleBatchUpdate} onClose={tutupPanelMassal} updating={batchUpdating || batchFlow.busy || batchNeedsReview} activity={activity} assets={[...assets, ...mobileAssets]} selectedAssets={selectedAssets} />
                    </Suspense>
                  </div>
                )}
              </>)}

              {/* Pembungkus drag-to-select: containerProps menangkap tekan-geser
                  lintas kotak select (mouse). */}
              <div ref={daftarContentRef} {...(perms.canEdit ? dragSelectProps : {})}>
              {viewMode === 'gallery' ? (
                <AssetGalleryView daftarkanGulir={daftarkanGulir} onAssetUpdated={updated => onWsAssetChange("asset_updated", updated)} onVisibleAssets={mobilePageCache.setVisible} assets={mobileAssets} editId={editAssetForForm?.id} onOpenMap={bukaLokasiAset} onEdit={perms.canEdit ? handleEdit : undefined} onDelete={perms.canDelete ? handleDelete : undefined} onPrintCard={handlePrintCard} onLoadMore={pageLoading ? undefined : loadMoreMobile} onLoadPrev={pageLoading ? undefined : loadPrevMobile} hasPrev={mobileFirstPage > 1} loadingPage={mobileLoading} hasMore={mobileCurrentPage < totalPages} totalItems={totalItems} rowLocks={rowLocks} currentSessionId={sessionId} selectedAssets={selectedAssets} onToggleSelect={perms.canEdit ? toggleSelectAsset : undefined} />
              ) : (<>
                <div className="relative hidden lg:block">
                  <TooltipProvider>
                    <VirtualizedAssetTable daftarkanGulir={daftarkanGulir} assets={assets} editId={editAssetForForm?.id} onOpenMap={bukaLokasiAset} onEdit={perms.canEdit ? handleEdit : undefined} onDelete={perms.canDelete ? handleDelete : undefined} onPrintCard={handlePrintCard} onOpenKartu={handleOpenKartu} onViewAudit={handleViewAssetAudit} onOpenPhoto={setPhotoLightboxAsset} pageSize={pageSize} rowLocks={rowLocks} currentSessionId={sessionId} syncStatuses={syncStatuses} onRetrySync={retrySync} onDismissSync={dismissSync} selectedAssets={selectedAssets} onToggleSelect={perms.canEdit ? toggleSelectAsset : undefined} onToggleSelectAll={perms.canEdit ? toggleSelectAll : undefined} />
                  </TooltipProvider>
                </div>
                <div className="lg:hidden">
                  <VirtualizedMobileCards daftarkanGulir={daftarkanGulir} onVisibleAssets={mobilePageCache.setVisible} onLoadPrev={pageLoading ? undefined : loadPrevMobile} hasPrev={mobileFirstPage > 1} assets={mobileAssets} editId={editAssetForForm?.id} onOpenMap={bukaLokasiAset} onEdit={perms.canEdit ? handleEdit : undefined} onDelete={perms.canDelete ? handleDelete : undefined} onOpenKartu={handleOpenKartu} onViewAudit={handleViewAssetAudit} onPrintCard={handlePrintCard} onOpenPhoto={setPhotoLightboxAsset} onLoadMore={pageLoading ? undefined : loadMoreMobile} loadingPage={mobileLoading} hasMore={mobileCurrentPage < totalPages} totalItems={totalItems} rowLocks={rowLocks} currentSessionId={sessionId} syncStatuses={syncStatuses} onRetrySync={retrySync} onDismissSync={dismissSync} selectedAssets={selectedAssets} onToggleSelect={perms.canEdit ? toggleSelectAsset : undefined} />
                </div>
                <div className="hidden lg:block">
                  <AssetPagination currentPage={currentPage} totalPages={totalPages} totalItems={totalItems} pageSize={pageSize} setPageSize={setPageSize} goToPage={goToPage} />
                </div>
              </>)}
              </div>
            </div>)}
          </div>
        </main>

        <Suspense fallback={null}><AuditLogPanel activityId={activity?.id} isOpen={auditOpen} onToggle={handleAuditToggle} selectedAssetId={auditAssetId} selectedAssetCode={auditAssetCode} onClearAssetFilter={handleClearAuditFilter} /></Suspense>


        {/* Scroll to Top Button */}
        <ScrollToTop scrollRef={mainContentRef} />
      </div>

      <BulkDeleteDialog open={dialogs.bulkDelete} onClose={v => setDialog('bulkDelete', v)} activityId={activity?.id} activityName={activity?.nama_kegiatan} totalItems={totalItems} filterAktif={activeFilterCount > 0 || !!searchInput.trim()} onSuccess={() => refreshData(1)} />
      <CategoryManagerDialog open={dialogs.categoryManager} onClose={v => setDialog('categoryManager', v)} categories={categories} onCategoriesChanged={doFetchCategories} />
      <CetakStikerDialog open={stikerOpen} onOpenChange={setStikerOpen}
        buildParams={buildStikerParams} totalItems={totalItems} pageAssets={assets}
        selectedIds={idsTerpilih} />
      <Suspense fallback={null}>
        {formatEkspor && <OpsiEksporAset format={formatEkspor} onTutup={() => setFormatEkspor("")}
          onEkspor={(format, opsi) => { setFormatEkspor(""); handleExport(format, opsi); }} />}
        {dialogs.import && <LazyImportDialog open={dialogs.import} onClose={handleImportClose} onSuccess={() => { clearDropFile(); refreshData(1); doFetchCategories(); }} activityId={activity?.id} preloadFile={dropFile} />}
        {dialogs.userManagement && <LazyUserManagementDialog open={dialogs.userManagement} onClose={() => closeDialog('userManagement')} currentUser={user} />}
        {kartuIdentity && <LazyKartuInventarisasiDialog open={!!kartuIdentity} identity={kartuIdentity} onClose={() => setKartuIdentity(null)} />}
        {timelineAssetId && <LazyAssetTimelineDialog open={!!timelineAssetId} assetId={timelineAssetId} onClose={() => setTimelineAssetId(null)} />}
        {lokasiDenahAset && (
          <LazyLokasiDenahDialog
            key={lokasiDenahAset.sesi}
            judul={lokasiDenahAset.nama}
            judulDialog="Lokasi Aset di Denah"
            petunjuk="klik peta untuk menempatkan aset; ruangan/gedung terdeteksi otomatis."
            labelHapus="Cabut Penempatan"
            pesanSimpan="Penempatan aset tersimpan"
            pesanHapus="Penempatan aset dicabut"
            submitUrl={`${API}/assets/${lokasiDenahAset.id}/lokasi-spasial`}
            lokasiAwal={lokasiDenahAset.lokasi}
            titikAwal={lokasiDenahAset.titik}
            version={lokasiDenahAset.version}
            onSaved={lokasiDenahAset.onSaved}
            onClose={() => { ++urutanLokasiDenahRef.current; setLokasiDenahAset(null); }}
          />
        )}
        {/* Lightbox foto dari baris mode list (tabel/kartu HP) — sama seperti galeri & popup peta. */}
        {photoLightboxAsset && <PhotoLightbox onAssetUpdated={updated => onWsAssetChange("asset_updated", updated)} asset={photoLightboxAsset} onClose={() => setPhotoLightboxAsset(null)} onEdit={perms.canEdit ? handleEdit : undefined} siblings={mobileAssets?.length ? mobileAssets : assets} onSelectAsset={setPhotoLightboxAsset} />}
      </Suspense>
      {confirmDialog}

      {/* MOBILE FAB — placed at the root level (outside <main> and its `contain:
          layout style` / `will-change: width` ancestors) so `position: fixed`
          is anchored to the viewport, not the scroll container. Previously
          the button scrolled away with the content on mobile because a
          containing-block ancestor trapped the fixed position. */}
      {perms.canEdit && (
        <div className="fixed bottom-6 right-6 z-30 lg:hidden print:hidden">
          <Button
            onClick={() => { setEditAssetForForm(null); setIsSidebarOpen(true); }}
            className="h-14 w-14 rounded-full shadow-xl bg-teal-700 hover:bg-teal-800 p-0"
            aria-label="Tambah Aset"
            data-testid="mobile-add-asset-fab"
          >
            <Plus className="w-6 h-6" />
          </Button>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// MAIN EXPORT - Wrapper Component with Activity Flow
// ============================================================================
export default function DashboardPage({ user, onLogout, dark, toggleDark, onShowInfo, onShowModules }) {
  // Kegiatan tersimpan langsung dipakai saat reload — dulu `null` dulu, sehingga
  // halaman Pilih Kegiatan sempat ter-mount sekejap dan menembakkan 5 request
  // (termasuk agregasi seluruh aset satker) yang langsung dibuang. Salinan
  // hanya dipakai bila milik AKUN YANG SAMA: logout otomatis sengaja
  // menyisakan kegiatan terakhir, dan akun lain di peramban yang sama tak boleh
  // sekejap pun melihat kegiatan milik orang lain. Server tetap disegarkan di
  // latar (efek di bawah) — status pengesahan dsb. menyusul tanpa reload.
  const [selectedActivity, setSelectedActivity] = useState(() => bacaKegiatanTersimpan(user?.id));

  useEffect(() => {
    const storedId = localStorage.getItem('currentActivityId');
    if (storedId) {
      // Pengguna sempat memilih Kembali/kegiatan lain selama request berjalan
      // → jawaban usang tak boleh membawanya kembali ke kegiatan ini.
      const masihBerlaku = () => localStorage.getItem('currentActivityId') === storedId;
      axios.get(`${API}/inventory-activities/${storedId}`)
        .then(r => {
          if (!masihBerlaku()) return;
          // Objek identik dipertahankan: identitas baru memicu muat ulang
          // daftar tanpa ada yang berubah.
          setSelectedActivity(prev => (prev && JSON.stringify(prev) === JSON.stringify(r.data) ? prev : r.data));
          simpanKegiatanTersimpan(r.data, user?.id);
        })
        .catch((err) => {
          if (!masihBerlaku()) return;
          // Offline reload (no server response) atau gangguan SEMENTARA
          // (5xx saat deploy, 429, 401 sesi habis → interceptor yang logout):
          // tetap pakai salinan agar dashboard — dan snapshot luringnya — tetap
          // terbuka. Hanya jawaban PASTI (kegiatan tak ada / bukan hak akun
          // ini) yang menghapus pilihan.
          const status = err?.response?.status;
          if (![400, 403, 404, 410].includes(status)) {
            const cadangan = cadanganKegiatanLuring(storedId, user?.id);
            if (cadangan) { setSelectedActivity(prev => prev || cadangan); return; }
          }
          hapusKegiatanTersimpan();
          setSelectedActivity(null);
        });
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- sekali saat mount, seperti sebelumnya

  const handleSelectActivity = (activity) => {
    setSelectedActivity(activity);
    // Cached copy lets an offline reload reopen this activity's dashboard
    simpanKegiatanTersimpan(activity, user?.id);
  };

  const handleBack = () => { setSelectedActivity(null); hapusKegiatanTersimpan(); };
  const handleLogout = () => { hapusKegiatanTersimpan(); onLogout(); };

  // Re-fetch the active activity after pengesahan so the sealed banner + write-lock
  // gating (driven by activity.status_pengesahan) kick in without a full reload.
  const handleActivityRefresh = useCallback(async () => {
    const id = selectedActivity?.id;
    if (!id) return;
    try {
      const r = await axios.get(`${API}/inventory-activities/${id}`);
      setSelectedActivity(r.data);
      simpanKegiatanTersimpan(r.data, user?.id);
    } catch {
      // Non-fatal: keep the current activity object if the refresh fails.
    }
  }, [selectedActivity?.id, user?.id]);

  if (!selectedActivity) return <ActivitySelectionPage user={user} onLogout={handleLogout} onSelectActivity={handleSelectActivity} onShowInfo={onShowInfo} onShowModules={onShowModules} />;
  return <AssetManagementPage user={user} onLogout={handleLogout} activity={selectedActivity} onBack={handleBack} onActivityRefresh={handleActivityRefresh} dark={dark} toggleDark={toggleDark} onShowInfo={onShowInfo} />;
}
