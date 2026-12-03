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
export function posisiPanahGaris(titik, batas) {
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
  let indeks = 0;
  const tambah = (letak) => {
    while (ruas[indeks].mulai + ruas[indeks].panjang < letak) indeks += 1;
    const { awal, akhir, mulai, panjang: ukuran } = ruas[indeks];
    const dx = (akhir.x - awal.x) / ukuran;
    const dy = (akhir.y - awal.y) / ukuran;
    posisi.push({ x: awal.x + dx * (letak - mulai), y: awal.y + dy * (letak - mulai), dx, dy });
  };
  for (const { mulai, selesai } of terlihat) {
    if (selesai - mulai < 14) continue;
    const pertama = Math.ceil((mulai + 8) / JARAK_PANAH) * JARAK_PANAH;
    if (pertama > selesai - 8) tambah((mulai + selesai) / 2);
    else for (let letak = pertama; letak <= selesai - 8; letak += JARAK_PANAH) tambah(letak);
  }
  return posisi;
}

export function jalurPanah({ x, y, dx, dy }, arah) {
  const geser = arah === "dua" ? 6 : 0;
  const tanda = (arah === "dua" ? [1, -1] : [arah === "mundur" ? -1 : 1]).map((sign) => {
    const ux = dx * sign;
    const uy = dy * sign;
    // Pada dua arah, panah di sisi kiri tiap arah perjalanan.
    const cx = x + uy * geser;
    const cy = y - ux * geser;
    const titik = (maju, samping) => `${(cx + ux * maju - uy * samping).toFixed(1)} ${(cy + uy * maju + ux * samping).toFixed(1)}`;
    return `M${titik(-4, -4)}L${titik(4, 0)}L${titik(-4, 4)}`;
  });
  return tanda.join("");
}

export function buatArahPeta(map, renderer) {
  let fitur = [];
  let grup;
  let jalur = [];
  const segarkan = (tergabung, batasLayar) => {
    if (!jalur.length) return;
    const zoom = map.getZoom();
    const aktif = fitur.filter((f) => zoom >= f.arah_zoom_min && !tergabung.has(f));
    if (!aktif.length) {
      jalur.forEach((el) => el.setAttribute("d", ""));
      return;
    }
    const batas = batasLayar || batasLayarPeta(map);
    const d = aktif.map((f) => {
      const titik = f.geometri.coordinates.map(([lon, lat]) => map.latLngToLayerPoint([lat, lon]));
      return posisiPanahGaris(titik, batas).map((posisi) => jalurPanah(posisi, f.arah)).join("");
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
      jalur = [["#ffffff", "5"], ["#0f172a", "2.4"]].map(([warna, tebal]) => {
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
