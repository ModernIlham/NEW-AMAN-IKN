import L from "leaflet";

export const ARAH_GARIS = {
  mati: "Tanpa panah",
  maju: "Awal → akhir (1 arah)",
  mundur: "Akhir → awal (1 arah)",
  dua: "Dua arah",
};
export const ZOOM_MIN_ARAH_BAWAAN = 14;
export const BENTUK_PANAH = { chevron: "Chevron", panah: "Panah bertangkai", segitiga: "Segitiga" };
export const GAYA_PANAH_BAWAAN = {
  bentuk: "chevron", ukuran: 7, warna: "#334155", outline_warna: "#ffffff", outline_tebal: 1,
};
const JARAK_PANAH = 112;
const SVG_NS = "http://www.w3.org/2000/svg";

export function batasLayarPeta(map) {
  return L.bounds(map.containerPointToLayerPoint([0, 0]), map.containerPointToLayerPoint(map.getSize()));
}

// Ukur sepanjang garis, dengan posisi berulang yang tetap saat peta digeser.
// Proyeksikan panah hanya pada bagian yang terlihat, termasuk saat kedua
// ujung jalan berada di luar layar.
export function posisiPanahGaris(titik, batas, { jarak = JARAK_PANAH, ruang = 8, label = [] } = {}) {
  const ruas = [];
  const terlihat = [];
  let panjang = 0;
  for (let i = 1; i < titik.length; i += 1) {
    const awal = titik[i - 1];
    const akhir = titik[i];
    const panjangRuas = awal.distanceTo(akhir);
    if (!panjangRuas) continue;
    const potongan = L.LineUtil.clipSegment(awal, akhir, batas);
    if (potongan) {
      const mulai = panjang + awal.distanceTo(potongan[0]);
      const selesai = panjang + awal.distanceTo(potongan[1]);
      const terakhir = terlihat[terlihat.length - 1];
      if (terakhir && mulai - terakhir.selesai < 0.01) terakhir.selesai = selesai;
      else terlihat.push({ mulai, selesai });
      ruas.push({ awal, akhir, mulai: panjang, panjang: panjangRuas });
    }
    panjang += panjangRuas;
  }

  const posisi = [];
  if (panjang < ruang * 2) return posisi;
  const langkah = panjang / Math.max(1, Math.round(panjang / jarak));
  const pusatPertama = langkah / 2;
  const diurutkan = [...label].sort((a, b) => a.mulai - b.mulai);
  let indeks = 0;
  const tambah = (letak) => {
    while (ruas[indeks].mulai + ruas[indeks].panjang < letak) indeks += 1;
    const { awal, akhir, mulai, panjang: ukuran } = ruas[indeks];
    const dx = (akhir.x - awal.x) / ukuran;
    const dy = (akhir.y - awal.y) / ukuran;
    posisi.push({ x: awal.x + dx * (letak - mulai), y: awal.y + dy * (letak - mulai), dx, dy });
  };
  for (const { mulai, selesai } of terlihat) {
    let dari = mulai + ruang;
    const hingga = selesai - ruang;
    const sebelum = posisi.length;
    let cadangan;
    let lebarCadangan = -1;
    const isiCelah = (akhir) => {
      if (akhir < dari) return;
      const pertama = pusatPertama + Math.max(0, Math.ceil((dari - pusatPertama) / langkah)) * langkah;
      for (let letak = pertama; letak <= akhir; letak += langkah) tambah(letak);
      if (akhir - dari > lebarCadangan) {
        cadangan = (dari + akhir) / 2;
        lebarCadangan = akhir - dari;
      }
    };
    for (const rentang of diurutkan) {
      if (rentang.mulai - ruang > hingga) break;
      if (rentang.selesai + ruang < dari) continue;
      isiCelah(rentang.mulai - ruang);
      dari = rentang.selesai + ruang;
    }
    isiCelah(hingga);
    if (posisi.length === sebelum && cadangan !== undefined) tambah(cadangan);
  }
  return posisi;
}

export function jalurPanah({ x, y, dx, dy }, arah, { bentuk, ukuran } = GAYA_PANAH_BAWAAN) {
  const skala = ukuran / GAYA_PANAH_BAWAAN.ukuran;
  const geser = arah === "dua" ? 8 : 0;
  const tanda = (arah === "dua" ? [1, -1] : [arah === "mundur" ? -1 : 1]).map((sign) => {
    const ux = dx * sign;
    const uy = dy * sign;
    // Dua arah berpasangan di tengah garis, termasuk pada ruas yang tipis.
    const titik = (maju, samping) => {
      const sepanjang = (geser + maju) * skala;
      const silang = samping * skala;
      return `${(x + ux * sepanjang - uy * silang).toFixed(1)} ${(y + uy * sepanjang + ux * silang).toFixed(1)}`;
    };
    const kepala = `M${titik(-3.5, -3.5)}L${titik(3.5, 0)}L${titik(-3.5, 3.5)}`;
    if (bentuk === "segitiga") return `${kepala}Z`;
    if (bentuk === "panah") return `${kepala}M${titik(-6, 0)}L${titik(3.5, 0)}`;
    return kepala;
  });
  return tanda.join("");
}

export function buatArahPeta(map, renderer) {
  let grup;
  const kelompok = new Map();
  const segarkan = (rentangLabel, batasLayar) => {
    if (!kelompok.size) return;
    const zoom = map.getZoom();
    const batas = batasLayar || batasLayarPeta(map);
    for (const { fitur, jalur, gaya, tebal } of kelompok.values()) {
      let d = "";
      for (const f of fitur) {
        if (zoom < f.arah_zoom_min) continue;
        const titik = f.geometri.coordinates.map(([lon, lat]) => map.latLngToLayerPoint([lat, lon]));
        const panjang = (gaya.bentuk === "panah" ? 6 : 3.5) + (f.arah === "dua" ? 8 : 0);
        const ruang = Math.ceil(panjang * gaya.ukuran / 7 + tebal / 2 + gaya.outline_tebal + 2);
        d += posisiPanahGaris(titik, batas, {
          jarak: Math.max(zoom < 16 ? 144 : JARAK_PANAH, ruang * 3),
          ruang,
          label: rentangLabel.get(f),
        }).map((posisi) => jalurPanah(posisi, f.arah, gaya)).join("");
      }
      jalur.forEach((el) => el.setAttribute("d", d));
    }
  };

  const lepas = () => {
    grup?.remove();
    grup = undefined;
    kelompok.clear();
  };
  return {
    atur(daftar) {
      lepas();
      const fitur = daftar.filter((f) => f.tipe === "garis" && f.arah !== "mati" && f.gaya.opasitas > 0);
      if (!fitur.length || !renderer?._rootGroup) return;
      grup = document.createElementNS(SVG_NS, "g");
      grup.setAttribute("class", "aman-arah-garis");
      grup.setAttribute("aria-hidden", "true");
      grup.setAttribute("pointer-events", "none");
      grup.setAttribute("fill", "none");
      grup.setAttribute("stroke-linecap", "round");
      grup.setAttribute("stroke-linejoin", "round");
      const buatJalur = (warna, tebal, isi = "none") => {
        const el = document.createElementNS(SVG_NS, "path");
        el.setAttribute("stroke", tebal ? warna : "none");
        el.setAttribute("stroke-width", String(tebal));
        el.setAttribute("fill", isi);
        grup.appendChild(el);
        return el;
      };
      for (const f of fitur) {
        const gaya = f.gaya_panah;
        const kunci = JSON.stringify(gaya);
        if (!kelompok.has(kunci)) {
          const isi = gaya.bentuk === "segitiga" ? gaya.warna : "none";
          const tebal = isi === "none" ? Math.max(1.2, 1.7 * gaya.ukuran / 7) : 0;
          const jalur = [];
          if (gaya.outline_tebal > 0) jalur.push(buatJalur(gaya.outline_warna, tebal + gaya.outline_tebal * 2));
          jalur.push(buatJalur(gaya.warna, tebal, isi));
          kelompok.set(kunci, { gaya, tebal, jalur, fitur: [] });
        }
        kelompok.get(kunci).fitur.push(f);
      }
      renderer._rootGroup.appendChild(grup);
    },
    segarkan,
    lepas,
  };
}
