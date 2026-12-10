import React, { useState, useEffect, useRef } from "react";
import axios from "axios";
import { toast } from "sonner";
import { downloadFileWithProgress } from "../../../lib/downloadFile";
import {
  Download, BarChart3, BookOpen, FileText, Shield, FileWarning,
  CheckCircle2, XCircle, AlertTriangle, Loader2,
  Package, Check, FileType2
} from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import BookingNomorButton from "@/components/persuratan/BookingNomorButton";
import { objekFilter } from "@/hooks/useAssetFilters";

const API = (process.env.REACT_APP_BACKEND_URL || "http://localhost:8001") + "/api";

const dbhiItems = [
  { type: "kondisi-baik", label: "Kondisi Baik", icon: CheckCircle2,
    activeClass: "bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-900/30 dark:border-emerald-700 dark:text-emerald-300 dark:hover:bg-emerald-900/50",
    badgeClass: "bg-emerald-100 dark:bg-emerald-800/50",
    path: d => d.ditemukan?.kondisi_baik?.count },
  { type: "kondisi-rusak-ringan", label: "Rusak Ringan", icon: AlertTriangle,
    activeClass: "bg-amber-50 border-amber-200 text-amber-700 hover:bg-amber-100 dark:bg-amber-900/30 dark:border-amber-700 dark:text-amber-300 dark:hover:bg-amber-900/50",
    badgeClass: "bg-amber-100 dark:bg-amber-800/50",
    path: d => d.ditemukan?.kondisi_rusak_ringan?.count },
  { type: "kondisi-rusak-berat", label: "Rusak Berat", icon: XCircle,
    activeClass: "bg-red-50 border-red-200 text-red-700 hover:bg-red-100 dark:bg-red-900/30 dark:border-red-700 dark:text-red-300 dark:hover:bg-red-900/50",
    badgeClass: "bg-red-100 dark:bg-red-800/50",
    path: d => d.ditemukan?.kondisi_rusak_berat?.count },
  { type: "berlebih", label: "Berlebih", icon: FileWarning,
    activeClass: "bg-purple-50 border-purple-200 text-purple-700 hover:bg-purple-100 dark:bg-purple-900/30 dark:border-purple-700 dark:text-purple-300 dark:hover:bg-purple-900/50",
    badgeClass: "bg-purple-100 dark:bg-purple-800/50",
    path: d => d.berlebih?.count },
  { type: "tidak-ditemukan", label: "Tidak Ditemukan", icon: XCircle,
    activeClass: "bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100 dark:bg-rose-900/30 dark:border-rose-700 dark:text-rose-300 dark:hover:bg-rose-900/50",
    badgeClass: "bg-rose-100 dark:bg-rose-800/50",
    path: d => d.tidak_ditemukan?.count },
  { type: "kesalahan-pencatatan", label: "Kesalahan Pencatatan", icon: FileWarning,
    activeClass: "bg-orange-50 border-orange-200 text-orange-700 hover:bg-orange-100 dark:bg-orange-900/30 dark:border-orange-700 dark:text-orange-300 dark:hover:bg-orange-900/50",
    badgeClass: "bg-orange-100 dark:bg-orange-800/50",
    path: d => d.tidak_ditemukan?.kesalahan_pencatatan?.count },
  { type: "tidak-ditemukan-lainnya", label: "Tdk Ditemukan Lainnya", icon: XCircle,
    activeClass: "bg-pink-50 border-pink-200 text-pink-700 hover:bg-pink-100 dark:bg-pink-900/30 dark:border-pink-700 dark:text-pink-300 dark:hover:bg-pink-900/50",
    badgeClass: "bg-pink-100 dark:bg-pink-800/50",
    path: d => d.tidak_ditemukan?.tidak_ditemukan_lainnya?.count },
  { type: "sengketa", label: "Sengketa", icon: Shield,
    activeClass: "bg-muted border-border text-foreground hover:bg-muted",
    badgeClass: "bg-muted",
    path: d => d.sengketa?.count },
];

const officialReports = [
  // `docx: true` → tersedia unduhan Word (.docx) editable pada baris "Versi Word".
  { key: "rhi", label: "RHI (Rekapitulasi)", icon: BarChart3, docx: true,
    btn: "bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-300 dark:bg-indigo-700 dark:hover:bg-indigo-600 dark:disabled:bg-indigo-900/50 dark:disabled:text-indigo-400" },
  { key: "bahi", label: "BAHI (Berita Acara)", icon: BookOpen, docx: true,
    btn: "bg-teal-700 hover:bg-teal-800 disabled:bg-teal-300 dark:bg-blue-700 dark:hover:bg-teal-700 dark:disabled:bg-teal-900/50 dark:disabled:text-blue-400" },
  { key: "sp-hasil", label: "SP Hasil", icon: Shield, docx: true,
    btn: "bg-teal-600 hover:bg-teal-700 disabled:bg-teal-300 dark:bg-teal-700 dark:hover:bg-teal-600 dark:disabled:bg-teal-900/50 dark:disabled:text-teal-400" },
  { key: "sp-pelaksanaan", label: "SP Pelaksanaan", icon: FileText, docx: true,
    btn: "bg-cyan-600 hover:bg-cyan-700 disabled:bg-cyan-300 dark:bg-cyan-700 dark:hover:bg-cyan-600 dark:disabled:bg-cyan-900/50 dark:disabled:text-cyan-400" },
  { key: "dbkp", label: "DBKP per Golongan", icon: BookOpen, docx: true,
    btn: "bg-violet-600 hover:bg-violet-700 disabled:bg-violet-300 dark:bg-violet-700 dark:hover:bg-violet-600 dark:disabled:bg-violet-900/50 dark:disabled:text-violet-400" },
];

const supportingDocs = [
  // `docx: true` → tombol unduh Word (.docx) editable di samping tombol PDF.
  { key: "berita-acara", label: "BA Tidak Ditemukan", icon: BookOpen, docx: true },
  { key: "sptjm", label: "SPTJM", icon: Shield, docx: true },
  { key: "surat-koreksi", label: "Surat Koreksi", icon: FileWarning, docx: true },
  { key: "daftar-pemegang", label: "Daftar Pemegang Aset", icon: FileText, docx: true },
];

const detailFieldOptions = [
  ["spm", "SPM"], ["perolehan", "Perolehan"], ["kontrak", "Kontrak"],
  ["bast", "BAST"], ["supplier", "Supplier"], ["serial", "S/N"],
];
const kolomOptions = [
  ["kolom_foto", "Foto"], ["kolom_stiker", "Stiker"],
  ["kolom_identitas", "Kode & kategori"], ["kolom_nama", "Nama & merek"],
  ["kolom_tahun", "Tahun"], ["kolom_nilai", "Nilai"], ["kolom_kondisi", "Kondisi"],
  ["kolom_status", "Status (Barang Serupa)"], ["kolom_lokasi", "Lokasi & pengguna"],
  ["kolom_dokumen", "Kelengkapan dokumen"], ["kolom_catatan", "Keterangan"],
  ["kolom_nup", "NUP (Barang Serupa)"], ["kolom_jumlah", "Jumlah (Barang Serupa)"],
  ["kolom_harga_satuan", "Harga satuan (Barang Serupa)"],
  ["kolom_marker_tiang", "Gambar marker tiang"],
];

export const dataGroupOptions = [
  ["", "Biasa (tanpa pengelompokan)"],
  ["kode_1", "Barang level 1 — Golongan"],
  ["kode_2", "Barang level 2 — Bidang"],
  ["kode_3", "Barang level 3 — Kelompok"],
  ["kode_4", "Barang level 4 — Sub Kelompok"],
  ["kode_5", "Barang level 5 — Sub-sub Kelompok"],
  ["lokasi", "Lokasi"], ["pemegang", "Pemegang"], ["spm", "SPM"],
  ["eselon1", "Eselon I"], ["eselon2", "Eselon II"],
  ["eselon3", "Eselon III"], ["eselon4", "Eselon IV"], ["eselon5", "Eselon V"],
  ["supplier", "Supplier"], ["perolehan", "Perolehan"], ["psp", "PSP"],
];

const allBatchItems = [
  { key: "lhi", label: "LHI Lengkap (gabungan)", group: "lhi" },
  { key: "cover", label: "Sampul LHI", group: "lhi" },
  { key: "rhi", label: "RHI", group: "resmi" },
  { key: "bahi", label: "BAHI", group: "resmi" },
  { key: "sp-hasil", label: "SP Hasil", group: "resmi" },
  { key: "sp-pelaksanaan", label: "SP Pelaksanaan", group: "resmi" },
  { key: "dbhi-kondisi-baik", label: "DBHI Kondisi Baik", group: "dbhi" },
  { key: "dbhi-kondisi-rusak-ringan", label: "DBHI Rusak Ringan", group: "dbhi" },
  { key: "dbhi-kondisi-rusak-berat", label: "DBHI Rusak Berat", group: "dbhi" },
  { key: "dbhi-berlebih", label: "DBHI Berlebih", group: "dbhi" },
  { key: "dbhi-tidak-ditemukan", label: "DBHI Tidak Ditemukan", group: "dbhi" },
  { key: "dbhi-kesalahan-pencatatan", label: "DBHI Kesalahan Pencatatan", group: "dbhi" },
  { key: "dbhi-tidak-ditemukan-lainnya", label: "DBHI Tdk Ditemukan Lainnya", group: "dbhi" },
  { key: "dbhi-sengketa", label: "DBHI Sengketa", group: "dbhi" },
  { key: "dbkp", label: "DBKP per Golongan", group: "resmi" },
  { key: "berita-acara", label: "BA Tidak Ditemukan", group: "pendukung" },
  { key: "sptjm", label: "SPTJM", group: "pendukung" },
  { key: "surat-koreksi", label: "Surat Koreksi", group: "pendukung" },
  { key: "daftar-pemegang", label: "Daftar Pemegang Aset", group: "pendukung" },
  { key: "executive-summary", label: "Laporan Eksekutif", group: "pendukung" },
  { key: "executive-grouped", label: "Eksekutif per Barang Serupa", group: "pendukung" },
  { key: "executive-data", label: "Data Aset (semua halaman)", group: "pendukung" },
];

const batchGroupColors = {
  lhi: {
    active: "bg-amber-100 border-amber-300 text-amber-800 dark:bg-amber-900/40 dark:border-amber-600 dark:text-amber-300",
    inactive: "bg-card border-border text-muted-foreground hover:bg-muted",
  },
  resmi: {
    active: "bg-blue-100 border-blue-300 text-blue-800 dark:bg-blue-900/40 dark:border-teal-700 dark:text-blue-300",
    inactive: "bg-card border-border text-muted-foreground hover:bg-muted",
  },
  dbhi: {
    active: "bg-emerald-100 border-emerald-300 text-emerald-800 dark:bg-emerald-900/40 dark:border-emerald-600 dark:text-emerald-300",
    inactive: "bg-card border-border text-muted-foreground hover:bg-muted",
  },
  pendukung: {
    active: "bg-muted border-slate-400 text-foreground dark:border-slate-500",
    inactive: "bg-card border-border text-muted-foreground hover:bg-muted",
  },
};

export default function ReportDownloads({
  filterLaporan = "", filterAktifCount = 0, sortBy = "newest", fokusLaporanAset = 0,
  data, activityId, downloading, onDownloadPDF, onDownloadDBHI, onDownloadDocx, onDownloadDBHIDocx
}) {
  const [batchMode, setBatchMode] = useState(false);
  const [selected, setSelected] = useState(new Set());
  const [batchDownloading, setBatchDownloading] = useState(false);
  const [dataInfo, setDataInfo] = useState(null);
  const [dataDownloading, setDataDownloading] = useState(null);
  const [dataGroupBy, setDataGroupBy] = useState("");
  const [groupedDownloading, setGroupedDownloading] = useState(false);
  const [detailFields, setDetailFields] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("exec_detail_fields") || "[]");
      return new Set(Array.isArray(saved) ? saved : []);
    } catch { return new Set(); }
  });

  const rentangAsetRef = useRef(null);
  useEffect(() => {
    if (fokusLaporanAset) rentangAsetRef.current?.scrollIntoView?.({ block: "start" });
  }, [fokusLaporanAset]);

  // Fetch data page info when component mounts
  useEffect(() => {
    let aktif = true;
    setDataInfo(null);
    if (!activityId) return;
    axios.get(`${API}/inventory-activities/${activityId}/executive-data-info`
              + (filterLaporan ? `?${filterLaporan}` : ""))
      .then(r => { if (aktif) setDataInfo(r.data); })
      .catch(() => { if (aktif) setDataInfo(null); });
    return () => { aktif = false; };
  }, [activityId, filterLaporan]);

  const kolomTeratur = detailFields.has("atur_kolom");
  const fieldDipilih = (key) => detailFields.has(key) ||
    (!kolomTeratur && kolomOptions.some(([kolom]) => kolom === key));
  const toggleDetailField = (key) => {
    setDetailFields(prev => {
      const next = new Set(prev);
      if (kolomOptions.some(([kolom]) => kolom === key) && !next.has("atur_kolom")) {
        next.add("atur_kolom");
        kolomOptions.forEach(([kolom]) => next.add(kolom));
      }
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try { localStorage.setItem("exec_detail_fields", JSON.stringify(Array.from(next))); } catch { /* opsional */ }
      return next;
    });
  };

  const detailFieldsValue = Array.from(detailFields).join(",");

  const handleDownloadDataPage = async (pageNum, startIdx, endIdx, tataLetak) => {
    setDataDownloading(pageNum);
    try {
      const params = new URLSearchParams(filterLaporan);
      params.set("page", String(pageNum));
      params.set("tata_letak", tataLetak);
      params.set("detail_fields", detailFieldsValue);
      params.set("data_group_by", dataGroupBy);
      params.set("sort_by", sortBy);
      await downloadFileWithProgress(
        `${API}/inventory-activities/${activityId}/executive-data-pdf?${params}`,
        `Data_${tataLetak === "marker_khusus" ? "Marker_Khusus" : "Aset"}_${startIdx}-${endIdx}${dataGroupBy ? `_${dataGroupBy}` : ""}_${activityId.substring(0, 8)}.pdf`,
        // Laporan berat: lewat 45 dtk otomatis dilanjutkan di Pusat Unduhan.
        { label: `Data Aset ${startIdx}-${endIdx}`, timeout: 45000 }
      );
    } catch { /* toast error sudah ditangani helper */ } finally {
      setDataDownloading(null);
    }
  };

  const handleDownloadGrouped = async () => {
    setGroupedDownloading(true);
    try {
      // Filter layar + kolom tambahan + Susunan PDF (sama dengan Data Aset).
      const params = new URLSearchParams(filterLaporan);
      if (detailFieldsValue) params.set("detail_fields", detailFieldsValue);
      if (dataGroupBy) params.set("data_group_by", dataGroupBy);
      const query = params.toString();
      await downloadFileWithProgress(
        `${API}/inventory-activities/${activityId}/executive-grouped-pdf${query ? `?${query}` : ""}`,
        `Laporan_Eksekutif_Barang_Serupa${dataGroupBy ? `_${dataGroupBy}` : ""}.pdf`,
        // Laporan paling berat (agregasi semua aset kegiatan): lewat 45 dtk
        // otomatis dilanjutkan di Pusat Unduhan alih-alih gagal timeout.
        { label: "Laporan Eksekutif per Barang Serupa", timeout: 45000 }
      );
    } catch { /* toast error sudah ditangani helper */ } finally {
      setGroupedDownloading(false);
    }
  };

  const toggleSelect = (key) => {
    setSelected(prev => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  };

  const selectAll = () => setSelected(new Set(allBatchItems.map(i => i.key)));
  const selectNone = () => setSelected(new Set());

  const handleBatchDownload = async () => {
    if (selected.size === 0) { toast.error("Pilih minimal satu laporan"); return; }
    setBatchDownloading(true);
    try {
      await downloadFileWithProgress(
        `${API}/inventory-activities/${activityId}/batch-pdf-zip`,
        `Laporan_Batch_${activityId.substring(0, 8)}.zip`,
        { label: `Batch ZIP (${selected.size} laporan)`, method: "post",
          // detail_fields ikut dikirim agar PDF Eksekutif/Data Aset di ZIP
          // memuat kolom tambahan yang sama dgn unduhan tunggal.
          data: { types: Array.from(selected), detail_fields: detailFieldsValue,
                  data_group_by: dataGroupBy, sort_by: sortBy,
                  // Laporan eksekutif di dalam ZIP ikut filter yang sama.
                  filter: objekFilter(filterLaporan) } }
      );
      setBatchMode(false);
      setSelected(new Set());
    } catch { /* toast error sudah ditangani helper */ } finally {
      setBatchDownloading(false);
    }
  };

  return (
    <>
      {/* LHI Section — pengaturan kop/sampul kini terpusat di halaman
          Pengaturan (Universal & per-satker), jadi tombol Sampul di sini
          dihapus. Baris tinggal tombol unduh LHI (utama) + Booking Nomor. */}
      <div className="border-t border-border pt-3 space-y-2">
        <div className="flex gap-2 items-stretch">
          <button data-testid="download-lhi" onClick={() => onDownloadPDF("lhi")} disabled={!!downloading}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-3 bg-gradient-to-r from-teal-600 via-teal-700 to-cyan-700 hover:from-teal-700 hover:via-teal-800 hover:to-cyan-800 disabled:from-teal-300 disabled:via-teal-300 disabled:to-cyan-300 dark:from-teal-700 dark:via-teal-800 dark:to-cyan-800 dark:hover:from-teal-600 dark:hover:via-teal-700 dark:hover:to-cyan-700 text-white rounded-lg text-sm font-semibold transition-all shadow-sm">
            {downloading === "lhi" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            Download LHI Lengkap
          </button>
          <BookingNomorButton modul="inventarisasi" jenisNaskah="Laporan"
            referensi="LHI" kegiatanId={activityId} size="sm"
            className="h-auto justify-center sm:min-w-[140px]" />
        </div>
        <p className="text-[10px] text-muted-foreground text-center">Sampul + BAHI + RHI + 6 DBHI + DBKP + SP Hasil + SP Pelaksanaan</p>
      </div>

      {/* DBHI Buttons */}
      <div className="border-t border-border pt-3">
        <p className="text-xs font-medium text-muted-foreground mb-2 flex items-center gap-1.5">
          <Download className="w-3.5 h-3.5" /> DBHI - Daftar Barang Hasil Inventarisasi
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
          {dbhiItems.map(({ type, label, icon: Icon, activeClass, badgeClass, path }) => {
            const count = path(data) || 0;
            return (
              <button key={type} data-testid={`dbhi-download-${type}`}
                onClick={() => onDownloadDBHI(type, label)}
                disabled={!!downloading || count <= 0}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-all border ${
                  count > 0 ? activeClass : "bg-muted border-border text-muted-foreground cursor-not-allowed"
                }`}>
                {downloading === type ? <Loader2 className="w-3 h-3 animate-spin" /> : <Icon className="w-3 h-3" />}
                <span className="truncate">{label}</span>
                <span className={`ml-auto text-[10px] px-1 rounded ${count > 0 ? badgeClass : 'bg-muted'}`}>{count}</span>
              </button>
            );
          })}
        </div>
        {onDownloadDBHIDocx && (
          <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
            <span className="text-[10px] text-muted-foreground">Versi Word (.docx):</span>
            {dbhiItems.map(({ type, label, path }) => {
              const count = path(data) || 0;
              return (
                <button key={type} data-testid={`dbhi-docx-${type}`}
                  onClick={() => onDownloadDBHIDocx(type, label)} disabled={!!downloading || count <= 0}
                  title={`Unduh DBHI ${label} format Word yang bisa disunting`}
                  className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold transition-colors min-w-0 min-h-0 ${
                    count > 0
                      ? "bg-blue-700 hover:bg-blue-800 dark:bg-blue-800 dark:hover:bg-teal-800 text-white"
                      : "bg-muted border border-border text-muted-foreground cursor-not-allowed"
                  }`}>
                  {downloading === `${type}-docx` ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileType2 className="w-3 h-3" />}
                  <span className="truncate">{label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Official Reports */}
      <div className="border-t border-border pt-3">
        <p className="text-xs font-medium text-muted-foreground mb-2 flex items-center gap-1.5">
          <FileText className="w-3.5 h-3.5" /> Laporan Resmi Inventarisasi
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-1.5 mb-2">
          {officialReports.map(({ key, label, icon: Icon, btn }) => (
            <button key={key} data-testid={`download-${key}`} onClick={() => onDownloadPDF(key)} disabled={!!downloading}
              className={`flex items-center gap-1.5 px-2.5 py-2 ${btn} text-white rounded-lg text-[11px] font-medium transition-colors`}>
              {downloading === key ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Icon className="w-3.5 h-3.5" />}
              {label}
            </button>
          ))}
        </div>
        {onDownloadDocx && officialReports.some(r => r.docx) && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] text-muted-foreground">Versi Word (.docx):</span>
            {officialReports.filter(r => r.docx).map(({ key, label }) => (
              <button key={key} data-testid={`download-docx-${key}`} onClick={() => onDownloadDocx(key)} disabled={!!downloading}
                title={`Unduh ${label} format Word yang bisa disunting`}
                className="flex items-center gap-1 px-2 py-1 bg-blue-700 hover:bg-blue-800 disabled:bg-teal-300 dark:bg-blue-800 dark:hover:bg-teal-800 dark:disabled:bg-teal-900/50 dark:disabled:text-blue-400 text-white rounded-md text-[11px] font-semibold transition-colors min-w-0 min-h-0">
                {downloading === `${key}-docx` ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileType2 className="w-3 h-3" />}
                {label.split(" (")[0]}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Executive Summary Section */}
      <div className="border-t border-border pt-3">
        <p className="text-xs font-medium text-muted-foreground mb-2 flex items-center gap-1.5">
          <BarChart3 className="w-3.5 h-3.5" /> Laporan Eksekutif Inventarisasi BMN
        </p>
        {/* Laporan eksekutif MENGIKUTI filter aktif — beri tahu terus terang
            agar tak ada kejutan "kok isinya cuma sebagian". */}
        {filterAktifCount > 0 && (
          <div data-testid="rekap-filter-aktif"
            className="mb-2 flex items-start gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] leading-snug text-amber-800 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-200">
            <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
            <span>
              Mengikuti <strong>{filterAktifCount} filter aktif</strong> — Laporan
              Eksekutif, Barang Serupa, dan Data Aset hanya memuat aset yang lolos
              filter. Dokumen resmi (RHI/BAHI/DBHI/DBKP) tetap memuat seluruh kegiatan.
            </span>
          </div>
        )}
        <div className="space-y-1.5">
          <button data-testid="download-executive-summary" onClick={() => onDownloadPDF("executive-summary")} disabled={!!downloading}
            className="w-full flex items-center justify-center gap-2 px-3 py-2.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 disabled:from-emerald-300 disabled:to-teal-300 dark:from-emerald-700 dark:to-teal-700 dark:hover:from-emerald-600 dark:hover:to-teal-600 text-white rounded-lg text-xs font-semibold transition-all shadow-sm">
            {downloading === "executive-summary" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            Ringkasan Eksekutif (Distribusi, Analisis, Tim)
          </button>
          <button data-testid="download-executive-grouped" onClick={handleDownloadGrouped} disabled={!!downloading || groupedDownloading}
            className="w-full flex items-center justify-center gap-2 px-3 py-2.5 bg-gradient-to-r from-sky-600 to-cyan-600 hover:from-sky-700 hover:to-cyan-700 disabled:from-sky-300 disabled:to-cyan-300 dark:from-sky-700 dark:to-cyan-700 dark:hover:from-sky-600 dark:hover:to-cyan-600 text-white rounded-lg text-xs font-semibold transition-all shadow-sm">
            {groupedDownloading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            Eksekutif per Barang Serupa (PDF)
          </button>
          <div className="rounded-lg border border-border bg-muted/30 p-2.5 space-y-1.5" data-testid="pengaturan-pdf-data-aset">
            <label htmlFor="data-aset-group" className="block text-xs font-medium">Susunan PDF Data Aset &amp; Barang Serupa</label>
            <select id="data-aset-group" data-testid="data-aset-group" value={dataGroupBy}
              onChange={e => setDataGroupBy(e.target.value)}
              disabled={dataDownloading !== null || batchDownloading || groupedDownloading}
              className="w-full min-w-0 min-h-11 rounded-md border border-border bg-background px-2 text-xs text-foreground">
              {dataGroupOptions.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
            {dataInfo && dataInfo.total_assets > 0 && (
              <fieldset className="flex flex-wrap gap-1" data-testid="exec-detail-fields">
                <legend className="mb-1 text-[11px] font-medium">Informasi yang ditampilkan</legend>
                {[
                  ...kolomOptions.filter(([key]) => key !== "kolom_marker_tiang" || dataInfo.ada_marker),
                  ...detailFieldOptions,
                  ...(dataInfo.ada_marker ? [["id_tiang", "ID Tiang"]] : []),
                ].map(([key, label]) => {
                  const checked = fieldDipilih(key);
                  return (
                    <label key={key} data-testid={`detail-field-${key}`}
                      className={`relative flex items-center gap-1 px-2 py-1 rounded text-[11px] cursor-pointer border focus-within:ring-2 focus-within:ring-ring ${checked
                        ? "bg-teal-100 border-teal-300 text-teal-800 dark:bg-teal-900/40 dark:border-teal-600 dark:text-teal-300"
                        : "bg-card border-border text-muted-foreground hover:bg-muted"}`}>
                      <input type="checkbox" checked={checked} onChange={() => toggleDetailField(key)} className="sr-only" />
                      {checked && <Check className="w-2.5 h-2.5" aria-hidden="true" />}
                      {label}
                    </label>
                  );
                })}
              </fieldset>
            )}
            <p className="text-[10px] leading-relaxed text-muted-foreground">
              Berlaku untuk Data Aset dan Eksekutif per Barang Serupa, termasuk dalam ZIP. Filter daftar tetap diikuti.
              {dataGroupBy
                ? " Satu dasar per unduhan; data yang belum diisi tetap ditampilkan. Data Aset: sort daftar berlaku di dalam kelompok, urutan kelompok mengikuti kemunculan pertama. Barang Serupa: bagian diurutkan menurut abjad dan barang serupa dihitung di dalam tiap bagian."
                : " Tampilan biasa tanpa pembagi kelompok."}
            </p>
          </div>
          {dataInfo && dataInfo.total_assets > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {dataInfo.pages.map(p => dataInfo.ada_marker === false ? (
                <button key={p.page} data-testid={`download-data-page-${p.page}`}
                  onClick={() => handleDownloadDataPage(p.page, p.start, p.end, "aset")}
                  disabled={!!downloading || dataDownloading !== null}
                  className="flex items-center gap-1.5 px-2.5 py-2 bg-teal-50 border border-teal-200 text-teal-700 hover:bg-teal-100 dark:bg-teal-900/30 dark:border-teal-700 dark:text-teal-300 rounded-lg text-[11px] font-medium">
                  {dataDownloading === p.page ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileText className="w-3 h-3" />}
                  Data Aset {p.start}-{p.end}
                  <span className="ml-auto text-[10px] px-1 rounded bg-teal-100 dark:bg-teal-800/50">{p.count}</span>
                </button>
              ) : (
                <DropdownMenu key={p.page}>
                  <DropdownMenuTrigger asChild>
                    <button data-testid={`download-data-page-${p.page}`}
                      disabled={!!downloading || dataDownloading !== null}
                      className="flex items-center gap-1.5 px-2.5 py-2 bg-teal-50 border border-teal-200 text-teal-700 hover:bg-teal-100 dark:bg-teal-900/30 dark:border-teal-700 dark:text-teal-300 dark:hover:bg-teal-900/50 rounded-lg text-[11px] font-medium transition-colors">
                      {dataDownloading === p.page ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileText className="w-3 h-3" />}
                      Data Aset {p.start}-{p.end}
                      <span className="ml-auto text-[10px] px-1 rounded bg-teal-100 dark:bg-teal-800/50">{p.count}</span>
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuItem onSelect={() => handleDownloadDataPage(p.page, p.start, p.end, "aset")}>
                      Detail Per Aset
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => handleDownloadDataPage(p.page, p.start, p.end, "marker_khusus")}>
                      Detail per marker khusus
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ))}
            </div>
          )}
          {dataInfo && dataInfo.total_assets === 0 && (
            <p className="text-[10px] text-muted-foreground text-center">Belum ada data aset</p>
          )}
        </div>
      </div>

      {/* Supporting Documents */}
      <div className="border-t border-border pt-3">
        <p className="text-xs font-medium text-muted-foreground mb-2 flex items-center gap-1.5">
          <FileText className="w-3.5 h-3.5" /> Dokumen Pendukung Lainnya
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {supportingDocs.map(({ key, label, icon: Icon, docx }) => (
            <div key={key} className="flex items-stretch gap-1">
              <button onClick={() => onDownloadPDF(key)} disabled={!!downloading}
                className="flex-1 flex items-center gap-2 px-3 py-2 bg-slate-600 hover:bg-slate-700 disabled:bg-slate-300 dark:bg-slate-700 dark:hover:bg-slate-600 dark:disabled:bg-slate-800/50 dark:disabled:text-slate-500 text-white rounded-lg text-xs font-medium transition-colors">
                {downloading === key ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Icon className="w-3.5 h-3.5" />}
                {label}
              </button>
              {docx && onDownloadDocx && (
                <button onClick={() => onDownloadDocx(key)} disabled={!!downloading}
                  title="Unduh versi Word (.docx) yang bisa disunting"
                  aria-label={`Unduh ${label} format Word`}
                  data-testid={`download-docx-${key}`}
                  className="flex items-center gap-1 px-2 py-2 bg-blue-700 hover:bg-blue-800 disabled:bg-teal-300 dark:bg-blue-800 dark:hover:bg-teal-800 dark:disabled:bg-teal-900/50 dark:disabled:text-blue-400 text-white rounded-lg text-[11px] font-semibold transition-colors">
                  {downloading === `${key}-docx` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileType2 className="w-3.5 h-3.5" />}
                  Word
                </button>
              )}
            </div>
          ))}
        </div>
        <p className="text-[10px] text-muted-foreground mt-1.5">
          Seluruh Dokumen Pendukung (BA, SPTJM, Surat Koreksi, Daftar Pemegang) tersedia dalam Word (.docx) yang bisa disunting sebelum ditandatangani.
        </p>
      </div>

      {/* Batch Download ZIP */}
      <div className="border-t border-border pt-3">
        <button
          data-testid="toggle-batch-mode"
          onClick={() => setBatchMode(p => !p)}
          className={`w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold transition-all border ${
            batchMode
              ? "bg-amber-50 border-amber-300 text-amber-700 dark:bg-amber-900/30 dark:border-amber-600 dark:text-amber-300"
              : "bg-card border-border text-muted-foreground hover:bg-muted"
          }`}
        >
          <Package className="w-4 h-4" />
          {batchMode ? "Tutup Batch Download" : "Batch Download (ZIP)"}
        </button>

        {batchMode && (
          <div className="mt-2 bg-amber-50/50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700 rounded-lg p-3 space-y-2" data-testid="batch-download-panel">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-amber-800 dark:text-amber-300">Pilih laporan yang ingin diunduh:</p>
              <div className="flex gap-2">
                <button onClick={selectAll} className="text-[10px] text-amber-700 dark:text-amber-400 hover:text-amber-900 dark:hover:text-amber-200 underline">Pilih Semua</button>
                <button onClick={selectNone} className="text-[10px] text-muted-foreground hover:text-foreground underline">Hapus Semua</button>
              </div>
            </div>

            {["lhi", "resmi", "dbhi", "pendukung"].map(group => {
              const groupLabels = { lhi: "Umum", resmi: "Laporan Resmi", dbhi: "DBHI", pendukung: "Pendukung" };
              const items = allBatchItems.filter(i => i.group === group);
              const colors = batchGroupColors[group];
              return (
                <div key={group} className="space-y-1">
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">{groupLabels[group]}</p>
                  <div className="flex flex-wrap gap-1">
                    {items.map(({ key, label }) => (
                      <label key={key} className={`flex items-center gap-1.5 px-2 py-1 rounded text-[11px] cursor-pointer transition-colors border ${
                        selected.has(key) ? colors.active : colors.inactive
                      }`}>
                        <input type="checkbox" checked={selected.has(key)} onChange={() => toggleSelect(key)} className="hidden" />
                        {selected.has(key) && <Check className="w-3 h-3" />}
                        {label}
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}

            <button
              data-testid="batch-download-btn"
              onClick={handleBatchDownload}
              disabled={batchDownloading || selected.size === 0}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-amber-600 hover:bg-amber-700 disabled:bg-amber-300 dark:bg-amber-700 dark:hover:bg-amber-600 dark:disabled:bg-amber-900/50 dark:disabled:text-amber-400 text-white rounded-lg text-xs font-semibold transition-colors"
            >
              {batchDownloading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Package className="w-4 h-4" />}
              Download {selected.size} Laporan sebagai ZIP
            </button>
          </div>
        )}
      </div>
    </>
  );
}
