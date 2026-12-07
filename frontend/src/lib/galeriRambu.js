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

export async function simpanFotoGaleriRambu(lingkup, foto) {
  if (!lingkup) return;
  const db = await bukaGaleri();
  try {
    const tx = db.transaction(STORE, "readwrite");
    await Promise.all([...foto.map(item => tx.store.add({ ...item, lingkup })), tx.done]);
  } finally { db.close(); }
}

export async function hapusFotoGaleriRambu(lingkup, id) {
  const db = await bukaGaleri();
  try {
    const tx = db.transaction(STORE, "readwrite");
    const item = await tx.store.get(id);
    if (item?.lingkup === lingkup) await tx.store.delete(id);
    await tx.done;
  } finally { db.close(); }
}
