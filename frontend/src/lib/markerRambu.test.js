import {
  bacaMarkerRambu, kodeRambuTidakBersuar, opsiMarkerRambu, RAMBU_BAWAAN, susunMarkerRambu, TIANG_RAMBU,
} from "./markerRambu";

const desain = (tiang, jenis, tambahan = {}) => JSON.stringify({
  ...RAMBU_BAWAAN, tiang, daun: [{ jenis, papan: "" }], ...tambahan,
});
const aset = (id, NUP, marker_pin, extra) => ({
  id, asset_code: "3180102001", NUP, koordinat_latitude: "-1.235", koordinat_longitude: "116.8",
  marker_pin, ...extra,
});

test.each(["3180102", "3180102004", "3.18.01.02.004", "318-01-02-004"])("mengenali kodefikasi %s", kode => {
  expect(kodeRambuTidakBersuar(kode)).toBe(true);
});

test.each(["3180101", "3180101002", "31801021", "3180102000X"])("membatasi marker rambu pada subkelompoknya (%s)", kode => {
  expect(kodeRambuTidakBersuar(kode)).toBe(false);
});

test("membuat satu marker untuk dua NUP pada koordinat sama, tanpa membulatkan titik terdekat", () => {
  const a = aset("a", "12", desain("f", "jurusan"));
  const b = aset("b", "2", desain("f", "parkir"), { koordinat_latitude: "-1,2350" });
  const c = aset("c", "3", "", { koordinat_latitude: "-1.2350001" });
  const lain = aset("lain", "4", "", { asset_code: "3180101001" });
  const hasil = susunMarkerRambu([a, c, lain, b]);
  const { rambu } = hasil.find(g => g.rambu?.anggota.length === 2);
  expect(hasil).toHaveLength(3);
  expect(rambu.anggota.map(row => row.id)).toEqual(["b", "a"]);
  expect(rambu.daun.map(d => d.jenis)).toEqual(["parkir", "jurusan"]);
  const ikon = opsiMarkerRambu(rambu);
  expect(ikon.html).toContain('data-rambu-tiang="f"');
  expect(ikon.html).toContain('data-rambu-daun="parkir"');
  expect(ikon.html).toContain('data-rambu-daun="jurusan"');
  expect(hasil.find(g => g.row === lain).rambu).toBeUndefined();
});

test("kelebihan daun dan jenis berbeda ditandai tanpa menghapus anggota", () => {
  const hasil = susunMarkerRambu([
    aset("a", "1", desain("gawang", "jurusan", { daun: [{ jenis: "jurusan" }, { jenis: "stop" }] })),
    aset("b", "2", desain("kupu", "bahaya")),
    aset("c", "3", ""),
  ]);
  expect(hasil).toHaveLength(1);
  expect(hasil[0].rambu).toMatchObject({ konfigurasi: null, konflik: true, jumlahDaun: 4 });
  expect(hasil[0].rambu.anggota).toHaveLength(3);
  expect(hasil[0].rambu.daun).toHaveLength(2);
});

test("setiap bentuk tiang menghasilkan rangka sendiri dan tetap menempatkan daun dan papan tambahan", () => {
  const rangka = Object.keys(TIANG_RAMBU).map(tiang => {
    const konfigurasi = bacaMarkerRambu(desain(tiang, "parkir", {
      daun: [{ jenis: "parkir", papan: "horizontal" }, { jenis: "prioritas", papan: "vertikal" }],
    }));
    const html = opsiMarkerRambu({ konfigurasi, daun: konfigurasi.daun, jumlahDaun: 2 }).html;
    expect(html).toContain(`data-rambu-tiang="${tiang}"`);
    expect(html).toContain('data-rambu-daun="prioritas"');
    expect(html).toContain('y="11" width="20" height="5"');
    const pertama = html.match(/<path d="([^"]+)"/)[1];
    return pertama;
  });
  expect(new Set(rangka).size).toBe(4);
});
