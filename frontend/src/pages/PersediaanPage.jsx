import React, { useCallback, useEffect, useRef, useState } from "react";
import axios from "axios";
import { getSatkerAktif } from "@/lib/satkerAktif";
import { usePencarianBaca } from "@/hooks/usePencarianBaca";
import { HASIL_USANG, usePenjagaPermintaan } from "@/hooks/usePenjagaPermintaan";
import { toast } from "sonner";
import {
  ArrowLeft, Search, Plus, Pencil, Trash2, Loader2, Boxes,
  ChevronLeft, ChevronRight, PackagePlus, PackageMinus, History,
  AlertTriangle, FileDown, ClipboardCheck, ChevronDown, Upload, Download,
  Layers, X, Warehouse, MoreVertical, ListPlus, CalendarClock,
} from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import StatKartu from "@/components/ui/StatKartu";
import { useBackGuard } from "@/hooks/useBackGuard";
import { downloadFileWithProgress } from "@/lib/downloadFile";
import BookingNomorButton from "@/components/persuratan/BookingNomorButton";
import PermohonanPanel from "@/components/persediaan/PermohonanPanel";
import NotaDinasDialog from "@/components/persediaan/NotaDinasDialog";
import SesiOpnameDialog from "@/components/persediaan/SesiOpnameDialog";
import RiwayatNotaDinas from "@/components/persediaan/RiwayatNotaDinas";
import RiwayatSppb from "@/components/persediaan/RiwayatSppb";
import PerkiraanNomor from "@/components/persuratan/PerkiraanNomor";
import { bagikanWa, bagikanEmail, hasilTtd } from "@/lib/pesanTtd";
import { opsiPenerima, cocokkanPenerima, opsiPenerimaLuar } from "@/lib/penerimaPersediaan";
import IkonKelompok from "@/components/pegawai/IkonKelompok";
import IsianInstansiLuar from "@/components/pegawai/IsianInstansiLuar";
import { kunciIkon } from "@/lib/kelompokOrang";
import TombolOrangLuar from "@/components/pegawai/TombolOrangLuar";
import { ringkasTtdDokumen, kelasNada } from "@/lib/statusTtd";
import TautanTtdDialog from "@/components/ttd/TautanTtdDialog";

import { KEPALA_HALAMAN, BARIS_KEPALA, BLOK_JUDUL, JUDUL_KEPALA,
  SUBJUDUL_KEPALA, TOMBOL_KEPALA, IKON_KEPALA,
} from "@/lib/kelasKepala";

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

// Instansi penyedia dari perolehan Pengadaan yang tertaut (PGW-11) — dipakai
// saat penyedia diisi otomatis dari perolehan.
const instansiDariPerolehan = (p) => (p?.pihak_instansi_id ? { id: p.pihak_instansi_id,
  nama: p.pihak, kelompok: p.pihak_kelompok, tataran: p.pihak_tataran } : null);

// Kunci idempotensi per sesi transaksi: dibuat saat dialog dibuka, dipakai
// ulang bila submit diulang (klik ganda / retry jaringan) → server tidak
// menggandakan stok. Dibuang saat dialog ditutup.
const newIdem = () =>
  (typeof crypto !== "undefined" && crypto.randomUUID)
    ? crypto.randomUUID()
    : `idem-${Date.now()}-${Math.random().toString(36).slice(2)}`;

const STATUS_FILTERS = [
  { value: "", label: "Semua" },
  { value: "aman", label: "Aman" },
  { value: "kritis", label: "Kritis" },
  { value: "habis", label: "Habis" },
];

const STATUS_BADGE = {
  aman: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  kritis: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  habis: "bg-red-500/15 text-red-600 dark:text-red-400",
};

const emptyForm = {
  kode_barang: "", nup: "", nama_barang: "", merk: "", tipe: "",
  satuan: "Buah", lokasi: "", batas_kritis: 0, expired_default: "",
  tahun_anggaran: "", keterangan: "",
};

function getApiError(err, fallback) {
  return err?.response?.data?.detail || fallback;
}

/**
 * Master Persediaan — langkah UI modul Inventarisasi Persediaan (§7.4).
 *
 * Barang lahir dengan stok 0; stok & nilai bertambah lewat transaksi
 * masuk FIFO (iterasi berikutnya). Edit master ber-OCC (If-Match versi).
 */
export default function PersediaanPage({ user, onBack }) {
  const isAdmin = user?.role === "admin";
  const lingkupBaca = JSON.stringify([user?.id, String(user?.kode_satker || "").trim() || getSatkerAktif()]);
  const penjagaBaca = usePenjagaPermintaan(lingkupBaca);
  // Mengirim LPB ke TTD adalah operasi TULIS (server: require_writer) —
  // menyembunyikan tombolnya dari viewer mencegah 403 yang baru ketahuan
  // setelah dialog konfirmasi dijawab.
  const isWriter = user?.role !== "viewer";
  // SEDIA-KPB: saat aktif, SEMUA dialog transaksi mengajukan permohonan
  // (dieksekusi setelah disetujui admin lain), bukan menulis langsung.
  const [wajibSetuju, setWajibSetuju] = useState(false);
  const [permohonanVersi, setPermohonanVersi] = useState(0);
  // Naik tiap satu nota dinas terbit — memaksa Riwayat Nota Dinas
  // memuat ulang tanpa halaman perlu dibuka lagi.
  const [notaVersi, setNotaVersi] = useState(0);
  // Naik tiap satu SPPB terbit dari transaksi keluar massal.
  const [sppbVersi, setSppbVersi] = useState(0);
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [gudang, setGudang] = useState("");
  const [daftarGudang, setDaftarGudang] = useState([]);
  const [unitKerjaList, setUnitKerjaList] = useState([]); // Master Unit Kerja (audit W4)
  // Master Pegawai untuk memilih PENERIMA barang keluar. Gagal memuat
  // (mis. luring) hanya membuat isiannya kembali jadi teks bebas —
  // pengeluaran barang tak boleh terhenti karena master tak terjangkau.
  const [penerimaOpsi, setPenerimaOpsi] = useState([]);
  const [loading, setLoading] = useState(false);
  const [satuanList, setSatuanList] = useState([]);
  // Dialog: {mode:"tambah", data} | {mode:"edit", id, version, data}
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  // Transaksi masuk/keluar: {item, data:{jenis,jumlah,...}}; riwayat: {item, rows, loading}
  const [masuk, setMasuk] = useState(null);
  const [keluar, setKeluar] = useState(null);
  const [riwayat, setRiwayat] = useState(null);
  // Rincian layer FIFO: {item, rows:[{batch_id,tanggal,qty,harga,expired,ref}], loading}
  const [layers, setLayers] = useState(null);
  const [jenisMasuk, setJenisMasuk] = useState([]);
  const [jenisKeluar, setJenisKeluar] = useState([]);
  // Register perolehan (Pengadaan) untuk menautkan transaksi masuk ke dokumen sumber
  const [pengadaanList, setPengadaanList] = useState([]);
  const [peringatan, setPeringatan] = useState(null);
  // Status opname semester berjalan: {sudah, label, terakhir, pesan}
  const [opnameStatus, setOpnameStatus] = useState(null);
  // Dialog laporan mutasi: {dari, sampai} default bulan berjalan
  const [mutasi, setMutasi] = useState(null);
  // Dialog laporan mutasi gaya SAKTI: {dari, sampai} default semester berjalan
  const [mutasiSakti, setMutasiSakti] = useState(null);
  // Dialog opname: {item, stok_fisik, alasan}; BAOF: {tanggal}
  const [opname, setOpname] = useState(null);
  // Dialog pindah gudang: {item, lokasi_baru, no_bukti, keterangan, saving}
  const [pindah, setPindah] = useState(null);
  const [baof, setBaof] = useState(null);
  const [sesiOpname, setSesiOpname] = useState(false);
  // Impor master
  const [importing, setImporting] = useState(false);
  const fileImporRef = useRef(null);
  // Transaksi massal per dokumen: {arah, jenis, ..., items[], cari, hasil, laporan}
  const [massal, setMassal] = useState(null);
  // Dialog riwayat LPB: {items, loading} — unduh ulang LPB kapan pun
  const [riwayatLpb, setRiwayatLpb] = useState(null);
  // Daftar Transaksi lintas barang (45 kode SAKTI): {rows,total,page,filter,loading,tab}
  const [daftarTrx, setDaftarTrx] = useState(null);
  // Registry lengkap 45 kode + label kelompok (dari /jenis-transaksi)
  const [trxRef, setTrxRef] = useState({ referensi: [], label_kelompok: {} });
  // Daftar usang/rusak/tak dikuasai: {usang[],rusak[],tidak_dikuasai[],loading}
  const [nonaktif, setNonaktif] = useState(null);
  // Form hapus definitif ber-SK: {kategori, entri, jumlah, sk_nomor, sk_tanggal, keterangan, saving}
  const [hapusSk, setHapusSk] = useState(null);
  // Koreksi nilai per barang: {item, jenis, nilai, alasan, no_bukti, saving}
  const [koreksiNilai, setKoreksiNilai] = useState(null);
  const { confirm, confirmDialog } = useConfirm();
  // Tautan TTD yang baru terbit: {nomor, links[]} — ditampilkan agar bisa
  // disalin/dibagikan manual saat email tak terkonfigurasi.
  const [tautanTtd, setTautanTtd] = useState(null);
  // Dialog tautan TTD sebuah LPB — jalan kembali ke permintaan yang sudah
  // dikirim (pola yang sama dengan Riwayat BAST).
  const [tautanTtdLpb, setTautanTtdLpb] = useState(null);
  // Opsi cetak LPB: sertakan daftar kelengkapan berkas (bawaan MATI).
  const [lpbKelengkapan, setLpbKelengkapan] = useState(false);
  const searchTimer = useRef(null);

  useBackGuard(useCallback(() => onBack?.(), [onBack]));

  const load = useCallback(async (p = 1, s = search, st = status, g = gudang) => {
    const tiket = penjagaBaca.mulaiBaca("daftar", lingkupBaca);
    if (!tiket) return HASIL_USANG;
    setLoading(true);
    try {
      const r = await axios.get(`${API}/persediaan`, {
        signal: tiket.signal,
        params: { search: s, status: st || undefined,
                  gudang: g || undefined, page: p, page_size: 50 },
      });
      if (!penjagaBaca.berlaku(tiket)) return HASIL_USANG;
      setItems(r.data?.items || []);
      setTotal(r.data?.total || 0);
      setTotalPages(r.data?.total_pages || 1);
      setPage(p);
    } catch (err) {
      if (!penjagaBaca.berlaku(tiket)) return HASIL_USANG;
      toast.error(getApiError(err, "Gagal memuat persediaan"));
    } finally {
      if (penjagaBaca.selesai(tiket)) setLoading(false);
    }
  }, [lingkupBaca, penjagaBaca, search, status, gudang]);

  useEffect(() => {
    load(1, "", "");
    axios.get(`${API}/persediaan/satuan-baku`)
      .then((r) => setSatuanList(Array.isArray(r.data) ? r.data : []))
      .catch(() => setSatuanList([]));
    axios.get(`${API}/persediaan/jenis-transaksi`)
      .then((r) => {
        setJenisMasuk(r.data?.masuk || []);
        setJenisKeluar(r.data?.keluar || []);
        setTrxRef({ referensi: r.data?.referensi || [],
                    label_kelompok: r.data?.label_kelompok || {} });
        setWajibSetuju(!!r.data?.wajib_persetujuan);
      })
      .catch(() => { setJenisMasuk([]); setJenisKeluar([]); });
    // Unit penerima terhubung Master Unit Kerja (audit W4 #6)
    axios.get(`${API}/unit-kerja`)
      .then((r) => setUnitKerjaList([...new Set((r.data?.items || [])
        .map((u) => u.nama_unit || "").filter(Boolean))].sort()))
      .catch(() => setUnitKerjaList([]));
    axios.get(`${API}/pegawai`)
      .then((r) => setPenerimaOpsi(opsiPenerima(r.data?.items || [])))
      .catch(() => setPenerimaOpsi([]));
    axios.get(`${API}/persediaan/peringatan`)
      .then((r) => setPeringatan(r.data))
      .catch(() => setPeringatan(null));
    axios.get(`${API}/persediaan/opname/status`)
      .then((r) => setOpnameStatus(r.data))
      .catch(() => setOpnameStatus(null));
    axios.get(`${API}/persediaan/gudang/daftar`)
      .then((r) => setDaftarGudang(r.data?.items || []))
      .catch(() => setDaftarGudang([]));
    axios.get(`${API}/pengadaan`)
      .then((r) => setPengadaanList(r.data?.items || []))
      .catch(() => setPengadaanList([]));
  }, [lingkupBaca]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSearchChange = (v) => {
    penjagaBaca.batalkan("daftar");
    setLoading(false);
    setSearch(v);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => load(1, v, status, gudang), 350);
  };
  useEffect(() => () => { if (searchTimer.current) clearTimeout(searchTimer.current); }, []);

  // Pencarian barang untuk dialog transaksi massal (debounce)
  const massalCari = massal?.cari || "";
  usePencarianBaca({
    lingkup: lingkupBaca, kunci: massalCari.trim(), aktif: !!massal && massalCari.trim().length >= 2,
    jalankan: (signal) => axios.get(`${API}/persediaan`, {
      signal, params: { search: massalCari.trim(), page_size: 8 },
    }),
    padaMulai: () => setMassal(m => m ? { ...m, mencari: true } : m),
    padaHasil: r => setMassal(m => m ? { ...m, hasil: r.data?.items || [] } : m),
    padaGagal: () => setMassal(m => m ? { ...m, hasil: [] } : m),
    padaSelesai: () => setMassal(m => m ? { ...m, mencari: false } : m),
    padaKosong: () => setMassal(m => m ? { ...m, hasil: [], mencari: false } : m),
  });

  const changeStatus = (st) => {
    clearTimeout(searchTimer.current);
    setStatus(st);
    load(1, search, st);
  };

  const changeGudang = (g) => {
    clearTimeout(searchTimer.current);
    setGudang(g);
    load(1, search, status, g);
  };

  const ajukanPermohonan = async (jalur, itemId, payload, idem) => {
    await axios.post(`${API}/persediaan/permohonan`,
      { jalur, item_id: itemId || "", payload },
      idem ? { headers: { "Idempotency-Key": idem } } : undefined);
    toast.success("Permohonan diajukan — menunggu persetujuan KPB");
    setPermohonanVersi((v) => v + 1);   // segarkan lencana panel
  };

  const kirimPindahGudang = async () => {
    if (!pindah) return;
    setPindah((p) => ({ ...p, saving: true }));
    try {
      if (wajibSetuju) {
        await ajukanPermohonan("pindah_gudang", pindah.item.id, {
          lokasi_baru: pindah.lokasi_baru, no_bukti: pindah.no_bukti,
          keterangan: pindah.keterangan,
        });
        setPindah(null);
        return;
      }
      const r = await axios.post(`${API}/persediaan/${pindah.item.id}/pindah-gudang`, {
        lokasi_baru: pindah.lokasi_baru,
        no_bukti: pindah.no_bukti,
        keterangan: pindah.keterangan,
      });
      toast.success(r.data?.message || "Barang dipindahkan");
      setPindah(null);
      load(page, search, status, gudang);
      axios.get(`${API}/persediaan/gudang/daftar`)
        .then((res) => setDaftarGudang(res.data?.items || []))
        .catch(() => {});
    } catch (err) {
      toast.error(getApiError(err, "Gagal memindahkan barang"));
      setPindah((p) => (p ? { ...p, saving: false } : p));
    }
  };

  const setField = (k, v) => setForm((f) => ({ ...f, data: { ...f.data, [k]: v } }));

  const submitForm = async () => {
    if (!form) return;
    const d = form.data;
    if (!String(d.nama_barang || "").trim()) { toast.error("Nama barang wajib diisi"); return; }
    setSaving(true);
    try {
      if (form.mode === "tambah") {
        if (!String(d.kode_barang || "").trim()) { toast.error("Kode barang wajib diisi"); setSaving(false); return; }
        const r = await axios.post(`${API}/persediaan`, { ...d, batas_kritis: Number(d.batas_kritis) || 0 });
        toast.success(`Barang ${r.data?.kode_barang} NUP ${r.data?.nup} ditambahkan`);
      } else {
        const payload = { ...d, batas_kritis: Number(d.batas_kritis) || 0 };
        delete payload.kode_barang; delete payload.nup;
        await axios.put(`${API}/persediaan/${form.id}`, payload, {
          headers: { "If-Match": String(form.version) },
        });
        toast.success("Barang persediaan diperbarui");
      }
      setForm(null);
      load(page, search, status);
    } catch (err) {
      toast.error(getApiError(err, "Gagal menyimpan barang persediaan"));
      if (err?.response?.status === 409) load(page, search, status);
    } finally {
      setSaving(false);
    }
  };

  // Tautkan transaksi masuk ke perolehan Pengadaan; isi otomatis field yang masih kosong.
  const onPickPerolehan = (id) => setMasuk((m) => {
    if (!m) return m;
    const d = { ...m.data, perolehan_id: id };
    const p = pengadaanList.find((x) => x.id === id);
    if (p) {
      if (!d.penyedia) {
        d.penyedia = p.pihak || "";
        d.penyedia_instansi_id = p.pihak_instansi_id || "";
      }
      if (!d.no_kontrak) d.no_kontrak = p.nomor_kontrak || "";
      if (!d.tgl_dokumen) d.tgl_dokumen = p.tanggal_bast || "";
      if (!d.no_bukti) d.no_bukti = p.nomor_bast || "";
      if (!d.jenis_dokumen) d.jenis_dokumen = "BAST";
    }
    const penyediaInstansi = d.penyedia_instansi_id && d.penyedia_instansi_id === p?.pihak_instansi_id
      ? instansiDariPerolehan(p) : m.penyediaInstansi;
    return { ...m, data: d, penyediaInstansi };
  });

  const fmtRp = (n) => `Rp${Number(n || 0).toLocaleString("id-ID")}`;

  // Segarkan banner peringatan stok & status opname setelah transaksi (temuan #20).
  const refreshRingkasan = () => {
    axios.get(`${API}/persediaan/peringatan`).then((r) => setPeringatan(r.data)).catch(() => {});
    axios.get(`${API}/persediaan/opname/status`).then((r) => setOpnameStatus(r.data)).catch(() => {});
  };

  const submitMasuk = async () => {
    if (!masuk) return;
    const d = masuk.data;
    const jumlah = parseInt(d.jumlah, 10);
    if (!jumlah || jumlah <= 0) { toast.error("Jumlah harus lebih dari 0"); return; }
    setSaving(true);
    try {
      if (wajibSetuju) {
        await ajukanPermohonan("masuk", masuk.item.id,
          { ...d, jumlah, harga_satuan: Number(d.harga_satuan) || 0 },
          masuk.idem);
        setMasuk(null);
        return;
      }
      const r = await axios.post(`${API}/persediaan/${masuk.item.id}/masuk`, {
        ...d, jumlah, harga_satuan: Number(d.harga_satuan) || 0,
      }, { headers: { "Idempotency-Key": masuk.idem } });
      toast.success(`${r.data?.message} — stok kini ${r.data?.stok}`);
      (r.data?.peringatan_kebijakan || []).forEach((w) => toast.warning(w));
      setMasuk(null);
      load(page, search, status);
      refreshRingkasan();
    } catch (err) {
      toast.error(getApiError(err, "Gagal mencatat transaksi masuk"));
    } finally {
      setSaving(false);
    }
  };

  const submitKeluar = async () => {
    if (!keluar) return;
    const d = keluar.data;
    const jumlah = parseInt(d.jumlah, 10);
    if (!jumlah || jumlah <= 0) { toast.error("Jumlah harus lebih dari 0"); return; }
    // `penerima_teks` hanya isian layar (label datalist); yang dikirim adalah
    // NIP-nya. Mengirim keduanya membuat server menerima bidang yang tak ia
    // kenal dan membuat payloadnya membingungkan saat dibaca ulang di log.
    const { penerima_teks: _abaikan, ...muatan } = d;
    setSaving(true);
    try {
      if (wajibSetuju) {
        await ajukanPermohonan("keluar", keluar.item.id, { ...muatan, jumlah },
          keluar.idem);
        setKeluar(null);
        return;
      }
      const r = await axios.post(`${API}/persediaan/${keluar.item.id}/keluar`, { ...muatan, jumlah },
        { headers: { "Idempotency-Key": keluar.idem } });
      toast.success(`${r.data?.message} — nilai keluar ${fmtRp(r.data?.nilai_keluar)}, stok kini ${r.data?.stok}`);
      // Peringatan penerima (NIP tak terdaftar / pegawai nonaktif) muncul
      // SEBAGAI PERINGATAN, bukan tenggelam di balik toast sukses.
      if (r.data?.peringatan) toast.warning(r.data.peringatan);
      setKeluar(null);
      load(page, search, status);
      refreshRingkasan();
    } catch (err) {
      toast.error(getApiError(err, "Gagal mencatat transaksi keluar"));
    } finally {
      setSaving(false);
    }
  };

  // Impor referensi SAKTI (UC_PER032, PDF). Dua tahap: unggah → server
  // menjawab PRATINJAU (baru/berubah/tetap + identitas UAKPB); operator
  // menekan Terapkan → unggah ulang berkas yang sama dengan terapkan=true.
  const fileSaktiRef = useRef(null);
  const [sakti, setSakti] = useState(null);   // {file, pratinjau} | null
  const [saktiProses, setSaktiProses] = useState(false);
  const onSaktiFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setSaktiProses(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await axios.post(`${API}/persediaan/referensi-sakti-pdf`, fd, { timeout: 120000 });
      setSakti({ file, pratinjau: r.data });
    } catch (err) {
      toast.error(err?.response?.data?.detail || "Gagal membaca PDF referensi SAKTI");
    } finally { setSaktiProses(false); }
  };
  const terapkanSakti = async () => {
    if (!sakti?.file) return;
    setSaktiProses(true);
    try {
      const fd = new FormData();
      fd.append("file", sakti.file);
      const r = await axios.post(`${API}/persediaan/referensi-sakti-pdf?terapkan=true`, fd, { timeout: 180000 });
      toast.success(`Referensi SAKTI diterapkan — ${r.data.dibuat} barang baru, ${r.data.diperbarui} diperbarui`);
      setSakti(null);
      load();
    } catch (err) {
      toast.error(err?.response?.data?.detail || "Gagal menerapkan referensi SAKTI");
    } finally { setSaktiProses(false); }
  };

  const onImportFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImporting(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await axios.post(`${API}/persediaan/import`, fd);
      const d = r.data || {};
      toast.success(d.message || "Impor selesai");
      if (d.error_count > 0) {
        toast.warning(`${d.error_count} baris bermasalah — contoh: ${(d.errors || [])[0] || ""}`);
      }
      load(1, search, status);
    } catch (err) {
      toast.error(getApiError(err, "Gagal mengimpor file"));
    } finally {
      setImporting(false);
    }
  };

  const submitOpname = async () => {
    if (!opname) return;
    const fisik = parseInt(opname.stok_fisik, 10);
    if (Number.isNaN(fisik) || fisik < 0) { toast.error("Stok fisik tidak valid"); return; }
    const adaSelisih = fisik !== Number(opname.item.stok || 0);
    if (adaSelisih && (opname.alasan || "").trim().length < 3) { toast.error("Alasan selisih wajib diisi (bahan CaLK)"); return; }
    setSaving(true);
    try {
      if (wajibSetuju) {
        await ajukanPermohonan("opname", opname.item.id,
          { stok_fisik: fisik, alasan: (opname.alasan || "").trim(), stok_buku: Number(opname.item.stok || 0) });
        setOpname(null);
        return;
      }
      const r = await axios.post(`${API}/persediaan/${opname.item.id}/opname`, {
        stok_fisik: fisik, alasan: (opname.alasan || "").trim(), stok_buku: Number(opname.item.stok || 0),
      });
      toast.success(r.data?.message || "Opname tercatat");
      setOpname(null);
      load(page, search, status);
      refreshRingkasan();
    } catch (err) {
      toast.error(getApiError(err, "Gagal merekam opname"));
    } finally {
      setSaving(false);
    }
  };

  const bukaMassal = () => setMassal({
    arah: "masuk", jenis: "pembelian", no_bukti: "", booking_otomatis: false,
    kode_klasifikasi: "", jenis_dokumen: "",
    tgl_dokumen: "", perolehan_id: "",
    penyedia: "", penyedia_instansi_id: "", penyediaInstansi: null,
    unit_penerima: "", keterangan: "",
    items: [], cari: "", hasil: [], mencari: false, saving: false, laporan: null,
  });
  const setMField = (k, v) => setMassal((m) => ({ ...m, [k]: v }));

  const bukaRiwayatLpb = async () => {
    setRiwayatLpb({ items: [], loading: true });
    try {
      const r = await axios.get(`${API}/persediaan/lpb`, { params: { page_size: 50 } });
      setRiwayatLpb({ items: r.data?.items || [], loading: false });
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal memuat riwayat LPB");
      setRiwayatLpb(null);
    }
  };

  const FILTER_TRX_KOSONG = { arah: "", kode: "", dari: "", sampai: "", q: "" };

  const muatNonaktif = async () => {
    setNonaktif((n) => ({ ...(n || {}), loading: true }));
    try {
      const r = await axios.get(`${API}/persediaan/nonaktif`);
      setNonaktif({ ...r.data, loading: false });
    } catch (e) {
      toast.error(getApiError(e, "Gagal memuat daftar usang/rusak"));
      setNonaktif(null);
    }
  };

  const kirimHapusSk = async () => {
    if (!hapusSk) return;
    setHapusSk((h) => ({ ...h, saving: true }));
    const jenis = { usang: "hapus_usang", rusak: "hapus_rusak",
                    tidak_dikuasai: "hapus_tak_dikuasai" }[hapusSk.kategori];
    try {
      if (wajibSetuju) {
        await ajukanPermohonan("hapus_definitif", hapusSk.entri.persediaan_id, {
          jenis, jumlah: parseInt(hapusSk.jumlah, 10) || 0,
          sk_nomor: hapusSk.sk_nomor, sk_tanggal: hapusSk.sk_tanggal,
          keterangan: hapusSk.keterangan,
        });
        setHapusSk(null);
        return;
      }
      const r = await axios.post(
        `${API}/persediaan/${hapusSk.entri.persediaan_id}/hapus-definitif`, {
          jenis, jumlah: parseInt(hapusSk.jumlah, 10) || 0,
          sk_nomor: hapusSk.sk_nomor, sk_tanggal: hapusSk.sk_tanggal,
          keterangan: hapusSk.keterangan,
        });
      toast.success(r.data?.message || "Penghapusan tercatat");
      setHapusSk(null);
      muatNonaktif();
    } catch (e) {
      toast.error(getApiError(e, "Gagal mencatat penghapusan"));
      setHapusSk((h) => (h ? { ...h, saving: false } : h));
    }
  };

  const kirimKoreksiNilai = async () => {
    if (!koreksiNilai) return;
    setKoreksiNilai((k) => ({ ...k, saving: true }));
    try {
      if (wajibSetuju) {
        await ajukanPermohonan("koreksi_nilai", koreksiNilai.item.id, {
          jenis: koreksiNilai.jenis, nilai: Number(koreksiNilai.nilai) || 0,
          alasan: koreksiNilai.alasan, no_bukti: koreksiNilai.no_bukti,
        });
        setKoreksiNilai(null);
        return;
      }
      const r = await axios.post(
        `${API}/persediaan/${koreksiNilai.item.id}/koreksi-nilai`, {
          jenis: koreksiNilai.jenis,
          nilai: Number(koreksiNilai.nilai) || 0,
          alasan: koreksiNilai.alasan,
          no_bukti: koreksiNilai.no_bukti,
        });
      toast.success(`${r.data?.message} — nilai Rp${Math.round(r.data?.nilai_lama || 0).toLocaleString("id-ID")} → Rp${Math.round(r.data?.nilai_baru || 0).toLocaleString("id-ID")}`);
      setKoreksiNilai(null);
      load(page, search, status, gudang);
    } catch (e) {
      toast.error(getApiError(e, "Gagal mencatat koreksi nilai"));
      setKoreksiNilai((k) => (k ? { ...k, saving: false } : k));
    }
  };

  // Muat Daftar Transaksi lintas barang; filter dipasok eksplisit supaya
  // tombol Terapkan/halaman selalu memuat dengan nilai terkini.
  const muatDaftarTrx = async (p = 1, f = FILTER_TRX_KOSONG, tab = "daftar") => {
    setDaftarTrx((d) => ({ rows: d?.rows || [], total: d?.total || 0,
                           page: p, filter: f, tab, loading: true }));
    try {
      const r = await axios.get(`${API}/persediaan/transaksi`, {
        params: { page: p, page_size: 25,
                  arah: f.arah || undefined, kode: f.kode || undefined,
                  dari: f.dari || undefined, sampai: f.sampai || undefined,
                  q: f.q.trim() || undefined },
      });
      setDaftarTrx((d) => (d ? { ...d, rows: r.data?.items || [],
                                 total: r.data?.total || 0, page: p,
                                 loading: false } : d));
    } catch (e) {
      toast.error(getApiError(e, "Gagal memuat daftar transaksi"));
      setDaftarTrx((d) => (d ? { ...d, loading: false } : d));
    }
  };

  // Opsi jenis transaksi dikelompokkan (Perolehan / Koreksi / dst.) —
  // daftar 45 kode terlalu panjang untuk satu deret datar.
  const opsiJenisBerkelompok = (list) => {
    const grup = [];
    for (const j of list) {
      const label = j.label_kelompok || "Lainnya";
      const g = grup.find((x) => x.label === label);
      if (g) g.items.push(j);
      else grup.push({ label, items: [j] });
    }
    return grup.map((g) => (
      <optgroup key={g.label} label={g.label}>
        {g.items.map((j) => (
          <option key={j.key} value={j.key}>{j.label} ({j.kode})</option>
        ))}
      </optgroup>
    ));
  };

  // Kirim LPB ini untuk ditandatangani elektronik. Penanda tangan bawaan
  // diambil server dari Referensi Pejabat (Pengurus Barang → Pemeriksa LPB →
  // KPB) supaya urutan tekennya sama dengan urutan pada kertasnya.
  const kirimTtdLpb = async (l) => {
    const ok = await confirm({
      title: "Kirim LPB untuk ditandatangani?",
      description: `${l.nomor || l.id.slice(0, 8)} — dokumen PDF dibekukan sekarang, `
        + "lalu tiap penanda tangan menerima tautan sendiri. "
        + "Penanda tangan diambil dari Referensi Pejabat.",
      confirmLabel: "Kirim",
    });
    if (!ok) return;
    try {
      const r = await axios.post(`${API}/persediaan/lpb/${l.id}/kirim-ttd`, {});
      const tautan = r.data?.links || [];
      toast.success(`Permintaan TTD terkirim ke ${tautan.length} penanda tangan`
        + (tautan.some((x) => x.email_terkirim) ? " (email terkirim)" : ""));
      // TAUTANNYA DITAMPILKAN, bukan hanya jumlahnya (temuan audit): tanpa
      // email terkonfigurasi, tautan yang tak pernah muncul di layar berarti
      // permintaan TTD tak bisa disampaikan ke siapa pun.
      // `hasilTtd` dipakai supaya `ringkas` (nomor, tanggal, barang, pihak)
      // IKUT tersalin — menyusun {nomor, links} dengan tangan membuangnya, dan
      // pesan WA-nya menyusut jadi perihal + tautan saja tanpa galat apa pun.
      const nomor = l.nomor || l.id.slice(0, 8);
      setTautanTtd({ nomor, ...hasilTtd(r.data, `LPB ${nomor}`) });
      bukaRiwayatLpb();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal mengirim permintaan TTD",
        { duration: 9000 });
    }
  };

  const tambahItemMassal = (it) => setMassal((m) => {
    if (m.items.some((x) => x.id === it.id)) return { ...m, cari: "", hasil: [] };
    return {
      ...m, cari: "", hasil: [],
      items: [...m.items, {
        id: it.id, kode_barang: it.kode_barang, nup: it.nup,
        nama_barang: it.nama_barang, stok: it.stok, satuan: it.satuan,
        jumlah: "", harga_satuan: "", expired: "",
      }],
    };
  });
  const setItemMassal = (id, k, v) => setMassal((m) => ({
    ...m, items: m.items.map((x) => (x.id === id ? { ...x, [k]: v } : x)),
  }));
  const hapusItemMassal = (id) => setMassal((m) => ({
    ...m, items: m.items.filter((x) => x.id !== id),
  }));

  const submitMassal = async () => {
    if (!massal || massal.items.length === 0) { toast.error("Tambahkan minimal satu barang"); return; }
    for (const it of massal.items) {
      const n = parseInt(it.jumlah, 10);
      if (Number.isNaN(n) || n <= 0) { toast.error(`Jumlah tidak valid: ${it.nama_barang}`); return; }
      if (massal.arah === "masuk") {
        const h = parseFloat(it.harga_satuan);
        if (Number.isNaN(h) || h < 0) { toast.error(`Harga tidak valid: ${it.nama_barang}`); return; }
      }
    }
    setMassal((m) => ({ ...m, saving: true }));
    try {
      if (wajibSetuju) {
        await ajukanPermohonan("massal", "", {
          arah: massal.arah, jenis: massal.jenis, no_bukti: massal.no_bukti,
          booking_otomatis: !!massal.booking_otomatis,
          kode_klasifikasi: massal.kode_klasifikasi || "",
          jenis_dokumen: massal.jenis_dokumen, penyedia: massal.penyedia,
          penyedia_instansi_id: massal.penyedia_instansi_id || "",
          tgl_dokumen: massal.tgl_dokumen, perolehan_id: massal.perolehan_id,
          unit_penerima: massal.unit_penerima,
          penerima_nip: massal.penerima_nip || "",
          keterangan: massal.keterangan,
          items: massal.items.map((it) => ({
            persediaan_id: it.id, jumlah: parseInt(it.jumlah, 10),
            harga_satuan: massal.arah === "masuk" ? parseFloat(it.harga_satuan) : 0,
            expired: it.expired || "",
          })),
        });
        setMassal(null);
        return;
      }
      const r = await axios.post(`${API}/persediaan/transaksi-massal`, {
        arah: massal.arah, jenis: massal.jenis, no_bukti: massal.no_bukti,
        booking_otomatis: !!massal.booking_otomatis,
        kode_klasifikasi: massal.kode_klasifikasi || "",
        jenis_dokumen: massal.jenis_dokumen, penyedia: massal.penyedia,
        penyedia_instansi_id: massal.penyedia_instansi_id || "",
        tgl_dokumen: massal.tgl_dokumen, perolehan_id: massal.perolehan_id,
        unit_penerima: massal.unit_penerima,
        penerima_nip: massal.penerima_nip || "",
        keterangan: massal.keterangan,
        items: massal.items.map((it) => ({
          persediaan_id: it.id, jumlah: parseInt(it.jumlah, 10),
          harga_satuan: massal.arah === "masuk" ? parseFloat(it.harga_satuan) : 0,
          expired: it.expired || "",
        })),
      });
      const d = r.data || {};
      if ((d.gagal || 0) > 0) {
        // Jangan tutup dialog: operator harus tahu persis barang mana yang gagal
        toast.warning(`${d.sukses}/${d.total} barang tercatat — ${d.gagal} gagal (lihat rincian)`);
        setMassal((m) => ({ ...m, saving: false, laporan: d }));
      } else {
        toast.success(`Transaksi massal tercatat: ${d.sukses} barang, satu dokumen`
          + (d.nomor_lpb ? ` — LPB ${d.nomor_lpb}` : ""));
        setMassal(null);
      }
      // Peringatan penerima ditampilkan di KEDUA cabang: sebagian gagal tak
      // membuat catatan tentang penerimanya jadi kurang penting.
      if (d.peringatan) toast.warning(d.peringatan);
      (d.peringatan_kebijakan || []).forEach((w) => toast.warning(w));
      if (d.sppb_id) {
        setSppbVersi((v) => v + 1);
        toast.success("SPPB terbit"
          + (d.nomor_sppb ? ` — ${d.nomor_sppb}` : " (belum bernomor)"));
      }
      if (d.lpb_id) {
        // Laporan Penerimaan Barang langsung terunduh (bisa diunduh ulang
        // kapan pun lewat riwayat LPB / endpoint yang sama).
        downloadFileWithProgress(`${API}/persediaan/lpb/${d.lpb_id}/pdf`,
          `LPB_${(d.nomor_lpb || d.lpb_id.slice(0, 8)).replace(/[\/\s]/g, "_")}.pdf`,
          { label: "Laporan Penerimaan Barang (LPB)" }).catch(() => {});
      }
      load(1, search, status);
      refreshRingkasan();
    } catch (err) {
      toast.error(getApiError(err, "Gagal memproses transaksi massal"));
      setMassal((m) => (m ? { ...m, saving: false } : m));
    }
  };

  const openRiwayat = async (item) => {
    setRiwayat({ item, rows: [], loading: true, page: 1, total: 0 });
    try {
      const r = await axios.get(`${API}/persediaan/${item.id}/riwayat`, { params: { page: 1, page_size: 50 } });
      setRiwayat({ item, rows: r.data?.items || [], loading: false, page: 1, total: r.data?.total || 0 });
    } catch (err) {
      toast.error(getApiError(err, "Gagal memuat riwayat"));
      setRiwayat(null);
    }
  };

  // Muat halaman riwayat berikutnya (temuan #24 — dulu terpotong 50 baris).
  const muatRiwayatLagi = async () => {
    if (!riwayat || riwayat.loading) return;
    const next = (riwayat.page || 1) + 1;
    setRiwayat((r) => ({ ...r, loading: true }));
    try {
      const r = await axios.get(`${API}/persediaan/${riwayat.item.id}/riwayat`, { params: { page: next, page_size: 50 } });
      setRiwayat((prev) => ({
        ...prev, loading: false, page: next,
        rows: [...(prev?.rows || []), ...(r.data?.items || [])],
        total: r.data?.total ?? prev?.total,
      }));
    } catch (err) {
      toast.error(getApiError(err, "Gagal memuat riwayat"));
      setRiwayat((r) => (r ? { ...r, loading: false } : r));
    }
  };

  // Rincian layer FIFO (read-only) dari detail item — list sengaja tak memuat batches.
  const openLayers = async (item) => {
    setLayers({ item, rows: [], loading: true });
    try {
      const r = await axios.get(`${API}/persediaan/${item.id}`);
      const rows = (r.data?.batches || []).slice()
        .sort((a, b) => String(a.tanggal || "").localeCompare(String(b.tanggal || "")));
      setLayers({ item, rows, loading: false });
    } catch (err) {
      toast.error(getApiError(err, "Gagal memuat layer FIFO"));
      setLayers(null);
    }
  };

  const remove = async (item) => {
    const ok = await confirm({
      title: `Hapus ${item.nama_barang}?`,
      description: `Kode ${item.kode_barang} NUP ${item.nup}. Hanya barang berstok 0 tanpa layer yang bisa dihapus — jejak transaksi tetap aman.`,
      confirmLabel: "Hapus",
      variant: "danger",
    });
    if (!ok) return;
    try {
      await axios.delete(`${API}/persediaan/${item.id}`);
      toast.success("Barang persediaan dihapus");
      load(page, search, status);
    } catch (err) {
      toast.error(getApiError(err, "Gagal menghapus barang"));
    }
  };

  return (
    <div className="min-h-screen bg-background" data-testid="persediaan-page">
      {/* ── Header ── */}
      <header className={KEPALA_HALAMAN}>
        <div className={`max-w-5xl mx-auto ${BARIS_KEPALA}`}>
          <button
            type="button"
            onClick={onBack}
            aria-label="Kembali ke Beranda Modul"
            title="Kembali ke Beranda Modul"
            className={TOMBOL_KEPALA}
            data-testid="persediaan-back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <span className={`bg-emerald-600 ${IKON_KEPALA}`}>
            <Boxes className="w-4 h-4 text-white" />
          </span>
          <div className={BLOK_JUDUL}>
            <h1 className={JUDUL_KEPALA}>Master Persediaan</h1>
            <p className={SUBJUDUL_KEPALA}>
              {total} barang · stok & nilai mengikuti layer FIFO · transaksi masuk/keluar ber-jurnal
            </p>
          </div>
          <BookingNomorButton modul="persediaan" jenisNaskah="Laporan" referensi="Laporan Persediaan" />
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-3 sm:px-6 py-4 space-y-3">
        {/* ── Banner pengingat opname semesteran (sky = pengingat administratif,
            amber tetap khusus risiko stok agar keduanya tak saling mengaburkan) ── */}
        {opnameStatus && !opnameStatus.sudah && opnameStatus.pesan && (
          <div className="bg-sky-50 dark:bg-sky-900/20 border border-sky-300 dark:border-sky-700 rounded-xl p-2.5 sm:p-3 flex items-center gap-2" data-testid="persediaan-opname-banner">
            <ClipboardCheck className="w-4 h-4 text-sky-600 dark:text-sky-400 flex-shrink-0" />
            <p className="text-xs text-sky-800 dark:text-sky-200 flex-1 min-w-0">{opnameStatus.pesan}</p>
          </div>
        )}

        {/* ── Banner peringatan (kritis/habis/kedaluwarsa) + nota dinas ── */}
        {peringatan && peringatan.total_masalah > 0 && (
          <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-300 dark:border-amber-700 rounded-xl p-2.5 sm:p-3 flex items-center gap-2 flex-wrap" data-testid="persediaan-peringatan">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 flex-shrink-0" />
            <p className="text-xs text-amber-800 dark:text-amber-300 flex-1 min-w-[180px]">
              {[
                peringatan.habis.length > 0 && `${peringatan.habis.length} habis`,
                peringatan.kritis.length > 0 && `${peringatan.kritis.length} kritis`,
                peringatan.kedaluwarsa.length > 0 && `${peringatan.kedaluwarsa.length} kedaluwarsa`,
                peringatan.segera_kedaluwarsa.length > 0 && `${peringatan.segera_kedaluwarsa.length} segera kedaluwarsa (≤${peringatan.horizon_hari} hari)`,
              ].filter(Boolean).join(" · ")}
            </p>
            {(peringatan.habis.length > 0 || peringatan.kritis.length > 0) && (
              <NotaDinasDialog
                jenis="kritis"
                items={[...peringatan.habis, ...peringatan.kritis]}
                onTerbit={() => setNotaVersi((v) => v + 1)}
              />
            )}
            {(peringatan.kedaluwarsa.length > 0 || peringatan.segera_kedaluwarsa.length > 0) && (
              /* `lewat` ditandai DI SINI, bukan dihitung ulang di komponen:
                 server yang tahu batas hari ini & horizonnya, dan menebaknya
                 lagi di klien membuka celah beda zona waktu. */
              <NotaDinasDialog
                jenis="kedaluwarsa"
                items={[
                  ...peringatan.kedaluwarsa.map((r) => ({ ...r, lewat: true })),
                  ...peringatan.segera_kedaluwarsa,
                ]}
                onTerbit={() => setNotaVersi((v) => v + 1)}
              />
            )}
          </div>
        )}

        {/* ── Kartu statistik stok (pola kartu rekap PemeliharaanPage; klik = filter status) ── */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <StatKartu
            icon={Boxes}
            value={total}
            label="Barang tampil"
            warna="text-emerald-500"
            tint="bg-emerald-500/10"
            title="Tampilkan semua barang"
            testid="persediaan-stat-total"
            onClick={() => changeStatus("")}
            className={status === "" ? "border-emerald-500/60" : ""}
          />
          <StatKartu
            icon={AlertTriangle}
            value={peringatan?.kritis?.length ?? "…"}
            label="Kritis"
            warna="text-amber-500"
            tint="bg-amber-500/10"
            title="Filter barang berstok kritis"
            testid="persediaan-stat-kritis"
            onClick={() => changeStatus("kritis")}
            className={status === "kritis" ? "border-amber-500/60" : ""}
          />
          <StatKartu
            icon={AlertTriangle}
            value={peringatan?.habis?.length ?? "…"}
            label="Habis"
            warna="text-red-500"
            tint="bg-red-500/10"
            title="Filter barang berstok habis"
            testid="persediaan-stat-habis"
            onClick={() => changeStatus("habis")}
            className={status === "habis" ? "border-red-500/60" : ""}
          />
          <StatKartu
            icon={CalendarClock}
            value={peringatan?.kedaluwarsa?.length ?? "…"}
            label="Kedaluwarsa"
            warna="text-violet-500"
            tint="bg-violet-500/10"
            title={peringatan ? `${peringatan.kedaluwarsa.length} kedaluwarsa · ${peringatan.segera_kedaluwarsa.length} segera kedaluwarsa (≤${peringatan.horizon_hari} hari)` : undefined}
            testid="persediaan-stat-kedaluwarsa"
          />
        </div>

        {/* ── Toolbar ── */}
        <div className="bg-card rounded-xl border border-border shadow-sm p-2 sm:p-3 space-y-2">
          <div className="flex items-center gap-2 flex-wrap">
            {/* Baris 1: kolom cari (flex-1) + tombol Tambah di sampingnya.
                Tombol aksi lain hidup di sub-baris tersendiri di bawah. */}
            <div className="relative flex-1 min-w-[140px] sm:min-w-[180px]">
              <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Cari kode, nama, atau merk…"
                className="pl-9 h-10"
                data-testid="persediaan-search"
              />
            </div>
            <Button className="h-10 gap-1.5" onClick={() => setForm({ mode: "tambah", data: { ...emptyForm } })}
              aria-label="Tambah barang persediaan" title="Tambah barang persediaan" data-testid="persediaan-add">
              <Plus className="w-4 h-4" /><span className="hidden sm:inline">Tambah Barang</span>
            </Button>
            {/* Sub-baris aksi: SELALU satu baris (flex-nowrap) — di HP mengambil
                baris sendiri (basis-full) dan menggulir menyamping bila sempit,
                tombol TIDAK diperkecil. Di layar lebar (basis auto) menempel di
                baris yang sama bila muat. Dropdown aman dari clipping overflow
                karena Radix me-render via portal.

                `[&>*]:shrink-0` bukan hiasan. Aturan tap-target global memasang
                `min-width: 44px` pada SETIAP button (index.css, ≤1023px), dan
                nilai eksplisit itu MENIMPA `min-width: auto` milik flex item —
                justru nilai yang biasanya mencegah item menyusut di bawah lebar
                isinya. Tanpa `shrink-0`, tombol berlabel panjang diperas sampai
                44px sementara labelnya `whitespace-nowrap` meluber keluar kotak,
                dan barisnya tak pernah menggulir seperti yang dimaksudkan. */}
            <div className="flex items-center gap-2 flex-nowrap overflow-x-auto basis-full sm:basis-auto min-w-0 [&>*]:shrink-0">
            {/* Ikon ListPlus (bukan Layers) — Layers eksklusif bermakna layer FIFO */}
            <Button variant="outline" className="h-10 gap-1.5" onClick={bukaMassal}
              aria-label="Transaksi massal — satu dokumen banyak barang" title="Transaksi massal — satu dokumen banyak barang" data-testid="persediaan-massal">
              <ListPlus className="w-4 h-4" /><span className="hidden sm:inline">Massal</span>
            </Button>
            <PermohonanPanel key={permohonanVersi} user={user}
              onSelesai={() => { load(page, search, status); refreshRingkasan(); }} />
            <RiwayatNotaDinas versi={notaVersi} user={user} />
            <RiwayatSppb versi={sppbVersi} user={user} />
            {/* Menu Dokumen: laporan & berita acara dalam satu tombol */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="h-10 gap-1.5"
                  aria-label="Menu dokumen — laporan & berita acara" title="Menu dokumen — laporan & berita acara" data-testid="persediaan-menu-dokumen">
                  <FileDown className="w-4 h-4" /><span className="hidden sm:inline">Dokumen</span>
                  <ChevronDown className="w-3.5 h-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuItem className="min-h-[42px]" data-testid="persediaan-laporan-posisi"
                  onClick={() => downloadFileWithProgress(
                    `${API}/persediaan/laporan/posisi-pdf${gudang ? `?gudang=${encodeURIComponent(gudang)}` : ""}`,
                    gudang ? `Laporan_Posisi_Persediaan_${gudang.replace(/[^\w-]/g, "_")}.pdf` : "Laporan_Posisi_Persediaan.pdf",
                    { label: gudang ? `Laporan Posisi Persediaan — ${gudang}` : "Laporan Posisi Persediaan" }).catch(() => {})}>
                  <FileDown className="w-4 h-4 mr-2" />Laporan Posisi (PDF)
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-[42px]" data-testid="persediaan-laporan-mutasi"
                  onClick={() => {
                    const now = new Date();
                    const awal = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
                    setMutasi({ dari: awal, sampai: now.toISOString().slice(0, 10) });
                  }}>
                  <FileDown className="w-4 h-4 mr-2" />Laporan Mutasi (pilih periode)
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-[42px]" data-testid="persediaan-kertas-kerja"
                  onClick={() => downloadFileWithProgress(`${API}/persediaan/opname/kertas-kerja-pdf${gudang ? `?gudang=${encodeURIComponent(gudang)}` : ""}`, "Kertas_Kerja_Opname.pdf", { label: gudang ? `Kertas Kerja Opname (${gudang})` : "Kertas Kerja Opname" }).catch(() => {})}>
                  <ClipboardCheck className="w-4 h-4 mr-2" />Kertas Kerja Opname
                </DropdownMenuItem>
                {isWriter && (
                  <DropdownMenuItem className="min-h-[42px]" data-testid="persediaan-sesi-opname"
                    onClick={() => setSesiOpname(true)}>
                    <CalendarClock className="w-4 h-4 mr-2" />Sesi Opname per Tanggal Cut-off
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem className="min-h-[42px]" data-testid="persediaan-baof"
                  onClick={() => setBaof({ tanggal: new Date().toISOString().slice(0, 10) })}>
                  <ClipboardCheck className="w-4 h-4 mr-2" />BAOF (pilih tanggal)
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-[42px]" data-testid="persediaan-riwayat-lpb"
                  onClick={bukaRiwayatLpb}>
                  <FileDown className="w-4 h-4 mr-2" />Riwayat LPB (unduh ulang)
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-[42px]" data-testid="persediaan-daftar-transaksi"
                  onClick={() => muatDaftarTrx(1, FILTER_TRX_KOSONG)}>
                  <History className="w-4 h-4 mr-2" />Daftar Transaksi (semua barang)
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-[42px]" data-testid="persediaan-nonaktif"
                  onClick={muatNonaktif}>
                  <AlertTriangle className="w-4 h-4 mr-2" />Daftar Usang / Rusak / Tak Dikuasai
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-[10px] text-muted-foreground py-1">
                  Laporan gaya SAKTI (PDF)
                </DropdownMenuLabel>
                <DropdownMenuItem className="min-h-[42px]" data-testid="sakti-persediaan"
                  onClick={() => downloadFileWithProgress(`${API}/persediaan/laporan/sakti/persediaan-pdf`, "Laporan_Persediaan.pdf", { label: "Laporan Barang Persediaan (SAKTI)" }).catch(() => {})}>
                  <FileDown className="w-4 h-4 mr-2" />Laporan Barang Persediaan
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-[42px]" data-testid="sakti-neraca"
                  onClick={() => downloadFileWithProgress(`${API}/persediaan/laporan/sakti/neraca-pdf`, "Laporan_Posisi_Persediaan_Neraca.pdf", { label: "Posisi Persediaan di Neraca (SAKTI)" }).catch(() => {})}>
                  <FileDown className="w-4 h-4 mr-2" />Posisi Persediaan di Neraca
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-[42px]" data-testid="sakti-mutasi"
                  onClick={() => {
                    const now = new Date();
                    const sem1 = now.getMonth() < 6;
                    setMutasiSakti({ dari: `${now.getFullYear()}-${sem1 ? "01" : "07"}-01`,
                                     sampai: now.toISOString().slice(0, 10) });
                  }}>
                  <FileDown className="w-4 h-4 mr-2" />Mutasi Persediaan (pilih periode)
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-[42px]" data-testid="sakti-layer"
                  onClick={() => downloadFileWithProgress(`${API}/persediaan/laporan/sakti/layer-pdf`, "Laporan_Persediaan_Per_Layer.pdf", { label: "Persediaan per Layer (SAKTI)" }).catch(() => {})}>
                  <Layers className="w-4 h-4 mr-2" />Persediaan per Layer
                </DropdownMenuItem>
                {[["usang", "Daftar Persediaan Usang"], ["rusak", "Daftar Persediaan Rusak"],
                  ["tidak_dikuasai", "Daftar Persediaan Tidak Dikuasai"]].map(([kat, label]) => (
                  <DropdownMenuItem key={kat} className="min-h-[42px]" data-testid={`sakti-${kat}`}
                    onClick={() => downloadFileWithProgress(`${API}/persediaan/laporan/sakti/nonaktif-pdf?kategori=${kat}`, `${label.replace(/ /g, "_")}.pdf`, { label }).catch(() => {})}>
                    <FileDown className="w-4 h-4 mr-2" />{label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {/* Menu Data: impor / template / ekspor master */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="h-10 gap-1.5"
                  aria-label="Menu data — impor, template & ekspor" title="Menu data — impor, template & ekspor" data-testid="persediaan-menu-data">
                  <Upload className="w-4 h-4" /><span className="hidden sm:inline">Data</span>
                  <ChevronDown className="w-3.5 h-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuItem className="min-h-[42px]" disabled={importing} data-testid="persediaan-import"
                  onClick={() => fileImporRef.current?.click()}>
                  {importing ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Upload className="w-4 h-4 mr-2" />}Impor CSV/XLSX
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-[42px]" disabled={saktiProses} data-testid="persediaan-import-sakti"
                  onClick={() => fileSaktiRef.current?.click()}>
                  {saktiProses ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Upload className="w-4 h-4 mr-2" />}Impor Referensi SAKTI (PDF)
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-[42px]" data-testid="persediaan-template"
                  onClick={() => downloadFileWithProgress(`${API}/persediaan/template`, "template_persediaan.csv", { label: "Template Persediaan" }).catch(() => {})}>
                  <Download className="w-4 h-4 mr-2" />Unduh Template
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-[42px]" data-testid="persediaan-export"
                  onClick={() => downloadFileWithProgress(`${API}/persediaan/export`, "master_persediaan.csv", { label: "Ekspor Master Persediaan" }).catch(() => {})}>
                  <Download className="w-4 h-4 mr-2" />Ekspor CSV (+stok & nilai)
                </DropdownMenuItem>
                <DropdownMenuItem className="min-h-[42px]" data-testid="persediaan-export-jurnal"
                  onClick={() => downloadFileWithProgress(`${API}/persediaan/transaksi/export`, "jurnal_transaksi_persediaan.csv", { label: "Ekspor Jurnal Transaksi" }).catch(() => {})}>
                  <Download className="w-4 h-4 mr-2" />Ekspor Jurnal Transaksi
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            </div>
            <input ref={fileImporRef} type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={onImportFile} />
            <input ref={fileSaktiRef} type="file" accept=".pdf" className="hidden" onChange={onSaktiFile} />
          </div>
          {/* Filter status + gudang: 1 baris mulai tablet (md, iPad mini 768);
              di HP boleh membungkus. */}
          <div className="flex items-center gap-1.5 flex-wrap md:flex-nowrap md:overflow-x-auto">
            {STATUS_FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                onClick={() => changeStatus(f.value)}
                className={`h-8 px-3 rounded-full border text-xs font-medium min-w-0 min-h-0 transition-colors ${
                  status === f.value
                    ? "bg-emerald-600 border-emerald-600 text-white"
                    : "border-border text-muted-foreground hover:bg-muted"
                }`}
                data-testid={`persediaan-status-${f.value || "semua"}`}
              >
                {f.label}
              </button>
            ))}
            {daftarGudang.length > 0 && (
              <select
                value={gudang}
                onChange={(e) => changeGudang(e.target.value)}
                className="h-8 px-2 rounded-full border border-border bg-background text-xs text-foreground min-w-0 min-h-0"
                aria-label="Filter Lokasi/Gudang"
                data-testid="persediaan-filter-gudang"
              >
                <option value="">Semua gudang</option>
                {daftarGudang.map((g) => (
                  <option key={g} value={g}>{g}</option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* ── Tabel ── */}
        <div className="bg-card rounded-xl border border-border shadow-sm overflow-hidden">
          {loading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="w-7 h-7 animate-spin text-emerald-600" />
            </div>
          ) : items.length === 0 ? (
            <div className="text-center py-16 px-4">
              <Boxes className="w-10 h-10 text-muted-foreground/40 mx-auto mb-3" />
              <p className="text-sm font-medium text-foreground">Belum ada barang persediaan</p>
              <p className="text-xs text-muted-foreground mt-1">
                Mulai dengan menambahkan barang — stok terisi lewat transaksi masuk.
              </p>
              <Button size="sm" className="mt-3 gap-1.5"
                onClick={() => setForm({ mode: "tambah", data: { ...emptyForm } })}
                data-testid="persediaan-empty-tambah">
                <Plus className="w-4 h-4" />Tambah Barang
              </Button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-left text-xs text-muted-foreground">
                    {/* Mobile: kolom kode disembunyikan (jadi sub-baris di bawah
                        nama) agar Nama Barang mendapat bagian yang luas. */}
                    <th className="px-3 py-2.5 font-semibold hidden sm:table-cell">Kode · NUP</th>
                    <th className="px-3 py-2.5 font-semibold">Nama Barang</th>
                    <th className="px-3 py-2.5 font-semibold hidden sm:table-cell">Satuan</th>
                    <th className="px-3 py-2.5 font-semibold">Stok</th>
                    <th className="px-3 py-2.5 font-semibold hidden sm:table-cell">Lokasi</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((it) => (
                    <tr key={it.id} className="border-b border-border/60 last:border-0 hover:bg-muted/50" data-testid={`persediaan-row-${it.kode_barang}-${it.nup}`}>
                      <td className="px-3 py-2 font-mono text-xs text-foreground whitespace-nowrap hidden sm:table-cell">
                        {it.kode_barang}
                        <span className="text-muted-foreground"> · {it.nup}</span>
                      </td>
                      <td className="px-3 py-2 text-foreground/90">
                        {it.nama_barang}
                        {(it.merk || it.tipe) && (
                          <span className="block text-[11px] text-muted-foreground">
                            {[it.merk, it.tipe].filter(Boolean).join(" — ")}
                          </span>
                        )}
                        {/* Mobile: kode·NUP (+lokasi) jadi sub-baris di sini */}
                        <span className="block sm:hidden font-mono text-[10px] text-muted-foreground mt-0.5">
                          {it.kode_barang} · {it.nup}{it.lokasi ? ` · ${it.lokasi}` : ""}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-muted-foreground hidden sm:table-cell">{it.satuan || "-"}</td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span className="font-semibold text-foreground">{it.stok}</span>
                        {/* Satuan menempel di stok saat kolom Satuan tersembunyi (mobile) */}
                        {it.satuan && <span className="ml-1 text-[10px] text-muted-foreground sm:hidden">{it.satuan}</span>}
                        {/* Badge turun ke baris kedua di HP agar kolom stok ramping */}
                        <span className={`mt-0.5 sm:mt-0 sm:ml-1.5 block sm:inline-block w-fit px-2 py-0.5 rounded-full text-[10px] font-semibold ${STATUS_BADGE[it.status_stok] || ""}`}>
                          {it.status_stok}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-muted-foreground hidden sm:table-cell">{it.lokasi || "—"}</td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setMasuk({
                            item: it,
                            idem: newIdem(),
                            data: {
                              jenis: "pembelian", jumlah: "", harga_satuan: "",
                              expired: "", no_bukti: "", jenis_dokumen: "",
                              tgl_dokumen: "", no_kontrak: "", penyedia: "",
                              penyedia_instansi_id: "", perolehan_id: "", keterangan: "",
                            },
                          })}
                          aria-label={`Transaksi masuk ${it.nama_barang}`}
                          title="Transaksi masuk (stok bertambah)"
                          className="p-1.5 rounded-md text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 min-w-0 min-h-0"
                          data-testid={`persediaan-masuk-${it.kode_barang}-${it.nup}`}
                        >
                          <PackagePlus className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setKeluar({
                            item: it,
                            idem: newIdem(),
                            data: { jenis: "habis_pakai", jumlah: "", unit_penerima: "", no_bukti: "", keterangan: "" },
                          })}
                          disabled={!it.stok}
                          aria-label={`Transaksi keluar ${it.nama_barang}`}
                          title={it.stok ? "Transaksi keluar (FIFO)" : "Stok kosong"}
                          className="p-1.5 rounded-md text-red-600 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-30 min-w-0 min-h-0"
                          data-testid={`persediaan-keluar-${it.kode_barang}-${it.nup}`}
                        >
                          <PackageMinus className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setOpname({ item: it, stok_fisik: String(it.stok), alasan: "" })}
                          aria-label={`Opname ${it.nama_barang}`}
                          title="Rekam hasil opname fisik"
                          className="p-1.5 rounded-md text-violet-600 dark:text-violet-400 hover:bg-violet-500/10 min-w-0 min-h-0"
                          data-testid={`persediaan-opname-${it.kode_barang}-${it.nup}`}
                        >
                          <ClipboardCheck className="w-3.5 h-3.5" />
                        </button>
                        {/* Aksi sekunder ke dropdown BERLABEL — 8 ikon kecil
                            berjejer membuat kolom aksi >220px & aksi harian
                            terdorong keluar layar mobile (temuan audit). */}
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button type="button"
                              aria-label={`Aksi lain ${it.nama_barang}`}
                              title="Aksi lainnya"
                              className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted min-w-0 min-h-0"
                              data-testid={`persediaan-lainnya-${it.kode_barang}-${it.nup}`}>
                              <MoreVertical className="w-3.5 h-3.5" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={() => setPindah({ item: it, lokasi_baru: "", no_bukti: "", keterangan: "", saving: false })}
                              data-testid={`persediaan-pindah-${it.kode_barang}-${it.nup}`}>
                              <Warehouse className="w-4 h-4 mr-2 text-sky-600" />Pindah Lokasi/Gudang
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => openRiwayat(it)}
                              data-testid={`persediaan-riwayat-${it.kode_barang}-${it.nup}`}>
                              <History className="w-4 h-4 mr-2" />Riwayat Transaksi
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => openLayers(it)}
                              data-testid={`persediaan-layers-${it.kode_barang}-${it.nup}`}>
                              <Layers className="w-4 h-4 mr-2 text-amber-600" />Layer FIFO (saldo per layer)
                            </DropdownMenuItem>
                            {isWriter && it.stok > 0 && (
                              <DropdownMenuItem onClick={() => setKoreksiNilai({
                                item: it, jenis: "koreksi_nilai_tambah",
                                nilai: "", alasan: "", no_bukti: "", saving: false,
                              })}
                                data-testid={`persediaan-koreksi-nilai-${it.kode_barang}-${it.nup}`}>
                                <Pencil className="w-4 h-4 mr-2 text-violet-600" />Koreksi Nilai (M98/K98)
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem onClick={() => setForm({
                              mode: "edit", id: it.id, version: it.version,
                              data: {
                                nama_barang: it.nama_barang || "", merk: it.merk || "",
                                tipe: it.tipe || "", satuan: it.satuan || "Buah",
                                lokasi: it.lokasi || "", batas_kritis: it.batas_kritis || 0,
                                expired_default: it.expired_default || "",
                                tahun_anggaran: it.tahun_anggaran || "",
                                keterangan: it.keterangan || "",
                                kode_barang: it.kode_barang, nup: it.nup,
                              },
                            })} data-testid={`persediaan-edit-${it.kode_barang}-${it.nup}`}>
                              <Pencil className="w-4 h-4 mr-2" />Ubah Data Barang
                            </DropdownMenuItem>
                            {isAdmin && (
                              <DropdownMenuItem onClick={() => remove(it)}
                                className="text-red-600 focus:text-red-600"
                                data-testid={`persediaan-delete-${it.kode_barang}-${it.nup}`}>
                                <Trash2 className="w-4 h-4 mr-2" />Hapus
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* ── Paginasi ── */}
        {totalPages > 1 && (
          <div className="flex items-center justify-center gap-2">
            <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => load(page - 1, search, status)} className="gap-1">
              <ChevronLeft className="w-4 h-4" />Sebelumnya
            </Button>
            <span className="text-xs text-muted-foreground">Hal. {page} / {totalPages}</span>
            <Button variant="outline" size="sm" disabled={page >= totalPages || loading} onClick={() => load(page + 1, search, status)} className="gap-1">
              Berikutnya<ChevronRight className="w-4 h-4" />
            </Button>
          </div>
        )}
      </main>

      {/* ── Dialog tambah / edit ── */}
      <Dialog open={!!form} onOpenChange={(o) => { if (!o) setForm(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {form?.mode === "tambah" ? "Tambah Barang Persediaan" : `Ubah — ${form?.data?.kode_barang} · NUP ${form?.data?.nup}`}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {form?.mode === "tambah"
                ? "Kode wajib berawalan '1'. Isi 10 digit — nomor urut 6 digit dibuat otomatis; NUP kosong = otomatis."
                : "Kode & NUP tidak dapat diubah. Stok dikelola lewat transaksi."}
            </DialogDescription>
          </DialogHeader>
          {form && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {form.mode === "tambah" && (
                <>
                  <div className="sm:col-span-1">
                    <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-kode">Kode Barang (10/16 digit)</label>
                    <Input id="psd-kode" className="font-mono" placeholder="cth. 1010101001"
                      value={form.data.kode_barang}
                      onChange={(e) => setField("kode_barang", e.target.value.replace(/\D/g, "").slice(0, 16))}
                      data-testid="persediaan-form-kode" />
                  </div>
                  <div className="sm:col-span-1">
                    <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-nup">NUP (kosong = otomatis)</label>
                    <Input id="psd-nup" className="font-mono" placeholder="otomatis"
                      value={form.data.nup}
                      onChange={(e) => setField("nup", e.target.value.replace(/\D/g, "").slice(0, 6))} />
                  </div>
                </>
              )}
              <div className="sm:col-span-2">
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-nama">Nama Barang</label>
                <Input id="psd-nama" placeholder="cth. Kertas HVS A4 80gr"
                  value={form.data.nama_barang}
                  onChange={(e) => setField("nama_barang", e.target.value)}
                  data-testid="persediaan-form-nama" />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-merk">Merk</label>
                <Input id="psd-merk" value={form.data.merk} onChange={(e) => setField("merk", e.target.value)} />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-tipe">Tipe</label>
                <Input id="psd-tipe" value={form.data.tipe} onChange={(e) => setField("tipe", e.target.value)} />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-satuan">Satuan</label>
                <select
                  id="psd-satuan"
                  value={form.data.satuan}
                  onChange={(e) => setField("satuan", e.target.value)}
                  className="w-full h-9 px-2 rounded-lg border border-border bg-background text-sm text-foreground"
                >
                  {(satuanList.length ? satuanList : ["Buah"]).map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-batas">Batas Kritis</label>
                <Input id="psd-batas" type="number" min="0"
                  value={form.data.batas_kritis}
                  onChange={(e) => setField("batas_kritis", e.target.value)} />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-lokasi">Lokasi/Gudang</label>
                {/* Terhubung daftar gudang terpakai (audit W4 #5) */}
                <Input id="psd-lokasi" list="psd-form-gudang" value={form.data.lokasi} onChange={(e) => setField("lokasi", e.target.value)} />
                <datalist id="psd-form-gudang">
                  {daftarGudang.map((g) => <option key={g} value={g} />)}
                </datalist>
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-expired">Kedaluwarsa Bawaan</label>
                <Input id="psd-expired" type="date"
                  value={form.data.expired_default}
                  onChange={(e) => setField("expired_default", e.target.value)} />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-tahun">Tahun Anggaran</label>
                <Input id="psd-tahun" placeholder="cth. 2026"
                  value={form.data.tahun_anggaran}
                  onChange={(e) => setField("tahun_anggaran", e.target.value.replace(/\D/g, "").slice(0, 4))} />
              </div>
              <div className="sm:col-span-2">
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-ket">Keterangan</label>
                <Input id="psd-ket" value={form.data.keterangan} onChange={(e) => setField("keterangan", e.target.value)} />
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setForm(null)}>Batal</Button>
            <Button onClick={submitForm} disabled={saving} data-testid="persediaan-form-save">
              {saving ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}Simpan
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Dialog transaksi masuk ── */}
      <Dialog open={!!masuk} onOpenChange={(o) => { if (!o) setMasuk(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Transaksi Masuk — {masuk?.item?.nama_barang}</DialogTitle>
            <DialogDescription className="text-xs">
              Membuat layer FIFO baru (harga melekat di layer) dan menambah stok.
              Kode {masuk?.item?.kode_barang} · NUP {masuk?.item?.nup} · stok saat ini {masuk?.item?.stok}.
            </DialogDescription>
          </DialogHeader>
          {masuk && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-in-jenis">Jenis</label>
                <select
                  id="psd-in-jenis"
                  value={masuk.data.jenis}
                  onChange={(e) => setMasuk((m) => ({ ...m, data: { ...m.data, jenis: e.target.value } }))}
                  className="w-full h-9 px-2 rounded-lg border border-border bg-background text-sm text-foreground"
                  data-testid="persediaan-masuk-jenis"
                >
                  {opsiJenisBerkelompok(jenisMasuk.length ? jenisMasuk
                    : [{ key: "pembelian", label: "Pembelian", kode: "M02" }])}
                </select>
                {jenisMasuk.find((j) => j.key === masuk.data.jenis)?.info && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-400 mt-1">
                    {jenisMasuk.find((j) => j.key === masuk.data.jenis).info}
                  </p>
                )}
              </div>
              {pengadaanList.length === 0 && (
                <p className="sm:col-span-2 text-[10px] text-muted-foreground -mt-1">
                  Belum ada BAST/kontrak tercatat di modul Pengadaan — catat di sana bila ingin menautkan dokumen sumber.
                </p>
              )}
              {pengadaanList.length > 0 && (
                <div className="sm:col-span-2">
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-in-perolehan">Perolehan (Pengadaan) — opsional</label>
                  <select id="psd-in-perolehan"
                    value={masuk.data.perolehan_id || ""}
                    onChange={(e) => onPickPerolehan(e.target.value)}
                    className="w-full h-9 px-2 rounded-lg border border-border bg-background text-sm text-foreground"
                    data-testid="persediaan-masuk-perolehan">
                    <option value="">— tanpa tautan dokumen sumber —</option>
                    {pengadaanList.map((p) => (
                      <option key={p.id} value={p.id}>
                        {[p.nomor_bast, p.pihak, p.tanggal_bast].filter(Boolean).join(" · ")}
                      </option>
                    ))}
                  </select>
                  <p className="text-[10px] text-muted-foreground mt-1">Tautkan ke BAST di modul Pengadaan — mengisi otomatis penyedia/kontrak/tanggal yang masih kosong.</p>
                </div>
              )}
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-in-jumlah">Jumlah</label>
                <Input id="psd-in-jumlah" type="number" min="1" placeholder="0"
                  value={masuk.data.jumlah}
                  onChange={(e) => setMasuk((m) => ({ ...m, data: { ...m.data, jumlah: e.target.value } }))}
                  data-testid="persediaan-masuk-jumlah" />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-in-harga">Harga Satuan (Rp)</label>
                <Input id="psd-in-harga" type="number" min="0" placeholder="0"
                  value={masuk.data.harga_satuan}
                  onChange={(e) => setMasuk((m) => ({ ...m, data: { ...m.data, harga_satuan: e.target.value } }))}
                  data-testid="persediaan-masuk-harga" />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-in-expired">Kedaluwarsa Batch</label>
                <Input id="psd-in-expired" type="date"
                  value={masuk.data.expired}
                  onChange={(e) => setMasuk((m) => ({ ...m, data: { ...m.data, expired: e.target.value } }))} />
              </div>
              {/* Pemisah: field wajib (jumlah/harga/kedaluwarsa) di atas, metadata dokumen di bawah */}
              <p className="sm:col-span-2 text-[11px] font-semibold text-muted-foreground border-t border-border pt-2 mt-1">Dokumen sumber (opsional)</p>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-in-bukti">No. Bukti/BAST</label>
                <Input id="psd-in-bukti" placeholder="cth. BAST-12/2026"
                  value={masuk.data.no_bukti}
                  onChange={(e) => setMasuk((m) => ({ ...m, data: { ...m.data, no_bukti: e.target.value } }))} />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-in-jdok">Jenis Dokumen</label>
                <Input id="psd-in-jdok" placeholder="BAST / Kuitansi / Kontrak"
                  value={masuk.data.jenis_dokumen}
                  onChange={(e) => setMasuk((m) => ({ ...m, data: { ...m.data, jenis_dokumen: e.target.value } }))} />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-in-penyedia">Penyedia</label>
                <IsianInstansiLuar id="psd-in-penyedia" teks={masuk.data.penyedia}
                  instansiId={masuk.data.penyedia_instansi_id} instansi={masuk.penyediaInstansi}
                  onUbah={({ teks, instansi }) => setMasuk((m) => ({ ...m, penyediaInstansi: instansi,
                    data: { ...m.data, penyedia: teks, penyedia_instansi_id: instansi?.id || "" } }))}
                  testId="persediaan-masuk-penyedia" />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-in-tgldok">Tgl Dokumen</label>
                <Input id="psd-in-tgldok" type="date"
                  value={masuk.data.tgl_dokumen}
                  onChange={(e) => setMasuk((m) => ({ ...m, data: { ...m.data, tgl_dokumen: e.target.value } }))} />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-in-nokontrak">No. Kontrak</label>
                <Input id="psd-in-nokontrak" placeholder="cth. SPK-05/2026"
                  value={masuk.data.no_kontrak}
                  onChange={(e) => setMasuk((m) => ({ ...m, data: { ...m.data, no_kontrak: e.target.value } }))} />
              </div>
              <div className="sm:col-span-2">
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-in-ket">Keterangan</label>
                <Input id="psd-in-ket"
                  value={masuk.data.keterangan}
                  onChange={(e) => setMasuk((m) => ({ ...m, data: { ...m.data, keterangan: e.target.value } }))} />
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setMasuk(null)}>Batal</Button>
            <Button onClick={submitMasuk} disabled={saving} className="bg-emerald-600 hover:bg-emerald-700" data-testid="persediaan-masuk-simpan">
              {saving ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : <PackagePlus className="w-4 h-4 mr-1.5" />}Catat Masuk
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Dialog transaksi keluar ── */}
      <Dialog open={!!keluar} onOpenChange={(o) => { if (!o) setKeluar(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Transaksi Keluar — {keluar?.item?.nama_barang}</DialogTitle>
            <DialogDescription className="text-xs">
              Mengonsumsi layer FIFO tertua dulu; nilai keluar dihitung dari harga
              layer terpakai. Stok tersedia: {keluar?.item?.stok}.
            </DialogDescription>
          </DialogHeader>
          {keluar && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-out-jenis">Jenis</label>
                <select
                  id="psd-out-jenis"
                  value={keluar.data.jenis}
                  onChange={(e) => setKeluar((m) => ({ ...m, data: { ...m.data, jenis: e.target.value } }))}
                  className="w-full h-9 px-2 rounded-lg border border-border bg-background text-sm text-foreground"
                  data-testid="persediaan-keluar-jenis"
                >
                  {opsiJenisBerkelompok(jenisKeluar.length ? jenisKeluar
                    : [{ key: "habis_pakai", label: "Habis Pakai", kode: "K01" }])}
                </select>
                {jenisKeluar.find((j) => j.key === keluar.data.jenis)?.info && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-400 mt-1">
                    {jenisKeluar.find((j) => j.key === keluar.data.jenis).info}
                  </p>
                )}
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-out-jumlah">Jumlah (maks {keluar.item.stok})</label>
                <Input id="psd-out-jumlah" type="number" min="1" max={keluar.item.stok} placeholder="0"
                  value={keluar.data.jumlah}
                  onChange={(e) => setKeluar((m) => ({ ...m, data: { ...m.data, jumlah: e.target.value } }))}
                  data-testid="persediaan-keluar-jumlah" />
              </div>
              {/* Penerima ber-NIP: bukti pengeluaran barang harus menyebut
                  SIAPA yang menerima, bukan hanya unitnya. Tetap boleh teks
                  bebas — penerima bisa saja belum ada di master, atau bukan
                  pegawai satker ini. */}
              <div>
                <label className="text-xs font-medium text-foreground mb-1 flex items-center gap-1.5" htmlFor="psd-out-penerima">
                  Penerima (Master Pegawai)
                  <IkonKelompok nomor={keluar.data.penerima_nip} />
                </label>
                <div className="flex items-start gap-1.5">
                <Input id="psd-out-penerima" list="psd-penerima-list" className="flex-1 min-w-0"
                  placeholder="ketik nama atau NIP penerima"
                  value={keluar.data.penerima_teks || ""}
                  onChange={(e) => setKeluar((m) => {
                    const teks = e.target.value;
                    const cocok = cocokkanPenerima(teks, penerimaOpsi);
                    return { ...m, data: { ...m.data, penerima_teks: teks,
                      penerima_nip: cocok?.nip || "",
                      // Unit ikut terisi dari master HANYA bila operator belum
                      // mengetiknya sendiri — isian tangan tak boleh ditimpa.
                      unit_penerima: (cocok?.unit && !m.data.unit_penerima)
                        ? cocok.unit : m.data.unit_penerima } };
                  })}
                  data-testid="persediaan-keluar-penerima" />
                {/* Orang luar (PGW-08): penerima dari instansi eksternal /
                    pihak ketiga — dicari di direktori bersama. */}
                <TombolOrangLuar testId="persediaan-keluar-penerima-luar"
                  onPilih={(o) => {
                    const opsi = opsiPenerimaLuar(o);
                    setPenerimaOpsi((daftar) => (daftar.some((x) => x.label === opsi.label)
                      ? daftar : [...daftar, opsi]));
                    setKeluar((m) => ({ ...m, data: { ...m.data, penerima_teks: opsi.label,
                      penerima_nip: opsi.nip,
                      unit_penerima: m.data.unit_penerima || opsi.unit } }));
                  }} />
                </div>
                <datalist id="psd-penerima-list">
                  {penerimaOpsi.map((o) => <option key={o.label} value={o.label} />)}
                </datalist>
                <p className="text-[11px] text-muted-foreground mt-1"
                  data-testid="persediaan-keluar-penerima-info">
                  {keluar.data.penerima_nip
                    ? `Tertaut ${penerimaOpsi.find((o) => o.nip === keluar.data.penerima_nip)?.luar
                      ? "direktori orang luar" : "Master Pegawai"} — NIP ${keluar.data.penerima_nip}`
                    : "Belum tertaut Master Pegawai; bukti keluar hanya menyebut unitnya."}
                </p>
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-out-unit">Unit Penerima</label>
                <Input id="psd-out-unit" list="psd-unit-kerja-list" placeholder="cth. Bagian Umum"
                  value={keluar.data.unit_penerima}
                  onChange={(e) => setKeluar((m) => ({ ...m, data: { ...m.data, unit_penerima: e.target.value } }))} />
                <datalist id="psd-unit-kerja-list">
                  {unitKerjaList.map((u) => <option key={u} value={u} />)}
                </datalist>
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-out-bukti">No. Bukti</label>
                <Input id="psd-out-bukti"
                  value={keluar.data.no_bukti}
                  onChange={(e) => setKeluar((m) => ({ ...m, data: { ...m.data, no_bukti: e.target.value } }))} />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-out-ket">Keterangan</label>
                <Input id="psd-out-ket"
                  value={keluar.data.keterangan}
                  onChange={(e) => setKeluar((m) => ({ ...m, data: { ...m.data, keterangan: e.target.value } }))} />
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setKeluar(null)}>Batal</Button>
            <Button onClick={submitKeluar} disabled={saving} className="bg-red-600 hover:bg-red-700" data-testid="persediaan-keluar-simpan">
              {saving ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : <PackageMinus className="w-4 h-4 mr-1.5" />}Catat Keluar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SesiOpnameDialog open={sesiOpname} onClose={() => setSesiOpname(false)}
        gudang={gudang} isAdmin={isAdmin}
        onSelesai={() => { load(page, search, status); refreshRingkasan(); }} />

      {/* ── Dialog opname per barang ── */}
      <Dialog open={!!opname} onOpenChange={(o) => { if (!o) setOpname(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Opname Fisik — {opname?.item?.nama_barang}</DialogTitle>
            <DialogDescription className="text-xs">
              Stok buku saat ini: <b>{opname?.item?.stok}</b>. Hasil yang sesuai buku tetap
              dicatat sebagai bukti barang sudah dihitung. Selisih dibukukan otomatis
              (kurang = konsumsi FIFO; lebih = layer penyesuaian) + jurnal opname.
            </DialogDescription>
          </DialogHeader>
          {opname && (
            <div className="space-y-3">
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-op-fisik">Stok Fisik Hasil Hitung</label>
                <Input id="psd-op-fisik" type="number" min="0"
                  value={opname.stok_fisik}
                  onChange={(e) => setOpname((m) => ({ ...m, stok_fisik: e.target.value }))}
                  data-testid="persediaan-opname-fisik" />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-op-alasan">Alasan Selisih (wajib bila fisik ≠ buku — bahan CaLK)</label>
                <Input id="psd-op-alasan" placeholder="cth. susut pemakaian tidak tercatat"
                  value={opname.alasan}
                  onChange={(e) => setOpname((m) => ({ ...m, alasan: e.target.value }))}
                  data-testid="persediaan-opname-alasan" />
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setOpname(null)}>Batal</Button>
            <Button onClick={submitOpname} disabled={saving} className="bg-violet-600 hover:bg-violet-700" data-testid="persediaan-opname-simpan">
              {saving ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : <ClipboardCheck className="w-4 h-4 mr-1.5" />}Rekam Opname
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Dialog BAOF ── */}
      <Dialog open={!!baof} onOpenChange={(o) => { if (!o) setBaof(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Berita Acara Opname Fisik (BAOF)</DialogTitle>
            <DialogDescription className="text-xs">
              Berisi seluruh penyesuaian opname pada tanggal terpilih + 3 penandatangan.
            </DialogDescription>
          </DialogHeader>
          {baof && (
            <div>
              <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-baof-tgl">Tanggal Opname</label>
              <Input id="psd-baof-tgl" type="date" value={baof.tanggal}
                onChange={(e) => setBaof((m) => ({ ...m, tanggal: e.target.value }))} />
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setBaof(null)}>Batal</Button>
            <Button
              onClick={() => {
                if (!baof?.tanggal) { toast.error("Pilih tanggal"); return; }
                downloadFileWithProgress(
                  `${API}/persediaan/opname/baof-pdf?tanggal=${baof.tanggal}`,
                  `BAOF_${baof.tanggal}.pdf`,
                  { label: "Berita Acara Opname Fisik" },
                ).catch(() => {});
                setBaof(null);
              }}
              data-testid="persediaan-baof-unduh"
            >
              <FileDown className="w-4 h-4 mr-1.5" />Unduh PDF
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Dialog rentang laporan mutasi ── */}
      <Dialog open={!!mutasi} onOpenChange={(o) => { if (!o) setMutasi(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Laporan Mutasi Persediaan</DialogTitle>
            <DialogDescription className="text-xs">
              Saldo awal → masuk → keluar → saldo akhir per barang, dihitung dari jurnal transaksi.
            </DialogDescription>
          </DialogHeader>
          {mutasi && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-mut-dari">Dari</label>
                <Input id="psd-mut-dari" type="date" value={mutasi.dari}
                  onChange={(e) => setMutasi((m) => ({ ...m, dari: e.target.value }))} />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-mut-sampai">Sampai</label>
                <Input id="psd-mut-sampai" type="date" value={mutasi.sampai}
                  onChange={(e) => setMutasi((m) => ({ ...m, sampai: e.target.value }))} />
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setMutasi(null)}>Batal</Button>
            <Button
              onClick={() => {
                if (!mutasi?.dari || !mutasi?.sampai) { toast.error("Isi rentang tanggal"); return; }
                downloadFileWithProgress(
                  `${API}/persediaan/laporan/mutasi-pdf?dari=${mutasi.dari}&sampai=${mutasi.sampai}`,
                  `Laporan_Mutasi_Persediaan_${mutasi.dari}_${mutasi.sampai}.pdf`,
                  { label: "Laporan Mutasi Persediaan" },
                ).catch(() => {});
                setMutasi(null);
              }}
              data-testid="persediaan-mutasi-unduh"
            >
              <FileDown className="w-4 h-4 mr-1.5" />Unduh PDF
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Dialog Laporan Mutasi gaya SAKTI (per akun neraca) ── */}
      <Dialog open={!!mutasiSakti} onOpenChange={(o) => { if (!o) setMutasiSakti(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Laporan Mutasi Persediaan (SAKTI)</DialogTitle>
            <DialogDescription className="text-xs">
              Per akun neraca: SALDO AWAL → MUTASI TAMBAH → MUTASI KURANG →
              NILAI akhir (rupiah, termasuk koreksi nilai).
            </DialogDescription>
          </DialogHeader>
          {mutasiSakti && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-mutsak-dari">Dari</label>
                <Input id="psd-mutsak-dari" type="date" value={mutasiSakti.dari}
                  onChange={(e) => setMutasiSakti((m) => ({ ...m, dari: e.target.value }))} />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-mutsak-sampai">Sampai</label>
                <Input id="psd-mutsak-sampai" type="date" value={mutasiSakti.sampai}
                  onChange={(e) => setMutasiSakti((m) => ({ ...m, sampai: e.target.value }))} />
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setMutasiSakti(null)}>Batal</Button>
            <Button
              onClick={() => {
                if (!mutasiSakti?.dari || !mutasiSakti?.sampai) { toast.error("Isi rentang tanggal"); return; }
                downloadFileWithProgress(
                  `${API}/persediaan/laporan/sakti/mutasi-pdf?dari=${mutasiSakti.dari}&sampai=${mutasiSakti.sampai}`,
                  `Laporan_Mutasi_Persediaan_SAKTI_${mutasiSakti.dari}_${mutasiSakti.sampai}.pdf`,
                  { label: "Laporan Mutasi Barang Persediaan (SAKTI)" },
                ).catch(() => {});
                setMutasiSakti(null);
              }}
              data-testid="sakti-mutasi-unduh"
            >
              <FileDown className="w-4 h-4 mr-1.5" />Unduh PDF
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Dialog riwayat transaksi ── */}
      {/* ── Dialog pindah gudang (ber-jurnal) ── */}
      <Dialog open={!!pindah} onOpenChange={(o) => { if (!o) setPindah(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Pindah Lokasi/Gudang</DialogTitle>
            <DialogDescription className="text-xs">
              {pindah && `${pindah.item.nama_barang} (${pindah.item.kode_barang} · NUP ${pindah.item.nup}) — lokasi saat ini: ${pindah.item.lokasi || "—"}. Stok & layer FIFO tidak berubah; perpindahan tercatat di jurnal.`}
            </DialogDescription>
          </DialogHeader>
          <div>
            <label className="text-xs font-medium text-foreground block mb-1" htmlFor="pindah-lokasi">Lokasi/Gudang tujuan</label>
            <Input id="pindah-lokasi" list="pindah-daftar-gudang" placeholder="mis. Gudang Cabang"
              value={pindah?.lokasi_baru || ""}
              onChange={(e) => setPindah((p) => ({ ...p, lokasi_baru: e.target.value }))}
              data-testid="persediaan-pindah-lokasi" />
            <datalist id="pindah-daftar-gudang">
              {daftarGudang.map((g) => <option key={g} value={g} />)}
            </datalist>
          </div>
          <div>
            <label className="text-xs font-medium text-foreground block mb-1" htmlFor="pindah-bukti">No. Bukti (opsional)</label>
            <Input id="pindah-bukti" value={pindah?.no_bukti || ""}
              onChange={(e) => setPindah((p) => ({ ...p, no_bukti: e.target.value }))} />
          </div>
          <div>
            <label className="text-xs font-medium text-foreground block mb-1" htmlFor="pindah-ket">Keterangan (opsional)</label>
            <Input id="pindah-ket" value={pindah?.keterangan || ""}
              onChange={(e) => setPindah((p) => ({ ...p, keterangan: e.target.value }))} />
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => setPindah(null)}>Batal</Button>
            <Button onClick={kirimPindahGudang}
              disabled={pindah?.saving || !pindah?.lokasi_baru?.trim()}
              className="bg-sky-600 hover:bg-sky-700 text-white" data-testid="persediaan-pindah-simpan">
              {pindah?.saving ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : <Warehouse className="w-4 h-4 mr-1.5" />}Pindahkan
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!riwayat} onOpenChange={(o) => { if (!o) setRiwayat(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Riwayat — {riwayat?.item?.nama_barang}</DialogTitle>
            <DialogDescription className="text-xs">
              Jurnal transaksi (terbaru dulu) · kode {riwayat?.item?.kode_barang} · NUP {riwayat?.item?.nup}
            </DialogDescription>
          </DialogHeader>
          {(riwayat?.rows?.length || 0) > 0 && (
            <Button variant="outline" size="sm" className="gap-1.5 self-start"
              onClick={() => downloadFileWithProgress(
                `${API}/persediaan/${riwayat.item.id}/kartu-barang-pdf`,
                `Kartu_Barang_${riwayat.item.kode_barang || riwayat.item.id}.pdf`,
                { label: `Kartu Barang ${riwayat.item.nama_barang}` },
              ).catch(() => {})}
              data-testid="persediaan-kartu-barang">
              <FileDown className="w-3.5 h-3.5" />Kartu Barang (PDF)
            </Button>
          )}
          {riwayat?.loading ? (
            <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-emerald-600" /></div>
          ) : (riwayat?.rows?.length || 0) === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">Belum ada transaksi — catat transaksi masuk untuk mengisi stok.</p>
          ) : (
            <div className="space-y-2">
              {riwayat.rows.map((t) => (
                <div key={t.id} className="rounded-lg border border-border p-2.5 text-xs" data-testid={`riwayat-item-${t.id}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className={`px-2 py-0.5 rounded-full font-semibold ${
                      t.arah === "masuk" ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : t.arah === "mutasi" ? "bg-sky-500/15 text-sky-600 dark:text-sky-400"
                          : t.arah === "nilai" ? "bg-violet-500/15 text-violet-600 dark:text-violet-400"
                            : t.arah === "hapus" ? "bg-slate-500/15 text-slate-600 dark:text-slate-300"
                              : "bg-red-500/15 text-red-600 dark:text-red-400"}`}>
                      {t.jenis_label}{t.kode_sakti ? ` (${t.kode_sakti})` : ""}
                    </span>
                    <span className="text-muted-foreground">{(t.timestamp || "").slice(0, 16).replace("T", " ")}</span>
                  </div>
                  {t.arah === "mutasi" ? (
                    <p className="mt-1.5 text-foreground">
                      {t.lokasi_dari || "—"} → <b>{t.lokasi_ke || "—"}</b>
                      <span className="text-muted-foreground"> · stok tetap {t.stok_sesudah}</span>
                    </p>
                  ) : t.arah === "nilai" ? (
                    /* Koreksi nilai: kuantitas tetap — total ber-tanda
                       (negatif = koreksi kurang), jangan pola "−0 × Rp0". */
                    <p className="mt-1.5 text-foreground">
                      Nilai {Number(t.total) >= 0 ? "+" : "−"}<b>{fmtRp(Math.abs(Number(t.total || 0)))}</b>
                      <span className="text-muted-foreground"> · kuantitas tetap {t.stok_sesudah}</span>
                    </p>
                  ) : t.arah === "hapus" ? (
                    <p className="mt-1.5 text-foreground">
                      {t.jumlah} unit senilai <b>{fmtRp(t.total)}</b> dihapus dari daftar
                      <span className="text-muted-foreground"> · stok tak berubah ({t.stok_sesudah})</span>
                    </p>
                  ) : (
                    <p className="mt-1.5 text-foreground">
                      {t.arah === "masuk" ? "+" : "−"}{t.jumlah} × {fmtRp(t.harga_satuan)} = <b>{fmtRp(t.total)}</b>
                      <span className="text-muted-foreground"> · stok {t.stok_sebelum} → {t.stok_sesudah}</span>
                    </p>
                  )}
                  {(t.no_bukti || t.penyedia || t.keterangan) && (
                    <p className="mt-1 text-muted-foreground">
                      {[t.no_bukti && `Bukti: ${t.no_bukti}`, t.penyedia && `Penyedia: ${t.penyedia}`, t.keterangan]
                        .filter(Boolean).join(" · ")}
                      {t.penyedia_instansi_id && <>{" "}<IkonKelompok
                        kunciIkon={kunciIkon(t.penyedia_kelompok, t.penyedia_tataran)} /></>}
                    </p>
                  )}
                  <p className="mt-0.5 text-muted-foreground">Petugas: {t.petugas}</p>
                </div>
              ))}
              {(riwayat?.rows?.length || 0) < (riwayat?.total || 0) && (
                <Button variant="outline" size="sm" className="w-full gap-1.5"
                  disabled={riwayat?.loading} onClick={muatRiwayatLagi}
                  data-testid="persediaan-riwayat-muat-lagi">
                  {riwayat?.loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                  Muat lebih ({riwayat?.rows?.length}/{riwayat?.total})
                </Button>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Dialog rincian layer FIFO (read-only) ── */}
      <Dialog open={!!layers} onOpenChange={(o) => { if (!o) setLayers(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Layer FIFO — {layers?.item?.nama_barang}</DialogTitle>
            <DialogDescription className="text-xs">
              Saldo per layer (harga melekat) · dikonsumsi tertua dulu · kode {layers?.item?.kode_barang} · NUP {layers?.item?.nup}
            </DialogDescription>
          </DialogHeader>
          {layers?.loading ? (
            <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-amber-600" /></div>
          ) : (layers?.rows?.length || 0) === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">Belum ada layer — stok kosong. Catat transaksi masuk untuk membuat layer.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-left text-muted-foreground">
                    <th className="px-2 py-2 font-semibold">Tanggal</th>
                    <th className="px-2 py-2 font-semibold text-right">Qty</th>
                    <th className="px-2 py-2 font-semibold text-right">Harga</th>
                    <th className="px-2 py-2 font-semibold text-right">Nilai</th>
                    <th className="px-2 py-2 font-semibold">Kedaluwarsa</th>
                    <th className="px-2 py-2 font-semibold">Ref</th>
                  </tr>
                </thead>
                <tbody>
                  {layers.rows.map((b, idx) => (
                    <tr key={b.batch_id || idx} className="border-b border-border/60 last:border-0" data-testid={`layer-row-${idx}`}>
                      <td className="px-2 py-1.5 whitespace-nowrap">{String(b.tanggal || "").slice(0, 10) || "—"}</td>
                      <td className="px-2 py-1.5 text-right font-mono">{Number(b.qty || 0)}</td>
                      <td className="px-2 py-1.5 text-right whitespace-nowrap">{fmtRp(b.harga)}</td>
                      <td className="px-2 py-1.5 text-right whitespace-nowrap font-semibold">{fmtRp(Number(b.qty || 0) * Number(b.harga || 0))}</td>
                      <td className="px-2 py-1.5 whitespace-nowrap text-muted-foreground">{b.expired || "—"}</td>
                      <td className="px-2 py-1.5 text-muted-foreground truncate max-w-[110px]" title={b.ref || ""}>{b.ref || "—"}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-border font-bold text-foreground">
                    <td className="px-2 py-2">Jumlah</td>
                    <td className="px-2 py-2 text-right font-mono">{layers.rows.reduce((s, b) => s + Number(b.qty || 0), 0)}</td>
                    <td className="px-2 py-2"></td>
                    <td className="px-2 py-2 text-right whitespace-nowrap">{fmtRp(layers.rows.reduce((s, b) => s + Number(b.qty || 0) * Number(b.harga || 0), 0))}</td>
                    <td className="px-2 py-2" colSpan={2}></td>
                  </tr>
                </tfoot>
              </table>
              <p className="text-[10px] text-muted-foreground mt-2">
                Nilai persediaan = Σ (qty × harga) per layer (FIFO murni, bukan rata-rata). Total qty = stok saat ini {layers?.item?.stok}.
              </p>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Dialog transaksi massal per dokumen ── */}
      <Dialog open={!!massal} onOpenChange={(o) => { if (!o) setMassal(null); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Transaksi Massal — Satu Dokumen</DialogTitle>
            <DialogDescription className="text-xs">
              Satu bukti (BAST/kuitansi/nota dinas) untuk banyak barang sekaligus;
              arah masuk otomatis menghasilkan <b>LPB ber-nomor</b>. Tiap barang tetap
              tercatat sebagai transaksi berjurnal FIFO tersendiri. (Register modul
              Pengadaan = tertib dokumen BAST/kontrak — bukan pencatat stok; tautkan
              lewat kolom Perolehan di bawah.)
            </DialogDescription>
          </DialogHeader>
          {massal && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-m-arah">Arah</label>
                  <select id="psd-m-arah" value={massal.arah}
                    onChange={(e) => setMassal((m) => ({
                      ...m, arah: e.target.value,
                      jenis: e.target.value === "masuk" ? "pembelian" : "habis_pakai",
                    }))}
                    className="w-full h-9 px-2 rounded-lg border border-border bg-background text-sm text-foreground"
                    data-testid="persediaan-massal-arah">
                    <option value="masuk">Masuk</option>
                    <option value="keluar">Keluar</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-m-jenis">Jenis</label>
                  <select id="psd-m-jenis" value={massal.jenis}
                    onChange={(e) => setMField("jenis", e.target.value)}
                    className="w-full h-9 px-2 rounded-lg border border-border bg-background text-sm text-foreground"
                    data-testid="persediaan-massal-jenis">
                    {(massal.arah === "masuk" ? jenisMasuk : jenisKeluar).map((j) => (
                      <option key={j.key} value={j.key}>{j.label} ({j.kode})</option>
                    ))}
                  </select>
                  {(massal.arah === "masuk" ? jenisMasuk : jenisKeluar).find((j) => j.key === massal.jenis)?.info && (
                    <p className="text-[10px] text-amber-600 dark:text-amber-400 mt-1">
                      {(massal.arah === "masuk" ? jenisMasuk : jenisKeluar).find((j) => j.key === massal.jenis).info}
                    </p>
                  )}
                </div>
                <div>
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-m-bukti">No. Bukti / LPB</label>
                  <Input id="psd-m-bukti" placeholder={massal.booking_otomatis ? "otomatis dari Persuratan" : "cth. BAST-15/VII/2026"}
                    value={massal.no_bukti} onChange={(e) => setMField("no_bukti", e.target.value)}
                    disabled={!!massal.booking_otomatis}
                    data-testid="persediaan-massal-bukti" />
                  {massal.arah === "masuk" && (
                    <label className="flex items-center gap-2 text-[11px] mt-1 cursor-pointer text-muted-foreground">
                      <input type="checkbox" checked={!!massal.booking_otomatis} className="w-3.5 h-3.5"
                        onChange={(e) => setMassal((m) => ({ ...m, booking_otomatis: e.target.checked, no_bukti: e.target.checked ? "" : m.no_bukti }))}
                        data-testid="persediaan-massal-booking" />
                      Nomor LPB otomatis (tercatat di buku agenda Persuratan)
                    </label>
                  )}
                  {/* Parameter SAMA dengan booking_nomor_lpb backend:
                      modul persediaan + Laporan + tanggal dokumen. */}
                  {massal.arah === "masuk" && (
                    <PerkiraanNomor aktif={!!massal.booking_otomatis} modul="persediaan"
                      jenisNaskah="Laporan" tanggal={massal.tgl_dokumen}
                      klasifikasi={massal.kode_klasifikasi}
                      onKlasifikasi={(v) => setMassal((m) => ({ ...m, kode_klasifikasi: v }))}
                      testId="persediaan-perkiraan-nomor" />
                  )}
                </div>
                {massal.arah === "masuk" ? (
                  <>
                    <div>
                      <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-m-jdok">Jenis Dokumen</label>
                      <Input id="psd-m-jdok" placeholder="BAST / Kuitansi / Kontrak"
                        value={massal.jenis_dokumen} onChange={(e) => setMField("jenis_dokumen", e.target.value)} />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-m-penyedia">Penyedia</label>
                      <IsianInstansiLuar id="psd-m-penyedia" teks={massal.penyedia}
                        instansiId={massal.penyedia_instansi_id} instansi={massal.penyediaInstansi}
                        onUbah={({ teks, instansi }) => setMassal((m) => ({ ...m, penyedia: teks,
                          penyedia_instansi_id: instansi?.id || "", penyediaInstansi: instansi }))}
                        testId="persediaan-massal-penyedia" />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-m-tgldok">Tgl Dokumen</label>
                      <Input id="psd-m-tgldok" type="date" value={massal.tgl_dokumen}
                        onChange={(e) => setMField("tgl_dokumen", e.target.value)} />
                    </div>
                    {pengadaanList.length > 0 && (
                      <div className="sm:col-span-2">
                        <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-m-perolehan">Perolehan (Pengadaan) — opsional</label>
                        <select id="psd-m-perolehan" value={massal.perolehan_id}
                          onChange={(e) => {
                            const id = e.target.value;
                            const p = pengadaanList.find((x) => x.id === id);
                            // Auto-isi field dokumen (selaras dialog masuk tunggal)
                            setMassal((m) => ({ ...m, perolehan_id: id,
                              ...(m.penyedia ? {} : { penyedia_instansi_id: p?.pihak_instansi_id || "",
                                penyediaInstansi: instansiDariPerolehan(p) }),
                              penyedia: m.penyedia || (p?.pihak ?? ""),
                              tgl_dokumen: m.tgl_dokumen || (p?.tanggal_bast ?? ""),
                              no_bukti: m.no_bukti || (p?.nomor_bast ?? ""),
                              jenis_dokumen: m.jenis_dokumen || (p ? "BAST" : m.jenis_dokumen) }));
                          }}
                          className="w-full h-9 px-2 rounded-lg border border-border bg-background text-sm text-foreground"
                          data-testid="persediaan-massal-perolehan">
                          <option value="">— tanpa tautan dokumen sumber —</option>
                          {pengadaanList.map((pp) => (
                            <option key={pp.id} value={pp.id}>
                              {[pp.nomor_bast, pp.pihak, pp.tanggal_bast].filter(Boolean).join(" · ")}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div>
                      <label className="text-xs font-medium text-foreground mb-1 flex items-center gap-1.5" htmlFor="psd-m-penerima">
                        Penerima (Master Pegawai)
                        <IkonKelompok nomor={massal.penerima_nip} />
                      </label>
                      <div className="flex items-start gap-1.5">
                      <Input id="psd-m-penerima" list="psd-m-penerima-list" className="flex-1 min-w-0"
                        placeholder="ketik nama atau NIP penerima"
                        value={massal.penerima_teks || ""}
                        onChange={(e) => {
                          const teks = e.target.value;
                          const cocok = cocokkanPenerima(teks, penerimaOpsi);
                          setMField("penerima_teks", teks);
                          setMField("penerima_nip", cocok?.nip || "");
                          if (cocok?.unit && !massal.unit_penerima) {
                            setMField("unit_penerima", cocok.unit);
                          }
                        }}
                        data-testid="persediaan-massal-penerima" />
                      <TombolOrangLuar testId="persediaan-massal-penerima-luar"
                        onPilih={(o) => {
                          const opsi = opsiPenerimaLuar(o);
                          setPenerimaOpsi((daftar) => (daftar.some((x) => x.label === opsi.label)
                            ? daftar : [...daftar, opsi]));
                          setMField("penerima_teks", opsi.label);
                          setMField("penerima_nip", opsi.nip);
                          if (opsi.unit && !massal.unit_penerima) setMField("unit_penerima", opsi.unit);
                        }} />
                      </div>
                      <datalist id="psd-m-penerima-list">
                        {penerimaOpsi.map((o) => <option key={o.label} value={o.label} />)}
                      </datalist>
                    </div>
                    <div>
                      <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-m-unit">Unit Penerima</label>
                      <Input id="psd-m-unit" list="psd-m-unit-kerja-list" placeholder="cth. Bagian Umum"
                        value={massal.unit_penerima} onChange={(e) => setMField("unit_penerima", e.target.value)} />
                      <datalist id="psd-m-unit-kerja-list">
                        {unitKerjaList.map((u) => <option key={u} value={u} />)}
                      </datalist>
                    </div>
                  </>
                )}
                <div className={massal.arah === "masuk" ? "" : "sm:col-span-1"}>
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-m-ket">Keterangan</label>
                  <Input id="psd-m-ket" value={massal.keterangan}
                    onChange={(e) => setMField("keterangan", e.target.value)} />
                </div>
              </div>

              {/* Pencarian & daftar barang dokumen */}
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psd-m-cari">Tambah barang</label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <Input id="psd-m-cari" className="pl-8" placeholder="Cari kode/nama barang (min. 2 huruf)"
                    value={massal.cari} onChange={(e) => setMField("cari", e.target.value)}
                    data-testid="persediaan-massal-cari" />
                  {(massal.mencari || massal.hasil.length > 0) && massal.cari.trim().length >= 2 && (
                    <div className="absolute z-50 mt-1 w-full max-h-44 overflow-y-auto rounded-lg border border-border bg-card shadow-lg">
                      {massal.mencari ? (
                        <div className="flex justify-center py-3"><Loader2 className="w-4 h-4 animate-spin text-emerald-600" /></div>
                      ) : massal.hasil.map((it) => (
                        <button key={it.id} type="button" onClick={() => tambahItemMassal(it)}
                          className="w-full px-2.5 py-1.5 text-left hover:bg-muted"
                          data-testid={`persediaan-massal-pilih-${it.kode_barang}-${it.nup}`}>
                          <span className="block text-xs font-semibold text-foreground truncate">{it.nama_barang}</span>
                          <span className="block text-[10px] text-muted-foreground font-mono">{it.kode_barang} · NUP {it.nup} · stok {it.stok}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {massal.items.length > 0 && (
                <ul className="space-y-1.5">
                  {massal.items.map((it) => {
                    const gagal = massal.laporan?.hasil?.find((h) => h.persediaan_id === it.id && !h.ok);
                    return (
                      <li key={it.id} className={`rounded-lg border p-2 ${gagal ? "border-red-500/60 bg-red-500/5" : "border-border"}`}>
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="min-w-0 flex-1 basis-full sm:basis-0">
                            <p className="text-xs font-semibold text-foreground truncate">{it.nama_barang}</p>
                            <p className="text-[10px] text-muted-foreground font-mono">{it.kode_barang} · NUP {it.nup} · stok {it.stok} {it.satuan || ""}</p>
                          </div>
                          <Input type="number" min="1" placeholder="Jml" className="w-20 h-8 text-xs"
                            value={it.jumlah} onChange={(e) => setItemMassal(it.id, "jumlah", e.target.value)}
                            data-testid={`persediaan-massal-jumlah-${it.kode_barang}-${it.nup}`} />
                          {massal.arah === "masuk" && (
                            <>
                              <Input type="number" min="0" placeholder="Harga" className="w-28 h-8 text-xs"
                                value={it.harga_satuan} onChange={(e) => setItemMassal(it.id, "harga_satuan", e.target.value)} />
                              <Input type="date" title="Kedaluwarsa batch (opsional)" className="w-28 sm:w-32 h-8 text-xs"
                                value={it.expired} onChange={(e) => setItemMassal(it.id, "expired", e.target.value)} />
                            </>
                          )}
                          <button type="button" onClick={() => hapusItemMassal(it.id)} aria-label="Hapus barang"
                            title="Hapus barang dari daftar"
                            className="h-8 w-8 rounded-lg border border-border text-red-500 flex items-center justify-center hover:bg-red-500/10 flex-shrink-0 min-h-0 min-w-0">
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        {gagal && <p className="mt-1 text-[11px] text-red-500">Gagal: {gagal.error}</p>}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setMassal(null)}>Batal</Button>
            <Button onClick={submitMassal} disabled={massal?.saving || (massal?.items?.length || 0) === 0}
              className="bg-emerald-600 hover:bg-emerald-700" data-testid="persediaan-massal-simpan">
              {massal?.saving ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : <ListPlus className="w-4 h-4 mr-1.5" />}
              Catat {massal?.items?.length || 0} Barang
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Dialog Riwayat LPB (unduh ulang) ── */}
      <Dialog open={!!riwayatLpb} onOpenChange={(o) => { if (!o) setRiwayatLpb(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Riwayat Laporan Penerimaan Barang</DialogTitle>
            <DialogDescription className="text-xs">
              LPB <strong>persediaan</strong> (dari transaksi massal masuk) dan
              LPB <strong>aset/BMN</strong> (dari &quot;Catat Semua Barang&quot; di Pengadaan)
              tercatat di sini — unduh ulang atau kirim untuk ditandatangani kapan pun.
            </DialogDescription>
          </DialogHeader>
          {/* Daftar periksa kelengkapan berkas OPSIONAL — bawaan mati.
              LPB dibaca berulang-ulang sebagai bukti penerimaan; daftar
              periksa yang selalu ikut membuatnya berlipat panjang tanpa
              diminta. Pilihannya di sini, bukan di tiap baris: ia menyangkut
              BENTUK CETAKAN, bukan sifat LPB-nya. */}
          <label className="flex items-start gap-2 text-[11px] text-muted-foreground cursor-pointer">
            <input type="checkbox" className="mt-0.5 h-4 w-4 flex-shrink-0"
              checked={lpbKelengkapan}
              onChange={(e) => setLpbKelengkapan(e.target.checked)}
              data-testid="lpb-opsi-kelengkapan" />
            <span>
              Sertakan <b>daftar kelengkapan berkas</b> pada PDF yang diunduh —
              berkas apa saja yang menyertai tiap golongan barang.
            </span>
          </label>
          {riwayatLpb?.loading ? (
            <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-emerald-600" /></div>
          ) : (riwayatLpb?.items || []).length === 0 ? (
            <p className="text-center text-xs text-muted-foreground py-6">Belum ada LPB — buat lewat &quot;Transaksi Massal&quot; arah masuk, atau &quot;Catat Semua Barang&quot; di Pengadaan.</p>
          ) : (
            <ul className="divide-y divide-border/60">
              {riwayatLpb.items.map((l) => {
                const isAset = String(l.kategori || "") === "aset";
                const isGabungan = String(l.kategori || "") === "gabungan";
                return (
                  <li key={l.id} className="py-2 flex items-start justify-between gap-2" data-testid={`lpb-riwayat-${l.id}`}>
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-xs text-foreground break-all">{l.nomor || "(tanpa nomor)"}</p>
                      <div className="flex flex-wrap items-center gap-1 mt-0.5">
                        <span className={`text-[9px] font-semibold px-1.5 py-0.5 rounded ${
                          isGabungan
                            ? "bg-violet-500/15 text-violet-700 dark:text-violet-300"
                            : isAset
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300"}`}>
                          {isGabungan
                            ? `gabungan${l.jumlah_bast ? ` · ${l.jumlah_bast} BAST` : ""}`
                            : isAset ? "aset/BMN" : "persediaan"}
                        </span>
                        {/* Status TTD LANGSUNG dari modul e-sign (ringkasan
                            `ttd` yang ikut daftar) — bukan hanya tautan balik
                            yang baru ada setelah SEMUA pihak meneken. Tanpa
                            ini "menunggu TTD" tak pernah bisa menjawab
                            berapa yang sudah meneken dan berapa sisa waktunya. */}
                        {l.tt_dicabut ? (
                          <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-700 dark:text-rose-300">
                            TTD dicabut
                          </span>
                        ) : (() => {
                          const r = ringkasTtdDokumen(l.ttd);
                          if (r) {
                            return (
                              <span className={`text-[9px] font-semibold px-1.5 py-0.5 rounded ${kelasNada(r.nada)}`}
                                data-testid={`lpb-status-ttd-${l.id}`}>{r.teks}</span>
                            );
                          }
                          return l.tt_esign_selesai_pada ? (
                            <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                              ber-TTD
                            </span>
                          ) : null;
                        })()}
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        {[String(l.tanggal || "").slice(0, 10), l.penyedia,
                          l.ppk_nama && `PPK ${l.ppk_nama}`].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    <div className="flex flex-col gap-1 flex-shrink-0">
                      <Button size="sm" variant="outline" className="h-7 text-[11px]"
                        onClick={() => downloadFileWithProgress(
                          `${API}/persediaan/lpb/${l.id}/pdf`
                          + (lpbKelengkapan ? "?kelengkapan=true" : ""),
                          `LPB_${(l.nomor || l.id.slice(0, 8)).replace(/[\/\s]/g, "_")}.pdf`,
                          { label: "Laporan Penerimaan Barang" }).catch(() => {})}>
                        Unduh
                      </Button>
                      {isWriter && l.ttd?.id && (
                        <Button size="sm" variant="outline" className="h-7 text-[11px]"
                          onClick={() => setTautanTtdLpb({
                            srId: l.ttd.id,
                            judul: l.ttd.judul || `LPB ${l.nomor || ""}`.trim(),
                          })}
                          data-testid={`lpb-tautan-ttd-${l.id}`}>
                          Tautan TTD
                        </Button>
                      )}
                      {isWriter && !l.signature_request_id && (
                        <Button size="sm" variant="outline" className="h-7 text-[11px]"
                          onClick={() => kirimTtdLpb(l)}
                          data-testid={`lpb-kirim-ttd-${l.id}`}>
                          Kirim TTD
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Dialog Daftar Transaksi lintas barang (45 kode SAKTI) ── */}
      <Dialog open={!!daftarTrx} onOpenChange={(o) => { if (!o) setDaftarTrx(null); }}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Daftar Transaksi Persediaan</DialogTitle>
            <DialogDescription className="text-xs">
              Seluruh jurnal lintas barang dengan kode transaksi baku SAKTI —
              bahan penyusunan laporan & rekonsiliasi.
            </DialogDescription>
          </DialogHeader>
          {daftarTrx && (
            <div className="space-y-3">
              <div className="flex gap-1.5">
                {[["daftar", "Daftar Transaksi"], ["referensi", "Referensi Kode"]].map(([t, label]) => (
                  <button key={t} type="button"
                    onClick={() => setDaftarTrx((d) => ({ ...d, tab: t }))}
                    className={`h-8 px-3 rounded-full border text-xs font-medium min-w-0 min-h-0 ${
                      daftarTrx.tab === t
                        ? "bg-emerald-600 border-emerald-600 text-white"
                        : "border-border text-muted-foreground hover:bg-muted"}`}
                    data-testid={`daftar-trx-tab-${t}`}>
                    {label}
                  </button>
                ))}
              </div>
              {daftarTrx.tab === "referensi" ? (
                <div className="space-y-2 text-xs" data-testid="daftar-trx-referensi">
                  {Object.entries(trxRef.label_kelompok).map(([kel, label]) => {
                    const rows = trxRef.referensi.filter((r) => r.kelompok === kel);
                    if (!rows.length) return null;
                    return (
                      <div key={kel} className="rounded-lg border border-border p-2">
                        <p className="font-semibold text-foreground mb-1">{label}</p>
                        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-3">
                          {rows.map((r) => (
                            <li key={r.kode} className="flex gap-2 py-0.5">
                              <span className="font-mono font-semibold w-9 flex-shrink-0 text-foreground/80">{r.kode}</span>
                              <span className="text-muted-foreground">{r.uraian}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                  <p className="text-[10px] text-muted-foreground">
                    Seluruh 45 kode memiliki alur pencatatan: koreksi nilai
                    (M97/M98/K97/K98) lewat menu Koreksi Nilai, penghapusan
                    definitif ber-SK (H01–H03) lewat tombol Hapus ber-SK di
                    Daftar Usang/Rusak/Tak Dikuasai, opname (P01) lewat dialog
                    Opname, dan sisanya lewat dialog Transaksi Masuk/Keluar.
                  </p>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 items-end">
                    <select value={daftarTrx.filter.arah}
                      onChange={(e) => muatDaftarTrx(1, { ...daftarTrx.filter, arah: e.target.value }, daftarTrx.tab)}
                      className="h-8 px-2 rounded-lg border border-border bg-background text-xs text-foreground min-h-0"
                      aria-label="Filter arah" data-testid="daftar-trx-arah">
                      <option value="">Semua arah</option>
                      <option value="masuk">Masuk</option>
                      <option value="keluar">Keluar</option>
                      <option value="mutasi">Pindah gudang</option>
                      <option value="nilai">Koreksi nilai</option>
                      <option value="hapus">Hapus definitif</option>
                    </select>
                    <select value={daftarTrx.filter.kode}
                      onChange={(e) => muatDaftarTrx(1, { ...daftarTrx.filter, kode: e.target.value }, daftarTrx.tab)}
                      className="h-8 px-2 rounded-lg border border-border bg-background text-xs text-foreground min-h-0"
                      aria-label="Filter kode transaksi" data-testid="daftar-trx-kode">
                      <option value="">Semua kode</option>
                      {trxRef.referensi.map((r) => (
                        <option key={r.kode} value={r.kode}>{r.kode} — {r.uraian}</option>
                      ))}
                    </select>
                    <Input type="date" className="h-8 text-xs" value={daftarTrx.filter.dari}
                      aria-label="Dari tanggal"
                      onChange={(e) => muatDaftarTrx(1, { ...daftarTrx.filter, dari: e.target.value }, daftarTrx.tab)} />
                    <Input type="date" className="h-8 text-xs" value={daftarTrx.filter.sampai}
                      aria-label="Sampai tanggal"
                      onChange={(e) => muatDaftarTrx(1, { ...daftarTrx.filter, sampai: e.target.value }, daftarTrx.tab)} />
                    <form className="contents" onSubmit={(e) => { e.preventDefault(); muatDaftarTrx(1, daftarTrx.filter, daftarTrx.tab); }}>
                      <Input placeholder="Cari barang / no bukti…" className="h-8 text-xs"
                        value={daftarTrx.filter.q} data-testid="daftar-trx-cari"
                        onChange={(e) => setDaftarTrx((d) => ({ ...d, filter: { ...d.filter, q: e.target.value } }))} />
                    </form>
                  </div>
                  {daftarTrx.loading ? (
                    <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-emerald-600" /></div>
                  ) : (daftarTrx.rows || []).length === 0 ? (
                    <p className="text-xs text-muted-foreground text-center py-6">Tidak ada transaksi yang cocok.</p>
                  ) : (
                    <ul className="divide-y divide-border/60" data-testid="daftar-trx-rows">
                      {daftarTrx.rows.map((t) => (
                        <li key={t.id} className="py-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                          <span className="text-[10px] text-muted-foreground w-[72px] flex-shrink-0">{String(t.timestamp || "").slice(0, 10)}</span>
                          <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold flex-shrink-0 ${
                            t.arah === "masuk" ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                              : t.arah === "keluar" ? "bg-red-500/15 text-red-600 dark:text-red-400"
                              : "bg-slate-500/15 text-slate-600 dark:text-slate-300"}`}>
                            {t.kode_sakti || "—"}
                          </span>
                          <span className="font-medium text-foreground flex-1 min-w-[140px] truncate">
                            {t.nama_barang || "-"}
                            <span className="font-mono text-[10px] text-muted-foreground ml-1">{t.kode_barang}</span>
                          </span>
                          <span className="flex-shrink-0 font-semibold">
                            {t.arah === "keluar" ? "−" : t.arah === "masuk" ? "+" : ""}{t.jumlah ?? 0}
                          </span>
                          <span className="flex-shrink-0 font-mono">
                            Rp{Math.round(Number(t.total || 0)).toLocaleString("id-ID")}
                          </span>
                          <span className="basis-full text-[10px] text-muted-foreground truncate">
                            {[t.uraian_kode, t.no_bukti, t.keterangan, t.petugas].filter(Boolean).join(" · ")}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] text-muted-foreground">{daftarTrx.total} transaksi</p>
                    <div className="flex items-center gap-1">
                      <Button size="sm" variant="outline" className="h-7 min-h-0 px-2"
                        disabled={daftarTrx.page <= 1 || daftarTrx.loading}
                        onClick={() => muatDaftarTrx(daftarTrx.page - 1, daftarTrx.filter, daftarTrx.tab)}
                        aria-label="Halaman sebelumnya">
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </Button>
                      <span className="text-[10px] text-muted-foreground px-1">hal {daftarTrx.page}</span>
                      <Button size="sm" variant="outline" className="h-7 min-h-0 px-2"
                        disabled={daftarTrx.page * 25 >= daftarTrx.total || daftarTrx.loading}
                        onClick={() => muatDaftarTrx(daftarTrx.page + 1, daftarTrx.filter, daftarTrx.tab)}
                        aria-label="Halaman berikutnya">
                        <ChevronRight className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                    <Button size="sm" variant="outline" className="h-7 text-[11px] min-h-0"
                      onClick={() => downloadFileWithProgress(`${API}/persediaan/transaksi/export`, "jurnal_transaksi_persediaan.csv", { label: "Ekspor Jurnal Transaksi" }).catch(() => {})}
                      data-testid="daftar-trx-export">
                      <Download className="w-3.5 h-3.5 sm:mr-1" /><span className="hidden sm:inline">CSV</span>
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Dialog Daftar Usang / Rusak / Tak Dikuasai (derivasi jurnal) ── */}
      <Dialog open={!!nonaktif} onOpenChange={(o) => { if (!o) { setNonaktif(null); setHapusSk(null); } }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Daftar Persediaan Usang / Rusak / Tidak Dikuasai</DialogTitle>
            <DialogDescription className="text-xs">
              Barang keluar dari saldo saat dicatat K04/K05/K09 dan terdaftar di
              sini (bahan pengungkapan CaLK) sampai dihapus definitif ber-SK
              (H01/H02/H03) atau dibatalkan (M94, lewat transaksi masuk).
            </DialogDescription>
          </DialogHeader>
          {nonaktif?.loading ? (
            <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-emerald-600" /></div>
          ) : nonaktif && (
            <div className="space-y-3">
              {[["usang", "Persediaan Usang (K04 → H01)"],
                ["rusak", "Persediaan Rusak (K05 → H02)"],
                ["tidak_dikuasai", "Persediaan Tidak Dikuasai (K09 → M94/H03)"]].map(([kat, judul]) => {
                const rows = nonaktif[kat] || [];
                return (
                  <div key={kat} className="rounded-lg border border-border overflow-hidden" data-testid={`nonaktif-${kat}`}>
                    <div className="px-3 py-2 bg-muted/40 flex items-center justify-between gap-2">
                      <p className="text-xs font-bold text-foreground">{judul}</p>
                      <p className="text-[10px] text-muted-foreground flex-shrink-0">
                        {rows.length} barang · Rp{Math.round(nonaktif.ringkasan?.[kat]?.total_nilai || 0).toLocaleString("id-ID")}
                      </p>
                    </div>
                    {rows.length === 0 ? (
                      <p className="text-[11px] text-muted-foreground text-center py-3">Tidak ada.</p>
                    ) : (
                      <ul className="divide-y divide-border/60">
                        {rows.map((e) => (
                          <li key={e.persediaan_id} className="px-3 py-2 text-xs">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-foreground flex-1 min-w-[140px] truncate">
                                {e.nama_barang || "-"}
                                <span className="font-mono text-[10px] text-muted-foreground ml-1">{e.kode_barang}</span>
                              </span>
                              <span className="flex-shrink-0 font-semibold">{e.jumlah} unit</span>
                              <span className="flex-shrink-0 font-mono">Rp{Math.round(e.nilai).toLocaleString("id-ID")}</span>
                              {isWriter && (
                                <Button size="sm" variant="outline"
                                  className="h-7 text-[11px] min-h-0 border-red-500/50 text-red-600 dark:text-red-400 hover:bg-red-500/10"
                                  onClick={() => setHapusSk({ kategori: kat, entri: e, jumlah: String(e.jumlah), sk_nomor: "", sk_tanggal: "", keterangan: "", saving: false })}
                                  data-testid={`nonaktif-hapus-${e.persediaan_id}`}>
                                  Hapus ber-SK
                                </Button>
                              )}
                            </div>
                            {hapusSk?.entri?.persediaan_id === e.persediaan_id && hapusSk.kategori === kat && (
                              <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-lg border border-red-500/30 p-2">
                                <div>
                                  <label className="text-[10px] font-medium block mb-0.5" htmlFor="hapus-sk-jumlah">Jumlah (maks {e.jumlah})</label>
                                  <Input id="hapus-sk-jumlah" type="number" min="1" max={e.jumlah} className="h-8 text-xs"
                                    value={hapusSk.jumlah}
                                    onChange={(ev) => setHapusSk((h) => ({ ...h, jumlah: ev.target.value }))} />
                                </div>
                                <div>
                                  <label className="text-[10px] font-medium block mb-0.5" htmlFor="hapus-sk-nomor">Nomor SK (wajib)</label>
                                  <Input id="hapus-sk-nomor" className="h-8 text-xs" placeholder="cth. SK-15/2026"
                                    value={hapusSk.sk_nomor}
                                    onChange={(ev) => setHapusSk((h) => ({ ...h, sk_nomor: ev.target.value }))} />
                                </div>
                                <div>
                                  <label className="text-[10px] font-medium block mb-0.5" htmlFor="hapus-sk-tgl">Tanggal SK</label>
                                  <Input id="hapus-sk-tgl" type="date" className="h-8 text-xs"
                                    value={hapusSk.sk_tanggal}
                                    onChange={(ev) => setHapusSk((h) => ({ ...h, sk_tanggal: ev.target.value }))} />
                                </div>
                                <div>
                                  <label className="text-[10px] font-medium block mb-0.5" htmlFor="hapus-sk-ket">Keterangan</label>
                                  <Input id="hapus-sk-ket" className="h-8 text-xs"
                                    value={hapusSk.keterangan}
                                    onChange={(ev) => setHapusSk((h) => ({ ...h, keterangan: ev.target.value }))} />
                                </div>
                                <div className="sm:col-span-2 flex justify-end gap-1.5">
                                  <Button size="sm" variant="outline" className="h-7 text-[11px] min-h-0"
                                    onClick={() => setHapusSk(null)}>Batal</Button>
                                  <Button size="sm" className="h-7 text-[11px] min-h-0 bg-red-600 hover:bg-red-700"
                                    disabled={hapusSk.saving || !hapusSk.sk_nomor.trim()}
                                    onClick={kirimHapusSk} data-testid="nonaktif-hapus-simpan">
                                    {hapusSk.saving ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" /> : null}
                                    Catat Penghapusan
                                  </Button>
                                </div>
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
              {nonaktif.catatan && <p className="text-[10px] text-muted-foreground">{nonaktif.catatan}</p>}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Dialog Koreksi Nilai (M97/M98/K97/K98 — kuantitas tetap) ── */}
      <Dialog open={!!koreksiNilai} onOpenChange={(o) => { if (!o) setKoreksiNilai(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Koreksi Nilai — {koreksiNilai?.item?.nama_barang}</DialogTitle>
            <DialogDescription className="text-xs">
              Kuantitas TETAP; nilai disebar proporsional ke seluruh layer FIFO.
              Alasan wajib (bahan pengungkapan).
            </DialogDescription>
          </DialogHeader>
          {koreksiNilai && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="kn-jenis">Jenis</label>
                <select id="kn-jenis" value={koreksiNilai.jenis}
                  onChange={(e) => setKoreksiNilai((k) => ({ ...k, jenis: e.target.value }))}
                  className="w-full h-9 px-2 rounded-lg border border-border bg-background text-sm text-foreground"
                  data-testid="koreksi-nilai-jenis">
                  <option value="koreksi_nilai_tambah">Koreksi Nilai Tambah (M98)</option>
                  <option value="koreksi_nilai_tambah_opsik">Koreksi Nilai Tambah — Opsik (M97)</option>
                  <option value="koreksi_nilai_kurang">Koreksi Nilai Kurang (K98)</option>
                  <option value="koreksi_nilai_kurang_opsik">Koreksi Nilai Kurang — Opsik (K97)</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="kn-nilai">Selisih Nilai (Rp)</label>
                <Input id="kn-nilai" type="number" min="1" placeholder="0"
                  value={koreksiNilai.nilai}
                  onChange={(e) => setKoreksiNilai((k) => ({ ...k, nilai: e.target.value }))}
                  data-testid="koreksi-nilai-nilai" />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="kn-bukti">No. Bukti/Dokumen</label>
                <Input id="kn-bukti" value={koreksiNilai.no_bukti}
                  onChange={(e) => setKoreksiNilai((k) => ({ ...k, no_bukti: e.target.value }))} />
              </div>
              <div className="sm:col-span-2">
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="kn-alasan">Alasan (wajib)</label>
                <Input id="kn-alasan" placeholder="cth. hasil opname fisik/verifikasi harga"
                  value={koreksiNilai.alasan}
                  onChange={(e) => setKoreksiNilai((k) => ({ ...k, alasan: e.target.value }))}
                  data-testid="koreksi-nilai-alasan" />
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setKoreksiNilai(null)}>Batal</Button>
            <Button onClick={kirimKoreksiNilai}
              disabled={koreksiNilai?.saving || !(Number(koreksiNilai?.nilai) > 0) || (koreksiNilai?.alasan || "").trim().length < 3}
              className="bg-violet-600 hover:bg-violet-700" data-testid="koreksi-nilai-simpan">
              {koreksiNilai?.saving ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : <Pencil className="w-4 h-4 mr-1.5" />}
              Catat Koreksi
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Dialog tautan TTD LPB yang baru dikirim ── */}
      {tautanTtdLpb && (
        <TautanTtdDialog srId={tautanTtdLpb.srId} judul={tautanTtdLpb.judul}
          onTutup={() => setTautanTtdLpb(null)}
          onBerubah={() => bukaRiwayatLpb?.()} />
      )}

      <Dialog open={!!tautanTtd} onOpenChange={(o) => { if (!o) setTautanTtd(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Tautan tanda tangan — LPB {tautanTtd?.nomor}</DialogTitle>
            <DialogDescription className="text-xs">
              Satu tautan per penanda tangan. Bagikan lewat WhatsApp/email bila
              pengiriman otomatis tak aktif — tanpa tautan ini permintaan TTD
              tak sampai ke siapa pun.
            </DialogDescription>
          </DialogHeader>
          <ul className="divide-y divide-border/60">
            {(tautanTtd?.links || []).map((t, i) => (
              <li key={i} className="py-2">
                <p className="text-xs font-medium text-foreground">
                  {t.nama}
                  {t.email_terkirim && (
                    <span className="ml-1.5 text-[9px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                      email terkirim
                    </span>
                  )}
                </p>
                <code className="block w-full min-w-0 truncate text-[10px] bg-muted rounded px-2 py-1 mt-1">
                  {t.link}
                </code>
                {/* Tautannya di baris sendiri supaya ketiga tombol muat penuh di
                    layar HP — aturan tap-target 44px membuat tombol ikut tinggi,
                    dan berdesakan dengan kotak tautan akan memotong salah satunya. */}
                <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                  <Button size="sm" variant="outline" className="h-7 text-[11px]"
                    onClick={() => {
                      navigator.clipboard?.writeText(t.link)
                        .then(() => toast.success("Tautan disalin"))
                        .catch(() => toast.error("Gagal menyalin — salin manual dari kotak di atas"));
                    }}>
                    Salin
                  </Button>
                  <Button size="sm" variant="outline" className="h-7 text-[11px] text-emerald-600"
                    data-testid={`lpb-ttd-wa-${i}`}
                    onClick={() => bagikanWa(t.nama, tautanTtd?.judul, t.link, tautanTtd?.ringkas)}>
                    WhatsApp
                  </Button>
                  <Button size="sm" variant="outline" className="h-7 text-[11px]"
                    data-testid={`lpb-ttd-email-${i}`}
                    onClick={() => bagikanEmail(t.nama, tautanTtd?.judul, t.link, tautanTtd?.ringkas)}>
                    Email
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>

      {/* Pratinjau impor referensi SAKTI */}
      <Dialog open={!!sakti} onOpenChange={(o) => { if (!o) setSakti(null); }}>
        <DialogContent className="max-w-lg w-[calc(100%-1.5rem)]">
          <DialogHeader>
            <DialogTitle>Impor Referensi SAKTI (UC_PER032)</DialogTitle>
            <DialogDescription className="text-xs">
              Kode 16 digit dari SAKTI adalah identitas resmi barang persediaan satker ini.
              Barang baru ditambahkan, yang sudah ada hanya diperbarui nama &amp; satuannya —
              stok dan riwayat transaksi tidak disentuh, dan tidak ada yang dihapus.
            </DialogDescription>
          </DialogHeader>
          {sakti?.pratinjau && (
            <div className="space-y-2 text-sm">
              <div className="rounded-lg border border-border p-2.5 text-xs">
                <p className="font-semibold">{sakti.pratinjau.uakpb_nama || "UAKPB"}</p>
                <p className="text-muted-foreground font-mono">{sakti.pratinjau.uakpb_kode}</p>
              </div>
              <div className="grid grid-cols-4 gap-2 text-center">
                {[
                  ["Total di PDF", sakti.pratinjau.total_di_pdf, "text-foreground"],
                  ["Baru", sakti.pratinjau.baru, "text-emerald-600 dark:text-emerald-400"],
                  ["Berubah", sakti.pratinjau.berubah, "text-amber-600 dark:text-amber-400"],
                  ["Tetap", sakti.pratinjau.tetap, "text-muted-foreground"],
                ].map(([l, v, c]) => (
                  <div key={l} className="rounded-lg border border-border p-2">
                    <p className={`text-lg font-bold tabular-nums ${c}`}>{v}</p>
                    <p className="text-[10px] text-muted-foreground">{l}</p>
                  </div>
                ))}
              </div>
              {sakti.pratinjau.contoh_baru?.length > 0 && (
                <div className="text-xs">
                  <p className="font-semibold mb-1">Contoh barang baru</p>
                  {sakti.pratinjau.contoh_baru.map((c) => (
                    <p key={c.kode16} className="truncate text-muted-foreground">
                      <span className="font-mono">{c.kode16}</span> · {c.deskripsi} ({c.satuan})
                    </p>
                  ))}
                </div>
              )}
              {sakti.pratinjau.hilang_dari_pdf > 0 && (
                <p className="text-[11px] text-amber-600 dark:text-amber-400">
                  {sakti.pratinjau.hilang_dari_pdf} kode di sistem tidak ada di PDF ini —
                  dibiarkan utuh (laporan mungkin terfilter).
                </p>
              )}
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setSakti(null)}>Batal</Button>
            <Button onClick={terapkanSakti} disabled={saktiProses} data-testid="persediaan-sakti-terapkan">
              {saktiProses ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
              Terapkan ({(sakti?.pratinjau?.baru || 0) + (sakti?.pratinjau?.berubah || 0)} perubahan)
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </div>
  );
}
