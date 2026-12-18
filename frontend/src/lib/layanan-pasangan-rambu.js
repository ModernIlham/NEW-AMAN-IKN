import axios from "axios";
import { getSnapshotAssets } from "./offlineSnapshot";
import { titikRambu } from "./pasangan-rambu";

const JEDA_PENCARIAN = 250;
const VERSI_AWAL = 1;
const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

const ambilPasangan = async (id, params, signal) => {
  const { data } = await axios.get(
    `${API}/assets/${encodeURIComponent(id)}/pasangan-rambu`,
    {
      params,
      signal,
      timeout: 8000,
    }
  );
  return data;
};

// Sebelum mengantre, pastikan tidak ada aset yang dipindah atau diganti.
// Saat koneksi putus, pemeriksaan If-Match tetap dilakukan oleh antrean.
export const pasanganMasihSama = async (data, versiUtama) => {
  if (!navigator.onLine) {
    return true;
  }
  const { aset, grup, pasangan, versi } = data;
  let terkini;
  try {
    terkini = await ambilPasangan(aset.id, {
      ...titikRambu(aset),
      tiang: grup.konfigurasi.tiang,
    });
  } catch (error) {
    if (error.request && !error.response) {
      return true;
    }
    throw error;
  }
  return (
    terkini?.id === pasangan.id &&
    (terkini.version ?? VERSI_AWAL) === versi &&
    terkini.versi_utama === versiUtama
  );
};

const cariPasangan = async (
  { id, kegiatan, pemilik, lat, lng, tiang },
  signal
) => {
  if (navigator.onLine) {
    let data;
    try {
      data = await ambilPasangan(id, { lat, lng, tiang }, signal);
    } catch (error) {
      if (signal.aborted || error.response) {
        return [];
      }
    }
    if (data !== undefined) {
      return data ? [data] : [];
    }
  }
  const snapshot = await getSnapshotAssets(kegiatan, pemilik);
  return (snapshot || []).filter((row) => {
    const posisi = titikRambu(row);
    return posisi?.lat === lat && posisi.lng === lng;
  });
};

// Satukan jeda, pembatalan permintaan dan pencegahan respons kedaluwarsa.
export const jadwalkanPencarian = (kunci, parameter, terima) => {
  const controller = new AbortController();
  const muat = async () => {
    const daftar = await cariPasangan(parameter, controller.signal);
    if (!controller.signal.aborted) {
      terima({ kunci, daftar });
    }
  };
  const timer = setTimeout(muat, JEDA_PENCARIAN);
  return () => {
    clearTimeout(timer);
    controller.abort();
  };
};
