// Satu transfer aktif per tab. Server menjadi sumber kebenaran posisi byte.
// Hanya identitas tugas dan izin baca berkas yang disimpan di perangkat.
import axios from "axios";
import { openDB } from "idb";
import { toast } from "sonner";

const API = `${process.env.REACT_APP_BACKEND_URL}/api/peta-lapisan`;
const BAGIAN = 4_194_304;
const AWAL = 0;
const VERSI = 1;
const HASH_BYTES = 32;
const PASANGAN = 64;
const RADIKS = 16;
const DIGIT = 2;
const JEDA_MIN = 1000;
const JEDA_MAKS = 30_000;
const PENGALI = 2;
const TENGGAT = 180_000;
const SESI_HABIS = 401;
const DIHAPUS = 404;
const SEMENTARA = {
  408: "Tenggat",
  423: "Terkunci",
  425: "Belum siap",
  429: "Sibuk",
  500: "Server",
  502: "Gateway",
  503: "Layanan",
  504: "Tenggat gateway",
  520: "Proksi",
  522: "Koneksi",
  524: "Tenggat proksi",
};
const status = { aktif: null, tertunda: null, progres: null };

const sesi = () => {
  const user = JSON.parse(localStorage.getItem("user") || "null");
  const token = localStorage.getItem("token");
  if (!token || !user?.id || user.role !== "admin") {
    return null;
  }
  const kode = localStorage.getItem("satker_aktif") || user.kode_satker || "";
  return { kunci: `aman:citra:${user.id}:${kode}`, token };
};

export const amatiCitra = (fn) => {
  status.pendengar ??= new Set();
  status.pendengar.add(fn);
  return () => status.pendengar.delete(fn);
};
export const statusCitra = () => status.progres;
const tampil = (info) => {
  status.progres = info;
  if (status.pendengar) {
    for (const fn of status.pendengar) {
      fn();
    }
  }
};
const cegahTutup = (event) => {
  event.preventDefault();
  event.returnValue = "";
};

const akses = (db, kunci, handle) => {
  if (handle === undefined) {
    return db.get("berkas", kunci);
  }
  if (handle) {
    return db.put("berkas", handle, kunci);
  }
  return db.delete("berkas", kunci);
};

const izinBerkas = async (kunci, handle) => {
  if (!globalThis.indexedDB) {
    return null;
  }
  const db = await openDB("aman-citra", VERSI, {
    upgrade(database) {
      database.createObjectStore("berkas");
    },
  });
  return akses(db, kunci, handle).finally(() => db.close());
};

const simpan = (tugas) => {
  try {
    localStorage.setItem(tugas.akun.kunci, JSON.stringify(tugas.data));
  } catch {
    // Bila kuota penyimpanan lokal penuh, tugas tetap tersedia dari daftar server.
  }
};

export const lupakanTugas = (id) => {
  const akun = sesi();
  if (!akun) {
    return;
  }
  if (status.tertunda?.data.id === id) {
    status.tertunda = null;
  }
  if (status.progres?.id === id) {
    tampil(null);
  }
  const data = JSON.parse(localStorage.getItem(akun.kunci) || "null");
  if (!(data && data.id === id)) {
    return;
  }

  localStorage.removeItem(akun.kunci);
  izinBerkas(data.kunci, null).catch(() => null);
};

const periksa = (tugas) => {
  const akun = sesi();
  if (
    status.aktif !== tugas ||
    akun?.token !== tugas.akun.token ||
    akun.kunci !== tugas.akun.kunci
  ) {
    throw new Error("Sesi berubah. Masuk kembali untuk melanjutkan unggahan.");
  }
};

const lapor = (tugas, fase, posisi, pesan = "") => {
  periksa(tugas);
  tampil({ ...tugas.data, fase, posisi, pesan });
  if (fase === "periksa" || fase === "unggah") {
    window.dispatchEvent(new Event("aman:citra-aktif"));
  }
};

const hex = (bytes) =>
  Array.from(bytes, (b) => b.toString(RADIKS).padStart(DIGIT, "0")).join("");
const hash = async (data) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", data));

// Sidik SHA-256 berantai sama dengan citra_transfer.sambung. Identitas berkas
// tetap diperiksa walau nama, tanggal dan ukuran berkas sama setelah crash.
export const sidikCitra = async (file, laporkan) => {
  const gabung = new Uint8Array(PASANGAN);
  const bagian = [];
  for (let i = 0; i < file.size; i += BAGIAN) {
    const isi = await file.slice(i, i + BAGIAN).arrayBuffer();
    const digest = await hash(isi);
    bagian.push(hex(digest));
    gabung.set(digest, HASH_BYTES);
    gabung.set(await hash(gabung), AWAL);
    laporkan(Math.min(i + BAGIAN, file.size));
  }
  return { sidik: hex(gabung.subarray(AWAL, HASH_BYTES)), bagian };
};

const tunggu = (ms, signal) =>
  new Promise((resolve) => {
    let timer;
    const selesai = () => {
      clearTimeout(timer);
      window.removeEventListener("online", selesai);
      signal.removeEventListener("abort", selesai);
      resolve();
    };

    timer = setTimeout(selesai, ms);
    window.addEventListener("online", selesai);
    signal.addEventListener("abort", selesai);
  });

const minta = async (tugas, url, opsi = {}) => {
  const { signal } = tugas.kontrol;
  let jeda = JEDA_MIN;
  while (true) {
    periksa(tugas);
    try {
      const res = await axios.request({
        ...opsi,
        url: API + url,
        timeout: TENGGAT,
        signal,
        headers: {
          Authorization: `Bearer ${tugas.akun.token}`,
          ...opsi.headers,
        },
      });
      periksa(tugas);
      return res.data;
    } catch (error) {
      const kode = error.response?.status;
      if (
        signal.aborted ||
        !((!kode && error.request) || Object.hasOwn(SEMENTARA, kode))
      ) {
        throw error;
      }
      lapor(
        tugas,
        "menunggu",
        tugas.offset,
        "Koneksi terputus atau server sibuk. Mencoba kembali otomatis…"
      );
      await tunggu(jeda, signal);
      jeda = Math.min(jeda * PENGALI, JEDA_MAKS);
    }
  }
};

const kirim = async (tugas, info) => {
  const { file, data, hasil } = tugas;
  if (
    info.sidik !== hasil.sidik ||
    info.ukuran !== file.size ||
    info.bagian !== BAGIAN
  ) {
    throw new Error(
      "Isi berkas berbeda. Pilih GeoTIFF asli untuk melanjutkan."
    );
  }
  tugas.offset = info.offset;
  while (tugas.offset < file.size) {
    const posisi = tugas.offset;
    lapor(tugas, "unggah", posisi);
    const lanjut = await minta(tugas, `/${data.id}/bagian/${posisi}`, {
      method: "put",
      data: file.slice(posisi, posisi + BAGIAN),
      headers: { "Content-Type": "application/octet-stream" },
      params: { sha256: hasil.bagian[posisi / BAGIAN] },
    });
    if (!(lanjut.offset > posisi && lanjut.offset <= file.size)) {
      throw new Error("Posisi unggahan tidak sesuai. Muat ulang progres.");
    }
    periksa(tugas);
    tugas.offset = lanjut.offset;
  }
};

const transfer = async (tugas) => {
  const { file, data } = tugas;
  if (data.ukuran !== file.size) {
    throw new Error("Ukuran berbeda. Pilih GeoTIFF asli.");
  }
  if (!tugas.hasil) {
    lapor(tugas, "periksa", AWAL);
    const hasil = await sidikCitra(file, (posisi) =>
      lapor(tugas, "periksa", posisi)
    );
    periksa(tugas);
    tugas.hasil = hasil;
  }
  if (data.sidik && data.sidik !== tugas.hasil.sidik) {
    throw new Error("Isi berkas berbeda. Pilih GeoTIFF asli.");
  }
  if (!data.id) {
    data.sidik = tugas.hasil.sidik;
    simpan(tugas);
  }
  const info = data.id
    ? await minta(tugas, `/${data.id}/unggahan`)
    : await minta(tugas, "/unggahan", { method: "post", data });
  periksa(tugas);
  data.id = info.id;
  data.sidik = info.sidik;
  simpan(tugas);
  await kirim(tugas, info);
  periksa(tugas);
  lupakanTugas(data.id);
  window.dispatchEvent(new Event("aman:citra-terkirim"));
  toast.success("Berkas diterima. Server melanjutkan pengolahan citra.");
};

export const putusSesiCitra = () => {
  if (status.aktif) {
    status.tertunda = status.aktif;
    status.aktif.kontrol.abort();
    status.aktif = null;
  }
  window.removeEventListener("beforeunload", cegahTutup);
  tampil(null);
};

const jalankan = async (tugas) => {
  if (status.aktif) {
    return;
  }
  status.aktif = tugas;
  status.tertunda = null;
  tugas.kontrol = new AbortController();
  window.addEventListener("beforeunload", cegahTutup);
  simpan(tugas);
  try {
    await transfer(tugas);
  } catch (error) {
    if (status.aktif !== tugas) {
      return;
    }
    const akun = sesi();
    if (
      akun?.token !== tugas.akun.token ||
      akun.kunci !== tugas.akun.kunci ||
      error.response?.status === SESI_HABIS
    ) {
      putusSesiCitra();
      return;
    }
    const detail = error.response?.data?.detail;
    const pesan =
      typeof detail === "string"
        ? detail
        : error.message || "Unggahan terhenti.";
    status.tertunda = tugas;
    lapor(tugas, "jeda", tugas.offset, pesan);
    toast.error(pesan);
  } finally {
    if (status.aktif === tugas) {
      status.aktif = null;
      window.removeEventListener("beforeunload", cegahTutup);
    }
  }
};

export const mulaiCitra = (file, handle, metadata) => {
  const akun = sesi();
  if (!akun || status.aktif) {
    return null;
  }
  const { nama, sumber, sidik, id, ukuran, kunci } = metadata;
  const data = {
    nama,
    sumber,
    sidik,
    id,
    tanggal_rekam: metadata.tanggal_rekam,
    ukuran: ukuran ?? file.size,
    kunci: kunci ?? crypto.randomUUID(),
  };
  if (handle) {
    izinBerkas(data.kunci, handle).catch(() => null);
  }
  return jalankan({ akun, file, data, offset: 0 });
};

export const jedaCitra = () => {
  if (!status.aktif) {
    return;
  }
  status.tertunda = status.aktif;
  lapor(status.aktif, "jeda", status.aktif.offset, "Unggahan dijeda.");
  status.aktif.data.jeda = true;
  simpan(status.aktif);
  status.aktif.kontrol.abort();
  status.aktif = null;
  window.removeEventListener("beforeunload", cegahTutup);
};

export const lanjutCitra = () => {
  const akun = sesi();
  if (
    status.aktif ||
    !status.tertunda ||
    status.tertunda.akun.kunci !== akun?.kunci
  ) {
    return false;
  }
  const tugas = { ...status.tertunda, akun };
  delete tugas.data.jeda;
  jalankan(tugas);
  return true;
};

const bacaHandle = async (handle) =>
  (await handle?.queryPermission()) === "granted" ? handle.getFile() : null;

// Browser dapat mati sesudah server menyimpan bagian terakhir tetapi sebelum
// balasan diterima. Periksa dulu agar pengguna tidak perlu membuka TIFF lagi.
const cekPosisi = async (akun, data) => {
  if (!data.id) {
    return null;
  }
  try {
    const hasil = await axios.get(
      `${API}/${encodeURIComponent(data.id)}/unggahan`,
      {
        headers: { Authorization: `Bearer ${akun.token}` },
      }
    );
    return hasil.data;
  } catch (error) {
    return error.response?.status === DIHAPUS ? { dihapus: true } : null;
  }
};

const masihSama = (akun, data) => {
  const sekarang = sesi();
  if (
    status.aktif ||
    sekarang?.token !== akun.token ||
    sekarang.kunci !== akun.kunci
  ) {
    return false;
  }
  const terbaru = JSON.parse(localStorage.getItem(akun.kunci) || "null");
  return terbaru?.kunci === data.kunci;
};

export const pulihkanCitra = async () => {
  const akun = sesi();
  if (!akun || status.aktif) {
    return;
  }
  const data = JSON.parse(localStorage.getItem(akun.kunci) || "null");
  if (!data) {
    return;
  }
  if (
    !data.jeda &&
    status.tertunda?.data.kunci === data.kunci &&
    lanjutCitra()
  ) {
    return;
  }

  const server = await cekPosisi(akun, data);
  if (!masihSama(akun, data)) {
    return;
  }
  if (server?.dihapus || server?.offset === data.ukuran) {
    lupakanTugas(data.id);
    window.dispatchEvent(new Event("aman:citra-terkirim"));
    return;
  }
  const posisi = server?.offset ?? AWAL;
  if (data.jeda) {
    tampil({ ...data, fase: "jeda", posisi, pesan: "Unggahan dijeda." });
    return;
  }
  const handle = await izinBerkas(data.kunci).catch(() => null);
  const file = await bacaHandle(handle).catch(() => null);
  if (!masihSama(akun, data)) {
    return;
  }
  if (file) {
    await jalankan({ akun, data, file, offset: posisi });
    return;
  }
  tampil({
    ...data,
    fase: "jeda",
    posisi,
    pesan: "Pilih kembali berkas asli.",
  });
  toast.info(
    "Lanjutkan unggahan dari Lapisan Eksisting dengan memilih kembali GeoTIFF asli."
  );
};
