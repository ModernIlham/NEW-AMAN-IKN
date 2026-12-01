import React, { useCallback, useEffect, useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { downloadFileWithProgress } from "@/lib/downloadFile";
import { CalendarClock, CheckCircle2, ClipboardCheck, FileDown, Loader2, Save } from "lucide-react";

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

const galat = (e, f) => e?.response?.data?.detail || f;

// Tanggal lokal (bukan UTC) agar batas "hari ini" sama dengan jam pengguna.
const hariIni = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
  .toISOString().slice(0, 10);

/**
 * Sesi opname persediaan ber-tanggal cut-off: barang dihitung PER tanggal
 * tertentu (mis. 31 Desember) walau dicatat beberapa hari kemudian. Saldo
 * buku per cut-off dihitung server; selisih dibukukan bertanggal cut-off.
 */
export default function SesiOpnameDialog({ open, onClose, gudang = "", isAdmin = false, onSelesai }) {
  const [sesi, setSesi] = useState(null);
  const [data, setData] = useState(null);
  const [memuat, setMemuat] = useState(false);
  const [form, setForm] = useState({ tanggal_cutoff: "", keterangan: "" });
  const [isian, setIsian] = useState({});
  const [simpan, setSimpan] = useState("");
  const { confirm, confirmDialog } = useConfirm();

  const muat = useCallback(async () => {
    setMemuat(true);
    try {
      const r = await axios.get(`${API}/persediaan/opname/sesi`);
      const aktif = (r.data?.items || []).find((s) => s.status === "berjalan" && (s.gudang || "") === (gudang || ""));
      setSesi(aktif || null);
      if (aktif) {
        const d = await axios.get(`${API}/persediaan/opname/sesi/${aktif.id}`);
        setData(d.data);
        const awal = {};
        (d.data?.items || []).forEach((b) => {
          awal[b.persediaan_id] = {
            stok_fisik: b.hasil ? String(b.hasil.stok_fisik) : "",
            alasan: b.hasil?.alasan || "",
          };
        });
        setIsian(awal);
      } else {
        setData(null);
      }
    } catch (e) {
      toast.error(galat(e, "Gagal memuat sesi opname"));
    } finally {
      setMemuat(false);
    }
  }, [gudang]);

  useEffect(() => {
    if (open) {
      setForm({ tanggal_cutoff: hariIni(), keterangan: "" });
      muat();
    }
  }, [open, muat]);

  const buka = async () => {
    try {
      await axios.post(`${API}/persediaan/opname/sesi`, { ...form, gudang });
      toast.success(`Sesi opname per ${form.tanggal_cutoff} dibuka`);
      muat();
    } catch (e) {
      toast.error(galat(e, "Gagal membuka sesi opname"));
    }
  };

  const simpanBaris = async (b) => {
    const v = isian[b.persediaan_id] || {};
    const fisik = parseInt(v.stok_fisik, 10);
    if (Number.isNaN(fisik) || fisik < 0) { toast.error("Stok fisik tidak valid"); return; }
    if (fisik !== b.stok_buku_cutoff && (v.alasan || "").trim().length < 3) {
      toast.error("Alasan selisih wajib diisi (bahan CaLK)");
      return;
    }
    setSimpan(b.persediaan_id);
    try {
      await axios.put(`${API}/persediaan/opname/sesi/${sesi.id}/hasil`, {
        persediaan_id: b.persediaan_id, stok_fisik: fisik,
        alasan: (v.alasan || "").trim(), stok_buku_cutoff: b.stok_buku_cutoff,
      });
      const d = await axios.get(`${API}/persediaan/opname/sesi/${sesi.id}`);
      setData(d.data);
    } catch (e) {
      toast.error(galat(e, "Gagal menyimpan hasil hitung"));
    } finally {
      setSimpan("");
    }
  };

  const finalisasi = async () => {
    const ok = await confirm({
      title: `Finalisasi opname per ${sesi.tanggal_cutoff}?`,
      description: "Selisih dibukukan sebagai jurnal opname bertanggal cut-off dan stok kini disesuaikan. Tindakan ini tidak dapat dibatalkan.",
      confirmLabel: "Finalisasi",
    });
    if (!ok) return;
    try {
      const r = await axios.post(`${API}/persediaan/opname/sesi/${sesi.id}/finalisasi`);
      toast.success(r.data?.message || "Sesi opname difinalisasi");
      const t = sesi.tanggal_cutoff;
      onSelesai?.();
      setSesi(null);
      setData(null);
      downloadFileWithProgress(`${API}/persediaan/opname/baof-pdf?tanggal=${t}`, `BAOF_${t}.pdf`,
        { label: `BAOF ${t}` }).catch(() => {});
    } catch (e) {
      toast.error(galat(e, "Gagal finalisasi sesi opname"));
    }
  };

  const batal = async () => {
    const ok = await confirm({
      title: "Batalkan sesi opname?",
      description: "Hasil hitung yang belum difinalisasi akan dihapus.",
      confirmLabel: "Batalkan sesi", variant: "danger",
    });
    if (!ok) return;
    try {
      await axios.post(`${API}/persediaan/opname/sesi/${sesi.id}/batal`);
      toast.success("Sesi opname dibatalkan");
      muat();
    } catch (e) {
      toast.error(galat(e, "Gagal membatalkan sesi"));
    }
  };

  const kertasKerja = () => {
    const q = new URLSearchParams({ tanggal: sesi.tanggal_cutoff });
    if (gudang) q.set("gudang", gudang);
    downloadFileWithProgress(`${API}/persediaan/opname/kertas-kerja-pdf?${q}`,
      `Kertas_Kerja_Opname_${sesi.tanggal_cutoff}.pdf`,
      { label: `Kertas Kerja Opname per ${sesi.tanggal_cutoff}` }).catch(() => {});
  };

  const items = data?.items || [];
  const lengkap = data && data.total > 0 && data.dihitung === data.total;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarClock className="w-5 h-5" />Sesi Opname per Tanggal Cut-off
          </DialogTitle>
          <DialogDescription className="text-xs">
            Hitung fisik per tanggal cut-off (mis. 31 Desember) walau dicatat sesudahnya.
            Saldo buku per cut-off dihitung otomatis dari transaksi; selisih dibukukan
            bertanggal cut-off{gudang ? ` · Lokasi/Gudang: ${gudang}` : ""}.
          </DialogDescription>
        </DialogHeader>

        {memuat && <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin" /></div>}

        {!memuat && !sesi && (
          <div className="space-y-3" data-testid="sesi-opname-buka">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium block mb-1" htmlFor="so-cutoff">Tanggal cut-off</label>
                <Input id="so-cutoff" type="date" max={hariIni()} value={form.tanggal_cutoff}
                  onChange={(e) => setForm((f) => ({ ...f, tanggal_cutoff: e.target.value }))} />
              </div>
              <div>
                <label className="text-xs font-medium block mb-1" htmlFor="so-ket">Keterangan (opsional)</label>
                <Input id="so-ket" placeholder="cth. Opname Semester II 2026" value={form.keterangan}
                  onChange={(e) => setForm((f) => ({ ...f, keterangan: e.target.value }))} />
              </div>
            </div>
            <Button onClick={buka} disabled={!form.tanggal_cutoff} data-testid="sesi-opname-mulai">
              <ClipboardCheck className="w-4 h-4 mr-1.5" />Mulai sesi opname
            </Button>
          </div>
        )}

        {!memuat && sesi && data && (
          <div className="space-y-3" data-testid="sesi-opname-aktif">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <p>
                Cut-off <b>{sesi.tanggal_cutoff}</b> · dihitung <b>{data.dihitung}</b> dari <b>{data.total}</b> barang
              </p>
              <Button variant="outline" size="sm" onClick={kertasKerja}>
                <FileDown className="w-4 h-4 mr-1.5" />Kertas kerja per cut-off
              </Button>
            </div>
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-xs">
                <thead className="bg-muted/60">
                  <tr>
                    <th className="px-2 py-1.5 text-left">Barang</th>
                    <th className="px-2 py-1.5 text-right">Buku per cut-off</th>
                    <th className="px-2 py-1.5 text-left">Fisik</th>
                    <th className="px-2 py-1.5 text-left">Alasan selisih</th>
                    <th className="px-2 py-1.5" />
                  </tr>
                </thead>
                <tbody>
                  {items.map((b) => {
                    const v = isian[b.persediaan_id] || {};
                    const fisik = parseInt(v.stok_fisik, 10);
                    const selisih = Number.isNaN(fisik) ? null : fisik - b.stok_buku_cutoff;
                    return (
                      <tr key={b.persediaan_id} className="border-t" data-testid={`sesi-opname-baris-${b.persediaan_id}`}>
                        <td className="px-2 py-1.5 min-w-[140px]">
                          <div className="font-medium">{b.nama_barang}</div>
                          <div className="text-muted-foreground">{b.kode_barang} · {b.satuan || "-"}</div>
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{b.stok_buku_cutoff}</td>
                        <td className="px-2 py-1.5 w-24">
                          <Input type="number" min="0" className="h-8" value={v.stok_fisik ?? ""}
                            aria-label={`Stok fisik ${b.nama_barang}`}
                            onChange={(e) => setIsian((m) => ({ ...m, [b.persediaan_id]: { ...v, stok_fisik: e.target.value } }))} />
                          {selisih !== null && selisih !== 0 && (
                            <div className={selisih < 0 ? "text-red-600" : "text-amber-600"}>
                              {selisih > 0 ? `+${selisih}` : selisih}
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-1.5 min-w-[140px]">
                          <Input className="h-8" value={v.alasan ?? ""} disabled={selisih === 0}
                            placeholder={selisih === 0 ? "Sesuai buku" : "Wajib bila selisih"}
                            aria-label={`Alasan selisih ${b.nama_barang}`}
                            onChange={(e) => setIsian((m) => ({ ...m, [b.persediaan_id]: { ...v, alasan: e.target.value } }))} />
                        </td>
                        <td className="px-2 py-1.5 whitespace-nowrap">
                          <Button size="sm" variant={b.hasil ? "outline" : "default"} className="h-8"
                            disabled={simpan === b.persediaan_id} onClick={() => simpanBaris(b)}>
                            {simpan === b.persediaan_id ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              : b.hasil ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                : <Save className="w-3.5 h-3.5" />}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                  {items.length === 0 && (
                    <tr><td colSpan={5} className="px-2 py-4 text-center text-muted-foreground">Tidak ada barang dalam lingkup sesi ini.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <DialogFooter className="gap-2 flex-wrap">
          {sesi && (
            <Button variant="outline" onClick={batal} data-testid="sesi-opname-batal">Batalkan sesi</Button>
          )}
          {sesi && isAdmin && (
            <Button onClick={finalisasi} disabled={!lengkap} data-testid="sesi-opname-final"
              title={lengkap ? "" : "Semua barang harus dihitung dulu"}>
              <CheckCircle2 className="w-4 h-4 mr-1.5" />Finalisasi & BAOF
            </Button>
          )}
          {sesi && !isAdmin && (
            <p className="text-xs text-muted-foreground self-center">Finalisasi dilakukan admin.</p>
          )}
        </DialogFooter>
        {confirmDialog}
      </DialogContent>
    </Dialog>
  );
}
