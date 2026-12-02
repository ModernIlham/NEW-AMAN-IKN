import { act, renderHook } from "@testing-library/react";
import { indeksJangkar, useJangkarDaftarAset, usePosisiDaftarAset } from "../usePosisiDaftarAset";

const baris = (...ids) => ids.map(id => ({ id }));

test.each([
  [["a", "b", "c", "d"], 1, ["c", "b", "a"], 1],
  [["a", "b", "c", "d"], 1, ["a", "c", "d"], 1],
  [["a", "b", "c", "d"], 3, ["a", "b"], 1],
  [["a", "b", "c"], 2, ["x"], 0],
  [["a", "b", "c"], 2, [], 0],
])("jangkar memakai ID, tetangga, lalu posisi valid terdekat", (lama, index, baru, hasil) => {
  expect(indeksJangkar(lama, index, baris(...baru))).toBe(hasil);
});

function virtualTest(tambahan = {}) {
  const virtualizer = {
    scrollElement: { scrollTop: 155, clientHeight: 300 },
    getVirtualItems: () => [{ index: 0, start: 0, end: 100 }, { index: 1, start: 100, end: 200 }],
    getOffsetForIndex: jest.fn(index => [index * 100, "start"]),
    scrollToOffset: jest.fn(),
  };
  const perekam = new Map();
  const daftarkan = (nama, fn) => {
    perekam.set(nama, fn);
    return () => perekam.delete(nama);
  };
  const props = { daftarkan, nama: "uji", assets: baris("a", "b", "c", "d"), virtualizer, ...tambahan };
  return { props, perekam, virtualizer, ...renderHook(useJangkarDaftarAset, { initialProps: props }) };
}

test("refresh menjaga barang terlihat dan offset intra-baris meski urutan berubah", () => {
  const p = virtualTest();
  p.perekam.get("uji").rekam();
  p.rerender({ ...p.props, assets: baris("c", "a", "b", "d") });
  expect(p.virtualizer.getOffsetForIndex).toHaveBeenCalledWith(2, "start");
  expect(p.virtualizer.scrollToOffset).toHaveBeenCalledWith(255, { behavior: "auto" });
});

test("galeri menghitung ulang indeks baris dari ID barang dan jumlah kolom", () => {
  const p = virtualTest({ columns: 2, assets: baris("a", "b", "c", "d", "e", "f") });
  p.perekam.get("uji").rekam();
  p.rerender({ ...p.props, assets: baris("c", "d", "e", "f", "a", "b") });
  expect(p.virtualizer.getOffsetForIndex).toHaveBeenCalledWith(0, "start");
  expect(p.virtualizer.scrollToOffset).toHaveBeenCalledWith(55, { behavior: "auto" });
});

test("galeri menunggu ukuran akhir sebelum memulihkan posisi setelah kembali dari peta", () => {
  const p = virtualTest({ columns: 4, siap: false });
  const jangkar = { ids: ["a", "b", "c", "d"], index: 2, offset: 16 };
  p.perekam.get("uji").pulihkan(jangkar);
  expect(p.virtualizer.scrollToOffset).not.toHaveBeenCalled();
  p.rerender({ ...p.props, columns: 2, siap: true });
  expect(p.virtualizer.scrollToOffset).toHaveBeenCalledWith(116, { behavior: "auto" });
});

test("kartu HP mencocokkan offset setelah baris yang baru muncul diukur", () => {
  const frames = [];
  const jadwal = jest.spyOn(window, "requestAnimationFrame").mockImplementation((fn) => frames.push(fn));
  const p = virtualTest({ tinggiDinamis: true });
  try {
    p.perekam.get("uji").pulihkan({ ids: ["a", "b", "c", "d"], index: 2, offset: 16 });
    expect(p.virtualizer.scrollToOffset).toHaveBeenLastCalledWith(216, { behavior: "auto" });
    p.virtualizer.scrollElement.scrollTop = 216;
    p.virtualizer.scrollElement.scrollHeight = 800;
    p.virtualizer.getOffsetForIndex.mockReturnValue([176, "start"]);
    act(() => { frames.shift()(); });
    expect(p.virtualizer.scrollToOffset).toHaveBeenLastCalledWith(192, { behavior: "auto" });
  } finally {
    p.unmount();
    jadwal.mockRestore();
  }
});

test("render biasa tidak mengambil alih gulir dan pembaruan tanpa capture tidak melompat", () => {
  const p = virtualTest();
  p.rerender({ ...p.props, assets: baris("d", "c", "b", "a") });
  expect(p.virtualizer.scrollToOffset).not.toHaveBeenCalled();
});

test("capture mengambil gulir terbaru ketika commit, bukan posisi awal request", () => {
  const p = virtualTest();
  p.virtualizer.scrollElement.scrollTop = 180;
  p.perekam.get("uji").rekam();
  p.rerender({ ...p.props, assets: baris("a", "b", "c", "d") });
  expect(p.virtualizer.scrollToOffset).toHaveBeenCalledWith(180, { behavior: "auto" });
  p.virtualizer.scrollToOffset.mockClear();
  p.rerender({ ...p.props, assets: baris("a", "c", "d") });
  expect(p.virtualizer.scrollToOffset).not.toHaveBeenCalled(); // hanya satu commit
});

test("komponen tersembunyi atau hasil kosong tidak memaksakan scroll", () => {
  const p = virtualTest();
  p.virtualizer.scrollElement.clientHeight = 0;
  p.perekam.get("uji").rekam();
  p.rerender({ ...p.props, assets: [] });
  expect(p.virtualizer.scrollToOffset).not.toHaveBeenCalled();
  p.unmount();
  expect(p.perekam.size).toBe(0);
});

test.each([false, true])("main mengompensasi panel tanpa menggandakan native scroll anchoring; native=%s", native => {
  let offset = 100;
  const mainRef = { current: { scrollTop: 500 } };
  const daftarRef = { current: { getBoundingClientRect: () => ({ top: offset }) } };
  const { result, rerender } = renderHook(() => usePosisiDaftarAset(mainRef, daftarRef));
  act(() => result.current.rekamPosisi());
  // Panel setinggi 200 hilang. Jika browser sudah mengurangi scrollTop,
  // posisi daftar relatif viewport tetap sama dan hook tidak menguranginya lagi.
  if (native) mainRef.current.scrollTop = 300;
  else offset = -100;
  rerender();
  expect(mainRef.current.scrollTop).toBe(300);
});

test("capture main tidak merekam daftar kecuali tepat sebelum pergantian data", () => {
  const { result, rerender } = renderHook(() => usePosisiDaftarAset({ current: null }, { current: null }));
  const rekam = jest.fn();
  const lepas = result.current.daftarkan("daftar", { rekam });
  result.current.rekamPosisi(); expect(rekam).not.toHaveBeenCalled();
  result.current.rekamPosisi(true); expect(rekam).toHaveBeenCalledTimes(1);
  lepas(); rerender();
  result.current.rekamPosisi(true); expect(rekam).toHaveBeenCalledTimes(1);
});

test("List dan Galeri memulihkan jangkar masing-masing setelah peta ditutup", () => {
  const mainRef = { current: { scrollTop: 85 } };
  const daftarRef = { current: {} };
  const { result, rerender } = renderHook(({ tampilan }) => usePosisiDaftarAset(mainRef, daftarRef, tampilan), {
    initialProps: { tampilan: "list" },
  });
  const jangkarList = { ids: ["a", "b"], index: 1, offset: 18 };
  const jangkarGaleri = { ids: ["c", "d"], index: 0, offset: 22 };
  const lepasList = result.current.daftarkan("tabel", { baca: () => jangkarList });
  result.current.simpanTampilan();
  lepasList();
  rerender({ tampilan: "galeri" });
  mainRef.current.scrollTop = 144;
  const pulihkanGaleri = jest.fn();
  result.current.daftarkan("galeri", { baca: () => jangkarGaleri, pulihkan: pulihkanGaleri });
  result.current.simpanTampilan();
  rerender({ tampilan: null });
  mainRef.current.scrollTop = 0;
  const pulihkanList = jest.fn();
  result.current.daftarkan("tabel", { pulihkan: pulihkanList });
  rerender({ tampilan: "list" });
  expect(mainRef.current.scrollTop).toBe(85);
  expect(pulihkanList).toHaveBeenCalledWith(jangkarList);
  expect(pulihkanGaleri).not.toHaveBeenCalled();
  rerender({ tampilan: "galeri" });
  expect(mainRef.current.scrollTop).toBe(144);
  expect(pulihkanGaleri).toHaveBeenCalledWith(jangkarGaleri);
});
