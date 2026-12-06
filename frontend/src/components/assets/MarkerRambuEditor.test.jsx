import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import MarkerRambuEditor from "./MarkerRambuEditor";
import { bacaMarkerRambu } from "../../lib/markerRambu";

test("form menyimpan dua daun berbeda dan papan tambahan pada tiang gawang", () => {
  const berubah = jest.fn();
  function Form() {
    const [value, setValue] = useState("");
    return <MarkerRambuEditor value={value} onChange={s => { setValue(s); berubah(s); }} />;
  }
  render(<Form />);
  fireEvent.change(screen.getByLabelText("Jenis tiang"), { target: { value: "gawang" } });
  fireEvent.change(screen.getByLabelText("Jumlah tiang penyangga"), { target: { value: "3" } });
  fireEvent.change(screen.getByLabelText("Daun rambu 1"), { target: { value: "parkir" } });
  fireEvent.change(screen.getByLabelText("Papan tambahan 1"), { target: { value: "horizontal" } });
  fireEvent.click(screen.getByRole("button", { name: "+ Tambah daun rambu" }));

  expect(screen.queryByRole("button", { name: "+ Tambah daun rambu" })).toBeNull();
  expect(bacaMarkerRambu(berubah.mock.lastCall[0])).toMatchObject({
    tiang: "gawang", penyangga: 3,
    daun: [{ jenis: "parkir", papan: "horizontal" }, { jenis: "jurusan", papan: "" }],
  });
  const preview = screen.getByTestId("marker-rambu-preview");
  expect(preview.querySelector('[data-rambu-tiang="gawang"][data-rambu-jumlah="2"]')).not.toBeNull();
  expect(screen.getByLabelText("Daun rambu 1")).toHaveValue("parkir");
});
