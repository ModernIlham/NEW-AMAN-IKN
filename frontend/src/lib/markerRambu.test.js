import {
  aturZoomArahRambu, bacaMarkerRambu, BENTUK_RAMBU, kodeRambuTidakBersuar, labelArahMukaRambu, opsiMarkerRambu, papanRambuAset, perubahanTukarDaunRambu, RAMBU_BAWAAN,
  susunMarkerRambu, TIANG_RAMBU,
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

test("hanya menggabungkan koordinat identik dan jenis tiang sama", () => {
  const a = aset("a", "12", desain("f", "jurusan"));
  const b = aset("b", "2", desain("f", "parkir"), { koordinat_latitude: "-1,2350" });
  const c = aset("c", "3", "", { koordinat_latitude: "-1.2350001" });
  const d = aset("d", "4", desain("gawang", "stop"));
  const lain = aset("lain", "5", "", { asset_code: "3180101001" });
  const hasil = susunMarkerRambu([a, c, lain, b, d]);
  const { rambu } = hasil.find(g => g.rambu?.anggota.length === 2);
  expect(hasil).toHaveLength(4);
  expect(rambu.anggota.map(row => row.id)).toEqual(["b", "a"]);
  expect(rambu.daun.map(daun => daun.jenis)).toEqual(["parkir", "jurusan"]);
  const gawang = hasil.find(g => g.row.id === "d").rambu;
  expect(gawang.key).not.toBe(rambu.key);
  expect(gawang.posisiSejajar).not.toBe(rambu.posisiSejajar);
  expect(hasil.find(g => g.row === lain).rambu).toBeUndefined();
});

test("identitas marker tetap saat satu aset dua daun bertambah menjadi tiga", () => {
  const a = aset("a", "1", desain("f", "jurusan", { daun: [{ jenis: "jurusan" }, { jenis: "stop" }] }));
  const b = aset("b", "2", desain("f", "bahaya"));
  const awal = susunMarkerRambu([a])[0].rambu;
  const gabungan = susunMarkerRambu([b, a])[0].rambu;
  expect(awal.key).toBe(gabungan.key);
  expect(gabungan.anggota.map(row => row.id)).toEqual(["a", "b"]);
  expect(gabungan).toMatchObject({ jumlahDaun: 3, konfigurasi: { tiang: "f" } });
  expect(gabungan.daun).toHaveLength(2);
  expect(opsiMarkerRambu(awal).html).not.toContain('data-marker-badge="daun"');
  expect(opsiMarkerRambu(gabungan).html).toContain('data-marker-badge="daun"');
});

test.each(["standar", "kupu"])("tukar daun dua aset pada satu tiang %s tanpa memindahkan data antar-aset", susunan => {
  const a = aset("a", "1", desain("f", "jurusan", { susunan, daun: [{ jenis: "jurusan", arahMuka: 90 }] }));
  const b = aset("b", "2", desain("f", "stop"));
  const awal = susunMarkerRambu([a, b])[0].rambu;
  const perubahan = perubahanTukarDaunRambu(awal);
  expect(perubahan.row).toBe(a);
  const tersimpan = { ...a, marker_pin: perubahan.markerPin };
  expect(bacaMarkerRambu(tersimpan.marker_pin).daun).toEqual(bacaMarkerRambu(a.marker_pin).daun);
  expect(JSON.parse(tersimpan.marker_pin)).toHaveProperty("pasanganTerbalik", b.id);
  const akhir = susunMarkerRambu([b, tersimpan])[0].rambu;
  expect(akhir.key).toBe(awal.key);
  expect(akhir.anggota).toEqual([tersimpan, b]);
  expect(akhir.daun.map(d => d.jenis)).toEqual(["stop", "jurusan"]);
  expect(akhir.arahMuka).toEqual([null, 90]);
  expect(JSON.parse(perubahanTukarDaunRambu(akhir).markerPin)).not.toHaveProperty("pasanganTerbalik");
  const asetLain = { ...b, id: "berbeda" };
  expect(susunMarkerRambu([tersimpan, asetLain])[0].rambu.daun.map(d => d.jenis)).toEqual(["jurusan", "stop"]);
});

test("gantry menggambar seluruh daun dan foto standar tidak digabung ke marker khusus", () => {
  const ramp = { daun: Array.from({ length: 5 }, () => ({ jenis: "stop" })) };
  const a = aset("a", "1", desain("gawang", "stop", ramp));
  const b = aset("b", "2", desain("gawang", "parkir"));
  const c = aset("c", "3", desain("gawang", "parkir", { gayaFoto: "standar" }));
  const hasil = susunMarkerRambu([a, b, c], { hanyaKhusus: true });
  expect(hasil.find(g => g.row === c).rambu).toBeUndefined();
  const gantry = hasil.find(g => g.rambu).rambu;
  expect(gantry.daun).toHaveLength(6);
  expect(opsiMarkerRambu(gantry).html.match(/data-rambu-daun/g)).toHaveLength(6);
  expect(opsiMarkerRambu(susunMarkerRambu([a])[0].rambu).html).not.toContain('data-marker-badge="daun"');
});

test("kompas mengikuti semua daun dan titik peta tetap di pusat kompas", () => {
  const a = aset("a", "1", desain("f", "stop", { daun: [{ jenis: "stop", arahMuka: 0 }, { jenis: "parkir" }] }));
  const buat = arahMuka => aset("b", "2", desain("f", "jurusan", { daun: [{ jenis: "jurusan", arahMuka }] }));
  const { rambu } = susunMarkerRambu([a, buat(90)])[0];
  const ikon = opsiMarkerRambu(rambu);
  expect(rambu.daun).toHaveLength(2);
  expect(ikon.html).toContain('data-arah-muka="0" transform="rotate(0 16 16)"');
  expect(ikon.html).toContain('data-arah-muka="90" transform="rotate(90 16 16)"');
  expect(ikon.html).toContain("Sebagian arah belum dicatat.");
  expect(ikon.iconSize[1] - ikon.iconAnchor[1]).toBe(16);
  expect(labelArahMukaRambu(a)).toEqual(["Daun 1 · 0° Utara", "Daun 2 · belum dicatat"]);
  const berubah = susunMarkerRambu([a, buat(359)])[0].rambu;
  expect(berubah.key).toBe(rambu.key);
  expect(berubah.iconKey).not.toBe(rambu.iconKey);
  const tampilan = document.createElement("div");
  tampilan.innerHTML = opsiMarkerRambu(berubah).html;
  const arah = tampilan.querySelector("[data-rambu-arah-muka]");
  expect(arah.querySelector("text")).toBeNull();
  expect(arah.querySelector('[data-arah-muka="359"]')).not.toBeNull();
  expect(arah.querySelector('[data-arah-muka="0"]')).not.toBeNull();
  expect(opsiMarkerRambu(susunMarkerRambu([buat()])[0].rambu).html).not.toContain("data-rambu-arah-muka");
});

test("tiang kupu-kupu lama menjadi tiang tunggal dengan susunan dua sisi", () => {
  expect(bacaMarkerRambu(desain("kupu", "stop"))).toMatchObject({ tiang: "tunggal", susunan: "kupu" });
  expect(TIANG_RAMBU.kupu).toBeUndefined();
});

test("pusat kompas tetap di koordinat yang sama saat dua jenis tiang ditampilkan berdampingan", () => {
  const daun = [{ jenis: "stop", arahMuka: 90 }];
  const rows = [aset("a", "1", desain("f", "stop", { daun })),
    aset("b", "2", desain("gawang", "stop", { daun }))];
  for (const { rambu } of susunMarkerRambu(rows)) {
    const ikon = opsiMarkerRambu(rambu, { badge: 1, offset: rambu.posisiSejajar });
    const wadah = document.createElement("div");
    wadah.innerHTML = ikon.html;
    const simbol = wadah.querySelector("[data-rambu-arah-muka]");
    const lingkaran = simbol.querySelector("circle");
    expect(parseFloat(simbol.style.left) + Number(lingkaran.getAttribute("cx"))).toBe(ikon.iconAnchor[0]);
    expect(parseFloat(simbol.style.top) + Number(lingkaran.getAttribute("cy"))).toBe(ikon.iconAnchor[1]);
  }
});

test.each([1, 10])("ujung taju tetap pada koordinat dengan atau tanpa arah pada gawang %i daun", jumlahDaun => {
  const konfigurasi = { ...RAMBU_BAWAAN, tiang: "gawang", penyangga: 4 };
  const wadah = document.createElement("div");
  const buat = arahMuka => opsiMarkerRambu({
    konfigurasi, jumlahDaun, daun: Array.from({ length: jumlahDaun }, () => ({ bentuk: "kotak", arahMuka })),
  }, { badge: 1, offset: 44 });
  const ikon = buat(0);
  expect(buat(null).iconAnchor).toEqual(ikon.iconAnchor);
  wadah.innerHTML = ikon.html;
  const svg = wadah.querySelector("[data-rambu-gambar]");
  const [kiri, , lebar, tinggi] = svg.getAttribute("viewBox").split(" ").map(Number);
  const [x, y] = svg.querySelector("[data-rambu-taju]").getAttribute("d").match(/^M([\d.-]+) ([\d.-]+)/).slice(1).map(Number);
  const skala = Number(svg.getAttribute("height")) / tinggi;
  expect((x - kiri) * skala + (lebar - lebar * skala) / 2).toBeCloseTo(ikon.iconAnchor[0]);
  expect(y * skala + 20).toBeCloseTo(ikon.iconAnchor[1]);
});

test("lingkaran dan panah tampil dari zoom 19 hingga zoom maksimum", () => {
  const wadah = document.createElement("div");
  for (const [zoom, tersembunyi] of [[18, true], [19, false], [20, false], [21, false], [22, false], [19, false], [18, true]]) {
    aturZoomArahRambu(wadah, zoom);
    expect(wadah.classList.contains("peta-sembunyikan-arah-rambu")).toBe(tersembunyi);
  }
});

test("panah yang terhalang memanjang hingga melewati daun dan taju tetap di depan", () => {
  const konfigurasi = { ...RAMBU_BAWAAN, tiang: "gawang", penyangga: 3 };
  const wadah = document.createElement("div");
  const daun = [{ bentuk: "wajik", arahMuka: 0 }, { bentuk: "kotak", arahMuka: 180 }];
  wadah.innerHTML = opsiMarkerRambu({ konfigurasi, daun, jumlahDaun: daun.length }, { badge: 1 }).html;

  const simbol = wadah.querySelector("[data-rambu-arah-muka]");
  const gambar = wadah.querySelector("[data-rambu-gambar]");
  expect(simbol.nextElementSibling).toHaveAttribute("data-rambu-lencana");
  expect(simbol.querySelector("circle")).toHaveAttribute("stroke-dasharray", "3 3");
  expect(simbol.style.overflow).toBe("visible");
  expect(gambar.querySelector("[data-rambu-taju]")).not.toBeNull();
  const ujung = arah => Number(simbol.querySelector(`[data-arah-muka="${arah}"] path`)
    .getAttribute("d").match(/L16 (-?\d+)/)[1]);
  expect(parseFloat(simbol.style.top) + ujung(0)).toBeLessThan(0);
  expect(ujung(180)).toBe(-11);
});

const modelTiang = [
  ["tunggal bertumpuk", { tiang: "tunggal" }],
  ...["tunggal", "f"].flatMap(tiang => ["kiri", "kanan"].map(lengan =>
    [`${tiang} kupu-kupu ${lengan}`, { tiang, susunan: "kupu", lengan }])),
  ...["kiri", "kanan"].map(lengan => [`F bertumpuk ${lengan}`, { tiang: "f", lengan }]),
  ...[2, 3, 4].map(penyangga => [`gawang ${penyangga} penyangga`, { tiang: "gawang", penyangga }]),
];

test.each(modelTiang)("arah marker pada %s untuk satu daun, dua daun, dan foto standar", (_, konfigurasi) => {
  const wadah = document.createElement("div");
  const kasus = [[0], [180], [null], [0, 180], [45, 225], [90, 270], [135, 315],
    [359, 0], [90, 90], [null, 270], [0, null], [null, null]];
  for (const nilai of kasus) {
    const daun = nilai.map((arahMuka, i) => ({
      jenis: i ? "jurusan" : "bahaya", papan: i ? "horizontal" : "vertikal", arahMuka,
    }));
    const value = desain(konfigurasi.tiang, "", { ...konfigurasi, daun });
    const [kelompok] = susunMarkerRambu([aset("a", "1", value)], { hanyaKhusus: true });
    const ikon = opsiMarkerRambu(kelompok.rambu, { badge: nilai.length === 2 ? 1 : 0 });
    wadah.innerHTML = ikon.html;
    const gambar = wadah.querySelector("[data-rambu-gambar]");
    expect(gambar.querySelectorAll("[data-rambu-daun]")).toHaveLength(nilai.length);
    expect(gambar.querySelector("[data-rambu-taju]")).not.toBeNull();

    const arahUnik = [...new Set(nilai.filter(arah => arah != null))].sort((a, b) => a - b);
    const lingkaran = wadah.querySelector("[data-rambu-arah-muka]");
    if (!arahUnik.length) {
      expect(lingkaran).toBeNull();
      continue;
    }
    expect(parseFloat(lingkaran.style.left) + 16).toBe(ikon.iconAnchor[0]);
    expect(parseFloat(lingkaran.style.top) + 16).toBe(ikon.iconAnchor[1]);
    const panah = [...lingkaran.querySelectorAll("[data-arah-muka]")];
    expect(panah.map(el => Number(el.dataset.arahMuka))).toEqual(arahUnik);
    panah.forEach((el, i) => expect(el).toHaveAttribute("transform", `rotate(${arahUnik[i]} 16 16)`));
    const utara = lingkaran.querySelector('[data-arah-muka="0"] path');
    if (utara) {
      const ujung = Number(utara.getAttribute("d").match(/L16 (-?\d+)/)[1]);
      expect(parseFloat(lingkaran.style.top) + ujung).toBeLessThan(0);
    }
  }
  const standar = aset("b", "2", desain(konfigurasi.tiang, "stop", {
    ...konfigurasi, gayaFoto: "standar", daun: [{ jenis: "stop", arahMuka: 180 }],
  }));
  expect(susunMarkerRambu([standar], { hanyaKhusus: true })).toEqual([{ row: standar }]);
});

test.each(["tunggal", "f", "gawang"])("layout %s menyediakan ruang sesuai papan pada setiap daun", tiang => {
  const konfigurasi = { ...RAMBU_BAWAAN, tiang };
  for (const papan1 of ["", "horizontal", "vertikal"]) {
    for (const papan2 of ["", "horizontal", "vertikal"]) {
      const daun = [{ bentuk: "kotak", papan: papan1 }, { bentuk: "wajik", papan: papan2 }];
      const icon = opsiMarkerRambu({ konfigurasi, daun, jumlahDaun: 2 }, { hasPhoto: true, badge: 2 });
      expect(icon.html.match(/data-rambu-papan/g) || []).toHaveLength(Number(!!papan1) + Number(!!papan2));
      expect(icon.html).not.toContain('data-marker-badge="photo"');
      expect(icon.html).toContain('data-marker-badge="comment"');
      const y = [...icon.html.matchAll(/translate\(\d+ (\d+)\)/g)].map(m => Number(m[1]));
      if (tiang !== "gawang") expect(y[1] - y[0]).toBeGreaterThan(papan1 ? 37 : 22);
    }
  }
});

test("tiang tunggal kupu-kupu merapatkan daun dan berhenti di tengah masing-masing daun", () => {
  const daun = [{ bentuk: "kotak", outline: false }, { bentuk: "mendatar", outlineLuar: true, papan: "horizontal" }];
  const buat = (tiang, lengan, bentuk = daun) => opsiMarkerRambu({
    konfigurasi: { ...RAMBU_BAWAAN, tiang, susunan: "kupu", lengan }, daun: bentuk, jumlahDaun: bentuk.length,
  }).html;
  const kanan = buat("tunggal", "kanan");
  expect(kanan).toContain('translate(53.5 17)');
  expect(kanan).toContain('translate(24 17)');
  expect(kanan).toContain("M42 17V50M53.5 17H24");
  expect(buat("tunggal", "kiri")).toContain("M42 17V50M30.5 17H60");
  expect(buat("tunggal", "kanan", daun.slice(0, 1))).toContain('d="M42 17V39"');
  expect(buat("f", "kanan")).toContain("M7 15H77M7 22H77");
});

test.each(Object.keys(BENTUK_RAMBU))("bentuk %s memakai gambar galeri dan bingkai", bentuk => {
  const gambar = "data:image/png;base64,aGVsbG8=";
  const image = opsiMarkerRambu({
    konfigurasi: RAMBU_BAWAAN, daun: [{ bentuk, gambar }], jumlahDaun: 1,
  }).html;
  expect(image).toContain(`data-rambu-daun="${bentuk}"`);
  expect(image).toContain(`href="${gambar}"`);
  expect(image).toContain("clipPath");
});

test("tulisan dan jenis huruf tersimpan di detail tanpa masuk ke HTML marker", () => {
  const row = aset("a", "1", desain("f", "bahaya", {
    daun: [{ bentuk: "wajik", papan: "horizontal", teksPapan: "KECUALI PETUGAS", hurufPapan: "tebal" }],
  }));
  expect(papanRambuAset(row)).toEqual([expect.objectContaining({ teksPapan: "KECUALI PETUGAS", hurufPapan: "tebal" })]);
  expect(opsiMarkerRambu(susunMarkerRambu([row])[0].rambu).html).not.toContain("KECUALI PETUGAS");
});
