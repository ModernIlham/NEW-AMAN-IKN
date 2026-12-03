import L from "leaflet";

const SVG_NS = "http://www.w3.org/2000/svg";
let nomorJalur = 0;

export function bagianLabelJalan(nama, arah, terbalik) {
  const keKanan = terbalik ? "mundur" : "maju";
  const keKiri = terbalik ? "maju" : "mundur";
  const kiri = arah === "dua" || arah === keKiri ? "←\u00a0\u00a0" : "";
  const kanan = arah === "dua" || arah === keKanan ? "\u00a0\u00a0→" : "";
  return [kiri, nama, kanan];
}

// Potong ke layar sebelum membagi tempat nama jalan. Tikungan tajam
// memisahkan dua jalur teks supaya huruf tidak bertumpuk di sudutnya.
export function jalurLabelJalan(titik, batas, lebar) {
  const bagian = [];
  let titikRuas = [];
  let panjang = 0;
  const simpan = () => {
    if (panjang >= lebar + 12) {
      const awal = titikRuas[0];
      const akhir = titikRuas[titikRuas.length - 1];
      const dx = akhir.x - awal.x;
      const dy = akhir.y - awal.y;
      const terbalik = Math.abs(dx) < Math.abs(dy) * 0.1 ? dy > 0 : dx < 0;
      const jarak = Math.max(210, lebar + 72);
      const jumlah = 1 + Math.floor((panjang - lebar - 12) / jarak);
      const pertama = (panjang - (jumlah - 1) * jarak) / 2;
      const urut = terbalik ? titikRuas.reverse() : titikRuas;
      bagian.push({
        terbalik,
        jalur: urut.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" "),
        offset: Array.from({ length: jumlah }, (_, i) => pertama + i * jarak),
      });
    }
    titikRuas = [];
    panjang = 0;
  };

  for (let i = 1; i < titik.length; i += 1) {
    if (titik[i - 1].equals(titik[i])) continue;
    const klip = L.LineUtil.clipSegment(titik[i - 1], titik[i], batas);
    if (!klip || klip[0].equals(klip[1])) { simpan(); continue; }
    const [a, b] = klip;
    const d = a.distanceTo(b);
    const sebelum = titikRuas[titikRuas.length - 2];
    const akhir = titikRuas[titikRuas.length - 1];
    if (akhir) {
      const cos = ((a.x - sebelum.x) * (b.x - a.x) + (a.y - sebelum.y) * (b.y - a.y))
        / (sebelum.distanceTo(a) * d);
      if (!akhir.equals(a) || cos < 0.67) simpan();
    }
    if (!titikRuas.length) titikRuas.push(a);
    titikRuas.push(b);
    panjang += d;
  }
  simpan();
  return bagian;
}

export function gambarLabelJalan(wadah, titik, batas, label, arah) {
  const [kiri, nama, kanan] = bagianLabelJalan(label.teks, arah, false);
  const lebar = ([...nama].length * 0.66 + (kiri.length + kanan.length) * 0.8) * label.ukuran;
  const bagian = jalurLabelJalan(titik, batas, lebar);
  const isi = document.createDocumentFragment();
  for (const { jalur, terbalik, offset } of bagian) {
    const id = `aman-label-jalan-${++nomorJalur}`;
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("id", id);
    path.setAttribute("d", jalur);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "none");
    isi.appendChild(path);

    const bagianTeks = bagianLabelJalan(label.teks, arah, terbalik);
    for (const letak of offset) {
      const text = document.createElementNS(SVG_NS, "text");
      text.setAttribute("dy", "0.32em");
      text.setAttribute("fill", label.warna);
      text.setAttribute("font-size", String(label.ukuran));
      text.setAttribute("font-weight", label.tebal ? "700" : "500");
      text.setAttribute("font-family", "system-ui,-apple-system,'Segoe UI',sans-serif");
      if (label.halo) {
        text.setAttribute("stroke", label.halo);
        text.setAttribute("stroke-width", "3");
        text.setAttribute("paint-order", "stroke");
        text.setAttribute("stroke-linejoin", "round");
      }
      const tp = document.createElementNS(SVG_NS, "textPath");
      tp.setAttribute("href", `#${id}`);
      tp.setAttribute("startOffset", letak.toFixed(1));
      tp.setAttribute("text-anchor", "middle");
      bagianTeks.forEach((isiTeks, i) => {
        if (!isiTeks) return;
        if (i === 1) { tp.append(isiTeks); return; }
        const panah = document.createElementNS(SVG_NS, "tspan");
        panah.setAttribute("font-size", "1.15em");
        panah.setAttribute("font-weight", "700");
        panah.textContent = isiTeks;
        tp.appendChild(panah);
      });
      text.appendChild(tp);
      isi.appendChild(text);
    }
  }
  wadah.replaceChildren(isi);
  return bagian.length > 0;
}
