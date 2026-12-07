import React, { useState, useEffect, useCallback } from "react";
import axios from "axios";
import { downloadFileWithProgress } from "../../lib/downloadFile";
import { ChevronDown, ChevronUp, BarChart3, Loader2 } from "lucide-react";

import SummaryCards from "./rekapitulasi/SummaryCards";
import ConditionBreakdown from "./rekapitulasi/ConditionBreakdown";
import InventoryProgress from "./rekapitulasi/InventoryProgress";
import TidakDitemukanBreakdown from "./rekapitulasi/TidakDitemukanBreakdown";
import TemuanPencatatanBreakdown from "./rekapitulasi/TemuanPencatatanBreakdown";
import ReportDownloads from "./rekapitulasi/ReportDownloads";

const API = (process.env.REACT_APP_BACKEND_URL || "http://localhost:8001") + "/api";

function RekapitulasiPanel({ activityId, isOpen, onToggle, embedded = false, onTotal,
                             filterLaporan = "", filterAktifCount = 0, sortBy = "newest", fokusLaporanAset = 0 }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState("");

  const fetchData = useCallback(async () => {
    if (!activityId || !isOpen) return;
    setLoading(true);
    try {
      const r = await axios.get(`${API}/inventory-activities/${activityId}/rekapitulasi`);
      setData(r.data);
      onTotal?.(r.data?.total_bmn_diteliti || 0);
    } catch (err) {
      console.error("Failed to fetch rekapitulasi:", err);
    } finally {
      setLoading(false);
    }
  }, [activityId, isOpen, onTotal]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const handleDownloadPDF = async (type) => {
    setDownloading(type);
    try {
      const endpoints = {
        "berita-acara": "berita-acara-pdf", "sptjm": "sptjm-pdf",
        "surat-koreksi": "surat-koreksi-pdf", "rhi": "rhi-pdf",
        "bahi": "bahi-pdf", "sp-hasil": "sp-hasil-pdf",
        "sp-pelaksanaan": "sp-pelaksanaan-pdf", "lhi": "lhi-pdf",
        "executive-summary": "executive-summary-pdf", "dbkp": "dbkp-pdf",
        "daftar-pemegang": "daftar-pemegang-pdf"
      };
      const filenames = {
        "berita-acara": "Berita_Acara", "sptjm": "SPTJM",
        "surat-koreksi": "Surat_Koreksi", "rhi": "RHI",
        "bahi": "BAHI", "sp-hasil": "SP_Hasil",
        "sp-pelaksanaan": "SP_Pelaksanaan", "lhi": "LHI_Lengkap",
        "executive-summary": "Laporan_Eksekutif", "dbkp": "DBKP",
        "daftar-pemegang": "Daftar_Pemegang_Aset"
      };
      const endpoint = endpoints[type];
      if (!endpoint) return;
      const name = filenames[type] || type;
      // Laporan EKSEKUTIF mengikuti filter yang aktif di layar; dokumen resmi
      // lain (RHI/BAHI/DBKP dst.) selalu memuat seluruh kegiatan.
      const q = type === "executive-summary" && filterLaporan ? `?${filterLaporan}` : "";
      await downloadFileWithProgress(
        `${API}/inventory-activities/${activityId}/${endpoint}${q}`,
        `${name}_${activityId.substring(0, 8)}.pdf`,
        // Laporan eksekutif tergolong berat: lewat 45 dtk dilanjutkan di
        // Pusat Unduhan alih-alih gagal "Waktu unduh habis".
        { label: name, ...(type === "executive-summary" ? { timeout: 45000 } : {}) }
      );
    } catch { /* toast error sudah ditangani helper */ } finally {
      setDownloading("");
    }
  };

  // Unduh versi Word (.docx) editable. Saat ini: Berita Acara Tidak Ditemukan
  // (endpoint berita-acara-docx); tipe lain menyusul.
  const handleDownloadDocx = async (type) => {
    const endpoints = {
      "berita-acara": "berita-acara-docx", "sptjm": "sptjm-docx",
      "surat-koreksi": "surat-koreksi-docx", "daftar-pemegang": "daftar-pemegang-docx",
      "rhi": "rhi-docx", "bahi": "bahi-docx",
      "sp-hasil": "sp-hasil-docx", "sp-pelaksanaan": "sp-pelaksanaan-docx",
      "dbkp": "dbkp-docx",
    };
    const filenames = {
      "berita-acara": "Berita_Acara", "sptjm": "SPTJM",
      "surat-koreksi": "Surat_Koreksi", "daftar-pemegang": "Daftar_Pemegang_Aset",
      "rhi": "RHI", "bahi": "BAHI", "sp-hasil": "SP_Hasil", "sp-pelaksanaan": "SP_Pelaksanaan",
      "dbkp": "DBKP",
    };
    const endpoint = endpoints[type];
    if (!endpoint) return;
    const name = filenames[type] || type;
    setDownloading(`${type}-docx`);
    try {
      await downloadFileWithProgress(
        `${API}/inventory-activities/${activityId}/${endpoint}`,
        `${name}_${activityId.substring(0, 8)}.docx`,
        { label: `${name} (Word)` }
      );
    } catch { /* toast error sudah ditangani helper */ } finally {
      setDownloading("");
    }
  };

  const handleDownloadDBHI = async (type, label) => {
    setDownloading(type);
    try {
      await downloadFileWithProgress(
        `${API}/inventory-activities/${activityId}/dbhi/${type}`,
        `DBHI_${label.replace(/\s/g, "_")}_${activityId.substring(0, 8)}.pdf`,
        { label: `DBHI ${label}` }
      );
    } catch { /* toast error sudah ditangani helper */ } finally {
      setDownloading("");
    }
  };

  // Unduh DBHI versi Word (.docx) editable untuk satu kondisi.
  const handleDownloadDBHIDocx = async (type, label) => {
    setDownloading(`${type}-docx`);
    try {
      await downloadFileWithProgress(
        `${API}/inventory-activities/${activityId}/dbhi/${type}/docx`,
        `DBHI_${label.replace(/\s/g, "_")}_${activityId.substring(0, 8)}.docx`,
        { label: `DBHI ${label} (Word)` }
      );
    } catch { /* toast error sudah ditangani helper */ } finally {
      setDownloading("");
    }
  };

  const total = data?.total_bmn_diteliti || 0;

  const body = (
    <div className={embedded ? "px-4 py-3 space-y-3" : "border-t border-border px-4 py-3 space-y-3"}>
      {loading ? (
        <div className="flex items-center justify-center py-4 gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-blue-500" />
          <span className="text-sm text-muted-foreground">Memuat rekapitulasi...</span>
        </div>
      ) : !data || total === 0 ? (
        <p className="text-sm text-muted-foreground text-center py-4">Belum ada data aset untuk direkapitulasi.</p>
      ) : (
        <>
          <SummaryCards data={data} total={total} />
          <ConditionBreakdown ditemukan={data.ditemukan} />
          <InventoryProgress data={data} total={total} />
          <TidakDitemukanBreakdown tidakDitemukan={data.tidak_ditemukan} subBreakdown={data.sub_breakdown} />
          <TemuanPencatatanBreakdown temuan={data.temuan_pencatatan} />
          <ReportDownloads
            data={data}
            activityId={activityId}
            filterLaporan={filterLaporan}
            sortBy={sortBy}
            fokusLaporanAset={fokusLaporanAset}
            filterAktifCount={filterAktifCount}
            downloading={downloading}
            onDownloadPDF={handleDownloadPDF}
            onDownloadDBHI={handleDownloadDBHI}
            onDownloadDocx={handleDownloadDocx}
            onDownloadDBHIDocx={handleDownloadDBHIDocx}
          />
        </>
      )}
    </div>
  );

  // Mode embedded: hanya render isi (header sudah jadi segmen di kontrol gabungan).
  if (embedded) {
    if (!isOpen) return null;
    return (
      <div className="mt-1.5 bg-card border border-border rounded-xl shadow-sm overflow-hidden print:hidden" data-testid="rekapitulasi-panel">
        {body}
      </div>
    );
  }

  return (
    <div className="bg-card border border-border rounded-xl shadow-sm overflow-hidden print:hidden" data-testid="rekapitulasi-panel">
      {/* Toggle Header */}
      <button onClick={onToggle} className="min-h-0 min-w-0 w-full flex items-center justify-between px-3 py-2 hover:bg-muted transition-colors">
        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
          <BarChart3 className="w-4 h-4 text-blue-600" />
          <span>Rekapitulasi Inventarisasi</span>
          {data && !loading && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300">{total} BMN</span>
          )}
        </div>
        {isOpen ? <ChevronUp className="w-4 h-4 text-muted-foreground" /> : <ChevronDown className="w-4 h-4 text-muted-foreground" />}
      </button>

      {/* Content */}
      {isOpen && body}
    </div>
  );
}

RekapitulasiPanel.displayName = "RekapitulasiPanel";
export default RekapitulasiPanel;
