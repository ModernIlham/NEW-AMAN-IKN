import { useCallback, useRef, useState } from "react";

const BATAS_LANGKAH = 24;
const BATAS_KARAKTER = 6 * 1024 * 1024;

export function useRiwayatPeta(ambil, pulihkan) {
  const operasi = useRef({ ambil, pulihkan });
  operasi.current = { ambil, pulihkan };
  const riwayat = useRef({ langkah: [], indeks: -1, awal: null, grup: null, waktu: 0 });
  const [status, setStatus] = useState({ bisaMundur: false, bisaMaju: false, berubah: false });

  const perbarui = useCallback(() => {
    const { langkah, indeks, awal } = riwayat.current;
    setStatus({ bisaMundur: indeks > 0, bisaMaju: indeks < langkah.length - 1,
      berubah: indeks >= 0 && langkah[indeks] !== awal });
  }, []);

  const mulai = useCallback(() => {
    const awal = JSON.stringify(operasi.current.ambil());
    riwayat.current = { langkah: [awal], indeks: 0, awal, grup: null, waktu: 0 };
    perbarui();
  }, [perbarui]);

  const catat = useCallback((grup = null) => {
    const r = riwayat.current;
    if (r.indeks < 0) return;
    const isi = JSON.stringify(operasi.current.ambil());
    if (r.langkah[r.indeks] === isi) return;
    const waktu = Date.now();
    const gabung = grup !== null && grup === r.grup && waktu - r.waktu < 450 && r.indeks > 0;
    r.langkah.splice(r.indeks + (gabung ? 0 : 1), Infinity, isi);
    let panjang = r.langkah.reduce((jumlah, langkah) => jumlah + langkah.length, 0);
    while (r.langkah.length > BATAS_LANGKAH || (r.langkah.length > 2 && panjang > BATAS_KARAKTER)) {
      panjang -= r.langkah.shift().length;
    }
    r.indeks = r.langkah.length - 1;
    r.grup = grup;
    r.waktu = waktu;
    perbarui();
  }, [perbarui]);

  const pindah = useCallback((jarak) => {
    const r = riwayat.current;
    const indeks = r.indeks + jarak;
    if (indeks < 0 || indeks >= r.langkah.length) return;
    operasi.current.pulihkan(JSON.parse(r.langkah[indeks]));
    r.indeks = indeks;
    r.grup = null;
    perbarui();
  }, [perbarui]);

  const tandaiTersimpan = useCallback((isi) => {
    riwayat.current.awal = JSON.stringify(isi);
    riwayat.current.grup = null;
    perbarui();
  }, [perbarui]);

  return { ...status, mulai, catat, pindah, tandaiTersimpan };
}
