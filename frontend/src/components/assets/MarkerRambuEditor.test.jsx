import React, { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import MarkerRambuEditor from "./MarkerRambuEditor";
import { bacaMarkerRambu } from "../../lib/markerRambu";
import { siapkanIkonPin } from "../../lib/markerPin";

jest.mock("../../lib/markerPin", () => ({ ...jest.requireActual("../../lib/markerPin"), siapkanIkonPin: jest.fn() }));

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
  fireEvent.change(screen.getByLabelText("Unggah galeri daun 1"), { target: { files: [file] } });
  await waitFor(() => expect(bacaMarkerRambu(berubah.mock.lastCall[0]).daun[0].gambar).toBe(gambar));
  fireEvent.change(screen.getByLabelText("Unggah galeri papan 1"), { target: { files: [file] } });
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

test("foto tersimpan dipilih melalui strip foto aset dan outline bisa diubah", async () => {
  const gambar = "data:image/png;base64,aGVsbG8=";
  const foto = new Blob(["foto"], { type: "image/jpeg" });
  siapkanIkonPin.mockResolvedValue(gambar);
  const fetchSebelum = global.fetch;
  global.fetch = jest.fn().mockResolvedValue({ ok: true, blob: () => Promise.resolve(foto) });
  try {
    function Form() {
      const [value, setValue] = useState("");
      return <MarkerRambuEditor value={value} onChange={setValue} fotoAset={[{ src: "/foto/2", thumbnail: gambar }]} />;
    }
    render(<Form />);
    fireEvent.click(screen.getByText("Pilih dari foto aset"));
    const pilihanFoto = screen.getByRole("button", { name: "Foto aset 1 untuk galeri daun 1" });
    expect(pilihanFoto.getAttribute("aria-pressed")).toBe("false");
    expect(pilihanFoto.querySelector("img").classList.contains("opacity-45")).toBe(true);
    fireEvent.click(pilihanFoto);
    await waitFor(() => expect(siapkanIkonPin).toHaveBeenCalledWith(foto, expect.objectContaining({ fotoAset: true })));
    expect(global.fetch).toHaveBeenCalledWith("/foto/2");
    const preview = screen.getByTestId("marker-rambu-preview");
    await waitFor(() => expect(preview.querySelector("image").getAttribute("href")).toBe(gambar));
    expect(pilihanFoto.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByLabelText("Outline luar daun 1"));
    fireEvent.change(screen.getByLabelText("Warna outline luar daun 1"), { target: { value: "#ffff00" } });
    expect(preview.querySelector('[data-rambu-outline-luar][stroke="#ffff00"]')).not.toBeNull();
    fireEvent.change(screen.getByLabelText("Warna outline daun 1"), { target: { value: "#f43f5e" } });
    expect(preview.querySelector('[stroke="#f43f5e"]')).not.toBeNull();
    fireEvent.click(screen.getByLabelText("Outline daun 1"));
    expect(preview.querySelector('[stroke="#f43f5e"]')).toBeNull();
    expect(preview.querySelector('[data-rambu-outline-luar][stroke="#ffff00"]')).not.toBeNull();
    expect(preview.querySelector("image").getAttribute("href")).toBe(gambar);
  } finally {
    global.fetch = fetchSebelum;
  }
});
