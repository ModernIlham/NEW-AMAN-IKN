import React, { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import MarkerRambuEditor from "./MarkerRambuEditor";
import { bacaMarkerRambu } from "../../lib/markerRambu";
import { siapkanIkonPin } from "../../lib/markerPin";

jest.mock("../../lib/markerPin", () => ({ siapkanIkonPin: jest.fn() }));

test("editor otomatis aktif dan menyimpan gambar daun, gambar papan, serta gaya tulisan", async () => {
  const berubah = jest.fn();
  const gambar = "data:image/png;base64,aGVsbG8=";
  siapkanIkonPin.mockResolvedValue(gambar);
  function Form() {
    const [value, setValue] = useState("");
    return <MarkerRambuEditor value={value} onChange={s => { setValue(s); berubah(s); }} />;
  }
  render(<Form />);
  expect(screen.queryByText("Gunakan desain ini")).toBeNull();
  expect(screen.queryByText("Tandai belum diatur")).toBeNull();
  expect(screen.queryByText(/PM 13 Tahun 2014/)).toBeNull();
  fireEvent.change(screen.getByLabelText("Jenis tiang"), { target: { value: "f" } });
  fireEvent.change(screen.getByLabelText("Susunan daun"), { target: { value: "kupu" } });
  fireEvent.change(screen.getByLabelText("Bentuk daun 1"), { target: { value: "segi-enam" } });
  fireEvent.change(screen.getByLabelText("Papan tambahan 1"), { target: { value: "horizontal" } });
  const file = new File(["gambar uji"], "rambu.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText("Galeri daun 1"), { target: { files: [file] } });
  await waitFor(() => expect(bacaMarkerRambu(berubah.mock.lastCall[0]).daun[0].gambar).toBe(gambar));
  fireEvent.change(screen.getByLabelText("Galeri papan 1"), { target: { files: [file] } });
  await waitFor(() => expect(bacaMarkerRambu(berubah.mock.lastCall[0]).daun[0].gambarPapan).toBe(gambar));
  fireEvent.change(screen.getByLabelText("Tulisan papan 1"), { target: { value: "KHUSUS BUS" } });
  fireEvent.change(screen.getByLabelText("Jenis huruf papan 1"), { target: { value: "tebal" } });
  fireEvent.click(screen.getByRole("button", { name: "+ Tambah daun rambu" }));

  expect(bacaMarkerRambu(berubah.mock.lastCall[0])).toMatchObject({
    tiang: "f", susunan: "kupu",
    daun: [
      { bentuk: "segi-enam", gambar, papan: "horizontal", gambarPapan: gambar, teksPapan: "KHUSUS BUS", hurufPapan: "tebal" },
      { bentuk: "mendatar", papan: "" },
    ],
  });
  expect(screen.getByTestId("marker-rambu-preview").querySelector('[data-rambu-tiang="f"][data-rambu-jumlah="2"]')).not.toBeNull();
});
