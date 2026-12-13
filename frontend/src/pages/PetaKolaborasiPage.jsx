import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import { pasangPetaDasar } from "../lib/petaDasar";
import { pasangKontrolCitra } from "../lib/lapisanCitra";
import "leaflet/dist/leaflet.css";
// Clustering marker berdekatan — sama seperti Peta Aset (AssetMapFullView).
import "leaflet.markercluster";
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
import axios from "axios";
import { toast } from "sonner";
import { buatPenjagaNama } from "@/lib/penjagaNama";
import { CONDITION_COLORS, STATUS_COLORS, STATUS_DEFAULT } from "@/lib/warnaAset";
import {
  MapPin, Plus, X, Loader2, Send, Users, Clock,
  AlertTriangle, RefreshCcw, WifiOff, Layers, Boxes, Trash2, ShieldCheck,
  Eraser, MousePointerClick, MessageSquare, ChevronLeft, ChevronRight, ImageIcon, Ruler,
  SlidersHorizontal, Check, RotateCcw, Wrench, Inbox, ThumbsUp, ThumbsDown,
  Lock, LockOpen, Tag,
} from "lucide-react";
import {
  bisaDisetujui, judulUsulan, kalimatYakinSemua, LABEL_STATUS,
  ringkasHasilImpor, statusUsulan, WARNA_STATUS,
} from "@/lib/usulanPeta";
import {
  bahanGarisUsulan, GAYA_GARIS_USULAN, jarakMeter, KETERANGAN_MODE,
  MODE_GESER, ringkasGeser, teksJarak,
} from "@/lib/geserUsulan";
import { perluLaciAlat, ringkasAlatAktif } from "@/lib/alatPeta";
import { JARAK_DARI_MARKER, kotakLabel, pasangLebarLabel, pilihLabelTampil } from "@/lib/petaLabel";
import { opsiPinDesain } from "../lib/markerPin";
import { pasangKlikClusterMaks } from "../lib/klikClusterPeta";
import { pasangSpiralMarker } from "../lib/spiralMarkerPeta";
import { aturZoomArahRambu, labelArahMukaRambu, nilaiDesainPinAset, opsiMarkerRambu, papanRambuAset, PETUNJUK_ARAH_MUKA_RAMBU, ringkasanMarkerRambu, susunMarkerRambu, tataHurufPapan } from "../lib/markerRambu";
import { pasangLokasiSaya } from "../lib/lokasiSayaPeta";
import {
  Popover, PopoverContent, PopoverTrigger,
} from "../components/ui/popover";
import { useUkurPeta } from "../hooks/useUkurPeta";
import { useJarakAntarPin } from "../hooks/useJarakAntarPin";
import SaringanPetaDicari, { PilihanFilter } from "../components/assets/SaringanPetaDicari";
import {
  SEMUA, daftarGrup, daftarNilai as nilaiUnik, hitungFilterAktif, saringAset, togglePilihanSaringan,
} from "../lib/filterPetaKolaborasi";

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

const COLLAB_COLOR = "#0d9488"; // teal — titik kolaborasi (dibedakan dari aset)

// Pin teardrop berwarna via divIcon — gaya sama dengan Peta Aset; cincin oranye
// saat terpilih, lencana angka bila punya komentar.
function pinIcon(color, { selected = false, badge = 0 } = {}) {
  const border = selected ? "2.5px solid #fff" : "2px solid #fff";
  const ring = selected
    ? "box-shadow:0 0 0 3px #f59e0b,0 0 0 6px rgba(245,158,11,.35),0 1px 5px rgba(0,0,0,.5)"
    : "box-shadow:0 1px 4px rgba(0,0,0,.45)";
  const badgeHtml = badge > 0
    ? `<div style="position:absolute;top:-7px;right:-7px;min-width:15px;height:15px;padding:0 3px;border-radius:999px;background:#0f172a;border:1.5px solid #fff;display:flex;align-items:center;justify-content:center;font:700 8.5px system-ui,sans-serif;color:#fff">${badge > 9 ? "9+" : badge}</div>`
    : "";
  return L.divIcon({
    className: "",
    html: `<div style="position:relative;width:22px;height:22px">
      <div style="width:22px;height:22px;border-radius:50% 50% 50% 0;background:${color};transform:rotate(-45deg);border:${border};${ring}"></div>${badgeHtml}
    </div>`,
    iconSize: [22, 22], iconAnchor: [11, 22], popupAnchor: [0, -20],
  });
}

// DESIGN MARKER KEDUA (opsional, via toggle): sampul foto aset DI DALAM marker
// agar langsung terlihat apa fotonya. coverSrc dibangun pemanggil (URL foto
// ber-token). Klik marker TETAP membuka popup info yang SAMA. Aset tanpa foto
// tetap pakai pin (ditangani buildIcon di komponen). Border/cincin ikut seleksi.
function photoMarkerIconKolab(coverSrc, { color, selected = false, badge = 0 } = {}) {
  // Sampul dimuat via <img loading="lazy"> (BUKAN background-image) → browser
  // MENUNDA fetch untuk marker di luar viewport (teruji real-Leaflet: marker
  // jauh tak menembak request sampai digeser masuk) → batasi request/memori
  // sampul meski clustering dimatikan. onerror → sembunyikan img sehingga warna
  // latar tampil (degradasi anggun). src di-escape sebagai atribut HTML.
  const src = String(coverSrc || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const imgHtml = coverSrc
    ? `<img src="${src}" loading="lazy" decoding="async" alt="" onerror="this.style.display='none'" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"/>`
    : "";
  const bc = selected ? "#f59e0b" : "#ffffff";
  const ring = selected
    ? "box-shadow:0 0 0 3px #f59e0b,0 0 0 6px rgba(245,158,11,.35),0 2px 6px rgba(0,0,0,.5)"
    : "box-shadow:0 2px 6px rgba(0,0,0,.5)";
  const badgeHtml = badge > 0
    ? `<div style="position:absolute;top:-6px;right:-6px;min-width:15px;height:15px;padding:0 3px;border-radius:999px;background:#0f172a;border:1.5px solid #fff;display:flex;align-items:center;justify-content:center;font:700 8.5px system-ui,sans-serif;color:#fff">${badge > 9 ? "9+" : badge}</div>`
    : "";
  return L.divIcon({
    className: "",
    html: `<div style="position:relative;width:46px;height:54px">
      <div style="position:relative;width:46px;height:46px;border-radius:12px;overflow:hidden;border:3px solid ${bc};${ring};background-color:${color}">${imgHtml}</div>
      <div style="position:absolute;left:50%;top:43px;transform:translateX(-50%);width:0;height:0;border-left:7px solid transparent;border-right:7px solid transparent;border-top:9px solid ${bc}"></div>
      ${badgeHtml}
    </div>`,
    iconSize: [46, 54], iconAnchor: [23, 54], popupAnchor: [0, -50],
  });
}

// Marker pratinjau (sebelum disimpan) — pin emerald berdenyut + lingkaran halo.
function previewIcon() {
  return L.divIcon({
    className: "",
    html: `<div style="position:relative;width:30px;height:30px">
      <div style="position:absolute;inset:0;border-radius:50%;background:rgba(5,150,105,.22)"></div>
      <div style="position:absolute;left:8px;top:5px;width:16px;height:16px;border-radius:50% 50% 50% 0;background:#059669;transform:rotate(-45deg);border:2.5px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.5)"></div>
    </div>`,
    iconSize: [30, 30], iconAnchor: [15, 25],
  });
}

function buildCluster(map) {
  const layer = L.markerClusterGroup({
    maxClusterRadius: 44, spiderfyOnMaxZoom: true, showCoverageOnHover: false,
    zoomToBoundsOnClick: true, removeOutsideVisibleBounds: true, chunkedLoading: true,
    iconCreateFunction: (cluster) => {
      const n = cluster.getChildCount();
      const size = n < 10 ? 34 : n < 100 ? 40 : 46;
      return L.divIcon({
        html: `<div style="width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;`
          + `border-radius:9999px;background:rgba(37,99,235,.92);color:#fff;font:700 12px system-ui,sans-serif;`
          + `border:2px solid #fff;box-shadow:0 1px 4px rgba(15,23,42,.4)">${n}</div>`,
        className: "", iconSize: [size, size],
      });
    },
  });
  return pasangKlikClusterMaks(pasangSpiralMarker(layer), map);
}

function fmtWaktu(iso) {
  try {
    return new Date(iso).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  } catch { return "-"; }
}

// Sisa masa tayang → teks singkat ("2 hari 3 jam" / "Berakhir").
function sisaTayang(iso) {
  if (!iso) return "";
  const ms = new Date(iso).getTime() - Date.now();
  if (isNaN(ms)) return "";
  if (ms <= 0) return "Masa tayang berakhir";
  const jam = Math.floor(ms / 3600000);
  const hari = Math.floor(jam / 24);
  if (hari >= 1) return `Sisa ${hari} hari ${jam % 24} jam`;
  if (jam >= 1) return `Sisa ${jam} jam`;
  return `Sisa ${Math.max(1, Math.floor(ms / 60000))} menit`;
}

const apiErr = (e, fb) => e?.response?.data?.detail || fb;

/**
 * Muat foto lewat axios→blob agar membawa Bearer (operator, termasuk saat share
 * KEDALUWARSA) MAUPUN ?token= (tamu) — <img src> biasa hanya bisa kirim token,
 * sehingga operator gagal memuat foto arsip pasca-kedaluwarsa. Object URL
 * dibebaskan saat lepas untuk cegah bocor memori.
 */
function FotoImg({ url, alt = "", className = "", spinner = false, ...rest }) {
  const [src, setSrc] = useState(null);
  const [gagal, setGagal] = useState(false);
  useEffect(() => {
    let alive = true;
    let obj = null;
    setSrc(null); setGagal(false);
    axios.get(url, { responseType: "blob", timeout: 25000 })
      .then((r) => { if (alive) { obj = URL.createObjectURL(r.data); setSrc(obj); } })
      .catch(() => { if (alive) setGagal(true); });
    return () => { alive = false; if (obj) URL.revokeObjectURL(obj); };
  }, [url]);
  if (src) return <img src={src} alt={alt} className={className} {...rest} />;
  if (gagal) {
    return spinner
      ? <div className="text-white/60 text-sm p-8" {...rest}>Gagal memuat foto</div>
      : <div className={`${className} bg-muted`} {...rest} />;
  }
  return spinner
    ? <div className="flex items-center justify-center p-8" {...rest}><Loader2 className="w-8 h-8 animate-spin text-white/70" /></div>
    : <div className={`${className} bg-muted animate-pulse`} {...rest} />;
}

/** Satu kelompok saringan di dalam laci (judul + daftar pilihan). */
function BagianFilter({ judul, ikon: Ikon, children, testId }) {
  return (
    <section className="rounded-lg border border-border overflow-hidden" aria-label={judul} data-testid={testId}>
      <div className="flex items-center gap-1.5 px-2 py-1.5 bg-muted/60">
        {Ikon && <Ikon className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />}
        <span className="text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground">{judul}</span>
      </div>
      <div className="max-h-44 overflow-y-auto p-1 space-y-0.5">{children}</div>
    </section>
  );
}

/**
 * Halaman PUBLIK peta kolaboratif (link ber-token). Paritas fitur dengan Peta
 * Aset: pin berwarna per status, clustering, filter status + Barang Serupa,
 * info titik lengkap, tambah titik ber-marker pratinjau, komentar per titik,
 * kontrol skala/utara/lokasi, dan moderasi untuk operator/admin satker.
 */
export default function PetaKolaborasiPage() {
  const { id, token } = useMemo(() => {
    const m = window.location.pathname.match(/^\/peta\/kolaborasi\/([\w-]+)/);
    const t = new URLSearchParams(window.location.search).get("token") || "";
    return { id: m ? m[1] : "", token: t };
  }, []);

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  // `menyegarkan` SENGAJA dipisah dari `loading`. `loading` mengganti SELURUH
  // pohon dengan layar pemuat — termasuk <div ref={mapElRef}> tempat Leaflet
  // hidup. Dulu tombol "Muat ulang" memakai `loading`, sehingga wadah peta
  // dilepas, lalu wadah BARU dipasang saat selesai — sementara `mapRef.current`
  // masih memegang peta lama yang terikat node yang sudah dibuang. Efek init
  // pun `return` lebih awal (mapRef sudah terisi) dan wadah baru tinggal kotak
  // PUTIH. Muat ulang kini tak pernah melepas peta.
  const [menyegarkan, setMenyegarkan] = useState(false);
  const [galat, setGalat] = useState("");
  const [koneksi, setKoneksi] = useState(false);
  const [nama, setNama] = useState(() => { try { return localStorage.getItem("peta_nama") || ""; } catch { return ""; } });
  const [namaDialog, setNamaDialog] = useState(false);
  const [namaDraf, setNamaDraf] = useState("");
  const penjaga = useRef(buatPenjagaNama());   // aksi tertunda sampai nama terisi

  const [dipilih, setDipilih] = useState(null); // {jenis:'aset'|'titik', id, ...info}
  const [modeTambah, setModeTambah] = useState(false);
  const [formTitik, setFormTitik] = useState(null); // {lat,lng,nama_titik,keterangan}
  const [komentarTeks, setKomentarTeks] = useState("");
  const [kirim, setKirim] = useState(false);
  const [fotoView, setFotoView] = useState(null); // {assetId, jumlah, index} — tampilan foto layar penuh

  // Toolbar (paritas Peta Aset) + dua saringan khas peta kolaborasi: KONDISI
  // dan LOKASI. Keempatnya dikumpulkan di SATU tombol berlaci supaya toolbar
  // tetap muat di layar sempit (dulu tiap saringan memakan satu dropdown).
  const [statusFilter, setStatusFilter] = useState([]);
  const [groupKey, setGroupKey] = useState([]);
  const [kondisiFilter, setKondisiFilter] = useState([]);
  const [lokasiFilter, setLokasiFilter] = useState([]);
  const [laciFilter, setLaciFilter] = useState(false);
  const [resetPencarian, setResetPencarian] = useState(0);
  const [clusterOn, setClusterOn] = useState(true);
  // Label nama aset di samping marker — kunci penyimpanan SAMA dengan Peta
  // Aset: dua peta yang menampilkan aset yang sama tak seharusnya menuntut
  // pemakainya menyalakan label dua kali.
  const [labelOn, setLabelOn] = useState(() => {
    try { return localStorage.getItem("aman_map_label") === "1"; }
    catch { return false; }
  });
  const labelOnRef = useRef(false);
  useEffect(() => {
    labelOnRef.current = labelOn;
    try { localStorage.setItem("aman_map_label", labelOn ? "1" : "0"); }
    catch { /* storage diblokir */ }
  }, [labelOn]);
  // Gaya marker: "pin" (design 1, bawaan) ↔ "photo" (design 2, sampul foto).
  const [markerStyle, setMarkerStyle] = useState(() => {
    try { return localStorage.getItem("aman_petakolab_marker_style") === "photo" ? "photo" : "pin"; }
    catch { return "pin"; }
  });
  const [ukurOn, setUkurOn] = useState(false);           // alat ukur jarak & luas
  const [moderasi, setModerasi] = useState(false);       // mode seleksi (operator)
  const [terpilih, setTerpilih] = useState(() => new Set()); // id titik kolaborasi terpilih

  const mapElRef = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const markersRef = useRef(new Map());   // "aset:id"|"titik:id" -> { marker, point, iconKey, color, badge, selected }
  const previewRef = useRef(null);
  const fitOnceRef = useRef(false);
  const scaleElRef = useRef(null);
  const modeTambahRef = useRef(false);
  const dipilihRef = useRef(null);
  const terpilihRef = useRef(terpilih);
  const moderasiRef = useRef(false);
  const clusterOnRef = useRef(true);
  const bolehModerasiRef = useRef(false);
  const roRef = useRef(null);
  // Handler drag marker dibangun di luar pohon React (Leaflet), jadi ia
  // memanggil `butuhNama` & `kirimGeser` lewat ref agar selalu memakai versi
  // TERBARU — bukan closure dari render saat marker pertama kali dipasang.
  // Deklarasinya sengaja di RUMPUN REF ini, bukan di dekat `butuhNama` yang
  // ada 500 baris di bawah: efek sinkron-marker memakainya lebih dulu, dan
  // sebuah `const` yang dipakai sebelum barisnya dieksekusi adalah TDZ yang
  // menunggu giliran. Nilai awalnya `null` — pemanggilnya sudah ber-`?.`, dan
  // efek penyelaras di bawah mengisinya sebelum tamu sempat menyeret apa pun.
  const butuhNamaRef = useRef(null);
  // Alat ukur dipakai bersama dengan Peta Aset — satu perilaku, satu rumus.
  const ukur = useUkurPeta(mapRef, { aktif: ukurOn });
  // Ref kembar utk penangan klik mode "tambah titik" (dipasang di efek [data]):
  // saat mengukur, klik peta = menandai titik UKUR — jangan sekaligus
  // menjatuhkan marker pratinjau titik kolaborasi di tempat yang sama.
  const ukurOnRef = useRef(false);
  useEffect(() => { ukurOnRef.current = ukurOn; }, [ukurOn]);
  useEffect(() => { modeTambahRef.current = modeTambah && !!data?.boleh_tambah_titik; }, [modeTambah, data?.boleh_tambah_titik]);
  useEffect(() => { dipilihRef.current = dipilih; }, [dipilih]);
  useEffect(() => { terpilihRef.current = terpilih; }, [terpilih]);
  useEffect(() => { moderasiRef.current = moderasi; }, [moderasi]);
  useEffect(() => { bolehModerasiRef.current = !!data?.boleh_moderasi; }, [data]);

  const muat = useCallback(async () => {
    if (!id) { setGalat("Link peta tidak lengkap."); setLoading(false); return; }
    try {
      const r = await axios.get(`${API}/peta/kolaborasi/${id}`, { params: { token }, timeout: 20000 });
      setData(r.data); setGalat(""); setKoneksi(false);
    } catch (e) {
      if (!e?.response) setKoneksi(true);
      else setGalat(e.response?.data?.detail || "Link tidak valid atau masa tayang telah berakhir.");
    } finally { setLoading(false); setMenyegarkan(false); }
  }, [id, token]);

  useEffect(() => { muat(); }, [muat]);

  const bolehModerasi = !!data?.boleh_moderasi;

  // ── Laci "Alat": usulan + seleksi + alat ukur jadi SATU tombol di HP ────
  // Mandat pemilik: di layar sempit toolbar tak muat dan tombol paling kiri
  // terpotong. Melipat tiga alat menghemat ~76px — cukup untuk memuat sisanya
  // di 375px. Di ≥sm tombolnya kembali berdiri sendiri (ruangnya cukup, dan
  // satu ketukan lebih cepat daripada dua).
  const [laciAlat, setLaciAlat] = useState(false);
  const alatDilipat = perluLaciAlat({ bolehModerasi });
  const alatAktif = ringkasAlatAktif({ moderasi, ukur: ukurOn });
  // Kelas tombol alat: disembunyikan di layar sempit HANYA bila memang dilipat.
  const sembunyiKecil = alatDilipat ? "hidden sm:flex" : "flex";

  // ── Tinjau usulan: impor kontribusi tamu ke peta ASLI ──────────────────
  // Kontribusi tamu adalah USULAN. Pengelola satker meninjau lalu menyetujui
  // satu per satu atau sekaligus; titik yang disetujui menjadi aset baru.
  const [usulanBuka, setUsulanBuka] = useState(false);
  const [usulan, setUsulan] = useState([]);
  const [usulanMuat, setUsulanMuat] = useState(false);
  const [usulanSibuk, setUsulanSibuk] = useState("");   // id yang sedang diproses

  const muatUsulan = useCallback(async () => {
    setUsulanMuat(true);
    try {
      const r = await axios.get(`${API}/peta/kolaborasi/${id}/usulan`,
                                { params: { status: "semua" } });
      setUsulan(r.data?.items || []);
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal memuat usulan");
    } finally { setUsulanMuat(false); }
  }, [id]);

  const bukaUsulan = () => { setUsulanBuka(true); muatUsulan(); };

  const setujuiSatu = async (u) => {
    setUsulanSibuk(u.id);
    try {
      await axios.post(`${API}/peta/kolaborasi/${id}/usulan/${u.id}/setujui`);
      toast.success(u.jenis === "titik"
        ? "Titik diimpor — aset baru terbentuk di peta asli"
        : "Komentar diimpor ke peta asli");
      await muatUsulan();
      await muat();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal menyetujui usulan");
    } finally { setUsulanSibuk(""); }
  };

  const tolakSatu = async (u) => {
    setUsulanSibuk(u.id);
    try {
      await axios.post(`${API}/peta/kolaborasi/${id}/usulan/${u.id}/tolak`,
                       { alasan: "" });
      toast.success("Usulan ditolak — jejaknya tetap tersimpan");
      await muatUsulan();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal menolak usulan");
    } finally { setUsulanSibuk(""); }
  };

  const setujuiSemua = async () => {
    setUsulanSibuk("semua");
    try {
      const r = await axios.post(
        `${API}/peta/kolaborasi/${id}/usulan/setujui-semua`, { jenis: "" });
      // Yang dilewati & gagal IKUT disebut — angka yang cuma menampilkan
      // keberhasilan membuat pemilik mengira semuanya sudah masuk.
      const ringkas = ringkasHasilImpor(r.data);
      if ((r.data?.gagal || []).length || (r.data?.dilewati || []).length) {
        toast.warning(ringkas, { duration: 8000 });
      } else {
        toast.success(ringkas);
      }
      await muatUsulan();
      await muat();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal mengimpor usulan");
    } finally { setUsulanSibuk(""); }
  };

  const usulanTerbuka = useMemo(
    () => usulan.filter((u) => statusUsulan(u) === "terbuka"), [usulan]);

  // ── GEMBOK geser marker (mandat pemilik) ──────────────────────────────
  // Default TERKUNCI: sekadar melihat peta di layar sentuh tak boleh
  // menggeser titik apa pun. Sengaja tak disimpan antar sesi — pola yang sama
  // dengan peta aset, supaya tak ada "lupa masih terbuka".
  const [gembokBuka, setGembokBuka] = useState(false);
  const [modeGeser, setModeGeser] = useState(MODE_GESER.ASLI);
  const gembokRef = useRef(false);
  const modeGeserRef = useRef(MODE_GESER.ASLI);
  useEffect(() => { gembokRef.current = gembokBuka; }, [gembokBuka]);
  useEffect(() => { modeGeserRef.current = modeGeser; }, [modeGeser]);

  const bolehGeserAsli = !!data?.boleh_tambah_titik;
  const geserAktif = gembokBuka && bolehGeserAsli && modeGeser === MODE_GESER.ASLI;
  const jarakPinRef = useJarakAntarPin(mapRef, markersRef, gembokBuka && bolehGeserAsli && !ukurOn);
  const geserAktifRef = useRef(false);
  useEffect(() => { geserAktifRef.current = geserAktif; }, [geserAktif]);

  // Kirim usulan geser. Marker asli SELALU dikembalikan ke tempatnya — yang
  // tersimpan hanyalah usulan, dan layar tak boleh berpura-pura posisinya
  // sudah pindah.
  // `olehNama` datang sebagai ARGUMEN dari penjagaNama — TIDAK dibaca dari
  // state. Closure ini terbentuk sebelum tamu sempat mengetik namanya, dan
  // membaca `nama` dari sini akan mengirim string kosong (bug yang dulu
  // membuat semua kontributor tercatat sebagai "Tamu" secara permanen).
  const kirimGeser = useCallback(async (aset, latBaru, lngBaru, olehNama) => {
    try {
      await axios.post(`${API}/peta/kolaborasi/${id}/geser`,
                       { asset_id: aset.id, lat: latBaru, lng: lngBaru,
                         oleh: olehNama || "" },
                       { params: { token } });
      const m = jarakMeter(aset.lat, aset.lng, latBaru, lngBaru);
      toast.success(
        `Usulan pindah ${teksJarak(m)} terkirim — posisinya baru berubah `
        + "setelah pengelola menyetujui");
      muat();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal mengirim usulan geser");
    }
  }, [id, token, muat]);
  // Handler `dragend` dibangun di luar pohon React (Leaflet), jadi ia memanggil
  // `kirimGeser` lewat ref agar selalu memakai versi TERBARU — pola yang sama
  // dengan `butuhNamaRef` di bawah.
  //
  // Ref ini SEBELUMNYA TIDAK ADA: handler di `dragend` sudah memanggil
  // `kirimGeserRef.current?.(…)`, tetapi tak seorang pun pernah membuatnya.
  // Akibatnya fitur "tamu menggeser marker" mati tepat di langkah terakhir —
  // tamu mengetikkan namanya, lalu ReferenceError, dan usulannya tak pernah
  // terkirim. Ditemukan saat aturan `no-undef` dinyalakan; sebelum itu lint
  // bersih, build sukses, dan uji hijau — semua diam.
  const kirimGeserRef = useRef(kirimGeser);
  useEffect(() => { kirimGeserRef.current = kirimGeser; }, [kirimGeser]);

  // Hitung komentar per target (lencana angka pada pin).
  const komentarCount = useMemo(() => {
    const m = {};
    (data?.komentar || []).forEach((k) => {
      const key = `${k.target_jenis}:${k.target_id}`;
      m[key] = (m[key] || 0) + 1;
    });
    return m;
  }, [data]);

  // Kelompok Barang Serupa (kode+nama, ≥2 unit) — dari titik aset.
  const groups = useMemo(() => daftarGrup(data?.titik_aset), [data]);


  // Pilihan tiap saringan lahir dari data peta ini sendiri (lib/filterPetaKolaborasi).
  const statusList = useMemo(() => nilaiUnik(data?.titik_aset, "status"), [data]);
  const kondisiList = useMemo(() => nilaiUnik(data?.titik_aset, "kondisi"), [data]);
  const lokasiList = useMemo(() => nilaiUnik(data?.titik_aset, "lokasi"), [data]);
  const pilihanLokasi = useMemo(() => lokasiList.map(l => ({ ...l, label: l.nilai })), [lokasiList]);
  const pilihanBarang = useMemo(() => groups.map(g => ({ nilai: g.key, label: g.name, kode: g.code, jumlah: g.count })), [groups]);

  // Titik aset setelah SEMUA saringan (status, kondisi, lokasi, barang serupa).
  const asetTampil = useMemo(() => saringAset(data?.titik_aset, {
    status: statusFilter, kondisi: kondisiFilter, lokasi: lokasiFilter, grup: groupKey,
  }), [data, statusFilter, kondisiFilter, lokasiFilter, groupKey]);

  const markerAsetTampil = useMemo(() => markerStyle === "photo" ? susunMarkerRambu(asetTampil, { hanyaKhusus: true })
    : asetTampil.map(row => ({ row })), [asetTampil, markerStyle]);
  const rambuDipilih = useMemo(() => dipilih?.jenis === "aset"
    ? markerAsetTampil.find(({ rambu }) => rambu?.anggota.some(aset => aset.id === dipilih.id))?.rambu
    : null, [dipilih, markerAsetTampil]);
  const asetRambuDipilih = rambuDipilih?.anggota.find(aset => aset.id === dipilih.id);

  const jmlFilterAktif = hitungFilterAktif({
    status: statusFilter, kondisi: kondisiFilter, lokasi: lokasiFilter, grup: groupKey,
  });

  const bukaDetailAset = useCallback((a) => setDipilih({
    jenis: "aset", id: a.id, kode: a.kode, nup: a.nup, nama: a.nama,
    kategori: a.kategori, status: a.status, kondisi: a.kondisi,
    merk: a.merk, tipe: a.tipe, lokasi: a.lokasi,
    jumlah_foto: a.jumlah_foto || 0,
  }), []);
  const bukaDetailTitik = useCallback((t) => setDipilih({
    jenis: "titik", id: t.id, nama_titik: t.nama_titik, keterangan: t.keterangan,
    oleh: t.oleh, created_at: t.created_at,
  }), []);

  const toggleTerpilih = useCallback((tid) => {
    setTerpilih((prev) => {
      const n = new Set(prev);
      if (n.has(tid)) n.delete(tid); else n.add(tid);
      return n;
    });
  }, []);

  // ── Inisialisasi peta SEKALI (tidak dibangun ulang saat data berubah) +
  //    kontrol skala/utara/lokasi. Peta dibuat saat container mount & data
  //    pertama ada; DIHANCURKAN hanya saat unmount (efek terpisah di bawah). ──
  useEffect(() => {
    // Peta yang WADAHNYA sudah lepas dari dokumen tak bisa dipakai lagi: Leaflet
    // masih memegang node lama, sedangkan React sudah memasang node baru. Ini
    // terjadi setiap kali pohon sempat diganti layar penuh (galat/koneksi lalu
    // "Coba lagi"). Tanpa pembongkaran ini, cabang `mapRef.current` di bawah
    // memulangkan efek lebih awal dan wadah baru tinggal kotak putih.
    const lama = mapRef.current;
    if (lama && typeof lama.getContainer === "function" && !document.body.contains(lama.getContainer())) {
      try { roRef.current?.disconnect(); } catch { /* noop */ }
      try { lama.remove(); } catch { /* noop */ }
      roRef.current = null; mapRef.current = null; layerRef.current = null;
      markersRef.current = new Map(); previewRef.current = null;
      fitOnceRef.current = false;
    }
    if (!data || mapRef.current || !mapElRef.current) return;
    const map = L.map(mapElRef.current, { zoomControl: true, attributionControl: true, maxZoom: 22, tapHold: true });
    map.attributionControl.setPrefix(false); // prefiks "Leaflet" opsional; © OpenStreetMap tetap (wajib lisensi)
    map.setView([-1.4, 116.7], 5);
    pasangPetaDasar(map);
    // Citra eksisting (foto udara terbaru) — tombol di kanan atas, mati bawaan.
    pasangKontrolCitra(map, { onPesan: (t) => toast.info(t) });
    L.control.scale({ metric: true, imperial: false, maxWidth: 140, position: "bottomleft" }).addTo(map);

    // Kompas utara (top-right, tak menutup info).
    const NorthControl = L.Control.extend({
      onAdd() {
        const d = L.DomUtil.create("div", "leaflet-bar");
        d.style.cssText = "background:#fff;width:32px;height:38px;display:flex;flex-direction:column;align-items:center;justify-content:center;cursor:default";
        d.title = "Arah utara — peta selalu menghadap utara";
        d.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 L6 20 L12 16 L18 20 Z" fill="#dc2626"/><path d="M12 16 L12 3" stroke="#0f172a" stroke-width="1.5"/></svg><span style="font-size:9px;font-weight:800;color:#0f172a;line-height:1;margin-top:1px">U</span>';
        L.DomEvent.disableClickPropagation(d);
        return d;
      },
    });
    new NorthControl({ position: "topright" }).addTo(map);

    // Ikut dibersihkan oleh event unload Leaflet, termasuk saat wadah diganti.
    pasangLokasiSaya(map, { testId: "peta-kolab-lokasi-saya" });

    // Info skala nominal + zoom (bottom-left, tak tertutup tombol zoom).
    const scaleInfo = L.control({ position: "bottomleft" });
    scaleInfo.onAdd = () => {
      const d = L.DomUtil.create("div", "");
      d.style.cssText = "background:rgba(255,255,255,.9);padding:2px 7px;border-radius:6px;font:600 11px system-ui,sans-serif;color:#0f172a;box-shadow:0 1px 3px rgba(0,0,0,.25);margin-bottom:4px;white-space:nowrap";
      scaleElRef.current = d;
      return d;
    };
    scaleInfo.addTo(map);
    const updateScale = () => {
      const z = map.getZoom();
      aturZoomArahRambu(mapElRef.current, z);
      const el = scaleElRef.current; if (!el) return;
      const lat = map.getCenter().lat;
      const mpp = 40075016.686 * Math.abs(Math.cos(lat * Math.PI / 180)) / Math.pow(2, z + 8);
      el.textContent = `Skala 1:${Math.round(mpp / 0.00028).toLocaleString("id-ID")} · zoom ${z}`;
    };
    map.on("zoomend moveend", updateScale); updateScale();

    layerRef.current = (clusterOnRef.current ? buildCluster(map) : L.layerGroup()).addTo(map);
    mapRef.current = map;
    setTimeout(() => map.invalidateSize(), 60);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => map.invalidateSize()) : null;
    if (ro) ro.observe(mapElRef.current);
    roRef.current = ro;
    // TANPA cleanup di sini — perubahan `data` TIDAK boleh menghancurkan peta
    // (view/zoom/lokasi pengguna & marker tetap). Teardown di efek unmount.
  }, [data]);

  // Hancurkan peta HANYA saat komponen dilepas.
  useEffect(() => () => {
    try { roRef.current?.disconnect(); } catch { /* noop */ }
    const m = mapRef.current;
    if (m) { try { m.remove(); } catch { /* noop */ } }
    mapRef.current = null; layerRef.current = null;
    markersRef.current = new Map(); previewRef.current = null;
  }, []);

  // Klik peta di mode "tambah titik" → marker PRATINJAU (draggable) + form.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return undefined;
    const onClick = (ev) => {
      if (!modeTambahRef.current) return;
      if (ukurOnRef.current) return; // sedang mengukur — klik = titik ukur saja
      if (previewRef.current) { try { map.removeLayer(previewRef.current); } catch { /* noop */ } }
      const pm = L.marker(ev.latlng, { icon: previewIcon(), draggable: true, zIndexOffset: 1000, keyboard: false })
        .addTo(map)
        .bindTooltip("Titik akan ditaruh di sini — seret untuk menggeser", { permanent: true, direction: "top", offset: [0, -18] })
        .openTooltip();
      previewRef.current = pm;
      setFormTitik({ lat: ev.latlng.lat, lng: ev.latlng.lng, nama_titik: "", keterangan: "" });
      setModeTambah(false);
      pm.on("dragend", () => {
        const ll = pm.getLatLng();
        setFormTitik((f) => (f ? { ...f, lat: ll.lat, lng: ll.lng } : f));
      });
    };
    map.on("click", onClick);
    return () => map.off("click", onClick);
    // `data` sebagai pemicu: peta baru ada SETELAH data termuat (efek init di atas).
  }, [data]);

  const buangPreview = useCallback(() => {
    const map = mapRef.current;
    if (map && previewRef.current) { try { map.removeLayer(previewRef.current); } catch { /* noop */ } }
    previewRef.current = null;
  }, []);

  useEffect(() => {
    try { localStorage.setItem("aman_petakolab_marker_style", markerStyle); } catch { /* diblokir */ }
  }, [markerStyle]);

  // Bangun ikon marker sesuai gaya aktif. Gaya "photo" HANYA untuk titik ASET
  // yang punya foto → tampilkan sampul (URL ber-token, sama seperti FotoImg
  // untuk tamu). Titik kolaborasi & aset tanpa foto tetap pin. Dipakai bersama
  // oleh sinkron marker & efek sorot seleksi agar keduanya konsisten.
  const gambarRambuPublik = useCallback(idFoto => data?.galeri_rambu?.[idFoto] || "", [data?.galeri_rambu]);
  const buildIcon = useCallback((entry) => {
    const p = entry.point;
    if (entry.rambu) return L.divIcon(opsiMarkerRambu(entry.rambu, {
      color: entry.color, badge: entry.badge, selected: entry.selected,
      offset: entry.offset,
      ambilGaleri: gambarRambuPublik,
    }));
    if (markerStyle === "photo" && entry.jenis === "aset" && (Number(p?.jumlah_foto) || 0) > 0) {
      const q = new URLSearchParams();
      q.set("thumb", "1");
      if (token) q.set("token", token);
      const cover = `${API}/peta/kolaborasi/${id}/aset/${encodeURIComponent(p.id)}/foto/${p.thumbnail_index || 0}?${q.toString()}`;
      return photoMarkerIconKolab(cover, { color: entry.color, badge: entry.badge, selected: entry.selected });
    }
    const desain = entry.jenis === "aset" && opsiPinDesain(nilaiDesainPinAset(p?.marker_pin), { color: entry.color, badge: entry.badge, selected: entry.selected });
    return desain ? L.divIcon(desain) : pinIcon(entry.color, { badge: entry.badge, selected: entry.selected });
  }, [markerStyle, id, token, gambarRambuPublik]);

  // Sinkron marker INKREMENTAL (tak clear+bangun-ulang) — meniru AssetMapFullView
  // agar view/cluster/spiderfy & seleksi tetap saat data/filter berubah. Handler
  // klik membaca entry.point sehingga selalu data terbaru. Seleksi (cincin)
  // diterapkan terpisah oleh efek di bawah.
  useEffect(() => {
    const map = mapRef.current, layer = layerRef.current;
    if (!map || !layer || !data) return;
    const seen = new Set();
    const bounds = [];
    const pasang = (key, point, latlng, color, badge, klik, rambu) => {
      seen.add(key);
      bounds.push(latlng);
      const jenis = key.startsWith("aset:") ? "aset" : "titik";
      // iconKey ikut memuat gaya + identitas sampul (thumbnail_index) → ganti
      // gaya / ganti sampul memicu rebuild ikon lewat jalur inkremental.
      const usePhoto = markerStyle === "photo" && jenis === "aset" && (Number(point?.jumlah_foto) || 0) > 0;
      const bersama = (rambu?.anggota.length ?? 0) > 1;
      const offset = !clusterOn ? (rambu?.posisiSejajar || 0) : 0;
      const desain = rambu ? `r${rambu.iconKey}|${offset}`
        : usePhoto ? `p${point.thumbnail_index || 0}` : `n${point.marker_pin || ""}`;
      const iconKey = `${color}|${badge}|${desain}`;
      const mauGeser = jenis === "aset" && geserAktifRef.current && !bersama;
      const existing = markersRef.current.get(key);
      const title = rambu ? `Rambu Tidak Bersuar · ${rambu.jumlahDaun} daun` : "";
      if (existing) {
        existing.point = point;
        existing.rambu = rambu;
        existing.offset = offset;
        if (!jarakPinRef.current?.sedangDigeser(key) && (existing.lat !== latlng[0] || existing.lng !== latlng[1])) {
          existing.marker.setLatLng(latlng);
          layer.refreshClusters?.(existing.marker);
        }
        existing.lat = latlng[0]; existing.lng = latlng[1];
        if (existing.iconKey !== iconKey) {
          existing.color = color; existing.badge = badge; existing.iconKey = iconKey;
          existing.marker.setIcon(buildIcon(existing));
        }
        if (existing.marker.options.title !== title && title) {
          existing.marker.options.title = title;
          existing.marker.getElement()?.setAttribute("title", title);
        }
        // options.draggable WAJIB ikut diperbarui, bukan hanya enable/disable:
        // marker yang sempat tersembunyi di dalam cluster dibangun ulang
        // handler drag-nya dari options — tanpa ini pin bisa digeser walau
        // gembok sudah dikunci lagi.
        if (existing.draggable !== mauGeser) {
          existing.marker.options.draggable = mauGeser;
          const d = existing.marker.dragging;
          if (d) { if (mauGeser) d.enable(); else d.disable(); }
          existing.draggable = mauGeser;
        }
        return;
      }
      const entry = { marker: null, point, rambu, offset, iconKey, color, badge, selected: false, lat: latlng[0], lng: latlng[1], jenis, draggable: mauGeser };
      const m = L.marker(latlng, { icon: buildIcon(entry), draggable: mauGeser,
        ...(title ? { title } : {}) });
      entry.marker = m;
      m.on("click", event => {
        L.DomEvent.stopPropagation(event);
        const adaPengukuran = jarakPinRef.current?.pilih(key);
        if (!adaPengukuran || entry.rambu || m._spiderLeg || (jenis === "titik" && moderasiRef.current && bolehModerasiRef.current)) klik(entry);
        else setDipilih(null);
      });
      if (jenis === "aset") {
        m.on("dragstart", () => {
          if (!jarakPinRef.current) return;
          setDipilih(null);
          jarakPinRef.current.mulaiGeser(key);
        });
        m.on("drag", () => jarakPinRef.current?.saatGeser(key));
        m.on("dragend", () => {
          if (entry.rambu?.anggota.length > 1) {
            m.setLatLng([entry.lat, entry.lng]);
            jarakPinRef.current?.selesaiGeser(key);
            return;
          }
          const ll = m.getLatLng();
          // Marker asli SELALU kembali ke tempatnya: yang tersimpan cuma
          // USULAN. Membiarkannya di posisi baru membuat layar berbohong —
          // pemakainya mengira posisinya sudah pindah padahal belum disetujui.
          const kembalikan = () => m.setLatLng([entry.lat, entry.lng]);
          const aset = entry.point;
          butuhNamaRef.current?.((olehNama) => {
            kirimGeserRef.current?.(aset, ll.lat, ll.lng, olehNama);
          });
          kembalikan();
          jarakPinRef.current?.selesaiGeser(key);
        });
      }
      layer.addLayer(m);
      markersRef.current.set(key, entry);
    };

    markerAsetTampil.forEach(({ row, rambu }) => {
      const key = rambu?.key ?? row.id;
      const jumlahKomentar = (rambu?.anggota || [row]).reduce((n, aset) => n + (komentarCount[`aset:${aset.id}`] || 0), 0);
      pasang(`aset:${key}`, row, [row.lat, row.lng], STATUS_COLORS[row.status] || STATUS_DEFAULT,
        jumlahKomentar, (entry) => bukaDetailAset(entry.point), rambu);
    });
    (data.titik_kolaborasi || []).forEach((t) => pasang(
      `titik:${t.id}`, t, [t.lat, t.lng], COLLAB_COLOR, komentarCount[`titik:${t.id}`] || 0,
      (entry) => {
        if (moderasiRef.current && bolehModerasiRef.current) toggleTerpilih(entry.point.id);
        else bukaDetailTitik(entry.point);
      }));

    for (const [key, entry] of Array.from(markersRef.current.entries())) {
      if (!seen.has(key)) { layer.removeLayer(entry.marker); markersRef.current.delete(key); }
    }
    jarakPinRef.current?.perbarui();
    if (!fitOnceRef.current && bounds.length) {
      try { map.fitBounds(L.latLngBounds(bounds), { padding: [40, 40], maxZoom: 18 }); } catch { /* noop */ }
      fitOnceRef.current = true;
    }
  }, [data, markerAsetTampil, komentarCount, bukaDetailAset, bukaDetailTitik, toggleTerpilih, buildIcon, markerStyle, geserAktif, jarakPinRef, clusterOn]);

  // ── Bayangan usulan geser: garis PUTUS-PUTUS + marker TRANSPARAN ──────
  // Mandat pemilik: "berikan garis putus putus tempat marker asli peta dengan
  // titik barunya … dengan tampilan marker yang transparan". Lapisannya
  // terpisah dari lapisan marker supaya bisa digambar ulang sendiri tanpa
  // mengganggu popup/drag yang sedang berjalan.
  const bayanganRef = useRef(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return undefined;
    if (!bayanganRef.current) bayanganRef.current = L.layerGroup().addTo(map);
    const lapis = bayanganRef.current;
    lapis.clearLayers();
    (data?.usulan_geser || []).forEach((u) => {
      const bahan = bahanGarisUsulan(u);
      if (!bahan) return;
      if (bahan.garis) lapis.addLayer(L.polyline(bahan.garis, GAYA_GARIS_USULAN));
      const r = ringkasGeser(u);
      const jarak = teksJarak(jarakMeter(u.lat_asal, u.lng_asal, u.lat, u.lng));
      // TRANSPARAN (opacity .55) — sengaja berbeda tegas dari marker nyata
      // supaya tak seorang pun mengira posisinya sudah berpindah.
      const ikon = L.divIcon({
        className: "",
        html: '<div style="opacity:.55;width:22px;height:22px">'
          + '<div style="width:22px;height:22px;border-radius:50% 50% 50% 0;background:#0d9488;'
          + 'transform:rotate(-45deg);border:2px dashed #fff;box-shadow:0 1px 4px rgba(0,0,0,.35)"></div>'
          + "</div>",
        iconSize: [22, 22], iconAnchor: [11, 22], popupAnchor: [0, -20],
      });
      const m = L.marker(bahan.bayangan, { icon: ikon, interactive: true });
      m.bindPopup(
        `<div style="font:12px system-ui,sans-serif;min-width:170px">`
        + `<b>Usulan pindah</b><br/>${r.nama}`
        + (r.identitas ? `<br/><span style="color:#64748b;font-size:10.5px">${r.identitas}</span>` : "")
        + `<br/><span style="color:#64748b;font-size:10.5px">oleh ${r.oleh}`
        + (jarak ? ` · ${jarak}` : "") + `</span>`
        + `<br/><span style="color:#b45309;font-size:10.5px">Belum disetujui — posisi resmi belum berubah.</span></div>`);
      lapis.addLayer(m);
    });
    return undefined;
  }, [data]);

  // Sorot cincin seleksi (detail `dipilih` + moderasi `terpilih`) secara
  // INKREMENTAL — hanya setIcon pada marker yang berubah status pilih; `data`
  // di deps agar cincin diterapkan ulang setelah sinkron membuat marker baru.
  useEffect(() => {
    const keys = new Set();
    if (dipilih) keys.add(`${dipilih.jenis}:${dipilih.id}`);
    terpilih.forEach((tid) => keys.add(`titik:${tid}`));
    markersRef.current.forEach((entry, key) => {
      const want = keys.has(key) || !!entry.rambu?.anggota.some(aset => keys.has(`aset:${aset.id}`));
      if (entry.selected !== want) {
        entry.selected = want;
        entry.marker.setIcon(buildIcon(entry));
      }
    });
  }, [dipilih, terpilih, markerAsetTampil, data, buildIcon]);

  // Hidup/matikan clustering: pindahkan marker yang sudah ada ke layer baru
  // (tanpa membangun ulang marker) — pin & seleksi tetap.
  // ── Label nama aset di samping marker ────────────────────────────────
  //
  // Logika penataannya SATU modul dengan Peta Aset (`lib/petaLabel`): dua
  // penata label yang berbeda akan menghasilkan dua peta yang "rapi" dengan
  // aturan berbeda, dan yang kedua tak pernah ikut diperbaiki.
  //
  // Marker yang sedang masuk cluster dilewati — ia tak tergambar, jadi
  // labelnya tak boleh menghabiskan jatah ruang label yang benar-benar tampak.
  const perbaruiLabel = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const layer = layerRef.current;
    if (!labelOnRef.current) {
      for (const entry of markersRef.current.values()) {
        if (entry.berlabel) { try { entry.marker.unbindTooltip(); } catch { /* sudah lepas */ } entry.berlabel = false; }
      }
      return;
    }
    let ukuran;
    try { ukuran = map.getSize(); } catch { return; }
    const batas = 80;
    const kandidat = [];
    for (const [key, entry] of markersRef.current.entries()) {
      if (layer && typeof layer.getVisibleParent === "function") {
        let induk = null;
        try { induk = layer.getVisibleParent(entry.marker); } catch { induk = null; }
        if (induk && induk !== entry.marker) continue;
      }
      const p = entry.point || {};
      const nama = entry.rambu?.anggota.length > 1
        ? `${entry.rambu.jumlahDaun} daun rambu`
        : String(p.nama || p.judul || p.kode || "").trim();
      if (!nama) continue;
      let titik;
      try { titik = map.latLngToContainerPoint([entry.lat, entry.lng]); } catch { continue; }
      if (titik.x < -batas || titik.y < -batas
        || titik.x > (ukuran.x || 0) + batas || titik.y > (ukuran.y || 0) + batas) continue;
      kandidat.push({ id: key, nama, kotak: kotakLabel(titik.x, titik.y, nama) });
    }
    const tampil = pilihLabelTampil(kandidat);
    const nama = new Map(kandidat.map((k) => [k.id, k.nama]));
    for (const [key, entry] of markersRef.current.entries()) {
      const perlu = tampil.has(key);
      if (perlu && !entry.berlabel) {
        try {
          const teks = nama.get(key) || "";
          entry.marker.bindTooltip(teks, {
            permanent: true,
            // BAWAH-TENGAH, bukan kanan: titik jangkar kedua gaya marker
            // (pin 22×22 dan marker foto 46×54) sama-sama di tengah-bawah
            // ikonnya, jadi satu penempatan ini membuat label rapi di tengah
            // pada keduanya. `offset` dipakai sebagai jarak, bukan `margin`
            // bawaan Leaflet — margin itu ditimpa aturan label di index.css.
            direction: "bottom",
            offset: [0, JARAK_DARI_MARKER],
            className: "aman-peta-label",
            interactive: false,
          });
          // Lebar dipasang DI SINI, bukan diserahkan ke `text-wrap: balance`:
          // properti itu diabaikan diam-diam di peramban yang belum
          // mendukungnya, dan labelnya kembali memenuhi baris pertama dulu.
          // `update()` wajib menyusul — Leaflet menempatkan tooltip memakai
          // offsetWidth yang diukur SEBELUM lebar ini berlaku, jadi tanpa itu
          // label melenceng dari tengah markernya.
          pasangLebarLabel(entry.marker, teks);
          entry.berlabel = true;
        } catch { /* marker sudah dilepas */ }
      } else if (!perlu && entry.berlabel) {
        try { entry.marker.unbindTooltip(); } catch { /* sudah lepas */ }
        entry.berlabel = false;
      }
    }
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return undefined;
    perbaruiLabel();
    const ulang = () => perbaruiLabel();
    map.on("moveend zoomend", ulang);
    const layer = layerRef.current;
    try { layer?.on?.("animationend", ulang); } catch { /* bukan cluster group */ }
    return () => {
      try { map.off("moveend zoomend", ulang); } catch { /* map dilepas */ }
      try { layer?.off?.("animationend", ulang); } catch { /* abaikan */ }
    };
  }, [perbaruiLabel, labelOn, clusterOn, asetTampil, data, markerStyle]);

  const toggleCluster = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const on = !clusterOnRef.current;
    clusterOnRef.current = on; setClusterOn(on);
    const old = layerRef.current;
    const next = on ? buildCluster(map) : L.layerGroup();
    for (const entry of markersRef.current.values()) {
      try { if (old) old.removeLayer(entry.marker); } catch { /* noop */ }
      next.addLayer(entry.marker);
    }
    if (old) map.removeLayer(old);
    next.addTo(map);
    layerRef.current = next;
    jarakPinRef.current?.perbarui();
  }, [jarakPinRef]);

  // Ganti filter → pusatkan ulang peta ke subset (reset flag fit).
  const changeStatus = useCallback((v) => { setStatusFilter(prev => togglePilihanSaringan(prev, v)); fitOnceRef.current = false; }, []);
  const changeGroup = useCallback((v) => { setGroupKey(prev => togglePilihanSaringan(prev, v)); fitOnceRef.current = false; }, []);
  const changeKondisi = useCallback((v) => { setKondisiFilter(prev => togglePilihanSaringan(prev, v)); fitOnceRef.current = false; }, []);
  const changeLokasi = useCallback((v) => { setLokasiFilter(prev => togglePilihanSaringan(prev, v)); fitOnceRef.current = false; }, []);
  const resetFilter = useCallback(() => {
    setStatusFilter([]); setKondisiFilter([]);
    setLokasiFilter([]); setGroupKey([]);
    setResetPencarian(n => n + 1);
    fitOnceRef.current = false;
  }, []);

  // Nama tamu diteruskan sebagai ARGUMEN ke aksi, bukan dibaca dari state.
  //
  // Bug yang diperbaiki: dulu `aksi` adalah closure dari render SEBELUM tamu
  // mengetik namanya, sehingga variabel `nama` di dalamnya permanen bernilai
  // "". `simpanNama` memanggil setNama(n) lalu aksi() pada tick yang SAMA —
  // setState belum menyegarkan closure lama — jadi POST terkirim `oleh: ""`
  // dan backend mengubahnya jadi "Tamu" LALU MENYIMPANNYA. Akibatnya nama
  // tamu tak pernah muncul, dan refresh pun tak menyembuhkan karena yang
  // tersimpan di basis data memang sudah "Tamu".
  const butuhNama = useCallback((aksi) => {
    // Nama diserahkan sebagai ARGUMEN (lihat lib/penjagaNama.js) — aksi DILARANG
    // membaca `nama` dari state, sebab ia closure dari render sebelum tamu
    // mengetik namanya.
    const perlu = penjaga.current.jalankan(aksi, {
      perluNama: !(data && !data.tamu), nama });
    if (perlu) { setNamaDraf(nama); setNamaDialog(true); }
  }, [data, nama]);
  useEffect(() => { butuhNamaRef.current = butuhNama; }, [butuhNama]);

  const simpanNama = () => {
    const n = namaDraf.trim().slice(0, 60);
    if (!n) { toast.error("Isi nama Anda dulu"); return; }
    setNama(n); try { localStorage.setItem("peta_nama", n); } catch { /* noop */ }
    setNamaDialog(false);
    penjaga.current.lanjutkan(n);   // nama BARU diserahkan langsung
  };

  const komentarUntuk = useMemo(() => {
    if (!data || !dipilih) return [];
    return (data.komentar || []).filter((k) => k.target_jenis === dipilih.jenis && k.target_id === dipilih.id);
  }, [data, dipilih]);

  // URL foto aset via endpoint peta ber-token (thumb=kecil / tanpa=foto ASLI).
  const fotoUrl = useCallback((assetId, idx, thumb) => {
    const q = new URLSearchParams();
    if (thumb) q.set("thumb", "1");
    if (token) q.set("token", token);
    return `${API}/peta/kolaborasi/${id}/aset/${encodeURIComponent(assetId)}/foto/${idx}?${q.toString()}`;
  }, [id, token]);

  const kirimTitik = async () => {
    if (!formTitik) return;
    if (!formTitik.nama_titik.trim()) { toast.error("Nama titik wajib diisi"); return; }
    butuhNama(async (olehNama) => {
      setKirim(true);
      try {
        const r = await axios.post(`${API}/peta/kolaborasi/${id}/titik`, {
          lat: formTitik.lat, lng: formTitik.lng,
          nama_titik: formTitik.nama_titik.trim(), keterangan: (formTitik.keterangan || "").trim(),
          oleh: olehNama,
        }, { params: { token }, timeout: 20000 });
        setData((d) => ({ ...d, titik_kolaborasi: [...(d.titik_kolaborasi || []), r.data] }));
        setFormTitik(null); buangPreview();
        toast.success("Titik ditambahkan");
      } catch (e) { toast.error(apiErr(e, "Gagal menambah titik")); }
      finally { setKirim(false); }
    });
  };

  const kirimKomentar = async () => {
    if (!dipilih || !komentarTeks.trim()) { toast.error("Tulis komentar dulu"); return; }
    butuhNama(async (olehNama) => {
      setKirim(true);
      try {
        const r = await axios.post(`${API}/peta/kolaborasi/${id}/komentar`, {
          target_jenis: dipilih.jenis, target_id: dipilih.id,
          teks: komentarTeks.trim(), oleh: olehNama,
        }, { params: { token }, timeout: 20000 });
        setData((d) => ({ ...d, komentar: [...(d.komentar || []), r.data] }));
        setKomentarTeks("");
        toast.success("Komentar terkirim");
      } catch (e) { toast.error(apiErr(e, "Gagal mengirim komentar")); }
      finally { setKirim(false); }
    });
  };

  // ── Moderasi (operator/admin satker) ──
  const hapusKontribusi = useCallback(async (kontribId) => {
    try {
      await axios.delete(`${API}/peta/kolaborasi/${id}/kontribusi/${kontribId}`, { params: { token } });
      setData((d) => ({
        ...d,
        titik_kolaborasi: (d.titik_kolaborasi || []).filter((t) => t.id !== kontribId),
        komentar: (d.komentar || []).filter((k) => k.id !== kontribId && k.target_id !== kontribId),
      }));
      setTerpilih((prev) => { const n = new Set(prev); n.delete(kontribId); return n; });
      setDipilih((cur) => (cur && cur.jenis === "titik" && cur.id === kontribId ? null : cur));
      return true;
    } catch (e) { toast.error(apiErr(e, "Gagal menghapus")); return false; }
  }, [id, token]);

  const hapusTerpilih = async () => {
    const ids = Array.from(terpilih);
    if (!ids.length) return;
    let ok = 0;
    for (const tid of ids) { if (await hapusKontribusi(tid)) ok += 1; }
    if (ok) toast.success(`${ok} titik dihapus`);
    setTerpilih(new Set());
  };

  // ── Status layar ──
  if (loading) return <div className="min-h-screen flex items-center justify-center bg-background"><Loader2 className="w-7 h-7 animate-spin text-blue-600" /></div>;
  if (koneksi) return (
    <div className="min-h-screen flex items-center justify-center bg-background p-6">
      <div className="text-center max-w-sm">
        <WifiOff className="w-10 h-10 text-amber-500 mx-auto mb-3" />
        <p className="font-semibold text-foreground">Koneksi bermasalah</p>
        <p className="text-sm text-muted-foreground mt-1">Link Anda mungkin masih berlaku — periksa internet lalu coba lagi.</p>
        <button onClick={() => { setLoading(true); muat(); }} className="mt-4 inline-flex items-center gap-1.5 px-4 h-10 rounded-lg bg-teal-700 text-white text-sm font-semibold">
          <RefreshCcw className="w-4 h-4" />Coba lagi
        </button>
      </div>
    </div>
  );
  if (galat) return (
    <div className="min-h-screen flex items-center justify-center bg-background p-6">
      <div className="text-center max-w-sm">
        <AlertTriangle className="w-10 h-10 text-red-500 mx-auto mb-3" />
        <p className="font-semibold text-foreground">Tidak dapat membuka peta</p>
        <p className="text-sm text-muted-foreground mt-1">{galat}</p>
      </div>
    </div>
  );

  const bolehKontribusi = !!data?.boleh_kontribusi;
  // Izin diambil APA ADANYA dari server — ia memakai fungsi yang sama dengan
  // penjaga tulisnya, jadi tombol yang tampil pasti diterima. Layar dulu
  // menyimpulkan sendiri ("kalau bukan tamu, boleh") sehingga setelan per-link
  // seolah tak berlaku bagi pengunjung yang kebetulan sedang login.
  const bolehTitik = bolehKontribusi && !!data?.boleh_tambah_titik;
  const bolehKomentar = bolehKontribusi && !!data?.boleh_komentar;
  const jmlAset = (data?.titik_aset || []).length;
  const jmlKolab = (data?.titik_kolaborasi || []).length;

  // Saklar alat dipakai DUA tempat: tombol toolbar (≥sm) dan baris laci (HP).
  // Ditulis sekali di sini supaya keduanya tak pernah berbeda perilaku — mis.
  // versi laci lupa mengosongkan seleksi saat moderasi dimatikan.
  const toggleModerasi = () => setModerasi((v) => { if (v) setTerpilih(new Set()); return !v; });
  const toggleUkur = () => setUkurOn((v) => {
    const nyala = !v;
    // Mode tambah-titik & pratinjaunya dilepas saat mulai mengukur — dua mode
    // yang sama-sama memakan klik peta tak boleh hidup berbarengan.
    if (nyala) { setModeTambah(false); buangPreview(); }
    return nyala;
  });

  return (
    <div className="fixed inset-0 flex flex-col bg-background text-foreground">
      {/* Header */}
      <header className="bg-card border-b border-border px-3 py-2 flex items-center gap-2 z-[500] shadow-sm">
        <span className="w-9 h-9 rounded-lg bg-teal-700 flex items-center justify-center flex-shrink-0">
          <MapPin className="w-5 h-5 text-white" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-foreground truncate leading-tight">{data?.judul || "Peta Kolaboratif"}</p>
          <p className="text-[11px] text-muted-foreground truncate flex items-center gap-1.5">
            {data?.nama_kegiatan ? <span className="truncate">{data.nama_kegiatan}</span> : null}
            {/* Peta hasil filter/seleksi memuat SEBAGIAN aset kegiatan.
                Pengunjung yang tak diberi tahu akan menyimpulkan bahwa yang
                ia lihat adalah seluruhnya — dan pada peta semacam ini,
                kesimpulan itu keliru serta bisa terbawa ke laporan. */}
            <span className="inline-flex items-center gap-0.5 flex-shrink-0" data-testid="peta-jumlah-titik">
              <MapPin className="w-3 h-3" />{jmlAset} titik{data?.lingkup === "terpilih" ? " (sebagian)" : ""}
            </span>
            <span className="inline-flex items-center gap-0.5 flex-shrink-0">
              <Clock className="w-3 h-3" />
              {data?.selamanya
                ? <><span className="sm:hidden" aria-hidden="true">∞</span><span className="sr-only sm:not-sr-only">Selamanya</span></>
                : sisaTayang(data?.berlaku_sampai)}
            </span>
          </p>
        </div>
        {bolehModerasi && (
          <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-100 dark:bg-emerald-900/40 px-2 py-1 rounded-full flex-shrink-0">
            <ShieldCheck className="w-3 h-3" />Operator
          </span>
        )}
        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-blue-700 dark:text-blue-300 bg-blue-100 dark:bg-blue-900/40 px-2 py-1 rounded-full flex-shrink-0">
          <Users className="w-3 h-3" />Kolaboratif
        </span>
      </header>

      {data?.kedaluwarsa && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900 px-3 py-1.5 text-[11px] text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
          Masa tayang berakhir — mode arsip (hanya lihat). Perpanjang dari aplikasi untuk berkontribusi lagi.
        </div>
      )}

      {/* Toolbar DUA LAJUR: seluruh tombol di satu baris, hitungan di bawahnya.
          Dulu hitungan ikut berdesakan di baris yang sama sehingga tombol
          "Muat ulang" terdorong turun sendirian dan memakan satu baris penuh —
          ruang paling mahal di layar HP. */}
      <div className="bg-card border-b border-border px-2 py-1.5 space-y-1">
        {/* `flex-wrap` = jaring pengaman. Tanpa itu, isi yang tak muat meluber
            KE KIRI (karena `justify-end`) dan terpotong TANPA scrollbar — tombol
            paling kiri hilang begitu saja, persis keluhan pemilik. Diukur di
            Chromium: gembok terbuka di 375px masih kurang 33px meski ketiga alat
            sudah dilebur, karena aturan tap-target 44px global membuat tiap
            tombol minimal 44px di ≤1023px. Turun baris jelek; tombol yang lenyap
            lebih jelek. */}
        <div className="flex flex-wrap items-center gap-1.5 justify-end">
        {/* SATU laci untuk semua saringan — status, kondisi, lokasi, barang
            serupa — supaya toolbar tetap muat di layar sempit. Lencana angka
            memberi tahu berapa saringan sedang aktif tanpa perlu dibuka. */}
        <Popover open={laciFilter} onOpenChange={setLaciFilter}>
          <PopoverTrigger asChild>
            <button
              type="button" aria-label="Saringan aset"
              title="Saringan aset — status, kondisi, lokasi, barang serupa"
              data-testid="peta-kolab-filter"
              className={`h-8 px-2 rounded-lg border flex items-center gap-1.5 flex-shrink-0 transition-colors ${jmlFilterAktif > 0 ? "border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-400" : "border-border text-foreground/80 hover:bg-muted"}`}
            >
              <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: statusFilter.length === 1 ? (STATUS_COLORS[statusFilter[0]] || STATUS_DEFAULT) : "#94a3b8" }} />
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span className="text-[11px] font-medium hidden sm:inline">Saringan</span>
              {jmlFilterAktif > 0 && (
                <span className="min-w-[16px] h-4 px-1 rounded-full bg-blue-600 text-white text-[9.5px] font-bold flex items-center justify-center">
                  {jmlFilterAktif}
                </span>
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" collisionPadding={12} data-testid="peta-filter-panel"
            className="w-[calc(100vw-1.5rem)] sm:w-96 lg:w-[26rem] max-w-[calc(100vw-1.5rem)] p-0 z-[900] flex flex-col"
            style={{ maxHeight: "min(80dvh, var(--radix-popover-content-available-height, 80dvh))" }}>
            <div className="flex shrink-0 items-center justify-between px-3 py-2 border-b border-border">
              <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Saringan aset</span>
              <button
                type="button" onClick={resetFilter}
                className="h-7 px-2 rounded-md text-[11px] flex items-center gap-1 text-foreground/80 hover:bg-muted disabled:opacity-40 disabled:hover:bg-transparent"
                data-testid="peta-kolab-filter-reset"
              >
                <RotateCcw className="w-3 h-3" /> Reset
              </button>
            </div>
            <div className="min-h-0 overflow-y-auto overscroll-contain p-2 space-y-2">
              <p className="px-1 text-[11px] leading-relaxed text-muted-foreground">Boleh pilih lebih dari satu. Pilihan dalam satu saringan berlaku ATAU, antar-saringan berlaku DAN. Pilih Semua untuk menghapus saringan tersebut.</p>
              <BagianFilter judul="Status aset" ikon={ShieldCheck} testId="peta-filter-status">
                <PilihanFilter aktif={statusFilter.length === 0} onPilih={() => changeStatus(SEMUA)} label="Semua status" jumlah={jmlAset} warna="#94a3b8" />
                {statusList.map((s) => (
                  <PilihanFilter key={s.nilai} aktif={statusFilter.includes(s.nilai)} onPilih={() => changeStatus(s.nilai)}
                    label={s.nilai} jumlah={s.jumlah} warna={STATUS_COLORS[s.nilai] || STATUS_DEFAULT} />
                ))}
              </BagianFilter>

              {kondisiList.length > 0 && (
                <BagianFilter judul="Kondisi" ikon={Wrench} testId="peta-filter-kondisi">
                  <PilihanFilter aktif={kondisiFilter.length === 0} onPilih={() => changeKondisi(SEMUA)} label="Semua kondisi" jumlah={jmlAset} />
                  {kondisiList.map((k) => (
                    <PilihanFilter key={k.nilai} aktif={kondisiFilter.includes(k.nilai)} onPilih={() => changeKondisi(k.nilai)} label={k.nilai} jumlah={k.jumlah} />
                  ))}
                </BagianFilter>
              )}

              {lokasiList.length > 0 && (
                <SaringanPetaDicari key={`lokasi-${resetPencarian}`} judul="Lokasi" ikon={MapPin}
                  pilihan={pilihanLokasi} aktif={lokasiFilter} onPilih={changeLokasi}
                  labelSemua="Semua lokasi" jumlah={jmlAset} placeholder="Nama lokasi…" testId="peta-filter-lokasi" />
              )}

              {groups.length > 0 && (
                <SaringanPetaDicari key={`barang-${resetPencarian}`} judul="Barang serupa" ikon={Layers}
                  pilihan={pilihanBarang} aktif={groupKey} onPilih={changeGroup}
                  labelSemua={`Semua barang (${groups.length} jenis)`} jumlah={jmlAset}
                  placeholder="Nama/kode barang…" testId="peta-filter-barang" />
              )}
            </div>
          </PopoverContent>
        </Popover>
        <button
          type="button" onClick={toggleCluster} aria-pressed={clusterOn} aria-label={clusterOn ? "Pengelompokan marker: aktif" : "Pengelompokan marker: mati"}
          className={`h-8 w-8 rounded-lg border flex items-center justify-center flex-shrink-0 transition-colors ${clusterOn ? "border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-400" : "border-border text-foreground/80 hover:bg-muted"}`}
          title={clusterOn ? "Pengelompokan marker aktif — ketuk untuk mematikan" : "Marker tampil satu per satu — ketuk untuk mengelompokkan"}
          data-testid="peta-kolab-cluster"
        >
          <Boxes className="w-4 h-4" />
        </button>
        <button
          type="button" onClick={() => setMarkerStyle((s) => (s === "photo" ? "pin" : "photo"))} aria-pressed={markerStyle === "photo"} aria-label={markerStyle === "photo" ? "Gaya marker: foto sampul" : "Gaya marker: pin"}
          className={`h-8 w-8 rounded-lg border flex items-center justify-center flex-shrink-0 transition-colors ${markerStyle === "photo" ? "border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-400" : "border-border text-foreground/80 hover:bg-muted"}`}
          title={markerStyle === "photo" ? "Marker menampilkan foto sampul aset — ketuk untuk kembali ke pin" : "Marker berbentuk pin — ketuk untuk menampilkan foto sampul di marker"}
          data-testid="peta-kolab-marker-style"
        >
          <ImageIcon className="w-4 h-4" />
        </button>
        <button
          type="button" onClick={() => setLabelOn((v) => !v)} aria-pressed={labelOn}
          aria-label={labelOn ? "Label nama aset: aktif" : "Label nama aset: mati"}
          className={`h-8 w-8 rounded-lg border flex items-center justify-center flex-shrink-0 transition-colors ${labelOn ? "border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-400" : "border-border text-foreground/80 hover:bg-muted"}`}
          title={labelOn ? "Nama aset tampil di samping marker — ketuk untuk sembunyikan" : "Tampilkan nama aset di samping marker (label yang bertindih disembunyikan otomatis)"}
          data-testid="peta-kolab-label"
        >
          <Tag className="w-4 h-4" />
        </button>
        {/* GEMBOK geser marker — default terkunci supaya melihat peta nyaman.
            Saat terbuka, dua tombol IKON-SAJA memilih apa yang digeser
            (mandat pemilik: "jelaskan dengan pilihan icon saja"). */}
        {bolehGeserAsli && (
          <button
            type="button"
            onClick={() => setGembokBuka((v) => {
              // Menutup gembok = "saya hanya ingin melihat". Karena itu ia
              // ikut mematikan mode tambah-titik yang mungkin dinyalakan dari
              // tombol pilihan di sebelahnya — kalau tidak, ketukan di peta
              // masih menaruh titik walau gemboknya sudah dikunci.
              if (v) { setModeGeser(MODE_GESER.ASLI); setModeTambah(false); buangPreview(); }
              return !v;
            })}
            aria-pressed={gembokBuka}
            aria-label={gembokBuka ? "Kunci geser marker" : "Buka kunci geser marker"}
            title={gembokBuka
              ? "Klik pin untuk mengukur jarak, atau seret titik aset untuk mengusulkan perpindahan"
              : "Marker terkunci — ketuk untuk mulai menggeser titik"}
            className={`h-8 w-8 rounded-lg border flex items-center justify-center flex-shrink-0 transition-colors ${gembokBuka
              ? "border-teal-500 bg-teal-500/10 text-teal-600 dark:text-teal-400"
              : "border-border text-foreground/80 hover:bg-muted"}`}
            data-testid="peta-kolab-gembok"
          >
            {gembokBuka ? <LockOpen className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
          </button>
        )}
        {bolehGeserAsli && gembokBuka && (
          <div className="flex items-center rounded-lg border border-teal-500 overflow-hidden flex-shrink-0"
            role="radiogroup" aria-label="Pilih yang digeser">
            <button
              type="button"
              onClick={() => {
                // Memilih "titik asli" MEMATIKAN mode tambah-titik: dua mode
                // yang sama-sama memakai gerakan di peta tak boleh hidup
                // berbarengan, dan tombolnya harus benar-benar mengubah
                // keadaan — bukan sekadar menyala.
                setModeGeser(MODE_GESER.ASLI);
                setModeTambah(false);
                buangPreview();
              }}
              role="radio" aria-checked={modeGeser === MODE_GESER.ASLI}
              aria-label="Geser titik asli (usul koreksi posisi aset)"
              title={KETERANGAN_MODE[MODE_GESER.ASLI]}
              className={`h-8 w-8 flex items-center justify-center transition-colors ${modeGeser === MODE_GESER.ASLI
                ? "bg-teal-500 text-white" : "text-teal-700 dark:text-teal-400 hover:bg-teal-500/10"}`}
              data-testid="peta-kolab-mode-asli"
            >
              <MapPin className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                // "Titik usulan" benar-benar MENYALAKAN mode tambah titik —
                // tanpa ini tombolnya cuma mematikan geser dan tak melakukan
                // apa pun yang dijanjikan namanya.
                setModeGeser(MODE_GESER.USULAN);
                setUkurOn(false);
                setModeTambah(true);
                toast.info("Ketuk peta untuk menaruh titik usulan");
              }}
              role="radio" aria-checked={modeGeser === MODE_GESER.USULAN}
              aria-label="Titik usulan (tambah titik baru)"
              title={KETERANGAN_MODE[MODE_GESER.USULAN]}
              className={`h-8 w-8 flex items-center justify-center transition-colors ${modeGeser === MODE_GESER.USULAN
                ? "bg-teal-500 text-white" : "text-teal-700 dark:text-teal-400 hover:bg-teal-500/10"}`}
              data-testid="peta-kolab-mode-usulan"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
        )}
        {/* LACI ALAT (hanya layar sempit) — usulan + seleksi + ukur jadi satu
            tombol. Penanda titik di pojok memberi tahu ada saklar yang masih
            menyala walau lacinya tertutup; tanpa itu pemakainya mengetuk peta
            dan bingung kenapa titik ukur bertambah. */}
        {alatDilipat && (
          <Popover open={laciAlat} onOpenChange={setLaciAlat}>
            <PopoverTrigger asChild>
              <button
                type="button" aria-label={alatAktif.label} title={alatAktif.label}
                data-testid="peta-kolab-alat"
                className={`sm:hidden relative h-8 w-8 rounded-lg border flex items-center justify-center flex-shrink-0 transition-colors ${alatAktif.adaAktif
                  ? "border-amber-500 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                  : "border-border text-foreground/80 hover:bg-muted"}`}
              >
                <Wrench className="w-4 h-4" />
                {alatAktif.adaAktif && (
                  <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-amber-500 ring-2 ring-card" />
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-56 p-1 z-[900]">
              <button
                type="button" onClick={() => { setLaciAlat(false); bukaUsulan(); }}
                className="w-full h-9 px-2 rounded-md flex items-center gap-2 text-[12px] text-foreground hover:bg-muted"
                data-testid="peta-kolab-alat-usulan"
              >
                <Inbox className="w-4 h-4 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
                <span className="font-semibold">Usulan</span>
                <span className="ml-auto text-[10px] text-muted-foreground">tinjau</span>
              </button>
              <button
                type="button" onClick={() => { setLaciAlat(false); toggleModerasi(); }}
                aria-pressed={moderasi}
                className="w-full h-9 px-2 rounded-md flex items-center gap-2 text-[12px] text-foreground hover:bg-muted"
                data-testid="peta-kolab-alat-seleksi"
              >
                <MousePointerClick className={`w-4 h-4 flex-shrink-0 ${moderasi ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`} />
                <span className="font-semibold">Seleksi</span>
                <span className={`ml-auto text-[10px] ${moderasi ? "text-amber-600 dark:text-amber-400 font-semibold" : "text-muted-foreground"}`}>
                  {moderasi ? "aktif" : "mati"}
                </span>
              </button>
              <button
                type="button" onClick={() => { setLaciAlat(false); toggleUkur(); }}
                aria-pressed={ukurOn}
                className="w-full h-9 px-2 rounded-md flex items-center gap-2 text-[12px] text-foreground hover:bg-muted"
                data-testid="peta-kolab-alat-ukur"
              >
                <Ruler className={`w-4 h-4 flex-shrink-0 ${ukurOn ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`} />
                <span className="font-semibold">Alat ukur</span>
                <span className={`ml-auto text-[10px] ${ukurOn ? "text-amber-600 dark:text-amber-400 font-semibold" : "text-muted-foreground"}`}>
                  {ukurOn ? "aktif" : "mati"}
                </span>
              </button>
            </PopoverContent>
          </Popover>
        )}
        {bolehModerasi && (
          <button
            type="button" onClick={bukaUsulan} aria-label="Tinjau usulan kolaborasi"
            className={`h-8 px-2 rounded-lg border border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 ${sembunyiKecil} items-center gap-1 flex-shrink-0 hover:bg-emerald-500/20`}
            title="Tinjau usulan tamu — impor titik & komentar ke peta asli"
            data-testid="peta-kolab-tinjau-usulan"
          >
            <Inbox className="w-4 h-4" />
            <span className="hidden sm:inline text-[11px] font-semibold">Usulan</span>
          </button>
        )}
        {bolehModerasi && (
          <button
            type="button" onClick={toggleModerasi} aria-pressed={moderasi} aria-label={moderasi ? "Mode moderasi: aktif" : "Mode moderasi"}
            className={`h-8 w-8 rounded-lg border ${sembunyiKecil} items-center justify-center flex-shrink-0 transition-colors ${moderasi ? "border-amber-500 bg-amber-500/10 text-amber-600 dark:text-amber-400" : "border-border text-foreground/80 hover:bg-muted"}`}
            title="Moderasi — pilih titik kolaborasi untuk dihapus"
            data-testid="peta-kolab-moderasi"
          >
            <MousePointerClick className="w-4 h-4" />
          </button>
        )}
        <button
          type="button"
          onClick={toggleUkur}
          aria-pressed={ukurOn}
          aria-label={ukurOn ? "Alat ukur: aktif" : "Alat ukur"}
          className={`h-8 w-8 rounded-lg border ${sembunyiKecil} items-center justify-center flex-shrink-0 transition-colors ${ukurOn ? "border-amber-500 bg-amber-500/10 text-amber-600 dark:text-amber-400" : "border-border text-foreground/80 hover:bg-muted"}`}
          title="Alat ukur jarak & luas — ketuk peta untuk menandai titik"
          data-testid="peta-kolab-ukur"
        >
          <Ruler className="w-4 h-4" />
        </button>
        {/* Muat ulang memakai `menyegarkan`, BUKAN `loading`: peta tetap terpasang
            selama data diambil (lihat catatan di deklarasi state). */}
        <button
          type="button" onClick={() => { if (menyegarkan) return; fitOnceRef.current = false; setMenyegarkan(true); muat(); }}
          disabled={menyegarkan}
          className="h-8 w-8 rounded-lg border border-border text-foreground/80 flex items-center justify-center hover:bg-muted flex-shrink-0 disabled:opacity-60"
          aria-label="Muat ulang peta" title="Muat ulang peta" data-testid="peta-kolab-refresh"
        >
          {menyegarkan ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCcw className="w-3.5 h-3.5" />}
        </button>
        </div>
        {/* Hitungan aset & kolaborasi — sebaris di bawah tombol. */}
        <p className="text-[11px] text-muted-foreground px-1 leading-tight">
          <b className="text-foreground" data-testid="peta-aset-tersaring">{asetTampil.length}</b>/{jmlAset} aset
          {" · "}
          <b className="text-foreground">{jmlKolab}</b> kolaborasi
        </p>
      </div>

      {/* ── Dialog TINJAU USULAN — impor kontribusi tamu ke peta ASLI ──
          Titik yang disetujui menjadi aset baru berkode barang placeholder;
          komentar menempel pada asetnya. Yang sudah diimpor tetap terdaftar
          (berlabel) supaya pengelola tahu apa yang sudah masuk. */}
      {usulanBuka && bolehModerasi && (
        <div className="fixed inset-0 z-[1200] bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setUsulanBuka(false)} data-testid="peta-kolab-usulan-dialog">
          <div className="bg-card w-full sm:max-w-lg sm:rounded-2xl rounded-t-2xl border border-border max-h-[85vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}>
            <div className="px-3 py-2.5 border-b border-border flex items-center gap-2">
              <Inbox className="w-4 h-4 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-foreground leading-tight">Usulan Kolaborasi</p>
                <p className="text-[11px] text-muted-foreground leading-tight">
                  {usulanTerbuka.length} menunggu ditinjau · yang disetujui masuk ke peta asli
                </p>
              </div>
              <button type="button" onClick={() => setUsulanBuka(false)} aria-label="Tutup"
                className="p-1.5 rounded-lg text-muted-foreground hover:bg-muted min-w-0 min-h-0">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-3 py-2 border-b border-border bg-muted/40">
              <p className="text-[10px] text-muted-foreground leading-snug">
                Titik yang disetujui menjadi <b>aset baru</b> berkode barang
                sementara <span className="font-mono">0000000000</span> + NUP otomatis,
                berkategori dummy — sengaja <b>belum</b> ikut laporan resmi sampai
                petugas melengkapi kode barang sebenarnya.
              </p>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-border/60">
              {usulanMuat && (
                <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                  <Loader2 className="w-4 h-4 animate-spin inline mr-1.5" />Memuat usulan…
                </p>
              )}
              {!usulanMuat && usulan.length === 0 && (
                <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                  Belum ada usulan dari tamu kolaborasi.
                </p>
              )}
              {!usulanMuat && usulan.map((u) => {
                const st = statusUsulan(u);
                const izin = bisaDisetujui(u, usulan);
                const sibuk = usulanSibuk === u.id || usulanSibuk === "semua";
                return (
                  <div key={u.id} className="px-3 py-2 flex items-start gap-2"
                    data-testid={`usulan-${u.id}`}>
                    <span className="mt-0.5 flex-shrink-0">
                      {u.jenis === "titik"
                        ? <MapPin className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                        : <MessageSquare className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-foreground leading-snug break-words">
                        {judulUsulan(u)}
                      </p>
                      <p className="text-[10px] text-muted-foreground leading-tight">
                        {u.oleh || "Tamu"} · {String(u.created_at || "").slice(0, 10)}
                        {" · "}
                        <span className={`px-1.5 py-0.5 rounded-full ${WARNA_STATUS[st]}`}>
                          {LABEL_STATUS[st]}
                        </span>
                      </p>
                      {!izin.bisa && st === "terbuka" && (
                        <p className="text-[10px] text-amber-700 dark:text-amber-400 leading-tight mt-0.5">
                          {izin.alasan}
                        </p>
                      )}
                    </div>
                    {st === "terbuka" && (
                      <div className="flex items-center gap-1 flex-shrink-0">
                        <button type="button" onClick={() => setujuiSatu(u)}
                          disabled={sibuk || !izin.bisa}
                          aria-label={`Setujui ${judulUsulan(u)}`} title="Impor ke peta asli"
                          className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-500/10 disabled:opacity-40 min-w-0 min-h-0"
                          data-testid={`usulan-setujui-${u.id}`}>
                          {usulanSibuk === u.id
                            ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            : <ThumbsUp className="w-3.5 h-3.5" />}
                        </button>
                        <button type="button" onClick={() => tolakSatu(u)} disabled={sibuk}
                          aria-label={`Tolak ${judulUsulan(u)}`} title="Tolak usulan"
                          className="p-1.5 rounded-lg text-red-500 hover:bg-red-500/10 disabled:opacity-40 min-w-0 min-h-0"
                          data-testid={`usulan-tolak-${u.id}`}>
                          <ThumbsDown className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="px-3 py-2.5 border-t border-border flex items-center gap-2">
              <p className="text-[10px] text-muted-foreground flex-1 leading-tight">
                {kalimatYakinSemua(usulanTerbuka)}
              </p>
              <button type="button" onClick={setujuiSemua}
                disabled={!usulanTerbuka.length || !!usulanSibuk}
                className="h-8 px-3 rounded-lg bg-emerald-600 text-white text-[11px] font-bold flex items-center gap-1.5 hover:bg-emerald-700 disabled:opacity-50 flex-shrink-0"
                data-testid="usulan-setujui-semua">
                {usulanSibuk === "semua"
                  ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  : <Check className="w-3.5 h-3.5" />}
                Yakin, Impor Semua
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bilah moderasi terpilih */}
      {moderasi && bolehModerasi && (
        <div className="bg-amber-500/10 border-b border-amber-500/40 px-2 py-1.5 flex items-center gap-1.5 flex-wrap">
          <span className="flex items-center gap-1.5 px-2 h-7 rounded-lg bg-amber-500 text-white text-[11px] font-bold flex-shrink-0">
            <MousePointerClick className="w-3 h-3" />{terpilih.size} terpilih
          </span>
          <span className="text-[11px] text-muted-foreground px-1 hidden sm:inline">Ketuk titik kolaborasi (teal) untuk pilih/lepas</span>
          <div className="flex-1" />
          <button type="button" onClick={() => setTerpilih(new Set())} disabled={terpilih.size === 0}
            className="h-7 px-2 rounded-lg border border-border text-[11px] font-medium text-foreground/80 flex items-center gap-1 hover:bg-muted disabled:opacity-50 flex-shrink-0">
            <Eraser className="w-3.5 h-3.5" />Kosongkan
          </button>
          <button type="button" onClick={hapusTerpilih} disabled={terpilih.size === 0}
            className="h-7 px-2.5 rounded-lg bg-red-600 text-white text-[11px] font-bold flex items-center gap-1 hover:bg-red-700 disabled:opacity-50 flex-shrink-0"
            data-testid="peta-kolab-hapus-terpilih">
            <Trash2 className="w-3.5 h-3.5" />Hapus ({terpilih.size})
          </button>
        </div>
      )}

      {/* Peta */}
      <div className="relative flex-1 min-h-0">
        <div ref={mapElRef} className="absolute inset-0 z-0" data-testid="peta-kolaborasi-map" />

        {/* Bacaan ALAT UKUR — kiri atas, di bawah kontrol zoom Leaflet. */}
        {ukurOn && (
          <div className="absolute left-2 top-2 z-[600] pointer-events-none" data-peta-panel="ukur">
            <div className="pointer-events-auto rounded-lg border border-amber-500/50 bg-background/95 backdrop-blur shadow-lg px-2.5 py-2 w-[13rem] max-w-[70vw]">
              <div className="flex items-center gap-1.5 mb-1">
                <Ruler className="w-3.5 h-3.5 text-amber-600 flex-shrink-0" />
                <span className="text-[11px] font-bold flex-1 truncate">Alat Ukur</span>
                <button type="button" onClick={() => setUkurOn(false)} aria-label="Tutup alat ukur"
                  className="w-5 h-5 rounded flex items-center justify-center hover:bg-muted min-w-0 min-h-0"
                  data-testid="peta-kolab-ukur-tutup"><X className="w-3 h-3" /></button>
              </div>
              {ukur.titik.length === 0 ? (
                <p className="text-[10px] text-muted-foreground leading-snug">
                  Ketuk peta untuk menandai titik. Klik kanan / tekan lama membatalkan satu titik.
                </p>
              ) : (
                <div className="space-y-0.5 text-[11px]">
                  <p className="flex justify-between gap-2"><span className="text-muted-foreground">Titik</span><b className="tabular-nums">{ukur.ringkas.jumlahTitik}</b></p>
                  <p className="flex justify-between gap-2"><span className="text-muted-foreground">Panjang</span><b className="tabular-nums" data-testid="peta-kolab-ukur-panjang">{ukur.ringkas.teksPanjang}</b></p>
                  {ukur.ringkas.teksLuas && (
                    <p className="flex justify-between gap-2"><span className="text-muted-foreground">Luas</span><b className="tabular-nums text-amber-700 dark:text-amber-400" data-testid="peta-kolab-ukur-luas">{ukur.ringkas.teksLuas}</b></p>
                  )}
                </div>
              )}
              {ukur.titik.length > 0 && (
                <div className="flex gap-1 mt-1.5">
                  <button type="button" onClick={ukur.undo} className="flex-1 h-6 rounded border border-border text-[10px] font-semibold hover:bg-muted min-w-0 min-h-0" data-testid="peta-kolab-ukur-undo">Batal 1</button>
                  <button type="button" onClick={ukur.bersihkan} className="flex-1 h-6 rounded border border-border text-[10px] font-semibold hover:bg-muted min-w-0 min-h-0" data-testid="peta-kolab-ukur-bersih">Kosongkan</button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Tombol Tambah Titik (FAB) */}
        {bolehTitik && (
          <button
            onClick={() => { setDipilih(null); if (modeTambah) { setModeTambah(false); } else { buangPreview(); setUkurOn(false); setModeTambah(true); toast.info("Ketuk peta untuk menaruh titik"); } }}
            aria-label={modeTambah ? "Batal tambah titik" : "Tambah titik"}
            title={modeTambah ? "Batal" : "Tambah titik kolaborasi"}
            className={`absolute bottom-5 right-4 z-[500] h-14 w-14 rounded-full shadow-lg flex items-center justify-center ${modeTambah ? "bg-red-600 text-white" : "bg-emerald-600 text-white"}`}
            data-testid="peta-tambah-titik"
          >
            {modeTambah ? <X className="w-6 h-6" /> : <Plus className="w-6 h-6" />}
          </button>
        )}
        {bolehTitik && modeTambah && (
          <div className="absolute bottom-20 left-1/2 -translate-x-1/2 z-[500] bg-slate-900/90 text-white text-[11px] px-3 py-1.5 rounded-full shadow">Ketuk lokasi di peta untuk menaruh titik</div>
        )}
      </div>

      {/* Legenda footer — TIDAK menutup kontrol zoom di dalam peta */}
      <div className="bg-card border-t border-border px-3 py-1.5 flex items-center gap-x-3 gap-y-1 flex-wrap">
        {Object.entries(STATUS_COLORS).map(([label, color]) => (
          <span key={label} className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <span className="w-2.5 h-2.5 rounded-full border border-white shadow" style={{ background: color }} />{label}
          </span>
        ))}
        {(bolehTitik || jmlKolab > 0) && <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
          <span className="w-2.5 h-2.5 rounded-full border border-white shadow" style={{ background: COLLAB_COLOR }} />Titik kolaborasi
        </span>}
        {(bolehKomentar || !!data?.komentar?.length) && <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
          <span className="w-3.5 h-3.5 rounded-full bg-slate-900 border border-white shadow flex items-center justify-center"><MessageSquare className="w-2 h-2 text-white" /></span>ada komentar
        </span>}
      </div>

      {/* Panel detail titik + komentar (bottom sheet) */}
      {dipilih && (
        <div className="absolute inset-x-0 bottom-0 z-[600] bg-card rounded-t-2xl shadow-2xl max-h-[62vh] flex flex-col border-t border-border" data-testid="peta-panel-titik">
          <div className="flex items-start gap-2 p-3 overflow-y-auto">
            <span className={`w-2.5 h-2.5 rounded-full mt-1.5 flex-shrink-0`} style={{ background: dipilih.jenis === "aset" ? (STATUS_COLORS[dipilih.status] || STATUS_DEFAULT) : COLLAB_COLOR }} />
            <div className="min-w-0 flex-1">
              {dipilih.jenis === "aset" ? (
                <>
                  <p className="text-sm font-bold text-foreground line-clamp-2">{dipilih.nama || "-"}</p>
                  <p className="text-[11px] text-muted-foreground truncate">{dipilih.kode || "-"}{dipilih.nup ? ` · NUP ${dipilih.nup}` : ""}</p>
                  {rambuDipilih && <div className="mt-2 space-y-1">
                    <p className="text-xs font-semibold">{ringkasanMarkerRambu(rambuDipilih)} · {rambuDipilih.jumlahDaun} daun</p>
                    {rambuDipilih.anggota.length > 1 && <select className="w-full min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-xs"
                      value={dipilih.id} aria-label="Aset rambu pada koordinat ini" data-testid="peta-kolab-rambu-anggota"
                      onChange={e => {
                        const aset = rambuDipilih.anggota.find(a => a.id === e.target.value);
                        if (aset) bukaDetailAset(aset);
                      }}>
                      {rambuDipilih.anggota.map(aset => <option key={aset.id} value={aset.id}>{aset.nama || aset.kode}{aset.nup ? ` · NUP ${aset.nup}` : ""}</option>)}
                    </select>}
                    {rambuDipilih.jumlahDaun > rambuDipilih.daun.length &&
                      <p className="text-[11px] text-muted-foreground">Marker menampilkan dua daun. Pilih aset untuk melihat catatan lainnya.</p>}
                    <div className="text-xs">
                      {labelArahMukaRambu(asetRambuDipilih).map((label, index) =>
                        <div key={label} className="flex items-center justify-between gap-1">
                          <span>{label}</span>
                          {index === 0 && <details className="peta-rambu-info">
                            <summary aria-label="Info arah muka rambu">ⓘ</summary>
                            <span className="peta-rambu-info-teks">{PETUNJUK_ARAH_MUKA_RAMBU}</span>
                          </details>}
                        </div>)}
                    </div>
                    {papanRambuAset(asetRambuDipilih, gambarRambuPublik).map(papan =>
                      <div key={papan.nomor} className="text-xs">
                        <p className="font-semibold">Papan tambahan daun {papan.nomor}</p>
                        {papan.teksPapan && <p className="whitespace-pre-wrap break-words" style={tataHurufPapan(papan.hurufPapan)}>{papan.teksPapan}</p>}
                        {papan.gambarPapan && <img className="h-8 w-12 object-contain" src={papan.gambarPapan} alt="Gambar papan tambahan" />}
                      </div>)}
                  </div>}
                  <div className="flex flex-wrap gap-1 mt-1.5">
                    {dipilih.status && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[9.5px] font-bold border" style={{ background: `${STATUS_COLORS[dipilih.status] || STATUS_DEFAULT}1a`, color: STATUS_COLORS[dipilih.status] || STATUS_DEFAULT, borderColor: `${STATUS_COLORS[dipilih.status] || STATUS_DEFAULT}40` }}>{dipilih.status}</span>
                    )}
                    {dipilih.kondisi && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[9.5px] font-bold border" style={{ background: `${CONDITION_COLORS[dipilih.kondisi] || STATUS_DEFAULT}1a`, color: CONDITION_COLORS[dipilih.kondisi] || STATUS_DEFAULT, borderColor: `${CONDITION_COLORS[dipilih.kondisi] || STATUS_DEFAULT}40` }}>{dipilih.kondisi}</span>
                    )}
                  </div>
                  {(() => {
                    const rows = [
                      ["Kategori", dipilih.kategori],
                      ["Merk/Tipe", [dipilih.merk, dipilih.tipe].filter((v) => String(v || "").trim()).join(" — ")],
                      ["Lokasi", dipilih.lokasi],
                    ].filter(([, v]) => String(v || "").trim());
                    return rows.length ? (
                      <div className="mt-2 pt-1.5 border-t border-border space-y-0.5">
                        {rows.map(([label, value]) => (
                          <div key={label} className="flex gap-2 text-[11px]">
                            <span className="flex-shrink-0 w-16 text-muted-foreground">{label}</span>
                            <span className="min-w-0 text-foreground/90 font-medium break-words">{value}</span>
                          </div>
                        ))}
                      </div>
                    ) : null;
                  })()}
                  {dipilih.jumlah_foto > 0 && (
                    <div className="mt-2 pt-1.5 border-t border-border">
                      <p className="text-[10px] text-muted-foreground mb-1 flex items-center gap-1"><ImageIcon className="w-3 h-3" />Foto ({dipilih.jumlah_foto}) — ketuk untuk lihat asli</p>
                      <div className="flex gap-1.5 overflow-x-auto pb-1">
                        {Array.from({ length: Math.min(dipilih.jumlah_foto, 8) }).map((_, i) => (
                          <button key={i} type="button"
                            onClick={() => setFotoView({ assetId: dipilih.id, jumlah: dipilih.jumlah_foto, index: i })}
                            className="relative w-14 h-14 flex-shrink-0 rounded-lg overflow-hidden border border-border bg-muted cursor-zoom-in"
                            title="Ketuk untuk lihat foto asli" data-testid={`peta-foto-thumb-${i}`}>
                            <FotoImg url={fotoUrl(dipilih.id, i, true)} className="w-full h-full object-cover" />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <p className="text-sm font-bold text-foreground line-clamp-2">{dipilih.nama_titik || "Titik kolaborasi"}</p>
                  {dipilih.keterangan && <p className="text-xs text-muted-foreground whitespace-pre-wrap break-words mt-0.5">{dipilih.keterangan}</p>}
                  {dipilih.oleh && <p className="text-[10px] text-muted-foreground/80 mt-1">oleh {dipilih.oleh}{dipilih.created_at ? ` · ${fmtWaktu(dipilih.created_at)}` : ""}</p>}
                </>
              )}
            </div>
            {bolehModerasi && dipilih.jenis === "titik" && (
              <button onClick={() => hapusKontribusi(dipilih.id)} title="Hapus titik ini" className="p-1.5 rounded-md hover:bg-red-50 dark:hover:bg-red-950 text-red-500 flex-shrink-0" data-testid="peta-kolab-hapus-titik"><Trash2 className="w-4 h-4" /></button>
            )}
            <button onClick={() => setDipilih(null)} className="p-1.5 rounded-md hover:bg-muted text-muted-foreground flex-shrink-0"><X className="w-4 h-4" /></button>
          </div>
          {(bolehKomentar || komentarUntuk.length > 0) && <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {komentarUntuk.length === 0 ? (
              <p className="text-xs text-muted-foreground/80 text-center py-4">Belum ada komentar di titik ini.</p>
            ) : komentarUntuk.map((k) => (
              <div key={k.id} className="bg-muted rounded-lg px-3 py-2 group relative">
                <p className="text-sm text-foreground/90 whitespace-pre-wrap break-words">{k.teks}</p>
                <p className="text-[10px] text-muted-foreground mt-1">{k.oleh} · {fmtWaktu(k.created_at)}</p>
                {bolehModerasi && (
                  <button onClick={() => hapusKontribusi(k.id)} title="Hapus komentar" className="absolute top-1.5 right-1.5 p-1 rounded-md text-red-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950"><Trash2 className="w-3.5 h-3.5" /></button>
                )}
              </div>
            ))}
          </div>}
          {bolehKomentar && (
            <div className="p-2 border-t border-border flex items-end gap-2">
              <textarea
                value={komentarTeks} onChange={(e) => setKomentarTeks(e.target.value)}
                rows={1} maxLength={1000} placeholder="Tulis komentar…"
                className="flex-1 resize-none rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring max-h-24"
                data-testid="peta-komentar-input"
              />
              <button onClick={kirimKomentar} disabled={kirim} className="h-10 w-10 rounded-lg bg-teal-700 text-white flex items-center justify-center flex-shrink-0 disabled:opacity-50" data-testid="peta-komentar-kirim">
                {kirim ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Form titik baru — bottom sheet (marker pratinjau tetap terlihat di peta) */}
      {bolehTitik && formTitik && (
        <div className="absolute inset-x-0 bottom-0 z-[650] bg-card rounded-t-2xl shadow-2xl border-t border-border p-4 space-y-3" data-testid="peta-titik-form">
          <div className="flex items-center justify-between">
            <p className="text-sm font-bold text-foreground flex items-center gap-1.5"><MapPin className="w-4 h-4 text-emerald-600" />Titik Kolaborasi Baru</p>
            <span className="text-[11px] text-muted-foreground font-mono">{formTitik.lat.toFixed(6)}, {formTitik.lng.toFixed(6)}</span>
          </div>
          <p className="text-[11px] text-muted-foreground -mt-1">Seret marker hijau di peta untuk menggeser titik.</p>
          <input
            autoFocus value={formTitik.nama_titik} maxLength={120}
            onChange={(e) => setFormTitik((f) => ({ ...f, nama_titik: e.target.value }))}
            placeholder="Nama/label titik *"
            className="w-full rounded-lg border border-border bg-background px-3 h-10 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500"
            data-testid="peta-titik-nama"
          />
          <textarea
            value={formTitik.keterangan} maxLength={1000} rows={2}
            onChange={(e) => setFormTitik((f) => ({ ...f, keterangan: e.target.value }))}
            placeholder="Keterangan (opsional)"
            className="w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-emerald-500"
          />
          <div className="flex flex-wrap gap-2 justify-end">
            <button onClick={() => { setFormTitik(null); buangPreview(); }} className="px-3 h-10 rounded-lg border border-border text-sm text-foreground/80">Batal</button>
            <button onClick={kirimTitik} disabled={kirim} className="px-4 h-10 rounded-lg bg-emerald-600 text-white text-sm font-semibold flex items-center gap-1.5 disabled:opacity-50" data-testid="peta-titik-simpan">
              {kirim ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}Tambah
            </button>
          </div>
        </div>
      )}

      {/* Foto layar penuh — HANYA foto ASLI (ketuk latar untuk tutup) */}
      {fotoView && (
        <div className="fixed inset-0 z-[900] bg-black flex items-center justify-center" onClick={() => setFotoView(null)} data-testid="peta-foto-fullscreen">
          <FotoImg key={`${fotoView.assetId}-${fotoView.index}`} url={fotoUrl(fotoView.assetId, fotoView.index, false)} alt="Foto aset" spinner
            className="max-w-full max-h-full object-contain select-none" onClick={(e) => e.stopPropagation()} />
          <button onClick={() => setFotoView(null)} aria-label="Tutup foto"
            className="absolute top-3 right-3 w-11 h-11 rounded-full bg-white/15 text-white flex items-center justify-center backdrop-blur hover:bg-white/25" data-testid="peta-foto-tutup">
            <X className="w-6 h-6" />
          </button>
          {fotoView.jumlah > 1 && (
            <>
              <button onClick={(e) => { e.stopPropagation(); setFotoView((v) => ({ ...v, index: (v.index - 1 + v.jumlah) % v.jumlah })); }}
                aria-label="Foto sebelumnya" className="absolute left-2 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-white/15 text-white flex items-center justify-center hover:bg-white/25">
                <ChevronLeft className="w-6 h-6" />
              </button>
              <button onClick={(e) => { e.stopPropagation(); setFotoView((v) => ({ ...v, index: (v.index + 1) % v.jumlah })); }}
                aria-label="Foto berikutnya" className="absolute right-2 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-white/15 text-white flex items-center justify-center hover:bg-white/25">
                <ChevronRight className="w-6 h-6" />
              </button>
              <div className="absolute bottom-4 left-1/2 -translate-x-1/2 text-white/90 text-xs bg-black/50 px-2.5 py-1 rounded-full">{fotoView.index + 1} / {fotoView.jumlah}</div>
            </>
          )}
        </div>
      )}

      {/* Dialog nama tamu */}
      {namaDialog && (
        <div className="fixed inset-0 z-[800] bg-black/40 flex items-center justify-center p-3">
          <div className="bg-card rounded-2xl w-full max-w-xs p-4 space-y-3 border border-border">
            <p className="text-sm font-bold text-foreground">Siapa nama Anda?</p>
            <p className="text-[11px] text-muted-foreground">Nama ini ditampilkan pada titik & komentar yang Anda tambahkan.</p>
            <input
              autoFocus value={namaDraf} maxLength={60}
              onChange={(e) => setNamaDraf(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") simpanNama(); }}
              placeholder="Nama Anda"
              className="w-full rounded-lg border border-border bg-background px-3 h-10 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              data-testid="peta-nama-input"
            />
            <div className="flex flex-wrap gap-2 justify-end">
              <button onClick={() => { setNamaDialog(false); penjaga.current.batalkan(); }} className="px-3 h-10 rounded-lg border border-border text-sm text-foreground/80">Batal</button>
              <button onClick={simpanNama} className="px-4 h-10 rounded-lg bg-teal-700 text-white text-sm font-semibold" data-testid="peta-nama-simpan">Lanjut</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
