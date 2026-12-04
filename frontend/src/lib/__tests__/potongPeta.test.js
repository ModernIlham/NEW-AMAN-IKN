import { fiturSetelahPotong } from "../editorPeta";

const ring = [[0, 0], [0, 6], [6, 6], [6, 0], [0, 0]];
const lubang = [[2, 2], [2, 4], [4, 4], [4, 2], [2, 2]];
const area = { id: "taman", tipe: "area", geometri: { type: "Polygon", coordinates: [ring] },
  gaya: { warna: "#33aa55" }, label: { teks: "Taman" } };

test("hasil potong area mempertahankan lubang dan membentuk objek terpisah jika terbelah", () => {
  const bagianLain = [[[7, 0], [7, 6], [9, 6], [9, 0], [7, 0]]];
  const hasil = fiturSetelahPotong(area, { type: "Feature", geometry: {
    type: "MultiPolygon", coordinates: [[ring, lubang], bagianLain],
  } }, () => "potongan");

  expect(hasil).toEqual([
    { ...area, geometri: { type: "Polygon", coordinates: [ring, lubang] } },
    { ...area, id: "potongan", geometri: { type: "Polygon", coordinates: bagianLain } },
  ]);
});

test("hasil potong garis tetap searah dengan ruas asal dan menyimpan label serta zoom panah", () => {
  const garis = { id: "jalan", tipe: "garis", arah: "maju", arah_zoom_min: 17,
    gaya: { warna: "#124456" }, label: { teks: "Jalan" },
    geometri: { type: "LineString", coordinates: [[9, 2], [0, 2]] } };
  const kiri = [[4, 2], [0, 2]];
  const kanan = [[9, 2], [6, 2]];
  const bagianDalam = [[6, 2], [4, 2]];
  const batas = [[4.00000001, 1], [5.99999999, 1], [5.99999999, 3], [4.00000001, 3]];
  const hasil = fiturSetelahPotong(garis, { type: "FeatureCollection", features: [kanan, bagianDalam, kiri].map((coordinates) => ({
    type: "Feature", geometry: { type: "LineString", coordinates },
  })) }, () => "potongan", batas);

  expect(hasil).toEqual([
    { ...garis, geometri: { type: "LineString", coordinates: kanan } },
    { ...garis, id: "potongan", geometri: { type: "LineString", coordinates: kiri } },
  ]);
});

test("area yang habis dipotong dibuang dan hasil di luar format simpan ditolak", () => {
  expect(fiturSetelahPotong(area, { type: "FeatureCollection", features: [] }, jest.fn())).toEqual([]);
  expect(fiturSetelahPotong(area, { type: "Feature", geometry: { type: "Point", coordinates: [2, 2] } }, jest.fn())).toBeNull();
  expect(fiturSetelahPotong(area, { type: "Feature", geometry: {
    type: "Polygon", coordinates: [ring, ...Array(20).fill(lubang)],
  } }, jest.fn())).toBeNull();
});
