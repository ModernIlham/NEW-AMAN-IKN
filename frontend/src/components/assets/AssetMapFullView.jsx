import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
// Clustering marker berdekatan (mudah diklik saat pin bertumpuk). CSS dasar
// wajib untuk animasi + kaki spiderfy; ikon cluster kita gaya sendiri
// (iconCreateFunction) sehingga Default.css sekadar cadangan aman.
import "leaflet.markercluster";
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
import axios from "axios";
import { MapPinned, RefreshCw, Loader2, Move, X, Filter, Download, Camera, Layers, ChevronDown, Boxes, MousePointerClick, CheckCheck, Eraser, PencilLine, SquareDashed, Share2, ImageIcon, Lock, LockOpen, LandPlot, Building2, Eye, EyeOff, Gauge, Ruler, Tag, Satellite } from "lucide-react";
import { toast } from "sonner";
import { compressImageFile } from "../../lib/imageCompression";
import {
  bahanGarisUsulan, GAYA_GARIS_USULAN, jarakMeter, ringkasGeser, teksJarak,
} from "../../lib/geserUsulan";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuRadioGroup, DropdownMenuRadioItem,
} from "../ui/dropdown-menu";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "../ui/select";
import { clearSnapshot, getSnapshotAssets } from "../../lib/offlineSnapshot";
import { downloadFileWithProgress } from "../../lib/downloadFile";
import { authMediaUrl } from "../../lib/mediaUrl";
import { CONDITION_COLORS, STATUS_COLORS } from "../../lib/warnaAset";
import { JARAK_DARI_MARKER, kotakLabel, pasangLebarLabel, pilihLabelTampil } from "../../lib/petaLabel";
import { parseKoordinat, punyaKoordinat } from "../../lib/koordinatAset";
import { opsiPinDesain } from "../../lib/markerPin";
import { pasangKlikClusterMaks } from "../../lib/klikClusterPeta";
import { pasangSpiralMarker } from "../../lib/spiralMarkerPeta";
import BidikArahRambu from "./BidikArahRambu";
import { aturZoomArahRambu, enkodeRambu, MAKS_JSON_RAMBU, formatArahMuka, kodeRambuTidakBersuar, konfigurasiRambu, labelArahMukaRambu, nilaiDesainPinAset, opsiMarkerRambu, papanRambuAset, perubahanTukarDaunRambu, PETUNJUK_ARAH_MUKA_RAMBU, susunMarkerRambu, tataHurufPapan } from "../../lib/markerRambu";
import { pasangLokasiSaya } from "../../lib/lokasiSayaPeta";
import { siapkanTitikAset, arahDerajat, mataAngin, cukupPresisi, AKURASI_TITIK_M, urlGoogleMaps } from "../../lib/asetTerdekat";
import { jarakMeter as jarakMeterTitik, formatJarak } from "../../lib/ukurPeta";
import PanelLapanganPeta, { buatTokoPosisi } from "./PanelLapanganPeta";
import { useBackGuard } from "../../hooks/useBackGuard";
import { useUkurPeta } from "../../hooks/useUkurPeta";
import { useJarakAntarPin } from "../../hooks/useJarakAntarPin";
import { useDenahSpasial } from "../../hooks/useDenahSpasial";
import { useLapisanCitra } from "../../hooks/useLapisanCitra";
import { pasangPetaDasar } from "../../lib/petaDasar";
import { bacaCitraAktif, simpanCitraAktif } from "../../lib/lapisanCitra";
import PanelCitraEksisting from "./PanelCitraEksisting";
import { warnaLevel, ordinalLantai } from "../../lib/spasialDenah";
import { labelDilepas } from "../../lib/labelRingkas";
import useLebarElemen from "../../hooks/useLebarElemen";
import Lightbox from "./PhotoLightboxLoader";
import { svgIkonKelompok } from "../../lib/kelompokOrang";
import useKelompokOrang, { bacaKelompok } from "../../hooks/useKelompokOrang";

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

function ubahKoordinatBaris(rows, assets, lat, lng) {
  const koordinat = { koordinat_latitude: lat, koordinat_longitude: lng };
  const dipindah = new Map(assets.map(row => [row.id, row]));
  const baru = rows.map(row => dipindah.delete(row.id) ? { ...row, ...koordinat } : row);
  return [...baru, ...Array.from(dipindah.values(), row => ({ ...row, ...koordinat }))];
}

// Batas aman jumlah id terpilih yang boleh dikirim di URL ekspor terseleksi
// (UUID ~37 char/id → di bawah 8KB request-line agar tak kena 414 di proxy).
const MAX_SELECTED_EXPORT = 200;

// Koordinat aset tersimpan sebagai string — parse toleran (koma desimal).
// Definisinya PINDAH ke lib/koordinatAset.js supaya peta dan penanda pin di
// daftar aset tak bisa berbeda pendapat tentang "aset ini sudah berkoordinat".
const parseCoord = parseKoordinat;

// Ikon SVG (garis, gaya lucide) untuk aksi lapangan di popup pin.
const svgIkon = (isi) => `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${isi}</svg>`;
const IKON_POPUP = {
  rambu: svgIkon('<path d="m12 2 9 9-9 9-9-9zM12 20v3m0-16v4m0 3v.1"/>'),
  sampul: svgIkon('<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-4 3 3 4-5 6 6"/>'),
  tukar: svgIkon('<path d="M3 7h18m-4-4 4 4-4 4M21 17H3m4-4-4 4 4 4"/>'),
  kompas: svgIkon('<circle cx="12" cy="12" r="10"/><path d="m16.24 7.76-1.8 5.41a2 2 0 0 1-1.27 1.27L7.76 16.24l1.8-5.41a2 2 0 0 1 1.27-1.27z"/>'),
  titik: svgIkon('<path d="M18 8c0 3.6-3.87 7.43-5.39 8.8a1 1 0 0 1-1.22 0C9.87 15.43 6 11.6 6 8a6 6 0 0 1 12 0"/><circle cx="12" cy="8" r="2"/><path d="M8.7 14H5a1 1 0 0 0-.95.68l-2 6A1 1 0 0 0 3 22h18a1 1 0 0 0 .95-1.32l-2-6A1 1 0 0 0 19 14h-3.7"/>'),
  bidik: svgIkon('<line x1="2" x2="5" y1="12" y2="12"/><line x1="19" x2="22" y1="12" y2="12"/><line x1="12" x2="12" y1="2" y2="5"/><line x1="12" x2="12" y1="19" y2="22"/><circle cx="12" cy="12" r="7"/>'),
  pin: svgIkon('<path d="M20 10c0 5-5.54 10.19-7.4 11.8a1 1 0 0 1-1.2 0C9.54 20.19 4 15 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>'),
  rute: svgIkon('<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>'),
};

// Data pengguna barang LENGKAP = nama pengguna + NIP/NIK terisi + BAST
// sudah terunggah → pin diberi border hijau.
function isPenggunaComplete(row) {
  return !!(String(row.user || "").trim()
    && String(row.pengguna_nip || "").trim()
    && String(row.bast_file_id || "").trim());
}

function rowHasPhoto(row) {
  return (Number(row.photo_count) || 0) > 0;
}

// Pin berwarna via divIcon — menghindari masalah path ikon default leaflet
// di bundler CRA, sekaligus memberi warna per status inventarisasi.
// Border hijau = data pengguna lengkap; badge kamera = aset punya foto.
// dihapus=true → pin abu-abu diberi TANDA SILANG merah (aset telah dihapus
// lewat tombol hapus di popup — pin dibiarkan tampil sebagai jejak visual).
function markerIcon(color, hasPhoto = false, complete = false, dihapus = false, selected = false) {
  if (dihapus) {
    return L.divIcon({
      className: "",
      html: `<div style="position:relative;width:22px;height:22px;opacity:.85">
        <div style="width:22px;height:22px;border-radius:50% 50% 50% 0;background:#94a3b8;transform:rotate(-45deg);border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.45)"></div>
        <svg width="26" height="26" viewBox="0 0 26 26" style="position:absolute;top:-4px;left:-2px;pointer-events:none">
          <line x1="4" y1="4" x2="22" y2="22" stroke="#fff" stroke-width="6" stroke-linecap="round"/>
          <line x1="22" y1="4" x2="4" y2="22" stroke="#fff" stroke-width="6" stroke-linecap="round"/>
          <line x1="4" y1="4" x2="22" y2="22" stroke="#dc2626" stroke-width="3.2" stroke-linecap="round"/>
          <line x1="22" y1="4" x2="4" y2="22" stroke="#dc2626" stroke-width="3.2" stroke-linecap="round"/>
        </svg>
      </div>`,
      iconSize: [22, 22],
      iconAnchor: [11, 22],
      popupAnchor: [0, -20],
    });
  }
  const border = selected ? "2.5px solid #fff" : complete ? "2.5px solid #16a34a" : "2px solid #fff";
  // Pin terpilih (mode seleksi): cincin oranye tebal + lencana centang agar
  // menonjol jelas di antara pin lain, tanpa mengubah warna status.
  const ring = selected
    ? "box-shadow:0 0 0 3px #f59e0b, 0 0 0 6px rgba(245,158,11,.35), 0 1px 5px rgba(0,0,0,.5)"
    : complete
      ? "box-shadow:0 0 0 1.5px #16a34a, 0 1px 4px rgba(0,0,0,.45)"
      : "box-shadow:0 1px 4px rgba(0,0,0,.45)";
  const badge = hasPhoto
    ? `<div style="position:absolute;top:-7px;right:-7px;width:14px;height:14px;border-radius:50%;background:#0f172a;border:1.5px solid #fff;display:flex;align-items:center;justify-content:center;">
         <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
       </div>`
    : "";
  const checkBadge = selected
    ? `<div style="position:absolute;bottom:-3px;left:-6px;width:15px;height:15px;border-radius:50%;background:#f59e0b;border:1.5px solid #fff;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 2px rgba(0,0,0,.4)">
         <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="4"><polyline points="20 6 9 17 4 12"/></svg>
       </div>`
    : "";
  return L.divIcon({
    className: "",
    html: `<div style="position:relative;width:22px;height:22px">
      <div style="width:22px;height:22px;border-radius:50% 50% 50% 0;background:${color};transform:rotate(-45deg);border:${border};${ring}"></div>
      ${badge}${checkBadge}
    </div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 22],
    popupAnchor: [0, -20],
  });
}

// ── DESIGN MARKER KEDUA (opsional, via toggle "Gaya Marker: Foto") ──────────
// Menampilkan SAMPUL foto aset DI DALAM marker agar langsung terlihat apa
// fotonya (mengikuti thumbnail_index sampul yang dipilih). Foto dimuat sebagai
// background-image: online = streaming 256px WebP (ter-cache browser), offline =
// thumbnail snapshot (data-URI). Klik marker TETAP membuka popup info yang SAMA
// (handler klik terpisah dari ikon). Border/cincin ikut status & seleksi seperti
// pin. Aset TANPA foto tetap memakai pin biasa (lihat assetMarkerIcon).
function photoMarkerIcon(row, { color, complete = false, selected = false } = {}) {
  const coverSrc = navigator.onLine
    ? authMediaUrl(`${API}/assets/${row.id}/photos/${row.thumbnail_index || 0}?v=${row.version || 1}&w=256`)
    : (row.thumbnail || "");
  // Sampul dimuat via <img loading="lazy"> (BUKAN background-image) → browser
  // MENUNDA fetch untuk marker di luar viewport. Teruji di real-Leaflet: marker
  // yang jauh dari tampilan TIDAK menembak request sampai digeser masuk. Ini
  // membatasi jumlah request & memori sampul meski clustering dimatikan (layer
  // biasa tak meng-cull) — background-image justru memuat SEMUA sekaligus.
  // onerror → sembunyikan img sehingga warna latar (status) tampil (degradasi
  // anggun tanpa ikon "gambar rusak"). src di-escape sebagai atribut HTML.
  const imgHtml = coverSrc
    ? `<img src="${esc(coverSrc)}" loading="lazy" decoding="async" alt="" onerror="this.style.display='none'" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover"/>`
    : "";
  const bc = selected ? "#f59e0b" : complete ? "#16a34a" : "#ffffff";
  const ring = selected
    ? "box-shadow:0 0 0 3px #f59e0b,0 0 0 6px rgba(245,158,11,.35),0 2px 6px rgba(0,0,0,.5)"
    : "box-shadow:0 2px 6px rgba(0,0,0,.5)";
  const checkBadge = selected
    ? `<div style="position:absolute;top:-6px;right:-6px;width:16px;height:16px;border-radius:50%;background:#f59e0b;border:1.5px solid #fff;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 2px rgba(0,0,0,.4)"><svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="4"><polyline points="20 6 9 17 4 12"/></svg></div>`
    : "";
  return L.divIcon({
    className: "",
    html: `<div style="position:relative;width:46px;height:54px">
      <div style="position:relative;width:46px;height:46px;border-radius:12px;overflow:hidden;border:3px solid ${bc};${ring};background-color:${color}">${imgHtml}</div>
      <div style="position:absolute;left:50%;top:43px;transform:translateX(-50%);width:0;height:0;border-left:7px solid transparent;border-right:7px solid transparent;border-top:9px solid ${bc}"></div>
      ${checkBadge}
    </div>`,
    iconSize: [46, 54],
    iconAnchor: [23, 54],
    popupAnchor: [0, -50],
  });
}

// Pilih ikon sesuai gaya marker aktif: "photo" + punya foto → marker foto;
// selain itu (termasuk aset tanpa foto) → pin berwarna seperti biasa.
function assetMarkerIcon(row, { color, hasPhoto, complete, selected, style, jmlKomentar = 0, rambu, offset }) {
  if (rambu) return L.divIcon(opsiMarkerRambu(rambu, { color, complete, selected, badge: jmlKomentar, offset }));
  const desain = opsiPinDesain(nilaiDesainPinAset(row.marker_pin), { color, hasPhoto, complete, selected, badge: jmlKomentar });
  if (desain && !(style === "photo" && hasPhoto)) return L.divIcon(desain);
  const dasar = (style === "photo" && hasPhoto)
    ? photoMarkerIcon(row, { color, complete, selected })
    : markerIcon(color, hasPhoto, complete, false, selected);
  if (!jmlKomentar) return dasar;
  // LENCANA KOMENTAR (mandat pemilik: "icon komentar di marker yang
  // dikomentari"). Ditempel di atas ikon dasar, bukan menggantikannya —
  // status/kondisi/foto tetap terbaca; komentar adalah lapisan tambahan.
  const isi = typeof dasar.options.html === "string" ? dasar.options.html : "";
  return L.divIcon({
    ...dasar.options,
    className: dasar.options.className || "",
    html: `<div style="position:relative">${isi}`
      + '<span style="position:absolute;top:-7px;right:-9px;min-width:15px;height:15px;padding:0 3px;border-radius:8px;background:#2563eb;color:#fff;'
      + 'font:700 9px/15px system-ui,sans-serif;text-align:center;border:1.5px solid #fff;box-shadow:0 1px 3px rgba(15,23,42,.4);display:flex;align-items:center;gap:1px;justify-content:center">'
      + '<svg width="7" height="7" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>'
      + `${jmlKomentar}</span></div>`,
  });
}

function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Grup marker ber-CLUSTER (pin mepet → gelembung ber-angka). Dibungkus factory
// supaya bisa dibangun ULANG saat pengguna men-toggle cluster on/off. Radius
// kecil (44 px ≈ ukuran pin) → hanya pin yang benar-benar berdekatan yang
// dikelompokkan; klik cluster → perbesar ke anggota; zoom maks / hover cluster
// rapat → spiderfy (dikipas) agar tiap pin bisa diklik.
function buildClusterLayer(map) {
  const layer = L.markerClusterGroup({
    maxClusterRadius: 44,
    spiderfyOnMaxZoom: true,
    showCoverageOnHover: false,
    zoomToBoundsOnClick: true,
    removeOutsideVisibleBounds: true,
    chunkedLoading: true,
    iconCreateFunction: (cluster) => {
      const n = cluster.getChildCount();
      const size = n < 10 ? 34 : n < 100 ? 40 : 46;
      return L.divIcon({
        html: `<div style="width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;`
          + `border-radius:9999px;background:rgba(37,99,235,.92);color:#fff;font:700 12px system-ui,sans-serif;`
          + `border:2px solid #fff;box-shadow:0 1px 4px rgba(15,23,42,.4)">${n}</div>`,
        className: "aman-cluster",
        iconSize: [size, size],
      });
    },
  });
  // Spiderfy saat hover — pin bertindih (koordinat sama/nyaris) tak bisa dipisah
  // dengan memperbesar; hover cluster RAPAT (rentang <60 px) / zoom maks → kipas.
  layer.on("clustermouseover", (e) => {
    const cl = e.layer;
    if (!cl || cl._spiderfied || map.getZoom() >= map.getMaxZoom()
        || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    const n = cl.getChildCount();
    if (n < 2 || n > 15) return;
    try {
      const b = cl.getBounds();
      const nw = map.latLngToLayerPoint(b.getNorthWest());
      const se = map.latLngToLayerPoint(b.getSouthEast());
      const spanPx = Math.max(Math.abs(se.x - nw.x), Math.abs(se.y - nw.y));
      if (spanPx < 60) cl.spiderfy();
    } catch { /* bounds belum siap — abaikan */ }
  });
  return pasangKlikClusterMaks(pasangSpiralMarker(layer), map);
}

/**
 * Peta Aset — LEMBAR di halaman utama (menggantikan area baris data saat
 * terbuka). Header, mode Dashboard/Inventarisasi, dan toolbar filter tetap
 * tampil di atasnya; form tambah/edit aset tetap bisa terbuka di sampingnya
 * (desktop) atau di atasnya (HP) — selesai edit kembali ke peta.
 *
 * - Mengikuti filter aktif (search + kategori + filter lanjutan) — online via
 *   GET /assets, offline via snapshot + clientFilter yang sama dengan daftar.
 * - Filter "Barang Serupa" bawaan: kelompok (kode+nama, ≥2 unit) diturunkan
 *   dari data peta sendiri sehingga jalan juga saat offline.
 * - Pin digeser (bila boleh edit) → koordinat tersimpan otomatis.
 * - Satu popup per pin (tanpa tooltip ganda). Back HP menutup peta.
 */
const AssetMapFullView = memo(function AssetMapFullView({
  activityId,
  ownerId,
  activityName = "",
  onClose,
  canEdit = false,
  onEditAsset,        // (row) => void — buka form edit (peta TETAP terbuka)
  onAssetUpdated,
  onDeleteAsset,      // async (id) => bool — hapus aset (konfirmasi di pemanggil)
  onSaveMarkerStyle,
  onSaveGroupCoords,
  onSaveCoords,       // (row, lat, lng) => Promise — selesai setelah antrean lokal tersimpan
  buildParams,        // () => URLSearchParams — filter aktif dashboard (tanpa page)
  clientFilter,       // (rows) => rows — filter yang sama utk data snapshot offline
  fitKey = "",        // berubah → peta DIBAWA ke hasil (lihat catatan di bawah)
  activeFilterCount = 0,
  selectedIds = null, // Set<id> aset terpilih di daftar → peta & ekspor hanya ini
  onQuickAdd,         // (lat, lng, nama) => void — tambah cepat aset di titik peta
  onSelectionChange,  // (updater|Set) => void — ubah himpunan aset terpilih (map→daftar)
  onBatchEditSelected,// () => void — tutup peta & buka Edit Massal utk aset terpilih
  onShare,            // (lingkup) => void — buka dialog Bagikan Peta Kolaboratif
  asetTujuan,         // aset yang diklik dari daftar atau galeri
  revisiRambu = 0,
  visible = true,     // KEEP-ALIVE: komponen tetap ter-mount saat pindah mode; saat
                      // disembunyikan (display:none) ukuran Leaflet jadi 0 → panggil
                      // invalidateSize saat tampil lagi agar tak abu-abu/terpotong.
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const lokasiSayaRef = useRef(null);
  // Posisi "Lokasi Anda" terakhir (null bila mati) — dibaca panel aset
  // terdekat & popup pin TANPA me-render ulang komponen peta tiap fix GPS.
  const tokoPosisiRef = useRef(null);
  if (!tokoPosisiRef.current) tokoPosisiRef.current = buatTokoPosisi();
  const layerRef = useRef(null);         // L.LayerGroup pin
  const markersRef = useRef(new Map());  // id -> { marker, row, lat, lng, iconKey, draggable }
  const markerIdAsetRef = useRef(new Map());
  const revisiRambuDimuatRef = useRef(revisiRambu);
  const fokusTerakhirRef = useRef(null);
  const didFitRef = useRef(false);       // fitBounds hanya saat muat pertama / ganti kelompok
  const mintaFitRef = useRef(false);     // pencarian berubah → bawa tampilan ke hasilnya
  const fitKeyRef = useRef(fitKey);      // nilai fitKey yang sudah ditindaklanjuti
  const firstLoadRef = useRef(true);     // auto-fit HANYA saat peta pertama dibuka (bukan tiap reload/seleksi)
  const scaleInfoElRef = useRef(null);   // elemen info skala/zoom (diperbarui saat zoom)
  const onPhotoClickRef = useRef(null);  // dipanggil DOM popup → buka lightbox foto
  const [lightboxRow, setLightboxRow] = useState(null); // aset yang fotonya dibuka
  // Alat UKUR (jarak & luas). Perhitungan geodesik ada di lib/ukurPeta.js.
  const [ukurOn, setUkurOn] = useState(false);
  // Ref kembar utk penangan contextmenu peta (dipasang sekali di efek init):
  // saat mengukur, klik kanan = UNDO titik — popup "+Tambah aset" tak boleh
  // ikut terbuka di atasnya.
  const ukurOnRef = useRef(false);
  useEffect(() => { ukurOnRef.current = ukurOn; }, [ukurOn]);
  const [rows, setRows] = useState([]);
  // Kelompok pengguna tiap aset di peta (PGW-08) — ditanyakan bersama,
  // dibaca saat popup dibuka (popup dibangun lambat oleh Leaflet).
  useKelompokOrang(useMemo(() => rows.map((r) => r.pengguna_nip), [rows]));
  const [total, setTotal] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  // Pemicu muat ulang bayangan usulan geser. HARUS dideklarasikan di ATAS efek
  // yang memakainya: isi dependency array dibaca saat badan komponen berjalan,
  // bukan nanti saat efeknya dijalankan — merujuk const yang dideklarasikan di
  // bawah membuat komponen mati sebelum render (TDZ), bukan sekadar salah nilai.
  const [geserVersi, setGeserVersi] = useState(0);
  const [groupKey, setGroupKey] = useState("__semua__"); // filter Barang Serupa
  const [clusterOn, setClusterOn] = useState(true); // kelompokkan pin berdekatan
  const clusterOnRef = useRef(true);
  // Gaya marker: "pin" (design 1, bawaan — dipertahankan) ↔ "photo" (design 2,
  // sampul foto di dalam marker). Disimpan agar pilihan bertahan antar sesi.
  const [markerStyle, setMarkerStyle] = useState(() => {
    try { return localStorage.getItem("aman_map_marker_style") === "photo" ? "photo" : "pin"; }
    catch { return "pin"; }
  });
  useEffect(() => {
    try { localStorage.setItem("aman_map_marker_style", markerStyle); } catch { /* storage diblokir */ }
  }, [markerStyle]);
  // Label nama aset di samping marker. Mati secara bawaan: pada peta padat,
  // label yang menyala tanpa diminta menutupi petanya sendiri.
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
  // ── Lapisan DENAH (poligon kawasan → gedung → ruangan) ──
  // Mati secara bawaan: satker yang belum memetakan denah tak perlu menanggung
  // request tambahan tiap geser peta. Pilihan disimpan antar sesi.
  const [denahOn, setDenahOn] = useState(() => {
    try { return localStorage.getItem("aman_map_denah") === "1"; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem("aman_map_denah", denahOn ? "1" : "0"); } catch { /* storage diblokir */ }
  }, [denahOn]);
  // Instance Leaflet baru ada SETELAH efek init berjalan; state ini yang
  // memberi tahu hook denah bahwa peta siap dipasangi layer.
  const [petaSiap, setPetaSiap] = useState(false);
  // Panel Lapis Denah & legenda DILIPAT secara bawaan di layar sempit.
  //
  // Keduanya melayang/menempel di sekitar peta dan, digabung dengan toolbar,
  // memakan lebih banyak ruang daripada petanya sendiri di HP — padahal isinya
  // rujukan yang dibaca sekali-sekali, bukan kendali yang dipakai terus. Di
  // layar >= sm keduanya tetap terbuka apa adanya.
  const [panelDenahBuka, setPanelDenahBuka] = useState(() => {
    try { return window.matchMedia("(min-width: 640px)").matches; } catch { return true; }
  });
  const [legendaBuka, setLegendaBuka] = useState(false);
  const denah = useDenahSpasial(petaSiap ? mapRef.current : null, { aktif: denahOn });
  // ── Lapisan CITRA EKSISTING (foto udara terbaru di atas OSM) ──
  // Mati secara bawaan; saat mati tak ada satu permintaan pun. Pilihan disimpan
  // per perangkat dan dipakai bersama peta lain (lib/lapisanCitra).
  const [citraOn, setCitraOn] = useState(() => bacaCitraAktif());
  useEffect(() => { simpanCitraAktif(citraOn); }, [citraOn]);
  const [panelCitraBuka, setPanelCitraBuka] = useState(() => {
    try { return window.matchMedia("(min-width: 640px)").matches; } catch { return true; }
  });
  const citra = useLapisanCitra(petaSiap ? mapRef.current : null, { aktif: citraOn });
  // Kunci geser marker: default TERKUNCI agar sekadar melihat peta (di layar
  // sentuh maupun mouse) tak sengaja menggeser koordinat aset yang sudah ada.
  // Buka (satu ketuk) hanya saat ingin membetulkan posisi. SENGAJA tak disimpan
  // antar sesi — tiap peta dibuka kembali terkunci demi keamanan (cegah "lupa
  // masih terbuka"). Hanya relevan bila pengguna memang boleh mengedit (canEdit).
  const [dragUnlocked, setDragUnlocked] = useState(false);
  const canDrag = canEdit && dragUnlocked;
  const jarakPinRef = useJarakAntarPin(mapRef, markersRef, canDrag && visible && !ukurOn);
  // Mode Seleksi: klik/ketuk pin = pilih/lepas (bukan buka popup); Shift+seret
  // (PC) atau tombol "Pilih Area" (HP) = kotak seleksi. Hanya bila pemanggil
  // memberi onSelectionChange (butuh izin ubah). Terhubung ke selectedIds daftar.
  const canSelect = typeof onSelectionChange === "function";
  const [selectMode, setSelectMode] = useState(false);
  const [drawArea, setDrawArea] = useState(false); // HP: gambar kotak seleksi 1×
  const selectModeRef = useRef(false);
  const drawAreaRef = useRef(false);
  const mapWrapRef = useRef(null);       // pembungkus ber-posisi utk overlay kotak
  useEffect(() => { selectModeRef.current = selectMode; }, [selectMode]);
  useEffect(() => { drawAreaRef.current = drawArea; }, [drawArea]);
  // Guard staleness: hanya hasil load TERBARU yang boleh menulis state —
  // load lama (loop multi-halaman) bisa selesai SETELAH load baru.
  const loadSeqRef = useRef(0);

  // Callback disimpan di ref agar marker tidak dibangun ulang hanya karena
  // identitas arrow function induk berubah tiap render.
  const onEditRef = useRef(onEditAsset);
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;
  const panduRef = useRef(null);   // (row) => void — mulai memandu ke aset
  const setTitikRef = useRef(null); // (row) => bool — titik aset = lokasi saya
  const onDeleteRef = useRef(onDeleteAsset);
  const simpanGayaRef = useRef(onSaveMarkerStyle);
  const pindahPopupRef = useRef(null);
  const pindahJejakRef = useRef(null);
  const gayaDisimpanRef = useRef(new Set());
  const [bidikanRambu, setBidikanRambu] = useState(null);
  useEffect(() => {
    if (!visible || !canEdit) setBidikanRambu(null);
  }, [visible, canEdit]);
  useEffect(() => { simpanGayaRef.current = onSaveMarkerStyle; }, [onSaveMarkerStyle]);
  const onSaveRef = useRef(onSaveCoords);
  const onSaveGroupRef = useRef(onSaveGroupCoords);
  const deletedIdsRef = useRef(new Set()); // id aset terhapus → pin diberi tanda silang
  const onCloseRef = useRef(onClose);
  const onQuickAddRef = useRef(onQuickAdd);
  // Komentar lapangan hasil impor usulan kolaborasi, dikelompokkan per aset.
  // Disimpan di REF (bukan state): popup Leaflet dibangun sebagai DOM di luar
  // pohon React, jadi ia membaca nilai TERBARU saat dibuka — sementara membuat
  // ulang seluruh marker hanya karena satu komentar berubah akan mematikan
  // popup yang sedang terbuka dan drag yang sedang berjalan.
  const komentarRef = useRef({});
  const onHapusKomentarRef = useRef(null);
  useEffect(() => { onEditRef.current = onEditAsset; onDeleteRef.current = onDeleteAsset; onSaveRef.current = onSaveCoords; onSaveGroupRef.current = onSaveGroupCoords; onCloseRef.current = onClose; onQuickAddRef.current = onQuickAdd; });

  // Ambil komentar sekali per kegiatan. Gagal = diam: komentar lapangan itu
  // tambahan, bukan syarat peta bisa dipakai.
  const [komentarVersi, setKomentarVersi] = useState(0);
  useEffect(() => {
    let batal = false;
    if (!activityId) { komentarRef.current = {}; return undefined; }
    (async () => {
      try {
        const r = await axios.get(`${API}/aset/komentar`, {
          params: { activity_id: activityId }, timeout: 15000,
        });
        if (batal) return;
        komentarRef.current = r.data?.per_aset || {};
        setKomentarVersi((v) => v + 1);   // picu gambar ulang lencana
      } catch { /* peta tetap jalan tanpa komentar */ }
    })();
    return () => { batal = true; };
  }, [activityId]);

  // ── Bayangan usulan GESER dari peta kolaborasi ────────────────────────
  // Mandat pemilik: perubahan itu "dapat dilihat juga melalui peta asli".
  // Petugas melihat garis putus-putus + marker transparan tanpa perlu membuka
  // tautan peta kolaborasi. Yang digambar HANYA usulan yang masih menunggu —
  // yang sudah disetujui asetnya memang sudah pindah, jadi bayangannya harus
  // hilang, bukan menyisakan garis ke posisi lama selamanya.
  const geserLayerRef = useRef(null);
  useEffect(() => {
    let batal = false;
    const map = mapRef.current;
    if (!activityId || !map) return undefined;
    (async () => {
      let items = [];
      try {
        const r = await axios.get(`${API}/aset/usulan-geser`, {
          params: { activity_id: activityId }, timeout: 15000,
        });
        items = r.data?.items || [];
      } catch { return; }   // peta tetap jalan tanpa bayangan usulan
      if (batal || !mapRef.current) return;
      if (!geserLayerRef.current) geserLayerRef.current = L.layerGroup().addTo(mapRef.current);
      const lapis = geserLayerRef.current;
      lapis.clearLayers();
      items.forEach((u) => {
        const bahan = bahanGarisUsulan(u);
        if (!bahan) return;
        if (bahan.garis) lapis.addLayer(L.polyline(bahan.garis, GAYA_GARIS_USULAN));
        const r2 = ringkasGeser(u);
        const jarak = teksJarak(jarakMeter(u.lat_asal, u.lng_asal, u.lat, u.lng));
        const ikon = L.divIcon({
          className: "",
          html: '<div style="opacity:.55;width:22px;height:22px">'
            + '<div style="width:22px;height:22px;border-radius:50% 50% 50% 0;background:#0d9488;'
            + 'transform:rotate(-45deg);border:2px dashed #fff;box-shadow:0 1px 4px rgba(0,0,0,.35)"></div>'
            + "</div>",
          iconSize: [22, 22], iconAnchor: [11, 22], popupAnchor: [0, -20],
        });
        const m = L.marker(bahan.bayangan, { icon: ikon });
        m.bindPopup(
          `<div style="font:12px system-ui,sans-serif;min-width:180px">`
          + `<b>Usulan pindah dari lapangan</b><br/>${esc(r2.nama)}`
          + (r2.identitas ? `<br/><span style="color:#64748b;font-size:10.5px">${esc(r2.identitas)}</span>` : "")
          + `<br/><span style="color:#64748b;font-size:10.5px">oleh ${esc(r2.oleh)}`
          + (jarak ? ` · ${jarak}` : "") + `</span>`
          + `<br/><span style="color:#b45309;font-size:10.5px">Setujui dari peta kolaborasi untuk memindahkannya.</span></div>`);
        lapis.addLayer(m);
      });
    })();
    return () => { batal = true; };
    // Sengaja TIDAK ikut filter daftar aset: usulan geser bukan hasil
    // pencarian, dan menyegarkannya tiap ketikan filter hanya menambah
    // permintaan tanpa mengubah apa pun yang tampil.
  }, [activityId, geserVersi]);

  useEffect(() => {
    onHapusKomentarRef.current = !canEdit ? null : async (komentarId, assetId) => {
      try {
        await axios.delete(`${API}/aset/komentar/${komentarId}`);
        const sisa = (komentarRef.current[assetId] || [])
          .filter((k) => k.id !== komentarId);
        komentarRef.current = { ...komentarRef.current, [assetId]: sisa };
        setKomentarVersi((v) => v + 1);
        toast.success("Komentar dihapus");
        return true;
      } catch (e) {
        toast.error(e?.response?.data?.detail || "Gagal menghapus komentar");
        return false;
      }
    };
  }, [canEdit]);
  onPhotoClickRef.current = (row) => setLightboxRow(row);

  // Alat ukur: klik menambah titik, klik-kanan/Backspace membatalkan satu titik,
  // Escape mengosongkan. Lapisannya dibuang otomatis saat mode dimatikan.
  const ukur = useUkurPeta(mapRef, { aktif: ukurOn });

  // Back HP menutup lembar peta (kembali ke baris data), bukan keluar app.
  useBackGuard(useCallback(() => onCloseRef.current?.(), []));

  const load = useCallback(async () => {
    if (!activityId) return;
    const seq = ++loadSeqRef.current;
    const fresh = () => seq === loadSeqRef.current;
    setLoading(true);
    try {
      const byId = new Map(); // dedupe id — halaman bisa tumpang-tindih saat data berubah di tengah paging
      let serverTotal = 0;
      let hitCap = false;
      if (navigator.onLine) {
        // Data MENGIKUTI FILTER AKTIF: query yang sama dengan daftar aset,
        // dipaging sampai habis (page_size maks server = 500, plafon 50k).
        for (let page = 1; page <= 100; page++) {
          const params = buildParams ? buildParams() : new URLSearchParams();
          params.set("page", String(page));
          params.set("page_size", "500");
          params.set("sort_by", "newest");
          const r = await axios.get(`${API}/assets?${params.toString()}`);
          if (!fresh()) return; // hasil basi — load baru sudah berjalan
          const items = r.data?.items || [];
          for (const it of items) { if (it && it.id) byId.set(it.id, it); }
          serverTotal = r.data?.total || 0;
          if (page >= (r.data?.total_pages || 1) || items.length === 0) break;
          if (page === 100) hitCap = true;
        }
      } else {
        const cached = await getSnapshotAssets(activityId, ownerId);
        if (!fresh()) return;
        const filtered = clientFilter ? clientFilter(cached || []) : cached || [];
        for (const it of filtered) { if (it && it.id) byId.set(it.id, it); }
        serverTotal = filtered.length;
      }
      const all = Array.from(byId.values());
      setTotal(Math.max(serverTotal, all.length));
      setTruncated(hitCap || all.length < serverTotal); // paging terpotong → beri tahu
      // Permintaan "bawa ke hasil" DIKONSUMSI DI SINI, bukan saat kata kunci
      // berubah. Kalau dikonsumsi lebih awal, sinkron marker sempat berjalan
      // dengan baris LAMA, memakai jatah fit-nya di sana, lalu hasil pencarian
      // yang sebenarnya tiba tanpa perpindahan tampilan.
      if (mintaFitRef.current) { mintaFitRef.current = false; didFitRef.current = false; }
      setRows(all.filter((a) => parseCoord(a.koordinat_latitude) !== null && parseCoord(a.koordinat_longitude) !== null));
      setLoadedOnce(true);
    } catch (error) {
      if (!fresh()) return;
      if ([401, 403].includes(error?.response?.status)) {
        void clearSnapshot(activityId, ownerId);
        setRows([]);
        setTotal(0);
        setTruncated(false);
        setLightboxRow(null);
        toast.error("Akses ke data peta ditolak");
        return;
      }
      // Jaringan gagal di tengah — snapshot lokal (dengan filter yang sama)
      try {
        const cached = await getSnapshotAssets(activityId, ownerId);
        if (!fresh()) return;
        if (!cached) throw new Error("Snapshot peta tidak tersedia untuk akun ini");
        const filtered = clientFilter ? clientFilter(cached) : cached;
        setTotal(filtered.length);
        setTruncated(false);
        if (mintaFitRef.current) { mintaFitRef.current = false; didFitRef.current = false; }
        setRows(filtered.filter((a) => parseCoord(a.koordinat_latitude) !== null && parseCoord(a.koordinat_longitude) !== null));
        setLoadedOnce(true);
        toast.info("Peta memakai data snapshot offline");
      } catch {
        if (fresh()) toast.error("Gagal memuat data peta");
      }
    } finally {
      if (fresh()) setLoading(false);
    }
  }, [activityId, ownerId, buildParams, clientFilter]);

  // Muat data saat lembar peta dibuka & saat filter berubah. Auto-fit HANYA
  // pada muat PERTAMA — reload berikutnya (mis. filter berubah) TIDAK memindah
  // view agar posisi/zoom pengguna tetap. Refit manual tetap tersedia lewat
  // "Muat Ulang" & ganti kelompok (yang menyetel didFitRef=false sendiri).
  useEffect(() => {
    if (firstLoadRef.current) { didFitRef.current = false; firstLoadRef.current = false; }
    load();
  }, [load]);

  useEffect(() => {
    if (!visible || revisiRambuDimuatRef.current === revisiRambu) return;
    revisiRambuDimuatRef.current = revisiRambu;
    load();
  }, [load, revisiRambu, visible]);

  // ── Pencarian HARUS membawa tampilan ke hasilnya ──────────────────────────
  // Laporan lapangan: "mengetik di kotak cari tidak berdampak di halaman peta".
  // Datanya sebenarnya SUDAH tersaring — `buildParams` ikut membawa kata kunci
  // dan pin yang tak lolos memang dibuang. Yang tidak terjadi adalah
  // perpindahan tampilan: `didFitRef` sengaja hanya di-reset pada muat pertama
  // agar posisi/zoom pengguna tak diacak tiap reload. Akibatnya, di peta yang
  // sudah diperbesar, satu-satunya pin yang cocok berada JAUH DI LUAR layar —
  // dan dari kursi pengguna itu tak bisa dibedakan dari "pencarian tak jalan".
  //
  // Mencari adalah pengecualian yang sah: pengguna menyebut apa yang dituju,
  // jadi antarkan ke sana. Filter lain (kategori/lanjutan) tetap TIDAK
  // memindahkan tampilan.
  useEffect(() => {
    if (fitKeyRef.current === fitKey) return;
    fitKeyRef.current = fitKey;
    mintaFitRef.current = true;
  }, [fitKey]);

  // Unduh titik peta (KML/KMZ/SHP) lengkap dengan atribut — memakai filter
  // aktif yang SAMA dengan peta/daftar (endpoint /export/geo).
  const downloadGeo = useCallback((fmt) => {
    const params = buildParams ? buildParams() : new URLSearchParams();
    params.set("format", fmt);
    // Ada aset terpilih → ekspor HANYA yang terpilih (irisan filter ∩ pilihan).
    if (selectedIds && selectedIds.size > 0) {
      if (selectedIds.size > MAX_SELECTED_EXPORT) {
        toast.error(`Terlalu banyak aset terpilih untuk ekspor terseleksi (maks ${MAX_SELECTED_EXPORT}). Persempit pilihan, atau kosongkan seleksi untuk ekspor sesuai filter.`);
        return;
      }
      params.set("ids", Array.from(selectedIds).join(","));
    }
    const ext = fmt === "shp" ? "zip" : fmt;
    const fname = `peta_aset.${ext}`;
    downloadFileWithProgress(`${API}/export/geo?${params.toString()}`, fname, {
      label: `Peta Aset (${fmt.toUpperCase()})`,
      timeoutMessage: "Ekspor peta terlalu lama — coba persempit filter",
    }).catch(() => {});
  }, [buildParams, selectedIds]);

  // Kelompok Barang Serupa diturunkan dari data peta (kode+nama, ≥2 unit) —
  // ikut filter aktif dan tetap tersedia saat offline.
  const groups = useMemo(() => {
    const byKey = new Map();
    for (const r of rows) {
      const key = `${r.asset_code || ""}||${r.asset_name || ""}`;
      const g = byKey.get(key) || { key, code: r.asset_code || "-", name: r.asset_name || "-", count: 0 };
      g.count += 1;
      byKey.set(key, g);
    }
    // Tampilkan SEMUA kelompok terdeteksi (tak dibatasi) — daftar bisa digulir.
    // Dulu di-`slice(0, 100)` sehingga kelompok terbanyak-ke-101 dst. tak muncul.
    return Array.from(byKey.values()).filter((g) => g.count >= 2)
      .sort((a, b) => b.count - a.count);
  }, [rows]);

  // Baris yang tampil = baris peta, disaring: seleksi (bila ada) lalu kelompok
  // Barang Serupa. Ada aset terpilih di daftar → peta HANYA menampilkan pin
  // aset terpilih tersebut (juga berpengaruh ke unduh GIS terseleksi).
  const hasSelection = !!(selectedIds && selectedIds.size > 0);
  const selCount = selectedIds ? selectedIds.size : 0;
  const displayRows = useMemo(() => {
    let base = rows;
    // Di luar Mode Seleksi, seleksi daftar MENYARING peta (tampilkan yang
    // terpilih saja). Di dalam Mode Seleksi, tampilkan SEMUA agar pin lain
    // masih bisa ditambahkan/dilepas (yang terpilih ditandai cincin oranye).
    if (!selectMode && selectedIds && selectedIds.size > 0) base = rows.filter((r) => selectedIds.has(r.id));
    if (groupKey === "__semua__") return base;
    return base.filter((r) => `${r.asset_code || ""}||${r.asset_name || ""}` === groupKey);
  }, [rows, groupKey, selectedIds, selectMode]);

  // Titik yang diklik bisa ditampilkan segera dari data daftar, termasuk saat
  // peta masih memuat atau pin tersaring oleh seleksi dan Barang Serupa.
  const barisMarker = useMemo(() => {
    if (!visible || !asetTujuan || !punyaKoordinat(asetTujuan)) return displayRows;
    const dariPeta = rows.find((row) => row.id === asetTujuan.id);
    const tujuan = dariPeta && (dariPeta.version ?? 0) >= (asetTujuan.version ?? 0) ? dariPeta : asetTujuan;
    const tampil = displayRows.find((row) => row.id === tujuan.id);
    if (tampil === tujuan) return displayRows;
    return tampil
      ? displayRows.map((row) => row.id === tujuan.id ? tujuan : row)
      : [...displayRows, tujuan];
  }, [visible, rows, displayRows, asetTujuan]);

  // Titik siap-hitung untuk panel Aset Terdekat (sekali per perubahan data).
  const titikTerdekat = useMemo(() => siapkanTitikAset(displayRows), [displayRows]);
  // Bawa peta ke pin aset lalu buka popup-nya (cluster dibuka bila perlu).
  const fokusAset = useCallback((row, { pusatkan = false, masihAktif } = {}) => {
    const map = mapRef.current;
    const key = markerIdAsetRef.current.get(row.id) ?? row.id;
    const entry = markersRef.current.get(key);
    if (!map || !entry || entry.deleted) return;
    lokasiSayaRef.current?.berhentiMengikuti();
    const layer = layerRef.current;
    const dikelompokkan = typeof layer?.zoomToShowLayer === "function" && layer.hasLayer(entry.marker);
    if (pusatkan) {
      map.closePopup();
      map.setView([entry.lat, entry.lng], 18, { animate: false, reset: true });
    } else if (!dikelompokkan) {
      map.setView([entry.lat, entry.lng], Math.max(map.getZoom(), 18));
    }
    const bukaPopup = () => {
      if (masihAktif && !masihAktif()) return;
      const terkini = markerIdAsetRef.current.get(row.id) ?? row.id;
      if (markersRef.current.get(terkini) !== entry || entry.deleted) return;
      entry.popupAssetId = row.id;
      entry.marker.openPopup();
      entry.marker.getPopup()?.update();
    };
    if (dikelompokkan) layer.zoomToShowLayer(entry.marker, bukaPopup);
    else bukaPopup();
  }, []);


  // ── Lingkup yang dibagikan ────────────────────────────────────────────
  //
  // Yang dibagikan adalah titik yang BENAR-BENAR TAMPIL di peta saat tombol
  // ditekan — `displayRows`, yang sudah memuat filter server, seleksi daftar,
  // dan kelompok Barang Serupa sekaligus. Menyusun ulang aturannya di sini
  // akan membuat "yang dibagikan" perlahan menyimpang dari "yang terlihat",
  // dan penyimpangan itu tak akan terlihat sampai seseorang membuka tautannya.
  //
  // Tanpa penyempit apa pun, `ids` sengaja dikosongkan: tautan tetap HIDUP —
  // aset yang ditambahkan sesudahnya ikut tampil, persis perilaku selama ini.
  const lingkupBagikan = useCallback(() => {
    const disempitkan = hasSelection || activeFilterCount > 0
      || groupKey !== "__semua__";
    return {
      ids: disempitkan ? displayRows.map((r) => r.id) : null,
      jumlah: displayRows.length,
      total,
      disempitkan,
      // Paging terpotong → `rows` belum memuat semua yang cocok filter. Dialog
      // harus mengatakannya: tautan akan membawa yang termuat saja.
      terpotong: truncated,
      sebab: hasSelection ? "seleksi"
        : groupKey !== "__semua__" ? "kelompok"
          : activeFilterCount > 0 ? "filter" : "",
    };
  }, [displayRows, hasSelection, activeFilterCount, groupKey, total, truncated]);

  // CATATAN: TIDAK ada auto-refit karena perubahan seleksi/Mode Seleksi. Memilih
  // pin (berapa pun), menyalakan/mematikan Mode Seleksi, maupun perubahan
  // himpunan terpilih TIDAK boleh memindah view — posisi & zoom pengguna tetap.
  // Auto-fit hanya pada buka pertama (firstLoadRef); refit lain manual
  // (ganti kelompok / Muat Ulang).

  // ── Aksi seleksi (map → daftar via onSelectionChange, kunci = id aset) ──
  const doToggleMarker = useCallback((ids) => {
    onSelectionChange?.((prev) => {
      const next = new Set(prev || []);
      const sudahTerpilih = ids.every(id => next.has(id));
      ids.forEach(id => { if (sudahTerpilih) next.delete(id); else next.add(id); });
      return next;
    });
  }, [onSelectionChange]);
  const doSelectMany = useCallback((ids) => {
    if (!ids || !ids.length) return;
    onSelectionChange?.((prev) => {
      const next = new Set(prev || []);
      ids.forEach((id) => next.add(id));
      return next;
    });
  }, [onSelectionChange]);
  const doSelectAllVisible = useCallback(() => {
    doSelectMany(displayRows.map((r) => r.id));
  }, [displayRows, doSelectMany]);
  const doClearSelection = useCallback(() => {
    onSelectionChange?.(() => new Set());
  }, [onSelectionChange]);
  // Ref agar handler leaflet (dibuat sekali) selalu memanggil versi terbaru.
  const toggleMarkerRef = useRef(doToggleMarker);
  const selectManyRef = useRef(doSelectMany);
  useEffect(() => { toggleMarkerRef.current = doToggleMarker; selectManyRef.current = doSelectMany; });

  // Ganti kelompok → pusatkan ulang peta ke pin kelompok tsb.
  const changeGroup = useCallback((v) => {
    setGroupKey(v);
    didFitRef.current = false;
  }, []);

  // Hidup/matikan clustering: bangun layer baru (cluster ↔ layer biasa) lalu
  // PINDAHKAN semua marker yang sudah ada ke layer itu — pin & popup tetap.
  const toggleCluster = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const on = !clusterOnRef.current;
    clusterOnRef.current = on;
    setClusterOn(on);
    const old = layerRef.current;
    const next = on ? buildClusterLayer(map) : L.layerGroup();
    for (const entry of markersRef.current.values()) {
      try { if (old) old.removeLayer(entry.marker); } catch { /* abaikan */ }
      next.addLayer(entry.marker);
    }
    if (old) map.removeLayer(old);
    next.addTo(map);
    layerRef.current = next;
    jarakPinRef.current?.perbarui();
  }, [jarakPinRef]);

  // KEEP-ALIVE: saat peta ditampilkan kembali (visible true) setelah sempat
  // disembunyikan (display:none), ukuran container Leaflet bisa 0 → hitung ulang
  // agar tile tak abu-abu/terpotong. ResizeObserver juga menangani, ini jaring
  // pengaman dengan sedikit jeda agar layout sudah selesai.
  useEffect(() => {
    if (!visible || !mapRef.current) return undefined;
    const t = setTimeout(() => {
      try { mapRef.current?.invalidateSize(); } catch { /* map sudah dilepas */ }
    }, 60);
    return () => clearTimeout(t);
  }, [visible]);

  // Init peta pada mount; rusak saat unmount.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return undefined;
    // maxZoom 22 (di atas native OSM z19) agar pin yang berdekatan bisa
    // dipisahkan saat diperbesar; ubin OSM native mentok z19 → maxNativeZoom
    // memberi tahu Leaflet untuk MEMPERBESAR ubin z19 pada z20–22 (agak
    // buram tapi posisi pin makin presisi).
    // tapHold: tekan-lama di iOS Safari ikut memicu event contextmenu
    // (Android/desktop sudah bawaan) — dipakai TAMBAH CEPAT di titik peta.
    const map = L.map(containerRef.current, {
      zoomControl: true, attributionControl: true, maxZoom: 22, tapHold: true,
    });
    map.setView([-1.4, 116.7], 5); // fallback: kawasan IKN
    // Prefiks "Leaflet" dibuang: opsional (beda dengan kredit © OpenStreetMap
    // yang wajib lisensi ODbL) dan hampir menggandakan lebar kotak atribusi
    // di layar HP yang sempit.
    map.attributionControl.setPrefix(false);
    pasangPetaDasar(map);
    // Grup marker ber-CLUSTER: pin yang saling MEPET (dalam ~44 px) dikumpulkan
    // jadi satu gelembung ber-angka; klik → perbesar ke area anggotanya, dan
    // di zoom maksimum pin yang bertindih di-SPIDERFY (dikipas) agar bisa
    // diklik satu per satu. Bisa dimatikan pengguna lewat tombol "Cluster".
    layerRef.current = (clusterOnRef.current ? buildClusterLayer(map) : L.layerGroup()).addTo(map);

    // ── Kontrol orientasi & skala (info saat zoom) ──
    // Bar skala metrik (meter/km) — tanpa imperial.
    L.control.scale({ metric: true, imperial: false, maxWidth: 140, position: "bottomleft" }).addTo(map);
    // Kompas arah utara (peta selalu menghadap utara / north-up).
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

    lokasiSayaRef.current = pasangLokasiSaya(map, { onPosisi: (p) => tokoPosisiRef.current.set(p), tampilAkurasi: false });
    // Info skala nominal (1:N) + level zoom — diperbarui tiap zoom/geser.
    const scaleInfo = L.control({ position: "bottomleft" });
    scaleInfo.onAdd = () => {
      const d = L.DomUtil.create("div", "");
      d.style.cssText = "background:rgba(255,255,255,.9);padding:2px 7px;border-radius:6px;font:600 11px system-ui,sans-serif;color:#0f172a;box-shadow:0 1px 3px rgba(0,0,0,.25);margin-bottom:4px;white-space:nowrap";
      scaleInfoElRef.current = d;
      return d;
    };
    scaleInfo.addTo(map);
    const updateScaleInfo = () => {
      const z = map.getZoom();
      aturZoomArahRambu(containerRef.current, z);
      const el = scaleInfoElRef.current;
      if (!el) return;
      const lat = map.getCenter().lat;
      // meter per piksel pada lintang ini → skala nominal (piksel OGC 0,28mm).
      const mpp = 40075016.686 * Math.abs(Math.cos(lat * Math.PI / 180)) / Math.pow(2, z + 8);
      const ratio = Math.round(mpp / 0.00028);
      el.textContent = `Skala 1:${ratio.toLocaleString("id-ID")} · zoom ${z}`;
    };
    map.on("zoomend moveend", updateScaleInfo);
    updateScaleInfo();

    // ── TAMBAH CEPAT: klik kanan (desktop) / tekan lama (HP & tablet) di
    //    area peta → "+ Tambah aset di sini" → cukup ketik NAMA BARANG;
    //    kategori dummy + kode aset + NUP berurutan + "Belum
    //    Diinventarisasi" diisi otomatis (default halaman tambah aset) dan
    //    titik terbentuk di koordinat yang ditekan. ──
    map.on("contextmenu", (ev) => {
      if (!onQuickAddRef.current) return; // viewer / tanpa izin edit
      // Alat ukur aktif: klik kanan/tekan lama = membatalkan satu titik ukur
      // (useUkurPeta) — jangan buka popup tambah-aset di atas gerakan itu.
      if (ukurOnRef.current) return;
      const { lat, lng } = ev.latlng;
      const wrap = L.DomUtil.create("div", "");
      wrap.style.cssText = "font:12px system-ui,sans-serif;min-width:216px";
      wrap.innerHTML =
        '<button type="button" data-aksi="tambah" data-testid="peta-tambah-disini" style="width:100%;display:flex;align-items:center;justify-content:center;gap:6px;background:#2563eb;color:#fff;border:0;border-radius:8px;padding:9px 10px;font-weight:700;font-size:12px;cursor:pointer">＋ Tambah aset di sini</button>' +
        `<div style="margin-top:5px;color:#64748b;font-size:10px;text-align:center">${lat.toFixed(6)}, ${lng.toFixed(6)}</div>`;
      // Popup TIDAK boleh tertutup oleh apa pun selain tombol tutup /
      // selesai simpan: closeOnClick & autoClose DIMATIKAN dan SEMUA event
      // dari isi popup dihentikan sebelum mencapai peta — klik/ketukan ke
      // input (serta resize akibat keyboard virtual HP + klik sintesisnya)
      // sebelumnya dianggap interaksi peta (preclick Leaflet) sehingga
      // popup hilang saat mulai mengetik nama.
      const popup = L.popup({ closeButton: true, autoClose: false,
                              closeOnClick: false, className: "aman-peta-tambah",
                              autoPanPaddingTopLeft: L.point(56, 64),
                              autoPanPaddingBottomRight: L.point(22, 10) })
        .setLatLng(ev.latlng).setContent(wrap).openOn(map);
      L.DomEvent.disableClickPropagation(wrap);
      L.DomEvent.disableScrollPropagation(wrap);
      L.DomEvent.on(wrap,
        "pointerdown mousedown touchstart touchend mouseup click dblclick contextmenu keydown keyup keypress wheel",
        L.DomEvent.stopPropagation);
      wrap.querySelector('[data-aksi="tambah"]').addEventListener("click", () => {
        wrap.innerHTML =
          '<p style="margin:0 0 6px;font-weight:700;color:#0f172a">Aset baru di titik ini</p>' +
          '<input data-isi="nama" data-testid="peta-tambah-nama" placeholder="Nama barang…" autocomplete="off" style="width:100%;box-sizing:border-box;border:1.5px solid #cbd5e1;border-radius:8px;padding:8px 10px;font-size:13px;outline:none;color:#0f172a;background:#fff" />' +
          // Foto opsional — ATURAN SAMA dengan form aset: maks 6, kompresi
          // klien, multi-upload; foto pertama jadi sampul; ada foto →
          // status inventarisasi otomatis "Ditemukan".
          '<div style="display:flex;align-items:center;gap:6px;margin-top:7px">' +
          '<button type="button" data-aksi="kamera" style="flex:1;background:#f1f5f9;color:#0f172a;border:1px solid #cbd5e1;border-radius:8px;padding:7px 6px;font-weight:600;font-size:11px;cursor:pointer">📷 Kamera</button>' +
          '<button type="button" data-aksi="galeri" data-testid="peta-tambah-foto" style="flex:1;background:#f1f5f9;color:#0f172a;border:1px solid #cbd5e1;border-radius:8px;padding:7px 6px;font-weight:600;font-size:11px;cursor:pointer">🖼 Pilih Foto</button>' +
          '<span data-isi="jumlah" style="color:#64748b;font-size:10px;white-space:nowrap">0/6</span>' +
          '</div>' +
          '<input type="file" accept="image/*" capture="environment" data-isi="in-kamera" style="display:none" />' +
          '<input type="file" accept="image/*" multiple data-isi="in-galeri" style="display:none" />' +
          '<div data-isi="pratinjau" style="display:flex;gap:4px;flex-wrap:wrap;margin-top:6px"></div>' +
          '<p style="margin:6px 0;color:#64748b;font-size:10px;line-height:1.4">Kategori dummy + NUP & status inventarisasi terisi otomatis — lengkapi detail lain nanti dari daftar aset.</p>' +
          '<button type="button" data-aksi="simpan" data-testid="peta-tambah-simpan" style="width:100%;background:#059669;color:#fff;border:0;border-radius:8px;padding:9px 10px;font-weight:700;font-size:12px;cursor:pointer">Simpan Titik Aset</button>';
        // Isi popup membesar → hitung ulang ukuran & geser peta agar seluruh
        // isian (termasuk kolom nama) tak tertutup panel/tepi peta.
        popup.update();
        const input = wrap.querySelector('[data-isi="nama"]');
        const inKamera = wrap.querySelector('[data-isi="in-kamera"]');
        const inGaleri = wrap.querySelector('[data-isi="in-galeri"]');
        const elJumlah = wrap.querySelector('[data-isi="jumlah"]');
        const elPratinjau = wrap.querySelector('[data-isi="pratinjau"]');
        const btnSimpan = wrap.querySelector('[data-aksi="simpan"]');
        const fotos = [];
        let memproses = false;
        const gambarUlangPratinjau = () => {
          elJumlah.textContent = memproses ? "memproses…" : `${fotos.length}/6`;
          elPratinjau.innerHTML = "";
          fotos.forEach((f, i) => {
            const kotak = document.createElement("div");
            // Ukuran thumbnail & tombol hapus DIATUR DI index.css
            // (.peta-pratinjau-foto) — bukan inline. Gaya inline tak sanggup
            // menahan aturan tap-target 44px global karena aturan itu memakai
            // `min-width`/`min-height`, dan min-* selalu menang atas `width`:
            // tombol × membengkak jadi 44×44 px dan menutupi fotonya di
            // HP/tablet.
            kotak.className = "peta-pratinjau-foto";
            kotak.innerHTML =
              `<img src="${f}" alt="" />` +
              `<button type="button" data-testid="peta-tambah-hapus-foto" aria-label="Hapus foto ${i + 1}" title="Hapus foto">×</button>`;
            kotak.querySelector("button").addEventListener("click", () => {
              fotos.splice(i, 1);
              gambarUlangPratinjau();
            });
            elPratinjau.appendChild(kotak);
          });
        };
        const tambahBerkas = async (files) => {
          const daftar = Array.from(files || []);
          if (!daftar.length) return;
          if (fotos.length >= 6) { toast.error("Maks 6 foto"); return; }
          memproses = true;
          btnSimpan.disabled = true;
          btnSimpan.style.opacity = "0.6";
          gambarUlangPratinjau();
          for (const file of daftar) {
            if (fotos.length >= 6) { toast.error("Maks 6 foto — sisanya dilewati"); break; }
            try {
              fotos.push(await compressImageFile(file));
            } catch { toast.error(`Gagal memproses ${file.name || "foto"}`); }
          }
          memproses = false;
          btnSimpan.disabled = false;
          btnSimpan.style.opacity = "1";
          gambarUlangPratinjau();
        };
        wrap.querySelector('[data-aksi="kamera"]').addEventListener("click", () => inKamera.click());
        wrap.querySelector('[data-aksi="galeri"]').addEventListener("click", () => inGaleri.click());
        inKamera.addEventListener("change", (fe) => { tambahBerkas(fe.target.files); fe.target.value = ""; });
        inGaleri.addEventListener("change", (fe) => { tambahBerkas(fe.target.files); fe.target.value = ""; });
        const simpan = async () => {
          if (memproses) return;
          const nama = (input.value || "").trim();
          if (!nama) { input.style.borderColor = "#dc2626"; input.focus(); return; }
          memproses = true;
          btnSimpan.disabled = true;
          try { await onQuickAddRef.current?.(lat, lng, nama, fotos.slice()); }
          catch {
            memproses = false;
            btnSimpan.disabled = false;
            toast.error("Belum tersimpan di perangkat. Isian dan foto tetap di sini; coba lagi.");
            return;
          }
          map.closePopup(popup);
          // Marker SEMENTARA (biru pudar) — pin final tampil setelah antrean
          // simpan tersinkron dan peta dimuat ulang.
          L.marker([lat, lng], { icon: markerIcon("#2563eb", fotos.length > 0, false), opacity: 0.75 })
            .addTo(map)
            .bindTooltip(`${nama} — tersimpan di antrean`, { direction: "top" });
        };
        btnSimpan.addEventListener("click", simpan);
        input.addEventListener("keydown", (ke) => {
          ke.stopPropagation(); // jangan sampai memicu pintasan keyboard peta
          if (ke.key === "Enter") simpan();
        });
        setTimeout(() => input.focus(), 80);
      });
    });

    mapRef.current = map;
    setPetaSiap(true); // lapisan denah baru boleh dipasang setelah peta ada
    setTimeout(() => map.invalidateSize(), 60);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => map.invalidateSize()) : null;
    if (ro) ro.observe(containerRef.current);
    return () => {
      if (ro) ro.disconnect();
      setPetaSiap(false);
      lokasiSayaRef.current?.destroy();
      lokasiSayaRef.current = null;
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
      markersRef.current = new Map();
    };
  }, []);

  // Dijalankan setelah init, juga saat peta pertama kali dibuka tersembunyi.
  // Peta tetap ter-mount saat berpindah mode: jeda GPS meski tidak unmount.
  useEffect(() => { lokasiSayaRef.current?.setVisible(visible); }, [visible]);

  const terimaVersiTitik = useCallback((receipt, id, lat, lng) => {
    receipt?.confirmation?.then(({ data } = {}) => {
      if (!data || data.id !== id || data.version == null) return;
      setRows(prev => prev.map(row => row.id === id && Number(row.koordinat_latitude) === Number(lat) &&
        Number(row.koordinat_longitude) === Number(lng) && Number(row.version || 0) < data.version ? { ...row, ...data } : row));
    }).catch(() => {});
  }, []);

  // ── Pekerjaan lapangan dari Lokasi Anda ──
  const [tujuanPandu, setTujuanPandu] = useState(null); // baris aset yang dituju
  useEffect(() => {
    const lat = tujuanPandu ? parseKoordinat(tujuanPandu.koordinat_latitude) : null;
    const lng = tujuanPandu ? parseKoordinat(tujuanPandu.koordinat_longitude) : null;
    lokasiSayaRef.current?.setTujuan(lat !== null && lng !== null ? { lat, lng } : null);
  }, [tujuanPandu]);
  panduRef.current = setTujuanPandu;

  // Titik aset = lokasi saya. Gerbang akurasi SAMA dengan rana kamera (≤8 m);
  // jalur simpan SAMA dengan geser pin (antrean OCC luring).
  const setTitikDariLokasi = useCallback(async (row) => {
    const saya = tokoPosisiRef.current?.get();
    if (!saya) { toast.error("Nyalakan Lokasi Anda (◎) dulu"); return false; }
    if (!cukupPresisi(saya)) {
      toast.error(`GPS ±${Math.round(saya.accuracy)} m — tunggu ≤ ${AKURASI_TITIK_M} m sebelum menyimpan titik aset`);
      return false;
    }
    const entry = markersRef.current.get(markerIdAsetRef.current.get(row.id) ?? row.id);
    if (entry?.rambu?.anggota.length > 1) return false;
    const newLat = saya.lat.toFixed(6);
    const newLng = saya.lng.toFixed(6);
    const geser = entry ? jarakMeterTitik(saya, { lat: entry.lat, lng: entry.lng }) : null;
    let receipt;
    try { receipt = await onSaveRef.current?.(row, newLat, newLng); } catch { return false; }
    if (entry) {
      entry.lat = parseFloat(newLat); entry.lng = parseFloat(newLng);
      entry.marker.setLatLng([entry.lat, entry.lng]);
      layerRef.current?.refreshClusters?.(entry.marker);
    }
    setRows((prev) => ubahKoordinatBaris(prev, [row], newLat, newLng));
    setTujuanPandu((t) => (t?.id === row.id ? { ...t, koordinat_latitude: newLat, koordinat_longitude: newLng } : t));
    toast.success(`Titik "${row.asset_name || row.asset_code}" ${geser !== null ? `dipindah ${formatJarak(geser)} ` : ""}ke lokasi Anda (GPS ±${Math.round(saya.accuracy)} m)`
      + (navigator.onLine ? "" : " — masuk antrean, tersinkron saat online"));
    terimaVersiTitik(receipt, row.id, newLat, newLng);
    return true;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  setTitikRef.current = setTitikDariLokasi;

  // Tambah aset di lokasi saya: memakai popup "Tambah aset di sini" yang sama
  // dengan tekan-lama peta (nama + foto + antrean), di titik GPS Anda.
  const tambahDiLokasiSaya = useCallback(() => {
    const map = mapRef.current;
    const saya = tokoPosisiRef.current?.get();
    if (!map || !saya) return;
    if (!cukupPresisi(saya)) {
      toast.error(`GPS ±${Math.round(saya.accuracy)} m — tunggu ≤ ${AKURASI_TITIK_M} m sebelum menambah titik aset`);
      return;
    }
    const ll = L.latLng(saya.lat, saya.lng);
    // Berhenti mengikuti selama mengisi: langkah kecil petugas tak boleh
    // menggeser peta (dan popup isian) dari bawah jarinya.
    lokasiSayaRef.current?.berhentiMengikuti();
    map.setView(ll, Math.max(map.getZoom(), 18), { animate: false });
    map.fire("contextmenu", { latlng: ll });
    // Langsung ke isian nama (lewati langkah "+ Tambah aset di sini").
    setTimeout(() => containerRef.current?.querySelector('[data-testid="peta-tambah-disini"]')?.click(), 0);
  }, []);

  // Arah, gaya, dan urutan daun memakai antrean marker_pin yang sama.
  const simpanDesainRambu = useCallback(async (row, marker_pin, setelahAntre) => {
    const pending = gayaDisimpanRef.current;
    if (pending.has(row.id) || !canEditRef.current || !simpanGayaRef.current) return;
    if (marker_pin.length > MAKS_JSON_RAMBU) {
      toast.error("Desain rambu terlalu besar. Kurangi gambar di formulir aset.");
      return;
    }
    const aturKontrol = disabled => {
      const key = markerIdAsetRef.current.get(row.id) ?? row.id;
      const entry = markersRef.current.get(key);
      const popup = entry?.marker.getPopup()?.getElement();
      if (!popup) return;
      if ((entry.popupAssetId ?? entry.row.id) === row.id) {
        popup.querySelectorAll(".peta-rambu-ganti-gaya, .peta-rambu-bidik")
          .forEach(el => { el.disabled = disabled; });
      }
      const tukar = popup.querySelector(".peta-rambu-tukar");
      if (tukar?.dataset.aset === row.id) tukar.disabled = disabled;
    };
    pending.add(row.id);
    aturKontrol(true);
    try {
      const receipt = await simpanGayaRef.current(row, marker_pin);
      setelahAntre();
      setMarkerStyle("photo");
      setRows(prev => prev.map(a => a.id === row.id ? { ...a, marker_pin } : a));
      const respons = await receipt?.confirmation;
      if (respons?.id === row.id && respons.version != null) {
        setRows(prev => prev.map(a => a.id === row.id && a.marker_pin === marker_pin
          ? { ...a, ...respons } : a));
      }
    } catch {
      toast.error("Perubahan marker rambu belum tersimpan.");
    } finally {
      pending.delete(row.id);
      aturKontrol(false);
    }
  }, []);

  const pilihArahRambu = arahMuka => {
    const { row, index } = bidikanRambu;
    setBidikanRambu(null);
    const aset = barisMarker.find(a => a.id === row.id);
    if (!aset || aset.marker_pin !== row.marker_pin || aset.koordinat_latitude !== row.koordinat_latitude
        || aset.koordinat_longitude !== row.koordinat_longitude) {
      toast.error("Data rambu berubah. Buka kembali marker untuk membidik.");
      return;
    }
    const desain = konfigurasiRambu(aset.marker_pin);
    const keterangan = `Daun ${index + 1} · ${formatArahMuka(arahMuka)}`;
    if (desain.daun[index].arahMuka === arahMuka) {
      toast.info(keterangan);
      return;
    }
    const daun = desain.daun.map((item, i) => i === index ? { ...item, arahMuka } : item);
    simpanDesainRambu(aset, enkodeRambu({ ...desain, daun }), () => toast.success(keterangan));
  };

  // Konten popup dibangun ulang tiap dibuka (data baris terbaru dari entry).
  // Tata letak padat: bingkai foto (bila ada) + identitas, pill status/kondisi
  // berwarna, baris info berlabel, koordinat, tombol Edit selebar popup.
  const buildPopupEl = useCallback((entry) => {
    const rambu = entry.rambu;
    const bersama = (rambu?.anggota.length ?? 0) > 1;
    const row = rambu?.anggota.find(aset => aset.id === entry.popupAssetId) || entry.row;
    // Aset sudah dihapus (pin bersilang) → popup ringkas tanpa aksi.
    if (entry.deleted) {
      const elHapus = document.createElement("div");
      elHapus.style.cssText = "width:200px;line-height:1.4";
      elHapus.innerHTML = `
        <div style="font-weight:700;font-size:12.5px;color:#0f172a">${esc(row.asset_name || "-")}</div>
        <div style="font-size:10.5px;color:#64748b;margin-top:2px">${esc(row.asset_code || "-")}${row.NUP ? ` &bull; NUP ${esc(row.NUP)}` : ""}</div>
        <div style="margin-top:7px;padding:6px 8px;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;color:#b91c1c;font-size:11px;font-weight:600">Aset ini telah dihapus.</div>`;
      return elHapus;
    }
    const lat = parseCoord(row.koordinat_latitude);
    const lng = parseCoord(row.koordinat_longitude);
    const photoCount = Number(row.photo_count) || 0;
    const status = row.inventory_status || "Belum Diinventarisasi";
    const statusColor = STATUS_COLORS[status] || STATUS_COLORS["Belum Diinventarisasi"];
    const condColor = CONDITION_COLORS[row.condition] || "#64748b";

    const el = document.createElement("div");
    el.style.cssText = "width:232px;max-width:100%;line-height:1.35";
    const asetRambu = kodeRambuTidakBersuar(row.asset_code);
    if (asetRambu) el.className = "peta-popup-rambu";
    let tombolGaya;
    if (asetRambu && canEditRef.current && simpanGayaRef.current) {
      const d = konfigurasiRambu(row.marker_pin);
      const gaya = d.gayaFoto === "rambu" ? "standar" : "rambu";
      const tombol = document.createElement("button");
      tombolGaya = tombol;
      tombol.disabled = gayaDisimpanRef.current.has(row.id);
      tombol.type = "button";
      tombol.className = "peta-rambu-ganti-gaya";
      tombol.dataset.testid = "map-rambu-toggle-style";
      tombol.title = gaya === "standar" ? "Ganti ke foto sampul standar" : "Ganti ke marker khusus rambu";
      tombol.setAttribute("role", "switch");
      tombol.setAttribute("aria-checked", String(d.gayaFoto === "rambu"));
      tombol.setAttribute("aria-label", "Marker khusus rambu");
      tombol.innerHTML = `<span aria-hidden="true"></span>${IKON_POPUP.rambu}${IKON_POPUP.sampul}`;
      tombol.addEventListener("click", event => {
        const popupAwal = entry.marker.getPopup();
        const marker_pin = enkodeRambu({ ...d, gayaFoto: gaya });
        simpanDesainRambu(row, marker_pin, () => {
          const popup = entry.marker.getPopup();
          const idAktif = entry.popupAssetId ?? entry.row.id;
          if (popup === popupAwal && popup?.isOpen() && idAktif === row.id) {
            // Lepaskan handler remove sebelum cluster menyusun ulang layer.
            // Wadah popup tetap di peta selama perpindahan sumber.
            entry.marker.unbindPopup();
            pindahPopupRef.current = { id: row.id, entry, popup, fokus: event.detail === 0 };
          }
        });
      });
    }
    // Jika dua daun milik satu aset, gunakan baris identitas tanpa dropdown kosong.
    const head = document.createElement("div");
    head.style.cssText = "display:flex;gap:8px;align-items:flex-start";
    if (rambu) {
      const kontrol = document.createElement("div");
      kontrol.className = "peta-rambu-kontrol";
      if (bersama) {
        const pilih = document.createElement("select");
        pilih.className = "peta-rambu-pilih";
        pilih.setAttribute("aria-label", "Aset rambu pada koordinat ini");
        pilih.setAttribute("data-testid", "map-rambu-anggota");
        for (const aset of rambu.anggota) {
          pilih.add(new Option(`${aset.NUP ? `NUP ${aset.NUP} · ` : ""}${aset.asset_name || aset.asset_code}`, aset.id));
        }
        pilih.value = row.id;
        pilih.addEventListener("change", () => {
          entry.popupAssetId = pilih.value;
          entry.marker.getPopup()?.update();
          entry.marker.getPopup()?.getElement()?.querySelector(".peta-rambu-pilih")?.focus();
        });
        kontrol.appendChild(pilih);
        el.appendChild(kontrol);
      }
      const perubahan = canEditRef.current && simpanGayaRef.current && perubahanTukarDaunRambu(rambu);
      if (perubahan) {
        const tukar = document.createElement("button");
        const mendatar = rambu.konfigurasi.susunan === "kupu" || rambu.konfigurasi.tiang === "gawang";
        tukar.type = "button";
        tukar.className = "peta-rambu-tukar";
        tukar.dataset.testid = "map-rambu-tukar-daun";
        tukar.dataset.aset = perubahan.row.id;
        tukar.dataset.sumbu = mendatar ? "horizontal" : "vertikal";
        tukar.title = mendatar ? "Tukar daun kiri dan kanan" : "Tukar daun atas dan bawah";
        tukar.setAttribute("aria-label", tukar.title);
        tukar.disabled = gayaDisimpanRef.current.has(perubahan.row.id);
        tukar.innerHTML = IKON_POPUP.tukar;
        tukar.addEventListener("click", () => {
          simpanDesainRambu(perubahan.row, perubahan.markerPin, () => toast.success("Posisi daun ditukar dan masuk antrean sinkronisasi."));
        });
        (bersama ? kontrol : head).appendChild(tukar);
      }
    }

    // ── Kepala: bingkai foto (hanya bila aset punya foto) + nama/kode ──
    // Sumber gambar: online = streaming 256px (ter-cache browser); offline =
    // thumbnail sampul yang ikut snapshot. Tanpa keduanya → tanpa bingkai,
    // blok judul otomatis melebar (flex).
    const coverSrc = navigator.onLine
      ? authMediaUrl(`${API}/assets/${row.id}/photos/${row.thumbnail_index || 0}?v=${row.version || 1}&w=256`)
      : (row.thumbnail || "");
    if (photoCount > 0 && coverSrc) {
      const frame = document.createElement("div");
      frame.style.cssText = "position:relative;width:62px;height:62px;flex:0 0 62px;border-radius:10px;overflow:hidden;border:2px solid #e2e8f0;box-shadow:0 1px 3px rgba(15,23,42,.18);background:#f1f5f9";
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.style.cssText = "width:100%;height:100%;object-fit:cover;display:block";
      const fallback = row.thumbnail || "";
      img.onerror = () => {
        // Streaming gagal (token/jaringan) → pakai thumbnail snapshot;
        // tanpa cadangan → lepas bingkai supaya tak ada kotak kosong.
        if (fallback && img.src !== fallback) img.src = fallback;
        else frame.remove();
      };
      img.src = coverSrc;
      frame.appendChild(img);
      if (photoCount > 1) {
        const badge = document.createElement("span");
        badge.textContent = `${photoCount} foto`;
        badge.style.cssText = "position:absolute;bottom:3px;right:3px;background:rgba(15,23,42,.78);color:#fff;font-size:8.5px;font-weight:700;padding:1px 5px;border-radius:6px";
        frame.appendChild(badge);
      }
      // Klik bingkai foto → buka lightbox yang SAMA seperti mode galeri.
      frame.style.cursor = "zoom-in";
      frame.title = "Klik untuk memperbesar foto";
      frame.addEventListener("click", (e) => {
        e.stopPropagation();
        onPhotoClickRef.current?.(row);
      });
      head.appendChild(frame);
    }
    const title = document.createElement("div");
    if (asetRambu) title.setAttribute("data-testid", "map-rambu-detail");
    title.style.cssText = "min-width:0;flex:1";
    title.innerHTML = `
      <div style="font-weight:700;font-size:12.5px;color:#0f172a;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc(row.asset_name || "-")}</div>
      <div style="font-size:10.5px;color:#64748b;margin-top:2px;display:flex;align-items:center;gap:6px;flex-wrap:wrap"><span>${esc(row.asset_code || "-")}${row.NUP ? ` &bull; NUP ${esc(row.NUP)}` : ""}</span></div>`;
    // Ikon rute di samping NUP → Google Maps langsung menyusun rute dari
    // lokasi perangkat ke titik aset ini (aplikasi Maps di HP, web di desktop).
    if (lat !== null && lng !== null) {
      const rute = document.createElement("a");
      rute.href = urlGoogleMaps(lat, lng);
      rute.target = "_blank";
      rute.rel = "noopener noreferrer";
      rute.className = "peta-popup-rute";
      rute.title = "Buka rute ke aset ini di Google Maps";
      rute.setAttribute("aria-label", "Rute ke aset ini di Google Maps");
      rute.setAttribute("data-testid", "popup-rute-gmaps");
      rute.innerHTML = IKON_POPUP.rute;
      rute.addEventListener("click", (e) => e.stopPropagation());
      title.lastElementChild.appendChild(rute);
    }
    head.appendChild(title);
    el.appendChild(head);

    // ── Lapangan: jarak dari Anda + Pandu / Titik = lokasi saya ──
    // Hanya saat Lokasi Anda aktif. Aksi dibaca ulang dari toko saat diketuk
    // (popup bisa terbuka lama sementara posisi terus bergerak). Ikon = SVG
    // (bukan emoji): emoji tampil beda-beda per HP dan merusak perataan tombol.
    const saya = tokoPosisiRef.current?.get();
    if (saya && lat !== null && lng !== null) {
      const jarak = jarakMeterTitik(saya, { lat, lng });
      const dari = document.createElement("div");
      dari.setAttribute("data-testid", "popup-jarak-saya");
      dari.className = "peta-popup-jarak";
      dari.innerHTML = `${IKON_POPUP.pin}<span>${esc(formatJarak(jarak))} dari Anda · ${esc(mataAngin(arahDerajat(saya, { lat, lng })))}`
        + ` <span style="font-weight:500;color:#64748b">(GPS ±${Math.round(saya.accuracy)} m)</span></span>`;
      el.appendChild(dari);
      const baris = document.createElement("div");
      baris.className = "peta-popup-aksi";
      const pandu = document.createElement("button");
      pandu.type = "button";
      pandu.className = "peta-popup-btn peta-popup-btn--pandu";
      pandu.title = "Garis pandu & jarak langsung dari lokasi Anda ke aset ini";
      pandu.innerHTML = `${IKON_POPUP.kompas}<span>Pandu ke sini</span>`;
      pandu.setAttribute("data-testid", "popup-pandu");
      pandu.addEventListener("click", () => { entry.marker.closePopup(); panduRef.current?.(row); });
      baris.appendChild(pandu);
      if (!bersama && onSaveRef.current && canEditRef.current) {
        const set = document.createElement("button");
        set.type = "button";
        set.setAttribute("data-testid", "popup-set-titik");
        let yakin = false;
        const segarkan = () => {
          const kini = tokoPosisiRef.current?.get();
          let ikon = IKON_POPUP.titik; let teks; let jenis = "titik";
          if (!kini) { ikon = IKON_POPUP.bidik; teks = "Lokasi mati"; jenis = "tunggu"; }
          else if (!cukupPresisi(kini)) { ikon = IKON_POPUP.bidik; teks = `Tunggu GPS ≤${AKURASI_TITIK_M} m`; jenis = "tunggu"; }
          else if (yakin) { teks = `Ketuk lagi · ${formatJarak(jarakMeterTitik(kini, { lat: entry.lat, lng: entry.lng }))}`; jenis = "yakin"; }
          else teks = "Titik di sini";
          set.className = `peta-popup-btn peta-popup-btn--${jenis}`;
          set.title = jenis === "tunggu"
            ? `Titik aset hanya bisa diambil dari GPS dengan akurasi ≤ ${AKURASI_TITIK_M} m (kini ${kini ? `±${Math.round(kini.accuracy)} m` : "lokasi mati"})`
            : "Pindahkan titik aset ini ke lokasi Anda sekarang (dua ketuk)";
          set.innerHTML = `${ikon}<span>${esc(teks)}</span>`;
        };
        segarkan();
        set.addEventListener("click", async () => {
          const kini = tokoPosisiRef.current?.get();
          if (!kini || !cukupPresisi(kini)) { segarkan(); setTitikRef.current?.(row); return; }
          if (!yakin) { yakin = true; segarkan(); return; }
          yakin = false;
          if (await setTitikRef.current?.(row)) entry.marker.closePopup();
          segarkan();
        });
        baris.appendChild(set);
      }
      el.appendChild(baris);
    }

    // ── Pill status inventarisasi + kondisi + kelengkapan pengguna ──
    const pill = (text, color) =>
      `<span style="display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;font-size:9.5px;font-weight:700;background:${color}1a;color:${color};border:1px solid ${color}40">${esc(text)}</span>`;
    const badges = document.createElement("div");
    badges.style.cssText = "display:flex;flex-wrap:wrap;gap:4px;margin-top:7px";
    badges.innerHTML = pill(status, statusColor)
      + (row.condition ? pill(row.condition, condColor) : "")
      + (isPenggunaComplete(row) ? pill("Pengguna lengkap ✓", "#16a34a") : "");
    el.appendChild(badges);

    // ── Baris info berlabel — hanya yang terisi, supaya tetap padat ──
    const infoRows = [
      ["Merk/Tipe", [row.brand, row.model].filter((v) => String(v || "").trim()).join(" — ")],
      ["Kategori", row.category],
      ["Lokasi", row.location],
      ["Pengguna", String(row.user || "").trim()
        ? `${row.user}${String(row.pengguna_nip || "").trim() ? ` · ${row.pengguna_nip}` : ""}`
        : "", svgIkonKelompok(bacaKelompok(row.pengguna_nip))],
    ].filter(([label, v]) => (!asetRambu || label === "Lokasi") && String(v || "").trim());
    if (infoRows.length > 0) {
      const info = document.createElement("div");
      info.style.cssText = "margin-top:7px;padding-top:6px;border-top:1px solid #f1f5f9";
      // Elemen ke-3 (opsional) = SVG ikon kelompok dari svgIkonKelompok —
      // dibangkitkan dari data ikon sendiri, bukan masukan pengguna.
      info.innerHTML = infoRows.map(([label, value, ikon]) => `
        <div style="display:flex;gap:6px;font-size:10.5px;margin-top:2px">
          <span style="flex:0 0 56px;color:#94a3b8">${esc(label)}</span>
          <span style="min-width:0;color:#334155;font-weight:500;word-break:break-word">${esc(value)}${ikon ? ` ${ikon}` : ""}</span>
        </div>`).join("");
      el.appendChild(info);
    }

    if (asetRambu) {
      const arah = document.createElement("div");
      arah.className = "peta-rambu-catatan";
      const desain = konfigurasiRambu(row.marker_pin);
      const bolehBidik = canEditRef.current && simpanGayaRef.current && desain.gayaFoto === "rambu";
      labelArahMukaRambu(row).forEach((label, index) => {
        const baris = document.createElement("div");
        baris.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:4px";
        baris.textContent = label;
        const aksi = document.createElement("div");
        aksi.style.cssText = "display:flex;align-items:center;flex-shrink:0;gap:2px";
        if (bolehBidik) {
          const bidik = document.createElement("button");
          bidik.type = "button";
          bidik.className = "peta-rambu-bidik";
          bidik.disabled = gayaDisimpanRef.current.has(row.id);
          bidik.textContent = "Bidik arah";
          bidik.setAttribute("aria-label", `Bidik arah muka daun ${index + 1}`);
          bidik.addEventListener("click", () => {
            lokasiSayaRef.current?.berhentiMengikuti();
            entry.marker.closePopup();
            setBidikanRambu({ row, index, awal: desain.daun[index].arahMuka });
          });
          aksi.appendChild(bidik);
        }
        if (index === 0) {
          const info = document.createElement("details");
          info.className = "peta-rambu-info";
          const ikon = document.createElement("summary");
          ikon.setAttribute("aria-label", "Info arah muka rambu");
          ikon.textContent = "ⓘ";
          const petunjuk = document.createElement("span");
          petunjuk.className = "peta-rambu-info-teks";
          petunjuk.textContent = PETUNJUK_ARAH_MUKA_RAMBU;
          info.append(ikon, petunjuk);
          aksi.appendChild(info);
        }
        if (aksi.childElementCount) baris.appendChild(aksi);
        arah.appendChild(baris);
      });
      el.appendChild(arah);
    }

    const papanTambahan = papanRambuAset(row);
    const areaPapan = document.createElement("div");
    const tampilPapan = papan => {
      areaPapan.replaceChildren();
      const rincian = document.createElement("div");
      rincian.className = "peta-rambu-catatan";
      const label = document.createElement("strong");
      label.textContent = `Papan tambahan daun ${papan.nomor}`;
      rincian.appendChild(label);
      if (papan.teksPapan) {
        const teks = document.createElement("div");
        Object.assign(teks.style, tataHurufPapan(papan.hurufPapan));
        teks.textContent = papan.teksPapan;
        rincian.appendChild(teks);
      }
      if (papan.gambarPapan) {
        const img = document.createElement("img");
        img.alt = "Gambar papan tambahan";
        img.src = papan.gambarPapan;
        img.style.cssText = "width:48px;height:32px;object-fit:contain;display:block";
        rincian.appendChild(img);
      }
      areaPapan.appendChild(rincian);
    };
    if (papanTambahan.length) {
      if (papanTambahan.length > 1) {
        const pilihPapan = document.createElement("select");
        pilihPapan.className = "peta-rambu-pilih";
        pilihPapan.setAttribute("aria-label", "Papan tambahan rambu");
        papanTambahan.forEach((p, i) => pilihPapan.add(new Option(`Papan tambahan daun ${p.nomor}`, String(i))));
        pilihPapan.addEventListener("change", () => tampilPapan(papanTambahan[Number(pilihPapan.value)]));
        el.appendChild(pilihPapan);
      }
      tampilPapan(papanTambahan[0]);
      el.appendChild(areaPapan);
    }

    // ── Koordinat + tombol Edit ──
    const coords = document.createElement("div");
    coords.style.cssText = "font-family:ui-monospace,SFMono-Regular,monospace;font-size:9.5px;color:#94a3b8;margin-top:6px";
    coords.textContent = `${lat?.toFixed(6)}, ${lng?.toFixed(6)}`;
    el.appendChild(coords);
    if (tombolGaya || onEditRef.current || onDeleteRef.current) {
      const aksi = document.createElement("div");
      aksi.style.cssText = "display:flex;gap:6px;margin-top:7px";
      if (tombolGaya) aksi.appendChild(tombolGaya);
      if (onEditRef.current) {
        const btn = document.createElement("button");
        btn.textContent = "Edit Aset";
        btn.style.cssText = "display:block;flex:1;min-width:0;padding:7px 0;background:#2563eb;color:#fff;border:none;border-radius:8px;font-size:11.5px;font-weight:700;cursor:pointer";
        btn.addEventListener("click", () => {
          entry.marker.closePopup();
          onEditRef.current?.(row); // peta tetap terbuka — form edit muncul di atas/sampingnya
        });
        aksi.appendChild(btn);
      }
      if (onDeleteRef.current) {
        // Ikon hapus: langsung menghapus aset (konfirmasi + guard online di
        // handler dashboard yang sama dengan daftar). Sukses → pin diberi
        // tanda silang, popup ditutup.
        const del = document.createElement("button");
        del.title = "Hapus aset ini";
        del.setAttribute("data-testid", "map-delete-asset");
        del.setAttribute("aria-label", "Hapus aset");
        del.style.cssText = "flex:0 0 44px;display:flex;align-items:center;justify-content:center;padding:7px 0;background:#fee2e2;color:#dc2626;border:1px solid #fecaca;border-radius:8px;cursor:pointer";
        del.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>`;
        del.addEventListener("click", async () => {
          if (del.disabled) return;
          del.disabled = true;
          try {
            const ok = await onDeleteRef.current?.(row.id);
            if (!ok) return; // batal / offline / gagal — toast dari handler
            deletedIdsRef.current.add(row.id);
            if (rambu) {
              entry.marker.closePopup();
              setRows(prev => prev.filter(aset => aset.id !== row.id));
              return;
            }
            entry.deleted = true;
            entry.iconKey = "dihapus";
            entry.marker.setIcon(markerIcon("", false, false, true));
            // Nonaktifkan geser SEKALIGUS options.draggable — pin terhapus
            // di-skip oleh efek rekonsiliasi (deletedIdsRef), jadi kunci global
            // takkan meresetnya. Tanpa ini, Leaflet membangun ulang handler drag
            // dari options.draggable saat pin muncul lagi dari cluster → pin
            // terhapus bisa digeser walau peta "Terkunci".
            entry.marker.options.draggable = false;
            entry.marker.dragging?.disable?.();
            entry.draggable = false;
            entry.marker.closePopup();
            jarakPinRef.current?.perbarui();
          } finally { del.disabled = false; }
        });
        aksi.appendChild(del);
      }
      el.appendChild(aksi);
    }

    // ── Komentar hasil impor usulan kolaborasi ──
    // Mandat pemilik: "icon komentar di marker yang dikomentari (berikan fitur
    // hapus perkomentar di peta asli)". Komentar tamu yang sudah DISETUJUI
    // pengelola menempel di sini, tiap baris punya tombol hapusnya sendiri —
    // moderasi butuh pisau bedah, bukan kapak.
    const komentar = (komentarRef.current[row.id] || []);
    if (komentar.length) {
      const kotak = document.createElement("div");
      kotak.style.cssText = "margin-top:8px;padding-top:7px;border-top:1px dashed #cbd5e1";
      kotak.setAttribute("data-testid", `map-komentar-${row.id}`);
      const judul = document.createElement("div");
      judul.style.cssText = "font-size:10.5px;font-weight:700;color:#0f172a;display:flex;align-items:center;gap:4px;margin-bottom:4px";
      judul.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>${komentar.length} komentar lapangan`;
      kotak.appendChild(judul);
      komentar.forEach((k) => {
        const baris = document.createElement("div");
        baris.style.cssText = "display:flex;gap:5px;align-items:flex-start;margin-bottom:4px";
        const teks = document.createElement("div");
        teks.style.cssText = "flex:1;min-width:0;font-size:10.5px;color:#334155;line-height:1.35";
        teks.innerHTML = `${esc(k.teks || "")}<span style="color:#94a3b8"> — ${esc(k.oleh || "Tamu")}</span>`;
        baris.appendChild(teks);
        if (onHapusKomentarRef.current) {
          const hapus = document.createElement("button");
          hapus.type = "button";
          hapus.title = "Hapus komentar ini";
          hapus.setAttribute("aria-label", "Hapus komentar");
          hapus.setAttribute("data-testid", `map-hapus-komentar-${k.id}`);
          hapus.style.cssText = "flex:0 0 auto;padding:2px;background:none;border:0;color:#dc2626;cursor:pointer;line-height:0";
          hapus.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
          hapus.addEventListener("click", async () => {
            if (hapus.disabled) return;
            hapus.disabled = true;
            const ok = await onHapusKomentarRef.current?.(k.id, row.id);
            if (ok) baris.remove();
            else hapus.disabled = false;
          });
          baris.appendChild(hapus);
        }
        kotak.appendChild(baris);
      });
      el.appendChild(kotak);
    }
    return el;
  }, [jarakPinRef, simpanDesainRambu]);

  // Sinkronkan pin secara INKREMENTAL — tidak clearLayers() setiap perubahan,
  // supaya drag pin lain yang sedang berlangsung & popup terbuka tidak mati.
  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;
    const seen = new Set();
    const bounds = [];

    let popupRambuTerbuka;
    const alamat = new Map();
    const opsiPopup = { autoPanPaddingTopLeft: L.point(56, 64), autoPanPaddingBottomRight: L.point(22, 10) };
    const pasangPopup = (entry, popup = () => buildPopupEl(entry)) => {
      entry.marker.bindPopup(popup, typeof popup === "function" ? opsiPopup : undefined);
      if (entry.marker._openPopup) entry.marker.off("click", entry.marker._openPopup, entry.marker);
    };
    const baris = barisMarker.filter(row => !deletedIdsRef.current.has(row.id));
    const markerRows = markerStyle === "photo" ? susunMarkerRambu(baris, { hanyaKhusus: true }) : baris.map(row => ({ row }));
    for (const { row, rambu } of markerRows) {
      const lat = parseCoord(row.koordinat_latitude);
      const lng = parseCoord(row.koordinat_longitude);
      if (lat === null || lng === null) continue;
      const anggota = rambu?.anggota || [row];
      const bersama = anggota.length > 1;
      const key = rambu?.key ?? row.id;
      const draggable = !!canDrag && Boolean(bersama ? onSaveGroupCoords : onSaveCoords);
      if (rambu) anggota.forEach(aset => alamat.set(aset.id, key));
      const offset = !clusterOn ? (rambu?.posisiSejajar || 0) : 0;
      seen.add(key);
      bounds.push([lat, lng]);

      const color = STATUS_COLORS[row.inventory_status] || STATUS_COLORS["Belum Diinventarisasi"];
      const hasPhoto = anggota.some(rowHasPhoto);
      const complete = anggota.every(isPenggunaComplete);
      const selected = anggota.some(aset => selectedIds?.has(aset.id));
      const jmlKomentar = anggota.reduce((n, aset) => n + (komentarRef.current[aset.id] || []).length, 0);
      const iconKey = (rambu ? `rambu|${rambu.iconKey}|${color}|${hasPhoto}|${complete}|${selected}|${offset}`
        : markerStyle === "photo" && hasPhoto
          ? `photo|${color}|${complete}|${selected}|${row.thumbnail_index || 0}|${row.version || 1}`
          : `pin|${color}|${hasPhoto}|${complete}|${selected}|${row.marker_pin || ""}`) + `|k${jmlKomentar}`;
      const icon = () => assetMarkerIcon(row, { color, hasPhoto, complete, selected, style: markerStyle, jmlKomentar, rambu, offset });
      const existing = markersRef.current.get(key);
      const title = rambu ? `Rambu Tidak Bersuar · ${rambu.jumlahDaun} daun` : "";

      if (existing) {
        const popupBerubah = rambu && (existing.iconKey !== iconKey
          || existing.rambu?.anggota.length !== rambu.anggota.length
          || rambu.anggota.some((aset, i) => aset !== existing.rambu?.anggota[i]));
        existing.row = row;
        existing.rambu = rambu;
        if (!existing.asetSaatMulaiGeser && !existing.menyimpanGeseran && (existing.lat !== lat || existing.lng !== lng)) {
          existing.marker.setLatLng([lat, lng]);
          layer.refreshClusters?.(existing.marker);
        }
        existing.lat = lat; existing.lng = lng;
        if (existing.iconKey !== iconKey) { existing.marker.setIcon(icon()); existing.iconKey = iconKey; }
        if (existing.marker.options.title !== title && title) {
          existing.marker.options.title = title;
          existing.marker.getElement()?.setAttribute("title", title);
        }
        if (rambu && existing.marker.isPopupOpen()) {
          popupRambuTerbuka = existing.marker.getPopup();
          if (popupBerubah) popupRambuTerbuka?.update();
        }
        if (existing.draggable !== draggable) {
          existing.marker.options.draggable = draggable;
          const d = existing.marker.dragging;
          if (d) { if (draggable && !existing.menyimpanGeseran) d.enable(); else d.disable(); }
          existing.draggable = draggable;
        }
        continue;
      }

      const marker = L.marker([lat, lng], { icon: icon(), draggable,
        ...(title ? { title } : {}) });
      const entry = { marker, row, rambu, lat, lng, iconKey, draggable };
      pasangPopup(entry);
      marker.on("click", event => {
        // Klik pin yang telah dimekarkan harus tetap berada di marker.
        // Klik latar ditangani Leaflet sebagai perintah melipat cluster.
        L.DomEvent.stopPropagation(event);
        const adaPengukuran = jarakPinRef.current?.pilih(key);
        if (selectModeRef.current && toggleMarkerRef.current) {
          toggleMarkerRef.current(entry.rambu?.anggota.map(aset => aset.id) || [entry.row.id]);
        } else if (adaPengukuran && !entry.rambu && !marker._spiderLeg) marker.closePopup();
        else marker.openPopup();
      });

      marker.on("dragstart", () => {
        entry.asetSaatMulaiGeser = entry.rambu?.anggota || [entry.row];
        jarakPinRef.current?.mulaiGeser(key);
      });
      marker.on("drag", () => jarakPinRef.current?.saatGeser(key));
      marker.on("dragend", async () => {
        const aset = entry.asetSaatMulaiGeser;
        entry.asetSaatMulaiGeser = null;
        if (!aset || entry.menyimpanGeseran) return;
        const ll = marker.getLatLng();
        const newLat = ll.lat.toFixed(6);
        const newLng = ll.lng.toFixed(6);
        const bersama = aset.length > 1;
        let receipts;
        entry.menyimpanGeseran = true;
        marker.dragging?.disable();
        try {
          receipts = bersama ? await onSaveGroupRef.current(aset, newLat, newLng)
            : [await onSaveRef.current(aset[0], newLat, newLng)];
        } catch {
          marker.setLatLng([entry.lat, entry.lng]);
          jarakPinRef.current?.selesaiGeser(key);
          return;
        } finally {
          entry.menyimpanGeseran = false;
          if (entry.draggable) marker.dragging?.enable();
        }
        entry.lat = parseFloat(newLat); entry.lng = parseFloat(newLng);
        marker.setLatLng([entry.lat, entry.lng]);
        jarakPinRef.current?.selesaiGeser(key, true);
        layerRef.current?.refreshClusters?.(marker);
        if (entry.rambu && (parseCoord(aset[0].koordinat_latitude) !== entry.lat
            || parseCoord(aset[0].koordinat_longitude) !== entry.lng)) {
          pindahJejakRef.current = { id: aset[0].id, key };
        }
        setRows(prev => ubahKoordinatBaris(prev, aset, newLat, newLng));
        toast.success(bersama ? `Koordinat ${aset.length} aset pada tiang ini masuk antrean sinkronisasi`
          : `Koordinat "${aset[0].asset_name || aset[0].asset_code}" masuk antrean sinkronisasi`);
        receipts.forEach((receipt, i) => terimaVersiTitik(receipt, aset[i].id, newLat, newLng));
        if (bersama) {
          Promise.allSettled(receipts.map(receipt => receipt.confirmation)).then(hasil => {
            if (hasil.some(item => item.status === "rejected")) {
              toast.error("Sinkronisasi koordinat tiang perlu diperiksa di Perlu Tindakan.");
            }
          });
        }
      });

      marker.addTo(layer);
      markersRef.current.set(key, entry);
    }
    markerIdAsetRef.current = alamat;
    const jejak = pindahJejakRef.current;
    if (jejak && alamat.get(jejak.id) !== jejak.key) {
      pindahJejakRef.current = null;
      jarakPinRef.current?.pindahSumber(jejak.key, alamat.get(jejak.id));
    }

    // Buang pin milik baris yang tak tampil (filter kelompok/filter berubah).
    // KECUALI pin bersilang (aset baru dihapus): dibiarkan tampil sebagai
    // jejak visual sampai peta ditutup, meski barisnya hilang dari data.
    for (const [id, entry] of Array.from(markersRef.current.entries())) {
      if (!seen.has(id)) {
        if (deletedIdsRef.current.has(id)) continue;
        layer.removeLayer(entry.marker); // dari cluster group (bukan .remove())
        markersRef.current.delete(id);
      }
    }

    const pindah = pindahPopupRef.current;
    if (pindah) {
      pindahPopupRef.current = null;
      const { id, entry, popup, fokus } = pindah;
      const tujuan = markersRef.current.get(alamat.get(id) ?? id);
      if (popup.isOpen() && tujuan) {
        if (entry !== tujuan && layer.hasLayer(entry.marker)) pasangPopup(entry);
        tujuan.popupAssetId = id;
        tujuan.marker.unbindPopup();
        pasangPopup(tujuan, popup);
        popupRambuTerbuka = popup;
        if (map.hasLayer(tujuan.marker)) popup.setLatLng(tujuan.marker.getLatLng());
        popup.setContent(() => buildPopupEl(tujuan));
        const sakelar = popup.getElement()?.querySelector(".peta-rambu-ganti-gaya");
        sakelar?.classList.add("peta-rambu-beralih");
        tujuan.marker.getElement()?.firstElementChild?.classList.add("peta-rambu-muncul");
        if (fokus) sakelar?.focus({ preventScroll: true });
      } else {
        if (layer.hasLayer(entry.marker)) pasangPopup(entry);
        popup.remove();
      }
    }
    jarakPinRef.current?.perbarui();
    if (bounds.length > 0 && !didFitRef.current) {
      didFitRef.current = true;
      // Saat memuat ulang, pertahankan fokus popup. fitBounds setelah
      // autoPan Leaflet akan memotong pilihan rambu di tepi atas peta.
      if (popupRambuTerbuka?.isOpen()) return;
      // Batasi auto-fit di z19 (native OSM) agar tidak langsung buram;
      // pengguna dapat memperbesar manual hingga z22 untuk memisahkan pin.
      map.fitBounds(bounds, { padding: [30, 30], maxZoom: 19 });
    }
  }, [barisMarker, canEdit, canDrag, onSaveGroupCoords, onSaveCoords, buildPopupEl, terimaVersiTitik, selectedIds, markerStyle, komentarVersi, jarakPinRef, clusterOn]);

  useEffect(() => {
    const map = mapRef.current;
    if (!visible || !asetTujuan || !map) {
      fokusTerakhirRef.current = null;
      return undefined;
    }
    const sebelumnya = fokusTerakhirRef.current;
    const tujuanSama = sebelumnya?.asset === asetTujuan;
    if (tujuanSama && (!sebelumnya.loading || loading)) return undefined;
    // Navigasi langsung lebih baru daripada permintaan fit hasil pencarian.
    didFitRef.current = true;
    mintaFitRef.current = false;
    let aktif = true;
    const frame = requestAnimationFrame(() => {
      fokusTerakhirRef.current = { asset: asetTujuan, loading };
      // Marker tambahan bisa masuk cluster setelah data peta tiba.
      const key = markerIdAsetRef.current.get(asetTujuan.id) ?? asetTujuan.id;
      if (tujuanSama && markersRef.current.get(key)?.marker.isPopupOpen()) return;
      map.invalidateSize({ animate: false, pan: false });
      fokusAset(asetTujuan, { pusatkan: true, masihAktif: () => aktif });
      if (!tujuanSama) mapWrapRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    });
    return () => {
      aktif = false;
      cancelAnimationFrame(frame);
    };
  }, [visible, asetTujuan, fokusAset, loading]);

  // ── Label nama aset di samping marker ────────────────────────────────
  //
  // Permintaan pemilik: *"tambahkan fitur label yang menampilkan nama-nama
  // asetnya … pastikan rapi mengingat ada cluster dan berdekatan satu dengan
  // lainnya."*
  //
  // Yang sulit bukan menggambarnya, melainkan membuatnya rapi. Label permanen
  // pada peta padat saling menimpa sampai tak satu pun terbaca — dan yang
  // tertimpa tak menghilang, ia menjadi coretan di atas peta. Karena itu tiap
  // kali peta bergerak, label dipilih ulang: yang kotaknya bertabrakan dengan
  // label yang sudah dipilih tidak ditampilkan.
  //
  // Marker yang sedang MASUK CLUSTER dilewati: ia tak tergambar, jadi labelnya
  // pun tak boleh ikut dihitung — kalau ikut, ia menghabiskan jatah ruang bagi
  // label yang benar-benar tampak.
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
    const batas = 80; // toleransi di luar layar supaya label tak berkedip saat digeser
    const kandidat = [];
    for (const [id, entry] of markersRef.current.entries()) {
      // Anggota cluster yang sedang mengerut tak tergambar.
      if (layer && typeof layer.getVisibleParent === "function") {
        let induk = null;
        try { induk = layer.getVisibleParent(entry.marker); } catch { induk = null; }
        if (induk && induk !== entry.marker) continue;
      }
      const nama = entry.rambu?.anggota.length > 1
        ? `${entry.rambu.jumlahDaun} daun rambu`
        : String(entry.row?.asset_name || entry.row?.asset_code || "").trim();
      if (!nama) continue;
      let p;
      try { p = map.latLngToContainerPoint([entry.lat, entry.lng]); } catch { continue; }
      if (p.x < -batas || p.y < -batas
        || p.x > (ukuran.x || 0) + batas || p.y > (ukuran.y || 0) + batas) continue;
      kandidat.push({ id, nama, kotak: kotakLabel(p.x, p.y, nama) });
    }
    const tampil = pilihLabelTampil(kandidat);
    const nama = new Map(kandidat.map((k) => [k.id, k.nama]));
    for (const [id, entry] of markersRef.current.entries()) {
      const perlu = tampil.has(id);
      if (perlu && !entry.berlabel) {
        try {
          const teks = nama.get(id) || "";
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

  // Label dihitung ulang tiap peta bergerak, membesar, atau cluster mengembang.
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
  }, [perbaruiLabel, labelOn, clusterOn, displayRows, markerStyle]);

  // Mode Seleksi mematikan box-zoom bawaan Shift+seret (kita pakai Shift+seret
  // untuk KOTAK SELEKSI). Dipulihkan saat mode dimatikan.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.boxZoom) return;
    if (selectMode) map.boxZoom.disable(); else map.boxZoom.enable();
    return () => { try { mapRef.current?.boxZoom?.enable(); } catch { /* map dilepas */ } };
  }, [selectMode]);

  // Bilah Mode Seleksi / "Pilih Area" muncul-hilang DI ATAS peta → kanvas
  // leaflet bergeser & lebarnya bisa berubah (scrollbar). Hitung ulang ukuran
  // setelah tata letak mengendap (rAF + fallback timeout) agar ubin tak basi.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return undefined;
    const recalc = () => { try { map.invalidateSize({ animate: false }); } catch { /* map dilepas */ } };
    const raf = requestAnimationFrame(recalc);
    const t = setTimeout(recalc, 160);
    return () => { cancelAnimationFrame(raf); clearTimeout(t); };
  }, [selectMode, drawArea]);

  // Kursor crosshair saat Mode Seleksi — DISETEL LEWAT REF (inline style), BUKAN
  // className React. Elemen kanvas ini juga dikelola Leaflet (menambah kelas
  // .leaflet-container/.leaflet-fade-anim dll.); bila className-nya diubah React
  // saat mode berganti, seluruh kelas Leaflet TERTIMPA → basemap hilang &
  // hanya marker tersisa. Menyetel style.cursor tak menyentuh daftar kelas.
  useEffect(() => {
    const el = containerRef.current;
    if (el) el.style.cursor = selectMode ? "crosshair" : "";
  }, [selectMode]);

  // Kotak seleksi (rubber-band) berbasis Pointer Events → jalan di PC (Shift+
  // seret) maupun HP (tombol "Pilih Area" lalu seret satu jari). Semua pin di
  // dalam kotak ditambahkan ke seleksi. Pan peta dinonaktifkan selama menggambar.
  useEffect(() => {
    const wrap = mapWrapRef.current;
    const map = mapRef.current;
    if (!wrap || !map) return;
    let active = false, startX = 0, startY = 0, boxEl = null, capId = null;
    const shouldStart = (e) => selectModeRef.current && (e.shiftKey || drawAreaRef.current);
    // Jangan mulai kotak bila menekan PIN/popup/kontrol (biarkan klik pin =
    // pilih/lepas). Kotak hanya dari area kosong peta.
    //
    // `[data-peta-panel]` menutup panel React kita sendiri (Lapis Denah &
    // pemilih lantai). Keduanya anak DOM dari `wrap` — elemen yang SAMA yang
    // dipasangi listener ini — sehingga tanpa pengecualian ini menyentuh
    // tombolnya ikut memulai kotak seleksi: `setPointerCapture` di bawah
    // membuat Chrome menelan `click` pada keturunan `wrap`, jadi tombolnya
    // tak bereaksi, sementara mode "Pilih Area" mati sendiri tanpa penjelasan.
    // Selektor Leaflet di bawah tak menolongnya — panel ini memakai kelas
    // Tailwind, bukan `.leaflet-*` (temuan tinjauan).
    const onControlOrMarker = (e) => {
      const t = e.target;
      return !!(t && t.closest && (t.closest("[data-peta-panel]") || t.closest(".leaflet-marker-icon") || t.closest(".leaflet-popup") || t.closest(".leaflet-control") || t.closest(".leaflet-marker-pane")));
    };
    const rectOf = () => wrap.getBoundingClientRect();
    const onDown = (e) => {
      if (active || !shouldStart(e) || onControlOrMarker(e)) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const r = rectOf();
      active = true; startX = e.clientX - r.left; startY = e.clientY - r.top;
      try { map.dragging.disable(); } catch { /* noop */ }
      boxEl = document.createElement("div");
      boxEl.style.cssText = "position:absolute;z-index:650;pointer-events:none;border:2px dashed #f59e0b;background:rgba(245,158,11,.14);border-radius:4px;left:" + startX + "px;top:" + startY + "px;width:0;height:0;";
      wrap.appendChild(boxEl);
      capId = e.pointerId;
      try { wrap.setPointerCapture(capId); } catch { /* noop */ }
      e.preventDefault();
    };
    const onMove = (e) => {
      if (!active || !boxEl) return;
      const r = rectOf();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      boxEl.style.left = Math.min(startX, x) + "px";
      boxEl.style.top = Math.min(startY, y) + "px";
      boxEl.style.width = Math.abs(x - startX) + "px";
      boxEl.style.height = Math.abs(y - startY) + "px";
    };
    const onUp = (e) => {
      if (!active) return;
      active = false;
      try { map.dragging.enable(); } catch { /* noop */ }
      try { if (capId != null) wrap.releasePointerCapture(capId); } catch { /* noop */ }
      const r = rectOf();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      const moved = Math.abs(x - startX) > 6 || Math.abs(y - startY) > 6;
      if (boxEl) { boxEl.remove(); boxEl = null; }
      if (drawAreaRef.current) setDrawArea(false); // sekali pakai (HP)
      if (!moved) return; // ketukan kecil → biarkan handler pin yang tangani
      const p1 = map.containerPointToLatLng([Math.min(startX, x), Math.min(startY, y)]);
      const p2 = map.containerPointToLatLng([Math.max(startX, x), Math.max(startY, y)]);
      const b = L.latLngBounds(p1, p2);
      const ids = [];
      for (const entry of markersRef.current.values()) {
        if (deletedIdsRef.current.has(entry.row.id)) continue;
        if (b.contains([entry.lat, entry.lng])) {
          ids.push(...(entry.rambu?.anggota.map(aset => aset.id) || [entry.row.id]));
        }
      }
      if (ids.length) { selectManyRef.current?.(ids); toast.success(`${ids.length} pin terpilih dari area`); }
      else toast.info("Tidak ada pin di dalam area itu");
    };
    wrap.addEventListener("pointerdown", onDown);
    wrap.addEventListener("pointermove", onMove);
    wrap.addEventListener("pointerup", onUp);
    wrap.addEventListener("pointercancel", onUp);
    return () => {
      wrap.removeEventListener("pointerdown", onDown);
      wrap.removeEventListener("pointermove", onMove);
      wrap.removeEventListener("pointerup", onUp);
      wrap.removeEventListener("pointercancel", onUp);
      if (boxEl) boxEl.remove();
    };
  }, []);

  // ── Bar peta: satu baris, label lepas bertahap ───────────────────────────
  // Diukur dari lebar KONTAINER, bukan viewport — lihat `lib/labelRingkas`.
  // Urutan array = urutan pelepasan label: kontrol dengan ikon paling
  // gamblang & label paling panjang dilepas duluan. "Terkunci" ditahan
  // PALING AKHIR: label itu memberi tahu apakah marker bisa tergeser tak
  // sengaja — satu-satunya keterangan di bar ini yang bisa merusak data
  // koordinat bila salah dibaca.
  const [barPetaRef, lebarBarPeta] = useLebarElemen();
  const itemBarPeta = useMemo(() => {
    const d = [];
    if (canSelect) d.push({ kunci: "seleksi", lebarIkon: 36, label: "Mode Seleksi: Aktif" });
    d.push({ kunci: "muatUlang", lebarIkon: 36, label: "Muat Ulang" });
    d.push({ kunci: "cluster", lebarIkon: 36, label: "Cluster: Aktif" });
    d.push({ kunci: "marker", lebarIkon: 36, label: "Marker: Foto" });
    d.push({ kunci: "label", lebarIkon: 36, label: "Label: Aktif" });
    d.push({ kunci: "denah", lebarIkon: 36, label: "Denah: Aktif" });
    d.push({ kunci: "citra", lebarIkon: 36, label: "Eksisting: Aktif" });
    d.push({ kunci: "ukur", lebarIkon: 36, label: "Ukur: Aktif" });
    if (groups.length > 0) d.push({ kunci: "grup", lebarIkon: 96, lebarPenuh: 240 });
    d.push({ kunci: "unduh", lebarIkon: 36, label: "Unduh" });
    if (onShare) d.push({ kunci: "bagikan", lebarIkon: 36, label: "Bagikan" });
    if (canEdit) d.push({ kunci: "kunci", lebarIkon: 36, label: "Geser: Aktif" });
    return d;
  }, [canSelect, groups.length, onShare, canEdit]);
  // `lebarTetap`: ikon peta (32) + lebar MINIMUM blok judul (150). Tanpa jatah
  // judul, blok `flex-1` itu tergencet sampai "Peta Aset" pecah dua baris dan
  // menimpa keterangan jumlah titik di bawahnya — persis keluhan pemilik pada
  // tangkapan layar iPad Pro 1366.
  const lepasPeta = labelDilepas(lebarBarPeta, itemBarPeta, { celah: 8, lebarTetap: 182 });
  const petaTampil = (kunci) => !lepasPeta.has(kunci);

  return (
    <div className="space-y-2" data-testid="asset-map-fullview">
      {/* ── Bar peta: info + filter kelompok + unduh ──
          HP: SATU baris — [ikon · judul · menu gabungan]; filter Barang Serupa
          + Unduh + Muat Ulang dilebur ke SATU tombol ber-menu (ikonnya menandai
          filter aktif). sm+ tetap kontrol terpisah.

          SATU BARIS DI SEGALA UKURAN, TANPA GESER SAMPING. `flex-wrap` sudah
          lama dibuang (baris kedua mendorong peta ke bawah). Yang dibuang
          SEKARANG adalah dua sisanya: `overflow-x-auto` — katup itu ternyata
          bukan kasus ekstrem melainkan kejadian sehari-hari — dan ambang label
          `xl:` yang membaca VIEWPORT. Pada iPad Pro 1366 (`xl` menyala) SELURUH
          label ikut dirender, barisnya meluber, judul "Peta Aset" tergencet
          sampai pecah dua baris dan menimpa keterangan jumlah titik.
          Kini lebar bar diukur ResizeObserver dan label dilepas satu per satu
          (`lib/labelRingkas`) sampai muat — blok judul dijatah lebar minimum
          agar ia tak lagi jadi korban pertama.
          Tombol "X tutup" dihapus di semua ukuran: tombol "Peta" di toolbar
          sudah berperan sebagai saklar, dan tombol Back HP sudah dijaga
          useBackGuard — satu pintu keluar sudah cukup, dan ruangnya berharga. */}
      <div ref={barPetaRef} className="bg-card rounded-xl border border-border shadow-sm p-1.5 sm:p-2 flex items-center gap-1.5 sm:gap-2 flex-nowrap">
        <span className="w-8 h-8 rounded-lg bg-teal-600 flex items-center justify-center flex-shrink-0">
          <MapPinned className="w-4 h-4 text-white" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold text-foreground leading-tight truncate">Peta Aset</p>
          <p className="text-[11px] text-muted-foreground truncate">
            {loadedOnce
              ? (
                <>
                  <span className="sm:hidden">
                    <span className="font-semibold text-foreground/80">{displayRows.length}</span>/{total} aset{hasSelection ? " · terpilih" : activeFilterCount > 0 ? " · terfilter" : ""}{truncated ? " · belum semua termuat" : ""}
                  </span>
                  <span className="hidden sm:inline">
                    <span className="font-semibold text-foreground/80">{displayRows.length}</span> {hasSelection ? "aset terpilih" : `dari ${total} aset berkoordinat${activeFilterCount > 0 ? " (terfilter)" : ""}`}{truncated ? " — sebagian belum dimuat" : ""}
                  </span>
                </>
              )
              : (activityName || "Memuat…")}
          </p>
        </div>
        {/* ── Menu gabungan (hanya HP): Barang Serupa + Unduh + Muat Ulang
            dalam satu tombol — ikon Layers menyala violet + titik penanda
            saat filter kelompok aktif ── */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Menu peta: filter barang serupa, unduh, muat ulang"
              className="relative h-9 px-2 rounded-lg border border-border flex sm:hidden items-center gap-0.5 hover:bg-muted flex-shrink-0"
              data-testid="asset-map-mobile-menu"
            >
              {loading
                ? <Loader2 className="w-4 h-4 animate-spin text-teal-600" />
                : <Layers className={`w-4 h-4 ${groupKey !== "__semua__" ? "text-violet-500" : "text-muted-foreground"}`} />}
              {groupKey !== "__semua__" && (
                <span className="absolute top-1.5 right-5 w-1.5 h-1.5 rounded-full bg-violet-500" aria-hidden="true" />
              )}
              <ChevronDown className="w-3.5 h-3.5 text-muted-foreground" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            {groups.length > 0 && (
              <>
                <DropdownMenuLabel className="text-[11px] flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-violet-500" />Barang Serupa ({groups.length} jenis)
                </DropdownMenuLabel>
                <div className="max-h-60 overflow-y-auto">
                  <DropdownMenuRadioGroup value={groupKey} onValueChange={changeGroup}>
                    <DropdownMenuRadioItem className="min-h-[42px] border-b border-border/60" value="__semua__" data-testid="map-menu-group-all">Semua barang</DropdownMenuRadioItem>
                    {groups.map((g) => (
                      <DropdownMenuRadioItem className="min-h-[42px] border-b border-border/40 last:border-b-0" key={g.key} value={g.key}>
                        <span className="flex items-center gap-2 w-full">
                          <span className="font-mono text-[10px] text-muted-foreground shrink-0">{g.code}</span>
                          <span className="flex-1 truncate">{g.name}</span>
                          <span className="text-[10px] font-semibold text-violet-600 dark:text-violet-400 shrink-0">{g.count} unit</span>
                        </span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </div>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuLabel className="text-[11px] flex items-center gap-1.5">
              <Download className="w-3.5 h-3.5 text-muted-foreground" />Unduh Titik Peta
            </DropdownMenuLabel>
            <DropdownMenuItem className="min-h-[42px]" onClick={() => downloadGeo("kml")} data-testid="map-menu-kml">KML (Google Earth)</DropdownMenuItem>
            <DropdownMenuItem className="min-h-[42px]" onClick={() => downloadGeo("kmz")} data-testid="map-menu-kmz">KMZ (terkompresi)</DropdownMenuItem>
            <DropdownMenuItem className="min-h-[42px]" onClick={() => downloadGeo("shp")} data-testid="map-menu-shp">SHP (Shapefile ZIP)</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="min-h-[42px]" onClick={() => { didFitRef.current = false; load(); setGeserVersi((v) => v + 1); }} disabled={loading} data-testid="map-menu-refresh">
              <RefreshCw className="w-4 h-4 mr-2" />Muat Ulang Peta
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="min-h-[42px]" onClick={toggleCluster} data-testid="map-menu-cluster-toggle">
              <Boxes className={`w-4 h-4 mr-2 ${clusterOn ? "text-blue-600 dark:text-blue-400" : "text-muted-foreground"}`} />
              Pengelompokan Marker: {clusterOn ? "Aktif" : "Mati"}
            </DropdownMenuItem>
            <DropdownMenuItem className="min-h-[42px]" onClick={() => setMarkerStyle((s) => (s === "photo" ? "pin" : "photo"))} data-testid="map-menu-marker-style">
              <ImageIcon className={`w-4 h-4 mr-2 ${markerStyle === "photo" ? "text-blue-600 dark:text-blue-400" : "text-muted-foreground"}`} />
              Gaya Marker: {markerStyle === "photo" ? "Foto (sampul)" : "Pin"}
            </DropdownMenuItem>
            <DropdownMenuItem className="min-h-[42px]" onClick={() => setLabelOn((v) => !v)} data-testid="map-menu-label">
              <Tag className={`w-4 h-4 mr-2 ${labelOn ? "text-blue-600 dark:text-blue-400" : "text-muted-foreground"}`} />
              Label Nama Aset: {labelOn ? "Aktif" : "Mati"}
            </DropdownMenuItem>
            <DropdownMenuItem className="min-h-[42px]" onClick={() => setUkurOn((v) => !v)} data-testid="map-menu-ukur">
              <Ruler className={`w-4 h-4 mr-2 ${ukurOn ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`} />
              Alat Ukur: {ukurOn ? "Aktif" : "Mati"}
            </DropdownMenuItem>
            {canSelect && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="min-h-[42px]" onClick={() => setSelectMode((v) => { if (v) setDrawArea(false); return !v; })} data-testid="map-menu-select-toggle">
                  <MousePointerClick className={`w-4 h-4 mr-2 ${selectMode ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`} />
                  Mode Seleksi: {selectMode ? "Aktif" : "Mati"}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {canEdit && (
          <button
            type="button"
            onClick={() => setDragUnlocked((v) => !v)}
            aria-label={dragUnlocked ? "Kunci geser marker" : "Buka kunci geser marker"}
            aria-pressed={dragUnlocked}
            title={dragUnlocked
              ? "Klik pin untuk mengukur jarak, atau seret untuk mengubah koordinat"
              : "Marker terkunci (aman dilihat) — ketuk untuk membuka & geser koordinat"}
            className={`h-9 rounded-lg border flex items-center gap-1 flex-shrink-0 ${
              petaTampil("kunci") ? "w-auto px-2.5 justify-start" : "w-9 justify-center"} ${
              dragUnlocked
                ? "border-amber-400 dark:border-amber-700 text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40"
                : "border-border text-foreground/80 hover:bg-muted"}`}
            data-testid="asset-map-drag-lock"
          >
            {dragUnlocked ? <LockOpen className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
            {petaTampil("kunci") && (
              <span className="text-xs font-semibold">{dragUnlocked ? "Geser: Aktif" : "Terkunci"}</span>
            )}
          </button>
        )}
        {onShare && (
          <button
            type="button"
            onClick={() => onShare(lingkupBagikan())}
            aria-label="Bagikan peta kolaboratif"
            title="Bagikan peta kolaboratif (link publik)"
            className={`h-9 rounded-lg border border-blue-300 dark:border-blue-800 text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950 flex items-center gap-1 flex-shrink-0 ${
              petaTampil("bagikan") ? "w-auto px-2.5 justify-start" : "w-9 justify-center"}`}
            data-testid="asset-map-share"
          >
            <Share2 className="w-4 h-4" />
            {petaTampil("bagikan") && <span className="text-xs font-semibold">Bagikan</span>}
          </button>
        )}
        {activeFilterCount > 0 && (
          <span className="hidden md:flex items-center gap-1 px-2 h-7 rounded-full bg-teal-600/10 text-teal-700 dark:text-teal-400 text-[11px] font-semibold flex-shrink-0" data-testid="asset-map-filter-badge">
            <Filter className="w-3 h-3" />{activeFilterCount} filter
          </span>
        )}
        {/* Filter Barang Serupa (≥sm) — di HP menyatu ke menu gabungan */}
        {groups.length > 0 && (
          <Select value={groupKey} onValueChange={changeGroup}>
            {/* TANPA `flex-shrink-0` — katup terakhir bar ini. Bila setelah
                semua label dilepas pun barisnya masih kurang lebar, Select
                inilah yang menyusut (isinya sudah `truncate`), bukan barisnya
                yang menggeser samping. */}
            <SelectTrigger className={`hidden sm:flex h-9 w-auto px-2 text-[11px] gap-1 min-w-0 ${petaTampil("grup") ? "max-w-[240px]" : "max-w-[96px]"}`} aria-label="Filter barang serupa" data-testid="asset-map-group-filter">
              <Layers className="w-3.5 h-3.5 text-violet-500 flex-shrink-0" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-80 min-w-[280px]">
              <SelectItem value="__semua__" className="border-b border-border/60">Semua barang ({groups.length} jenis)</SelectItem>
              {groups.map((g) => (
                <SelectItem key={g.key} value={g.key} className="border-b border-border/40 last:border-b-0">
                  <span className="flex items-center gap-2 w-full">
                    <span className="font-mono text-[10px] text-muted-foreground shrink-0">{g.code}</span>
                    <span className="flex-1 truncate">{g.name}</span>
                    <span className="text-[10px] font-semibold text-violet-600 dark:text-violet-400 shrink-0">{g.count} unit</span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={`h-9 rounded-lg border border-border text-xs font-medium text-foreground/80 hidden sm:flex items-center gap-1 hover:bg-muted flex-shrink-0 ${
                petaTampil("unduh") ? "w-auto px-2.5 justify-start" : "w-9 px-0 justify-center"}`}
              aria-label="Unduh titik peta"
              title="Unduh titik peta (KML/KMZ/SHP)"
              data-testid="asset-map-download"
            >
              <Download className="w-3.5 h-3.5" />
              {petaTampil("unduh") && <span>Unduh</span>}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem onClick={() => downloadGeo("kml")} data-testid="map-download-kml">
              <MapPinned className="w-4 h-4 mr-2" />KML (Google Earth)
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => downloadGeo("kmz")} data-testid="map-download-kmz">
              <MapPinned className="w-4 h-4 mr-2" />KMZ (terkompresi)
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => downloadGeo("shp")} data-testid="map-download-shp">
              <MapPinned className="w-4 h-4 mr-2" />SHP (Shapefile ZIP)
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {canSelect && (
          <button
            type="button"
            onClick={() => setSelectMode((v) => { if (v) setDrawArea(false); return !v; })}
            aria-pressed={selectMode}
            className={`h-9 rounded-lg border text-xs font-semibold hidden sm:flex items-center gap-1 flex-shrink-0 transition-colors ${
              petaTampil("seleksi") ? "w-auto px-2.5 justify-start" : "w-9 px-0 justify-center"} ${
              selectMode
                ? "border-amber-500 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                : "border-border text-foreground/80 hover:bg-muted"
            }`}
            aria-label={selectMode ? "Matikan mode seleksi" : "Hidupkan mode seleksi pin"}
            title={selectMode ? "Klik pin = pilih/lepas · Shift+seret = kotak seleksi" : "Pilih beberapa pin untuk Edit Massal"}
            data-testid="asset-map-select-toggle"
          >
            <MousePointerClick className="w-3.5 h-3.5" />
            {petaTampil("seleksi") && <span>{selectMode ? "Mode Seleksi: Aktif" : "Mode Seleksi"}</span>}
          </button>
        )}
        <button
          type="button"
          onClick={() => setDenahOn((v) => !v)}
          aria-pressed={denahOn}
          className={`h-9 rounded-lg border text-xs font-medium flex items-center gap-1 flex-shrink-0 transition-colors ${
            petaTampil("denah") ? "w-auto px-2.5 justify-start" : "w-9 justify-center"} ${
            denahOn
              ? "border-teal-500 bg-teal-500/10 text-teal-600 dark:text-teal-400"
              : "border-border text-foreground/80 hover:bg-muted"
          }`}
          aria-label={denahOn ? "Sembunyikan denah kawasan" : "Tampilkan denah kawasan"}
          title={denahOn
            ? "Denah berlapis tampil — poligon kawasan, zona, gedung mengikuti zoom"
            : "Tampilkan denah kawasan berlapis (kawasan → gedung → ruangan)"}
          data-testid="asset-map-denah-toggle"
        >
          <LandPlot className="w-3.5 h-3.5" />
          {petaTampil("denah") && <span>Denah: {denahOn ? "Aktif" : "Mati"}</span>}
        </button>
        <button
          type="button"
          onClick={() => setCitraOn((v) => !v)}
          aria-pressed={citraOn}
          className={`h-9 rounded-lg border text-xs font-medium flex items-center gap-1 flex-shrink-0 transition-colors ${
            petaTampil("citra") ? "w-auto px-2.5 justify-start" : "w-9 justify-center"} ${
            citraOn
              ? "border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-400"
              : "border-border text-foreground/80 hover:bg-muted"
          }`}
          aria-label={citraOn ? "Sembunyikan lapisan kondisi eksisting" : "Tampilkan lapisan kondisi eksisting"}
          title={citraOn ? "Lapisan eksisting tampil" : "Tampilkan citra & gambar kondisi eksisting"}
          data-testid="asset-map-citra-toggle"
        >
          <Satellite className="w-3.5 h-3.5" />
          {petaTampil("citra") && <span>Eksisting: {citraOn ? "Aktif" : "Mati"}</span>}
        </button>
        <button
          type="button"
          onClick={toggleCluster}
          aria-pressed={clusterOn}
          className={`h-9 rounded-lg border text-xs font-medium hidden sm:flex items-center gap-1 flex-shrink-0 transition-colors ${
            petaTampil("cluster") ? "w-auto px-2.5 justify-start" : "w-9 px-0 justify-center"} ${
            clusterOn
              ? "border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-400"
              : "border-border text-foreground/80 hover:bg-muted"
          }`}
          aria-label={clusterOn ? "Matikan pengelompokan marker" : "Hidupkan pengelompokan marker"}
          title={clusterOn ? "Marker berdekatan dikelompokkan — klik untuk matikan" : "Marker tampil satu per satu — klik untuk kelompokkan"}
          data-testid="asset-map-cluster-toggle"
        >
          <Boxes className="w-3.5 h-3.5" />
          {petaTampil("cluster") && <span>Cluster: {clusterOn ? "Aktif" : "Mati"}</span>}
        </button>
        {/* Gaya Marker (Pin ↔ Foto sampul). Sebelumnya HANYA ada di menu
            gabungan HP — di tablet & desktop pemakai tak punya jalan sama
            sekali untuk menggantinya, padahal justru di layar lebar tampilan
            foto paling berguna. */}
        <button
          type="button"
          onClick={() => setMarkerStyle((s) => (s === "photo" ? "pin" : "photo"))}
          aria-pressed={markerStyle === "photo"}
          className={`h-9 rounded-lg border text-xs font-medium hidden sm:flex items-center gap-1 flex-shrink-0 transition-colors ${
            petaTampil("marker") ? "w-auto px-2.5 justify-start" : "w-9 px-0 justify-center"} ${
            markerStyle === "photo"
              ? "border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-400"
              : "border-border text-foreground/80 hover:bg-muted"
          }`}
          aria-label={markerStyle === "photo" ? "Ganti marker ke pin" : "Ganti marker ke foto sampul"}
          title={markerStyle === "photo"
            ? "Marker menampilkan FOTO sampul aset — klik untuk kembali ke pin"
            : "Marker berupa pin warna — klik untuk menampilkan foto sampul aset"}
          data-testid="asset-map-marker-style"
        >
          <ImageIcon className="w-3.5 h-3.5" />
          {petaTampil("marker") && <span>Marker: {markerStyle === "photo" ? "Foto" : "Pin"}</span>}
        </button>
        {/* Label nama aset di samping marker. Bersebelahan dengan Gaya Marker
            karena keduanya mengatur RUPA marker, bukan isi petanya. */}
        <button
          type="button"
          onClick={() => setLabelOn((v) => !v)}
          aria-pressed={labelOn}
          className={`h-9 rounded-lg border text-xs font-medium hidden sm:flex items-center gap-1 flex-shrink-0 transition-colors ${
            petaTampil("label") ? "w-auto px-2.5 justify-start" : "w-9 px-0 justify-center"} ${
            labelOn
              ? "border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-400"
              : "border-border text-foreground/80 hover:bg-muted"
          }`}
          aria-label={labelOn ? "Sembunyikan label nama aset" : "Tampilkan label nama aset"}
          title={labelOn
            ? "Nama aset tampil di samping marker — klik untuk sembunyikan"
            : "Tampilkan nama aset di samping marker (label yang bertindih disembunyikan otomatis)"}
          data-testid="asset-map-label-toggle"
        >
          <Tag className="w-3.5 h-3.5" />
          {petaTampil("label") && <span>Label: {labelOn ? "Aktif" : "Mati"}</span>}
        </button>
        {/* Alat Ukur (≥sm) — nasib yang sama dengan Gaya Marker di atas:
            dulu HANYA hidup di menu gabungan HP (sm:hidden), sehingga di
            tablet & desktop alat ukur tak punya pintu masuk sama sekali
            (laporan lapangan). Di HP tetap lewat menu gabungan. */}
        <button
          type="button"
          onClick={() => setUkurOn((v) => !v)}
          aria-pressed={ukurOn}
          className={`h-9 rounded-lg border text-xs font-medium hidden sm:flex items-center gap-1 flex-shrink-0 transition-colors ${
            petaTampil("ukur") ? "w-auto px-2.5 justify-start" : "w-9 px-0 justify-center"} ${
            ukurOn
              ? "border-amber-500 bg-amber-500/10 text-amber-600 dark:text-amber-400"
              : "border-border text-foreground/80 hover:bg-muted"
          }`}
          aria-label={ukurOn ? "Matikan alat ukur" : "Hidupkan alat ukur jarak & luas"}
          title={ukurOn
            ? "Alat ukur AKTIF — klik peta menandai titik; klik kanan membatalkan satu titik"
            : "Ukur jarak & luas — klik peta untuk menandai titik"}
          data-testid="asset-map-ukur-toggle"
        >
          <Ruler className="w-3.5 h-3.5" />
          {petaTampil("ukur") && <span>Ukur: {ukurOn ? "Aktif" : "Mati"}</span>}
        </button>
        <button
          type="button"
          onClick={() => { didFitRef.current = false; load(); setGeserVersi((v) => v + 1); if (denahOn) denah.muatUlang(); if (citraOn) citra.muatUlang(); }}
          disabled={loading}
          className={`h-9 rounded-lg border border-border text-xs font-medium text-foreground/80 hidden sm:flex items-center gap-1 hover:bg-muted disabled:opacity-50 flex-shrink-0 ${
            petaTampil("muatUlang") ? "w-auto px-2.5 justify-start" : "w-9 px-0 justify-center"}`}
          aria-label="Muat ulang peta"
          title="Muat ulang peta"
          data-testid="asset-map-refresh"
        >
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          {petaTampil("muatUlang") && <span>Muat Ulang</span>}
        </button>
      </div>

      {/* ── Bilah Mode Seleksi ── (klik pin = pilih/lepas · Shift+seret / Pilih
          Area = kotak · Edit Massal membawa pilihan ke daftar) */}
      {canSelect && selectMode && (
        <div className="bg-amber-500/10 border border-amber-500/40 rounded-xl shadow-sm p-1.5 sm:p-2 flex items-center gap-1.5 flex-wrap" data-testid="asset-map-selection-bar">
          <span className="flex items-center gap-1.5 px-2 h-8 rounded-lg bg-amber-500 text-white text-xs font-bold flex-shrink-0">
            <MousePointerClick className="w-3.5 h-3.5" />{selCount} terpilih
          </span>
          <span className="hidden md:inline text-[11px] text-muted-foreground px-1">
            Klik pin = pilih/lepas · <b>Shift+seret</b> = kotak seleksi
          </span>
          <span className="md:hidden text-[11px] text-muted-foreground px-1">
            Ketuk pin = pilih/lepas
          </span>
          <div className="flex-1" />
          <button type="button" onClick={() => setDrawArea((v) => !v)} aria-pressed={drawArea}
            className={`h-8 px-2.5 rounded-lg border text-xs font-medium flex items-center gap-1 flex-shrink-0 min-h-0 transition-colors sm:hidden ${drawArea ? "border-amber-500 bg-amber-500/20 text-amber-700 dark:text-amber-300" : "border-border text-foreground/80 hover:bg-muted"}`}
            title="Seret satu jari untuk menggambar kotak seleksi" data-testid="asset-map-draw-area">
            <SquareDashed className="w-3.5 h-3.5" />{drawArea ? "Gambar kotak…" : "Pilih Area"}
          </button>
          <button type="button" onClick={doSelectAllVisible} disabled={displayRows.length === 0}
            className="h-8 px-2.5 rounded-lg border border-border text-xs font-medium text-foreground/80 flex items-center gap-1 hover:bg-muted disabled:opacity-50 flex-shrink-0"
            data-testid="asset-map-select-all-visible">
            <CheckCheck className="w-3.5 h-3.5" />Pilih Semua
          </button>
          <button type="button" onClick={doClearSelection} disabled={selCount === 0}
            className="h-8 px-2.5 rounded-lg border border-border text-xs font-medium text-foreground/80 flex items-center gap-1 hover:bg-muted disabled:opacity-50 flex-shrink-0"
            data-testid="asset-map-clear-selection">
            <Eraser className="w-3.5 h-3.5" />Kosongkan
          </button>
          {typeof onBatchEditSelected === "function" && (
            <button type="button" onClick={() => onBatchEditSelected()} disabled={selCount === 0}
              className="h-8 px-3 rounded-lg bg-amber-600 text-white text-xs font-bold flex items-center gap-1 hover:bg-amber-700 disabled:opacity-50 flex-shrink-0 shadow-sm"
              data-testid="asset-map-batch-edit">
              <PencilLine className="w-3.5 h-3.5" />Edit Massal ({selCount})
            </button>
          )}
        </div>
      )}

      {/* ── Peta ── */}
      <div ref={mapWrapRef} className="relative bg-card rounded-xl border border-border shadow-sm overflow-hidden"
        data-bidik-rambu={bidikanRambu ? "" : undefined}>
        <div ref={containerRef} className="h-[58vh] sm:h-[62vh] lg:h-[calc(100vh-330px)] min-h-[360px] w-full z-0" data-testid="asset-map-canvas" />
        {bidikanRambu && visible && canEdit && <BidikArahRambu peta={mapRef.current}
          latitude={bidikanRambu.row.koordinat_latitude} longitude={bidikanRambu.row.koordinat_longitude}
          nomor={bidikanRambu.index + 1} awal={bidikanRambu.awal}
          onBatal={() => setBidikanRambu(null)} onPilih={pilihArahRambu} />}
        {loading && !asetTujuan && (
          <div className="absolute inset-0 z-[500] bg-background/50 flex items-center justify-center pointer-events-none">
            <Loader2 className="w-7 h-7 animate-spin text-teal-600" />
          </div>
        )}
        {loadedOnce && !loading && barisMarker.length === 0 && (
          <div className="absolute inset-x-0 top-3 z-[500] flex justify-center pointer-events-none px-4">
            <span className="px-3 py-1.5 rounded-full bg-background/90 border border-border text-xs text-muted-foreground shadow text-center">
              {activeFilterCount > 0 || groupKey !== "__semua__"
                ? "Tidak ada aset berkoordinat yang cocok dengan filter aktif"
                : "Belum ada aset dengan titik koordinat di kegiatan ini"}
            </span>
          </div>
        )}

        {/* ── Panel LAPANGAN (atas tengah) — hanya saat Lokasi Anda aktif ── */}
        <PanelLapanganPeta toko={tokoPosisiRef.current} titik={titikTerdekat} onFokus={fokusAset}
          tujuan={tujuanPandu} onPandu={setTujuanPandu}
          onEdit={canEdit && onEditAsset ? onEditAsset : undefined}
          onSetTitik={canEdit && onSaveCoords ? setTitikDariLokasi : undefined}
          onTambahDiSini={canEdit && onQuickAdd ? tambahDiLokasiSaya : undefined} />

        {/* ── Panel ALAT UKUR (kiri atas, di bawah kontrol zoom) ──
            Ditempatkan di kiri supaya tak menutupi panel Lapis Denah di kanan.
            `pointer-events-none` pada wadah + `auto` pada kartunya: pengukuran
            butuh klik menembus ke PETA, bukan tertahan panel. */}
        {ukurOn && (
          <div className="absolute left-2 top-2 z-[600] pointer-events-none" data-peta-panel="ukur">
            <div className="pointer-events-auto rounded-lg border border-amber-500/50 bg-background/95 backdrop-blur shadow-lg px-2.5 py-2 w-[13rem] max-w-[70vw]">
              <div className="flex items-center gap-1.5 mb-1">
                <Ruler className="w-3.5 h-3.5 text-amber-600 flex-shrink-0" />
                <span className="text-[11px] font-bold flex-1 truncate">Alat Ukur</span>
                <button type="button" onClick={() => setUkurOn(false)} aria-label="Tutup alat ukur"
                  className="w-5 h-5 rounded flex items-center justify-center hover:bg-muted min-w-0 min-h-0"
                  data-testid="map-ukur-tutup"><X className="w-3 h-3" /></button>
              </div>
              {ukur.titik.length === 0 ? (
                <p className="text-[10px] text-muted-foreground leading-snug">
                  Ketuk peta untuk menandai titik. Klik kanan / tekan lama membatalkan satu titik.
                </p>
              ) : (
                <div className="space-y-0.5 text-[11px]">
                  <p className="flex justify-between gap-2">
                    <span className="text-muted-foreground">Titik</span>
                    <b className="tabular-nums">{ukur.ringkas.jumlahTitik}</b>
                  </p>
                  <p className="flex justify-between gap-2">
                    <span className="text-muted-foreground">Panjang</span>
                    <b className="tabular-nums" data-testid="map-ukur-panjang">{ukur.ringkas.teksPanjang}</b>
                  </p>
                  {ukur.ringkas.teksLuas && (
                    <p className="flex justify-between gap-2">
                      <span className="text-muted-foreground">Luas</span>
                      <b className="tabular-nums text-amber-700 dark:text-amber-400" data-testid="map-ukur-luas">{ukur.ringkas.teksLuas}</b>
                    </p>
                  )}
                </div>
              )}
              {ukur.titik.length > 0 && (
                <div className="flex gap-1 mt-1.5">
                  <button type="button" onClick={ukur.undo}
                    className="flex-1 h-6 rounded border border-border text-[10px] font-semibold hover:bg-muted min-w-0 min-h-0"
                    data-testid="map-ukur-undo">Batal 1</button>
                  <button type="button" onClick={ukur.bersihkan}
                    className="flex-1 h-6 rounded border border-border text-[10px] font-semibold hover:bg-muted min-w-0 min-h-0"
                    data-testid="map-ukur-bersih">Kosongkan</button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── Kolom panel lapisan (kanan bawah; kiri bawah dipakai bar skala) ──
            Panel Citra Eksisting dan Lapis Denah ditumpuk dalam SATU kolom
            supaya tak saling menimpa saat keduanya menyala. */}
        {(citraOn || denahOn) && (
        <div className="absolute right-2 bottom-10 z-[500] max-w-[55%] flex flex-col items-end gap-1.5 pointer-events-none"
          data-testid="asset-map-kolom-panel">
        {citraOn && (
          <PanelCitraEksisting citra={citra} buka={panelCitraBuka}
            onLipat={() => setPanelCitraBuka((v) => !v)} />
        )}
        {/* ── Panel lapis denah ──
            Tiap tingkat bisa disembunyikan sendiri-sendiri — di kawasan padat,
            batas blok & persil sering justru mengaburkan gedung yang dicari. */}
        {denahOn && (
          <div
            className="pointer-events-auto w-[9.5rem] sm:w-44 max-w-full rounded-lg border border-border bg-background/95 backdrop-blur shadow-lg overflow-hidden"
            data-peta-panel="denah"
            data-testid="asset-map-denah-panel"
          >
            {/* Kepala = tombol lipat. Di HP panel ini bawaannya TERTUTUP,
                menyisakan satu pita setinggi ~26 px alih-alih kotak setinggi
                sepertiga peta. */}
            <button
              type="button"
              onClick={() => setPanelDenahBuka((v) => !v)}
              aria-expanded={panelDenahBuka}
              className="w-full px-2 py-1.5 flex items-center gap-1.5 text-left min-h-0 hover:bg-muted transition-colors"
              data-testid="denah-panel-lipat"
            >
              <LandPlot className="w-3.5 h-3.5 text-teal-600 flex-shrink-0" />
              <span className="text-[11px] font-bold truncate flex-1">Lapis Denah</span>
              {/* Saat terlipat, cacah lapis tetap terbaca — itulah satu-satunya
                  informasi yang benar-benar dibutuhkan sekilas. */}
              {!panelDenahBuka && denah.lapis.length > 0 && (
                <span className="text-[9px] text-muted-foreground tabular-nums flex-shrink-0">
                  {denah.lapis.length} lapis
                </span>
              )}
              {denah.memuat && <Loader2 className="w-3 h-3 animate-spin text-teal-600 flex-shrink-0" />}
              <ChevronDown className={`w-3 h-3 text-muted-foreground flex-shrink-0 transition-transform ${panelDenahBuka ? "rotate-180" : ""}`} />
            </button>
            {panelDenahBuka && (
            <><div className="border-t border-border max-h-40 overflow-y-auto py-0.5">
              {denah.lapis.length === 0 && !denah.memuat && (
                <p className="px-2 py-2 text-[10px] text-muted-foreground leading-snug">
                  Belum ada denah di area ini. Gambar dari menu Referensi → Denah Kawasan.
                </p>
              )}
              {denah.lapis.map((l) => (
                <button
                  key={l.ordinal}
                  type="button"
                  onClick={() => denah.toggleLapis(l.ordinal)}
                  aria-pressed={l.tampil}
                  className={`w-full px-2 py-1 flex items-center gap-1.5 text-left hover:bg-muted transition-colors ${l.tampil ? "" : "opacity-50"}`}
                  data-testid={`denah-lapis-${l.ordinal}`}
                >
                  <span className="w-2.5 h-2.5 rounded-sm border flex-shrink-0"
                    style={{ background: `${warnaLevel(l.ordinal)}55`, borderColor: warnaLevel(l.ordinal) }} />
                  <span className="text-[10px] font-medium truncate flex-1">{l.label}</span>
                  <span className="text-[9px] text-muted-foreground tabular-nums flex-shrink-0">{l.jumlah}</span>
                  {l.tampil
                    ? <Eye className="w-3 h-3 text-muted-foreground flex-shrink-0" />
                    : <EyeOff className="w-3 h-3 text-muted-foreground flex-shrink-0" />}
                </button>
              ))}
            </div>
            {denah.info.terpotong && (
              <p className="px-2 py-1 border-t border-border text-[9px] text-amber-600 dark:text-amber-400 leading-snug">
                {denah.info.jumlah_total.toLocaleString("id-ID")} objek di area ini — hanya titik pusat yang digambar. Perbesar peta untuk melihat bentuknya.
              </p>
            )}
            {/* Saklar geometri. Peta SELALU terbuka pada versi ringan; ini
                pintu ke bentuk asli saat presisi penuh memang dibutuhkan —
                memeriksa hasil impor SHP, menyanggah sengketa batas. */}
            <button
              type="button"
              onClick={denah.toggleAsli}
              aria-pressed={denah.asli}
              className="w-full px-2 py-1.5 border-t border-border flex items-center gap-1.5 text-left hover:bg-muted transition-colors"
              data-testid="denah-saklar-asli"
              title={denah.asli
                ? "Sedang menampilkan geometri asli (presisi penuh, lebih berat)"
                : "Sedang menampilkan geometri ringan — ketuk untuk melihat versi aslinya"}
            >
              <Gauge className={`w-3 h-3 flex-shrink-0 ${denah.asli ? "text-amber-600" : "text-teal-600"}`} />
              <span className="text-[10px] font-medium truncate flex-1">
                {denah.asli ? "Bentuk asli" : "Bentuk ringan"}
              </span>
              {!denah.asli && denah.hemat.hemat_persen > 0 && (
                <span className="text-[9px] text-muted-foreground tabular-nums flex-shrink-0">
                  −{Math.round(denah.hemat.hemat_persen)}%
                </span>
              )}
            </button>
            </>
            )}
          </div>
        )}
        </div>
        )}

        {/* ── Pemilih lantai (muncul saat sebuah gedung diketuk) ──
            Urutan MENURUN seperti panel lift: rooftop di atas, basement di bawah.

            Ditempatkan di KANAN, di bawah kompas. Sisi kiri-atas dipakai kontrol
            zoom + tombol "Lokasi Saya" milik Leaflet; panel ini (z-500, di atas
            container peta ber-z-0) akan menutupinya sehingga zoom & GPS tak bisa
            ditekan selama denah gedung terbuka. */}
        {denahOn && denah.gedung && (
          <div
            className="absolute right-2 top-12 z-[500] w-32 sm:w-36 rounded-lg border border-border bg-background/95 backdrop-blur shadow-lg overflow-hidden"
            data-peta-panel="lantai"
            data-testid="asset-map-lantai-switcher"
          >
            <div className="px-2 py-1.5 border-b border-border flex items-center gap-1">
              <Building2 className="w-3.5 h-3.5 text-red-600 flex-shrink-0" />
              <span className="text-[10px] font-bold truncate flex-1" title={denah.gedung.nama}>{denah.gedung.nama}</span>
              <button type="button" onClick={denah.tutupGedung} aria-label="Tutup pemilih lantai"
                className="w-5 h-5 rounded flex items-center justify-center hover:bg-muted flex-shrink-0"
                data-testid="denah-tutup-gedung">
                <X className="w-3 h-3" />
              </button>
            </div>
            <div className="max-h-52 overflow-y-auto py-0.5">
              {denah.memuatLantai && (
                <div className="px-2 py-2 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                  <Loader2 className="w-3 h-3 animate-spin" />Memuat lantai…
                </div>
              )}
              {!denah.memuatLantai && denah.lantai.length === 0 && (
                <p className="px-2 py-2 text-[10px] text-muted-foreground leading-snug">Gedung ini belum punya denah lantai.</p>
              )}
              {denah.lantai.map((lt) => {
                const aktif = denah.lantaiId === lt.id;
                return (
                  <button
                    key={lt.id}
                    type="button"
                    onClick={() => denah.setLantaiId(aktif ? "" : lt.id)}
                    aria-pressed={aktif}
                    className={`w-full px-2 py-1.5 flex items-center gap-1.5 text-left transition-colors ${
                      aktif ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : "hover:bg-muted"}`}
                    data-testid={`denah-lantai-${lt.id}`}
                  >
                    <span className="w-6 text-[10px] font-mono font-bold text-center flex-shrink-0 tabular-nums">
                      {ordinalLantai(lt) ?? "–"}
                    </span>
                    <span className="text-[10px] font-medium truncate flex-1">{lt.nama}</span>
                  </button>
                );
              })}
            </div>
            {denah.lantaiId && (
              <p className="px-2 py-1 border-t border-border text-[9px] text-muted-foreground leading-snug">
                Ruangan lantai ini ditampilkan di peta.
              </p>
            )}
          </div>
        )}
      </div>

      {/* ── Legenda + petunjuk ──
          DILIPAT di layar sempit. Isinya rujukan warna yang dibaca sekali lalu
          diingat, tetapi terbuka penuh ia memakan lima baris tepat di bawah
          peta — di HP itu kira-kira setinggi petanya sendiri. Di >= sm ia tetap
          terbuka apa adanya, karena di sana ruangnya memang ada. */}
      <div className="bg-card rounded-xl border border-border shadow-sm px-3 py-1.5">
        <button
          type="button"
          onClick={() => setLegendaBuka((v) => !v)}
          aria-expanded={legendaBuka}
          className="sm:hidden w-full flex items-center gap-1.5 text-[10px] text-muted-foreground min-h-0"
          data-testid="peta-legenda-lipat"
        >
          <Layers className="w-3 h-3 flex-shrink-0" />
          <span className="flex-1 text-left">Legenda warna & petunjuk</span>
          <ChevronDown className={`w-3 h-3 transition-transform ${legendaBuka ? "rotate-180" : ""}`} />
        </button>
        <div className={`${legendaBuka ? "flex" : "hidden"} sm:flex items-center justify-between gap-2 flex-wrap
                        ${legendaBuka ? "pt-1.5 mt-1.5 border-t border-border sm:pt-0 sm:mt-0 sm:border-t-0" : ""}`}>
        <div className="flex items-center gap-3 flex-wrap">
          {Object.entries(STATUS_COLORS).map(([label, color]) => (
            <span key={label} className="flex items-center gap-1 text-[10px] text-muted-foreground">
              <span className="w-2.5 h-2.5 rounded-full border border-white shadow" style={{ background: color }} />
              {label}
            </span>
          ))}
          <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <span className="w-3.5 h-3.5 rounded-full bg-slate-900 border border-white shadow flex items-center justify-center"><Camera className="w-2 h-2 text-white" /></span>
            punya foto
          </span>
          <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <span className="w-2.5 h-2.5 rounded-full bg-card border-2 shadow" style={{ borderColor: "#16a34a" }} />
            pengguna + NIP + BAST lengkap
          </span>
        </div>
        {canEdit && (dragUnlocked ? (
          <span className="flex items-center gap-1 text-[10px] text-amber-700 dark:text-amber-300">
            <Move className="w-3 h-3" />Klik pin untuk mengukur jarak. Seret pin untuk mengubah koordinat dan menyimpannya otomatis.
          </span>
        ) : (
          <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <Lock className="w-3 h-3" />Marker terkunci (aman dilihat) — ketuk 🔒 di toolbar untuk menggeser koordinat.
          </span>
        ))}
        </div>
      </div>

      {/* Lightbox foto — sama seperti mode galeri; dibuka dari popup marker */}
      {lightboxRow && (
        <Lightbox
          asset={lightboxRow}
          onClose={() => setLightboxRow(null)}
          onEdit={onEditAsset}
          onAssetUpdated={updated => {
            setRows(prev => prev.map(row => row.id === updated.id ? { ...row, ...updated } : row));
            onAssetUpdated?.(updated);
          }}
          siblings={displayRows}
          onSelectAsset={setLightboxRow}
        />
      )}
    </div>
  );
});

AssetMapFullView.displayName = "AssetMapFullView";
export default AssetMapFullView;
