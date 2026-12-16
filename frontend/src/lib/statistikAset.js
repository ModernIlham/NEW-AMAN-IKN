import { Decimal } from "decimal.js";
import { formatNilaiAset } from "./grafik-aset";
import { hargaEksak } from "./hargaEksak";

// Gunakan parser harga yang sama dengan filter snapshot. Nilai lama seperti
// "100abc" ditolak utuh, sama dengan ekspresi_harga pada agregasi server.
const NOL = 0;
const SATU_ASET = 1;
export const angkaAman = (v) => {
  if (hargaEksak(v).sign === NOL) {
    return NOL;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : NOL;
};

// Snapshot kecil dan scan IndexedDB memakai akumulator yang sama. Lanjutkan
// dari subtotal desimal agar batas batch tidak ikut menentukan pembulatan.
export const buatStatistikAset = () => {
  const jumlah = { activeCount: NOL, maintenanceCount: NOL, totalAssets: NOL };
  // Presisi khusus total aset tanpa mengubah konfigurasi global.
  const Rupiah = Decimal.clone({
    maxE: 6144,
    minE: -6176,
    precision: 34,
    rounding: Decimal.ROUND_HALF_EVEN,
  });
  let nilai = new Rupiah(NOL);
  const tambah = (rows) => {
    const daftar = Array.isArray(rows) ? rows : [];
    for (const row of daftar) {
      jumlah.totalAssets += SATU_ASET;
      const { digits, exponent, sign } = hargaEksak(row?.purchase_price);
      if (sign !== NOL) {
        nilai = nilai.plus(`${sign < NOL ? "-" : ""}${digits}e${exponent}`);
      }
      // Status mengikuti pencocokan persis $eq pada server.
      if (row?.status === "Aktif") {
        jumlah.activeCount += SATU_ASET;
      } else if (row?.status === "Maintenance") {
        jumlah.maintenanceCount += SATU_ASET;
      }
    }
  };
  return {
    tambah,
    kartu: () => ({
      ...jumlah,
      totalValue: nilai.isFinite()
        ? formatNilaiAset(nilai.toString())
        : "Melebihi batas nilai",
    }),
    angka: () => ({ ...jumlah, totalValue: nilai.toNumber() }),
  };
};

export const hitungStatistikBaris = (rows) => {
  const statistik = buatStatistikAset();
  statistik.tambah(rows);
  return statistik.angka();
};

export const statistikUntukKartu = (rows) => {
  const statistik = buatStatistikAset();
  statistik.tambah(rows);
  return statistik.kartu();
};
