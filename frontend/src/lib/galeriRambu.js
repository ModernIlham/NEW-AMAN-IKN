import axios from "axios";
import { authMediaUrl } from "./mediaUrl";
import { openDB } from "idb";
import { idPenggunaAktif } from "./pemilikAntrean";
import { getSatkerAktif } from "./satkerAktif";

const STORE = "foto";
function bukaGaleri() {
  return openDB("aman-galeri-rambu", 1, {
    upgrade(db) {
      db.createObjectStore(STORE, { keyPath: "id", autoIncrement: true }).createIndex("lingkup", "lingkup");
    },
  });
}

export function lingkupGaleriRambu() {
  const pengguna = idPenggunaAktif();
  return pengguna ? JSON.stringify([pengguna, getSatkerAktif()]) : "";
}

export async function bacaGaleriRambu(lingkup) {
  if (!lingkup) return [];
  const db = await bukaGaleri();
  try { return (await db.getAllFromIndex(STORE, "lingkup", lingkup)).reverse(); }
  finally { db.close(); }
}

const API_GALERI = `${process.env.REACT_APP_BACKEND_URL || ""}/api/galeri-rambu`;
export const gambarGaleriRambu = id => /^[0-9a-f]{64}$/.test(id || "")
  ? authMediaUrl(`${API_GALERI}/${id}/gambar`) : "";
export const muatGaleriBersama = async () => (await axios.get(API_GALERI)).data;
export const tambahFotoBersama = async foto => (await axios.post(API_GALERI, foto)).data;
export const arsipFotoBersama = id => axios.delete(`${API_GALERI}/${id}`);
export const urutkanFotoBersama = ids => axios.put(`${API_GALERI}/urutan`, { ids });
