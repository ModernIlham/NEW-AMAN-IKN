import L from "leaflet";

const GRID = 64;
const JARAK = 7;

function* petak({ kiri, atas, lebar, tinggi }) {
  for (let x = Math.floor(kiri / GRID); x <= Math.floor((kiri + lebar) / GRID); x++) {
    for (let y = Math.floor(atas / GRID); y <= Math.floor((atas + tinggi) / GRID); y++) {
      yield `${x},${y}`;
    }
  }
}

export function posisiSpiralMarker(pusat, ikon) {
  const ruang = new Map();

  const simpan = kotak => {
    for (const key of petak(kotak)) {
      if (!ruang.has(key)) ruang.set(key, []);
      ruang.get(key).push(kotak);
    }
  };

  const tersedia = kotak => {
    for (const key of petak(kotak)) {
      if (ruang.get(key)?.some(lain =>
        kotak.kiri < lain.kiri + lain.lebar && lain.kiri < kotak.kiri + kotak.lebar
        && kotak.atas < lain.atas + lain.tinggi && lain.atas < kotak.atas + kotak.tinggi)) return false;
    }
    return true;
  };

  // Sisakan ruang untuk gelembung cluster yang masih terlihat ketika dibuka.
  simpan({ kiri: -16, atas: -16, lebar: 32, tinggi: 32 });
  let sudut = 0;
  return ikon.map(({ iconSize, iconAnchor }, index) => {
    const ukuran = L.point(iconSize || [25, 41]);
    const jangkar = L.point(iconAnchor || [ukuran.x / 2, ukuran.y]);
    const lebar = ukuran.x + JARAK * 2;
    const tinggi = ukuran.y + JARAK * 2;
    let kotak;
    if (ikon.length === 2) {
      kotak = { kiri: index === 0 ? -16 - lebar : 16, atas: -tinggi / 2, lebar, tinggi };
    } else {
      // Telusuri spiral ke luar. Ikon tinggi atau lebar mengambil ruang sesuai
      // bentuknya, jadi satu rambu gantry tidak memperlebar jarak semua pin.
      do {
        const radius = 20 + 6 * sudut;
        kotak = {
          kiri: Math.round(radius * Math.cos(sudut) - lebar / 2),
          atas: Math.round(radius * Math.sin(sudut) - tinggi / 2), lebar, tinggi,
        };
        sudut += 4 / radius;
      } while (!tersedia(kotak));
    }
    simpan(kotak);
    return L.point(Math.round(pusat.x + kotak.kiri + JARAK + jangkar.x),
      Math.round(pusat.y + kotak.atas + JARAK + jangkar.y));
  });
}

export function pasangSpiralMarker(layer) {
  layer.options.spiderfyShapePositions = (jumlah, pusat) => {
    // Leaflet menetapkan _spiderfied sebelum meminta posisi. Pakai urutan yang
    // sama dengan animasinya dan abaikan anak yang sedang diseret.
    const anak = layer._spiderfied.getAllChildMarkers(null, true);
    return posisiSpiralMarker(pusat, Array.from({ length: jumlah }, (_, i) => anak[i]?.options.icon?.options || {}));
  };
  return layer;
}
