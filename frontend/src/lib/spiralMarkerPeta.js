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

function* titikMelingkar() {
  // Sudut awal bergeser tiap putaran agar celah antarikon tidak membentuk
  // satu lajur yang memanjang. Putaran berikutnya tetap dekat pusat.
  for (let radius = 16, putaran = 0; ; radius += 8, putaran++) {
    const sampel = Math.ceil(2 * Math.PI * radius / 8);
    const awal = putaran * 2.4;
    for (let i = 0; i < sampel; i++) {
      const sudut = awal + 2 * Math.PI * i / sampel;
      yield [radius * Math.cos(sudut), radius * Math.sin(sudut)];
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
  const ukuranIkon = ikon.map(({ iconSize, iconAnchor }, index) => {
    const ukuran = L.point(iconSize || [25, 41]);
    return {
      index,
      lebar: ukuran.x + JARAK * 2,
      tinggi: ukuran.y + JARAK * 2,
      jangkar: L.point(iconAnchor || [ukuran.x / 2, ukuran.y]),
    };
  });
  const hasil = [];
  const banyak = ikon.length >= 16;
  // Pada cluster besar, tempatkan ikon lebar/tinggi dulu. Ikon kecil
  // mengisi lagi mulai dari pusat, termasuk celah yang tersisa.
  if (banyak) ukuranIkon.sort((a, b) => b.lebar * b.tinggi - a.lebar * a.tinggi);
  const sumber = titikMelingkar();
  const kandidat = [];
  const awalUkuran = new Map();
  let sudut = 0;

  for (const { index, lebar, tinggi, jangkar } of ukuranIkon) {
    const ukuran = `${lebar},${tinggi}`;
    let nomor = awalUkuran.get(ukuran) || 0;
    let kotak;
    if (ikon.length === 2) {
      kotak = { kiri: index === 0 ? -16 - lebar : 16, atas: -tinggi / 2, lebar, tinggi };
    } else {
      do {
        let x, y;
        if (banyak) {
          if (nomor === kandidat.length) kandidat.push(sumber.next().value);
          [x, y] = kandidat[nomor++];
        } else {
          const radius = 20 + 6 * sudut;
          x = radius * Math.cos(sudut);
          y = radius * Math.sin(sudut);
          sudut += 4 / radius;
        }
        kotak = { kiri: Math.round(x - lebar / 2), atas: Math.round(y - tinggi / 2), lebar, tinggi };
      } while (!tersedia(kotak));
    }
    simpan(kotak);
    awalUkuran.set(ukuran, nomor);
    hasil[index] = L.point(Math.round(pusat.x + kotak.kiri + JARAK + jangkar.x),
      Math.round(pusat.y + kotak.atas + JARAK + jangkar.y));
  }
  return hasil;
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
