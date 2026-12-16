import { describe, expect, it } from "@jest/globals";
import { formatNilaiAset, kelompokKategori } from "./grafik-aset";

describe("kelompok kategori", () => {
  it("penyebut diagram mencakup kategori di luar batas API", () => {
    const batasApi = 15;
    const total = 50;
    const kategori = Array.from({ length: batasApi }, (_, index) => ({
      name: String(index),
      count: 2,
    }));
    const { utama, distribusi } = kelompokKategori(kategori, total);
    const batasDiagram = 8;
    const terakhir = distribusi[batasDiagram];

    expect(utama).toHaveLength(batasDiagram);
    expect(terakhir).toStrictEqual({ name: "Di luar 8 besar", count: 34 });
    expect(kategori).toHaveLength(batasApi);
  });

  it("kategori tunggal tidak menambah irisan nol", () => {
    const kategori = [{ name: "Meja", count: 4 }];

    expect(kelompokKategori(kategori).distribusi).toStrictEqual(kategori);
  });

  it("kegiatan kosong tanpa irisan", () => {
    expect(kelompokKategori().distribusi).toStrictEqual([]);
  });
});

describe("nilai eksak", () => {
  it.each([
    ["18014398509481996.03", "18.014.398.509.481.996,03"],
    ["-1.2e-2", "-0,012"],
    ["1234e3", "1.234.000"],
    ["1e6144", "1e6144"],
    ["0", "0"],
  ])("nilai %s tetap eksak", (nilai, teks) => {
    expect(formatNilaiAset(nilai)).toBe(teks);
  });
});
