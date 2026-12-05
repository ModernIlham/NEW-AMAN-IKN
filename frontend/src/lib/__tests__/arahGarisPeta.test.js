import L from "leaflet";
import { buatArahPeta, jalurPanah, posisiPanahGaris } from "../arahGarisPeta";
import { lengkapiFitur } from "../gambarPeta";

const batas = L.bounds([0, 0], [500, 300]);
const titik = (coordinates) => coordinates.map((p) => L.point(...p));

test.each([
  ["panah_ruas", "M44.0 18.8L49.5 18.8L49.5 16.6L56.0 20.0L49.5 23.4L49.5 21.2L44.0 21.2Z"],
  ["panah_ramping", "M50.0 17.2L56.0 20.0L50.0 22.8M42.0 20.0L56.0 20.0"],
  ["chevron_ganda", "M44.0 16.6L49.0 20.0L44.0 23.4M51.0 16.6L56.0 20.0L51.0 23.4"],
])("%s memiliki bentuk berbeda dan mengikuti arah ruas", (bentuk, jalur) => {
  const posisi = { x: 50, y: 20, dx: 1, dy: 0 };
  expect(jalurPanah(posisi, "maju", { bentuk, ukuran: 7 })).toBe(jalur);
  expect(jalurPanah(posisi, "mundur", { bentuk, ukuran: 7 })).toContain("L44.0 20.0");
});

test("panah mengikuti urutan geometri, termasuk garis ke kiri dan arus dua arah", () => {
  const [posisi] = posisiPanahGaris(titik([[90, 28], [20, 28]]), batas);
  expect(posisi).toEqual({ x: 55, y: 28, dx: -1, dy: 0 });
  expect(jalurPanah(posisi, "maju")).toBe("M58.5 31.5L51.5 28.0L58.5 24.5");
  expect(jalurPanah(posisi, "mundur")).toBe("M51.5 24.5L58.5 28.0L51.5 31.5");
  expect(jalurPanah(posisi, "dua")).toBe("M50.5 31.5L43.5 28.0L50.5 24.5M59.5 24.5L66.5 28.0L59.5 31.5");
});

test("sebaran merata dari tepi ke tepi dan menyisakan ruang untuk label", () => {
  const jalan = titik([[0, 40], [400, 40]]);
  expect(posisiPanahGaris(jalan, batas).map(p => p.x)).toEqual([50, 150, 250, 350]);
  expect(posisiPanahGaris(jalan, batas, {
    label: [{ mulai: 120, selesai: 180 }, { mulai: 248, selesai: 252 }],
  }).map(p => p.x)).toEqual([50, 350]);
  expect(posisiPanahGaris(titik([[0, 40], [100, 40]]), batas, {
    label: [{ mulai: 35, selesai: 65 }],
  }).map(p => p.x)).toEqual([17.5]);
});

test("panah tetap terlihat di viewport walau kedua ujung jalan jauh di luar layar", () => {
  const jalan = titik([[-10000, 40], [10000, 40]]);
  const a = posisiPanahGaris(jalan, batas);
  const b = posisiPanahGaris(jalan, L.bounds([90, 0], [590, 300]));
  expect(a.length).toBeGreaterThan(3);
  expect(a.every((p) => p.x >= 0 && p.x <= 500 && p.dx === 1)).toBe(true);
  expect(a.filter((p) => p.x > 100 && p.x < 480)).toEqual(b.filter((p) => p.x > 100 && p.x < 480));
  expect(posisiPanahGaris(titik([[10, 10], [10, 10]]), batas)).toEqual([]);
});

test("panah mengikuti tikungan, tunduk pada zoom fitur, dan hilang saat dinonaktifkan", () => {
  let zoom = 13;
  const map = Object.assign(new L.Evented(), {
    getZoom: () => zoom,
    getSize: () => L.point(500, 300),
    containerPointToLayerPoint: L.point,
    latLngToLayerPoint: ([lat, lon]) => L.point(lon * (zoom >= 16 ? 2 : 1), lat),
  });
  const akar = document.createElementNS("http://www.w3.org/2000/svg", "g");
  const manager = buatArahPeta(map, { _rootGroup: akar });
  const garis = lengkapiFitur({ arah: "dua", arah_zoom_min: 14,
    geometri: { type: "LineString", coordinates: [[10, 10], [100, 10], [100, 230]] } });
  expect(posisiPanahGaris(titik(garis.geometri.coordinates), batas).some((p) => p.dx === 0 && p.dy === 1)).toBe(true);
  manager.atur([garis]);
  manager.segarkan(new Map());
  expect(akar.querySelector("path").getAttribute("d")).toBe("");
  zoom = 14;
  manager.segarkan(new Map());
  const d = akar.querySelector("path").getAttribute("d");
  expect((d.match(/M/g) || []).length).toBeGreaterThanOrEqual(2);
  zoom = 16;
  manager.segarkan(new Map());
  expect(akar.querySelector("path").getAttribute("d")).not.toBe(d);
  manager.atur([{ ...garis, arah: "mati" }]);
  expect(akar.querySelector(".aman-arah-garis")).toBeNull();
  manager.atur([garis]);
  manager.lepas();
  expect(akar.children).toHaveLength(0);
});

test("ruas berbagi renderer dengan ukuran, bentuk, warna dan outline masing-masing", () => {
  const map = {
    getZoom: () => 18, getSize: () => L.point(500, 300),
    containerPointToLayerPoint: L.point, latLngToLayerPoint: ([lat, lon]) => L.point(lon, lat),
  };
  const akar = document.createElementNS("http://www.w3.org/2000/svg", "g");
  const manager = buatArahPeta(map, { _rootGroup: akar });
  const fitur = (y, gaya_panah) => lengkapiFitur({ arah: "maju", gaya_panah,
    geometri: { type: "LineString", coordinates: [[0, y], [400, y]] } });
  manager.atur([
    fitur(20, { bentuk: "segitiga", ukuran: 14, warna: "#112233", outline_warna: "#ffaa88", outline_tebal: 2 }),
    fitur(40, { bentuk: "panah", warna: "#443322", outline_tebal: 0 }),
  ]);
  manager.segarkan(new Map());
  const [outline, isi, tangkai] = akar.querySelectorAll("path");
  expect(akar.querySelectorAll("path")).toHaveLength(3);
  expect(outline.getAttribute("stroke")).toBe("#ffaa88");
  expect(outline.getAttribute("stroke-width")).toBe("4");
  expect(isi.getAttribute("fill")).toBe("#112233");
  expect(isi.getAttribute("d")).toContain("M43.0 13.0L57.0 20.0L43.0 27.0Z");
  expect(tangkai.getAttribute("stroke")).toBe("#443322");
  expect(tangkai.getAttribute("d")).toContain("M44.0 40.0L53.5 40.0");
});
