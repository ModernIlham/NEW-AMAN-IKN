import {
  enkodeRambu,
  kodeRambuTidakBersuar,
  konfigurasiRambu,
  susunMarkerRambu,
} from "./markerRambu";

const BATAS_LINTANG = 90;
const BATAS_BUJUR = 180;
const JUMLAH_PASANGAN = 2;
const VERSI_AWAL = 1;
const ANGKA = /^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?$/iu;

const koordinat = (nilai) => {
  const teks = String(nilai).trim();
  return ANGKA.test(teks) ? Number(teks.replace(",", ".")) : NaN;
};

export const titikRambu = (aset) => {
  const lat = koordinat(aset.koordinat_latitude);
  const lng = koordinat(aset.koordinat_longitude);
  const isValid =
    Math.abs(lat) <= BATAS_LINTANG && Math.abs(lng) <= BATAS_BUJUR;
  return !isValid || (!lat && !lng) ? null : { lat, lng };
};

// Pakai urutan NUP dan aturan tiang yang sama dengan peta. Hanya satu
// pasangan yang tidak ambigu boleh ikut dalam perubahan susunan.
export const pasanganDiTitik = (aset, daftar) => {
  const titik = titikRambu(aset);
  if (
    !titik ||
    !aset.id ||
    !aset.activity_id ||
    !kodeRambuTidakBersuar(aset.asset_code)
  ) {
    return null;
  }
  const kandidat = daftar.filter((lain) => {
    const isSatuKegiatan =
      lain?.activity_id === aset.activity_id &&
      (lain.kode_satker || "") === (aset.kode_satker || "");
    if (
      !isSatuKegiatan ||
      !lain?.id ||
      lain.id === aset.id ||
      !kodeRambuTidakBersuar(lain.asset_code)
    ) {
      return false;
    }
    const posisi = titikRambu(lain);
    return posisi?.lat === titik.lat && posisi.lng === titik.lng;
  });
  const grup = susunMarkerRambu([aset, ...kandidat], {
    hanyaKhusus: true,
  }).find(({ rambu }) => rambu?.anggota.includes(aset))?.rambu;
  if (
    grup?.anggota.length !== JUMLAH_PASANGAN ||
    grup.jumlahDaun !== JUMLAH_PASANGAN
  ) {
    return null;
  }
  const pasangan = grup.anggota.find((row) => row.id !== aset.id);
  const versi = pasangan.version ?? VERSI_AWAL;
  const kunci = JSON.stringify([
    aset.activity_id,
    aset.id,
    titik.lat,
    titik.lng,
    grup.konfigurasi.tiang,
  ]);
  return { aset, pasangan, versi, kunci, grup };
};

export const isDrafPasanganValid = (data, draf) =>
  Boolean(
    data &&
    draf?.kunci === data.kunci &&
    draf.id === data.pasangan.id &&
    draf.versi === data.versi
  );

// Hanya parameter milik tiang yang disalin. Arah, gambar, desain pin,
// papan tambahan dan identitas daun tetap milik aset masing-masing.
export const susunanBersama = (data, draf) => {
  if (!data) {
    return null;
  }
  const { aset, pasangan, versi, kunci, grup } = data;
  const { susunan, lengan, penyangga } = grup.konfigurasi;
  const awal = { susunan, lengan, penyangga, terbalik: grup.terbalik };
  const aktif = isDrafPasanganValid(data, draf) ? draf.pilihan : awal;
  const rancang = (perubahan) => {
    const pilihan = { ...aktif, ...perubahan };
    return Object.keys(awal).every((key) => pilihan[key] === awal[key])
      ? null
      : { id: pasangan.id, kunci, versi, pilihan };
  };
  const [atas, bawah] = grup.anggota;
  const urutan = aktif.terbalik ? [bawah, atas] : grup.anggota;
  const gambar = urutan.map((row) => {
    const [daun] = konfigurasiRambu(row.marker_pin).daun;
    return daun;
  });
  return {
    ...aktif,
    rancang,
    pasangan,
    indeks: urutan.indexOf(aset),
    preview: {
      konfigurasi: { ...grup.konfigurasi, ...aktif },
      daun: gambar,
      jumlahDaun: gambar.length,
    },
  };
};

export const perubahanPasangan = (data, draf) => {
  if (!isDrafPasanganValid(data, draf)) {
    return null;
  }
  const { aset, pasangan, grup, versi } = data;
  const { susunan, lengan, penyangga, terbalik } = draf.pilihan;
  const [pertama, berikutnya] = grup.anggota;
  const pin = (row) => {
    const desain = konfigurasiRambu(row.marker_pin);
    // Referensi urutan disimpan sekali seperti pada tombol tukar di peta.
    const pasanganTerbalik =
      terbalik && row === pertama ? berikutnya.id : undefined;
    const baru = enkodeRambu({
      ...desain,
      susunan,
      lengan,
      penyangga,
      pasanganTerbalik,
    });
    return baru === enkodeRambu(desain) ? null : baru;
  };
  const marker = pin(pasangan);
  return {
    utama: pin(aset),
    kedua: marker
      ? { id: pasangan.id, version: versi, markerPin: marker }
      : null,
  };
};
