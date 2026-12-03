import { act, renderHook } from "@testing-library/react";
import { useRiwayatPeta } from "../useRiwayatPeta";
import { sambungKoordinatGaris } from "../../lib/editorPeta";

test("undo dan redo menjaga isi gambar dan posisi simpan saat cabang riwayat berubah", () => {
  let fitur = ["jalan"];
  const p = renderHook(() => useRiwayatPeta(() => fitur, (isi) => { fitur = isi; }));
  act(() => p.result.current.mulai());
  expect(p.result.current.bisaMundur).toBe(false);
  act(() => { fitur = [...fitur, "ruas baru"]; p.result.current.catat(); });
  act(() => p.result.current.tandaiTersimpan(fitur));
  expect(p.result.current.berubah).toBe(false);
  act(() => p.result.current.pindah(-1));
  expect(fitur).toEqual(["jalan"]);
  expect(p.result.current.berubah).toBe(true);
  act(() => p.result.current.pindah(1));
  expect(fitur).toEqual(["jalan", "ruas baru"]);
  expect(p.result.current.berubah).toBe(false);
  act(() => {
    p.result.current.pindah(-1);
    fitur = ["jalan", "cabang lain"];
    p.result.current.catat();
  });
  expect(p.result.current.bisaMaju).toBe(false);
});

test("geser tebal berturut-turut diurungkan sebagai satu perubahan", () => {
  let tebal = 3;
  const p = renderHook(() => useRiwayatPeta(() => tebal, (isi) => { tebal = isi; }));
  act(() => {
    p.result.current.mulai();
    tebal = 4;
    p.result.current.catat("tebal");
    tebal = 7;
    p.result.current.catat("tebal");
    p.result.current.pindah(-1);
  });
  expect(tebal).toBe(3);
  act(() => p.result.current.pindah(1));
  expect(tebal).toBe(7);
});

test("sambungan kedua ujung mempertahankan urutan koordinat dan menolak titik awal yang berbeda", () => {
  const garis = [[1, 1], [2, 2]];
  expect(sambungKoordinatGaris(garis, [[2, 2], [3, 3], [4, 4]], false))
    .toEqual([[1, 1], [2, 2], [3, 3], [4, 4]]);
  expect(sambungKoordinatGaris(garis, [[1, 1], [0.5, 0.5], [0, 0]], true))
    .toEqual([[0, 0], [0.5, 0.5], [1, 1], [2, 2]]);
  expect(sambungKoordinatGaris(garis, [[2, 2], [3, 3]], true)).toBeNull();
});
