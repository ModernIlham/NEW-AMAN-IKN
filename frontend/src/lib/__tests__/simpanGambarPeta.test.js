import "../../uji/indexedDB";
import { bacaDrafGambar, dataGambar, gabungGambar, tulisDrafGambar } from "../simpanGambarPeta";

const titik = (id, x) => ({ id, tipe: "titik", geometri: { type: "Point", coordinates: [x, 0] } });
const asal = dataGambar({ nama: "Ruas", version: 1, fitur: [titik("a", 1), titik("b", 2)] });

test("gabungkan objek berbeda dan pertahankan urutan objek server", () => {
  const lokal = { ...asal, fitur: [titik("a", 4), titik("b", 2), titik("c", 3)] };
  const server = { ...asal, version: 2, nama: "Ruas baru", fitur: [titik("b", 8), titik("a", 1)] };
  const hasil = gabungGambar(asal, lokal, server);
  expect(hasil.konflik).toEqual([]);
  expect(hasil.data).toMatchObject({ version: 2, nama: "Ruas baru",
    fitur: [titik("b", 8), titik("a", 4), titik("c", 3)] });
});

test("potongan terhenti jika sumber telah dihapus, pilihan lokal memuat seluruh hasil potong", () => {
  const lokal = { ...asal, fitur: [titik("a", 4), titik("c", 3), titik("b", 2)] };
  const server = { ...asal, version: 2, fitur: [titik("b", 8)] };
  const bentrok = gabungGambar(asal, lokal, server);
  expect(bentrok.konflik).toEqual([{ id: "a", nama: "a", sisiLokal: "Diubah", sisiServer: "Dihapus" }]);
  expect(gabungGambar(asal, lokal, server, true).data.fitur).toMatchObject([titik("b", 8), titik("a", 4), titik("c", 3)]);
});

test("respons simpan hilang: perubahan yang sudah diterapkan server dikenali walau koordinat dibulatkan", () => {
  const lokal = { ...asal, fitur: [titik("a", 3.123456721), titik("b", 2)] };
  const server = { ...asal, version: 2, fitur: [titik("a", 3.1234567), titik("b", 2)] };
  expect(gabungGambar(asal, lokal, server)).toMatchObject({ konflik: [], samaDenganServer: true });
});

test("satu tab tidak dapat menimpa atau menghapus draf baru milik tab lain", async () => {
  const kunci = "u1/s1/l1";
  const draft = { revisi: "ra", asal, lokal: asal };
  expect(await tulisDrafGambar(kunci, null, draft)).toBe(true);
  expect(await tulisDrafGambar(kunci, null, { ...draft, revisi: "rb" })).toBe(false);
  expect(await tulisDrafGambar(kunci, "ra", { ...draft, revisi: "rc" })).toBe(true);
  expect(await tulisDrafGambar(kunci, "ra", null)).toBe(false);
  expect(await bacaDrafGambar(kunci)).toMatchObject({ revisi: "rc" });
  expect(await bacaDrafGambar("u2/s1/l1")).toBeUndefined();
});
