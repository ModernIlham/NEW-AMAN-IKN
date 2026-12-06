import { parseKoordinat } from "./koordinatAset";

// PM 13/2014 Pasal 5 ayat (5), Pasal 64 ayat (1), serta Lampiran II–V dan VII.
export const TIANG_RAMBU = {
  tunggal: "Tiang tunggal",
  f: "Tiang huruf F",
  kupu: "Tiang kupu-kupu",
  gawang: "Tiang gawang (gantry)",
};
export const DAUN_RAMBU = {
  bahaya: "Peringatan bahaya lainnya",
  stop: "Berhenti (STOP)",
  prioritas: "Beri prioritas",
  masuk: "Dilarang masuk",
  parkir_larangan: "Dilarang parkir",
  kecepatan_40: "Batas kecepatan 40 km/jam",
  lurus: "Wajib berjalan lurus",
  parkir: "Petunjuk lokasi parkir (kotak biru)",
  fasilitas: "Petunjuk fasilitas (persegi panjang biru)",
  jurusan: "Petunjuk jurusan (persegi panjang hijau)",
  nama_jalan: "Papan nama jalan (persegi panjang hijau)",
  wisata: "Petunjuk kawasan wisata (persegi panjang cokelat)",
};
export const PAPAN_RAMBU = { horizontal: "Horizontal", vertikal: "Vertikal" };
export const RAMBU_BAWAAN = {
  v: 1, mode: "rambu", tiang: "tunggal", lengan: "kanan", penyangga: 2,
  daun: [{ jenis: "bahaya", papan: "" }],
};
export const BATAS_DAUN_RAMBU = 2;

const memiliki = (obj, key) => typeof key === "string" && Object.prototype.hasOwnProperty.call(obj, key);

export function kodeRambuTidakBersuar(kode) {
  return /^3180102(?:[0-9]{3})?$/.test(String(kode ?? "").trim().replace(/[.\s-]/g, ""));
}

export function bacaMarkerRambu(value) {
  if (!value || typeof value !== "string" || value.length > 14000) return null;
  try {
    const r = JSON.parse(value);
    if (r?.v !== 1 || r.mode !== "rambu" || !memiliki(TIANG_RAMBU, r.tiang)) return null;
    if (!Array.isArray(r.daun) || !r.daun.length || r.daun.length > BATAS_DAUN_RAMBU
      || r.daun.some(d => !memiliki(DAUN_RAMBU, d?.jenis) || (d.papan && !memiliki(PAPAN_RAMBU, d.papan)))) return null;
    return {
      v: 1, mode: "rambu", tiang: r.tiang, lengan: r.tiang === "f" && r.lengan === "kiri" ? "kiri" : "kanan",
      penyangga: r.tiang === "gawang" && [2, 3, 4].includes(r.penyangga) ? r.penyangga : 2,
      daun: r.daun.map(d => ({ jenis: d.jenis, papan: d.papan || "" })),
    };
  } catch {
    return null;
  }
}

// Kelompok dibuat dari hasil filter yang sedang terlihat. Aset dan NUP tetap
// terpisah, termasuk saat data lama berisi lebih dari dua daun di satu titik.
export function susunMarkerRambu(rows) {
  const hasil = [];
  const perKoordinat = new Map();
  for (const row of rows) {
    if (!kodeRambuTidakBersuar(row.asset_code ?? row.kode)) {
      hasil.push({ row });
      continue;
    }
    const lat = parseKoordinat(row.koordinat_latitude ?? row.lat);
    const lng = parseKoordinat(row.koordinat_longitude ?? row.lng);
    if (lat === null || Math.abs(lat) > 90 || lng === null) {
      hasil.push({ row });
      continue;
    }
    const key = `rambu:${lat},${lng}`;
    const aset = perKoordinat.get(key);
    if (aset) aset.push(row);
    else perKoordinat.set(key, [row]);
  }

  for (const [key, anggota] of perKoordinat) {
    anggota.sort((a, b) => String(a.NUP ?? a.nup ?? "").localeCompare(
      String(b.NUP ?? b.nup ?? ""), "id", { numeric: true }) || String(a.id).localeCompare(String(b.id)));
    const desain = anggota.map(row => bacaMarkerRambu(row.marker_pin));
    const pertama = desain.find(Boolean);
    const rangka = d => [d.tiang, d.lengan, d.penyangga].join("|");
    const konflik = !!pertama && desain.some(d => d && rangka(d) !== rangka(pertama));
    const jumlahDaun = desain.reduce((n, d) => n + (d?.daun.length ?? 1), 0);
    const daun = [];
    for (const d of desain) {
      daun.push(...(d?.daun || [{ jenis: "", papan: "" }]));
      if (daun.length >= BATAS_DAUN_RAMBU) break;
    }
    const rambu = {
      key, anggota, konfigurasi: konflik ? null : pertama, konflik, jumlahDaun,
      daun: daun.slice(0, BATAS_DAUN_RAMBU),
    };
    rambu.iconKey = JSON.stringify([konflik, rambu.konfigurasi, rambu.daun, jumlahDaun]);
    hasil.push({ row: anggota[0], rambu });
  }
  return hasil;
}

export function ringkasanMarkerRambu(rambu) {
  if (rambu.konflik) return "Jenis tiang berbeda pada koordinat ini";
  return TIANG_RAMBU[rambu.konfigurasi?.tiang] || "Jenis tiang belum diatur";
}

const PUTIH = "#fff";
const MERAH = "#c81e26";
const HITAM = "#17212b";
const BIRU = "#1455a3";
const HIJAU = "#087340";
const COKELAT = "#754523";
const PANAH = '<path d="M0 6V-6m-4 4 4-4 4 4" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>';
const teks = (isi, warna, ukuran = 9) => `<text x="0" y="0" dy=".35em" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="800" font-size="${ukuran}" fill="${warna}">${isi}</text>`;
const bulat = (isi, fill = PUTIH, stroke = MERAH) => `<circle r="9.2" fill="${fill}" stroke="${stroke}" stroke-width="2"/>${isi}`;
const kotak = (isi, fill, w = 26, h = 16) => `<rect x="${-w/2}" y="${-h/2}" width="${w}" height="${h}" rx="1.5" fill="${fill}" stroke="#fff" stroke-width="1.4"/>${isi}`;
const garisTeks = '<path d="M-8-2H6M-8 3H3" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>';

const GAMBAR_DAUN = {
  bahaya: '<path d="M0-11 11 0 0 11-11 0Z" fill="#ffcc29" stroke="#20262c" stroke-width="1.4"/>' + teks("!", HITAM, 13),
  stop: '<path d="M-4.5-10H4.5L10-4.5V4.5L4.5 10H-4.5L-10 4.5V-4.5Z" fill="#c81e26" stroke="#fff" stroke-width="1.2"/>' + teks("STOP", PUTIH, 6),
  prioritas: '<path d="M-10-7H10L0 10Z" fill="#fff" stroke="#c81e26" stroke-width="2.1" stroke-linejoin="round"/>',
  masuk: bulat('<rect x="-6.2" y="-1.5" width="12.4" height="3" rx=".5" fill="#fff"/>', MERAH, PUTIH),
  parkir_larangan: bulat(teks("P", HITAM, 11) + '<path d="M-6-6 6 6" stroke="#c81e26" stroke-width="1.9"/>'),
  kecepatan_40: bulat(teks("40", HITAM, 8)),
  lurus: bulat(PANAH, BIRU, PUTIH),
  parkir: kotak(teks("P", PUTIH, 13), BIRU, 19, 19),
  fasilitas: kotak(garisTeks, BIRU),
  jurusan: kotak('<g transform="translate(-7) scale(.7)">' + PANAH + '</g><path d="M-2-2H8m-10 5h8" stroke="#fff" stroke-width="1.4"/>', HIJAU, 29),
  nama_jalan: kotak(garisTeks, HIJAU, 28, 12),
  wisata: kotak(garisTeks + '<path d="m6-3 3 3-3 3" fill="none" stroke="#fff" stroke-width="1.4"/>', COKELAT, 29),
};
const BELUM_DIATUR = '<rect x="-8" y="-7" width="16" height="14" rx="2" fill="#f1f5f9" stroke="#64748b" stroke-width="1.4" stroke-dasharray="2 1"/>' + teks("?", HITAM, 10);

function gambarDaun(daun, x, y, skala) {
  const tambahan = daun.papan === "horizontal"
    ? '<rect x="-10" y="11" width="20" height="5" fill="#fff" stroke="#17212b"/><path d="M-6 13.5H6" stroke="#17212b"/>'
    : daun.papan === "vertikal"
      ? '<rect x="-5" y="11" width="10" height="8" fill="#fff" stroke="#17212b"/><path d="M-3 14H3m-6 2.5H3" stroke="#17212b"/>'
      : "";
  return `<g data-rambu-daun="${daun.jenis}" transform="translate(${x} ${y}) scale(${skala})">${GAMBAR_DAUN[daun.jenis] || BELUM_DIATUR}${tambahan}</g>`;
}

export function opsiMarkerRambu(rambu, { color = "#64748b", selected = false, complete = false, hasPhoto = false, badge = 0 } = {}) {
  const { konfigurasi, daun, jumlahDaun, konflik } = rambu;
  const tiang = konfigurasi?.tiang || "";
  const dua = daun.length > 1;
  let rangka = "M42 15V55";
  let posisi = dua ? [[42, 11], [42, 39]] : [[42, 21]];
  let lebar = 44;
  let skala = dua ? 0.79 : 1.08;
  if (tiang === "f") {
    const kiri = konfigurasi.lengan === "kiri";
    rangka = kiri ? "M67 10V55M12 16H67M12 40H67" : "M17 10V55M17 16H72M17 40H72";
    const x = kiri ? 33 : 51;
    posisi = dua ? [[x, 11], [x, 39]] : [[x, 19]];
    lebar = 78;
  } else if (tiang === "kupu" || tiang === "gawang") {
    lebar = 84;
    skala = dua ? 1 : 1.08;
    posisi = dua ? [[23, 22], [61, 22]] : [[42, 22]];
    rangka = tiang === "kupu" ? "M42 15V55M8 24H76M42 44L14 24M42 44L70 24"
      : "M8 18H76V55M8 18V55M8 23H76" + Array.from({ length: konfigurasi.penyangga - 2 }, (_, i) => {
        const x = 8 + 68 * (i + 1) / (konfigurasi.penyangga - 1);
        return `M${x} 23V55`;
      }).join("");
  }
  const garisBelumDiatur = tiang ? "" : ' stroke-dasharray="2 3"';
  const warna = typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? color : "#64748b";
  const tepi = selected ? "#f59e0b" : complete ? "#16a34a" : "#fff";
  const lencana = (isi, sisi, fill, jenis) => `<span data-marker-badge="${jenis}" style="position:absolute;z-index:1;top:-3px;${sisi}:-3px;border:1px solid #fff;border-radius:8px;padding:0 3px;background:${fill};color:#fff;font:700 10px/15px system-ui;white-space:nowrap">${isi}</span>`;
  const hitungKomentar = Math.max(0, Math.min(99, Number(badge) || 0));
  return {
    className: "aman-pin-rambu", iconSize: [lebar, 64], iconAnchor: [lebar / 2, 62], popupAnchor: [0, -58],
    html: `<div data-rambu-tiang="${tiang || "belum-diatur"}" data-rambu-jumlah="${jumlahDaun}" style="position:relative;width:${lebar}px;height:64px;filter:drop-shadow(0 1px 1.5px #0f172a65)">
      <svg width="${lebar}" height="64" viewBox="${(84-lebar)/2} 0 ${lebar} 64" aria-hidden="true" style="display:block">
        <path d="${rangka}" fill="none" stroke="#fff" stroke-width="5.2" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="${rangka}" fill="none" stroke="#475569" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"${garisBelumDiatur}/>
        ${daun.map((d, i) => gambarDaun(d, ...posisi[i], skala)).join("")}
        <path d="M42 62l-5-6h10Z" fill="${warna}" stroke="${tepi}" stroke-width="1.5"/>
        <ellipse cx="42" cy="55" rx="8" ry="3.5" fill="${warna}" stroke="${tepi}" stroke-width="${selected ? 2.5 : 1.5}"/>
      </svg>
      ${jumlahDaun > 1 || konflik ? lencana(jumlahDaun > 99 ? "99+" : jumlahDaun, "right", jumlahDaun > BATAS_DAUN_RAMBU || konflik ? "#a34813" : "#162637", "daun") : ""}
      ${hitungKomentar ? lencana(hitungKomentar > 9 ? "9+" : Math.floor(hitungKomentar), "left", "#2563eb", "comment")
        : hasPhoto ? lencana("▣", "left", "#334155", "photo") : ""}
    </div>`,
  };
}
