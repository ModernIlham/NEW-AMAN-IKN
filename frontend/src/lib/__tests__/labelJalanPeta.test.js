import L from "leaflet";
import { buatLabelPeta } from "../gambarPeta";
import { bagianLabelJalan, jalurLabelJalan } from "../labelJalanPeta";

const batas = L.bounds([0, 0], [700, 300]);
const titik = (coords) => coords.map(([x, y]) => L.point(x, y));
const nama = "Jalan Uji";
const baca = (teks) => teks.replace(/\s+/g, " ");
const labelJalan = (arah, terbalik) => baca(bagianLabelJalan(nama, arah, terbalik).join(""));

test("panah satu arah mengikuti urutan koordinat meski jalur baca dibalik", () => {
  expect(labelJalan("maju", false)).toBe("Jalan Uji →");
  expect(labelJalan("maju", true)).toBe("← Jalan Uji");
  expect(labelJalan("mundur", true)).toBe("Jalan Uji →");
  expect(labelJalan("dua", true)).toBe("← Jalan Uji →");
  expect(labelJalan("mati", true)).toBe(nama);
});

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

test("panah bergabung dengan nama jika muat, mengikuti zoom masing-masing dan kembali ke ruas jika nama terlalu panjang", () => {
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
  expect(baca(tulisan())).toBe("← Jalan Uji");
  expect(arah()).toBe("");
  lebar = 40;
  map.fire("moveend");
  expect(tulisan()).toBeUndefined();
  expect(arah()).toMatch(/^M/);
  label.lepas();
  expect(akar.children).toHaveLength(0);
});
