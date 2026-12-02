import { useCallback, useLayoutEffect, useRef } from "react";

// Satu halaman memiliki dua pemilik gulir: main (panel/filter) dan daftar
// virtual di dalamnya. Rekam tepat sebelum commit, bukan saat request dimulai,
// agar gulir pengguna selama menunggu jaringan tetap dihormati.
export function usePosisiDaftarAset(mainRef, daftarRef, tampilan = null) {
  const perekam = useRef(new Map());
  const utama = useRef(null);
  const tersimpan = useRef(new Map());
  const tampilanTerakhir = useRef(null);
  const daftarkan = useCallback((key, penangan) => {
    perekam.current.set(key, penangan);
    return () => { if (perekam.current.get(key) === penangan) perekam.current.delete(key); };
  }, []);
  const rekamPosisi = useCallback((termasukDaftar = false) => {
    const main = mainRef.current, daftar = daftarRef.current;
    if (main && daftar) utama.current = {
      main, daftar, offset: daftar.getBoundingClientRect().top,
    };
    if (termasukDaftar) perekam.current.forEach(({ rekam }) => rekam());
  }, [mainRef, daftarRef]);
  const simpanTampilan = useCallback(() => {
    const main = mainRef.current;
    if (!tampilan || !main || !daftarRef.current) return;
    const jangkar = new Map();
    perekam.current.forEach(({ baca }, nama) => {
      const posisi = baca();
      if (posisi) jangkar.set(nama, posisi);
    });
    tersimpan.current.set(tampilan, { atas: main.scrollTop, jangkar });
  }, [mainRef, daftarRef, tampilan]);
  useLayoutEffect(() => {
    if (!tampilan) {
      tampilanTerakhir.current = null;
      return;
    }
    if (tampilanTerakhir.current === tampilan || !daftarRef.current) return;
    tampilanTerakhir.current = tampilan;
    const posisi = tersimpan.current.get(tampilan);
    if (!posisi) return;
    posisi.jangkar.forEach((jangkar, nama) => perekam.current.get(nama)?.pulihkan(jangkar));
    if (mainRef.current) mainRef.current.scrollTop = posisi.atas;
  });
  useLayoutEffect(() => {
    const posisi = utama.current;
    utama.current = null;
    if (!posisi || posisi.main !== mainRef.current || posisi.daftar !== daftarRef.current) return;
    // Hilangnya panel inline di atas daftar tidak boleh menggulir daftar jauh
    // dari posisi semula. Browser sendiri menjepit nilai di batas halaman.
    posisi.main.scrollTop = Math.max(0, posisi.main.scrollTop + posisi.daftar.getBoundingClientRect().top - posisi.offset);
  });
  return { daftarkan, rekamPosisi, simpanTampilan };
}

export function indeksJangkar(idsLama, index, assets) {
  const posisi = new Map(assets.map((a, i) => [a.id, i]));
  // Jika aset keluar dari filter, pilih tetangga terdekat yang masih ada.
  for (let jarak = 0; jarak < idsLama.length; jarak++) {
    for (const i of jarak ? [index + jarak, index - jarak] : [index]) {
      if (posisi.has(idsLama[i])) return posisi.get(idsLama[i]);
    }
  }
  return Math.max(0, Math.min(index, assets.length - 1));
}

export function useJangkarDaftarAset({ daftarkan, nama, assets, virtualizer, columns = 1, onVisibleAssets, siap = true, tinggiDinamis = false }) {
  const posisi = useRef(null);
  const jangkarTertunda = useRef(null);
  const framePulih = useRef(null);
  const pulihkan = useCallback((lama, stabilkan = false) => {
    if (!assets.length) return;
    const index = Math.floor(indeksJangkar(lama.ids, lama.index, assets) / columns);
    const offset = virtualizer.getOffsetForIndex(index, "start");
    if (!offset) return;
    virtualizer.scrollToOffset(offset[0] + lama.offset, { behavior: "auto" });
    if (!stabilkan || !tinggiDinamis) return;

    // Tinggi kartu HP mula-mula masih berupa estimasi. Cocokkan kembali
    // posisi aset setelah baris baru masuk layar dan ukurannya diketahui.
    if (framePulih.current !== null) cancelAnimationFrame(framePulih.current);
    let sisa = 4;
    const cocokkan = () => {
      framePulih.current = null;
      const el = virtualizer.scrollElement;
      const kini = virtualizer.getOffsetForIndex(index, "start");
      if (!el?.clientHeight || !kini) return;
      const atas = Math.min(kini[0] + lama.offset, el.scrollHeight - el.clientHeight);
      if (Math.abs(el.scrollTop - atas) > 1) virtualizer.scrollToOffset(atas, { behavior: "auto" });
      sisa--;
      if (sisa > 0) framePulih.current = requestAnimationFrame(cocokkan);
    };
    framePulih.current = requestAnimationFrame(cocokkan);
  }, [assets, virtualizer, columns, tinggiDinamis]);
  useLayoutEffect(() => () => {
    if (framePulih.current !== null) cancelAnimationFrame(framePulih.current);
  }, []);
  useLayoutEffect(() => {
    if (!onVisibleAssets) return;
    const el = virtualizer.scrollElement;
    if (!el?.clientHeight) return;
    const rows = virtualizer.getVirtualItems().filter(item => item.end > el.scrollTop && item.start < el.scrollTop + el.clientHeight);
    onVisibleAssets(rows.flatMap(item => assets.slice(item.index * columns, (item.index + 1) * columns)).map(a => a.id));
  });
  useLayoutEffect(() => {
    if (!daftarkan) return undefined;
    const baca = () => {
      const el = virtualizer.scrollElement;
      if (!el?.clientHeight || !assets.length) return null;
      const item = virtualizer.getVirtualItems().find(row => row.end > el.scrollTop);
      if (!item) return null;
      return {
        ids: assets.map(a => a.id), index: item.index * columns,
        offset: Math.max(0, el.scrollTop - item.start), assets,
      };
    };
    return daftarkan(nama, {
      baca,
      pulihkan: (lama) => {
        if (siap) pulihkan(lama, true);
        else jangkarTertunda.current = lama;
      },
      rekam: () => { posisi.current = baca(); },
    });
  }, [daftarkan, nama, assets, virtualizer, columns, pulihkan, siap]);
  useLayoutEffect(() => {
    if (!siap || !jangkarTertunda.current) return;
    const lama = jangkarTertunda.current;
    jangkarTertunda.current = null;
    pulihkan(lama, true);
  }, [siap, pulihkan]);
  useLayoutEffect(() => {
    const lama = posisi.current;
    if (!lama || lama.assets === assets) return;
    posisi.current = null;
    pulihkan(lama);
  }, [assets, pulihkan]);
}
