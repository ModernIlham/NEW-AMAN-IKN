/**
 * Toolbar me-mount indikator kuota versi desktop DAN HP sekaligus (satu
 * disembunyikan CSS). Dulu masing-masing mengambil datanya sendiri sehingga
 * tiap pembukaan dashboard menembak dua endpoint kuota masing-masing DUA kali.
 */
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import axios from "axios";
import TinifyQuotaIndicator, { TinifyQuotaMobile, resetKuotaBersama } from "../TinifyQuotaIndicator";

jest.mock("axios");

const kuota = {
  quotas: [{ service: "uploadcare", name: "Uploadcare", terpasang: true, used: 66, limit: 1000, remaining: 934 }],
  aktif: "uploadcare",
};

beforeEach(() => {
  resetKuotaBersama();
  axios.get.mockReset();
  axios.get.mockImplementation((url) => Promise.resolve({
    data: url.includes("pdf-") ? { quotas: [], aktif: "" } : kuota }));
});

test("dua varian ter-mount = satu request per endpoint, angka sama di keduanya", async () => {
  render(<><TinifyQuotaIndicator /><TinifyQuotaMobile /></>);
  await waitFor(() => expect(screen.getByTestId("kuota-indikator")).toHaveTextContent("934"));
  expect(screen.getByTestId("kuota-indikator-hp")).toHaveTextContent("934");
  const urls = axios.get.mock.calls.map(([u]) => u);
  expect(urls.filter((u) => u.endsWith("/compression-quotas") && !u.includes("pdf-"))).toHaveLength(1);
  expect(urls.filter((u) => u.endsWith("/pdf-compression-quotas"))).toHaveLength(1);
});

test("kegagalan total tidak di-cache: mount berikutnya mencoba lagi", async () => {
  axios.get.mockRejectedValue(new Error("offline"));
  const { unmount } = render(<TinifyQuotaIndicator />);
  await waitFor(() => expect(axios.get).toHaveBeenCalledTimes(2));
  unmount();
  axios.get.mockImplementation((url) => Promise.resolve({
    data: url.includes("pdf-") ? { quotas: [], aktif: "" } : kuota }));
  render(<TinifyQuotaIndicator />);
  await waitFor(() => expect(screen.getByTestId("kuota-indikator")).toHaveTextContent("934"));
  expect(axios.get).toHaveBeenCalledTimes(4);
});

test("Tinify beberapa kunci = SATU bar bernama 'Tinify' dengan satu ruas per kunci", () => {
  const { PanelKuota } = require("../TinifyQuotaIndicator");
  const ruas = (urutan, used) => ({ urutan, akhiran_kunci: "", used, limit: 500, remaining: 500 - used,
                                    status: "ok", tersedia: true });
  const tinify = { service: "tinify", name: "Tinify", terpasang: true, used: 401, limit: 2000,
                   remaining: 1599, status: "ok",
                   segmen: [ruas(1, 401), ruas(2, 0), ruas(3, 0), ruas(4, 0)] };
  render(<PanelKuota imageQuotas={[tinify]} pdfQuotas={[]} aktifGambar="tinify" aktifPdf="" />);
  const baris = screen.getByTestId("kuota-baris-tinify");
  expect(baris).toHaveTextContent("Tinify");
  expect(baris).toHaveTextContent("1599/2000");
  expect(screen.getAllByTestId(/^kuota-ruas-/)).toHaveLength(4);
  // Ruas pertama terisi 80,2 % (401/500); ruas lain kosong.
  expect(screen.getByTestId("kuota-ruas-1").firstChild).toHaveStyle("width: 80.2%");
  expect(screen.getByTestId("kuota-ruas-2").firstChild).toHaveStyle("width: 0%");
});
