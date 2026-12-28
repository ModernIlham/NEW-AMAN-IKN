import axios from "axios";

const batasUnggah = 180000;
const kalender = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Makassar" });
export const hariPsp = () => kalender.format(new Date());

async function cocokDenganArsip(hasil, file, jenis) {
  if (!file?.arrayBuffer || !globalThis.crypto?.subtle) return false;
  const bytes = await file.arrayBuffer();
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const sidik = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  return hasil?.lampiran?.some(l => l.jenis === jenis && l.sha256_asli === sidik);
}

// Jika respons hilang, baca status sumber. Jangan ulangi POST secara otomatis.
export async function kirimArsipPsp(url, { file, jenis, penetapan }) {
  if (file && (file.size === 0 || file.size > 10 * 1024 * 1024)) {
    throw new Error(file.size ? "Ukuran lampiran maksimal 10 MB." : "Berkas kosong.");
  }
  const body = new FormData();
  if (file) body.append("file", file);
  if (penetapan) {
    body.append("nomor_sk", penetapan.nomor);
    body.append("tanggal_sk", penetapan.tanggal);
  } else {
    body.append("jenis", jenis);
  }
  const aksi = penetapan ? "tetapkan" : "lampiran";
  try {
    const { data } = await axios.post(`${url}/${aksi}`, body, { timeout: batasUnggah });
    if (penetapan ? data?.status_pengajuan === "ditetapkan" : Array.isArray(data?.lampiran)) {
      return data;
    }
  } catch (err) {
    const status = err.response?.status;
    if (status >= 400 && status < 500 && status !== 408) {
      const detail = err.response.data?.detail;
      if (status === 413) throw new Error("Berkas terlalu besar. Batas unggahan 10 MB.");
      throw new Error(typeof detail === "string" ? detail : "Periksa data dan berkas PSP yang dikirim.");
    }
  }
  const hasil = await axios.get(`${url}/hasil`).then(r => r.data).catch(() => null);
  const sesuai = penetapan
    ? hasil?.status_pengajuan === "ditetapkan" && hasil.sk_terarsip &&
      hasil.nomor_sk === penetapan.nomor && hasil.tanggal_sk === penetapan.tanggal
    : true;
  if (sesuai && (!file || await cocokDenganArsip(hasil, file, jenis).catch(() => false))) {
    return hasil;
  }
  throw new Error("Hasil belum dapat dikonfirmasi. Periksa status dan lampiran di register PSP sebelum mencoba lagi.");
}
