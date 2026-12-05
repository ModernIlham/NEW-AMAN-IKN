// Gambar kondisi eksisting: titik, garis, area + label — dipakai bersama oleh
// peta tampilan (lib/lapisanCitra.js) dan editor (EditorGambarPeta.jsx).
//
// Label:
//   • garis "ikut"  → nama berulang di tengah ruas yang terlihat. Panah
//     arah tersebar di ruas dan menyisakan ruang untuk nama.
//   • garis "tengah"→ teks datar di titik tengah panjang garis.
//   • area          → teks di tengah area (centroid; bila centroid jatuh di
//     luar bentuk cekung, dipakai titik tengah potongan terpanjang).
//   • titik         → di atas/kanan/bawah/kiri penanda.
// Teks SELALU dirender sebagai teks (textContent), tak pernah sebagai HTML.
import L from "leaflet";
import { ARAH_GARIS, BENTUK_PANAH, GAYA_PANAH_BAWAAN, ZOOM_MIN_ARAH_BAWAAN, batasLayarPeta, buatArahPeta } from "./arahGarisPeta";
import { gambarLabelJalan } from "./labelJalanPeta";

export const GAYA_BAWAAN = {
  warna: "#2563eb", tebal: 3, opasitas: 1, isi_warna: "#2563eb", isi_opasitas: 0.25,
  putus: false, ukuran: 7,
};
export const LABEL_BAWAAN = { teks: "", warna: "#111827", ukuran: 13, tebal: true, halo: "#ffffff" };
const ZOOM_ACUAN_TEBAL = 17;
export const POSISI_LABEL = {
  titik: ["atas", "kanan", "bawah", "kiri"],
  garis: ["ikut", "tengah"],
  area: ["tengah"],
};
const SVG_NS = "http://www.w3.org/2000/svg";

export function tipeDariGeometri(g) {
  return g?.type === "Point" ? "titik" : g?.type === "LineString" ? "garis" : g?.type === "Polygon" ? "area" : null;
}

/** Lengkapi fitur dengan gaya & label bawaan. */
export function lengkapiFitur(f) {
  const tipe = f.tipe || tipeDariGeometri(f.geometri);
  const label = { ...LABEL_BAWAAN, ...(f.label || {}) };
  if (!POSISI_LABEL[tipe]?.includes(label.posisi)) label.posisi = POSISI_LABEL[tipe]?.[0];
  const gaya = { ...GAYA_BAWAAN, ...(f.gaya || {}) };
  if (!f.gaya?.isi_warna) gaya.isi_warna = gaya.warna;
  const fitur = { ...f, tipe, gaya, label };
  if (tipe === "garis") {
    fitur.arah = Object.hasOwn(ARAH_GARIS, f.arah) ? f.arah : "mati";
    fitur.arah_zoom_min = f.arah_zoom_min ?? ZOOM_MIN_ARAH_BAWAAN;
    fitur.gaya_panah = { ...GAYA_PANAH_BAWAAN, ...f.gaya_panah };
    if (!Object.hasOwn(BENTUK_PANAH, fitur.gaya_panah.bentuk)) fitur.gaya_panah.bentuk = GAYA_PANAH_BAWAAN.bentuk;
    gaya.skala_tebal = gaya.skala_tebal === "tetap" ? "tetap" : "adaptif";
    gaya.tebal_zoom = gaya.tebal_zoom ?? ZOOM_ACUAN_TEBAL;
  }
  return fitur;
}

/** Opsi path Leaflet dari gaya fitur. */
export function tebalPadaZoom(f, zoom) {
  const g = f.gaya;
  const acuan = g.tebal_zoom ?? ZOOM_ACUAN_TEBAL;
  if (f.tipe !== "garis" || g.skala_tebal === "tetap" || zoom == null) return g.tebal;
  // Lebar piksel berubah bertahap dan berhenti setelah empat tingkat zoom.
  // Sebagai pembanding, panjang piksel geometri berubah dua kali lipat di tiap tingkat.
  const selisih = Math.max(-4, Math.min(4, zoom - acuan));
  return Math.round(Math.max(0.5, Math.min(20, g.tebal * 1.08 ** selisih)) * 10) / 10;
}

export function opsiGaya(f, zoom) {
  const g = f.gaya;
  const tebal = tebalPadaZoom(f, zoom);
  return {
    color: g.warna, weight: tebal, opacity: g.opasitas,
    fillColor: g.isi_warna, fillOpacity: f.tipe === "area" ? g.isi_opasitas : (f.tipe === "titik" ? g.opasitas : 0),
    dashArray: g.putus ? `${Math.max(4, tebal * 2.5)} ${Math.max(4, tebal * 2)}` : null,
    lineCap: g.putus ? "butt" : "round",
    radius: g.ukuran,
  };
}

// ── Geometri label (murni) ──────────────────────────────────────────────────

/** Titik pada separuh panjang garis. `pts` = [[x,y], …] (koordinat apa pun). */
export function titikTengahGaris(pts) {
  if (!pts?.length) return null;
  if (pts.length === 1) return pts[0];
  const seg = [];
  let total = 0;
  for (let i = 1; i < pts.length; i += 1) {
    const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    seg.push(d); total += d;
  }
  let sisa = total / 2;
  for (let i = 0; i < seg.length; i += 1) {
    if (sisa <= seg[i] || i === seg.length - 1) {
      const t = seg[i] ? Math.min(1, sisa / seg[i]) : 0;
      return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t];
    }
    sisa -= seg[i];
  }
  return pts[pts.length - 1];
}

export function titikDalamCincin([x, y], cincin) {
  let dalam = false;
  for (let i = 0, j = cincin.length - 1; i < cincin.length; j = i, i += 1) {
    const [xi, yi] = cincin[i]; const [xj, yj] = cincin[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-300) + xi) dalam = !dalam;
  }
  return dalam;
}

/** Titik label area: centroid bila di dalam, selain itu tengah potongan terpanjang. */
export function titikLabelArea(cincin) {
  const n = cincin.length;
  if (n < 3) return cincin[0] || null;
  let a = 0; let cx = 0; let cy = 0;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const f = cincin[j][0] * cincin[i][1] - cincin[i][0] * cincin[j][1];
    a += f; cx += (cincin[j][0] + cincin[i][0]) * f; cy += (cincin[j][1] + cincin[i][1]) * f;
  }
  if (Math.abs(a) > 1e-18) {
    const c = [cx / (3 * a), cy / (3 * a)];
    if (titikDalamCincin(c, cincin)) return c;
  }
  // Bentuk cekung: garis datar melalui tengah tinggi, ambil potongan dalam terpanjang.
  const ys = cincin.map((p) => p[1]);
  const y = (Math.min(...ys) + Math.max(...ys)) / 2;
  const xs = [];
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const [xi, yi] = cincin[i]; const [xj, yj] = cincin[j];
    if ((yi > y) !== (yj > y)) xs.push(xi + (y - yi) * (xj - xi) / (yj - yi));
  }
  xs.sort((p, q) => p - q);
  let terbaik = null; let lebar = -1;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    if (xs[i + 1] - xs[i] > lebar) { lebar = xs[i + 1] - xs[i]; terbaik = [(xs[i] + xs[i + 1]) / 2, y]; }
  }
  return terbaik || cincin[0];
}

/** Batas [[s,w],[n,e]] semua fitur; null bila kosong. */
export function batasFitur(fitur) {
  let s = Infinity; let w = Infinity; let n = -Infinity; let e = -Infinity;
  const tambah = ([lon, lat]) => { s = Math.min(s, lat); n = Math.max(n, lat); w = Math.min(w, lon); e = Math.max(e, lon); };
  for (const f of fitur || []) {
    const g = f.geometri;
    if (g?.type === "Point") tambah(g.coordinates);
    else if (g?.type === "LineString") g.coordinates.forEach(tambah);
    else if (g?.type === "Polygon") g.coordinates.forEach((r) => r.forEach(tambah));
  }
  return Number.isFinite(s) ? [[s, w], [n, e]] : null;
}

// ── Leaflet ─────────────────────────────────────────────────────────────────

const keLatLng = ([lon, lat]) => [lat, lon];

/** Layer Leaflet satu fitur. `layer._fitur` menyimpan datanya. */
export function buatLayerFitur(fiturMentah, { renderer, pane, interaktif = false } = {}) {
  const f = lengkapiFitur(fiturMentah);
  const o = { ...opsiGaya(f), renderer, pane, interactive: interaktif, bubblingMouseEvents: !interaktif,
    pmIgnore: !interaktif };
  let layer;
  if (f.tipe === "titik") layer = L.circleMarker(keLatLng(f.geometri.coordinates), o);
  else if (f.tipe === "garis") layer = L.polyline(f.geometri.coordinates.map(keLatLng), o);
  else layer = L.polygon(f.geometri.coordinates.map((r) => r.slice(0, -1).map(keLatLng)), o);
  layer._fitur = f;
  return layer;
}

export function pasangSkalaGaris(map, grup) {
  const atur = (layer) => {
    const f = layer._fitur;
    if (f?.tipe !== "garis") return;
    const zoom = map.getZoom();
    if (layer.options.weight !== tebalPadaZoom(f, zoom)) layer.setStyle(opsiGaya(f, zoom));
  };
  const segarkan = () => grup.eachLayer(atur);
  const ditambah = (e) => atur(e.layer);
  grup.on("layeradd", ditambah);
  map.on("zoomend", segarkan);
  segarkan();
  return () => {
    grup.off("layeradd", ditambah);
    map.off("zoomend", segarkan);
  };
}

/** Geometri GeoJSON (lon,lat) dari layer Leaflet hasil gambar/ubah. */
export function geometriDariLayer(layer) {
  if (layer instanceof L.CircleMarker || layer instanceof L.Marker) {
    const p = layer.getLatLng();
    return { type: "Point", coordinates: [p.lng, p.lat] };
  }
  if (layer instanceof L.Polygon) {
    const cincin = layer.getLatLngs();
    const luar = Array.isArray(cincin[0]) ? cincin : [cincin];
    return { type: "Polygon", coordinates: luar.map((r) => {
      const pts = r.map((p) => [p.lng, p.lat]);
      return pts.length ? [...pts, pts[0]] : pts;
    }) };
  }
  if (layer instanceof L.Polyline) {
    const pts = layer.getLatLngs();
    const datar = Array.isArray(pts[0]) ? pts.flat() : pts;
    return { type: "LineString", coordinates: datar.map((p) => [p.lng, p.lat]) };
  }
  return null;
}

function elemenLabel(f) {
  const lb = f.label;
  const el = document.createElement("div");
  el.textContent = lb.teks;
  const halo = lb.halo
    ? `-1px -1px 0 ${lb.halo},1px -1px 0 ${lb.halo},-1px 1px 0 ${lb.halo},1px 1px 0 ${lb.halo},0 0 3px ${lb.halo}`
    : "none";
  const jarak = (f.gaya.ukuran || 6) + 4;
  const geser = {
    atas: `translate(-50%, calc(-100% - ${jarak}px))`,
    bawah: `translate(-50%, ${jarak}px)`,
    kanan: `translate(${jarak}px, -50%)`,
    kiri: `translate(calc(-100% - ${jarak}px), -50%)`,
  }[f.tipe === "titik" ? lb.posisi : ""] || "translate(-50%, -50%)";
  el.style.cssText = `position:absolute;left:0;top:0;white-space:nowrap;pointer-events:none;`
    + `font:${lb.tebal ? 700 : 500} ${lb.ukuran}px system-ui,-apple-system,"Segoe UI",sans-serif;`
    + `color:${lb.warna};text-shadow:${halo};transform:${geser};line-height:1.15`;
  return el;
}

/**
 * Pengelola label satu kelompok fitur di satu peta. `renderer` = L.svg milik
 * kelompok (wadah textPath label garis), `paneLabel` = pane label datar.
 */
export function buatLabelPeta(map, { renderer, paneLabel, zoomMin = 0 }) {
  let datar = [];      // L.marker divIcon
  let ikut = [];       // {fitur, wadah}
  let fiturKini = [];
  const arah = buatArahPeta(map, renderer);

  const susunJalur = () => {
    const zoom = map.getZoom();
    const tampil = zoom >= zoomMin;
    const batas = tampil && ikut.length ? batasLayarPeta(map) : null;
    const rentangLabel = new Map();
    for (const { fitur, wadah } of ikut) {
      if (!tampil) { wadah.replaceChildren(); continue; }
      const pts = fitur.geometri.coordinates.map((koordinat) => map.latLngToLayerPoint(keLatLng(koordinat)));
      rentangLabel.set(fitur, gambarLabelJalan(wadah, pts, batas, fitur.label));
    }
    arah.segarkan(rentangLabel, batas);
    for (const m of datar) {
      const el = m.getElement?.();
      if (el) el.style.display = tampil ? "" : "none";
    }
  };

  const lepas = () => {
    datar.forEach((m) => map.removeLayer(m));
    ikut.forEach(({ wadah }) => wadah.remove());
    datar = []; ikut = [];
  };

  const atur = (fitur) => {
    lepas();
    // Label "ikut garis" ditulis ke <svg> renderer; pastikan renderer sudah
    // ada di peta walau belum ada path yang memakainya.
    if (renderer && !renderer._map) map.addLayer(renderer);
    fiturKini = fitur;
    const lengkap = fitur.map(lengkapiFitur);
    arah.atur(lengkap);
    for (const f of lengkap) {
      if (!f.label.teks) continue;
      if (f.tipe === "garis" && f.label.posisi === "ikut") {
        const akar = renderer?._rootGroup;
        if (!akar) continue;
        const wadah = document.createElementNS(SVG_NS, "g");
        wadah.setAttribute("class", "aman-label-jalan");
        wadah.setAttribute("pointer-events", "none");
        akar.appendChild(wadah);
        ikut.push({ fitur: f, wadah });
        continue;
      }
      let titik;
      if (f.tipe === "titik") titik = keLatLng(f.geometri.coordinates);
      else if (f.tipe === "garis") titik = keLatLng(titikTengahGaris(f.geometri.coordinates));
      else titik = keLatLng(titikLabelArea(f.geometri.coordinates[0]));
      const m = L.marker(titik, {
        pane: paneLabel, interactive: false, keyboard: false, pmIgnore: true,
        icon: L.divIcon({ className: "", html: elemenLabel(f), iconSize: [0, 0], iconAnchor: [0, 0] }),
      }).addTo(map);
      datar.push(m);
    }
    susunJalur();
  };

  map.on("moveend zoomend viewreset", susunJalur);
  return {
    atur,
    setZoomMin(z) { zoomMin = z; susunJalur(); },
    segarkan: susunJalur,
    lepas() { lepas(); arah.lepas(); map.off("moveend zoomend viewreset", susunJalur); },
    get fitur() { return fiturKini; },
  };
}
