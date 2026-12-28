import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import axios from "axios";
import PenggunaanPage from "../PenggunaanPage";

jest.mock("axios");
jest.mock("sonner", () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
const rows = Array.from({ length: 35 }, (_, n) => ({ id: `psp-${n + 1}`,
  asset_code: "3999901777", NUP: String(n + 1), asset_name: `Laptop NUP ${n + 1}` }));
beforeEach(() => {
  jest.useFakeTimers(); jest.clearAllMocks(); localStorage.clear();
  axios.get.mockImplementation((url, config) => {
    if (url.endsWith("/assets")) {
      const { page, page_size: size, nup } = config.params;
      const all = nup ? rows.filter(a => a.NUP === String(Number(nup))) : rows;
      return Promise.resolve({ data: { items: all.slice((page - 1) * size, page * size), total: all.length, total_pages: Math.ceil(all.length / size) } });
    }
    return Promise.resolve({ data: { items: [] } });
  });
  axios.post.mockResolvedValue({ data: { id: "new-sk" } });
});
afterEach(() => jest.useRealTimers());
async function tick() { await act(async () => { jest.advanceTimersByTime(350); }); }

test("Catat SK preserves choices from page 1 and NUP 35 on page 2, then saves the right asset IDs", async () => {
  render(<PenggunaanPage user={{ role: "admin", id: "user", kode_satker: "A" }} />);
  await act(async () => {});
  fireEvent.click(screen.getByTestId("penggunaan-psp-tambah"));
  fireEvent.change(screen.getByTestId("penggunaan-psp-cari"), { target: { value: "3999901777" } }); await tick();
  fireEvent.click(screen.getByTestId("penggunaan-psp-cari-pilih-psp-1"));
  expect(screen.getByTestId("penggunaan-psp-cari")).toHaveValue("3999901777");
  fireEvent.click(screen.getByRole("button", { name: "Halaman aset berikutnya" })); await tick();
  fireEvent.click(screen.getByTestId("penggunaan-psp-cari-pilih-psp-35"));
  fireEvent.change(screen.getByTestId("penggunaan-psp-cari-nup"), { target: { value: "1" } }); await tick();
  expect(screen.getByTestId("penggunaan-psp-cari-pilih-psp-1")).toBeDisabled();
  expect(screen.queryByTestId("penggunaan-psp-cari-pilih-psp-11")).not.toBeInTheDocument();
  fireEvent.change(screen.getByTestId("penggunaan-psp-nomor"), { target: { value: "SK-1" } });
  fireEvent.click(screen.getByTestId("penggunaan-psp-simpan"));
  await act(async () => {});
  expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/\/penggunaan\/psp$/), expect.objectContaining({
    nomor_sk: "SK-1", asset_ids: ["psp-1", "psp-35"],
  }));
});

async function bukaUsulan(lampiran = []) {
  const sk = { id: "u1", jenis: "psp", status_pengajuan: "diajukan", lampiran,
    sk_terarsip: lampiran.some(l => l.jenis === "sk_psp") };
  const get = axios.get.getMockImplementation();
  axios.get.mockImplementation((url, config) => url.endsWith("/penggunaan/psp")
    ? Promise.resolve({ data: { items: [sk] } }) : get(url, config));
  render(<PenggunaanPage user={{ role: "admin", id: "user", kode_satker: "A" }} />);
  await act(async () => {});
}

test("Tetapkan mengirim nomor, tanggal dan SK dalam satu permintaan", async () => {
  await bukaUsulan();
  axios.post.mockResolvedValueOnce({ data: { status_pengajuan: "ditetapkan" } });
  fireEvent.click(screen.getByTestId("penggunaan-psp-tetapkan-u1"));
  fireEvent.change(screen.getByTestId("psp-tetapkan-nomor"), { target: { value: " KEP-1 " } });
  fireEvent.change(screen.getByLabelText("Tanggal SK"), { target: { value: "2025-01-05" } });
  const pdf = new File(["%PDF-1.4"], "SK.pdf", { type: "application/pdf" });
  fireEvent.change(screen.getByTestId("psp-tetapkan-file"), { target: { files: [pdf] } });
  fireEvent.click(screen.getByTestId("psp-tetapkan-simpan"));
  await act(async () => {});
  expect(axios.post).toHaveBeenCalledTimes(1);
  const [url, body, config] = axios.post.mock.calls[0];
  expect(url).toMatch(/psp\/u1\/tetapkan$/);
  expect(body.get("file")).toBe(pdf);
  expect(body.get("nomor_sk")).toBe("KEP-1");
  expect(body.get("tanggal_sk")).toBe("2025-01-05");
  expect(config.timeout).toBeGreaterThan(20000);
  expect(screen.queryByTestId("psp-tetapkan-simpan")).not.toBeInTheDocument();
});

test("SK lama dipakai tanpa unggah ulang dan hasil dibaca setelah waktu tunggu habis", async () => {
  await bukaUsulan([{ jenis: "sk_psp", filename: "Arsip.pdf", file_id: "lama" }]);
  fireEvent.click(screen.getByTestId("penggunaan-psp-tetapkan-u1"));
  expect(screen.getByText("Arsip.pdf")).toBeVisible();
  fireEvent.change(screen.getByTestId("psp-tetapkan-nomor"), { target: { value: "SK-2" } });
  fireEvent.change(screen.getByLabelText("Tanggal SK"), { target: { value: "2025-01-05" } });
  axios.post.mockRejectedValueOnce({ code: "ECONNABORTED" });
  axios.get.mockResolvedValueOnce({ data: { status_pengajuan: "ditetapkan", sk_terarsip: true,
    nomor_sk: "SK-2", tanggal_sk: "2025-01-05" } });
  fireEvent.click(screen.getByTestId("psp-tetapkan-simpan"));
  await act(async () => {});
  expect(axios.post.mock.calls[0][1].has("file")).toBe(false);
  expect(axios.get).toHaveBeenCalledWith(expect.stringMatching(/psp\/u1\/hasil$/));
  expect(screen.queryByTestId("psp-tetapkan-simpan")).not.toBeInTheDocument();
});

test("Unggah Berkas memakai tenggat unggah dan menampilkan arsip yang dikembalikan", async () => {
  await bukaUsulan();
  fireEvent.click(screen.getByTestId("penggunaan-psp-lampiran-u1"));
  await tick();
  fireEvent.change(screen.getByTestId("psp-lampiran-jenis"), { target: { value: "sk_psp" } });
  const pdf = new File(["%PDF-1.4"], "Lampiran.pdf", { type: "application/pdf" });
  axios.post.mockResolvedValueOnce({ data: { lampiran: [{ jenis: "sk_psp", filename: pdf.name, file_id: "baru" }] } });
  fireEvent.change(screen.getByTestId("psp-lampiran-file"), { target: { files: [pdf] } });
  await act(async () => {});
  const [url, body, config] = axios.post.mock.calls[0];
  expect(url).toMatch(/psp\/u1\/lampiran$/);
  expect(body.get("jenis")).toBe("sk_psp");
  expect(config.timeout).toBeGreaterThan(20000);
  expect(screen.getByText(pdf.name)).toBeVisible();
});
