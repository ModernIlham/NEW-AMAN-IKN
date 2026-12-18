import { parseKoordinat } from "./koordinatAset";
import { mataAngin } from "./asetTerdekat";
import { gambarGaleriRambu } from "./galeriRambu";
import { bacaMarkerPin } from "./markerPin";

// PM 13/2014 Pasal 5 ayat (5), Pasal 64 ayat (1), serta Lampiran II–V dan VII.
export const TIANG_RAMBU = {
  tunggal: "Tiang tunggal",
  f: "Tiang huruf F",
  gawang: "Tiang gawang (gantry)",
};
// Contoh lama tetap dibaca. Pilihan baru memisahkan siluet dan gambar.
const BENTUK_DARI_PRESET = {
  bahaya: "wajik", stop: "segi-delapan", prioritas: "segitiga-terbalik",
  masuk: "lingkaran", parkir_larangan: "lingkaran", kecepatan_40: "lingkaran", lurus: "lingkaran",
  parkir: "kotak", fasilitas: "mendatar", jurusan: "mendatar", nama_jalan: "mendatar", wisata: "mendatar",
};
export const BENTUK_RAMBU = {
  lingkaran: "Lingkaran", kotak: "Bujur sangkar", mendatar: "Persegi panjang mendatar",
  tegak: "Persegi panjang tegak", wajik: "Belah ketupat", segitiga: "Segitiga",
  "segitiga-terbalik": "Segitiga terbalik", "segi-lima": "Segi lima", "segi-enam": "Segi enam",
  "segi-delapan": "Segi delapan", silang: "Silang", panah: "Papan panah",
};
export const HURUF_PAPAN = {
  standar: "Standar", tebal: "Tebal", sempit: "Sempit", monospace: "Lebar tetap",
};
export function tataHurufPapan(huruf) {
  if (huruf === "tebal") return { fontWeight: 700 };
  if (huruf === "sempit") return { fontFamily: "Arial Narrow, sans-serif", letterSpacing: "-0.03em" };
  if (huruf === "monospace") return { fontFamily: "ui-monospace, monospace" };
  return {};
}
export const MAKS_GAMBAR_RAMBU = 5000;
export const MAKS_JSON_RAMBU = 30000;
export const PAPAN_RAMBU = { horizontal: "Horizontal", vertikal: "Vertikal" };
const warnaOutlineAman = value => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : "";
export const DAUN_BAWAAN = { jenis: "", bentuk: "kotak", gambar: "", outline: true, warnaOutline: "",
  arahMuka: null, outlineLuar: false, warnaOutlineLuar: "", galeri: "", galeriPapan: "", papan: "", gambarPapan: "", teksPapan: "", hurufPapan: "standar" };
export const RAMBU_BAWAAN = {
  v: 1, mode: "rambu", tiang: "tunggal", susunan: "standar", lengan: "kanan", penyangga: 2,
  daun: [DAUN_BAWAAN], gayaFoto: "rambu", pin: null,
};
export const BATAS_DAUN_RAMBU = 2;

const memiliki = (obj, key) => typeof key === "string" && Object.prototype.hasOwnProperty.call(obj, key);

export function kodeRambuTidakBersuar(kode) {
  return /^3180102(?:[0-9]{3})?$/.test(String(kode ?? "").trim().replace(/[.\s-]/g, ""));
}

const pngAman = value => typeof value === "string" && value.length <= 22 + 4 * Math.ceil(MAKS_GAMBAR_RAMBU / 3)
  && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : "";

const idAsetPasangan = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value) ? value : "";
const idGaleriAman = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : "";
export function sumberGambarRambu(gambar, id, ambilGaleri = gambarGaleriRambu) {
  return idGaleriAman(id) ? ambilGaleri(id) || "" : pngAman(gambar);
}
const escapeHref = url => url.replace(/[&"<>'\s]/g, c => ({
  "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;", "'": "&#39;",
}[c] || encodeURIComponent(c)));

export function bacaMarkerRambu(value) {
  if (!value || typeof value !== "string" || value.length > MAKS_JSON_RAMBU) return null;
  try {
    const r = JSON.parse(value);
    const tiang = r?.tiang === "kupu" ? "tunggal" : r?.tiang;
    if (r?.v !== 1 || r.mode !== "rambu" || !memiliki(TIANG_RAMBU, tiang)) return null;
    if (!Array.isArray(r.daun) || !r.daun.length || (tiang !== "gawang" && r.daun.length > BATAS_DAUN_RAMBU)
      || r.daun.some(d => !memiliki(BENTUK_RAMBU, d?.bentuk) && !memiliki(BENTUK_DARI_PRESET, d?.jenis))) return null;
    const susunan = tiang !== "gawang" && (r.tiang === "kupu" || r.susunan === "kupu") ? "kupu" : "standar";
    return {
      ...RAMBU_BAWAAN, tiang, susunan,
      gayaFoto: r.gayaFoto === "standar" ? "standar" : "rambu",
      pin: r.pin ? bacaMarkerPin(JSON.stringify(r.pin)) : null,
      pasanganTerbalik: idAsetPasangan(r.pasanganTerbalik) || undefined,
      lengan: (tiang === "f" || susunan === "kupu") && r.lengan === "kiri" ? "kiri" : "kanan",
      penyangga: tiang === "gawang" && [2, 3, 4].includes(r.penyangga) ? r.penyangga : 2,
      daun: r.daun.map(d => ({
        jenis: memiliki(BENTUK_DARI_PRESET, d.jenis) ? d.jenis : "",
        bentuk: memiliki(BENTUK_RAMBU, d.bentuk) ? d.bentuk : BENTUK_DARI_PRESET[d.jenis],
        gambar: pngAman(d.gambar),
        galeri: idGaleriAman(d.galeri),
        galeriPapan: idGaleriAman(d.galeriPapan),
        arahMuka: arahMukaValid(d.arahMuka) ? d.arahMuka : null,
        outline: d.outline !== false,
        warnaOutline: warnaOutlineAman(d.warnaOutline),
        outlineLuar: d.outlineLuar === true,
        warnaOutlineLuar: warnaOutlineAman(d.warnaOutlineLuar),
        papan: memiliki(PAPAN_RAMBU, d.papan) ? d.papan : "",
        gambarPapan: pngAman(d.gambarPapan),
        teksPapan: typeof d.teksPapan === "string" ? d.teksPapan.slice(0, 120) : "",
        hurufPapan: memiliki(HURUF_PAPAN, d.hurufPapan) ? d.hurufPapan : "standar",
      })),
    };
  } catch {
    return null;
  }
}

function arahMukaValid(arah) {
  return Number.isInteger(arah) && arah >= 0 && arah < 360;
}

export function formatArahMuka(arah) {
  return `${arah}° ${mataAngin(arah)}`;
}

export function labelArahMukaRambu(row) {
  if (!kodeRambuTidakBersuar(row?.asset_code ?? row?.kode)) return [];
  const { daun } = konfigurasiRambu(row.marker_pin);
  return daun.map((item, index) =>
    `Daun ${index + 1} · ${arahMukaValid(item.arahMuka) ? formatArahMuka(item.arahMuka) : "belum dicatat"}`);
}

export const PETUNJUK_ARAH_MUKA_RAMBU = "Panah mengarah ke sisi pembaca rambu.";

export function konfigurasiRambu(value) {
  return bacaMarkerRambu(value) || { ...RAMBU_BAWAAN, pin: bacaMarkerPin(value) };
}

export function nilaiDesainPinAset(value) {
  const rambu = bacaMarkerRambu(value);
  return rambu ? (rambu.pin ? JSON.stringify(rambu.pin) : "") : value;
}

export function enkodeRambu(d) {
  return JSON.stringify({ ...d, daun: d.daun.map(item => Object.fromEntries(
    Object.entries(item).filter(([key, value]) => key === "bentuk" || value !== DAUN_BAWAAN[key])
  )) });
}

// Urutan visual dua aset pada satu tiang. Referensi ke pasangan membuat
// susunan ini tidak ikut diterapkan saat salah satu aset dipindah.
function indeksPasanganTerbalik(desain, anggota) {
  if (anggota.length !== 2 || desain.some(d => d.daun.length !== 1)) return -1;
  return desain.findIndex((d, i) => d.pasanganTerbalik === anggota[1 - i].id);
}

export function perubahanTukarDaunRambu(rambu) {
  if (rambu?.jumlahDaun !== 2) return null;
  const { anggota } = rambu;
  const desain = anggota.map(row => konfigurasiRambu(row.marker_pin));
  if (anggota.length === 1) {
    const [d] = desain;
    return { row: anggota[0], markerPin: enkodeRambu({ ...d, daun: [d.daun[1], d.daun[0]] }) };
  }
  // Simpan pilihan urutan pada satu aset saja. Identitas, foto dan arah
  // tiap daun tetap dimiliki asetnya masing-masing.
  const terbalik = indeksPasanganTerbalik(desain, anggota);
  const i = Math.max(terbalik, 0);
  const pasangan = idAsetPasangan(anggota[1 - i]?.id);
  if (!pasangan) return null;
  return { row: anggota[i], markerPin: enkodeRambu({
    ...desain[i], pasanganTerbalik: terbalik < 0 ? pasangan : undefined,
  }) };
}

export function susunMarkerRambu(rows, { hanyaKhusus = false } = {}) {
  const hasil = [];
  const perKoordinat = new Map();
  for (const row of rows) {
    const lat = parseKoordinat(row.koordinat_latitude ?? row.lat);
    const lng = parseKoordinat(row.koordinat_longitude ?? row.lng);
    if (!kodeRambuTidakBersuar(row.asset_code ?? row.kode) || lat === null || Math.abs(lat) > 90 || lng === null) {
      hasil.push({ row });
      continue;
    }
    const desain = konfigurasiRambu(row.marker_pin);
    if (hanyaKhusus && desain.gayaFoto === "standar") {
      hasil.push({ row });
      continue;
    }
    const titik = `${lat},${lng}`;
    if (!perKoordinat.has(titik)) perKoordinat.set(titik, new Map());
    const perJenis = perKoordinat.get(titik);
    if (!perJenis.has(desain.tiang)) perJenis.set(desain.tiang, []);
    perJenis.get(desain.tiang).push({ row, desain });
  }

  for (const [titik, perJenis] of perKoordinat) {
    const jenis = [...perJenis.keys()].sort();
    jenis.forEach((tiang, index) => {
      const anggota = perJenis.get(tiang).sort((a, b) => String(a.row.NUP ?? a.row.nup ?? "").localeCompare(
        String(b.row.NUP ?? b.row.nup ?? ""), "id", { numeric: true }) || String(a.row.id).localeCompare(String(b.row.id)));
      const desain = anggota.map(a => a.desain);
      const utama = desain[0];
      const duaSisi = desain.some(d => d.susunan === "kupu" || (tiang === "f" && d.lengan !== utama.lengan));
      const rowsTiang = anggota.map(a => a.row);
      const daun = desain.flatMap(d => d.daun);
      if (indeksPasanganTerbalik(desain, rowsTiang) >= 0) daun.reverse();
      const gambarTampil = tiang === "gawang" ? daun : daun.slice(0, BATAS_DAUN_RAMBU);
      // Arah dari seluruh daun tetap terlihat walau siluet memakai dua daun pertama.
      const arahMuka = daun.map(d => d.arahMuka);
      const konfigurasi = { tiang, lengan: utama.lengan, susunan: duaSisi ? "kupu" : utama.susunan,
        penyangga: desain.reduce((n, d) => Math.max(n, d.penyangga), utama.penyangga) };
      hasil.push({
        row: anggota[0].row, rambu: {
          key: `rambu:${titik}:${tiang}`, anggota: rowsTiang, konfigurasi,
          posisiSejajar: (index - (jenis.length - 1) / 2) * 88,
          jumlahDaun: daun.length, daun: gambarTampil, arahMuka,
          iconKey: JSON.stringify([konfigurasi, anggota.length, daun.length, gambarTampil, arahMuka]),
        },
      });
    });
  }
  return hasil;
}

export function ringkasanMarkerRambu(rambu) {
  const d = rambu.konfigurasi;
  return TIANG_RAMBU[d.tiang] + (d.susunan === "kupu" ? " · kupu-kupu" : "");
}

export function papanRambuAset(row, ambilGaleri) {
  if (!kodeRambuTidakBersuar(row?.asset_code ?? row?.kode)) return [];
  return konfigurasiRambu(row.marker_pin).daun
    .map((daun, i) => ({ ...daun, nomor: i + 1 }))
    .map(daun => ({ ...daun, gambarPapan: sumberGambarRambu(daun.gambarPapan, daun.galeriPapan, ambilGaleri) }))
    .filter(daun => daun.papan && (daun.teksPapan || daun.gambarPapan));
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
const SILUET = {
  lingkaran: "M0-10a10 10 0 1 0 0 20a10 10 0 1 0 0-20Z",
  kotak: "M-10-10H10V10H-10Z",
  mendatar: "M-14-8H14V8H-14Z",
  tegak: "M-8-11H8V11H-8Z",
  wajik: "M0-11 11 0 0 11-11 0Z",
  segitiga: "M0-11 11 9H-11Z",
  "segitiga-terbalik": "M-11-9H11L0 11Z",
  "segi-lima": "M0-11 11-3 7 10H-7L-11-3Z",
  "segi-enam": "M-6-10H6L12 0 6 10H-6L-12 0Z",
  "segi-delapan": "M-4-10H4L10-4V4L4 10H-4L-10 4V-4Z",
  silang: "M-13-10H-8L0-4 8-10H13L5 0 13 10H8L0 4-8 10H-13L-5 0Z",
  panah: "M-14-8H6L14 0 6 8H-14Z",
};

const tinggiBawah = daun => daun.papan === "vertikal" ? 26 : daun.papan === "horizontal" ? 22 : 11;

let urutanClip = 0;
function gambarDaun(daun, x, y, ambilGaleri) {
  const bentuk = memiliki(SILUET, daun.bentuk) ? daun.bentuk : BENTUK_DARI_PRESET[daun.jenis] || "kotak";
  const png = escapeHref(sumberGambarRambu(daun.gambar, daun.galeri, ambilGaleri));
  const path = SILUET[bentuk];
  const clip = `aman-rambu-siluet-${++urutanClip}`;
  const gambar = png ? `<defs><clipPath id="${clip}"><path d="${path}"/></clipPath></defs>
    <image href="${png}" x="-14" y="-11" width="28" height="22" preserveAspectRatio="xMidYMid slice" clip-path="url(#${clip})"/>` : "";
  const outline = daun.outline !== false;
  const warnaOutline = warnaOutlineAman(daun.warnaOutline);
  const batas = outline ? `<path d="${path}" fill="none" stroke="${warnaOutline || "#1e293b"}" stroke-width="1.5" stroke-linejoin="round"/>` : "";
  const bentukDasar = `<path d="${path}" fill="#fff"/>${gambar}${batas}`;
  // Ganti stroke pada elemen bingkai pertama saja. Simbol lama di dalamnya
  // (misalnya garis merah larangan parkir) tetap memakai warna aslinya.
  const gambarPreset = !png && memiliki(GAMBAR_DAUN, daun.jenis) ? GAMBAR_DAUN[daun.jenis] : "";
  const preset = gambarPreset
    ? gambarPreset.replace(/^(<[^>]+?) stroke="[^"]+"/, (awal, tag) =>
        (!outline || warnaOutline) ? `${tag} stroke="${outline ? warnaOutline : "none"}"` : awal)
    : bentukDasar;
  const bingkaiPreset = gambarPreset.match(/^<[^>]+\/>/)?.[0]
    .replace(/\s(?:fill|stroke(?:-width|-linejoin)?)="[^"]*"/g, "").slice(0, -2);
  const batasLuar = daun.outlineLuar
    ? `${bingkaiPreset || `<path d="${path}"`} data-rambu-outline-luar="" fill="none" stroke="${warnaOutlineAman(daun.warnaOutlineLuar) || "#ffffff"}" stroke-width="5" stroke-linejoin="round"/>`
    : "";
  let papan = "";
  if (memiliki(PAPAN_RAMBU, daun.papan)) {
    const vertikal = daun.papan === "vertikal";
    const w = vertikal ? 13 : 24, h = vertikal ? 12 : 7;
    const foto = escapeHref(sumberGambarRambu(daun.gambarPapan, daun.galeriPapan, ambilGaleri));
    papan = `<g data-rambu-papan="${daun.papan}"><rect x="${-w/2}" y="14" width="${w}" height="${h}" rx="1" fill="#fff" stroke="#1e293b" stroke-width="1.4"/>`
      + (foto ? `<image href="${foto}" x="${1-w/2}" y="15" width="${w-2}" height="${h-2}"/>`
        : `<path d="M${2-w/2} ${14+h/2}h${w-4}" stroke="#1e293b" stroke-width="1.2"/>`) + "</g>";
  }
  const tanda = memiliki(BENTUK_DARI_PRESET, daun.jenis) ? daun.jenis : bentuk;
  return `<g data-rambu-daun="${tanda}" transform="translate(${x} ${y})">${batasLuar}${preset}${papan}</g>`;
}

const SETENGAH_LEBAR_DAUN = {
  mendatar: 14, tegak: 8, wajik: 11, segitiga: 11, "segitiga-terbalik": 11,
  "segi-lima": 11, "segi-enam": 12, silang: 13, panah: 14,
};
const SETENGAH_LEBAR_PRESET = {
  bahaya: 11, prioritas: 10, parkir: 9.5, fasilitas: 13, jurusan: 14.5, nama_jalan: 14, wisata: 14.5,
};

function setengahLebarDaun(daun, ambilGaleri) {
  const preset = memiliki(GAMBAR_DAUN, daun.jenis) && !sumberGambarRambu(daun.gambar, daun.galeri, ambilGaleri);
  const lebar = preset ? SETENGAH_LEBAR_PRESET[daun.jenis] ?? 10
    : SETENGAH_LEBAR_DAUN[daun.bentuk || BENTUK_DARI_PRESET[daun.jenis]] ?? 10;
  const garis = daun.outlineLuar ? 2.5 : daun.outline === false ? 0 : 1.1;
  return Math.max(lebar + garis, daun.papan === "horizontal" ? 13 : 0);
}

function tataRambu(d, daun, ambilGaleri) {
  if (d.tiang === "gawang") {
    const posisi = [];
    let y = 17;
    let rangka = "";
    let ujung = 0;
    for (let i = 0; i < daun.length; i += 2) {
      const sebaris = daun.slice(i, i + 2);
      posisi.push(...sebaris.map((_, j) => [sebaris.length === 1 ? 42 : 23 + 38 * j, y]));
      rangka += `M6 ${y-3}H78M6 ${y+4}H78`;
      ujung = y + Math.max(...sebaris.map(tinggiBawah)) + 11;
      y = ujung + 16;
    }
    for (let i = 0; i < d.penyangga; i++) {
      rangka += `M${8 + 68 * i / (d.penyangga - 1)} 14V${ujung}`;
    }
    return { rangka, posisi, lebar: 84, ujung };
  }
  const kupu = d.susunan === "kupu" && d.tiang !== "gawang";
  const dua = daun.length > 1;
  if (kupu && d.tiang === "tunggal") {
    const setengah = daun.map(item => setengahLebarDaun(item, ambilGaleri));
    const arah = d.lengan === "kanan" ? 1 : -1;
    const posisi = dua
      ? [[42 + arah * (setengah[0] + 1.5), 17], [42 - arah * (setengah[1] + 1.5), 17]]
      : [[42, 17]];
    const ujung = 28 + Math.max(...daun.map(tinggiBawah));
    const bentang = dua ? Math.max(...setengah) * 4 + 9 : setengah[0] * 2 + 6;
    const sambungan = dua ? `M${posisi[0][0]} 17H${posisi[1][0]}` : "";
    return { posisi, ujung, lebar: Math.max(34, Math.ceil(bentang)), rangka: `M42 17V${ujung}${sambungan}` };
  }
  const xTiang = d.tiang === "f" && !kupu ? (d.lengan === "kiri" ? 70 : 14) : 42;
  const xDaun = d.tiang === "f" && !kupu ? (d.lengan === "kiri" ? 31 : 53) : 42;
  const sisi = kupu && d.lengan === "kanan" ? [61, 23] : [23, 61];
  const posisi = kupu ? (dua ? sisi.map(x => [x, 17]) : [[sisi[0], 17]])
    : (dua ? [[xDaun, 15], [xDaun, 15 + tinggiBawah(daun[0]) + 16]] : [[xDaun, 17]]);
  const ujung = Math.max(...posisi.map(([, y], i) => y + tinggiBawah(daun[i]))) + 11;
  const lebar = d.tiang === "tunggal" && !kupu ? 50 : 84;
  let rangka = `M${xTiang} 16V${ujung}`;
  if (kupu && d.tiang === "f") {
    rangka += "M7 15H77M7 22H77";
  } else if (d.tiang === "f") {
    const ujungLengan = d.lengan === "kiri" ? 9 : 75;
    posisi.forEach(([, y]) => { rangka += `M${xTiang} ${y-2}H${ujungLengan}M${xTiang} ${y+3}H${ujungLengan}`; });
  }
  return { rangka, posisi, lebar, ujung };
}

const DIAMETER_KOMPAS_RAMBU = 32;
const PANJANG_PANAH_RAMBU = 27;

export function aturZoomArahRambu(wadah, zoom) {
  wadah?.classList.toggle("peta-sembunyikan-arah-rambu", zoom < 19);
}

function panjangPanahRambu(arah, x, y, lebar, bawah) {
  const radian = arah * Math.PI / 180;
  const dx = Math.sin(radian), dy = -Math.cos(radian);
  // Cadangkan lebar kepala panah. Kotak ini meliputi daun, papan tambahan,
  // dan lencana. Bagian bawah tiang tetap berada di depan pangkal panah.
  const batas = (posisi, arahSumbu, min, max) => {
    if (Math.abs(arahSumbu) < 1e-9) return posisi >= min && posisi <= max
      ? [-Infinity, Infinity] : [Infinity, -Infinity];
    const a = (min - posisi) / arahSumbu, b = (max - posisi) / arahSumbu;
    return [Math.min(a, b), Math.max(a, b)];
  };
  const [masukX, keluarX] = batas(x, dx, -6, lebar + 6);
  const [masukY, keluarY] = batas(y, dy, -6, bawah);
  const masuk = Math.max(0, masukX, masukY);
  const keluar = Math.min(keluarX, keluarY);
  return masuk <= keluar && keluar >= PANJANG_PANAH_RAMBU - 11
    ? Math.max(PANJANG_PANAH_RAMBU, Math.ceil(keluar) + 12) : PANJANG_PANAH_RAMBU;
}

function gambarArahMukaRambu(nilai, pusatX, pusatY, lebar, bawahDaun) {
  const tercatat = nilai.filter(arahMukaValid);
  if (!tercatat.length) return "";
  const arah = [...new Set(tercatat)].sort((a, b) => a - b);
  const sebagian = tercatat.length < nilai.length;
  const label = `Arah muka rambu menuju sisi pembaca ${arah.map(formatArahMuka).join(", ")}.`;
  return `<svg data-rambu-arah-muka width="${DIAMETER_KOMPAS_RAMBU}" height="${DIAMETER_KOMPAS_RAMBU}" viewBox="0 0 32 32" role="img"
    aria-label="${label}${sebagian ? " Sebagian arah belum dicatat." : ""}"
    style="position:absolute;pointer-events:none;overflow:visible;left:${pusatX - DIAMETER_KOMPAS_RAMBU / 2}px;top:${pusatY - DIAMETER_KOMPAS_RAMBU / 2}px"
    fill="none" stroke="#075985" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="16" cy="16" r="14" stroke-width="2" stroke-dasharray="3 3"/>
    ${arah.map(d => {
      const ujung = 16 - panjangPanahRambu(d, pusatX, pusatY, lebar, bawahDaun);
      const leher = ujung + 9;
      return `<g data-arah-muka="${d}" transform="rotate(${d} 16 16)">
        <path d="M14.5 16V${leher}H11L16 ${ujung} 21 ${leher}H17.5V16Z" fill="#075985" stroke="#fff" stroke-width="1.2"/>
      </g>`;
    }).join("")}
  </svg>`;
}

export function opsiMarkerRambu(rambu, { color = "#64748b", selected = false, complete = false, badge = 0, offset = 0, ambilGaleri } = {}) {
  const { konfigurasi: d = RAMBU_BAWAAN, daun, jumlahDaun } = rambu;
  const { rangka, posisi, lebar: lebarRangka, ujung } = tataRambu(d, daun, ambilGaleri);
  const hitungKomentar = Math.max(0, Math.min(99, Number(badge) || 0));
  const lencanaDaun = rambu.anggota?.length > 1 && jumlahDaun >= 3;
  const tinggiLencana = lencanaDaun || hitungKomentar ? 20 : 0;
  const tinggiRangka = ujung + 9;
  // Gantry tetap memuat semua daun, dengan skala yang menjaga ujung tiang
  // dan seluruh papan tetap terlihat pada peta HP.
  const tinggiSvg = d.tiang === "gawang" ? Math.min(tinggiRangka, 176) : tinggiRangka;
  const tinggi = tinggiLencana + tinggiSvg;
  const lebar = tinggiLencana ? Math.max(lebarRangka, 68) : lebarRangka;
  // Ilustrasi tiang dapat digeser mendatar agar tetap bisa dipilih satu per satu.
  // Taju dan pusat kompas memakai jangkar Leaflet yang sama.
  const jangkarX = lebar / 2 - offset;
  const skala = tinggiSvg / tinggiRangka;
  const tajuX = 42 - offset / skala;
  const tajuY = tinggiRangka - 1;
  const titikJangkar = tinggiLencana + tajuY * skala;
  const arahMuka = gambarArahMukaRambu(rambu.arahMuka ?? daun.map(d => d.arahMuka),
    jangkarX, titikJangkar, lebar, tinggiLencana + (ujung - 8) * skala);
  const tinggiIkon = arahMuka ? titikJangkar + DIAMETER_KOMPAS_RAMBU / 2 : tinggi;
  const warna = typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? color : "#64748b";
  const tepi = selected ? "#f59e0b" : complete ? "#16a34a" : "#fff";
  const lencana = (isi, fill, jenis) => `<span data-marker-badge="${jenis}" style="box-sizing:border-box;border:1px solid #fff;border-radius:9px;min-width:17px;height:17px;display:inline-flex;align-items:center;justify-content:center;padding:0 3px;background:${fill};color:#fff;font:700 10px/1 system-ui">${isi}</span>`;
  const barisLencana = tinggiLencana ? `<div data-rambu-lencana style="position:relative;height:${tinggiLencana}px;display:flex;justify-content:center;gap:3px;align-items:flex-start">
    ${lencanaDaun ? lencana(jumlahDaun > 99 ? "99+" : jumlahDaun, "#162637", "daun") : ""}
    ${hitungKomentar ? lencana(hitungKomentar > 9 ? "9+" : Math.floor(hitungKomentar), "#2563eb", "comment") : ""}
  </div>` : "";
  return {
    className: "aman-pin-rambu", iconSize: [lebar, tinggiIkon], iconAnchor: [jangkarX, titikJangkar],
    popupAnchor: [offset, -titikJangkar + 4],
    html: `<div data-rambu-tiang="${d.tiang}" data-rambu-susunan="${d.susunan}" data-rambu-jumlah="${jumlahDaun}" style="position:relative;width:${lebar}px;height:${tinggiIkon}px;filter:drop-shadow(0 1px 1.5px #0f172a65)">
      ${arahMuka}
      ${barisLencana}
      <svg data-rambu-gambar width="${lebar}" height="${tinggiSvg}" viewBox="${(84-lebar)/2} 0 ${lebar} ${tinggiRangka}" aria-hidden="true" style="position:relative;display:block;overflow:visible">
        <path d="${rangka}" fill="none" stroke="#fff" stroke-width="5.2" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="${rangka}" fill="none" stroke="#475569" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
        ${daun.map((d, i) => gambarDaun(d, ...posisi[i], ambilGaleri)).join("")}
        <path data-rambu-taju="" d="M${tajuX} ${tajuY}l-5-6h10Z" fill="${warna}" stroke="${tepi}" stroke-width="1.5" stroke-linejoin="round" pointer-events="none"/>
        <ellipse cx="42" cy="${ujung}" rx="7" ry="3" fill="${warna}" stroke="${tepi}" stroke-width="${selected ? 2.5 : 1.5}"/>
      </svg>
    </div>`,
  };
}
