import L from "leaflet";

import { posisiSpiralMarker } from "../spiralMarkerPeta";

const pin = { iconSize: [22, 22], iconAnchor: [11, 22] };
const foto = { iconSize: [46, 54], iconAnchor: [23, 54] };
const gantry = { iconSize: [104, 196], iconAnchor: [68, 196] };

function susunan(ikon) {
  const pusat = L.point(200, 200);
  return posisiSpiralMarker(pusat, ikon).map((p, i) => {
    const { iconSize: [w, h], iconAnchor: [x, y] } = ikon[i];
    return { x: p.x - x, y: p.y - y, w, h };
  });
}

function bentang(kotak) {
  return Math.max(...kotak.map(a => a.x + a.w)) - Math.min(...kotak.map(a => a.x));
}

test("spiral rapat mengikuti ukuran pin, foto sampul, dan rambu panjang", () => {
  const posisiPin = susunan(Array(24).fill(pin));
  const posisiFoto = susunan(Array(24).fill(foto));
  const campuran = susunan([gantry, ...Array(16).fill(foto), ...Array(7).fill(pin)]);
  expect(bentang(posisiPin)).toBeLessThan(300);
  expect(bentang(posisiFoto)).toBeLessThan(460);
  expect(bentang(posisiFoto)).toBeGreaterThan(bentang(posisiPin));

  for (const kotak of [posisiPin, posisiFoto, campuran]) {
    for (const [i, a] of kotak.entries()) {
      for (const b of kotak.slice(i + 1)) {
        expect(a.x + a.w + 10 <= b.x || b.x + b.w + 10 <= a.x
          || a.y + a.h + 10 <= b.y || b.y + b.h + 10 <= a.y).toBe(true);
      }
    }
  }
});

test("dua marker terbuka berdampingan dengan jarak seimbang", () => {
  const [a, b] = susunan([pin, foto]);
  expect(b.x - (a.x + a.w)).toBe(46);
  expect(a.y + a.h / 2).toBe(b.y + b.h / 2);
});

test("kelompok besar menyebar seimbang dan ikon kecil mengisi celah", () => {
  const kotak = susunan([gantry, ...Array(36).fill(foto), ...Array(60).fill(pin)]);
  const tinggi = Math.max(...kotak.map(a => a.y + a.h)) - Math.min(...kotak.map(a => a.y));
  expect(bentang(kotak)).toBeLessThan(660);
  expect(bentang(kotak) / tinggi).toBeGreaterThan(0.8);
  expect(bentang(kotak) / tinggi).toBeLessThan(1.25);
  for (const [i, a] of kotak.entries()) {
    for (const b of kotak.slice(i + 1)) {
      expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
    }
  }
});
