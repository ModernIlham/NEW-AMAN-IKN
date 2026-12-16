import { hargaEksak } from "./hargaEksak";

const BATAS_KATEGORI = 8;
const BATAS_DIGIT = 34;
const AWAL = 0;
const KOSONG = 0;
const jumlah = (baris) => baris.reduce((n, item) => n + item.count, KOSONG);

// API mengirim 15 kategori teratas. Hitung sisa dari seluruh kegiatan,
// termasuk kategori yang tidak pernah dikirim ke peramban.
export const kelompokKategori = (kategori, total) => {
  const baris = kategori ?? [];
  const utama = baris.slice(AWAL, BATAS_KATEGORI);
  const distribusi = [...utama];
  const sisa = (total ?? jumlah(baris)) - jumlah(utama);
  if (sisa > KOSONG) {
    distribusi.push({ name: "Di luar 8 besar", count: sisa });
  }
  return { utama, distribusi };
};

// Tampilkan teks Decimal128 tanpa melewati Number. Hindari deretan ribuan
// nol pada nilai ekstrem yang direpresentasikan dengan notasi ilmiah.
export const formatNilaiAset = (nilai) => {
  const { digits, exponent, sign } = hargaEksak(nilai);
  const posisi = digits.length + exponent;
  if (Math.abs(posisi) > BATAS_DIGIT) {
    return String(nilai);
  }
  const utuh =
    posisi > AWAL ? digits.padEnd(posisi, "0").slice(AWAL, posisi) : "0";
  const pecahan =
    posisi < AWAL ? "0".repeat(-posisi) + digits : digits.slice(posisi);
  const teks = BigInt(utuh).toLocaleString("id-ID");
  return (sign < KOSONG ? "-" : "") + teks + (pecahan ? `,${pecahan}` : "");
};
