import L from "leaflet";

export const ARAH_GARIS = {
  mati: "Tanpa panah",
  maju: "Awal → akhir (1 arah)",
  mundur: "Akhir → awal (1 arah)",
  dua: "Dua arah",
};
export const ZOOM_MIN_ARAH_BAWAAN = 14;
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

export function jalurPanah({ x, y, dx, dy }, arah) {
  const geser = arah === "dua" ? 8 : 0;
  const tanda = (arah === "dua" ? [1, -1] : [arah === "mundur" ? -1 : 1]).map((sign) => {
    const ux = dx * sign;
    const uy = dy * sign;
    // Dua arah berpasangan di tengah garis, termasuk pada ruas yang tipis.
    const titik = (maju, samping) => `${(x + ux * (geser + maju) - uy * samping).toFixed(1)} ${(y + uy * (geser + maju) + ux * samping).toFixed(1)}`;
    return `M${titik(-3.5, -3.5)}L${titik(3.5, 0)}L${titik(-3.5, 3.5)}`;
  });
  return tanda.join("");
}

export function buatArahPeta(map, renderer) {
  let fitur = [];
  let grup;
  let jalur = [];
  const segarkan = (rentangLabel, batasLayar) => {
    if (!jalur.length) return;
    const zoom = map.getZoom();
    const aktif = fitur.filter((f) => zoom >= f.arah_zoom_min);
    if (!aktif.length) {
      jalur.forEach((el) => el.setAttribute("d", ""));
      return;
    }
    const batas = batasLayar || batasLayarPeta(map);
    const d = aktif.map((f) => {
      const titik = f.geometri.coordinates.map(([lon, lat]) => map.latLngToLayerPoint([lat, lon]));
      return posisiPanahGaris(titik, batas, {
        jarak: zoom < 16 ? 144 : JARAK_PANAH,
        ruang: f.arah === "dua" ? 14 : 8,
        label: rentangLabel.get(f),
      }).map((posisi) => jalurPanah(posisi, f.arah)).join("");
    }).join("");
    jalur.forEach((el) => el.setAttribute("d", d));
  };

  const lepas = () => {
    grup?.remove();
    grup = undefined;
    jalur = [];
  };
  return {
    atur(daftar) {
      lepas();
      fitur = daftar.filter((f) => f.tipe === "garis" && f.arah !== "mati" && f.gaya.opasitas > 0);
      if (!fitur.length || !renderer?._rootGroup) return;
      grup = document.createElementNS(SVG_NS, "g");
      grup.setAttribute("class", "aman-arah-garis");
      grup.setAttribute("aria-hidden", "true");
      grup.setAttribute("pointer-events", "none");
      grup.setAttribute("fill", "none");
      grup.setAttribute("stroke-linecap", "round");
      grup.setAttribute("stroke-linejoin", "round");
      jalur = [["#ffffff", "3.8"], ["#334155", "1.7"]].map(([warna, tebal]) => {
        const el = document.createElementNS(SVG_NS, "path");
        el.setAttribute("stroke", warna);
        el.setAttribute("stroke-width", tebal);
        grup.appendChild(el);
        return el;
      });
      renderer._rootGroup.appendChild(grup);
    },
    segarkan,
    lepas,
  };
}
