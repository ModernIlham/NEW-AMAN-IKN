import L from "leaflet";
import { buatArahPeta, jalurPanah, posisiPanahGaris } from "../arahGarisPeta";
import { lengkapiFitur } from "../gambarPeta";

const batas = L.bounds([0, 0], [500, 300]);
const titik = (coordinates) => coordinates.map((p) => L.point(...p));

test("panah mengikuti urutan geometri, termasuk garis ke kiri dan arus dua arah", () => {
  const [posisi] = posisiPanahGaris(titik([[90, 28], [20, 28]]), batas);
  expect(posisi).toEqual({ x: 55, y: 28, dx: -1, dy: 0 });
  expect(jalurPanah(posisi, "maju")).toBe("M59.0 32.0L51.0 28.0L59.0 24.0");
  expect(jalurPanah(posisi, "mundur")).toBe("M51.0 24.0L59.0 28.0L51.0 32.0");
  expect(jalurPanah(posisi, "dua")).toBe("M59.0 38.0L51.0 34.0L59.0 30.0M51.0 18.0L59.0 22.0L51.0 26.0");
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
  manager.segarkan(new Set());
  expect(akar.querySelector("path").getAttribute("d")).toBe("");
  zoom = 14;
  manager.segarkan(new Set());
  const d = akar.querySelector("path").getAttribute("d");
  expect((d.match(/M/g) || []).length).toBeGreaterThanOrEqual(2);
  zoom = 16;
  manager.segarkan(new Set());
  expect(akar.querySelector("path").getAttribute("d")).not.toBe(d);
  manager.atur([{ ...garis, arah: "mati" }]);
  expect(akar.querySelector(".aman-arah-garis")).toBeNull();
  manager.atur([garis]);
  manager.lepas();
  expect(akar.children).toHaveLength(0);
});
