import React, { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import MarkerRambuEditor from "./MarkerRambuEditor";
import { bacaMarkerRambu } from "../../lib/markerRambu";
import { muatGaleriBersama } from "../../lib/galeriRambu";
import { siapkanIkonPin } from "../../lib/markerPin";

jest.mock("../../lib/galeriRambu", () => ({ ...jest.requireActual("../../lib/galeriRambu"), muatGaleriBersama: jest.fn() }));

jest.mock("../../lib/markerPin", () => ({ ...jest.requireActual("../../lib/markerPin"), siapkanIkonPin: jest.fn() }));

test.each([
  ["tunggal", "standar", 2],
  ["f", "standar", 2],
  ["tunggal", "kupu", 2],
  ["f", "kupu", 2],
  ["gawang", "standar", 2],
  ["gawang", "standar", 3],
])("menukar daun pada tiang %s susunan %s dengan %i daun", (tiang, susunan, jumlah) => {
  const ubah = jest.fn();
  const value = JSON.stringify({
    v: 1, mode: "rambu", tiang, susunan, lengan: "kiri",
    daun: [
      { jenis: "stop", arahMuka: 0, papan: "vertikal", teksPapan: "Berhenti" },
      { jenis: "jurusan", arahMuka: 180, papan: "horizontal" },
      ...(jumlah === 3 ? [{ jenis: "parkir", arahMuka: 90 }] : []),
    ],
  });
  function Form() {
    const [desain, setDesain] = useState(value);
    return <MarkerRambuEditor value={desain} onChange={next => { setDesain(next); ubah(next); }} />;
  }
  render(<Form />);
  if (jumlah === 2) {
    const tukar = screen.getByRole("button", { name: "Tukar posisi daun 1 dan 2" });
    expect(tukar.textContent).toBe("");
    const baris = tiang === "gawang"
      ? screen.getByLabelText("Jumlah tiang penyangga").parentElement.parentElement
      : screen.getByText("Daun 1");
    expect(screen.queryByLabelText("Susunan daun")).toBeNull();
    expect(baris).toContainElement(tukar);
    const mendatar = tiang === "gawang" || susunan === "kupu";
    expect(screen.getByText(mendatar ? "Kiri" : "Atas")).toBeVisible();
    expect(screen.getByText(mendatar ? "Kanan" : "Bawah")).toBeVisible();
    fireEvent.click(tukar);
  } else {
    fireEvent.change(screen.getByLabelText("Tukar posisi daun 1"), { target: { value: "2" } });
  }
  const awal = bacaMarkerRambu(value).daun;
  const tujuan = jumlah - 1;
  const akhir = [...awal];
  [akhir[0], akhir[tujuan]] = [akhir[tujuan], akhir[0]];
  const sesudah = bacaMarkerRambu(ubah.mock.lastCall[0]);
  expect(sesudah.daun).toEqual(akhir);
  expect(sesudah).toMatchObject({ tiang, susunan, lengan: bacaMarkerRambu(value).lengan });
  const daunPreview = screen.getByTestId("marker-rambu-preview").querySelectorAll("[data-rambu-daun]");
  expect(Array.from(daunPreview, el => el.dataset.rambuDaun)).toEqual(akhir.map(daun => daun.jenis));
});

test("editor otomatis aktif dan menyimpan gambar daun, gambar papan, serta gaya tulisan", async () => {
  const berubah = jest.fn();
  const gambar = "data:image/png;base64,aGVsbG8=";
  siapkanIkonPin.mockResolvedValue(gambar);
  function Form() {
    const [value, setValue] = useState("");
    return <MarkerRambuEditor template value={value} onChange={s => { setValue(s); berubah(s); }} />;
  }
  render(<Form />);
  expect(screen.queryByText("Gunakan desain ini")).toBeNull();
  expect(screen.queryByText("Tandai belum diatur")).toBeNull();
  expect(screen.queryByText(/PM 13 Tahun 2014/)).toBeNull();
  fireEvent.change(screen.getByLabelText("Jenis tiang"), { target: { value: "f" } });
  expect(screen.queryByLabelText("Susunan daun")).toBeNull();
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
  fireEvent.change(screen.getByLabelText("Susunan daun"), { target: { value: "kupu" } });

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

test("arah utara disimpan dan mengosongkan arah menghapus kompas dari pratinjau", () => {
  const berubah = jest.fn();
  function Form() {
    const [value, setValue] = useState("");
    return <MarkerRambuEditor value={value} onChange={s => { setValue(s); berubah(s); }} />;
  }
  render(<Form />);
  const tombol = screen.getByRole("button", { name: /Arah muka daun 1/ });
  fireEvent.click(tombol);
  const bidang = screen.getByRole("slider", { name: "Bidik arah muka daun 1" });
  bidang.getBoundingClientRect = () => ({ left: 10, top: 30, width: 240, height: 240 });
  fireEvent.click(bidang, { clientX: 130, clientY: 150 });
  expect(berubah).not.toHaveBeenCalled();
  fireEvent(bidang, new MouseEvent("pointermove", { bubbles: true, clientX: 190, clientY: 90 }));
  expect(bidang).toHaveAttribute("aria-valuetext", "45° Timur Laut");
  expect(berubah).not.toHaveBeenCalled();
  fireEvent.click(bidang, { clientX: 130, clientY: 80 });
  expect(JSON.parse(berubah.mock.lastCall[0]).daun[0].arahMuka).toBe(0);
  expect(screen.getByRole("img", { name: /0° Utara/ })).toBeInTheDocument();
  expect(tombol).toHaveTextContent("0° Utara");
  fireEvent.click(tombol);
  fireEvent.keyDown(screen.getByRole("slider"), { key: "Escape" });
  expect(berubah).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Hapus arah muka daun 1" }));
  expect(JSON.parse(berubah.mock.lastCall[0]).daun[0]).not.toHaveProperty("arahMuka");
  expect(screen.queryByRole("img", { name: /arah muka rambu/i })).toBeNull();
});

test("galeri bersama menyimpan ID foto dan hak pengelolaan hanya tampil di galeri daun", async () => {
  const id = "b".repeat(64);
  muatGaleriBersama.mockResolvedValue({ foto: [{ id, nama: "Simpang" }], boleh_kelola: true });
  const ubah = jest.fn();
  render(<MarkerRambuEditor value={JSON.stringify({
    v: 1, mode: "rambu", tiang: "tunggal", daun: [{ bentuk: "kotak", papan: "horizontal" }],
  })} onChange={ubah} />);
  const [daun, papan] = screen.getAllByText("Galeri rambu", { exact: false }).filter(e => e.tagName === "SUMMARY");
  // Toggle asli pada details mengubah status open sebelum mengirim event.
  daun.parentElement.open = true;
  papan.parentElement.open = true;
  fireEvent(daun.parentElement, new Event("toggle", { bubbles: true }));
  fireEvent(papan.parentElement, new Event("toggle", { bubbles: true }));
  fireEvent.click(await screen.findByRole("button", { name: "Pilih Simpang untuk galeri daun 1" }));
  expect(bacaMarkerRambu(ubah.mock.lastCall[0]).daun[0]).toMatchObject({ galeri: id, gambar: "" });
  expect(screen.getAllByRole("button", { name: "Tambah ke galeri rambu" })).toHaveLength(1);
});

test("sakelar sampul dan rambu menjaga desain satu daun tanpa kontrol pasangan", () => {
  const ubah = jest.fn();
  function Form() {
    const [desain, setDesain] = useState(JSON.stringify({
      v: 1, mode: "rambu", tiang: "f", susunan: "kupu", daun: [{ jenis: "stop", arahMuka: 90 }],
    }));
    return <MarkerRambuEditor value={desain} onChange={nilai => { setDesain(nilai); ubah(nilai); }} />;
  }
  render(<Form />);
  const khusus = screen.getByRole("button", { name: "Khusus rambu" });
  const sampul = screen.getByRole("button", { name: "Foto sampul standar" });
  fireEvent.click(khusus);
  expect(ubah).not.toHaveBeenCalled();
  expect(screen.queryByText("Balik susunan daun")).toBeNull();
  expect(screen.queryByLabelText("Susunan daun")).toBeNull();
  expect(screen.queryByRole("button", { name: "Balik sisi daun" })).toBeNull();
  fireEvent.click(sampul);
  expect(sampul).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByTestId("marker-rambu-preview")).toBeNull();
  fireEvent.click(khusus);
  expect(khusus).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByTestId("marker-rambu-preview")).toBeVisible();
  expect(bacaMarkerRambu(ubah.mock.lastCall[0])).toMatchObject({
    gayaFoto: "rambu", susunan: "kupu", lengan: "kanan", daun: [{ jenis: "stop", arahMuka: 90 }],
  });
});
