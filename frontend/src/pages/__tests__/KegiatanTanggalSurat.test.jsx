/** Formulir kegiatan: Tanggal Surat berdampingan dengan Nomor dan ikut tersimpan. */
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axios from "axios";

import ActivitySelectionPage from "../ActivitySelectionPage";

jest.mock("axios");

const KEGIATAN = {
  id: "k1", nama_kegiatan: "Inventarisasi Uji", nomor_surat: "ND-1/2026",
  tanggal_surat: "2026-01-05", kode_satker: "691778", nama_satker: "SATKER D",
  tanggal_mulai: "2026-01-01", tanggal_selesai: "2026-06-30",
  total_assets: 0, total_value: 0,
};

test("tanggal surat termuat saat edit dan terkirim saat disimpan", async () => {
  axios.get.mockImplementation((url) => Promise.resolve({
    data: String(url).endsWith("/inventory-activities") ? [KEGIATAN]
      : String(url).endsWith("/unit-kerja") ? { items: [], level_akar: 1 } : [],
  }));
  axios.put.mockResolvedValue({ data: KEGIATAN });
  render(<ActivitySelectionPage user={{ role: "admin", kode_satker: "691778" }}
    onLogout={() => {}} onSelectActivity={() => {}} onShowInfo={() => {}}
    onShowModules={() => {}} />);
  await userEvent.click(await screen.findByTitle("Edit Kegiatan"));
  const isian = await screen.findByLabelText("Tanggal Surat");
  expect(isian).toHaveValue("2026-01-05");
  fireEvent.change(isian, { target: { value: "2026-02-10" } });
  await userEvent.click(screen.getByRole("button", { name: /^(Simpan|Perbarui)/ }));
  await waitFor(() => expect(axios.put).toHaveBeenCalled());
  expect(axios.put.mock.calls[0][1]).toMatchObject(
    { nomor_surat: "ND-1/2026", tanggal_surat: "2026-02-10" });
});
