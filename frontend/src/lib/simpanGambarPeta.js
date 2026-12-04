import { openDB } from "idb";
import { abortOnFailure } from "./idbTransaction";
import { lengkapiFitur } from "./gambarPeta";

const BIDANG_LAPISAN = ["nama", "aktif", "label_zoom_min"];
const STORE = "draf";
let koneksi;
function bukaDraf() {
  koneksi ||= openDB("aman_draf_peta", 1, {
    upgrade(db) { db.createObjectStore(STORE); },
    terminated() { koneksi = null; },
  }).catch(error => { koneksi = null; throw error; });
  return koneksi;
}

export async function bacaDrafGambar(kunci) {
  return (await bukaDraf()).get(STORE, kunci);
}

// Compare-and-swap so a second tab can never delete or replace a newer draft.
export async function tulisDrafGambar(kunci, revisiAsal, isi) {
  const tx = (await bukaDraf()).transaction(STORE, "readwrite");
  return abortOnFailure(tx, async () => {
    const sebelumnya = await tx.store.get(kunci);
    if ((sebelumnya?.revisi ?? null) !== revisiAsal) {
      await tx.done;
      return false;
    }
    if (isi) await tx.store.put(isi, kunci);
    else await tx.store.delete(kunci);
    await tx.done;
    return true;
  });
}

export function dataGambar(lapisan) {
  return { jenis: "gambar", nama: lapisan.nama || "", aktif: lapisan.aktif !== false,
    label_zoom_min: lapisan.label_zoom_min ?? 15, fitur: lapisan.fitur || [], version: lapisan.version };
}

function kunciIsi(_kunci, nilai) {
  if (Array.isArray(nilai)) return nilai;
  if (nilai && typeof nilai === "object") {
    return Object.fromEntries(Object.keys(nilai).sort().map(key => [key, nilai[key]]));
  }
  // Match the API's coordinate precision so a lost response can be recognized.
  return typeof nilai === "number" ? Number(nilai.toFixed(7)) : nilai;
}

const sama = (a, b) => JSON.stringify(a, kunciIsi) === JSON.stringify(b, kunciIsi);

export function gabungGambar(asal, lokal, server, pilihLokal = false) {
  const konflik = [];
  const pilih = (a, l, s, keterangan) => {
    if (sama(a, l) || sama(l, s)) return s;
    if (sama(a, s)) return l;
    konflik.push(keterangan);
    return pilihLokal ? l : s;
  };

  const metadata = Object.fromEntries(BIDANG_LAPISAN.map(key => [key,
    pilih(asal[key], lokal[key], server[key], { nama: {
      nama: "Nama lapisan", aktif: "Status aktif", label_zoom_min: "Zoom label",
    }[key], sisiLokal: key === "aktif" ? (lokal[key] ? "Aktif" : "Nonaktif") : lokal[key],
    sisiServer: key === "aktif" ? (server[key] ? "Aktif" : "Nonaktif") : server[key] })]));
  const indeks = ({ fitur }) => new Map(fitur.map(f => [f.id, lengkapiFitur(f)]));
  const a = indeks(asal), l = indeks(lokal), s = indeks(server);
  // Preserve the displayed order of current objects and append local additions.
  const ids = new Set([...s.keys(), ...l.keys()]);
  const fitur = [...ids].map(id => {
    const sebelumnya = a.get(id), draf = l.get(id), terbaru = s.get(id);
    return pilih(sebelumnya, draf, terbaru, {
      id, nama: draf?.label.teks || terbaru?.label.teks || sebelumnya?.label.teks || id,
      sisiLokal: draf ? "Diubah" : "Dihapus",
      sisiServer: terbaru ? "Diubah" : "Dihapus",
    });
  }).filter(Boolean);
  const data = { ...server, ...metadata, fitur };
  return { data, konflik, samaDenganServer: sama(data, { ...server, fitur: [...s.values()] }) };
}
