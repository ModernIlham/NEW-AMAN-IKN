import L from "leaflet";
import { buatLabelPeta } from "../gambarPeta";
import { jalurLabelJalan } from "../labelJalanPeta";

const batas = L.bounds([0, 0], [700, 300]);
const titik = (coords) => coords.map(([x, y]) => L.point(x, y));
const nama = "Jalan Uji";

test("nama berulang pada bagian jalan di layar, berorientasi terbaca dan tidak dipaksa melewati sudut tajam", () => {
  const [panjang] = jalurLabelJalan(titik([[900, 30], [400, 50], [-100, 75]]), batas, 120);
  expect(panjang.terbalik).toBe(true);
  expect(panjang.jalur).toMatch(/^M0\.0 /);
  expect(panjang.offset).toHaveLength(3);
  const siku = jalurLabelJalan(titik([[20, 40], [420, 40], [420, 250]]), batas, 120);
  expect(siku).toHaveLength(2);
  expect(siku[1].terbalik).toBe(true);
  expect(jalurLabelJalan(titik([[0, 0], [80, 0]]), batas, 120)).toEqual([]);
});

test("panah dan nama tampil mandiri sesuai zoom, bahkan jika nama tidak muat", () => {
  let zoom = 15;
  let lebar = 700;
  const map = Object.assign(new L.Evented(), {
    getZoom: () => zoom,
    getSize: () => L.point(lebar, 300),
    containerPointToLayerPoint: L.point,
    latLngToLayerPoint: ([lat, lon]) => L.point(lon, lat),
  });
  const akar = document.createElementNS("http://www.w3.org/2000/svg", "g");
  const label = buatLabelPeta(map, { renderer: { _map: map, _rootGroup: akar }, zoomMin: 15 });
  const fitur = { tipe: "garis", geometri: { type: "LineString", coordinates: [[900, 50], [-100, 50]] },
    label: { teks: nama, posisi: "ikut" }, arah: "maju", arah_zoom_min: 16 };
  label.atur([fitur]);
  const arah = () => akar.querySelector(".aman-arah-garis path").getAttribute("d");
  const tulisan = () => akar.querySelector(".aman-label-jalan textPath")?.textContent;
  expect(tulisan()).toBe(nama);
  expect(arah()).toBe("");
  zoom = 16;
  map.fire("zoomend");
  expect(tulisan()).toBe(nama);
  expect(arah().match(/M/g).length).toBeGreaterThan(2);
  label.setZoomMin(17);
  expect(tulisan()).toBeUndefined();
  expect(arah()).toMatch(/^M/);
  label.setZoomMin(15);
  lebar = 40;
  map.fire("moveend");
  expect(tulisan()).toBeUndefined();
  expect(arah()).toMatch(/^M/);
  label.lepas();
  expect(akar.children).toHaveLength(0);
});
