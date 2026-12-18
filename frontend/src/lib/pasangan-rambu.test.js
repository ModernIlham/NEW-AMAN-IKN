import { describe, expect, it } from "@jest/globals";
import { konfigurasiRambu, susunMarkerRambu } from "./markerRambu";
import {
  pasanganDiTitik,
  perubahanPasangan,
  susunanBersama,
} from "./pasangan-rambu";

const KEGIATAN = "activity_id";
const KODE = "asset_code";
const LINTANG = "koordinat_latitude";
const BUJUR = "koordinat_longitude";
const MARKER = "marker_pin";
const UTARA = 0;
const TIMUR = 90;
const ATAS = 0;
const BAWAH = 1;
const rambu = (id, NUP, jenis, arahMuka) => ({
  id,
  NUP,
  [KODE]: "3180102009",
  [KEGIATAN]: "k",
  version: 3,
  [LINTANG]: "-0.9751692",
  [BUJUR]: "116.6996782",
  [MARKER]: JSON.stringify({
    v: 1,
    mode: "rambu",
    tiang: "tunggal",
    daun: [{ jenis, arahMuka, papan: "horizontal", teksPapan: id }],
  }),
});
const satu = rambu("a", "1392", "stop", UTARA);
const dua = {
  ...rambu("b", "1420", "parkir", TIMUR),
  [LINTANG]: "-0,97516920",
};

describe("susunan dua aset rambu", () => {
  const data = pasanganDiTitik(dua, [dua, satu]);
  const awal = susunanBersama(data);
  const balik = awal.rancang({ terbalik: true });
  const setelah = susunanBersama(data, balik);
  const pilihan = setelah.rancang({ susunan: "kupu" });
  const { utama, kedua } = perubahanPasangan(data, pilihan);

  it("pasangan tepat dari aset kedua saat koordinat memakai koma", () => {
    expect(awal.indeks).toBe(BAWAH);
    expect(setelah.indeks).toBe(ATAS);
    expect(setelah.rancang({ terbalik: false })).toBeNull();
  });

  it("hanya susunan yang berubah, identitas daun tetap", () => {
    expect(kedua).toMatchObject({ id: "a", version: 3 });
    expect(konfigurasiRambu(utama).susunan).toBe("kupu");
    expect(konfigurasiRambu(kedua.markerPin).susunan).toBe("kupu");
    expect(konfigurasiRambu(utama).daun).toStrictEqual(
      konfigurasiRambu(dua[MARKER]).daun
    );
    expect(konfigurasiRambu(kedua.markerPin).daun).toStrictEqual(
      konfigurasiRambu(satu[MARKER]).daun
    );
  });

  it("pratinjau sama dengan hasil di peta", () => {
    const [peta] = susunMarkerRambu([
      { ...dua, [MARKER]: utama },
      { ...satu, [MARKER]: kedua.markerPin },
    ]);

    expect(peta.rambu.daun).toStrictEqual(
      susunanBersama(data, pilihan).preview.daun
    );
    expect(peta.rambu.arahMuka).toStrictEqual([TIMUR, UTARA]);
  });

  it("versi yang sudah berubah membatalkan pasangan", () => {
    expect(
      perubahanPasangan(
        pasanganDiTitik(dua, [{ ...satu, version: 4 }]),
        pilihan
      )
    ).toBeNull();
  });

  it.each([
    [KEGIATAN, "lain"],
    ["kode_satker", "lain"],
    [KODE, "301"],
    [LINTANG, "-0.97516921"],
    [BUJUR, "116"],
    [LINTANG, ""],
    [LINTANG, "-0.9751692abc"],
    [MARKER, JSON.stringify({ ...konfigurasiRambu(dua[MARKER]), tiang: "f" })],
    [
      MARKER,
      JSON.stringify({
        ...konfigurasiRambu(dua[MARKER]),
        gayaFoto: "standar",
      }),
    ],
  ])("abaikan pasangan yang tidak sesuai %s = %s", (kolom, nilai) => {
    expect(pasanganDiTitik(satu, [{ ...dua, [kolom]: nilai }])).toBeNull();
  });

  it("tanpa pasangan, lokasi kosong, dan tiga aset tidak membentuk pasangan", () => {
    expect(pasanganDiTitik(satu, [satu])).toBeNull();
    expect(pasanganDiTitik(satu, [dua, { ...dua, id: "c" }])).toBeNull();

    const nol = { [LINTANG]: "0", [BUJUR]: "0" };

    expect(
      pasanganDiTitik({ ...satu, ...nol }, [{ ...dua, ...nol }])
    ).toBeNull();
  });

  it("tiang F dengan sisi berbeda dapat dikembalikan ke bertumpuk", () => {
    const tiangF = (aset, lengan) => ({
      ...aset,
      [MARKER]: JSON.stringify({
        ...konfigurasiRambu(aset[MARKER]),
        tiang: "f",
        lengan,
      }),
    });
    const dataF = pasanganDiTitik(tiangF(satu, "kiri"), [tiangF(dua, "kanan")]);
    const awalF = susunanBersama(dataF);

    expect(awalF.susunan).toBe("kupu");

    const ubah = perubahanPasangan(
      dataF,
      awalF.rancang({ susunan: "standar" })
    );

    expect(ubah.utama).toBeNull();
    expect(konfigurasiRambu(ubah.kedua.markerPin)).toMatchObject({
      lengan: "kiri",
      susunan: "standar",
    });
  });
});
