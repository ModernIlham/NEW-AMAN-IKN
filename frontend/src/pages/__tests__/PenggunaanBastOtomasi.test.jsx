import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axios from "axios";
import PenggunaanPage from "../PenggunaanPage";
import { downloadFileWithProgress } from "@/lib/downloadFile";

jest.mock("axios");
jest.mock("@/lib/buka-pdf-bast", () => ({
  bukaPdfBast: () => ({
    siap: Promise.resolve({
      numPages: 2,
      getPage: async () => ({
        getViewport: () => ({ width: 800, height: 1100 }),
        render: () => ({ promise: Promise.resolve(), cancel: jest.fn() }),
      }),
    }),
    tutup: jest.fn(),
  }),
}));
beforeAll(() => jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({}));
afterAll(() => HTMLCanvasElement.prototype.getContext.mockRestore());
jest.mock("@/lib/downloadFile", () => ({ downloadFileWithProgress: jest.fn(async () => {}) }));
const pegawai = [{ id: "p1", nama: "Budi", nip: "111", jabatan: "Direktur X", email: "satu@example.test" }, { id: "p2", nama: "Budi", nip: "", email: "dua@example.test" }];
const bast = { id: "b1", jenis: "penggunaan_melekat", nomor: "BAST-01", tanggal: "2026-10-01", asset_ids: ["aset-lama"], aset: [{ id: "aset-lama", asset_name: "Barang sebelum mutasi", asset_code: "305", NUP: "7" }], pihak_kedua: { nama: "Budi" }, portal_otomasi: { version: 4, status: "menunggu_keabsahan", alasan: "Tanda tangan belum lengkap", hasil: [] } };
let bastRiwayat;
let bastTerakhir;
const ttdFinal = { id: "ttd-1", status: "selesai", semua_selesai: true, jumlah: 3, selesai_jumlah: 3 };

beforeEach(() => {
  bastRiwayat = bast;
  bastTerakhir = null;
  downloadFileWithProgress.mockResolvedValue(undefined);
  Object.defineProperty(globalThis, "crypto", { configurable: true, value: require("crypto").webcrypto });
  axios.get.mockImplementation(async url => {
    if (url.endsWith("/penggunaan/pemegang")) return { data: { items: [{ nama: "Pemegang", nip: "111", jumlah_aset: 1 }], total_pemegang: 1 } };
    if (url.endsWith("/penggunaan/pemegang/aset")) return { data: { items: [{ id: "a1", asset_name: "Laptop", asset_code: "301", NUP: "1", bast_terakhir: bastTerakhir }] } };
    if (url.endsWith("/pegawai")) return { data: { items: pegawai } };
    if (url.endsWith("/bast/referensi")) return { data: { jenis: [{ kode: "penggunaan_melekat", uraian: "Penggunaan" }, { kode: "mutasi_pengguna", uraian: "Mutasi" }, { kode: "operasional_unit", uraian: "Operasional Unit" }] } };
    if (url.endsWith("/bast/b1/opsi-pdf")) return { data: {
      nomor: bastRiwayat.nomor, jenis: bastRiwayat.jenis, penerima: "Budi", jumlah: 1,
      alasan_sppbmn: bastRiwayat.alasan_sppbmn || "",
      sertakan_sppbmn: !!bastRiwayat.sppbmn, sertakan_foto: false, surat_pernyataan: false,
      tampilkan_nilai: true, peringatan: bastRiwayat.direvisi_oleh ? "BAST sudah diganti" : "",
    } };
    if (url.endsWith("/bast")) return { data: { items: [bastRiwayat] } };
    return { data: { items: [] } };
  });
  axios.post.mockResolvedValue({ data: { id: "b2", ok: true } });
});

async function buka() {
  render(<PenggunaanPage user={{ role: "admin" }} />);
  fireEvent.click(await screen.findByTestId("penggunaan-row-Pemegang"));
  await screen.findByTestId("penggunaan-aset-a1");
}

async function konfirmasiTanpaCekUnduh() {
  fireEvent.click(screen.getByTestId("bast-simpan"));
  const tombol = await screen.findByTestId("bast-konfirmasi");
  await waitFor(() => expect(tombol).toBeEnabled());
  expect(axios.post.mock.calls.some(([url]) => url.endsWith("/bast"))).toBe(false);
  fireEvent.click(tombol);
}

async function konfirmasi() {
  expect(downloadFileWithProgress).not.toHaveBeenCalled();
  await konfirmasiTanpaCekUnduh();
}

test("kembali dari pratinjau menyimpan isian di layar saja dan konfirmasi memakai data terbaru", async () => {
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  fireEvent.change(await screen.findByTestId("bast-keterangan"), { target: { value: "Awal" } });
  fireEvent.click(screen.getByTestId("bast-simpan"));
  expect(await screen.findByText("Pratinjau BAST")).toBeVisible();
  await waitFor(() => expect(screen.getByTestId("bast-konfirmasi")).toBeEnabled());
  fireEvent.click(screen.getByLabelText("Halaman berikutnya"));
  expect(await screen.findByText("2 / 2")).toBeVisible();
  fireEvent.click(screen.getByText("Kembali ke formulir"));
  expect(axios.post).toHaveBeenCalledTimes(1);
  expect(axios.post.mock.calls[0][0]).toMatch(/\/bast\/pratinjau$/);
  expect(screen.getByTestId("bast-keterangan")).toHaveValue("Awal");
  fireEvent.change(screen.getByTestId("bast-keterangan"), { target: { value: "Koreksi" } });
  await konfirmasi();
  await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(3));
  // Simpan dan unduh terpisah: menyimpan tidak pernah mengunduh sendiri.
  expect(downloadFileWithProgress).not.toHaveBeenCalled();
  const [, tinjau, simpan] = axios.post.mock.calls;
  expect(simpan[1]).toEqual(tinjau[1]);
  expect(simpan[1].keterangan).toBe("Koreksi");
  expect(simpan[2].headers["Idempotency-Key"]).toBeTruthy();
});

const berkasDocx = () => new File(["isi"], "BAST edit.docx");
const naskahUji = { pembuka: [[{ teks: "Dasar", gaya: "" }]], pasal: [{ judul: "PENUTUP", butir: [[{ teks: "Akhir", gaya: "" }]] }], sidik_baku: "a".repeat(64) };
const terbaca = { naskah: naskahUji, perubahan: { berubah: true, butir_baru: 1, butir_hilang: 0, pasal_baru: ["KERAHASIAAN"], pasal_hilang: [] }, peringatan: ["Tidak dipakai: “Orang Lain”"] };

test("pratinjau mengunduh PDF/DOCX dan memakai pasal dari DOCX unggahan sampai disimpan", async () => {
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  fireEvent.click(await screen.findByTestId("bast-simpan"));
  await waitFor(() => expect(screen.getByTestId("bast-konfirmasi")).toBeEnabled());
  for (const [jenis, url] of [["pdf", "/bast/pratinjau"], ["docx", "/bast/naskah-docx"]]) {
    fireEvent.click(screen.getByTestId(`bast-berkas-${jenis}`));
    await waitFor(() => expect(downloadFileWithProgress).toHaveBeenLastCalledWith(
      expect.stringMatching(new RegExp(`${url}$`)), `Naskah_BAST.${jenis}`, expect.objectContaining({ method: "post" })));
    await waitFor(() => expect(screen.getByTestId("bast-konfirmasi")).toBeEnabled());
  }
  axios.post.mockResolvedValueOnce({ data: terbaca });
  fireEvent.change(screen.getByTestId("bast-docx-input"), { target: { files: [berkasDocx()] } });
  expect(await screen.findByTestId("bast-hasil-docx")).toHaveTextContent("KERAHASIAAN");
  expect(screen.getByTestId("bast-hasil-docx")).toHaveTextContent("Orang Lain");
  await waitFor(() => expect(screen.getByTestId("bast-konfirmasi")).toBeEnabled());
  expect(axios.post.mock.calls.at(-1)[1].naskah).toEqual(naskahUji);
  // Kembali ke formulir tidak membuang hasil suntingan.
  fireEvent.click(screen.getByText("Kembali ke formulir"));
  await konfirmasiTanpaCekUnduh();
  await waitFor(() => expect(axios.post.mock.calls.some(([url, isi]) => url.endsWith("/bast") && isi.naskah === naskahUji)).toBe(true));
});

test("pasal baku dapat dikembalikan dan DOCX yang ditolak tidak mengubah naskah", async () => {
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  fireEvent.click(await screen.findByTestId("bast-simpan"));
  await waitFor(() => expect(screen.getByTestId("bast-konfirmasi")).toBeEnabled());
  axios.post.mockRejectedValueOnce({ response: { data: { detail: "Lacak Perubahan masih aktif" } } });
  fireEvent.change(screen.getByTestId("bast-docx-input"), { target: { files: [berkasDocx()] } });
  expect(await screen.findByText("Lacak Perubahan masih aktif")).toBeVisible();
  expect(screen.queryByTestId("bast-lepas-naskah")).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByTestId("bast-docx-unggah")).toBeEnabled());
  axios.post.mockResolvedValueOnce({ data: terbaca });
  fireEvent.change(screen.getByTestId("bast-docx-input"), { target: { files: [berkasDocx()] } });
  await waitFor(() => expect(screen.getByTestId("bast-lepas-naskah")).toBeEnabled());
  fireEvent.click(screen.getByTestId("bast-lepas-naskah"));
  await waitFor(() => expect(screen.getByTestId("bast-konfirmasi")).toBeEnabled());
  expect(axios.post.mock.calls.at(-1)[1]).not.toHaveProperty("naskah");
});

test.each([false, true])("riwayat: DOCX suntingan diunggah ber-OCC, terkunci bila sudah dikirim TTD (%s)", async dikirim => {
  bastRiwayat = { ...bast, naskah_version: 3, ...(dikirim ? { ttd: { id: "t", status: "aktif" } } : {}) };
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
  fireEvent.click(await screen.findByTestId("bast-docx-b1"));
  fireEvent.click(await screen.findByTestId("bast-berkas-docx"));
  await waitFor(() => expect(downloadFileWithProgress).toHaveBeenCalledWith(
    expect.stringMatching(/\/bast\/b1\/docx$/), "BAST-01.docx", expect.anything()));
  if (dikirim) {
    expect(screen.queryByTestId("bast-docx-unggah")).not.toBeInTheDocument();
    return;
  }
  await waitFor(() => expect(screen.getByTestId("bast-docx-unggah")).toBeEnabled());
  axios.post.mockResolvedValueOnce({ data: { ...terbaca, version: 4 } });
  fireEvent.change(screen.getByTestId("bast-docx-input"), { target: { files: [berkasDocx()] } });
  await screen.findByTestId("bast-hasil-docx");
  const [url, , { headers }] = axios.post.mock.calls.at(-1);
  expect(url).toMatch(/\/bast\/b1\/naskah$/);
  expect(headers["If-Match"]).toBe("3");
  expect(headers["Idempotency-Key"]).toBeTruthy();
});

test("catatan lama hilang dan pihak kesatu tersusun dalam satu kelompok", async () => {
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  expect(await screen.findByTestId("bast-pihak-kesatu")).toHaveTextContent("Penyerah (PIHAK KESATU)");
  for (const teks of [/Tentang identitas/, /Peran apa saja/, /Periksa pratinjau PDF/, /Simpan & Unduh/]) {
    expect(screen.queryByText(teks)).not.toBeInTheDocument();
  }
});

test("pratinjau gagal tidak bisa dikonfirmasi", async () => {
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  axios.post.mockRejectedValueOnce({ response: { data: { detail: "Periksa penerima" } } });
  fireEvent.click(await screen.findByTestId("bast-simpan"));
  expect(await screen.findByText("Periksa penerima")).toBeVisible();
  expect(screen.getByTestId("bast-konfirmasi")).toBeDisabled();
  expect(axios.post).toHaveBeenCalledTimes(1);
  expect(downloadFileWithProgress).not.toHaveBeenCalled();
});

test.each([true, false])("BAST revisi final menampilkan PDF ber-TTD tanpa unggah/kirim ulang (diterapkan=%s)", async diterapkan => {
  bastRiwayat = { ...bast, revisi_ke: 1, revisi_dari_nomor: "BAST-LAMA", signature_request_id: "ttd-1", ttd: ttdFinal,
    portal_otomasi: { ...bast.portal_otomasi, ever_applied: diterapkan, status: diterapkan ? "selesai" : "perlu_tinjauan" } };
  const open = jest.spyOn(window, "open").mockImplementation(() => null);
  localStorage.setItem("media_token", "media-uji");
  localStorage.setItem("satker_aktif", "SATKER-UJI");
  try {
    await buka(); fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
    expect(await screen.findByTestId("bast-bukti-elektronik-b1")).toHaveTextContent("dokumen setelah e-meterai");
    expect(screen.getByTestId("bast-unggah-akhir-b1")).toBeInTheDocument();
    expect(screen.queryByTestId("bast-unggah-bukti-b1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("bast-kirim-ttd-b1")).not.toBeInTheDocument();
    expect(screen.queryByText(/Bukti ttd belum diunggah/)).not.toBeInTheDocument();
    expect(screen.getByTestId("bast-revisi-b1")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("bast-lihat-ttd-b1"));
    const [url, target, features] = open.mock.calls[0];
    expect(url).toContain("/ttd/permintaan/ttd-1/dokumen-ttd?");
    const params = new URL(url, "https://example.test").searchParams;
    expect(params.get("token")).toBe("media-uji");
    expect(params.get("sa")).toBe("SATKER-UJI");
    expect(target).toBe("_blank"); expect(features).toBe("noopener,noreferrer");
    expect(downloadFileWithProgress).not.toHaveBeenCalled();
    expect(axios.post).not.toHaveBeenCalled();
  } finally { open.mockRestore(); localStorage.clear(); }
});

test.each([
  { ttd: { ...ttdFinal, status: "menunggu_validasi", semua_selesai: false } },
  { ttd: { ...ttdFinal, status: "batal", semua_selesai: false }, tt_dicabut: true },
  { ttd: ttdFinal, signature_request_id: "permintaan-lain" },
])("tanda tangan belum final/dibatalkan/tidak cocok tidak diklaim sebagai bukti final: %j", async perubahan => {
  bastRiwayat = { ...bast, ...perubahan };
  await buka(); fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
  expect(await screen.findByTestId("bast-unggah-bukti-b1")).toBeInTheDocument();
  expect(screen.queryByTestId("bast-lihat-ttd-b1")).not.toBeInTheDocument();
  expect(screen.queryByTestId("bast-bukti-elektronik-b1")).not.toBeInTheDocument();
});

test.each([undefined, { file_id: "scan-awal", verifikasi_lengkap: false }])("BAST pernah diterapkan tetap terkunci saat TTD dicabut; scan=%j", async bukti => {
  bastRiwayat = { ...bast, bukti, ttd: { ...ttdFinal, status: "batal", semua_selesai: false }, tt_dicabut: true,
    portal_otomasi: { ...bast.portal_otomasi, ever_applied: true, status: "perlu_tinjauan" } };
  await buka(); fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
  await screen.findByTestId("riwayat-bast-b1");
  expect(screen.queryByTestId("bast-lihat-ttd-b1")).not.toBeInTheDocument();
  expect(screen.queryByTestId("bast-unggah-bukti-b1")).not.toBeInTheDocument();
  expect(screen.queryByTestId("bast-verifikasi-bukti-b1")).not.toBeInTheDocument();
  expect(screen.queryByTestId("bast-kirim-ttd-b1")).not.toBeInTheDocument();
  expect(screen.getByText(/bukti terkunci|Bukti final terkunci/)).toBeInTheDocument();
});

test("arsip yang digantikan revisi tidak menawarkan dokumen elektronik sebagai final aktif", async () => {
  bastRiwayat = { ...bast, ttd: ttdFinal, direvisi_oleh: "b2" };
  await buka(); fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
  await screen.findByTestId("riwayat-bast-b1");
  expect(screen.queryByTestId("bast-lihat-ttd-b1")).not.toBeInTheDocument();
  expect(screen.queryByTestId("bast-unggah-bukti-b1")).not.toBeInTheDocument();
  expect(screen.queryByTestId("bast-revisi-b1")).not.toBeInTheDocument();
});

test.each([true, false])("scan basah tetap dapat dilihat; verifikasi hanya sebelum terkunci (lengkap=%s)", async lengkap => {
  bastRiwayat = { ...bast, bukti: { file_id: "scan", verifikasi_lengkap: lengkap } };
  const open = jest.spyOn(window, "open").mockImplementation(() => null);
  localStorage.setItem("media_token", "media-uji");
  try {
    await buka(); fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
    fireEvent.click(await screen.findByTestId("bast-lihat-bukti-b1"));
    expect(open).toHaveBeenCalledWith(expect.stringContaining("/bast/b1/bukti?token=media-uji"), "_blank", "noopener,noreferrer");
    expect(Boolean(screen.queryByTestId("bast-verifikasi-bukti-b1"))).toBe(!lengkap);
    expect(screen.queryByTestId("bast-unggah-bukti-b1")).not.toBeInTheDocument();
    expect(axios.post).not.toHaveBeenCalled();
  } finally { open.mockRestore(); localStorage.clear(); }
});

test("scan lama pada BAST elektronik final tetap dapat dilihat tetapi tidak ditimpa", async () => {
  bastRiwayat = { ...bast, ttd: ttdFinal, bukti: { file_id: "scan", verifikasi_lengkap: false } };
  await buka(); fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
  expect(await screen.findByTestId("bast-lihat-ttd-b1")).toBeInTheDocument();
  expect(screen.getByTestId("bast-lihat-bukti-b1")).toBeInTheDocument();
  expect(screen.queryByTestId("bast-verifikasi-bukti-b1")).not.toBeInTheDocument();
});

test("pratinjau riwayat BAST meminta PDF inline tanpa memanggil pengunduh atau menulis data", async () => {
  const open = jest.spyOn(window, "open").mockImplementation(() => null);
  localStorage.setItem("media_token", "token-media-uji");
  localStorage.setItem("satker_aktif", "SATKER-UJI");
  try {
    await buka(); fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
    fireEvent.click(await screen.findByTestId("bast-pratinjau-b1"));
    expect(open).toHaveBeenCalledTimes(1);
    const [url, target, features] = open.mock.calls[0];
    expect(url).toContain("/bast/b1/pdf?pratinjau=true");
    const params = new URL(url, "https://example.test").searchParams;
    expect(params.get("token")).toBe("token-media-uji");
    expect(params.get("sa")).toBe("SATKER-UJI");
    expect(target).toBe("_blank");
    expect(features).toBe("noopener,noreferrer");
    expect(downloadFileWithProgress).not.toHaveBeenCalled();
    expect(axios.post).not.toHaveBeenCalled();
  } finally { open.mockRestore(); localStorage.clear(); }
});

test("tombol Unduh tetap mengunduh, terpisah dari pratinjau", async () => {
  const open = jest.spyOn(window, "open").mockImplementation(() => null);
  try {
    await buka(); fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
    fireEvent.click(await screen.findByTestId("bast-unduh-b1"));
    expect(downloadFileWithProgress).toHaveBeenCalledWith(expect.stringMatching(/\/bast\/b1\/pdf$/), "BAST_Budi.pdf", { label: "BAST Serah Terima" });
    expect(open).not.toHaveBeenCalled();
    expect(axios.post).not.toHaveBeenCalled();
  } finally { open.mockRestore(); }
});

test("BAST membawa UUID pilihan pegawai dan tidak lagi meminta mutasi dini", async () => {
  await buka(); fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  fireEvent.click(await screen.findByTestId("bast-penerima-pegawai"));
  fireEvent.click(await screen.findByTestId("bast-penerima-pegawai-option-p2"));
  expect(screen.getByTestId("bast-penerima-nip")).toHaveValue("");
  expect(screen.queryByTestId("bast-penerima")).not.toBeInTheDocument();
  expect(screen.getByTestId("bast-penerima-pegawai")).toHaveTextContent("Budi");
  expect(screen.queryByTestId("bast-penerima-pegawai-search")).not.toBeInTheDocument();
  expect(screen.queryByTestId("bast-terapkan")).not.toBeInTheDocument();
  expect(screen.getByTestId("bast-penerapan-final")).toHaveTextContent("setelah dokumen sah");
  await konfirmasi();
  await waitFor(() => expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/\/bast$/), expect.objectContaining({ pihak_kedua: expect.objectContaining({ pegawai_id: "p2", nama: "Budi", nip: "" }) }), expect.anything()));
  const body = axios.post.mock.calls.find(([url]) => url.endsWith("/bast"))[1];
  expect(body).not.toHaveProperty("terapkan_ke_aset");
});

test("ganti ke pihak luar mengosongkan FK dan identitas lama, tetap boleh menyusun BAST", async () => {
  await buka(); fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  fireEvent.click(await screen.findByTestId("bast-penerima-pegawai"));
  fireEvent.click(await screen.findByTestId("bast-penerima-pegawai-option-p1"));
  expect(screen.getByTestId("bast-penerima-nip")).toHaveValue("111");
  fireEvent.click(screen.getByTestId("bast-penerima-pegawai-clear"));
  expect(screen.getByTestId("bast-penerima")).toHaveValue("");
  expect(screen.getByTestId("bast-penerima-nip")).toHaveValue("");
  fireEvent.change(screen.getByTestId("bast-penerima"), { target: { value: "Penerima Eksternal" } });
  fireEvent.change(screen.getByTestId("bast-penerima-nip"), { target: { value: "123456" } });
  await konfirmasi();
  await waitFor(() => expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/\/bast$/), expect.objectContaining({ pihak_kedua: expect.objectContaining({ pegawai_id: "", nama: "Penerima Eksternal", nip: "123456", jabatan: "", alamat: "" }) }), expect.anything()));
});

test("PJ memilih identitas otomatis dan tidak dapat melekatkan barang sama dua kali", async () => {
  await buka(); fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  await screen.findByTestId("bast-jenis");
  await screen.findByRole("option", { name: "Operasional Unit" });
  fireEvent.change(screen.getByTestId("bast-jenis"), { target: { value: "operasional_unit" } });
  fireEvent.click(screen.getByTestId("bast-pj-tambah"));
  fireEvent.click(screen.getByTestId("bast-pj-pegawai-0"));
  fireEvent.click(await screen.findByTestId("bast-pj-pegawai-0-option-p1"));
  expect(screen.queryByTestId("bast-pj-nama-0")).not.toBeInTheDocument();
  expect(screen.getByTestId("bast-pj-nip-0")).toHaveValue("111");
  fireEvent.click(screen.getByTestId("bast-pj-pilih-aset-0"));
  fireEvent.click(await screen.findByTestId("bast-pj-pilih-aset-0-option-a1"));
  expect(screen.getByTestId("bast-pj-0-aset-a1")).toBeInTheDocument();
  expect(screen.queryByTestId("bast-pj-pilih-aset-0")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Lepas Laptop, NUP 1" }));
  expect(screen.getByTestId("bast-pj-pilih-aset-0")).toBeInTheDocument();
});

test("pemeriksaan ulang otomasi mengirim OCC versi ringkasan dan idempotensi", async () => {
  await buka(); fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
  fireEvent.click(await screen.findByTestId("bast-portal-sinkron-b1"));
  await waitFor(() => expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/\/bast\/b1\/sinkronkan-bmn$/), {}, expect.objectContaining({ headers: { "If-Match": "4", "Idempotency-Key": expect.any(String) } })));
});

test("revisi mempertahankan daftar barang sumber yang sudah berpindah pemegang", async () => {
  await buka(); fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
  fireEvent.click(await screen.findByTestId("bast-revisi-b1"));
  expect(await screen.findByText("Barang sebelum mutasi")).toBeInTheDocument();
  expect(screen.getByTestId("bast-revisi-banner")).toBeInTheDocument();
});

test.each([false, true])("unggah bukti tidak mengesahkan tanpa centang eksplisit (lengkap=%s)", async lengkap => {
  await buka(); fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
  fireEvent.click(await screen.findByTestId("bast-unggah-bukti-b1"));
  expect(screen.getByTestId("bast-bukti-lengkap")).not.toBeChecked();
  fireEvent.change(screen.getByTestId("bast-bukti-input"), { target: { files: [new File(["pdf"], "bukti.pdf", { type: "application/pdf" })] } });
  if (lengkap) fireEvent.click(screen.getByTestId("bast-bukti-lengkap"));
  fireEvent.click(screen.getByTestId("bast-bukti-simpan"));
  await waitFor(() => expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/\/bast\/b1\/bukti$/), expect.any(FormData), expect.objectContaining({ headers: expect.objectContaining({ "If-Match": "4", "Idempotency-Key": expect.any(String) }) })));
  const fd = axios.post.mock.calls.find(([url]) => url.endsWith("/b1/bukti"))[1];
  expect(fd.get("verifikasi_lengkap")).toBe(String(lengkap));
});

test.each(["penggunaan_melekat", "operasional_unit"])("SPPBMN mengikuti penyerahan %s", async jenis => {
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  fireEvent.change(await screen.findByTestId("bast-jenis"), { target: { value: jenis } });
  expect(screen.getByTestId("bast-sppbmn")).toBeChecked();
  fireEvent.change(screen.getByTestId("bast-sppbmn-nomor"), { target: { value: " SP-01 " } });
  fireEvent.change(screen.getByTestId("bast-sppbmn-dasar"), { target: { value: "SK 123" } });
  fireEvent.change(screen.getByTestId("bast-sppbmn-tujuan"), { target: { value: "Pelayanan" } });
  await konfirmasi();
  await waitFor(() => expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/\/bast$/),
    expect.objectContaining({ jenis, sertakan_sppbmn: true, nomor_sppbmn: "SP-01", dasar_sppbmn: "SK 123",
      tujuan_sppbmn: "Pelayanan" }), expect.anything()));
});

test("SPPBMN nonaktif tidak mengirim informasi yang disembunyikan", async () => {
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  fireEvent.change(await screen.findByTestId("bast-sppbmn-nomor"), { target: { value: "SP-02" } });
  fireEvent.change(screen.getByTestId("bast-jenis"), { target: { value: "mutasi_pengguna" } });
  expect(screen.queryByTestId("bast-sppbmn")).not.toBeInTheDocument();
  fireEvent.change(screen.getByTestId("bast-jenis"), { target: { value: "penggunaan_melekat" } });
  fireEvent.click(screen.getByTestId("bast-sppbmn"));
  expect(screen.queryByTestId("bast-sppbmn-nomor")).not.toBeInTheDocument();
  await konfirmasi();
  await waitFor(() => expect(axios.post).toHaveBeenCalled());
  const body = axios.post.mock.calls.find(([url]) => url.endsWith("/bast"))[1];
  expect(body).not.toHaveProperty("sertakan_sppbmn");
  expect(body).not.toHaveProperty("nomor_sppbmn");
});

test("revisi SPPBMN mempertahankan dasar, tanpa nomor lama atau penunjukan pada pencabutan", async () => {
  bastRiwayat = { ...bast, sppbmn: { nomor: "SP-LAMA", kpb: { nama: "Ibu KPB" }, dasar: "Nota 01" },
    portal_otomasi: { ...bast.portal_otomasi, ever_applied: true, status: "selesai" } };
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
  expect(await screen.findByText(/SPPBMN SP-LAMA/)).toHaveTextContent("Ibu KPB");
  fireEvent.click(screen.getByTestId("bast-revisi-b1"));
  expect(await screen.findByTestId("bast-sppbmn-nomor")).toHaveValue("");
  expect(screen.getByTestId("bast-sppbmn-dasar")).toHaveValue("Nota 01");
  fireEvent.change(screen.getByTestId("bast-revisi-mode"), { target: { value: "mencabut" } });
  expect(screen.queryByTestId("bast-sppbmn")).not.toBeInTheDocument();
});

test("nama lama pada aset dapat ditautkan ke identitas Master sesuai NIP setelah diperiksa", async () => {
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  expect(await screen.findByTestId("bast-saran-master")).toHaveTextContent("Budi");
  expect(screen.getByTestId("bast-penerima")).toHaveValue("Pemegang");
  fireEvent.click(screen.getByText("Gunakan identitas Master Pegawai"));
  expect(screen.queryByTestId("bast-penerima")).not.toBeInTheDocument();
  await konfirmasi();
  await waitFor(() => expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/\/bast$/),
    expect.objectContaining({ pihak_kedua: expect.objectContaining({ nama: "Budi", nip: "111", pegawai_id: "p1" }) }),
    expect.anything()));
});

test("salinan di Riwayat menggunakan centang yang sama untuk pratinjau dan unduhan tanpa revisi", async () => {
  bastRiwayat = { ...bast, ttd: ttdFinal, sppbmn: { nomor: "SP-10", kpb: { nama: "KPB" } } };
  const open = jest.spyOn(window, "open").mockImplementation(() => null);
  localStorage.setItem("media_token", "media-uji");
  try {
    await buka();
    expect(screen.queryByTestId("penggunaan-pilih-pdf-a1")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
    fireEvent.click(await screen.findByTestId("bast-pilih-pdf-b1"));
    const dialog = within(await screen.findByRole("dialog", { name: "Pilih isi PDF BAST" }));
    expect(await dialog.findByTestId("bast-sppbmn")).toBeChecked();
    expect(dialog.queryByTestId("bast-sppbmn-nomor")).not.toBeInTheDocument();
    expect(dialog.getByTestId("bast-tampilkan-nilai")).toBeChecked();
    expect(dialog.getByTestId("bast-foto")).not.toBeChecked();
    for (const id of ["bast-sppbmn", "bast-foto", "bast-surat-pernyataan", "bast-tampilkan-nilai"]) {
      fireEvent.click(dialog.getByTestId(id));
    }
    fireEvent.click(dialog.getByRole("button", { name: "Pratinjau" }));
    fireEvent.click(dialog.getByRole("button", { name: "Unduh PDF" }));
    await waitFor(() => expect(downloadFileWithProgress).toHaveBeenCalledTimes(1));
    const [url, nama] = downloadFileWithProgress.mock.calls[0];
    expect(nama).toBe("Salinan_BAST-01.pdf");
    const unduhan = new URL(url, "https://example.test");
    expect(unduhan.pathname).toMatch(/\/bast\/b1\/pdf$/u);
    expect(Object.fromEntries(unduhan.searchParams)).toEqual({
      sertakan_sppbmn: "0", sertakan_foto: "1", surat_pernyataan: "1", nilai: "0",
    });
    const preview = new URL(open.mock.calls[0][0], "https://example.test");
    expect(preview.searchParams.get("pratinjau")).toBe("true");
    expect(preview.searchParams.get("token")).toBe("media-uji");
    for (const [key, value] of unduhan.searchParams) expect(preview.searchParams.get(key)).toBe(value);
    fireEvent.click(dialog.getByRole("button", { name: "Sesuai arsip" }));
    expect(dialog.getByTestId("bast-sppbmn")).toBeChecked();
    expect(dialog.getByTestId("bast-foto")).not.toBeChecked();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(await screen.findByTestId("bast-lihat-ttd-b1")).toBeInTheDocument();
    expect(axios.post).not.toHaveBeenCalled();
  } finally { open.mockRestore(); localStorage.clear(); }
});

test("detail pemegang hanya menyediakan pilihan isi PDF lewat Riwayat BAST", async () => {
  bastTerakhir = { id: "b1", nomor: "BAST-01", tanggal: "2026-10-01" };
  await buka();
  expect(screen.getByTestId("penggunaan-aset-a1")).toHaveTextContent("BAST 2026-10-01");
  expect(screen.queryByTestId("penggunaan-pilih-pdf-a1")).not.toBeInTheDocument();
  fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
  fireEvent.click(await screen.findByTestId("bast-pilih-pdf-b1"));
  const dialog = within(await screen.findByRole("dialog", { name: "Pilih isi PDF BAST" }));
  const sppbmn = await dialog.findByTestId("bast-sppbmn");
  expect(dialog.getAllByRole("checkbox")).toHaveLength(4);
  expect(dialog.getAllByText("Draf")).toHaveLength(2);
  expect(sppbmn).toBeEnabled();
  expect(sppbmn).not.toBeChecked();
  const label = dialog.getByText("SPPBMN · Tanda tangan KPB");
  expect(label).toHaveClass("line-through");
  expect(dialog.getByText("Foto barang dan serah terima")).toHaveClass("line-through");
  expect(dialog.getByText("Nilai perolehan pada PDF")).not.toHaveClass("line-through");
  fireEvent.click(label);
  expect(sppbmn).toBeChecked();
  expect(label).not.toHaveClass("line-through");
  fireEvent.click(dialog.getByTestId("bast-surat-pernyataan"));
  fireEvent.click(dialog.getByTestId("bast-foto"));
  fireEvent.click(dialog.getByRole("button", { name: "Unduh PDF" }));
  await waitFor(() => expect(downloadFileWithProgress).toHaveBeenCalledTimes(1));
  const [url] = downloadFileWithProgress.mock.calls[0];
  expect(Object.fromEntries(new URL(url, "https://example.test").searchParams)).toEqual({
    sertakan_sppbmn: "1", sertakan_foto: "1", surat_pernyataan: "1", nilai: "1",
  });
  fireEvent.click(dialog.getByRole("button", { name: "Sesuai arsip" }));
  expect(label).toHaveClass("line-through");
  expect(sppbmn).not.toBeChecked();
  fireEvent.click(dialog.getByTestId("bast-foto"));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(await screen.findByTestId("bast-pilih-pdf-b1"));
  expect(await screen.findByTestId("bast-foto")).not.toBeChecked();
  expect(axios.post).not.toHaveBeenCalled();
});

test("Riwayat tetap memperlihatkan SPPBMN yang tidak berlaku beserta alasannya", async () => {
  bastRiwayat = { ...bast, jenis: "mutasi_pengguna", alasan_sppbmn: "Hanya untuk penyerahan perorangan atau operasional." };
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
  fireEvent.click(await screen.findByTestId("bast-pilih-pdf-b1"));
  const dialog = within(await screen.findByRole("dialog", { name: "Pilih isi PDF BAST" }));
  expect(await dialog.findByTestId("bast-sppbmn")).toBeDisabled();
  expect(dialog.getByText("SPPBMN · Tanda tangan KPB")).toHaveClass("line-through");
  expect(dialog.getByText(bastRiwayat.alasan_sppbmn)).toBeVisible();
  expect(dialog.getByTestId("bast-surat-pernyataan")).toBeEnabled();
  expect(dialog.getAllByText("Draf")).toHaveLength(1);
});

test("wakil unit memakai operasional unit tanpa surat pribadi dan mengirim nama unit", async () => {
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  expect(await screen.findByRole("radio", { name: "Perorangan" })).toBeChecked();
  fireEvent.click(screen.getByTestId("bast-surat-pernyataan"));
  fireEvent.click(screen.getByRole("radio", { name: "Mewakili unit kerja" }));
  expect(screen.getByTestId("bast-jenis")).toHaveValue("operasional_unit");
  expect(screen.queryByTestId("bast-surat-pernyataan")).not.toBeInTheDocument();
  expect(screen.getByTestId("bast-sppbmn")).toBeChecked();
  expect(screen.getByTestId("bast-penerapan-final")).toHaveTextContent("atas nama unit");
  fireEvent.click(screen.getByTestId("bast-penerima-pegawai"));
  fireEvent.click(await screen.findByTestId("bast-penerima-pegawai-option-p1"));
  fireEvent.click(screen.getByTestId("bast-simpan"));
  expect(axios.post).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(/Unit kerja penerima/), { target: { value: "Direktorat X" } });
  await konfirmasi();
  await waitFor(() => expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/\/bast$/),
    expect.objectContaining({ kapasitas_penerima: "unit_kerja", unit_kerja_penerima: "Direktorat X",
      jenis: "operasional_unit", sertakan_sppbmn: true, surat_pernyataan: false, pihak_kedua: expect.objectContaining({ nip: "111" }) }),
    expect.anything()));
});

test("revisi memuat unit lama dan membersihkan kapasitas saat berganti jenis", async () => {
  bastRiwayat = { ...bast, jenis: "operasional_unit", kapasitas_penerima: "unit_kerja",
    unit_kerja_penerima: "Direktorat X", pihak_kedua: { nama: "Budi", nip: "111", jabatan: "Direktur X" } };
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-riwayat-bast"));
  fireEvent.click(await screen.findByTestId("bast-revisi-b1"));
  expect(await screen.findByRole("radio", { name: "Mewakili unit kerja" })).toBeChecked();
  expect(screen.getByLabelText(/Unit kerja penerima/)).toHaveValue("Direktorat X");
  fireEvent.change(screen.getByTestId("bast-jenis"), { target: { value: "penggunaan_melekat" } });
  expect(screen.getByRole("radio", { name: "Perorangan" })).toBeChecked();
  expect(screen.queryByLabelText(/Unit kerja penerima/)).not.toBeInTheDocument();
});

test("KPB dipilih sebagai wakil dengan penyerah lain", async () => {
  const biasa = axios.get.getMockImplementation();
  axios.get.mockImplementation(url => {
    if (url.endsWith("/pejabat/referensi")) return Promise.resolve({ data: { peran_penyerah_bast: ["kuasa_pengguna_barang", "penatausahaan_bmn"] } });
    if (url.endsWith("/pejabat")) return Promise.resolve({ data: { items: [
      { id: "k", nama: "Budi", jabatan: "Direktur X", nip: "111", peran: ["kuasa_pengguna_barang"] },
      { id: "p", nama: "Sari", jabatan: "Petugas", nip: "222", peran: ["penatausahaan_bmn"] },
    ] } });
    return biasa(url);
  });
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  fireEvent.click(await screen.findByRole("radio", { name: "Mewakili unit kerja" }));
  fireEvent.change(screen.getByLabelText(/Unit kerja penerima/), { target: { value: "Direktorat X" } });
  fireEvent.click(await screen.findByText("Pilih Budi (KPB) sebagai wakil unit"));
  expect(screen.getByTestId("bast-penerima-nip")).toHaveValue("111");
  fireEvent.change(screen.getByTestId("bast-penyerah"), { target: { value: "p" } });
  expect(screen.getByText(/KPB menandatangani BAST sekali/)).toBeInTheDocument();
  await konfirmasi();
  await waitFor(() => expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/\/bast$/),
    expect.objectContaining({ kapasitas_penerima: "unit_kerja", penyerah_atas_nama_kpb: true,
      pihak_pertama: expect.objectContaining({ nip: "222" }), pihak_kedua: expect.objectContaining({ nip: "111" }) }),
    expect.anything()));
});

test("satu NUP dapat dikoordinasikan dan dipegang oleh dua petugas berbeda", async () => {
  const biasa = axios.get.getMockImplementation();
  axios.get.mockImplementation(url => url.endsWith("/pegawai")
    ? Promise.resolve({ data: { items: [...pegawai, { id: "p3", nama: "Candra", nip: "333" },
      { id: "p4", nama: "Dedi", nip: "444" }] } }) : biasa(url));
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  fireEvent.click(await screen.findByRole("radio", { name: "Mewakili unit kerja" }));
  fireEvent.change(screen.getByLabelText(/Unit kerja penerima/), { target: { value: "Direktorat X" } });
  fireEvent.click(screen.getByTestId("bast-penerima-pegawai"));
  fireEvent.click(await screen.findByTestId("bast-penerima-pegawai-option-p1"));
  for (const i of [0, 1]) {
    fireEvent.click(screen.getByTestId("bast-pj-tambah"));
    if (!i) {
      fireEvent.change(screen.getByLabelText("Peran petugas 1"), { target: { value: "koordinator" } });
      expect(screen.getByLabelText("Cakupan koordinasi 1")).toHaveValue("semua");
      fireEvent.change(screen.getByLabelText("Cakupan koordinasi 1"), { target: { value: "pilihan" } });
    }
    fireEvent.click(screen.getByTestId(`bast-pj-pegawai-${i}`));
    fireEvent.click(await screen.findByTestId(`bast-pj-pegawai-${i}-option-p${i + 3}`));
    fireEvent.click(screen.getByTestId(`bast-pj-pilih-aset-${i}`));
    fireEvent.click(await screen.findByTestId(`bast-pj-pilih-aset-${i}-option-a1`));
  }
  expect(screen.getByTestId("ringkasan-unit")).toHaveTextContent("1 SPPBMN kolektif · 2 SPTJ");
  await konfirmasi();
  await waitFor(() => expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/\/bast$/),
    expect.objectContaining({ sertakan_sppbmn: true, surat_pernyataan: true,
      penanggung_jawab_tambahan: [
        expect.objectContaining({ peran_unit: "koordinator", cakupan_semua: false, asset_ids: ["a1"] }),
        expect.objectContaining({ peran_unit: "operasional", asset_ids: ["a1"] }),
      ] }), expect.anything()));
});

test("daftar BMN mengurutkan NUP, menyaring, dan melepas penugasan saat aset dicoret", async () => {
  const biasa = axios.get.getMockImplementation();
  const items = ["10", "2", "1"].map(n => ({ id: `a${n}`, asset_name: "Laptop", asset_code: "301", NUP: n }));
  axios.get.mockImplementation(url => url.endsWith("/penggunaan/pemegang/aset")
    ? Promise.resolve({ data: { items } }) : biasa(url));
  await buka();
  fireEvent.click(screen.getByTestId("penggunaan-buat-bast"));
  fireEvent.change(await screen.findByTestId("bast-jenis"), { target: { value: "operasional_unit" } });
  fireEvent.click(screen.getByTestId("bast-pj-tambah"));
  fireEvent.click(screen.getByTestId("bast-pj-pilih-aset-0"));
  const pj = within(screen.getByTestId("bast-pj-0"));
  expect(pj.getAllByRole("checkbox").map(el => el.dataset.testid)).toEqual(
    ["a1", "a2", "a10"].map(id => `bast-pj-pilih-aset-0-option-${id}`));
  fireEvent.change(pj.getByRole("searchbox"), { target: { value: "NUP 10" } });
  expect(pj.getAllByRole("checkbox")).toHaveLength(1);
  fireEvent.click(pj.getByTestId("bast-pj-pilih-aset-0-option-a10"));
  expect(pj.getByTestId("bast-pj-0-aset-a10")).toHaveTextContent("NUP 10");
  fireEvent.click(screen.getByTestId("bast-aset-a10"));
  expect(pj.queryByTestId("bast-pj-0-aset-a10")).toBeNull();
  expect(pj.queryByTestId("bast-pj-pilih-aset-0-option-a10")).toBeNull();
});
