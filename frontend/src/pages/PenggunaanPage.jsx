import PencarianAset from "@/components/assets/PencarianAset";
import React, { useCallback, useEffect, useRef, useState, useMemo } from "react";
import useReferensiSatker from "@/hooks/useReferensiSatker";
import axios from "axios";
import { hariPsp, kirimArsipPsp } from "@/lib/arsipPsp";
import { getSatkerAktif } from "@/lib/satkerAktif";

import { HASIL_USANG, usePenjagaPermintaan } from "@/hooks/usePenjagaPermintaan";
import { toast } from "sonner";
import {
  ArrowLeft, Search, Loader2, UserCheck, ChevronLeft, ChevronRight,
  BadgeCheck, FileWarning, FileText, Plus, X, Trash2, ScrollText,
  Paperclip, Upload, FileDown, ArrowLeftRight, IdCard, Download, ListChecks,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { useBackGuard } from "@/hooks/useBackGuard";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import Lipatan from "@/components/ui/Lipatan";
import { useTransitionDialog } from "@/components/ui/TransitionDialog";
import { downloadFileWithProgress } from "@/lib/downloadFile";
import KelengkapanDokumen from "@/components/bmn/KelengkapanDokumen";
import { authMediaUrl } from "@/lib/mediaUrl";
import { WARNA_CHIP, kelasChipStatus } from "@/lib/chipStatus";
import BookingNomorButton from "@/components/persuratan/BookingNomorButton";
import PerkiraanNomor from "@/components/persuratan/PerkiraanNomor";
import {
  asetTerpakai, asetTersedia, dariPegawai, labelAset, payloadPj, pjKosong, selaraskanAset,
} from "@/lib/pjTambahan";
import KartuTapDialog from "@/components/pegawai/KartuTapDialog";
import { bagikanWa, bagikanEmail, hasilTtd } from "@/lib/pesanTtd";
import PilihanKirimTtd from "@/components/ttd/PilihanKirimTtd";
import { ringkasTtdDokumen, kelasNada } from "@/lib/statusTtd";
import TautanTtdDialog from "@/components/ttd/TautanTtdDialog";
import PilihanPdfBast from "@/components/penggunaan/pilihan-pdf-bast";
import LampiranBast from "@/components/penggunaan/lampiran-bast";
import PortalPemegangPanel from "@/components/penggunaan/PortalPemegangPanel";
import PilihPegawaiBast, { pihakDariPegawai } from "@/components/penggunaan/PilihPegawaiBast";
import IkonKelompok from "@/components/pegawai/IkonKelompok";
import { kelompokDari, kunciIkon } from "@/lib/kelompokOrang";
import IsianInstansiLuar from "@/components/pegawai/IsianInstansiLuar";
import PilihanRingkas from "@/components/ui/PilihanRingkas";
import StatusOtomasiBast from "@/components/penggunaan/StatusOtomasiBast";
import DokumenAkhirBast from "@/components/penggunaan/DokumenAkhirBast";

import { KEPALA_HALAMAN, BARIS_KEPALA, BLOK_JUDUL, JUDUL_KEPALA,
  SUBJUDUL_KEPALA, TOMBOL_KEPALA, IKON_KEPALA,
} from "@/lib/kelasKepala";

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

// Ikon kelompok pihak proses yang tertaut ke direktori instansi luar (PGW-11).
const ikonPihak = (t, kolom) => (t?.[`${kolom}_instansi_id`]
  ? kunciIkon(t[`${kolom}_kelompok`], t[`${kolom}_tataran`]) : null);

/**
 * Penggunaan — Fase 3 tahap awal: rekap aset per PEMEGANG lintas kegiatan,
 * dibangun dari data pengguna + NIP + BAST yang sudah dicatat modul
 * inventarisasi — plus daftar pantau BMN IDLE (PMK 120/2024): kandidat
 * otomatis dari status Nonaktif / tanpa pengguna, tiket klarifikasi →
 * digunakan kembali / usul serah → diserahkan ke Pengelola — serta
 * register PSP (SK + BAST PDF) dan tiket proses alih status/alih fungsi
 * (PMK 40/2024).
 */
const WARNA_STATUS_PROSES = {
  draf: "bg-muted text-foreground/70",
  diajukan: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  disetujui: "bg-violet-500/15 text-violet-600 dark:text-violet-400",
  ditolak: "bg-red-500/15 text-red-600 dark:text-red-400",
  bast_selesai: "bg-blue-500/15 text-blue-600 dark:text-blue-400",
  dihapus_dibukukan: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  berjalan: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  berakhir: "bg-muted text-foreground/70",
};

const WARNA_PENGAJUAN_PSP = {
  draf: "bg-muted text-foreground/70",
  diajukan: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  ditetapkan: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  ditolak: "bg-red-500/15 text-red-600 dark:text-red-400",
};

const WARNA_STATUS_IDLE = {
  klarifikasi: WARNA_CHIP.amber,
  usul_serah: WARNA_CHIP.sky,
  diserahkan: WARNA_CHIP.emerald,
  digunakan_kembali: WARNA_CHIP.emerald,
};

const WARNA_STATUS_HENTI = {
  dihentikan: WARNA_CHIP.amber,
  digunakan_kembali: WARNA_CHIP.emerald,
};

const nomorPegawai = (n) => {
  const teks = String(n || "").normalize("NFKC").trim();
  return /^[0-9.\s\u200b-]+$/u.test(teks) ? teks.replace(/[.\s\u200b-]/gu, "") : teks;
};
const saranPenerima = (pegawai, pihak) => {
  if (!pihak?.nip || pihak.pegawai_id) return null;
  const nomor = nomorPegawai(pihak.nip);
  if (!nomor) return null;
  const cocok = (pegawai || []).filter(p => nomorPegawai(p.nip) === nomor);
  if (cocok.length !== 1 || (cocok[0].status || "aktif").trim().toLowerCase() !== "aktif") return null;
  return cocok[0].nama !== pihak.nama || cocok[0].nip !== pihak.nip ? cocok[0] : null;
};

export default function PenggunaanPage({ user, onBack }) {
  const isAdmin = user?.role === "admin";
  const lingkupBaca = JSON.stringify([user?.id, String(user?.kode_satker || "").trim() || getSatkerAktif()]);
  const penjagaBaca = usePenjagaPermintaan(lingkupBaca);
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalLengkap, setTotalLengkap] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [gagalMuat, setGagalMuat] = useState(false);
  const [portalTerbuka, setPortalTerbuka] = useState(false);
  const [portalDimulai, setPortalDimulai] = useState(false);
  const [portalBerisiko, setPortalBerisiko] = useState(false);
  const konfirmasiKembali = useRef(false);
  // Dialog daftar aset: {pemegang, rows, loading}
  const [detail, setDetail] = useState(null);
  // Data BMN idle: {kandidat, tiket, ringkasan, label_status, catatan}
  const [idle, setIdle] = useState(null);
  // Dialog transisi idle: {tiket, ke, fields{}, saving}
  const [trxIdle, setTrxIdle] = useState(null);
  // Data register PSP: {items, ringkasan, label_jenis, catatan}
  const [psp, setPsp] = useState(null);
  // Dialog catat SK PSP: {data, aset: [], saving}
  const [formPsp, setFormPsp] = useState(null);
  const [tetapkanPsp, setTetapkanPsp] = useState(null);
  const [cariPsp, setCariPsp] = useState("");

  // Dialog lampiran SK PSP: {sk, uploading}
  // {sk, uploading, jenis} — `jenis` = kode dokumen yang sedang diunggah.
  const [lampPsp, setLampPsp] = useState(null);
  // Daftar periksa dokumen usulan + kelengkapannya, dari registry backend.
  const [syaratPsp, setSyaratPsp] = useState(null);
  // Keadaan objek yang menentukan berkas mana yang wajib. Disimpan pada
  // SK-nya, jadi ini hanya salinan kerja dialognya.
  const [konteksPsp, setKonteksPsp] = useState(null);
  // Tiket proses alih status/penggunaan sementara: data GET + dialog baru
  const [proses, setProses] = useState(null);
  const [formProses, setFormProses] = useState(null);
  // Henti guna mandiri (SK/BA di luar jalur idle): data GET + dialog catat
  const [henti, setHenti] = useState(null);
  const [formHenti, setFormHenti] = useState(null); // {aset, data, saving}
  const lampPspInputRef = useRef(null);
  const searchTimer = useRef(null);
  // Dialog BAST serah terima pengguna: {form, aset:Set(id), saving}
  const [formBast, setFormBast] = useState(null);
  const wakilUnit = formBast?.kapasitas_penerima === "unit_kerja";
  const [jenisBast, setJenisBast] = useState([]);
  // Dialog riwayat BAST pemegang: {items, label_jenis, loading}
  const [riwayatBast, setRiwayatBast] = useState(null);
  const [cetakBast, setCetakBast] = useState(null);
  const buktiRef = useRef(null);
  const [buktiUntuk, setBuktiUntuk] = useState(null); // {bast,file,lengkap,key,sibuk}
  const [sinkronBast, setSinkronBast] = useState(null);
  const sinkronKeys = useRef(new Map());
  // Foto dokumentasi serah terima (lampiran BAST). Dua mode: PER BARANG
  // (pilih asetnya) atau SATU foto untuk seluruh barang dalam BAST itu.
  const fotoStRef = useRef(null);
  const [fotoSt, setFotoSt] = useState(null);   // {bast, mode:'per'|'semua', asset_id}
  const [fotoStSibuk, setFotoStSibuk] = useState(false);
  // Hasil "Kirim ke TTD" — bentuknya dari `hasilTtd` (lib/pesanTtd), termasuk
  // `ringkas` yang mengisi keterangan pesan WA/email.
  const [ttdHasil, setTtdHasil] = useState(null);
  const [kirimTtdId, setKirimTtdId] = useState(null); // id BAST yang sedang dikirim ke TTD
  // BAST yang menunggu pilihan urutan & urgensi sebelum dilempar ke e-sign.
  const [pilihKirimTtd, setPilihKirimTtd] = useState(null);
  // Dialog tautan TTD sebuah BAST — JALAN KEMBALI ke permintaan yang sudah
  // dikirim. Tanpa ini tautannya hilang bersama dialog pembuatan, dan yang
  // tersisa berminggu-minggu kemudian hanya "tautan mati".
  const [tautanTtdBast, setTautanTtdBast] = useState(null);
  // Referensi pejabat yang layak jadi "yang menyerahkan" BAST (peran
  // pengelolaan BMN: KPB / Petugas Penatausahaan / Pengelola BMN Satker),
  // aktif hari ini — dari registry pejabat + metadata peran_penyerah_bast.
  const [semuaPenyerah, setSemuaPenyerah] = useState([]);
  const tanggalBast = formBast?.tanggal || new Date().toISOString().slice(0, 10);
  const pejabatPenyerah = semuaPenyerah.filter((p) =>
    (!p.berlaku_mulai || tanggalBast >= p.berlaku_mulai.slice(0, 10)) &&
    (!p.berlaku_selesai || tanggalBast <= p.berlaku_selesai.slice(0, 10)));
  const sptjUnit = wakilUnit && formBast.pj_tambahan.length > 0 && formBast.revisi?.mode !== "mencabut";
  const bolehSppbmn = formBast?.revisi?.mode !== "mencabut" &&
    ["penggunaan_melekat", "operasional_unit"].includes(formBast?.jenis);
  const kpbBast = pejabatPenyerah.filter(p => p.peran.includes("kuasa_pengguna_barang"))
    .sort((a, b) => (b.berlaku_mulai || "").localeCompare(a.berlaku_mulai || ""))[0];
  const wakilKpb = wakilUnit && kpbBast?.nip && kpbBast.nip === formBast.pihak_kedua.nip;
  // Master Pegawai utk autocomplete penerima BAST (dimuat sekali saat dialog
  // BAST pertama dibuka) — identitas satu sumber, NIP tak diketik ulang.
  const [pegawaiList, setPegawaiList] = useState(null);
  // Tap kartu e-KTP utk mengisi pihak BAST — null | "pihak_kedua" | "pihak_pertama"
  const [kartuTapUntuk, setKartuTapUntuk] = useState(null);

  const { confirm, confirmDialog } = useConfirm();
  const kembali = useCallback(async () => {
    if (!onBack || konfirmasiKembali.current) return;
    if (!portalBerisiko) { onBack(); return; }
    konfirmasiKembali.current = true;
    try {
      const ok = await confirm({
        title: "Tinggalkan proses penugasan?",
        description: "Ada penugasan yang sedang dikirim atau hasilnya belum pasti. Permintaan yang sudah terkirim mungkin tetap diproses server. Meninggalkan halaman akan menghilangkan konteks dan kunci percobaan ulang; periksa penugasan yang tercatat sebelum membuat permintaan baru. Sebaiknya tetap di halaman sampai hasil dipastikan.",
        confirmLabel: "Tetap tinggalkan", cancelLabel: "Tetap di halaman", variant: "danger",
      });
      if (ok) onBack();
    } finally { konfirmasiKembali.current = false; }
  }, [onBack, portalBerisiko, confirm]);
  useBackGuard(kembali);
  const { minta, transitionDialog } = useTransitionDialog();

  const load = useCallback(async (p = 1, s = search) => {
    const tiket = penjagaBaca.mulaiBaca("daftar", lingkupBaca);
    if (!tiket) return HASIL_USANG;
    setLoading(true);
    setGagalMuat(false);
    try {
      const r = await axios.get(`${API}/penggunaan/pemegang`, {
        signal: tiket.signal,
        params: { search: s, page: p, page_size: 50 },
      });
      if (!penjagaBaca.berlaku(tiket)) return HASIL_USANG;
      setItems(r.data?.items || []);
      setTotal(r.data?.total_pemegang || 0);
      setTotalLengkap(r.data?.total_lengkap || 0);
      setTotalPages(r.data?.total_pages || 1);
      setPage(p);
    } catch {
      if (!penjagaBaca.berlaku(tiket)) return HASIL_USANG;
      setGagalMuat(true);
      toast.error("Gagal memuat daftar pemegang");
    } finally {
      if (penjagaBaca.selesai(tiket)) setLoading(false);
    }
  }, [lingkupBaca, penjagaBaca, search]);

  const loadIdle = useCallback(() => {
    axios.get(`${API}/penggunaan/idle`)
      .then((r) => setIdle(r.data))
      .catch(() => toast.error("Gagal memuat daftar BMN idle"));
  }, []);

  // Muat daftar periksa dokumen untuk SK yang dialognya sedang terbuka.
  // Sengaja MEMBACA ULANG dari server alih-alih menghitung di layar: tabel
  // syaratnya tinggal di backend sebagai satu sumber kebenaran, dan salinan
  // di frontend akan menyimpang begitu peraturannya diperbarui.
  const muatSyaratPsp = useCallback(() => {
    setLampPsp((l) => {
      if (!l?.sk?.id) return l;
      const k = l.sk.konteks_dokumen || {};
      const q = new URLSearchParams({ rezim: "psp" });
      // Hanya kirim yang bernilai — sisanya memakai bawaan server, yang
      // condong MENAMPILKAN butir.
      if (k.jenis_objek) q.set("jenis_objek", k.jenis_objek);
      for (const nama of ["punya_dokumen_kepemilikan", "dokumen_tidak_ada",
        "dokumen_hilang", "penandatangan_didelegasikan", "untuk_pmpp",
        "fisik_tak_dikuasai", "tanah_tanpa_sertipikat", "dipa_tidak_tegas"]) {
        if (k[nama]) q.set(nama, "true");
      }
      for (const nama of ["ada_fotokopi", "unggah_pindaian"]) {
        if (k[nama] === false) q.set(nama, "false");
      }
      const jenis = (l.sk.lampiran || []).map((f) => f.jenis).filter(Boolean);
      if (jenis.length) q.set("terunggah", jenis.join(","));
      axios.get(`${API}/syarat-dokumen?${q.toString()}`)
        .then((r) => setSyaratPsp(r.data))
        .catch(() => setSyaratPsp(null));
      return l;
    });
  }, []);

  const loadPsp = useCallback(() => {
    axios.get(`${API}/penggunaan/psp`)
      .then((r) => setPsp(r.data))
      .catch(() => toast.error("Gagal memuat register PSP"));
  }, []);

  // Dikumpulkan bersama loader lain, bukan 350 baris di bawah: efek mount di
  // bawah memanggilnya, dan sebuah `const` yang dipakai sebelum barisnya
  // dieksekusi adalah TDZ yang menunggu giliran.
  const loadProses = useCallback(() => {
    axios.get(`${API}/penggunaan/proses`)
      .then((r) => setProses(r.data))
      .catch(() => {});
  }, []);

  const loadHenti = useCallback(() => {
    axios.get(`${API}/penggunaan/henti`)
      .then((r) => setHenti(r.data))
      .catch(() => {});
  }, []);

  // Referensi Master Satker — saran pihak asal/tujuan proses penggunaan (W7)
  const { daftar: satkerList } = useReferensiSatker();
  const saranSatkerProses = useMemo(() => satkerList.map((x) => ({
    nilai: x.nama_satker || x.kode_satker, label: x.kode_satker })), [satkerList]);

  // PSP resmi menurut data impor SIMAN V2 (W5) — kandidat pencatatan 1-klik
  const [pspSiman, setPspSiman] = useState(null);
  const loadPspSiman = useCallback(() => {
    axios.get(`${API}/penggunaan/psp-siman`)
      .then((r) => setPspSiman(r.data))
      .catch(() => {});
  }, []);
  useEffect(() => { loadPspSiman(); }, [loadPspSiman]);

  // Prefill form Catat SK dari satu kelompok PSP SIMAN — tanpa ketik ulang
  const catatDariSiman = (k) => {
    const aset = (k.aset_belum.length ? k.aset_belum : k.aset).map((a) => ({
      id: a.asset_id, asset_code: a.asset_code, NUP: a.NUP,
      asset_name: a.asset_name,
    }));
    setCariPsp("");
    setFormPsp({
      data: {
        nomor_sk: k.no_psp,
        tanggal_sk: (k.tanggal_psp || "").slice(0, 10) || new Date().toISOString().slice(0, 10),
        jenis: "psp", penetap: "",
        keterangan: `Dicatat dari data PSP impor SIMAN V2${k.status_penggunaan ? ` (${k.status_penggunaan})` : ""}`,
        sebagai_draf: false,
      },
      aset, saving: false,
    });
  };

  useEffect(() => { load(1, ""); loadIdle(); loadPsp(); loadProses(); loadHenti(); }, [lingkupBaca]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    axios.get(`${API}/bast/referensi`).then((r) => setJenisBast(r.data?.jenis || [])).catch(() => {});
    // Kandidat "yang menyerahkan": pejabat berperan penyerah BAST (peran
    // pengelolaan BMN pusat) disaring lagi pada tanggal BAST.
    Promise.all([
      axios.get(`${API}/pejabat/referensi`),
      axios.get(`${API}/pejabat`),
    ]).then(([ref, list]) => {
      const boleh = new Set(ref.data?.peran_penyerah_bast || []);
      setSemuaPenyerah((list.data?.items || []).filter((p) =>
        p.aktif !== false && (p.peran || []).some((x) => boleh.has(x))));
    }).catch(() => {});
  }, []);

  const calonPenerima = !wakilUnit && bolehSppbmn && formBast?.sertakan_sppbmn
    ? saranPenerima(pegawaiList, formBast.pihak_kedua) : null;

  const formulirTerbuka = Boolean(formBast);
  // Muat ulang ketika formulir dibuka, termasuk setelah koreksi di Master Pegawai.
  useEffect(() => {
    if (!formulirTerbuka) return undefined;
    let berlaku = true;
    setPegawaiList(null);
    axios.get(`${API}/pegawai`).then((r) => {
      if (berlaku) setPegawaiList(r.data?.items || []);
    }).catch(() => { if (berlaku) setPegawaiList([]); });
    return () => { berlaku = false; };
  }, [formulirTerbuka, lingkupBaca]);

  const bukaBast = () => {
    const p = detail?.pemegang || {};
    // Bawaan saklar nilai = KEBIJAKAN satker, supaya yang terlihat di layar
    // sama dengan yang nanti tercetak (form tak perlu menebak).
    axios.get(`${API}/kebijakan-dokumen`)
      .then((r) => setFormBast((f) => (f
        ? { ...f, tampilkan_nilai: r.data?.tampilkan_nilai !== false } : f)))
      .catch(() => {});
    setFormBast({
      kapasitas_penerima: "perorangan", unit_kerja_penerima: "",
      jenis: "penggunaan_melekat", nomor: "", tanggal: "",
      jangka_dari: "", jangka_sampai: "", sertakan_foto: false,
      surat_pernyataan: false, keterangan: "",
      sertakan_sppbmn: true, nomor_sppbmn: "", dasar_sppbmn: "", tujuan_sppbmn: "",
      pihak_kedua: { nama: p.nama || "", nip: p.nip || "", jabatan: p.jabatan || p.pegawai_master_jabatan || "", alamat: "" },
      // Utk mutasi/handover: PIHAK KESATU = pemegang lama (prefill dari
      // pemegang yang sedang dibuka); PIHAK KEDUA = pemegang baru.
      pihak_pertama: { nama: p.nama || "", nip: p.nip || "", jabatan: p.jabatan || "", alamat: "" },
      // Utk non-mutasi: "yang menyerahkan" dipilih dari referensi pejabat
      // (kosong = otomatis memakai KPB dari pengaturan/registry).
      penyerah: { id: "", nama: "", nip: "", jabatan: "" },
      // Alamat PIHAK KESATU non-mutasi — diisi manual sesuai lokasi pihaknya;
      // kosong = alamat kantor satker dari pengaturan kop (default server).
      alamat_pihak1: "",
      pj_tambahan: [],
      // Khusus "pengembalian_almarhum": dasar BA (identitas almarhum) + saksi.
      // Prefill dari pemegang yang sedang dibuka — biasanya memang almarhumnya.
      almarhum: { nama: p.nama || "", nip: p.nip || "",
                  tanggal_meninggal: "", nomor_akta_kematian: "" },
      saksi: [{ nama: "", jabatan: "", nip: "" },
              { nama: "", jabatan: "", nip: "" }],
      booking_otomatis: false,
      // Kosong = ikut aturan pemetaan klasifikasi di Pengaturan Penomoran.
      kode_klasifikasi: "",
      // Kolom Nilai Perolehan pada PDF — bawaan mengikuti kebijakan satker
      // (dimutakhirkan oleh permintaan /kebijakan-dokumen di atas).
      tampilkan_nilai: true,
      aset: new Set((detail?.rows || []).map((a) => a.id)),
      aset_rows: detail?.rows || [],
      saving: false,
      // Idempotency-Key sekali per pembukaan form: klik ganda / retry
      // jaringan tidak menggandakan BAST + nomor booking otomatis.
      idem: crypto.randomUUID(),
    });
  };

  const gantiJenisBast = (jenis) => setFormBast((f) => {
    const p = detail?.pemegang || {};
    if (f.kapasitas_penerima === "unit_kerja") f = { ...f, pj_tambahan: [], surat_pernyataan: false };
    f = { ...f, kapasitas_penerima: "perorangan", unit_kerja_penerima: "" };
    if (jenis === "mutasi_pengguna") {
      // Handover: pemegang lama jadi PIHAK KESATU, penerima baru dikosongkan.
      return { ...f, jenis,
        pihak_pertama: { nama: p.nama || "", nip: p.nip || "", jabatan: p.jabatan || "", alamat: "" },
        pihak_kedua: { nama: "", nip: "", jabatan: "", alamat: "" } };
    }
    return { ...f, jenis,
      pihak_kedua: { nama: p.nama || "", nip: p.nip || "", jabatan: p.jabatan || p.pegawai_master_jabatan || "", alamat: "" } };
  });

  const pilihPenyerah = (id) => setFormBast((f) => {
    const pj = pejabatPenyerah.find((p) => p.id === id);
    // Server memeriksa peran pada tanggal BAST dan menentukan kolom Mengetahui.
    const anKpb = pj ? !(pj.peran || []).includes("kuasa_pengguna_barang") : false;
    return { ...f, penyerah: pj
      ? { id, nama: pj.nama || "", nip: pj.nip || "", jabatan: pj.jabatan || "", atas_nama_kpb: anKpb }
      : { id: "", nama: "", nip: "", jabatan: "", atas_nama_kpb: false } };
  });

  useEffect(() => { if (!detail) penjagaBaca.batalkan("detail"); }, [detail, penjagaBaca]);

  const openDetail = async (p) => {
    const tiket = penjagaBaca.mulaiBaca("detail", lingkupBaca);
    if (!tiket) return;
    setDetail({ pemegang: p, rows: [], loading: true });
    try {
      const r = await axios.get(`${API}/penggunaan/pemegang/aset`, {
        signal: tiket.signal,
        params: { nama: p.nama, nip: p.nip || "" },
      });
      if (!penjagaBaca.berlaku(tiket)) return;
      setDetail({ pemegang: p, rows: r.data?.items || [], loading: false });
    } catch {
      if (!penjagaBaca.berlaku(tiket)) return;
      toast.error("Gagal memuat aset pemegang");
      setDetail(null);
    } finally { penjagaBaca.selesai(tiket); }
  };

  const kirimBast = async () => {
    const f = formBast;
    if (!f || f.saving) return;
    if (f.aset.size === 0) { toast.error("Pilih minimal satu aset"); return; }
    if (!f.pihak_kedua.nama.trim()) { toast.error("Nama penerima wajib diisi"); return; }
    if (wakilUnit && (!f.unit_kerja_penerima.trim() || !f.pihak_kedua.nip?.trim() || !f.pihak_kedua.jabatan?.trim())) {
      toast.error("Lengkapi unit kerja, NIP/NIK dan jabatan wakil unit."); return;
    }
    if (wakilUnit && f.penyerah.nip && f.penyerah.nip === f.pihak_kedua.nip) {
      toast.error("Pilih penyerah yang berbeda dari wakil unit."); return;
    }
    if (wakilUnit && f.penyerah.id && !pejabatPenyerah.some(p => p.id === f.penyerah.id)) {
      toast.error("Pilih penyerah yang berlaku pada tanggal BAST."); return;
    }
    if (wakilUnit && f.pj_tambahan.some(p => !p.nama?.trim() || !p.nip?.trim() ||
      (!p.cakupan_semua && !p.asset_ids?.length))) {
      toast.error("Pilih pegawai dan cakupan NUP untuk setiap penugasan atau hapus baris kosong."); return;
    }
    if (f.revisi && !f.revisi.alasan.trim()) {
      toast.error("Alasan revisi wajib diisi"); return;
    }
    setFormBast((x) => ({ ...x, saving: true }));
    try {
      const r = await axios.post(`${API}/bast`, {
        kapasitas_penerima: f.kapasitas_penerima,
        ...(wakilUnit ? { unit_kerja_penerima: f.unit_kerja_penerima.trim() } : {}),
        jenis: f.jenis, asset_ids: [...f.aset], pihak_kedua: f.pihak_kedua,
        // Mutasi: PIHAK KESATU = pemegang lama. Non-mutasi: pejabat penyerah
        // terpilih (kosong = biar backend memakai KPB dari pengaturan).
        pihak_pertama: f.jenis === "mutasi_pengguna"
          ? f.pihak_pertama
          : (f.penyerah?.nama?.trim()
            ? { nama: f.penyerah.nama, nip: f.penyerah.nip, jabatan: f.penyerah.jabatan,
                alamat: (f.alamat_pihak1 || "").trim() }
            // Tanpa penyerah terpilih identitas tetap KPB otomatis (server),
            // tapi alamat manual yang diketik harus tetap terbawa.
            : ((f.alamat_pihak1 || "").trim()
              ? { nama: "", nip: "", jabatan: "", alamat: f.alamat_pihak1.trim() }
              : null)),
        penyerah_atas_nama_kpb: f.jenis !== "mutasi_pengguna" && !!f.penyerah?.atas_nama_kpb,
        nomor: f.nomor, tanggal: f.tanggal, jangka_dari: f.jangka_dari,
        jangka_sampai: f.jangka_sampai,
        penanggung_jawab_tambahan: f.jenis === "operasional_unit" ? payloadPj(f.pj_tambahan) : [],
        ...(bolehSppbmn && f.sertakan_sppbmn ? {
          sertakan_sppbmn: true, nomor_sppbmn: f.nomor_sppbmn.trim(),
          dasar_sppbmn: f.dasar_sppbmn.trim(), tujuan_sppbmn: f.tujuan_sppbmn.trim(),
        } : {}),
        ...(f.jenis === "pengembalian_almarhum"
          ? { almarhum: f.almarhum,
              saksi: (f.saksi || []).filter((x) => (x.nama || "").trim()) }
          : {}),
        sertakan_foto: f.sertakan_foto,
        surat_pernyataan: !!f.surat_pernyataan && (!wakilUnit || sptjUnit), keterangan: f.keterangan,
        tampilkan_nilai: !!f.tampilkan_nilai,
        booking_otomatis: f.booking_otomatis,
        kode_klasifikasi: f.kode_klasifikasi || "",
        ...(f.revisi ? { revisi_dari: f.revisi.dari, revisi_mode: f.revisi.mode,
                         revisi_alasan: f.revisi.alasan } : {}),
      }, { headers: { "Idempotency-Key": f.idem } });
      if (detail?.pemegang) {
        openDetail(detail.pemegang); // badge bast_terakhir baru langsung tampak
      }
      toast.success("Draf BAST tersimpan — pemegang dan BMN Saya diperbarui setelah dokumen sah dan lengkap");
      if (r.data?.peringatan_pegawai) {
        toast.warning(r.data.peringatan_pegawai, { duration: 8000 });
      }
      setFormBast(null);
      downloadFileWithProgress(`${API}/bast/${r.data.id}/pdf`,
        `BAST_${(f.pihak_kedua.nama || "pengguna").replace(/\s/g, "_")}.pdf`,
        { label: "BAST Serah Terima" }).catch(() => {});
    } catch (e) {
      toast.error(typeof e?.response?.data?.detail === "string"
        ? e.response.data.detail : "Gagal membuat BAST");
      // Kunci idempotensi diganti: kegagalan tervalidasi (400) menyisakan
      // reservasi "pending" ±30 detik di server — submit ulang setelah user
      // membetulkan isian adalah PENGAJUAN BARU, bukan retry yang sama.
      setFormBast((x) => (x
        ? { ...x, saving: false, idem: [400, 422].includes(e.response?.status) ? crypto.randomUUID() : x.idem } : x));
    }
  };

  // REVISI BAST (SURAT-3C): BAST sah tidak diedit — revisi = BAST BARU yang
  // menggantikan yang lama. Form dibuka terprefill dari BAST lama; pengguna
  // membetulkan isinya, memilih mode (mengubah/mencabut) dan wajib beralasan.
  const bukaRevisiBast = (b) => {
    setRiwayatBast(null);
    axios.get(`${API}/kebijakan-dokumen`)
      .then((r) => setFormBast((f) => (f
        ? { ...f, tampilkan_nilai: r.data?.tampilkan_nilai !== false } : f)))
      .catch(() => {});
    setFormBast({
      kapasitas_penerima: b.kapasitas_penerima || "perorangan",
      unit_kerja_penerima: b.unit_kerja_penerima || "",
      jenis: b.jenis, nomor: "", tanggal: "",
      jangka_dari: b.jangka_dari || "", jangka_sampai: b.jangka_sampai || "",
      sertakan_foto: !!b.sertakan_foto,
      sertakan_sppbmn: !!b.sppbmn, nomor_sppbmn: "",
      dasar_sppbmn: b.sppbmn?.dasar || "", tujuan_sppbmn: b.sppbmn?.tujuan || "",
      surat_pernyataan: !!b.surat_pernyataan, keterangan: b.keterangan || "",
      pihak_kedua: { ...pihakDariPegawai(null), ...b.pihak_kedua },
      pihak_pertama: { ...pihakDariPegawai(null), ...b.pihak_pertama },
      // Pada revisi, pilih penyerah sesuai masa tugas yang baru.
      penyerah: { id: "", nama: "", nip: "", jabatan: "" },
      alamat_pihak1: b.pihak_pertama?.alamat || "",
      pj_tambahan: (b.penanggung_jawab_tambahan || []).map(
        (x) => ({ ...pjKosong(), ...x })),
      almarhum: { ...(b.almarhum || { nama: "", nip: "", tanggal_meninggal: "", nomor_akta_kematian: "" }) },
      saksi: (b.saksi?.length ? b.saksi.map((x) => ({ ...x }))
        : [{ nama: "", jabatan: "", nip: "" }, { nama: "", jabatan: "", nip: "" }]),
      booking_otomatis: true,   // nomor BARU untuk dokumen pengganti
      kode_klasifikasi: b.kode_klasifikasi || "",
      tampilkan_nilai: b.tampilkan_nilai !== false,
      aset: new Set(b.asset_ids || []),
      // Aset dapat sudah berpindah pemegang. Snapshot dokumen memastikan
      // barang sumber tetap terlihat saat revisi, bukan hanya UUID tersembunyi.
      aset_rows: [...new Map([...(detail?.rows || []), ...(b.aset || []),
        ...(b.asset_ids || []).filter(id => !(b.aset || []).some(a => a.id === id)
          && !(detail?.rows || []).some(a => a.id === id)).map(id => ({ id, asset_name: `Aset sumber ${id}` }))]
        .map(a => [a.id, a])).values()],
      revisi: { dari: b.id, dari_nomor: b.nomor || "(tanpa nomor)",
                mode: "mengubah", alasan: "" },
      saving: false,
      idem: crypto.randomUUID(),
    });
  };

  const tutupPilihanPdf = () => {
    penjagaBaca.batalkan("opsi-pdf");
    setCetakBast(null);
  };

  const bukaPilihanPdf = async (id) => {
    const tiket = penjagaBaca.mulaiBaca("opsi-pdf", lingkupBaca);
    if (!tiket) return;
    const url = `${API}/bast/${encodeURIComponent(id)}`;
    setCetakBast({ lingkupBaca, url });
    try {
      const { data } = await axios.get(`${url}/opsi-pdf`, { signal: tiket.signal });
      if (penjagaBaca.berlaku(tiket)) setCetakBast({ lingkupBaca, url, opsi: data });
    } catch {
      if (!penjagaBaca.berlaku(tiket)) return;
      setCetakBast(null);
      toast.error("Pilihan PDF BAST gagal dimuat. Coba lagi.");
    } finally { penjagaBaca.selesai(tiket); }
  };

  const bukaRiwayatBast = async () => {
    const p = detail?.pemegang || {};
    setRiwayatBast({ items: [], loading: true });
    try {
      // Kunci pada NIP bila ada — nama mirip tak tercampur; tanpa NIP
      // fallback ke pencarian nama.
      const params = p.nip ? { nip: p.nip, page_size: 50 }
        : { q: p.nama || "", page_size: 50 };
      const r = await axios.get(`${API}/bast`, { params });
      setRiwayatBast({ items: r.data?.items || [], label_jenis: r.data?.label_jenis || {}, loading: false });
    } catch {
      toast.error("Gagal memuat riwayat BAST");
      setRiwayatBast(null);
    }
  };

  const unggahBukti = async () => {
    if (!buktiUntuk?.file || buktiUntuk.sibuk) return;
    const data = buktiUntuk;
    const fd = new FormData();
    fd.append("file", data.file);
    fd.append("verifikasi_lengkap", String(data.lengkap));
    setBuktiUntuk(v => ({ ...v, sibuk: true }));
    try {
      const r = await axios.post(`${API}/bast/${data.bast.id}/bukti`, fd,
        { headers: { "Content-Type": "multipart/form-data", "If-Match": String(data.bast.portal_otomasi?.version ?? 0),
          "Idempotency-Key": data.key }, timeout: 30000 });
      toast.success(r.data?.nomor_agenda_disahkan
        ? "Bukti lengkap diverifikasi — nomor agenda disahkan; periksa hasil sinkronisasi BMN Saya"
        : "Bukti tersimpan; belum dianggap lengkap sampai pemeriksaan dinyatakan sesuai");
      setBuktiUntuk(null);
      bukaRiwayatBast();
      load(page, search);
    } catch (e) {
      toast.error(typeof e?.response?.data?.detail === "string" ? e.response.data.detail : "Gagal mengunggah bukti; periksa status sebelum mencoba kembali");
      setBuktiUntuk(v => v && ({ ...v, sibuk: false }));
    } finally {
      if (buktiRef.current) buktiRef.current.value = "";
    }
  };

  const sinkronkanBast = async b => {
    if (sinkronBast) return;
    const version = b.portal_otomasi?.version ?? 0;
    const id = `${b.id}:${version}`;
    if (!sinkronKeys.current.has(id)) sinkronKeys.current.set(id, crypto.randomUUID());
    setSinkronBast(b.id);
    try {
      await axios.post(`${API}/bast/${b.id}/sinkronkan-bmn`, {}, { headers: {
        "If-Match": String(version), "Idempotency-Key": sinkronKeys.current.get(id),
      }, timeout: 30000 });
      sinkronKeys.current.delete(id); await bukaRiwayatBast(); load(page, search);
      toast.success("Pemeriksaan sinkronisasi selesai; lihat hasil tiap barang pada riwayat BAST");
    } catch (e) {
      toast.error(typeof e?.response?.data?.detail === "string" ? e.response.data.detail : "Sinkronisasi belum berhasil. Muat ulang dan periksa hasilnya.");
      if (e.response?.status === 409) await bukaRiwayatBast();
    } finally { setSinkronBast(null); }
  };

  const unggahFotoSerahTerima = async (file) => {
    if (!file || !fotoSt?.bast?.id) return;
    const perBarang = fotoSt.mode === "per";
    if (perBarang && !fotoSt.asset_id) {
      toast.error("Pilih dulu barangnya");
      return;
    }
    const fd = new FormData();
    fd.append("file", file);
    if (perBarang) fd.append("asset_id", fotoSt.asset_id);
    else fd.append("berlaku_semua", "true");
    setFotoStSibuk(true);
    try {
      await axios.post(`${API}/bast/${fotoSt.bast.id}/foto-serah-terima`, fd,
        { headers: { "Content-Type": "multipart/form-data" } });
      toast.success(perBarang
        ? "Foto serah terima barang tersimpan"
        : "Foto perwakilan tersimpan — berlaku untuk seluruh barang");
      bukaRiwayatBast();
      setFotoSt(null);
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal mengunggah foto");
    } finally {
      setFotoStSibuk(false);
      if (fotoStRef.current) fotoStRef.current.value = "";
    }
  };

  const hapusFotoSerahTerima = async (assetId, berlakuSemua) => {
    if (!fotoSt?.bast?.id) return;
    try {
      await axios.delete(`${API}/bast/${fotoSt.bast.id}/foto-serah-terima`,
        { params: berlakuSemua ? { berlaku_semua: true }
                               : { asset_id: assetId } });
      toast.success("Foto serah terima dihapus");
      bukaRiwayatBast();
      setFotoSt(null);
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal menghapus foto");
    }
  };

  // Kirim BAST ke TTD elektronik — penaut TERSTRUKTUR (doc_ref = id BAST) +
  // penanda tangan otomatis dari pihak BAST. Server balas link per penanda
  // tangan untuk dibagikan (Salin/WhatsApp). Alternatif dari unggah scan bukti.
  // Dialog pilihan sebelum melempar ke e-sign: urutan teken & sifat urgensi.
  // Dulu keduanya dipatok diam-diam ("paralel", "biasa") — pengirim tak pernah
  // bisa menyatakan bahwa dokumen ini harus berurutan atau mendesak.
  const kirimKeTtd = async (b, pilihan) => {
    setKirimTtdId(b.id);
    try {
      const r = await axios.post(`${API}/bast/${b.id}/kirim-ttd`, {
        mode: pilihan?.mode || "paralel",
        sifat_urgensi: pilihan?.sifat_urgensi || "biasa",
      });
      // Pakai `hasilTtd` — menyusun objek ini dengan tangan pernah membuang
      // `ringkas`, sehingga pesan WA dari Riwayat BAST hanya berisi perihal +
      // tautan sementara pesan dari halaman TTD Elektronik lengkap.
      setTtdHasil(hasilTtd(r.data, "BAST"));
      toast.success("Permintaan TTD elektronik dibuat — bagikan tautan ke penanda tangan");
      // Muat ulang riwayat: barisnya kini membawa status TTD + tombol
      // "Tautan TTD". Tanpa ini, dialog tautan tetap satu-satunya jalan dan
      // hilang begitu ditutup — persis keluhan yang diperbaiki.
      bukaRiwayatBast();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal membuat permintaan TTD");
    } finally {
      setKirimTtdId(null);
    }
  };

  // Pencarian aset (debounce) untuk dialog catat SK PSP

  // ── Henti guna mandiri (SK/BA di luar jalur idle; jurnal 401/402) ──
  const catatHenti = async () => {
    if (!formHenti?.aset) { toast.error("Pilih aset yang dihentikan"); return; }
    setFormHenti((f) => ({ ...f, saving: true }));
    try {
      await axios.post(`${API}/penggunaan/henti`, {
        asset_id: formHenti.aset.id, ...formHenti.data,
      });
      toast.success("Penghentian penggunaan tercatat (jurnal 401)");
      setFormHenti(null);
      loadHenti();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal mencatat penghentian");
      setFormHenti((f) => (f ? { ...f, saving: false } : f));
    }
  };

  const gunakanKembaliHenti = async (t) => {
    const v = await minta({
      judul: "Gunakan Kembali",
      deskripsi: `${t.asset_name} (${t.asset_code} · ${t.NUP}). Jurnal 402 dicatat.`,
      fields: [
        { key: "nomor_dokumen", label: "Nomor SK/BA penggunaan kembali", type: "text", wajib: true },
        { key: "tanggal_dokumen", label: "Tanggal dokumen", type: "date",
          default: new Date().toISOString().slice(0, 10) },
        { key: "catatan", label: "Catatan", type: "textarea" },
      ],
      confirmLabel: "Simpan",
    });
    if (v === null) return;
    try {
      await axios.post(`${API}/penggunaan/henti/${t.id}/gunakan-kembali`, v);
      toast.success("Aset digunakan kembali (jurnal 402)");
      loadHenti();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal mencatat penggunaan kembali");
    }
  };

  const onSearchChange = (v) => {
    penjagaBaca.batalkan("daftar");
    setLoading(false);
    setSearch(v);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => load(1, v), 350);
  };
  useEffect(() => () => { if (searchTimer.current) clearTimeout(searchTimer.current); }, []);

  // Alih status ARAH MASUK: barang dari Pengguna Barang lain belum tercatat
  // di pembukuan kita — tiket memakai daftar barang manual, bukan pencarian
  // aset; aset lahir otomatis (+jurnal 102) saat terminal dibukukan.
  const alihMasuk = (f) => f?.data?.jenis_proses === "alih_status" && f?.data?.arah === "masuk";

  const simpanProses = async () => {
    if (!formProses) return;
    if (alihMasuk(formProses)) {
      if ((formProses.barang || []).length === 0) { toast.error("Tambahkan minimal satu barang masuk"); return; }
    } else if (formProses.aset.length === 0) { toast.error("Tambahkan minimal satu aset"); return; }
    setFormProses((f) => ({ ...f, saving: true }));
    try {
      const res = await axios.post(`${API}/penggunaan/proses`, alihMasuk(formProses) ? {
        ...formProses.data, asset_ids: [],
        barang_masuk: (formProses.barang || []).map((b) => ({
          asset_code: b.asset_code, nup: b.nup, asset_name: b.asset_name,
          nilai: parseFloat(b.nilai) || 0,
        })),
      } : {
        ...formProses.data, asset_ids: formProses.aset.map((a) => a.id),
      });
      toast.success("Tiket proses dibuka (draf)");
      (res.data?.peringatan_kebijakan || []).forEach((w) => toast.warning(w));
      setFormProses(null);
      loadProses();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal membuka tiket proses");
      setFormProses((f) => (f ? { ...f, saving: false } : f));
    }
  };

  const pindahStatusProses = async (t, ke) => {
    const label = proses?.label_status?.[ke] || ke;
    const perluDok = ["disetujui", "ditolak", "bast_selesai", "dihapus_dibukukan", "berjalan"].includes(ke);
    const v = await minta({
      judul: `Pindah status → ${label}`,
      deskripsi: perluDok ? "Isi dokumen dasar transisi (opsional)." : undefined,
      fields: [
        ...(perluDok ? [
          { key: "nomor", label: "Nomor dokumen (persetujuan/BAST/SK/perjanjian)", type: "text" },
          { key: "tanggal", label: "Tanggal dokumen", type: "date" },
        ] : []),
        { key: "catatan", label: "Catatan", type: "textarea" },
      ],
      confirmLabel: label,
    });
    if (v === null) return;
    try {
      await axios.post(`${API}/penggunaan/proses/${t.id}/status`, {
        status: ke, catatan: v.catatan || "", nomor_dokumen: v.nomor || "", tanggal_dokumen: v.tanggal || "",
      });
      toast.success(`Status tiket: ${label}`);
      loadProses();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal mengubah status tiket");
    }
  };

  const hapusProses = async (t) => {
    const ok = await confirm({
      title: "Hapus tiket proses?",
      description: `${proses?.label_jenis?.[t.jenis_proses] || t.jenis_proses} — ${t.pihak_asal} → ${t.pihak_tujuan}.`,
      confirmLabel: "Hapus", variant: "danger",
    });
    if (!ok) return;
    try {
      await axios.delete(`${API}/penggunaan/proses/${t.id}`);
      toast.success("Tiket dihapus");
      loadProses();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal menghapus tiket");
    }
  };

  const simpanPsp = async () => {
    if (!formPsp) return;
    if (formPsp.aset.length === 0) { toast.error("Tambahkan minimal satu aset"); return; }
    setFormPsp((f) => ({ ...f, saving: true }));
    try {
      if (formPsp.id) {
        await axios.put(`${API}/penggunaan/psp/${formPsp.id}`, {
          jenis: formPsp.data.jenis, penetap: formPsp.data.penetap,
          keterangan: formPsp.data.keterangan, asset_ids: formPsp.aset.map((a) => a.id),
        });
        toast.success("Usulan PSP diperbarui");
      } else {
        await axios.post(`${API}/penggunaan/psp`, {
          ...formPsp.data, asset_ids: formPsp.aset.map((a) => a.id),
        });
        toast.success(formPsp.data.sebagai_draf ? "Usulan PSP tersimpan sebagai draf" : "SK penetapan tercatat");
      }
      setFormPsp(null);
      loadPsp();
      loadPspSiman();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal mencatat SK");
      setFormPsp((f) => (f ? { ...f, saving: false } : f));
    }
  };

  const hapusPsp = async (sk) => {
    const ok = await confirm({
      title: "Hapus catatan SK dari register?",
      description: `SK ${sk.nomor_sk || "(tanpa nomor)"} — lampirannya ikut terhapus.`,
      confirmLabel: "Hapus", variant: "danger",
    });
    if (!ok) return;
    try {
      await axios.delete(`${API}/penggunaan/psp/${sk.id}`);
      toast.success("Catatan SK dihapus");
      loadPsp();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal menghapus SK");
    }
  };

  const pindahStatusPsp = async (sk, ke) => {
    const payload = { status: ke, nomor_sk: "", tanggal_sk: "", catatan: "" };
    if (ke === "ditetapkan") {
      // Penetapan = arsip SK bertanda tangan: nomor, tanggal, DAN berkas SK.
      setTetapkanPsp({ sk, nomor: sk.nomor_sk || "", tanggal: sk.tanggal_sk?.slice(0, 10) || hariPsp(), file: null, saving: false });
      return;
    }
    if (ke === "ditolak" || ke === "draf") {
      const v = await minta({
        judul: ke === "ditolak" ? "Catatan penolakan" : "Catatan pengembalian",
        fields: [{ key: "catatan", label: "Catatan", type: "textarea", wajib: true }],
        confirmLabel: ke === "ditolak" ? "Tolak" : "Kembalikan",
      });
      if (v === null) return;
      payload.catatan = v.catatan;
    }
    try {
      await axios.post(`${API}/penggunaan/psp/${sk.id}/status`, payload);
      toast.success("Status usulan diperbarui");
      loadPsp();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal memindah status");
    }
  };

  const bukaLampiranPsp = (sk, jenis = "") => {
    setLampPsp({ sk, uploading: false, jenis });
    setKonteksPsp({
      jenis_objek: "", punya_dokumen_kepemilikan: false,
      ada_fotokopi: true, unggah_pindaian: true,
      dokumen_tidak_ada: false, dokumen_hilang: false,
      penandatangan_didelegasikan: false,
      untuk_pmpp: false, fisik_tak_dikuasai: false,
      tanah_tanpa_sertipikat: false, dipa_tidak_tegas: false,
      ...(sk.konteks_dokumen || {}),
    });
    setSyaratPsp(null);
    setTimeout(muatSyaratPsp, 0);
  };

  const kirimTetapkanPsp = async () => {
    const d = tetapkanPsp;
    if (!d || d.saving) return;
    if (!d.nomor.trim() || !d.tanggal) { toast.error("Nomor dan tanggal SK wajib diisi"); return; }
    if (d.tanggal > hariPsp()) { toast.error("Tanggal SK tidak boleh di masa depan"); return; }
    if (!d.sk.sk_terarsip && !d.file) { toast.error("Unggah SK PSP yang sudah ditandatangani"); return; }
    setTetapkanPsp(x => ({ ...x, saving: true, galat: "" }));
    try {
      await kirimArsipPsp(`${API}/penggunaan/psp/${d.sk.id}`, {
        file: d.file, jenis: "sk_psp", penetapan: { nomor: d.nomor.trim(), tanggal: d.tanggal },
      });
      toast.success("PSP ditetapkan — SK bertanda tangan terarsip");
      setTetapkanPsp(null);
      loadPspSiman();
    } catch (e) {
      setTetapkanPsp(x => x?.sk.id === d.sk.id ? { ...x, saving: false, galat: e.message } : x);
    } finally {
      loadPsp();
    }
  };

  const unggahLampiranPsp = async (fileObj) => {
    if (!lampPsp || !fileObj || lampPsp.uploading) return;
    const { sk, jenis } = lampPsp;
    setLampPsp(l => ({ ...l, uploading: true, galat: "" }));
    try {
      const hasil = await kirimArsipPsp(`${API}/penggunaan/psp/${sk.id}`, {
        file: fileObj, jenis: jenis || "",
      });
      toast.success(hasil.message || "Lampiran terkonfirmasi di arsip");
      setLampPsp(l => l?.sk.id === sk.id ? { ...l, uploading: false, jenis: "",
        sk: { ...l.sk, lampiran: hasil.lampiran } } : l);
      muatSyaratPsp();
    } catch (e) {
      setLampPsp(l => l?.sk.id === sk.id ? { ...l, uploading: false, galat: e.message } : l);
    } finally {
      loadPsp();
    }
  };

  const simpanKonteksPsp = async () => {
    if (!lampPsp?.sk?.id || !konteksPsp) return;
    try {
      const r = await axios.post(
        `${API}/penggunaan/psp/${lampPsp.sk.id}/konteks-dokumen`, konteksPsp);
      // Keadaan disimpan PADA SK-nya, jadi salinan di dialog ikut diperbarui
      // agar `muatSyaratPsp` membaca yang baru, bukan yang lama.
      setLampPsp((l) => (l ? { ...l,
        sk: { ...l.sk, konteks_dokumen: r.data?.konteks_dokumen || konteksPsp } } : l));
      setTimeout(muatSyaratPsp, 0);
      loadPsp();
      toast.success("Daftar dokumen disesuaikan dengan keadaan objek");
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal menyimpan keadaan objek");
    }
  };

  const hapusLampiranPsp = async (fileId) => {
    if (!lampPsp) return;
    try {
      await axios.delete(`${API}/penggunaan/psp/${lampPsp.sk.id}/lampiran/${fileId}`);
      toast.success("Lampiran dihapus");
      setLampPsp((l) => (l ? { ...l,
        sk: { ...l.sk,
          lampiran: (l.sk.lampiran || []).filter((x) => x.file_id !== fileId) } } : l));
      muatSyaratPsp();
      loadPsp();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal menghapus lampiran");
    }
  };

  const bukaKlarifikasi = async (k) => {
    try {
      await axios.post(`${API}/penggunaan/idle`, { asset_id: k.asset_id });
      toast.success("Tiket klarifikasi dibuka");
      loadIdle();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal membuka tiket");
    }
  };

  const kirimTransisiIdle = async (tiket, ke, fields = {}) => {
    try {
      await axios.post(`${API}/penggunaan/idle/${tiket.id}/status`, { status: ke, ...fields });
      toast.success(`Status: ${idle?.label_status?.[ke] || ke}`);
      setTrxIdle(null);
      loadIdle();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal mengubah status");
      setTrxIdle((t) => (t ? { ...t, saving: false } : t));
    }
  };

  return (
    <div className="min-h-screen bg-background" data-testid="penggunaan-page">
      {/* ── Header ── */}
      <header className={KEPALA_HALAMAN}>
        <div className={`max-w-[1600px] mx-auto ${BARIS_KEPALA}`}>
          <button
            type="button"
            onClick={kembali}
            aria-label="Kembali ke Beranda Modul"
            className={TOMBOL_KEPALA}
            data-testid="penggunaan-back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <span className={`bg-sky-600 ${IKON_KEPALA}`}>
            <UserCheck className="w-4 h-4 text-white" />
          </span>
          <div className={BLOK_JUDUL}>
            <h1 className={JUDUL_KEPALA}>Penggunaan BMN</h1>
            <p className={SUBJUDUL_KEPALA}>
              {total} pemegang · {totalLengkap} berkas lengkap
            </p>
          </div>
          <BookingNomorButton modul="penggunaan" jenisNaskah="Berita Acara" referensi="BAST" />
        </div>
      </header>

      <main className="max-w-[1600px] mx-auto px-3 sm:px-6 xl:px-8 py-5 space-y-5">
        <section>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <nav aria-label="Bagian penggunaan" className="flex flex-wrap gap-1 rounded-xl bg-muted p-1">
              {[
                ["pemegang", "Pemegang"], ...(idle ? [["idle", "BMN idle"]] : []),
                ["henti", "Penghentian"], ["proses", "Alih status"], ...(psp ? [["psp", "PSP"]] : []),
              ].map(([id, nama]) => (
                <button key={id} type="button" className="rounded-lg px-3 py-2 text-sm font-medium hover:bg-background focus-visible:bg-background"
                  onClick={() => document.getElementById(`bagian-${id}`)?.scrollIntoView({ block: "start" })}>
                  {nama}
                </button>
              ))}
            </nav>
          <Button variant="outline" onClick={() => { setPortalDimulai(true); setPortalTerbuka((v) => !v); }}
            aria-expanded={portalTerbuka} aria-controls="portal-pemegang-panel"
            data-testid="penggunaan-portal-pemegang">
            <UserCheck className="w-4 h-4 mr-2" />Portal Pemegang
          </Button>
          </div>
          {portalDimulai && <div id="portal-pemegang-panel" className="mt-3" hidden={!portalTerbuka}><PortalPemegangPanel user={user} onRiskChange={setPortalBerisiko} /></div>}
        </section>
        {/* Ringkasan statistik modul — kesehatan Penggunaan sekilas tanpa scroll */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 lg:gap-5" data-testid="penggunaan-statistik">
          <div className="bg-card rounded-xl border border-border p-3 sm:p-5 flex items-center gap-3">
            <UserCheck className="w-4 h-4 text-sky-600 flex-shrink-0" />
            <div className="min-w-0">
              <p className="text-xl font-bold text-foreground leading-tight tabular-nums">{total}</p>
              <p className="text-xs text-muted-foreground truncate">Total pemegang</p>
            </div>
          </div>
          <div className="bg-card rounded-xl border border-border p-3 sm:p-5 flex items-center gap-3">
            <BadgeCheck className="w-4 h-4 text-emerald-500 flex-shrink-0" />
            <div className="min-w-0">
              <p className="text-xl font-bold text-foreground leading-tight tabular-nums">{totalLengkap}</p>
              <p className="text-xs text-muted-foreground truncate">Berkas lengkap</p>
            </div>
          </div>
          <div className="bg-card rounded-xl border border-border p-3 sm:p-5 flex items-center gap-3">
            <FileWarning className="w-4 h-4 text-amber-500 flex-shrink-0" />
            <div className="min-w-0">
              <p className="text-xl font-bold text-foreground leading-tight tabular-nums">{idle?.ringkasan?.kandidat || 0}</p>
              <p className="text-xs text-muted-foreground truncate">Kandidat idle</p>
            </div>
          </div>
          <div className="bg-card rounded-xl border border-border p-3 sm:p-5 flex items-center gap-3">
            <ScrollText className="w-4 h-4 text-sky-500 flex-shrink-0" />
            <div className="min-w-0">
              <p className="text-xl font-bold text-foreground leading-tight tabular-nums">
                {psp?.ringkasan?.aset_tercakup || 0}<span className="font-normal text-muted-foreground">/{psp?.ringkasan?.total_aset || 0}</span>
              </p>
              <p className="text-xs text-muted-foreground truncate">Aset ter-PSP</p>
            </div>
          </div>
        </div>

        <div className="relative scroll-mt-24" id="bagian-pemegang">
          <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Cari nama, NIP/NIK, atau jabatan…"
            className="pl-9 h-10"
            data-testid="penggunaan-search"
          />
        </div>

        <p className="text-xs text-muted-foreground" data-testid="pemegang-lingkup-operasional">
          Termasuk kegiatan berjalan dan pemegang tanpa NIP/NIK. Aset dummy dan terhapus dikecualikan.
        </p>
        <div className="bg-card rounded-xl border border-border shadow-sm overflow-hidden">
          <div className="px-4 sm:px-5 py-4 border-b border-border flex flex-wrap items-center gap-3">
            <UserCheck className="w-4 h-4 text-sky-600" />
            <p className="text-sm font-semibold text-foreground flex-1">Daftar Pemegang Aset</p>
            <span className="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-400 text-xs font-semibold">
              {total} pemegang
            </span>
          </div>
          {loading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="w-7 h-7 animate-spin text-sky-600" />
            </div>
          ) : gagalMuat ? (
            <div className="text-center py-12 px-4" role="alert">
              <p className="text-sm text-foreground">Daftar pemegang gagal dimuat. Data belum dapat ditampilkan.</p>
              <Button variant="outline" className="mt-3" onClick={() => load(page, search)} data-testid="pemegang-coba-lagi">Coba lagi</Button>
            </div>
          ) : items.length === 0 ? (
            <div className="text-center py-16 px-4">
              <UserCheck className="w-10 h-10 text-muted-foreground/40 mx-auto mb-3" />
              <p className="text-sm font-medium text-foreground">Belum ada pemegang tercatat</p>
              <p className="text-xs text-muted-foreground mt-1">
                Isi kolom Pengguna pada aset di modul Inventarisasi — rekap ini terbangun otomatis, meskipun NIP/NIK belum diisi.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-border/60">
              {items.map((p) => (
                <li key={`${p.nama}|${p.nip}`}>
                  <button
                    type="button"
                    onClick={() => openDetail(p)}
                    className="w-full text-left p-4 sm:px-5 flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-2 hover:bg-muted/40"
                    data-testid={`penggunaan-row-${p.nama}`}
                  >
                    <div className="min-w-0 basis-full sm:flex-1 [overflow-wrap:anywhere]">
                      <p className="text-sm font-semibold text-foreground leading-snug flex flex-wrap items-center gap-2 break-words">
                        {p.nama}
                        <IkonKelompok kunciIkon={p.pegawai_master_kunci_ikon} />
                        {p.pegawai_master_instansi && (
                          <span className="text-xs font-normal text-muted-foreground truncate">{p.pegawai_master_instansi}</span>
                        )}
                      </p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {[p.nip && `${p.label_identitas || "NIP/NIK"} ${p.nip}`, p.jabatan, p.melekat_ke,
                          `${p.jumlah_kegiatan} kegiatan`].filter(Boolean).join(" · ")}
                        {p.pegawai_terdaftar === false && (
                          <span className="ml-1.5 px-1.5 py-px rounded bg-orange-500/15 text-orange-600 dark:text-orange-400 font-semibold"
                            title="Identitas pemegang ini belum cocok dengan Master Pegawai — lengkapi lewat halaman Master Pegawai agar identitas satu sumber">
                            belum di master
                          </span>
                        )}
                        {p.pegawai_master_status && p.pegawai_master_status !== "aktif" && (
                          <span className="ml-1.5 px-1.5 py-px rounded bg-red-500/15 text-red-600 dark:text-red-400 font-semibold"
                            title="Pemegang berstatus non-aktif di Master Pegawai — pertimbangkan mutasi/pengembalian aset">
                            {p.pegawai_master_status}
                          </span>
                        )}
                      </p>
                    </div>
                    <span className="text-sm font-semibold text-foreground flex-shrink-0">{p.jumlah_aset} aset</span>
                    {p.lengkap ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 text-xs font-semibold flex-shrink-0">
                        <BadgeCheck className="w-3 h-3" />Lengkap
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30 text-xs font-semibold flex-shrink-0">
                        <FileWarning className="w-3 h-3" />BAST {p.jumlah_bast}/{p.jumlah_aset}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {totalPages > 1 && (
          <div className="flex items-center justify-center gap-2">
            <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => load(page - 1, search)} className="gap-1">
              <ChevronLeft className="w-4 h-4" />Sebelumnya
            </Button>
            <span className="text-xs text-muted-foreground">Pemegang — hal. {page} / {totalPages}</span>
            <Button variant="outline" size="sm" disabled={page >= totalPages || loading} onClick={() => load(page + 1, search)} className="gap-1">
              Berikutnya<ChevronRight className="w-4 h-4" />
            </Button>
          </div>
        )}

        {/* ── BMN Idle (PMK 120/2024) ── */}
        {idle && (
          <div className="bg-card rounded-xl border border-border shadow-sm overflow-hidden scroll-mt-24" id="bagian-idle" data-testid="penggunaan-idle">
            <div className="px-4 sm:px-5 py-4 border-b border-border flex flex-wrap items-center gap-3">
              <FileWarning className="w-4 h-4 text-amber-500" />
              <p className="text-sm font-semibold text-foreground flex-1">Pantauan BMN Idle · PMK 120/2024</p>
              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 text-xs font-semibold">
                {idle.ringkasan?.kandidat || 0} kandidat
              </span>
              {(idle.tiket || []).length > 0 && (
                <button type="button"
                  onClick={() => downloadFileWithProgress(`${API}/penggunaan/idle/export`, "register_tiket_bmn_idle.csv", { label: "Ekspor Register Tiket BMN Idle (CSV)" }).catch(() => {})}
                  className="h-9 px-3 rounded-lg border border-border text-xs font-semibold text-foreground/80 flex items-center gap-1 hover:bg-muted min-h-0 flex-shrink-0"
                  data-testid="penggunaan-idle-export">
                  <FileDown className="w-3.5 h-3.5" /><span className="hidden sm:inline">CSV</span>
                </button>
              )}
              {(idle.tiket || []).length > 0 && (
                <button type="button"
                  title="Surat Usulan Penyerahan BMN Idle — tiket klarifikasi/usul serah, nomor booking otomatis"
                  onClick={() => downloadFileWithProgress(`${API}/penggunaan/idle/surat-usulan-pdf?booking=1`, "Surat_Usulan_BMN_Idle.pdf", { label: "Surat Usulan Penyerahan BMN Idle" }).catch(() => {})}
                  className="h-9 px-3 rounded-lg border border-border text-xs font-semibold text-foreground/80 flex items-center gap-1 hover:bg-muted min-h-0 flex-shrink-0"
                  data-testid="penggunaan-idle-surat-usulan">
                  <FileDown className="w-3.5 h-3.5" /><span className="hidden sm:inline">Surat Usulan</span>
                </button>
              )}
            </div>
            {(idle.kandidat || []).length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-5 px-4">
                Tidak ada indikasi idle — seluruh aset berstatus aktif dan berpengguna.
              </p>
            ) : (
              <ul className="divide-y divide-border/60">
                {idle.kandidat.slice(0, 50).map((k) => (
                  <li key={k.asset_id} className="p-3 flex flex-wrap items-center gap-2" data-testid={`penggunaan-idle-${k.asset_id}`}>
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-semibold text-foreground truncate">
                        {k.asset_name || "-"} <span className="font-mono font-normal text-muted-foreground">({k.asset_code} · {k.NUP})</span>
                      </span>
                      <span className="block text-xs text-muted-foreground truncate">{k.alasan}{k.location && ` · ${k.location}`}</span>
                    </span>
                    {k.tiket ? (
                      <span className={kelasChipStatus(WARNA_STATUS_IDLE, k.tiket.status)}>
                        {idle.label_status?.[k.tiket.status] || k.tiket.status}
                      </span>
                    ) : (
                      <Button size="sm" variant="outline" className="h-9 text-xs min-h-0"
                        onClick={() => bukaKlarifikasi(k)} data-testid={`penggunaan-idle-klarifikasi-${k.asset_id}`}>
                        Klarifikasi
                      </Button>
                    )}
                  </li>
                ))}
                {(idle.kandidat || []).length > 50 && (
                  <li className="text-xs text-muted-foreground text-center py-2">Menampilkan 50 kandidat pertama.</li>
                )}
              </ul>
            )}
            {(idle.tiket || []).length > 0 && (
              <div className="border-t border-border">
                <p className="px-3 pt-2.5 pb-1 text-xs font-semibold text-foreground/80">Tiket penanganan</p>
                <ul className="divide-y divide-border/60">
                  {idle.tiket.map((t) => (
                    <li key={t.id} className="p-3" data-testid={`penggunaan-tiket-${t.id}`}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={kelasChipStatus(WARNA_STATUS_IDLE, t.status)}>
                          {idle.label_status?.[t.status] || t.status}
                        </span>
                        <p className="text-xs font-semibold text-foreground flex-1 min-w-[120px] truncate">
                          {t.asset_name} <span className="font-mono font-normal text-muted-foreground">({t.asset_code} · {t.NUP})</span>
                        </p>
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5 truncate">
                        {t.alasan}
                        {t.nomor_usulan && ` · Usulan ${t.nomor_usulan}`}
                        {t.nomor_bast_serah && ` · BAST ${t.nomor_bast_serah}`}
                        {t.keterangan && ` · ${t.keterangan}`}
                        {` · oleh ${t.created_by}`}
                      </p>
                      {isAdmin && ["klarifikasi", "usul_serah"].includes(t.status) && (
                        <div className="flex gap-1.5 mt-1.5 flex-wrap">
                          {t.status === "klarifikasi" && (
                            <>
                              <Button size="sm" variant="outline" className="h-9 text-xs min-h-0"
                                onClick={() => kirimTransisiIdle(t, "digunakan_kembali")}>
                                Digunakan Kembali
                              </Button>
                              <Button size="sm" variant="outline" className="h-9 text-xs min-h-0"
                                onClick={() => setTrxIdle({ tiket: t, ke: "usul_serah", saving: false, fields: { nomor_usulan: "" } })}
                                data-testid={`penggunaan-idle-usul-${t.id}`}>
                                Usul Serah
                              </Button>
                            </>
                          )}
                          {t.status === "usul_serah" && (
                            <Button size="sm" className="h-9 text-xs min-h-0 bg-emerald-600 hover:bg-emerald-700 text-white"
                              onClick={() => setTrxIdle({ tiket: t, ke: "diserahkan", saving: false, fields: { nomor_bast_serah: "" } })}
                              data-testid={`penggunaan-idle-serah-${t.id}`}>
                              Diserahkan (BAST)
                            </Button>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="px-3 py-2 text-xs text-muted-foreground border-t border-border">{idle.catatan}</p>
          </div>
        )}

        {/* ── Henti guna mandiri (SK/BA di luar jalur idle; jurnal 401/402) ── */}
        <div className="bg-card rounded-xl border border-border shadow-sm overflow-hidden scroll-mt-24" id="bagian-henti" data-testid="penggunaan-henti">
          <div className="px-3 py-2 border-b border-border flex items-center gap-2 flex-wrap">
            <p className="text-sm font-semibold text-foreground flex-1 min-w-[160px]">Henti Guna Mandiri (SK/BA)</p>
            {(henti?.ringkasan?.dihentikan || 0) > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 text-xs font-semibold">
                {henti.ringkasan.dihentikan} dihentikan
              </span>
            )}
            {(henti?.items || []).length > 0 && (
              <Button size="sm" variant="outline" className="h-9 text-xs min-h-0"
                onClick={() => downloadFileWithProgress(`${API}/penggunaan/henti/export`, "register_henti_guna.csv", { label: "Ekspor Register Henti Guna (CSV)" }).catch(() => {})}
                data-testid="penggunaan-henti-export">
                <Download className="w-3.5 h-3.5 sm:mr-1" /><span className="hidden sm:inline">CSV</span>
              </Button>
            )}
            <Button size="sm" variant="outline" className="h-9 text-xs min-h-0"
              onClick={() => { setCariPsp("");  setFormHenti({ aset: null, saving: false, data: { nomor_dokumen: "", tanggal_dokumen: new Date().toISOString().slice(0, 10), alasan: "" } }); }}
              data-testid="penggunaan-henti-catat">
              <Plus className="w-3.5 h-3.5 sm:mr-1" /><span className="hidden sm:inline">Catat Penghentian</span>
            </Button>
          </div>
          {(henti?.items || []).length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-3 px-3">
              Belum ada pencatatan — penghentian penggunaan aktif ber-SK/BA di luar
              jalur BMN idle dicatat di sini (jurnal 401/402 otomatis).
            </p>
          ) : (
            <ul className="divide-y divide-border/60">
              {henti.items.map((t) => (
                <li key={t.id} className="p-3 space-y-1" data-testid={`penggunaan-henti-${t.id}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={kelasChipStatus(WARNA_STATUS_HENTI, t.status)}>
                      {henti.label_status?.[t.status] || t.status}
                    </span>
                    <span className="font-mono text-xs">{t.asset_code} · {t.NUP}</span>
                    <p className="text-sm font-semibold text-foreground flex-1 min-w-[140px] truncate">{t.asset_name}</p>
                    {isAdmin && t.status === "dihentikan" && (
                      <Button size="sm" variant="outline" className="h-9 text-xs min-h-0"
                        onClick={() => gunakanKembaliHenti(t)}
                        data-testid={`penggunaan-henti-kembali-${t.id}`}>
                        Gunakan Kembali
                      </Button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground truncate">
                    {[`SK/BA ${t.nomor_dokumen}${t.tanggal_dokumen ? ` (${t.tanggal_dokumen})` : ""}`,
                      t.alasan,
                      t.nomor_dokumen_kembali && `Kembali: ${t.nomor_dokumen_kembali}`,
                    ].filter(Boolean).join(" · ")}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {henti?.catatan && (
            <p className="px-3 py-2 text-xs text-muted-foreground border-t border-border">{henti.catatan}</p>
          )}
        </div>

        {/* ── Tiket proses alih status & penggunaan sementara (PMK 40/2024) ── */}
        <div className="bg-card rounded-xl border border-border shadow-sm overflow-hidden scroll-mt-24" id="bagian-proses" data-testid="penggunaan-proses">
          <div className="px-4 sm:px-5 py-4 border-b border-border flex flex-wrap items-center gap-3">
            <ArrowLeftRight className="w-4 h-4 text-indigo-500 flex-shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-foreground">Proses Alih Status & Penggunaan Sementara</p>
              <p className="text-xs text-muted-foreground truncate">
                Pengajuan resmi melalui SIMAN/DJKN · PMK 40/2024
              </p>
            </div>
            {(proses?.ringkasan?.segera_berakhir || 0) > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 text-xs font-semibold flex-shrink-0">
                {proses.ringkasan.segera_berakhir} segera berakhir
              </span>
            )}
            {(proses?.items || []).length > 0 && (
              <Button size="sm" variant="outline" className="h-9 text-xs min-h-0 flex-shrink-0"
                onClick={() => downloadFileWithProgress(`${API}/penggunaan/proses/export`, "register_proses_penggunaan.csv", { label: "Ekspor Register Proses Penggunaan (CSV)" }).catch(() => {})}
                data-testid="penggunaan-proses-export">
                <FileDown className="w-3.5 h-3.5 sm:mr-1" /><span className="hidden sm:inline">CSV</span>
              </Button>
            )}
            <Button size="sm" variant="outline" className="h-9 text-xs min-h-0 flex-shrink-0"
              onClick={() => { setCariPsp("");  setFormProses({ data: { jenis_proses: "alih_status", arah: "keluar", pihak_asal: "", pihak_tujuan: "", pihak_asal_instansi_id: "", pihak_tujuan_instansi_id: "", nomor_permohonan: "", tanggal_permohonan: "", tanggal_mulai: "", tanggal_berakhir: "", keterangan: "" }, aset: [], barang: [], barangBaru: { asset_code: "", nup: "", asset_name: "", nilai: "" }, saving: false }); }}
              data-testid="penggunaan-proses-tambah">
              <Plus className="w-3.5 h-3.5 sm:mr-1" /><span className="hidden sm:inline">Buka Tiket</span>
            </Button>
          </div>
          {(proses?.items || []).length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-4 px-3">
              Belum ada tiket — catat proses alih status (permanen) atau penggunaan sementara (berjangka 5/2 tahun).
            </p>
          ) : (
            <ul className="divide-y divide-border/60">
              {proses.items.map((t) => (
                <li key={t.id} className="p-3" data-testid={`penggunaan-proses-${t.id}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`px-1.5 py-0.5 rounded text-xs font-semibold ${WARNA_STATUS_PROSES[t.status] || "bg-muted"}`}>
                      {proses.label_status?.[t.status] || t.status}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 text-xs font-semibold">
                      {proses.label_jenis?.[t.jenis_proses] || t.jenis_proses}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-muted text-xs font-semibold text-foreground/70">
                      {proses.label_arah?.[t.arah] || t.arah}
                    </span>
                    {t.info?.saatnya_perpanjangan && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 text-xs font-semibold">
                        {t.info.sisa_hari} hari — ajukan perpanjangan
                      </span>
                    )}
                    {/* Ikon di luar rentang terpotong — nama panjang tak menelan ikonnya. */}
                    <p className="text-sm font-semibold text-foreground flex-1 min-w-[140px] flex items-center gap-1"
                      title={`${t.pihak_asal} → ${t.pihak_tujuan}`}>
                      <span className="truncate min-w-0">{t.pihak_asal}</span>
                      <IkonKelompok kunciIkon={ikonPihak(t, "pihak_asal")} />
                      <span className="flex-shrink-0" aria-hidden="true">→</span>
                      <span className="sr-only">ke</span>
                      <span className="truncate min-w-0">{t.pihak_tujuan}</span>
                      <IkonKelompok kunciIkon={ikonPihak(t, "pihak_tujuan")} />
                    </p>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {[`${(t.aset || []).length} aset`,
                      t.nomor_permohonan && `Permohonan ${t.nomor_permohonan}`,
                      t.nomor_persetujuan && `Persetujuan ${t.nomor_persetujuan}`,
                      t.nomor_bast && `BAST ${t.nomor_bast}`,
                      t.nomor_sk_penghapusan && `SK Hapus ${t.nomor_sk_penghapusan}`,
                      t.nomor_perjanjian && `Perjanjian ${t.nomor_perjanjian}`,
                      t.tanggal_mulai && t.tanggal_berakhir && `${t.tanggal_mulai} s.d. ${t.tanggal_berakhir}`,
                      t.keterangan, `oleh ${t.created_by}`].filter(Boolean).join(" · ")}
                  </p>
                  <div className="flex gap-1.5 mt-1.5 flex-wrap items-center">
                    <button type="button"
                      title="Surat Permohonan (PDF) — nomor booking otomatis sekali, tersimpan di tiket"
                      onClick={() => downloadFileWithProgress(
                        `${API}/penggunaan/proses/${t.id}/surat-permohonan-pdf`,
                        `Surat_Permohonan_${t.id.slice(0, 8)}.pdf`,
                        { label: "Surat Permohonan Proses Penggunaan" }).catch(() => {})}
                      className="h-9 px-3 rounded-lg border border-border text-xs font-semibold text-foreground/80 flex items-center gap-1 hover:bg-muted min-h-0 flex-shrink-0"
                      data-testid={`penggunaan-proses-surat-${t.id}`}>
                      <FileDown className="w-3.5 h-3.5" />Surat
                    </button>
                    {((proses.transisi?.[t.jenis_proses] || {})[t.status] || []).map((ke) => (
                      <Button key={ke} size="sm" variant="outline"
                        className={`h-9 text-xs min-h-0 ${ke === "ditolak"
                          ? "text-red-500"
                          : ["disetujui", "berjalan", "bast_selesai"].includes(ke)
                            ? "border-emerald-500/50 text-emerald-600"
                            : ""}`}
                        onClick={() => pindahStatusProses(t, ke)}
                        data-testid={`penggunaan-proses-${t.id}-ke-${ke}`}>
                        {proses.label_status?.[ke] || ke}
                      </Button>
                    ))}
                    {isAdmin && (
                      <button type="button" onClick={() => hapusProses(t)} aria-label="Hapus tiket"
                        className="h-9 w-9 min-h-0 min-w-0 rounded flex items-center justify-center text-muted-foreground hover:text-red-500 hover:bg-red-500/10">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* ── Register SK Penetapan Penggunaan (PSP) ── */}
        {psp && (
          <div className="bg-card rounded-xl border border-border shadow-sm overflow-hidden scroll-mt-24" id="bagian-psp" data-testid="penggunaan-psp">
            <div className="px-4 sm:px-5 py-4 border-b border-border flex flex-wrap items-center gap-3">
              <ScrollText className="w-4 h-4 text-sky-500" />
              <p className="text-sm font-semibold text-foreground flex-1">Penetapan Status Penggunaan (PMK 40/2024)</p>
              <span className="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-400 text-xs font-semibold">
                {psp.ringkasan?.aset_tercakup || 0}/{psp.ringkasan?.total_aset || 0} aset tercakup
              </span>
              {(psp.items || []).length > 0 && (
                <Button size="sm" variant="outline" className="h-9 text-xs min-h-0 flex-shrink-0"
                  onClick={() => downloadFileWithProgress(`${API}/penggunaan/psp/export`, "register_sk_psp.csv", { label: "Ekspor Register SK PSP (CSV)" }).catch(() => {})}
                  data-testid="penggunaan-psp-export">
                  <FileDown className="w-3.5 h-3.5 sm:mr-1" /><span className="hidden sm:inline">CSV</span>
                </Button>
              )}
              <Button size="sm" onClick={() => { setCariPsp("");  setFormPsp({ data: { nomor_sk: "", tanggal_sk: "", jenis: "psp", penetap: "", keterangan: "", sebagai_draf: true }, aset: [], saving: false }); }}
                className="h-9 text-xs min-h-0 bg-sky-600 hover:bg-sky-700 text-white" data-testid="penggunaan-psp-tambah">
                <Plus className="w-3.5 h-3.5 sm:mr-1" /><span className="hidden sm:inline">Usulan PSP</span>
              </Button>
            </div>
            {(pspSiman?.belum_tercatat || 0) > 0 && (
              <details className="border-b border-border bg-sky-50/60 dark:bg-sky-950/30"
                data-testid="penggunaan-psp-siman">
                <summary className="px-3 py-2 text-xs font-semibold text-sky-800 dark:text-sky-300 cursor-pointer select-none">
                  PSP resmi menurut SIMAN V2 belum tercatat di register:{" "}
                  {pspSiman.belum_tercatat} SK — klik untuk mencatat tanpa mengetik ulang
                </summary>
                <ul className="divide-y divide-border/60">
                  {(pspSiman.kelompok || []).filter((k) => !k.sudah_tercatat).map((k) => (
                    <li key={k.no_psp} className="px-3 py-2 flex flex-wrap items-center gap-2">
                      <div className="flex-1 min-w-[160px]">
                        <p className="text-xs font-semibold text-foreground break-words">{k.no_psp}</p>
                        <p className="text-xs text-muted-foreground">
                          {[k.tanggal_psp || "tanpa tanggal",
                            `${k.jumlah} aset`,
                            k.status_penggunaan].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                      <Button size="sm" variant="outline"
                        className="h-9 text-xs min-h-0 border-sky-300 dark:border-sky-700 text-sky-700 dark:text-sky-300"
                        onClick={() => catatDariSiman(k)}
                        data-testid={`penggunaan-psp-siman-catat-${k.no_psp}`}>
                        Catat 1-klik
                      </Button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {(psp.items || []).length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-5 px-4">
                Belum ada SK penetapan tercatat — mulai dari SK PSP terbaru satker.
              </p>
            ) : (
              <ul className="divide-y divide-border/60">
                {psp.items.map((sk) => (
                  <li key={sk.id} className="p-3" data-testid={`penggunaan-psp-${sk.id}`}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-600 dark:text-sky-400 text-xs font-semibold">
                        {psp.label_jenis?.[sk.jenis] || sk.jenis}
                      </span>
                      <p className="text-xs font-semibold text-foreground flex-1 min-w-[120px] truncate">{sk.nomor_sk || "(SK belum terbit)"}</p>
                      <span className={`px-1.5 py-0.5 rounded text-xs font-semibold ${WARNA_PENGAJUAN_PSP[sk.status_pengajuan] || "bg-muted text-muted-foreground"}`}>
                        {psp.label_status_pengajuan?.[sk.status_pengajuan] || sk.status_pengajuan}
                      </span>
                      <span className="text-xs text-muted-foreground">{sk.tanggal_sk || "—"} · {(sk.aset || []).length} aset</span>
                    </div>
                    <div className="flex gap-1.5 mt-1.5 flex-wrap items-center">
                      {sk.status_pengajuan === "draf" && (
                        <>
                          <Button size="sm" variant="outline" className="h-9 text-xs min-h-0"
                            onClick={() => { setCariPsp(""); setFormPsp({
                              id: sk.id,
                              data: { nomor_sk: sk.nomor_sk || "", tanggal_sk: sk.tanggal_sk || "", jenis: sk.jenis,
                                penetap: sk.penetap || "", keterangan: sk.keterangan || "", sebagai_draf: true },
                              aset: (sk.aset || []).map((a) => ({ id: a.asset_id, asset_code: a.asset_code, NUP: a.NUP, asset_name: a.asset_name })),
                              saving: false,
                            }); }}
                            data-testid={`penggunaan-psp-ubah-${sk.id}`}>Ubah</Button>
                          <Button size="sm" variant="outline" className="h-9 text-xs min-h-0"
                            onClick={() => pindahStatusPsp(sk, "diajukan")}
                            data-testid={`penggunaan-psp-ajukan-${sk.id}`}>Ajukan</Button>
                        </>
                      )}
                      {sk.status_pengajuan === "diajukan" && isAdmin && (
                        <>
                          <Button size="sm" variant="outline" className="h-9 text-xs min-h-0"
                            onClick={() => pindahStatusPsp(sk, "ditetapkan")}
                            data-testid={`penggunaan-psp-tetapkan-${sk.id}`}>Tetapkan</Button>
                          <Button size="sm" variant="outline" className="h-9 text-xs min-h-0 text-amber-600"
                            onClick={() => pindahStatusPsp(sk, "draf")}>Kembalikan</Button>
                          <Button size="sm" variant="outline" className="h-9 text-xs min-h-0 text-red-500"
                            onClick={() => pindahStatusPsp(sk, "ditolak")}>Tolak</Button>
                        </>
                      )}
                      <button type="button" aria-label="Lampiran SK" title="Lampiran SK"
                        onClick={() => bukaLampiranPsp(sk)}
                        className="h-9 w-9 rounded-lg border border-border text-foreground/70 flex items-center justify-center hover:bg-muted min-h-0 min-w-0"
                        data-testid={`penggunaan-psp-lampiran-${sk.id}`}>
                        <Paperclip className="w-3 h-3" />
                      </button>
                      {sk.status_pengajuan === "ditetapkan" && (
                        sk.sk_terarsip ? (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 text-xs font-semibold"
                            data-testid={`penggunaan-psp-arsip-${sk.id}`}>SK bertanda tangan terarsip</span>
                        ) : (
                          <Button size="sm" variant="outline" className="h-9 text-xs min-h-0 text-amber-700 border-amber-300"
                            onClick={() => bukaLampiranPsp(sk, "sk_psp")}
                            data-testid={`penggunaan-psp-unggah-sk-${sk.id}`}>Unggah SK bertanda tangan</Button>
                        )
                      )}
                      {isAdmin && (
                        <button type="button" aria-label="Hapus SK" title="Hapus SK" onClick={() => hapusPsp(sk)}
                          className="h-9 w-9 rounded-lg border border-border text-red-500 flex items-center justify-center hover:bg-red-500/10 min-h-0 min-w-0">
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5 truncate">
                      {[sk.penetap && `Penetap: ${sk.penetap}`, sk.keterangan,
                        `oleh ${sk.created_by}`].filter(Boolean).join(" · ")}
                    </p>
                    <ul className="mt-1 space-y-0.5">
                      {(sk.aset || []).slice(0, 4).map((a) => (
                        <li key={a.asset_id} className="text-xs text-foreground/80 truncate">
                          {a.asset_name} <span className="font-mono text-muted-foreground">({a.asset_code} · {a.NUP})</span>
                        </li>
                      ))}
                      {(sk.aset || []).length > 4 && (
                        <li className="text-xs text-muted-foreground">+{sk.aset.length - 4} aset lainnya</li>
                      )}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
            <p className="px-3 py-2 text-xs text-muted-foreground border-t border-border">{psp.catatan}</p>
          </div>
        )}

        <p className="text-center text-xs text-muted-foreground pb-4">
          Pengajuan resmi alih status/PSP tetap melalui SIMAN/DJKN — halaman ini register pendamping satker.
        </p>
      </main>

      {/* ── Dialog catat henti guna mandiri ── */}
      <Dialog open={!!formHenti} onOpenChange={(o) => { if (!o) setFormHenti(null); }}>
        <DialogContent className="w-[calc(100%-1rem)] sm:w-[calc(100%-3rem)] max-w-2xl rounded-xl sm:p-7">
          <DialogHeader>
            <DialogTitle>Catat Penghentian Penggunaan</DialogTitle>
            <DialogDescription className="text-xs">
              Penghentian ber-SK/BA di luar jalur BMN idle — jurnal 401 dicatat
              otomatis. Aset menganggur permanen tetap lewat jalur idle.
            </DialogDescription>
          </DialogHeader>
          {formHenti && (
            <div className="space-y-3">
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="hg-cari">Aset yang dihentikan</label>
                {formHenti.aset ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-border p-2">
                    <span className="min-w-0">
                      <span className="block text-xs font-semibold text-foreground truncate">{formHenti.aset.asset_name}</span>
                      <span className="block text-xs text-muted-foreground font-mono">{formHenti.aset.asset_code} · {formHenti.aset.NUP}</span>
                    </span>
                    <button type="button" onClick={() => setFormHenti((f) => ({ ...f, aset: null }))} aria-label="Lepas aset"
                      className="h-9 w-9 rounded-lg border border-border text-foreground/70 flex items-center justify-center hover:bg-muted flex-shrink-0 min-h-0 min-w-0">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <>
                    <PencarianAset user={user} id="hg-cari" testId="penggunaan-henti-cari"
                    value={cariPsp} onChange={setCariPsp} onPilih={a => { setFormHenti((f) => ({ ...f, aset: a })); setCariPsp("");  }} itemTestId={id => `penggunaan-henti-pilih-${id}`} />
                  </>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="hg-nomor">Nomor SK/BA penghentian</label>
                  <Input id="hg-nomor" placeholder="cth. SK-4/KPB/2026" value={formHenti.data.nomor_dokumen}
                    onChange={(e) => setFormHenti((f) => ({ ...f, data: { ...f.data, nomor_dokumen: e.target.value } }))}
                    data-testid="penggunaan-henti-nomor" />
                </div>
                <div>
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="hg-tgl">Tanggal dokumen</label>
                  <Input id="hg-tgl" type="date" value={formHenti.data.tanggal_dokumen}
                    onChange={(e) => setFormHenti((f) => ({ ...f, data: { ...f.data, tanggal_dokumen: e.target.value } }))} />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="hg-alasan">Alasan penghentian</label>
                  <Input id="hg-alasan" placeholder="cth. Rusak menunggu perbaikan besar / tidak digunakan sementara"
                    value={formHenti.data.alasan}
                    onChange={(e) => setFormHenti((f) => ({ ...f, data: { ...f.data, alasan: e.target.value } }))}
                    data-testid="penggunaan-henti-alasan" />
                </div>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setFormHenti(null)}>Batal</Button>
                <Button size="sm" className="bg-indigo-600 hover:bg-indigo-700 text-white"
                  disabled={formHenti.saving || !formHenti.aset || !formHenti.data.nomor_dokumen.trim()
                    || formHenti.data.alasan.trim().length < 5}
                  onClick={catatHenti} data-testid="penggunaan-henti-simpan">
                  {formHenti.saving ? <Loader2 className="w-4 h-4 animate-spin" /> : "Catat (Jurnal 401)"}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Dialog buka tiket proses ── */}
      <Dialog open={!!formProses} onOpenChange={(o) => { if (!o) setFormProses(null); }}>
        <DialogContent className="w-[calc(100%-1rem)] sm:w-[calc(100%-3rem)] max-w-3xl rounded-xl sm:p-7">
          <DialogHeader>
            <DialogTitle>Buka Tiket Proses</DialogTitle>
            <DialogDescription className="text-xs">
              Alih status (permanen) / penggunaan sementara (berjangka) — pengajuan resmi via SIMAN/DJKN.
            </DialogDescription>
          </DialogHeader>
          {formProses && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="prs-jenis">Jenis proses</label>
                  <select id="prs-jenis" value={formProses.data.jenis_proses}
                    onChange={(e) => setFormProses((f) => ({ ...f, data: { ...f.data, jenis_proses: e.target.value } }))}
                    className="w-full h-9 px-2 rounded-lg border border-border bg-background text-sm text-foreground"
                    data-testid="proses-jenis">
                    {Object.entries(proses?.label_jenis || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="prs-arah">Arah</label>
                  <select id="prs-arah" value={formProses.data.arah}
                    onChange={(e) => setFormProses((f) => ({ ...f, data: { ...f.data, arah: e.target.value } }))}
                    className="w-full h-9 px-2 rounded-lg border border-border bg-background text-sm text-foreground"
                    data-testid="proses-arah">
                    {Object.entries(proses?.label_arah || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="prs-asal">Pihak asal</label>
                  <IsianInstansiLuar id="prs-asal" placeholder="ketik bebas atau pilih dari saran"
                    teks={formProses.data.pihak_asal} instansiId={formProses.data.pihak_asal_instansi_id}
                    instansi={formProses.instansiAsal} saranTambahan={saranSatkerProses}
                    onUbah={({ teks, instansi }) => setFormProses((f) => ({ ...f, instansiAsal: instansi,
                      data: { ...f.data, pihak_asal: teks, pihak_asal_instansi_id: instansi?.id || "" } }))}
                    testId="proses-asal" />
                </div>
                <div>
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="prs-tujuan">Pihak tujuan</label>
                  <IsianInstansiLuar id="prs-tujuan" placeholder="ketik bebas atau pilih dari saran"
                    teks={formProses.data.pihak_tujuan} instansiId={formProses.data.pihak_tujuan_instansi_id}
                    instansi={formProses.instansiTujuan} saranTambahan={saranSatkerProses}
                    onUbah={({ teks, instansi }) => setFormProses((f) => ({ ...f, instansiTujuan: instansi,
                      data: { ...f.data, pihak_tujuan: teks, pihak_tujuan_instansi_id: instansi?.id || "" } }))}
                    testId="proses-tujuan" />
                </div>
                <div>
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="prs-nomor">No. permohonan (ops.)</label>
                  <Input id="prs-nomor" value={formProses.data.nomor_permohonan}
                    onChange={(e) => setFormProses((f) => ({ ...f, data: { ...f.data, nomor_permohonan: e.target.value } }))}
                    data-testid="proses-nomor" />
                </div>
                <div>
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="prs-tgl">Tgl. permohonan (ops.)</label>
                  <Input id="prs-tgl" type="date" value={formProses.data.tanggal_permohonan}
                    onChange={(e) => setFormProses((f) => ({ ...f, data: { ...f.data, tanggal_permohonan: e.target.value } }))}
                    data-testid="proses-tgl" />
                </div>
                {["penggunaan_sementara", "dioperasikan_pihak_lain", "penggunaan_bersama"].includes(formProses.data.jenis_proses) && (
                  <>
                    <div>
                      <label className="text-xs font-medium text-foreground block mb-1" htmlFor="prs-mulai">Mulai</label>
                      <Input id="prs-mulai" type="date" value={formProses.data.tanggal_mulai}
                        onChange={(e) => setFormProses((f) => ({ ...f, data: { ...f.data, tanggal_mulai: e.target.value } }))}
                        data-testid="proses-mulai" />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-foreground block mb-1" htmlFor="prs-berakhir">Berakhir (maks 5 th tanah/bangunan, 2 th lainnya)</label>
                      <Input id="prs-berakhir" type="date" value={formProses.data.tanggal_berakhir}
                        onChange={(e) => setFormProses((f) => ({ ...f, data: { ...f.data, tanggal_berakhir: e.target.value } }))}
                        data-testid="proses-berakhir" />
                    </div>
                  </>
                )}
                <div className="sm:col-span-2">
                  <label className="text-xs font-medium text-foreground block mb-1" htmlFor="prs-ket">Keterangan (ops.)</label>
                  <Input id="prs-ket" value={formProses.data.keterangan}
                    onChange={(e) => setFormProses((f) => ({ ...f, data: { ...f.data, keterangan: e.target.value } }))}
                    data-testid="proses-ket" />
                </div>
              </div>
              {alihMasuk(formProses) ? (
              <div>
                <label className="text-xs font-medium text-foreground block mb-1">
                  Barang masuk (belum tercatat — dibukukan otomatis saat terminal + jurnal 102)
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Input placeholder="Kode barang *" value={formProses.barangBaru?.asset_code || ""}
                    onChange={(e) => setFormProses((f) => ({ ...f, barangBaru: { ...f.barangBaru, asset_code: e.target.value } }))}
                    data-testid="proses-bm-kode" />
                  <Input placeholder="NUP" value={formProses.barangBaru?.nup || ""}
                    onChange={(e) => setFormProses((f) => ({ ...f, barangBaru: { ...f.barangBaru, nup: e.target.value } }))} />
                  <Input placeholder="Nama barang *" value={formProses.barangBaru?.asset_name || ""}
                    onChange={(e) => setFormProses((f) => ({ ...f, barangBaru: { ...f.barangBaru, asset_name: e.target.value } }))}
                    data-testid="proses-bm-nama" />
                  <Input type="number" min="0" placeholder="Nilai (Rp)" value={formProses.barangBaru?.nilai || ""}
                    onChange={(e) => setFormProses((f) => ({ ...f, barangBaru: { ...f.barangBaru, nilai: e.target.value } }))}
                    data-testid="proses-bm-nilai" />
                </div>
                <Button size="sm" variant="outline" className="h-9 text-xs min-h-0 mt-1.5"
                  disabled={!formProses.barangBaru?.asset_code?.trim() || !formProses.barangBaru?.asset_name?.trim()}
                  onClick={() => setFormProses((f) => ({ ...f,
                    barang: [...(f.barang || []), { ...f.barangBaru }],
                    barangBaru: { asset_code: "", nup: "", asset_name: "", nilai: "" } }))}
                  data-testid="proses-bm-tambah">
                  <Plus className="w-3 h-3 mr-1" />Tambah Barang
                </Button>
                {(formProses.barang || []).length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {formProses.barang.map((b, i) => (
                      <li key={`${b.asset_code}-${i}`} className="rounded-lg border border-border p-1.5 text-xs flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-foreground/90">{b.asset_name} <span className="font-mono text-xs text-muted-foreground">({b.asset_code}{b.nup ? ` · ${b.nup}` : ""})</span></span>
                        <button type="button" onClick={() => setFormProses((f) => ({ ...f, barang: f.barang.filter((_, j) => j !== i) }))}
                          className="h-6 w-6 min-h-0 min-w-0 rounded flex items-center justify-center text-muted-foreground hover:text-red-500 flex-shrink-0" aria-label="Hapus barang">
                          <X className="w-3 h-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              ) : (
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="prs-cari">Tambah aset</label>
                <PencarianAset user={user} id="prs-cari" testId="proses-cari"
                    value={cariPsp} onChange={setCariPsp} onPilih={a => setFormProses((f) => (f.aset.some((x) => x.id === a.id) ? f : { ...f, aset: [...f.aset, a] }))} selectedIds={formProses.aset.map(a => a.id)} itemTestId={id => `proses-pilih-${id}`} />
                {formProses.aset.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {formProses.aset.map((a) => (
                      <li key={a.id} className="rounded-lg border border-border p-1.5 text-xs flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-foreground/90">{a.asset_name || "-"} <span className="font-mono text-xs text-muted-foreground">({a.asset_code})</span></span>
                        <button type="button" onClick={() => setFormProses((f) => ({ ...f, aset: f.aset.filter((x) => x.id !== a.id) }))}
                          className="h-6 w-6 min-h-0 min-w-0 rounded flex items-center justify-center text-muted-foreground hover:text-red-500 flex-shrink-0" aria-label="Lepas aset">
                          <X className="w-3 h-3" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setFormProses(null)}>Batal</Button>
                <Button size="sm" className="bg-indigo-600 hover:bg-indigo-700 text-white"
                  disabled={formProses.saving || !formProses.data.pihak_asal.trim() || !formProses.data.pihak_tujuan.trim()
                    || (alihMasuk(formProses) ? (formProses.barang || []).length === 0 : formProses.aset.length === 0)}
                  onClick={simpanProses} data-testid="proses-simpan">
                  {formProses.saving ? <Loader2 className="w-4 h-4 animate-spin" /> : "Buka Tiket (Draf)"}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Dialog catat SK PSP ── */}
      <Dialog open={!!formPsp} onOpenChange={(o) => { if (!o) setFormPsp(null); }}>
        <DialogContent className="w-[calc(100%-1rem)] sm:w-[calc(100%-3rem)] max-w-3xl rounded-xl sm:p-7">
          <DialogHeader>
            <DialogTitle>{formPsp?.id ? "Ubah Usulan PSP" : formPsp?.data?.sebagai_draf ? "Usulan PSP" : "Catat SK PSP yang Sudah Terbit"}</DialogTitle>
            <DialogDescription className="text-xs">
              {formPsp?.data?.sebagai_draf
                ? "Ajukan draf dan unggah SK bertanda tangan saat penetapan."
                : "Catat SK terbit, lalu unggah arsip bertanda tangan."}
            </DialogDescription>
          </DialogHeader>
          {formPsp && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psp-nomor">Nomor SK</label>
                <Input id="psp-nomor" placeholder="KEP-1/MK.6/2026" value={formPsp.data.nomor_sk}
                  onChange={(e) => setFormPsp((f) => ({ ...f, data: { ...f.data, nomor_sk: e.target.value } }))}
                  data-testid="penggunaan-psp-nomor" />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psp-tgl">Tanggal SK</label>
                <Input id="psp-tgl" type="date" value={formPsp.data.tanggal_sk}
                  onChange={(e) => setFormPsp((f) => ({ ...f, data: { ...f.data, tanggal_sk: e.target.value } }))} />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psp-jenis">Jenis</label>
                <select id="psp-jenis" value={formPsp.data.jenis}
                  onChange={(e) => setFormPsp((f) => ({ ...f, data: { ...f.data, jenis: e.target.value } }))}
                  className="w-full h-9 px-2 rounded-lg border border-border bg-background text-sm text-foreground"
                  data-testid="penggunaan-psp-jenis">
                  {Object.entries(psp?.label_jenis || { psp: "PSP" }).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psp-penetap">Penetap</label>
                <Input id="psp-penetap" placeholder="Pengelola/Pengguna Barang" value={formPsp.data.penetap}
                  onChange={(e) => setFormPsp((f) => ({ ...f, data: { ...f.data, penetap: e.target.value } }))} />
              </div>
              <div className="sm:col-span-2">
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psp-ket">Keterangan</label>
                <Input id="psp-ket" value={formPsp.data.keterangan}
                  onChange={(e) => setFormPsp((f) => ({ ...f, data: { ...f.data, keterangan: e.target.value } }))} />
              </div>
              {!formPsp.id && (
              <label className="sm:col-span-2 flex items-center gap-2 text-xs text-foreground cursor-pointer">
                <input type="checkbox" checked={!!formPsp.data.sebagai_draf}
                  onChange={(e) => setFormPsp((f) => ({ ...f, data: { ...f.data, sebagai_draf: e.target.checked } }))}
                  data-testid="penggunaan-psp-draf" />
                Simpan sebagai <b>draf usulan</b> — SK belum terbit (nomor/tanggal SK diisi saat penetapan)
              </label>
              )}
              <div className="sm:col-span-2">
                <label className="text-xs font-medium text-foreground block mb-1" htmlFor="psp-cari">Tambah aset</label>
                <PencarianAset user={user} id="psp-cari" testId="penggunaan-psp-cari"
                    value={cariPsp} onChange={setCariPsp} onPilih={a => setFormPsp(f => f.aset.some(x => x.id === a.id) ? f : { ...f, aset: [...f.aset, a] })} selectedIds={formPsp.aset.map(a => a.id)} />
              </div>
              {formPsp.aset.length > 0 && (
                <ul className="sm:col-span-2 space-y-1">
                  {formPsp.aset.map((a) => (
                    <li key={a.id} className="rounded-lg border border-border p-2 flex items-center gap-2">
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs font-semibold text-foreground truncate">{a.asset_name}</span>
                        <span className="block text-xs text-muted-foreground font-mono">{a.asset_code} · {a.NUP}</span>
                      </span>
                      <button type="button" aria-label="Keluarkan aset"
                        onClick={() => setFormPsp((f) => ({ ...f, aset: f.aset.filter((x) => x.id !== a.id) }))}
                        className="h-9 w-9 rounded-lg border border-border text-red-500 flex items-center justify-center hover:bg-red-500/10 flex-shrink-0 min-h-0 min-w-0">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => setFormPsp(null)}>Batal</Button>
            <Button onClick={simpanPsp} disabled={formPsp?.saving || (formPsp?.aset?.length || 0) === 0}
              className="bg-sky-600 hover:bg-sky-700 text-white" data-testid="penggunaan-psp-simpan">
              {formPsp?.saving ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : <ScrollText className="w-4 h-4 mr-1.5" />}{formPsp?.id ? "Simpan Perubahan" : formPsp?.data?.sebagai_draf ? "Simpan Usulan" : "Catat SK"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Dialog penetapan PSP: nomor, tanggal, dan arsip SK bertanda tangan ── */}
      <Dialog open={!!tetapkanPsp} onOpenChange={(o) => { if (!o && !tetapkanPsp?.saving) setTetapkanPsp(null); }}>
        <DialogContent className="w-[calc(100%-1rem)] sm:w-[calc(100%-3rem)] max-w-2xl rounded-xl sm:p-7">
          <DialogHeader>
            <DialogTitle>Tetapkan PSP</DialogTitle>
            <DialogDescription className="text-xs">
              {tetapkanPsp?.sk.sk_terarsip
                ? "SK bertanda tangan sudah terarsip. Periksa nomor dan tanggal, lalu pilih Tetapkan tanpa mengunggah ulang."
                : "Isi nomor dan tanggal, lalu unggah SK PSP bertanda tangan."}
            </DialogDescription>
          </DialogHeader>
          {tetapkanPsp && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="text-xs font-medium block mb-1" htmlFor="psp-tetap-nomor">Nomor SK</label>
                <Input id="psp-tetap-nomor" disabled={tetapkanPsp.saving} value={tetapkanPsp.nomor}
                  onChange={(e) => setTetapkanPsp((x) => ({ ...x, nomor: e.target.value }))}
                  data-testid="psp-tetapkan-nomor" />
              </div>
              <div>
                <label className="text-xs font-medium block mb-1" htmlFor="psp-tetap-tgl">Tanggal SK</label>
                <Input id="psp-tetap-tgl" type="date" disabled={tetapkanPsp.saving}
                  value={tetapkanPsp.tanggal} max={hariPsp()}
                  onChange={(e) => setTetapkanPsp((x) => ({ ...x, tanggal: e.target.value }))} />
              </div>
              {tetapkanPsp.sk.sk_terarsip && (
                <div className="sm:col-span-2 rounded-lg bg-muted p-3 text-xs break-words">
                  <b>Arsip SK PSP yang tersedia</b>
                  {(tetapkanPsp.sk.lampiran || []).filter(l => l.jenis === "sk_psp").map(l =>
                    <p key={l.file_id}>{l.filename}</p>)}
                </div>
              )}
              <div className="sm:col-span-2">
                <label className="text-xs font-medium block mb-1" htmlFor="psp-tetap-file">
                  {tetapkanPsp.sk.sk_terarsip ? "Tambahkan SK lain bila diperlukan" : "SK PSP bertanda tangan"} (PDF/JPG/PNG/WEBP, maks 10 MB)
                </label>
                <Input id="psp-tetap-file" type="file" disabled={tetapkanPsp.saving} accept=".pdf,.jpg,.jpeg,.png,.webp"
                  onChange={(e) => { const file = e.target.files?.[0] || null; setTetapkanPsp(x => ({ ...x, file })); }}
                  data-testid="psp-tetapkan-file" />
              </div>
              {tetapkanPsp.galat && <p className="sm:col-span-2 text-sm text-red-600" role="alert">{tetapkanPsp.galat}</p>}
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" disabled={tetapkanPsp?.saving} onClick={() => setTetapkanPsp(null)}>Batal</Button>
            <Button onClick={kirimTetapkanPsp} disabled={tetapkanPsp?.saving}
              className="bg-sky-600 hover:bg-sky-700 text-white" data-testid="psp-tetapkan-simpan">
              {tetapkanPsp?.saving && <Loader2 className="w-4 h-4 animate-spin mr-1.5" />}{tetapkanPsp?.saving ? "Menyimpan penetapan…" : "Tetapkan"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Dialog lampiran SK PSP (arsip scan SK + dokumen pendukung) ── */}
      <Dialog open={!!lampPsp} onOpenChange={(o) => { if (!o && !lampPsp?.uploading) setLampPsp(null); }}>
        <DialogContent className="w-[calc(100%-1rem)] sm:w-[calc(100%-3rem)] max-w-3xl rounded-xl sm:p-7">
          <DialogHeader className="text-left space-y-1">
            <DialogTitle className="text-base leading-snug">Dokumen Usulan & Arsip SK PSP</DialogTitle>
            <DialogDescription className="text-xs leading-relaxed">
              {lampPsp && `${lampPsp.sk.nomor_sk || "Usulan tanpa nomor"}${lampPsp.sk.tanggal_sk ? ` (${lampPsp.sk.tanggal_sk})` : ""} · PDF/JPG/PNG, maks 10MB, 10 berkas.`}
            </DialogDescription>
          </DialogHeader>

          {/* Keadaan objek MENENTUKAN daftarnya. Ia ditanyakan di sini, bukan
              di form SK: jawabannya baru dibutuhkan saat berkas dikumpulkan,
              dan menaruhnya di form pembuatan akan menahan pencatatan SK
              hanya karena satu pertanyaan berkas belum terjawab. */}
          <div className="rounded-lg border border-border p-2.5 space-y-2">
            <p className="text-xs font-bold">Keadaan objek</p>
            <div>
              <label className="text-xs text-muted-foreground block mb-1"
                htmlFor="psp-jenis-objek">Jenis objek BMN</label>
              <select id="psp-jenis-objek" value={konteksPsp?.jenis_objek || ""}
                onChange={(e) => setKonteksPsp((k) => ({ ...k, jenis_objek: e.target.value }))}
                className="w-full h-9 rounded-md border border-input bg-background px-2 text-xs"
                data-testid="psp-jenis-objek">
                <option value="">— Pilih jenis objek —</option>
                <option value="tanah">Tanah</option>
                <option value="bangunan">Bangunan</option>
                <option value="tanah_dan_bangunan">Tanah dan Bangunan</option>
                <option value="selain_tb">Selain Tanah dan/atau Bangunan</option>
              </select>
            </div>
            {/* Empat pertanyaan ya/tidak yang mengubah daftar paling banyak.
                Sisanya (PMPP dsb.) memakai bawaan sampai memang dibutuhkan —
                pertanyaan yang jarang relevan menurunkan mutu jawaban atas
                yang sering relevan. */}
            {[["punya_dokumen_kepemilikan", "Punya dokumen kepemilikan (BPKB/sertipikat/setara)"],
              // Pasal 11 ayat (3): sertipikat DIGANTI SPTJ, bukan ditambah.
              ["tanah_tanpa_sertipikat", "Tanah belum bersertipikat"],
              ["penandatangan_didelegasikan", "Surat diteken pejabat yang menerima pendelegasian"],
              ["untuk_pmpp", "Dalam rangka Penyertaan Modal Pemerintah Pusat"],
              ["dipa_tidak_tegas", "DIPA tak tegas menyatakan BMN untuk PMPP"]].map(([kunci, label]) => (
              <label key={kunci} className="flex items-start gap-2 text-xs cursor-pointer">
                <input type="checkbox" checked={!!konteksPsp?.[kunci]}
                  onChange={(e) => setKonteksPsp((k) => ({ ...k, [kunci]: e.target.checked }))}
                  className="mt-0.5 shrink-0" data-testid={`psp-konteks-${kunci}`} />
                <span className="min-w-0">{label}</span>
              </label>
            ))}
            <Button size="sm" variant="outline" className="h-9 text-xs min-h-0"
              onClick={simpanKonteksPsp} data-testid="psp-konteks-simpan">
              Terapkan
            </Button>
          </div>

          <KelengkapanDokumen kelengkapan={syaratPsp}
            terunggah={(lampPsp?.sk?.lampiran || []).map((f) => f.jenis).filter(Boolean)} />

          {/* Unggah: jenis dipilih DULU, baru berkasnya. Urutan ini disengaja
              — memilih berkas lebih dulu membuat orang menekan "unggah"
              sebelum menyadari ada jenis yang harus dipilih. */}
          <div className="rounded-lg border border-border p-2.5 space-y-2">
            <p className="text-xs font-bold">Unggah berkas</p>
            <select disabled={lampPsp?.uploading} value={lampPsp?.jenis || ""}
              onChange={(e) => setLampPsp((l) => ({ ...l, jenis: e.target.value }))}
              className="w-full h-9 rounded-md border border-input bg-background px-2 text-xs"
              data-testid="psp-lampiran-jenis">
              <option value="">— Pilih Jenis Dokumen —</option>
              <option value="sk_psp">SK PSP yang sudah ditandatangani (arsip)</option>
              {(syaratPsp?.pilihan || []).filter((p) => p.kode !== "sk_psp").map((p) => (
                <option key={p.kode} value={p.kode}>
                  {p.nama} — {p.sifat_label}
                </option>
              ))}
            </select>
            <input ref={lampPspInputRef} data-testid="psp-lampiran-file" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) unggahLampiranPsp(f); }} />
            <Button size="sm" variant="outline" className="h-9 text-xs min-h-0 self-start"
              disabled={lampPsp?.uploading || (lampPsp?.sk?.lampiran || []).length >= 10}
              onClick={() => lampPspInputRef.current?.click()} data-testid="penggunaan-psp-lampiran-unggah">
              {lampPsp?.uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" /> : <Upload className="w-3.5 h-3.5 mr-1.5" />}
              {lampPsp?.uploading ? "Mengunggah…" : "Unggah Berkas"}
            </Button>
            {lampPsp?.galat && <p role="alert" className="text-sm text-red-600">{lampPsp.galat}</p>}
          </div>
          {(lampPsp?.sk?.lampiran || []).length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-4">Belum ada lampiran.</p>
          ) : (
            <ul className="space-y-1.5">
              {(lampPsp?.sk?.lampiran || []).map((f) => (
                <li key={f.file_id} className="rounded-lg border border-border p-2 flex items-center gap-2">
                  <button type="button"
                    onClick={() => window.open(authMediaUrl(`${API}/penggunaan/psp/${lampPsp.sk.id}/lampiran/${f.file_id}`), "_blank", "noopener")}
                    className="min-w-0 flex-1 text-left hover:underline">
                    <span className="block text-xs font-semibold text-foreground truncate">{f.filename}</span>
                    <span className="block text-xs text-muted-foreground">
                      {/* Berkas warisan tak punya jenis. Menandainya di sini
                          adalah satu-satunya cara operator tahu KENAPA ia tak
                          terhitung memenuhi butir wajib mana pun. */}
                      {f.jenis === "sk_psp" ? "SK PSP bertanda tangan (arsip)" : f.jenis
                        ? (syaratPsp?.butir || []).find((b) => b.kode === f.jenis)?.nama || f.jenis
                        : "Tanpa jenis — tidak dihitung"}
                      {" · "}{String(f.tanggal || "").slice(0, 10)} · oleh {f.oleh}
                    </span>
                  </button>
                  {isAdmin && (
                    <button type="button" aria-label="Hapus lampiran" onClick={() => hapusLampiranPsp(f.file_id)}
                      className="h-9 w-9 rounded-lg border border-border text-red-500 flex items-center justify-center hover:bg-red-500/10 flex-shrink-0 min-h-0 min-w-0">
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Dialog transisi tiket idle ── */}
      <Dialog open={!!trxIdle} onOpenChange={(o) => { if (!o) setTrxIdle(null); }}>
        <DialogContent className="w-[calc(100%-1rem)] sm:w-[calc(100%-3rem)] max-w-xl rounded-xl sm:p-7">
          <DialogHeader>
            <DialogTitle>{idle?.label_status?.[trxIdle?.ke] || trxIdle?.ke}</DialogTitle>
            <DialogDescription className="text-xs">
              {trxIdle?.tiket && `${trxIdle.tiket.asset_name} (${trxIdle.tiket.asset_code} · ${trxIdle.tiket.NUP})`}
            </DialogDescription>
          </DialogHeader>
          {trxIdle?.ke === "usul_serah" && (
            <div>
              <label className="text-xs font-medium text-foreground block mb-1" htmlFor="idle-usulan">No. Surat Usulan Penyerahan</label>
              <Input id="idle-usulan" placeholder="S-12/SATKER/2026" value={trxIdle.fields.nomor_usulan}
                onChange={(e) => setTrxIdle((t) => ({ ...t, fields: { ...t.fields, nomor_usulan: e.target.value } }))}
                data-testid="penggunaan-idle-nomor-usulan" />
            </div>
          )}
          {trxIdle?.ke === "diserahkan" && (
            <div>
              <label className="text-xs font-medium text-foreground block mb-1" htmlFor="idle-bast">No. BAST Penyerahan ke Pengelola</label>
              <Input id="idle-bast" placeholder="BAST-01/KNL.05/2026" value={trxIdle.fields.nomor_bast_serah}
                onChange={(e) => setTrxIdle((t) => ({ ...t, fields: { ...t.fields, nomor_bast_serah: e.target.value } }))}
                data-testid="penggunaan-idle-nomor-bast" />
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => setTrxIdle(null)}>Batal</Button>
            <Button disabled={trxIdle?.saving}
              onClick={() => { setTrxIdle((t) => ({ ...t, saving: true })); kirimTransisiIdle(trxIdle.tiket, trxIdle.ke, trxIdle.fields); }}
              className="bg-sky-600 hover:bg-sky-700 text-white" data-testid="penggunaan-idle-simpan">
              Simpan
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Dialog daftar aset pemegang ── */}
      {/* ── Dialog Riwayat BAST pemegang (pratinjau/unduh/bukti ttd) ── */}
      <input ref={buktiRef} type="file" accept=".pdf,.jpg,.jpeg,.png" className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) setBuktiUntuk(v => v && ({ ...v, file, lengkap: false, key: crypto.randomUUID() }));
          e.target.value = "";
        }} data-testid="bast-bukti-input" />
      <Dialog open={!!buktiUntuk} onOpenChange={o => { if (!o && !buktiUntuk?.sibuk) setBuktiUntuk(null); }}>
        <DialogContent className="w-[calc(100%-1rem)] sm:w-[calc(100%-3rem)] max-w-2xl rounded-xl sm:p-7">
          <DialogHeader><DialogTitle>Periksa bukti BAST</DialogTitle><DialogDescription>
            {buktiUntuk?.bast?.nomor || "BAST"} · Format scan boleh berbeda selama isi dan lampiran lengkap.
          </DialogDescription></DialogHeader>
          <div className="space-y-3">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={buktiUntuk?.sibuk} data-testid="bast-bukti-pilih" onClick={() => buktiRef.current?.click()}>Pilih bukti PDF/foto</Button>
            <p className="break-words text-sm">{buktiUntuk?.file?.name || "Belum ada berkas dipilih"}</p>
            <label className="flex items-start gap-2 rounded-lg border p-3 text-sm"><input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={!!buktiUntuk?.lengkap} disabled={buktiUntuk?.sibuk} data-testid="bast-bukti-lengkap"
              onChange={e => setBuktiUntuk(v => ({ ...v, lengkap: e.target.checked, key: crypto.randomUUID() }))} />
              <span>Saya sudah memeriksa identitas, barang, semua halaman dan tanda tangan.
                {buktiUntuk?.bast?.sppbmn && <strong> SPPBMN lengkap dan hanya ditandatangani KPB {buktiUntuk.bast.sppbmn.kpb.nama}.</strong>}
                {" "}Saya menyatakan bukti sah untuk penerapan BAST dan BMN Saya.</span></label>
            <p className="text-xs text-muted-foreground">Tanpa centang, berkas hanya diarsipkan. Verifikasi dicatat atas nama petugas dan hanya bisa diubah melalui revisi resmi.</p>
          </div>
          <DialogFooter><Button variant="outline" disabled={buktiUntuk?.sibuk} onClick={() => setBuktiUntuk(null)} data-testid="bast-bukti-batal">Batal</Button><Button onClick={unggahBukti} disabled={!buktiUntuk?.file || buktiUntuk?.sibuk} data-testid="bast-bukti-simpan">{buktiUntuk?.sibuk ? "Menyimpan…" : buktiUntuk?.lengkap ? "Simpan & verifikasi lengkap" : "Arsipkan tanpa verifikasi"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!riwayatBast} onOpenChange={(o) => { if (!o) setRiwayatBast(null); }}>
        <DialogContent className="w-[calc(100%-1rem)] sm:w-[calc(100%-3rem)] max-w-5xl rounded-xl sm:p-7">
          <DialogHeader>
            <DialogTitle>Riwayat BAST — {detail?.pemegang?.nama}</DialogTitle>
            <DialogDescription className="text-xs">
              BAST berlaku setelah validasi tanda tangan dan QR final atau verifikasi bukti manual.
            </DialogDescription>
          </DialogHeader>
          {riwayatBast?.loading ? (
            <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-sky-600" /></div>
          ) : (riwayatBast?.items || []).length === 0 ? (
            <p className="text-center text-xs text-muted-foreground py-6">Belum ada BAST untuk pemegang ini.</p>
          ) : (
            <ul className="space-y-2">
              {riwayatBast.items.map((b) => {
                // Bukti dasar tetap terkunci setelah final. Dokumen pelengkap
                // masuk arsip terpisah, tidak mengganti PDF elektronik/scan dasar.
                const elektronikFinal = Boolean(b.ttd?.id && b.ttd.semua_selesai
                  && b.ttd.status === "selesai" && !b.tt_dicabut && !b.direvisi_oleh
                  && (!b.signature_request_id || b.signature_request_id === b.ttd.id));
                const buktiTerkunci = elektronikFinal || Boolean(b.portal_otomasi
                  && (b.portal_otomasi.ever_applied || b.bukti?.verifikasi_lengkap));
                const bolehUnggahBukti = !b.direvisi_oleh && !buktiTerkunci;
                return (
                <li key={b.id} className="rounded-xl border border-border p-4 text-sm" data-testid={`riwayat-bast-${b.id}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                      <p className="font-semibold text-foreground truncate">
                        {(riwayatBast.label_jenis || {})[b.jenis] || b.jenis}
                        {b.sppbmn && <span className="mt-1 block text-sm font-normal text-sky-700 dark:text-sky-300">
                          SPPBMN {b.sppbmn.nomor} · KPB {b.sppbmn.kpb.nama}
                        </span>}
                      </p>
                      <p className="font-mono text-[11px] text-muted-foreground break-all">
                        {b.nomor || "(tanpa nomor)"} · {String(b.tanggal || "").slice(0, 10)} · {(b.asset_ids || []).length} aset → {b.unit_kerja_penerima ? `${b.unit_kerja_penerima} (diwakili ${b.pihak_kedua?.nama})` : b.pihak_kedua?.nama}
                        {" "}<IkonKelompok kunciIkon={kelompokDari(b.pihak_kedua, null)} />
                      </p>
                      {elektronikFinal && (
                        <p className="text-xs text-emerald-600 dark:text-emerald-400" data-testid={`bast-bukti-elektronik-${b.id}`}>
                          Bukti elektronik lengkap — dokumen setelah e-meterai atau scan tambahan dapat diunggah sebagai dokumen akhir di bawah.
                        </p>
                      )}
                      {b.bukti?.file_id ? (
                        <p className={`text-xs ${b.portal_otomasi && !b.bukti.verifikasi_lengkap ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}`}>
                          {b.portal_otomasi ? (b.bukti.verifikasi_lengkap ? "✓ Kelengkapan bukti diverifikasi" : "Bukti diarsipkan — belum diverifikasi lengkap") : "Bukti dokumen lama terarsip"}
                          {` (${String(b.bukti.diunggah_pada || "").slice(0, 10)})`}
                        </p>
                      ) : elektronikFinal ? null : (
                        <p className="text-xs text-amber-600 dark:text-amber-400">
                          {b.direvisi_oleh ? "Dokumen lama telah digantikan — arsip tidak diubah."
                            : buktiTerkunci ? "BAST pernah diterapkan — bukti terkunci. Periksa status dokumen; perubahan isi melalui revisi resmi."
                              : "Scan bukti tanda tangan basah belum diunggah. Tidak diperlukan bila menggunakan TTD elektronik lengkap."}
                        </p>
                      )}
                      {!elektronikFinal && buktiTerkunci && b.bukti?.file_id && (
                        <p className="text-xs text-muted-foreground">Bukti final terkunci; perubahan isi melalui revisi resmi.</p>
                      )}
                      {(() => {
                        const r = ringkasTtdDokumen(b.ttd);
                        return r ? (
                          <p className={`mt-1 inline-flex items-center rounded-full px-2 py-0.5 text-xs font-bold ${kelasNada(r.nada)}`}
                            data-testid={`bast-status-ttd-${b.id}`}>{r.teks}</p>
                        ) : null;
                      })()}
                      {b.tt_dicabut && !b.bukti?.file_id ? (
                        <p className="text-xs font-semibold text-red-600 dark:text-red-400" data-testid={`bast-tt-dicabut-${b.id}`}>
                          ⚠ TTD elektronik dibatalkan — tanda tangan tidak berlaku
                        </p>
                      ) : null}
                      {b.revisi_ke ? (
                        <p className="text-xs text-cyan-700 dark:text-cyan-400" data-testid={`bast-revisi-ke-${b.id}`}>
                          Revisi ke-{b.revisi_ke} atas {b.revisi_dari_nomor || "BAST sebelumnya"}
                          {b.revisi_alasan ? ` — ${b.revisi_alasan}` : ""}
                        </p>
                      ) : null}
                      {b.direvisi_oleh ? (
                        <p className="text-xs font-semibold text-red-600 dark:text-red-400" data-testid={`bast-direvisi-${b.id}`}>
                          ⚠ Telah {b.direvisi_mode === "mencabut" ? "dicabut" : "direvisi"} — digantikan {b.direvisi_oleh_nomor || "BAST pengganti"}
                        </p>
                      ) : null}
                      <StatusOtomasiBast bast={b} onSinkronkan={["admin", "operator"].includes(user?.role) ? sinkronkanBast : null} sibuk={sinkronBast === b.id} />
                    </div>
                    {/* `flex-shrink-0` DIHAPUS (bug tombol meluber kanvas):
                        kontainer jadi menolak menyusut sehingga empat tombol
                        mendorong "Unggah Bukti TTD" keluar tepi dialog alih-alih
                        membungkus. `w-full` di layar sempit membuat tombol turun
                        rapi ke barisnya sendiri. */}
                    <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto sm:justify-end">
                      <Button size="sm" variant="outline" className="h-9 text-xs"
                        onClick={() => window.open(authMediaUrl(`${API}/bast/${b.id}/pdf?pratinjau=true`), "_blank", "noopener,noreferrer")}
                        data-testid={`bast-pratinjau-${b.id}`}>Pratinjau</Button>
                      <Button size="sm" variant="outline" className="h-9 text-xs"
                        onClick={() => downloadFileWithProgress(`${API}/bast/${b.id}/pdf`,
                          `BAST_${(b.pihak_kedua?.nama || "pengguna").replace(/\s/g, "_")}.pdf`,
                          { label: "BAST Serah Terima" }).catch(() => {})}
                        data-testid={`bast-unduh-${b.id}`}>Unduh</Button>
                      <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-9 text-xs"
                        onClick={() => bukaPilihanPdf(b.id)} data-testid={`bast-pilih-pdf-${b.id}`}>
                        <ListChecks aria-hidden="true" />Pilih isi PDF
                      </Button>
                      <Button size="sm" variant="outline" className="h-9 text-xs"
                        onClick={() => setFotoSt({ bast: b, mode: "per", asset_id: "" })}
                        data-testid={`bast-foto-st-${b.id}`}>Foto Serah Terima</Button>
                      {elektronikFinal && (
                        <Button size="sm" className="h-9 text-xs"
                          onClick={() => window.open(authMediaUrl(`${API}/ttd/permintaan/${b.ttd.id}/dokumen-ttd`), "_blank", "noopener,noreferrer")}
                          data-testid={`bast-lihat-ttd-${b.id}`}>Lihat dokumen ber-TTD</Button>
                      )}
                      {b.bukti?.file_id ? (
                        <Button size="sm" variant="outline" className="h-9 text-xs"
                          onClick={() => window.open(authMediaUrl(`${API}/bast/${b.id}/bukti`), "_blank", "noopener,noreferrer")}
                          data-testid={`bast-lihat-bukti-${b.id}`}>Lihat Bukti</Button>
                      ) : !bolehUnggahBukti ? null : (
                        <>
                          {b.ttd?.id ? (
                            <Button size="sm" variant="outline" className="h-9 text-xs"
                              onClick={() => setTautanTtdBast({
                                srId: b.ttd.id,
                                judul: b.ttd.judul || `BAST ${b.nomor || ""}`.trim(),
                              })}
                              data-testid={`bast-tautan-ttd-${b.id}`}>Tautan TTD</Button>
                          ) : null}
                          <Button size="sm" variant="outline" className="h-9 text-xs"
                            disabled={kirimTtdId === b.id}
                            onClick={() => setPilihKirimTtd(b)}
                            data-testid={`bast-kirim-ttd-${b.id}`}>
                            {kirimTtdId === b.id
                              ? "Mengirim…"
                              : (b.ttd?.id ? "Kirim ulang ke TTD" : "Kirim ke TTD")}
                          </Button>
                          <Button size="sm" className="h-9 text-xs"
                            onClick={() => setBuktiUntuk({ bast: b, file: null, lengkap: false, key: crypto.randomUUID(), sibuk: false })}
                            data-testid={`bast-unggah-bukti-${b.id}`}>Unggah Bukti TTD</Button>
                        </>
                      )}
                      {b.bukti?.file_id && b.portal_otomasi && bolehUnggahBukti && <Button size="sm" variant="outline" className="min-h-[44px] text-xs"
                        onClick={() => setBuktiUntuk({ bast: b, file: null, lengkap: false, key: crypto.randomUUID(), sibuk: false })}
                        data-testid={`bast-verifikasi-bukti-${b.id}`}>Lengkapi / verifikasi bukti</Button>}
                      {!b.direvisi_oleh && (
                        <Button size="sm" variant="outline"
                          className="h-9 text-xs text-amber-700 dark:text-amber-400 border-amber-500/40"
                          onClick={() => bukaRevisiBast(b)}
                          title="Terbitkan BAST pengganti (revisi/cabut) — arsip lama tetap utuh"
                          data-testid={`bast-revisi-${b.id}`}>Revisi</Button>
                      )}
                    </div>
                  </div>
                  <DokumenAkhirBast bast={b} editable={["admin", "operator"].includes(user?.role)} onUpdated={bukaRiwayatBast} />
                </li>
                );
              })}
            </ul>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Dialog FOTO SERAH TERIMA (lampiran BAST) ──
          Dua mode sesuai kondisi lapangan: tiap barang punya fotonya sendiri,
          atau satu foto perwakilan untuk seluruh barang. Foto per barang
          dicetak berdampingan dengan foto sampul aset; foto perwakilan
          dicetak sekali di akhir lampiran. */}
      <input ref={fotoStRef} type="file" accept=".jpg,.jpeg,.png,.webp" className="hidden"
        onChange={(e) => unggahFotoSerahTerima(e.target.files?.[0])}
        data-testid="bast-foto-st-input" />
      <Dialog open={!!fotoSt} onOpenChange={(o) => { if (!o) setFotoSt(null); }}>
        <DialogContent className="w-[calc(100%-1rem)] sm:w-[calc(100%-3rem)] max-w-3xl rounded-xl sm:p-7">
          <DialogHeader>
            <DialogTitle>Foto Serah Terima Barang</DialogTitle>
            <DialogDescription className="text-xs">
              Foto ini masuk ke <b>Lampiran Foto Bukti Serah Terima Barang</b> pada
              PDF BAST — berdampingan dengan foto sampul barangnya.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant={fotoSt?.mode === "per" ? "default" : "outline"}
              className="h-8 text-xs flex-1 min-w-[9rem]"
              onClick={() => setFotoSt((f) => ({ ...f, mode: "per" }))}
              data-testid="foto-st-mode-per">Per barang</Button>
            <Button size="sm" variant={fotoSt?.mode === "semua" ? "default" : "outline"}
              className="h-8 text-xs flex-1 min-w-[9rem]"
              onClick={() => setFotoSt((f) => ({ ...f, mode: "semua", asset_id: "" }))}
              data-testid="foto-st-mode-semua">Satu untuk semua</Button>
          </div>

          {fotoSt?.mode === "per" ? (
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">
                Pilih barang, lalu unggah fotonya. Barang tanpa foto tetap tampil
                di lampiran memakai foto sampulnya saja — kolomnya tidak dibiarkan
                kosong, aset berikutnya maju mengisinya.
              </p>
              <ul className="space-y-1 max-h-56 overflow-y-auto pr-1">
                {/* Sumber identitas barang = SNAPSHOT milik BAST itu sendiri
                    (`b.aset`), bukan `detail.rows` yang hanya berisi aset yang
                    dipegang SAAT INI — untuk BAST pengembalian/mutasi, asetnya
                    sudah tak dipegang lagi sehingga daftarnya akan menampilkan
                    UUID mentah. `detail.rows` tetap jadi cadangan. */}
                {(fotoSt?.bast?.asset_ids || []).map((aid) => {
                  const a = (fotoSt?.bast?.aset || []).find((x) => x.id === aid)
                    || (detail?.rows || []).find((x) => x.id === aid) || {};
                  const sudah = (fotoSt?.bast?.foto_serah_terima || {})[aid];
                  const dipilih = fotoSt?.asset_id === aid;
                  return (
                    <li key={aid}>
                      <button type="button"
                        onClick={() => setFotoSt((f) => ({ ...f, asset_id: aid }))}
                        className={`w-full text-left rounded-lg border p-2 text-xs transition-colors ${dipilih ? "border-sky-500 bg-sky-500/10" : "border-border hover:bg-muted"}`}
                        data-testid={`foto-st-aset-${aid}`}>
                        <span className="block font-semibold text-foreground truncate">
                          {a.asset_name || aid}
                        </span>
                        <span className="block font-mono text-xs text-muted-foreground truncate">
                          {a.asset_code || "-"} · NUP {a.NUP ?? "-"}
                        </span>
                        {sudah ? (
                          <span className="text-xs text-emerald-600 dark:text-emerald-400">✓ sudah ada foto</span>
                        ) : null}
                      </button>
                      {sudah ? (
                        <div className="flex flex-wrap gap-1 pl-2 pt-0.5">
                          <button type="button" className="text-xs underline text-sky-600 dark:text-sky-400"
                            onClick={() => window.open(authMediaUrl(
                              `${API}/bast/${fotoSt.bast.id}/foto-serah-terima/${sudah}`), "_blank")}
                            data-testid={`foto-st-lihat-${aid}`}>Lihat</button>
                          <button type="button" className="text-xs underline text-red-600 dark:text-red-400"
                            onClick={() => hapusFotoSerahTerima(aid, false)}
                            data-testid={`foto-st-hapus-${aid}`}>Hapus</button>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">
                Satu foto mewakili <b>seluruh barang</b> dalam BAST ini. Di lampiran,
                foto ini dicetak sekali di bagian akhir — tidak diulang pada tiap barang.
              </p>
              {fotoSt?.bast?.foto_serah_terima_bersama ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2">
                  <span className="text-xs text-emerald-600 dark:text-emerald-400">
                    ✓ sudah ada foto perwakilan
                  </span>
                  <button type="button" className="text-xs underline text-sky-600 dark:text-sky-400"
                    onClick={() => window.open(authMediaUrl(
                      `${API}/bast/${fotoSt.bast.id}/foto-serah-terima/${fotoSt.bast.foto_serah_terima_bersama}`), "_blank")}
                    data-testid="foto-st-lihat-bersama">Lihat</button>
                  <button type="button" className="text-xs underline text-red-600 dark:text-red-400"
                    onClick={() => hapusFotoSerahTerima("", true)}
                    data-testid="foto-st-hapus-bersama">Hapus</button>
                </div>
              ) : null}
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" size="sm" className="h-8 text-xs"
              onClick={() => setFotoSt(null)}>Batal</Button>
            <Button size="sm" className="h-8 text-xs"
              disabled={fotoStSibuk || (fotoSt?.mode === "per" && !fotoSt?.asset_id)}
              onClick={() => fotoStRef.current?.click()}
              data-testid="foto-st-pilih-berkas">
              {fotoStSibuk ? "Mengunggah…" : "Pilih Foto…"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {tautanTtdBast && (
        <TautanTtdDialog srId={tautanTtdBast.srId} judul={tautanTtdBast.judul}
          onTutup={() => setTautanTtdBast(null)}
          onBerubah={bukaRiwayatBast} />
      )}

      {/* ── Dialog hasil "Kirim ke TTD": tautan e-sign per penanda tangan ── */}
      <Dialog open={!!ttdHasil} onOpenChange={(o) => { if (!o) setTtdHasil(null); }}>
        <DialogContent className="w-[calc(100%-1rem)] sm:w-[calc(100%-3rem)] max-w-2xl rounded-xl sm:p-7">
          <DialogHeader>
            <DialogTitle className="break-words">Tautan Tanda Tangan Elektronik</DialogTitle>
            <DialogDescription className="break-words">
              {ttdHasil?.judul} — bagikan tiap tautan ke penanda tangannya (berlaku 14 hari, sekali pakai).
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {(ttdHasil?.links || []).map((l, i) => (
              <div key={i} className="rounded-xl border border-border p-4 text-sm space-y-1" data-testid={`ttd-link-${i}`}>
                <p className="font-semibold truncate">{l.nama}</p>
                <p className="text-xs text-muted-foreground break-all">{l.link}</p>
                <div className="flex gap-1.5">
                  <Button size="sm" variant="outline" className="h-9 text-xs"
                    onClick={() => { navigator.clipboard?.writeText(l.link); toast.success("Tautan disalin"); }}>Salin</Button>
                  <Button size="sm" variant="outline" className="h-9 text-xs"
                    onClick={() => bagikanWa(l.nama, ttdHasil?.judul, l.link, ttdHasil?.ringkas)}>WhatsApp</Button>
                  <Button size="sm" variant="outline" className="h-9 text-xs"
                    onClick={() => bagikanEmail(l.nama, ttdHasil?.judul, l.link, ttdHasil?.ringkas)}>Email</Button>
                </div>
              </div>
            ))}
            <p className="text-xs text-muted-foreground">
              Kelola lebih lanjut (terbitkan ulang tautan, unduh Lembar Pengesahan, pantau status) di menu <b>Tanda Tangan Elektronik</b>.
            </p>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Dialog Buat BAST (multi-aset, per jenis) ── */}
      <Dialog open={!!formBast} onOpenChange={(o) => { if (!o) setFormBast(null); }}>
        <DialogContent className="w-[calc(100%-1rem)] sm:w-[calc(100%-3rem)] max-w-4xl rounded-xl sm:p-7">
          <DialogHeader>
            <DialogTitle>
              {formBast?.revisi ? "Revisi BAST" : "Buat BAST"} — {detail?.pemegang?.nama}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {formBast?.revisi
                ? "Revisi memakai nomor baru. Pergantian berlaku setelah dokumen pengganti sah."
                : "Pilih penerima, barang, dan lampiran."}
            </DialogDescription>
          </DialogHeader>
          {formBast?.revisi && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-2" data-testid="bast-revisi-banner">
              <p className="text-xs text-amber-800 dark:text-amber-300">
                Menggantikan <span className="font-mono break-all">{formBast.revisi.dari_nomor}</span>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <select value={formBast.revisi.mode}
                  onChange={(e) => setFormBast((f) => ({ ...f, revisi: { ...f.revisi, mode: e.target.value } }))}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                  data-testid="bast-revisi-mode">
                  <option value="mengubah">Mengubah (koreksi isi — serah terima tetap terjadi)</option>
                  <option value="mencabut">Mencabut (serah terimanya dibatalkan)</option>
                </select>
              </div>
              <Input value={formBast.revisi.alasan}
                onChange={(e) => setFormBast((f) => ({ ...f, revisi: { ...f.revisi, alasan: e.target.value } }))}
                placeholder="Alasan revisi * (cth. salah ketik NIP penerima)"
                className="h-8 text-xs" data-testid="bast-revisi-alasan" />
            </div>
          )}
          {formBast && (
            <div className="space-y-5 text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-medium block mb-1">Jenis Serah Terima</label>
                  <select value={formBast.jenis} onChange={(e) => gantiJenisBast(e.target.value)}
                    className="w-full h-10 rounded-md border border-input bg-background px-2 text-sm" data-testid="bast-jenis">
                    {jenisBast.map((j) => <option key={j.kode} value={j.kode}>{j.uraian}</option>)}
                  </select>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {{
                      penggunaan_melekat: "Barang melekat ke satu pegawai (laptop/HP dinas) — pemakaian sehari-hari.",
                      mutasi_pengguna: "Alih pemegang lama → baru; berlaku setelah BAST sah dan lengkap, KPB ikut tanda tangan Mengetahui.",
                      operasional_unit: "Barang dipakai bersama pada unit/tempat/tugas; bisa menambah penanggung jawab per unit.",
                      penggunaan_sementara: "Pinjam pakai internal ber-jangka waktu — wajib tanggal dari & sampai; barang tetap tercatat di satker.",
                      pengembalian: "Barang dikembalikan ke satker; penugasan ditutup setelah BAST sah dan lengkap.",
                      lainnya: "Jenis bebas — judul BAST diketik sendiri.",
                    }[formBast.jenis] || ""}
                  </p>
                </div>
                <div>
                  <label className="text-xs font-medium block mb-1">Tanggal BAST</label>
                  <Input type="date" value={formBast.tanggal} data-testid="bast-tanggal"
                    onChange={(e) => setFormBast((f) => ({ ...f, tanggal: e.target.value,
                      penyerah: { id: "", nama: "", nip: "", jabatan: "" } }))} />
                </div>
              </div>
              <div>
                <label className="text-xs font-medium block mb-1">Nomor (opsional — dari Booking Nomor)</label>
                <Input value={formBast.nomor} onChange={(e) => setFormBast((f) => ({ ...f, nomor: e.target.value }))} className="font-mono" placeholder={formBast.booking_otomatis ? "otomatis dari Persuratan" : "kosong = titik-titik utk diisi"} disabled={formBast.booking_otomatis} data-testid="bast-nomor" />
                <label className="flex items-center gap-2 text-xs mt-1 cursor-pointer">
                  <input type="checkbox" checked={formBast.booking_otomatis} className="w-3.5 h-3.5" data-testid="bast-booking-otomatis"
                    onChange={(e) => setFormBast((f) => ({ ...f, booking_otomatis: e.target.checked, nomor: e.target.checked ? "" : f.nomor }))} />
                  Pesan nomor otomatis dari Persuratan
                </label>
                {/* Parameter SAMA dengan jalur booking backend (bast.py):
                    modul penggunaan + Berita Acara + tanggal BAST. */}
                <PerkiraanNomor aktif={formBast.booking_otomatis} modul="penggunaan"
                  jenisNaskah="Berita Acara" tanggal={formBast.tanggal}
                  klasifikasi={formBast.kode_klasifikasi}
                  onKlasifikasi={(v) => setFormBast((f) => ({ ...f, kode_klasifikasi: v }))}
                  testId="bast-perkiraan-nomor" />
              </div>
              {formBast.jenis === "mutasi_pengguna" && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-2">
                  <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">Pemegang lama (PIHAK KESATU) — menyerahkan</p>
                  <div className="flex min-w-0 items-start gap-2"><div className="min-w-0 flex-1"><PilihPegawaiBast daftar={pegawaiList || []} value={formBast.pihak_pertama.pegawai_id}
                    pihak={formBast.pihak_pertama} label="Pegawai pemegang lama" testId="bast-lama-pegawai" onPilih={p => setFormBast(f => ({ ...f, pihak_pertama: pihakDariPegawai(p) }))} /></div><button type="button" title="Tap kartu pegawai (e-KTP/NFC)" aria-label="Pilih pemegang lama dari kartu pegawai" onClick={() => setKartuTapUntuk("pihak_pertama")} className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg border border-input bg-card hover:bg-accent" data-testid="bast-lama-tap-kartu"><IdCard className="h-4 w-4 text-blue-600" /></button></div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {!formBast.pihak_pertama.pegawai_id && <Input value={formBast.pihak_pertama.nama}
                      placeholder="Nama pemegang lama *" data-testid="bast-lama-nama"
                      className="min-w-0 sm:col-span-2"
                      onChange={(e) => {
                        const v = e.target.value;
                        setFormBast((f) => ({ ...f, pihak_pertama: {
                          ...f.pihak_pertama, nama: v, pegawai_id: "", nip: "", jabatan: "", alamat: "" } }));
                      }} />}
                    <Input value={formBast.pihak_pertama.nip} readOnly={!!formBast.pihak_pertama.pegawai_id} placeholder="NIP/NIK" className="font-mono"
                      onChange={(e) => setFormBast((f) => ({ ...f, pihak_pertama: { ...f.pihak_pertama, nip: e.target.value, pegawai_id: "" } }))} />
                    <Input value={formBast.pihak_pertama.jabatan} placeholder="Jabatan" className="sm:col-span-2"
                      onChange={(e) => setFormBast((f) => ({ ...f, pihak_pertama: { ...f.pihak_pertama, jabatan: e.target.value } }))} />
                    <Input value={formBast.pihak_pertama.alamat} placeholder="Alamat/lokasi pihak kesatu (boleh diisi manual)"
                      className="sm:col-span-2" data-testid="bast-lama-alamat"
                      onChange={(e) => setFormBast((f) => ({ ...f, pihak_pertama: { ...f.pihak_pertama, alamat: e.target.value } }))} />
                  </div>
                  <p className="text-xs text-amber-700/80 dark:text-amber-300/80">Isian Penerima di bawah = pemegang BARU; KPB ikut menandatangani sebagai Mengetahui.</p>
                </div>
              )}
              {["penggunaan_melekat", "operasional_unit"].includes(formBast.jenis) && (
                <fieldset className="rounded-lg border border-border p-3 space-y-2">
                  <legend className="px-1 text-xs font-medium">Kapasitas penerima</legend>
                  <div className="flex flex-wrap gap-x-5 gap-y-1">
                    {[["perorangan", "Perorangan"], ["unit_kerja", "Mewakili unit kerja"]].map(([nilai, label]) => (
                      <label key={nilai} className="inline-flex min-h-9 items-center gap-2 cursor-pointer">
                        <input type="radio" name="kapasitas-penerima" value={nilai}
                          checked={formBast.kapasitas_penerima === nilai}
                          onChange={() => setFormBast(f => ({
                            ...f, kapasitas_penerima: nilai,
                            jenis: nilai === "unit_kerja" ? "operasional_unit" : f.jenis,
                            surat_pernyataan: nilai === "unit_kerja", unit_kerja_penerima: "",
                            pj_tambahan: nilai === "unit_kerja"
                              ? f.pj_tambahan.map(p => ({ ...p, peran_unit: "operasional" })) : [],
                            pihak_kedua: pihakDariPegawai(null),
                          }))} />
                        {label}
                      </label>
                    ))}
                  </div>
                  {wakilUnit && <>
                    <label htmlFor="unit-bast" className="block text-xs font-medium">Unit kerja penerima *</label>
                    <Input id="unit-bast" maxLength={160} value={formBast.unit_kerja_penerima}
                      placeholder="Contoh: Direktorat Pengembangan Ekosistem Digital"
                      onChange={e => setFormBast(f => ({ ...f, unit_kerja_penerima: e.target.value }))} />
                    <p className="text-xs text-muted-foreground">
                      BAST menggunakan jenis Operasional Unit. Jika wakil unit juga KPB, pilih petugas penyerah lain.
                      Dalam hal itu, wakil unit hanya menandatangani sebagai penerima tanpa kolom Mengetahui KPB.
                      Jika SPPBMN kolektif disertakan, KPB menandatanganinya secara terpisah.
                    </p>
                  </>}
                </fieldset>
              )}
              <p className="rounded-lg border border-sky-500/30 bg-sky-500/5 p-3 text-xs" data-testid="bast-penerapan-final">{wakilUnit
                ? "Setelah dokumen sah, barang tanpa PJ operasional dicatat atas nama unit. Akses pribadi sebelumnya berakhir. Wakil dan koordinator tidak otomatis mendapat akses pribadi di BMN Saya."
                : "Pemegang dan BMN Saya diperbarui otomatis hanya setelah dokumen sah dan lengkap. Menyimpan draf tidak memindahkan atau mengosongkan pengguna. Tidak perlu memasukkan barang atau menerima ulang BAST sah di portal; nilai/pembukuan tidak diubah oleh otomasi penugasan ini."}</p>
              {formBast.jenis === "penggunaan_sementara" && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div><label className="text-xs font-medium block mb-1">Jangka: dari *</label>
                    <Input type="date" value={formBast.jangka_dari} onChange={(e) => setFormBast((f) => ({ ...f, jangka_dari: e.target.value }))} /></div>
                  <div><label className="text-xs font-medium block mb-1">sampai *</label>
                    <Input type="date" value={formBast.jangka_sampai} onChange={(e) => setFormBast((f) => ({ ...f, jangka_sampai: e.target.value }))} /></div>
                </div>
              )}
              {formBast.jenis !== "mutasi_pengguna" && (
                <div>
                  <label className="text-xs font-medium block mb-1">
                    {formBast.jenis === "pengembalian"
                      ? "Yang menerima (PIHAK KESATU — wakil satker)"
                      : "Yang menyerahkan (PIHAK KESATU)"} — dari Referensi Pejabat
                  </label>
                  <select value={formBast.penyerah.id} data-testid="bast-penyerah"
                    className="w-full h-10 rounded-md border border-input bg-background px-2 text-sm"
                    onChange={(e) => pilihPenyerah(e.target.value)}>
                    <option value="">KPB aktif (otomatis)</option>
                    {pejabatPenyerah.map((p) => (
                      <option key={p.id} value={p.id}>{p.nama}{p.jabatan ? ` — ${p.jabatan}` : ""}</option>
                    ))}
                  </select>
                  <Lipatan judul="Peran apa saja yang boleh menyerahkan?" className="mt-0.5">
                    KPB, Petugas Penatausahaan, atau Pengelola BMN Satker a.n. KPB yang menjabat pada tanggal BAST.
                    {pejabatPenyerah.length === 0
                      ? " Tambahkan di halaman Referensi Pejabat dengan salah satu peran itu."
                      : ""}
                  </Lipatan>
                  <div className="mt-2">
                    <label className="text-xs font-medium block mb-1">Alamat pihak kesatu</label>
                    <Input value={formBast.alamat_pihak1}
                      placeholder="kosong = alamat kantor satker (pengaturan kop)"
                      data-testid="bast-alamat-pihak1"
                      onChange={(e) => setFormBast((f) => ({ ...f, alamat_pihak1: e.target.value }))} />
                  </div>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div><label className="text-xs font-medium block mb-1">{wakilUnit ? "Wakil unit" : "Penerima"} (PIHAK KEDUA) *</label>
                  {wakilUnit && kpbBast?.nip && !wakilKpb && (
                    <button className="mb-1 min-h-9 text-xs text-primary underline" type="button"
                      onClick={() => setFormBast(f => ({ ...f,
                        pihak_kedua: pihakDariPegawai((pegawaiList || []).find(p => p.nip === kpbBast.nip)
                          || { ...kpbBast, id: "" }) }))}>
                      Pilih {kpbBast.nama} (KPB) sebagai wakil unit
                    </button>
                  )}
                  {wakilKpb && <p role="status" className="mb-2 text-xs text-sky-700 dark:text-sky-300">
                    {formBast.penyerah.nip && formBast.penyerah.nip !== kpbBast.nip
                      ? "KPB menandatangani BAST sekali sebagai wakil unit."
                      : "KPB menjadi wakil unit. Pilih petugas lain sebagai penyerah di atas."}
                  </p>}
                  <div className="flex min-w-0 items-start gap-2"><div className="min-w-0 flex-1"><PilihPegawaiBast daftar={pegawaiList || []} value={formBast.pihak_kedua.pegawai_id}
                    key={formBast.kapasitas_penerima} internalSaja={wakilUnit} pihak={formBast.pihak_kedua} label="Pegawai pihak kedua" testId="bast-penerima-pegawai"
                    onPilih={p => setFormBast(f => ({ ...f, pihak_kedua: pihakDariPegawai(p),
                      unit_kerja_penerima: f.unit_kerja_penerima || (wakilUnit ? p?.unit_kerja || "" : "") }))} /></div>
                    <button type="button" title="Tap kartu pegawai (e-KTP/NFC)" aria-label="Pilih pihak kedua dari kartu pegawai" onClick={() => setKartuTapUntuk("pihak_kedua")} className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg border border-input bg-card hover:bg-accent" data-testid="bast-penerima-tap-kartu"><IdCard className="h-4 w-4 text-blue-600" /></button></div>
                  {calonPenerima && (
                    <div className="my-2 rounded-lg bg-amber-500/10 p-3 text-sm" data-testid="bast-saran-master">
                      <p>NIP/NIK ini terdaftar atas nama <b>{calonPenerima.nama}</b>. Periksa sebelum menautkan.</p>
                      <Button type="button" size="sm" variant="outline" className="mt-2"
                        onClick={() => setFormBast(f => ({ ...f, pihak_kedua: pihakDariPegawai(calonPenerima) }))}>
                        Gunakan identitas Master Pegawai
                      </Button>
                    </div>
                  )}
                  {!formBast.pihak_kedua.pegawai_id && <Input value={formBast.pihak_kedua.nama}
                    placeholder={wakilUnit ? "Nama wakil sesuai identitas satker" : "Nama pihak di luar master / identitas dokumen"}
                    className="flex-1 min-w-0"
                    onChange={(e) => {
                      const v = e.target.value;
                      setFormBast((f) => ({ ...f, pihak_kedua: { ...f.pihak_kedua, nama: v, pegawai_id: "", nip: "", jabatan: "", alamat: "" } }));
                    }} data-testid="bast-penerima" />}
                  </div>
                <div><label className="text-xs font-medium block mb-1">NIP/NIK</label>
                  <Input value={formBast.pihak_kedua.nip} readOnly={!!formBast.pihak_kedua.pegawai_id} data-testid="bast-penerima-nip" onChange={(e) => setFormBast((f) => ({ ...f, pihak_kedua: { ...f.pihak_kedua, nip: e.target.value, pegawai_id: "" } }))} className="font-mono" /></div>
                <div><label className="text-xs font-medium block mb-1">Jabatan</label>
                  <Input aria-label="Jabatan penerima" value={formBast.pihak_kedua.jabatan} onChange={(e) => setFormBast((f) => ({ ...f, pihak_kedua: { ...f.pihak_kedua, jabatan: e.target.value } }))} /></div>
                <div><label className="text-xs font-medium block mb-1">Alamat/Unit</label>
                  <Input value={formBast.pihak_kedua.alamat} onChange={(e) => setFormBast((f) => ({ ...f, pihak_kedua: { ...f.pihak_kedua, alamat: e.target.value } }))} /></div>
              </div>
              {formBast.jenis === "pengembalian_almarhum" && (
                <div className="space-y-2 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/30 p-2.5">
                  <p className="text-xs text-amber-800 dark:text-amber-200">
                    <b>Dasar berita acara.</b> Yang menyerahkan adalah <b>ahli waris / atasan
                    langsung</b> (isi di PIHAK KEDUA di atas), bukan almarhum. BAST lama atas
                    nama almarhum <b>tetap sah</b> dan tidak dibatalkan.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div><label className="text-xs font-medium block mb-1">Nama Almarhum *</label>
                      <Input value={formBast.almarhum.nama} data-testid="bast-almarhum-nama"
                        onChange={(e) => setFormBast((f) => ({ ...f, almarhum: { ...f.almarhum, nama: e.target.value } }))} /></div>
                    <div><label className="text-xs font-medium block mb-1">NIP Almarhum</label>
                      <Input value={formBast.almarhum.nip} className="font-mono"
                        onChange={(e) => setFormBast((f) => ({ ...f, almarhum: { ...f.almarhum, nip: e.target.value } }))} /></div>
                    <div><label className="text-xs font-medium block mb-1">Tanggal Meninggal *</label>
                      <Input type="date" value={formBast.almarhum.tanggal_meninggal} data-testid="bast-almarhum-tanggal"
                        onChange={(e) => setFormBast((f) => ({ ...f, almarhum: { ...f.almarhum, tanggal_meninggal: e.target.value } }))} /></div>
                    <div><label className="text-xs font-medium block mb-1">Nomor Akta Kematian</label>
                      <Input value={formBast.almarhum.nomor_akta_kematian}
                        onChange={(e) => setFormBast((f) => ({ ...f, almarhum: { ...f.almarhum, nomor_akta_kematian: e.target.value } }))} /></div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium block">Saksi (wajib minimal 2 — pemegang berhalangan tetap)</label>
                    {(formBast.saksi || []).map((sk, i) => (
                      <div key={i} className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-1.5">
                        <Input value={sk.nama} placeholder={`Nama saksi ${i + 1}`} data-testid={`bast-saksi-nama-${i}`}
                          onChange={(e) => setFormBast((f) => ({ ...f, saksi: f.saksi.map((x, j) => j === i ? { ...x, nama: e.target.value } : x) }))} />
                        <Input value={sk.jabatan} placeholder="Jabatan"
                          onChange={(e) => setFormBast((f) => ({ ...f, saksi: f.saksi.map((x, j) => j === i ? { ...x, jabatan: e.target.value } : x) }))} />
                        <button type="button" className="px-2 rounded border border-border text-muted-foreground hover:bg-muted min-w-0 min-h-0"
                          aria-label={`Hapus saksi ${i + 1}`}
                          onClick={() => setFormBast((f) => ({ ...f, saksi: f.saksi.filter((_, j) => j !== i) }))}><X className="w-3.5 h-3.5" /></button>
                      </div>
                    ))}
                    <button type="button" className="text-xs font-semibold text-sky-600 dark:text-sky-400 min-w-0 min-h-0"
                      onClick={() => setFormBast((f) => ({ ...f, saksi: [...(f.saksi || []), { nama: "", jabatan: "", nip: "" }] }))}>
                      + Tambah saksi
                    </button>
                  </div>
                </div>
              )}
              {formBast.jenis === "operasional_unit" && (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium block">{wakilUnit ? "Koordinator dan PJ operasional" : "Penanggung jawab tambahan per unit/tempat/tugas (opsional)"}</label>
                  {wakilUnit && <p className="text-xs text-muted-foreground">
                    Setiap NUP dapat memiliki satu PJ operasional. Koordinator dapat memantau NUP yang sama.
                    Pilih pegawai aktif yang berbeda dari KPB, penyerah, wakil unit, dan petugas lain.
                    {formBast.aset.size - asetTerpakai(formBast.pj_tambahan).size > 0 &&
                      <b> {formBast.aset.size - asetTerpakai(formBast.pj_tambahan).size} dari {formBast.aset.size} barang tetap atas nama unit.</b>}
                  </p>}
                  {formBast.pj_tambahan.map((pj, i) => {
                    const ubah = (k, v) => setFormBast((f) => ({ ...f, pj_tambahan: f.pj_tambahan.map((x, j) => j === i ? { ...x, [k]: v, ...(["nama", "nip"].includes(k) ? { pegawai_id: "" } : {}) } : x) }));
                    const koordinasi = wakilUnit && pj.peran_unit === "koordinator";
                    const semua = koordinasi && pj.cakupan_semua;
                    const gantiCakupan = (peran, seluruh) => setFormBast(f => ({
                      ...f, pj_tambahan: f.pj_tambahan.map((x, j) => i === j
                        ? { ...x, peran_unit: peran, cakupan_semua: seluruh, asset_ids: [] } : x),
                    }));
                    const melekat = (pj.asset_ids || [])
                      .map((id) => (formBast.aset_rows || []).find((a) => a.id === id))
                      .filter(Boolean);
                    const tersedia = asetTersedia(formBast.aset_rows, formBast.aset, formBast.pj_tambahan, i)
                      .filter(a => !(pj.asset_ids || []).includes(a.id));
                    return (
                      <div key={i} className="rounded-lg border border-border p-2 space-y-1.5"
                        data-testid={`bast-pj-${i}`}>
                        {wakilUnit && <div className="flex flex-wrap items-center gap-2 mb-2">
                          <select aria-label={`Peran petugas ${i + 1}`} className="rounded-md border border-input bg-background p-2"
                            value={pj.peran_unit || "operasional"} onChange={e => gantiCakupan(e.target.value, e.target.value === "koordinator")}>
                            <option value="operasional">PJ operasional</option>
                            <option value="koordinator">Koordinator penggunaan BMN</option>
                          </select>
                          {koordinasi && <select aria-label={`Cakupan koordinasi ${i + 1}`} className="rounded-md border border-input bg-background p-2"
                            value={semua ? "semua" : "pilihan"} onChange={e => gantiCakupan("koordinator", e.target.value === "semua")}>
                            <option value="semua">Seluruh barang BAST ({formBast.aset.size})</option>
                            <option value="pilihan">Pilih NUP tertentu</option>
                          </select>}
                        </div>}
                        <PilihPegawaiBast internalSaja={wakilUnit} daftar={pegawaiList || []} value={pj.pegawai_id} pihak={pj} label={`Pegawai penanggung jawab ${i + 1}`}
                          testId={`bast-pj-pegawai-${i}`} onPilih={p => setFormBast(f => ({ ...f, pj_tambahan: f.pj_tambahan.map((x, j) => j === i ? { ...x, ...dariPegawai(p) } : x) }))} />
                        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_44px] gap-2">
                          {!pj.pegawai_id && <Input value={pj.nama} placeholder={wakilUnit ? "Nama sesuai Master Pegawai" : "Nama pihak di luar Master Pegawai"} className="col-span-2 min-w-0"
                            data-testid={`bast-pj-nama-${i}`}
                            onChange={(e) => {
                              const v = e.target.value;
                              setFormBast((f) => ({ ...f, pj_tambahan: f.pj_tambahan.map(
                                (x, j) => (j === i
                                  ? { ...x, nama: v, nip: "", pegawai_id: "", unit_eselon: "" }
                                  : x)) }));
                            }} />}
                          <Input value={pj.nip || ""} readOnly={!!pj.pegawai_id} placeholder="NIP/NIK" className="min-w-0 font-mono"
                            data-testid={`bast-pj-nip-${i}`}
                            onChange={(e) => ubah("nip", e.target.value)} />
                          <button type="button" className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded text-red-500 hover:bg-red-500/10" aria-label={`Hapus penanggung jawab ${i + 1}`}
                            data-testid={`bast-pj-hapus-${i}`}
                            onClick={() => setFormBast((f) => ({ ...f, pj_tambahan: f.pj_tambahan.filter((_, j) => j !== i) }))}><X className="w-3.5 h-3.5" /></button>
                        </div>
                        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                          <Input value={pj.unit_tempat_tugas} placeholder="Unit/tempat/tugas"
                            data-testid={`bast-pj-unit-${i}`}
                            onChange={(e) => ubah("unit_tempat_tugas", e.target.value)} />
                          <Input value={pj.unit_eselon || ""} placeholder="Eselon terakhir tempat bekerja"
                            data-testid={`bast-pj-eselon-${i}`}
                            onChange={(e) => ubah("unit_eselon", e.target.value)} />
                        </div>
                        {/* Cakupan koordinator dapat mencakup NUP yang sudah memiliki PJ operasional. */}
                        {!semua && <div className="flex flex-wrap items-center gap-1">
                          <span className="text-xs text-muted-foreground">{koordinasi ? "NUP yang dikoordinasikan" : "BMN yang melekat"}</span>
                          {melekat.map((a) => (
                            <span key={a.id} className="inline-flex max-w-full min-w-0 items-center gap-1 text-xs font-mono pl-2 rounded border border-border bg-muted/50"
                              data-testid={`bast-pj-${i}-aset-${a.id}`}>
                              <span className="min-w-0 break-words">{labelAset(a)}</span>
                              <button type="button" aria-label={`Lepas ${a.asset_name || a.id}`}
                                className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center text-red-500"
                                onClick={() => ubah("asset_ids", (pj.asset_ids || []).filter((x) => x !== a.id))}>
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          ))}
                          {melekat.length === 0 && (
                            <span className="text-xs text-muted-foreground">— belum ada</span>
                          )}
                          {tersedia.length > 0 && <PilihanRingkas value="" testId={`bast-pj-pilih-aset-${i}`} label={`Barang untuk penanggung jawab ${i + 1}`} placeholder={wakilUnit ? "+ Pilih kode barang dan NUP" : "+ Pilih BMN yang melekat"} clearable={false} className="w-full"
                            options={tersedia.map(a => ({ value: a.id, label: a.asset_name || "Aset", description: [a.asset_code, `NUP ${a.NUP ?? "—"}`].filter(Boolean).join(" · ") }))}
                            onChange={id => { if (id) ubah("asset_ids", [...(pj.asset_ids || []), id]); }} />}
                          {wakilUnit && tersedia.length > 1 && <button type="button" className="text-xs underline min-h-9"
                            onClick={() => ubah("asset_ids", [...pj.asset_ids, ...tersedia.map(a => a.id)])}>
                            Pilih semua NUP tersedia ({tersedia.length})
                          </button>}
                        </div>}
                      </div>
                    );
                  })}
                  <Button size="sm" variant="outline" className="h-9 text-xs"
                    data-testid="bast-pj-tambah"
                    onClick={() => setFormBast((f) => ({ ...f, pj_tambahan: [...f.pj_tambahan, wakilUnit ? { ...pjKosong(), peran_unit: "operasional" } : pjKosong()] }))}>
                    <Plus className="w-3 h-3 mr-1" />Tambah penanggung jawab
                  </Button>
                </div>
              )}
              <div>
                <label className="text-xs font-medium block mb-1">Aset yang diserahterimakan ({formBast.aset.size} dipilih)</label>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg divide-y divide-border/60">
                  {(formBast.aset_rows || []).map((a) => (
                    <label key={a.id} className="flex items-center gap-3 px-3 py-2.5 text-sm cursor-pointer hover:bg-muted">
                      <input type="checkbox" checked={formBast.aset.has(a.id)} className="w-3.5 h-3.5"
                        onChange={(e) => setFormBast((f) => {
                          const s = new Set(f.aset);
                          if (e.target.checked) s.add(a.id); else s.delete(a.id);
                          // Aset yang dicabut harus ikut lepas dari penanggung
                          // jawabnya — kalau tidak, payload membawa aset di luar
                          // daftar dan server menolaknya dengan pesan yang
                          // menunjuk tempat yang salah.
                          return { ...f, aset: s, pj_tambahan: selaraskanAset(f.pj_tambahan, s) };
                        })} />
                      <span className="font-mono">{a.asset_code}·{a.NUP}</span>
                      <span className="truncate flex-1">{a.asset_name}</span>
                    </label>
                  ))}
                </div>
              </div>
              <LampiranBast wakilUnit={wakilUnit} sptjUnit={sptjUnit} isTersedia={bolehSppbmn} isOperasional={formBast.jenis === "operasional_unit"}
                isSppbmn={bolehSppbmn && formBast.sertakan_sppbmn} isFoto={formBast.sertakan_foto}
                isSurat={formBast.surat_pernyataan} isNilai={formBast.tampilkan_nilai}
                nomor={formBast.nomor_sppbmn} dasar={formBast.dasar_sppbmn} tujuan={formBast.tujuan_sppbmn}
                onChange={(key, nilai) => setFormBast((f) => ({ ...f, [key]: nilai }))} />
              {wakilUnit && <p className="rounded-lg bg-muted p-3 text-xs" data-testid="ringkasan-unit">
                <b>1 BAST</b> · {bolehSppbmn && formBast.sertakan_sppbmn ? 1 : 0} SPPBMN kolektif · {sptjUnit && formBast.surat_pernyataan ? formBast.pj_tambahan.length : 0} SPTJ.
                {sptjUnit && formBast.surat_pernyataan && " Setiap petugas menandatangani surat sesuai cakupan NUP miliknya."}
              </p>}
              <div>
                <label className="text-xs font-medium block mb-1">Pasal/ketentuan tambahan (opsional)</label>
                <Textarea value={formBast.keterangan} rows={3} data-testid="bast-keterangan"
                  placeholder={wakilUnit ? "Contoh: Dasar penempatan BMN sesuai surat tugas nomor …"
                    : "Satu baris = satu butir ketentuan. Contoh: Pemeliharaan rutin menjadi tanggung jawab PIHAK KEDUA."}
                  onChange={(e) => setFormBast((f) => ({ ...f, keterangan: e.target.value }))} />
                <p className="text-xs text-muted-foreground mt-0.5">Tiap baris menjadi satu butir pada pasal "Ketentuan Tambahan".</p>
              </div>
              <div className="flex flex-wrap justify-end gap-2 pt-1">
                <Button variant="outline" onClick={() => setFormBast(null)}>Batal</Button>
                <Button onClick={kirimBast} disabled={formBast.saving} data-testid="bast-simpan">
                  {formBast.saving ? <Loader2 className="w-4 h-4 animate-spin mr-1.5" /> : null}Simpan &amp; Unduh PDF
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!detail} onOpenChange={(o) => { if (!o) setDetail(null); }}>
        <DialogContent className="w-[calc(100%-1rem)] sm:w-[calc(100%-3rem)] max-w-4xl rounded-xl sm:p-7">
          <DialogHeader>
            <DialogTitle>Aset — {detail?.pemegang?.nama}</DialogTitle>
            <DialogDescription className="text-xs">
              {[detail?.pemegang?.nip && `${detail.pemegang.label_identitas || "NIP/NIK"} ${detail.pemegang.nip}`, detail?.pemegang?.jabatan]
                .filter(Boolean).join(" · ") || "Daftar aset yang melekat pada pemegang ini"}
            </DialogDescription>
          </DialogHeader>
          {detail?.loading ? (
            <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-sky-600" /></div>
          ) : (
            <>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" className="h-9 text-xs min-h-0"
                onClick={() => downloadFileWithProgress(
                  `${API}/penggunaan/pemegang/daftar-pdf?nama=${encodeURIComponent(detail?.pemegang?.nama || "")}&nip=${encodeURIComponent(detail?.pemegang?.nip || "")}`,
                  `Daftar_Barang_${(detail?.pemegang?.nama || "pemegang").replace(/\s/g, "_")}.pdf`,
                  { label: `Daftar Barang ${detail?.pemegang?.nama}` },
                ).catch(() => {})}
                data-testid="penggunaan-unduh-daftar">
                <FileText className="w-3.5 h-3.5 mr-1.5" />Daftar aset (PDF)
              </Button>
              <Button size="sm" className="h-9 text-xs min-h-0 bg-sky-600 hover:bg-sky-700 text-white"
                onClick={bukaBast} data-testid="penggunaan-buat-bast">
                <ScrollText className="w-3.5 h-3.5 mr-1.5" />Buat BAST
              </Button>
              <Button size="sm" variant="outline" className="h-9 text-xs min-h-0"
                onClick={bukaRiwayatBast} data-testid="penggunaan-riwayat-bast">
                <FileText className="w-3.5 h-3.5 mr-1.5" />Riwayat BAST
              </Button>
            </div>
            <ul className="space-y-2">
              {(detail?.rows || []).map((a) => (
                <li key={a.id} className="rounded-xl border border-border p-4 text-sm" data-testid={`penggunaan-aset-${a.id}`}>
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-semibold text-foreground">{a.asset_name || "-"}</p>
                    {a.bast_terakhir?.id && (
                      <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-700 dark:text-cyan-400 text-xs font-semibold"
                        title={`BAST ${a.bast_terakhir.jenis} — ${a.bast_terakhir.nomor || "tanpa nomor"} → ${a.bast_terakhir.penerima}`}>
                        BAST {String(a.bast_terakhir.tanggal || "").slice(0, 10)}
                      </span>
                    )}
                    {a.ada_bast ? (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-xs font-semibold">BAST ✓</span>
                    ) : a.bast_terakhir?.id ? (
                      <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 text-xs font-semibold"
                        title="BAST sudah dibuat — unggah bukti tanda tangan di Riwayat BAST agar tuntas">Bukti belum diunggah</span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 text-xs font-semibold">Tanpa BAST</span>
                    )}
                  </div>
                  <p className="mt-1 text-muted-foreground font-mono">{a.asset_code} · NUP {a.NUP}</p>
                  <p className="text-muted-foreground mt-0.5">
                    {[a.location, a.condition, a.inventory_status].filter(Boolean).join(" · ") || "—"}
                  </p>
                </li>
              ))}
            </ul>
            </>
          )}
        </DialogContent>
      </Dialog>
      {cetakBast?.lingkupBaca === lingkupBaca && (
        <PilihanPdfBast url={cetakBast.url} opsi={cetakBast.opsi} onClose={tutupPilihanPdf} />
      )}
      {/* Tap kartu e-KTP → identitas pihak BAST terisi otomatis */}
      <KartuTapDialog open={!!kartuTapUntuk}
        onOpenChange={(o) => { if (!o) setKartuTapUntuk(null); }}
        onPegawai={(p) => {
          const pihak = kartuTapUntuk;
          if (!pihak || !p) return;
          // Null-guard: respons tap bisa tiba SETELAH dialog BAST ditutup
          // (form null) — tanpa guard, spread f[pihak] melempar & layar putih.
          setFormBast((f) => (f ? { ...f, [pihak]: {
            ...f[pihak], ...pihakDariPegawai(p),
          } } : f));
        }} />

      {/* Pilihan urutan teken & sifat urgensi sebelum dokumen dilempar ke
          e-sign — lihat components/ttd/PilihanKirimTtd.jsx. */}
      <PilihanKirimTtd
        terbuka={!!pilihKirimTtd}
        judul={pilihKirimTtd ? `BAST ${pilihKirimTtd.nomor || ""}`.trim() : ""}
        mengirim={!!pilihKirimTtd && kirimTtdId === pilihKirimTtd.id}
        onTutup={() => setPilihKirimTtd(null)}
        onKirim={async (pilihan) => {
          const b = pilihKirimTtd;
          setPilihKirimTtd(null);
          if (b) await kirimKeTtd(b, pilihan);
        }} />
      {confirmDialog}
      {transitionDialog}
    </div>
  );
}
