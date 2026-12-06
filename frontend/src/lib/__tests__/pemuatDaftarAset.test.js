import axios from "axios";
import { toast } from "sonner";
import { clearSnapshot, getSnapshotAssets, getSnapshotPage, snapshotMeta, isSnapshotExpired } from "../offlineSnapshot";
import { buatPemuatDaftarAset } from "../pemuatDaftarAset";
import { buatPenjagaPermintaan, HASIL_USANG } from "@/hooks/usePenjagaPermintaan";

jest.mock("axios", () => ({ get: jest.fn() }));
jest.mock("sonner", () => ({ toast: { error: jest.fn() } }));
jest.mock("../offlineSnapshot", () => ({
  clearSnapshot: jest.fn(), getSnapshotPage: jest.fn(), getSnapshotAssets: jest.fn(), snapshotMeta: jest.fn(), isSnapshotExpired: jest.fn(),
}));

function tertunda() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
const respons = (id, page = 1) => ({ data: { items: [{ id }], total: 20, total_pages: 10, page } });
const giliran = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

function layar(tambahan = {}) {
  const penjaga = buatPenjagaPermintaan();
  penjaga.aktifkan("A");
  const state = { Assets: [], MobileAssets: [{ id: "awal" }], MobileLoading: false };
  const k = {
    activity: { id: "kegiatan-a" }, pagedSnapshot: false, filters: {}, isOnlineRef: { current: true },
    getPendingItems: jest.fn(() => []), serverHasPendingRow: (a, b) => a.id === b.id,
    filterSnapshotRows: jest.fn(rows => rows), sortSnapshotRows: jest.fn(rows => rows),
    buildFilterParams: jest.fn(p => p.append("condition", "Baik")),
    mobileLoading: null, mobileCurrentPage: 2, mobileFirstPage: 2,
    totalPages: 10, pageSize: 2, debouncedSearch: "meja", filterCategory: [], sortBy: "newest",
    penjaga, lingkupPermintaan: "A", ...tambahan,
  };
  const nama = ["Assets", "TotalItems", "TotalPages", "CurrentPage", "Stats", "MobileAssets",
    "MobileCurrentPage", "MobileFirstPage", "MobileLoading", "OfflineLastSync", "OfflineServed", "LoadingMessage"];
  for (const n of nama) k[`set${n}`] = jest.fn(v => { state[n] = typeof v === "function" ? v(state[n]) : v; });
  return { k, state, ...buatPemuatDaftarAset(k) };
}
const muat = (p, page = 1, preserve = false) => p.doFetch(page, 2, "meja", [], "newest", false, preserve);

beforeEach(() => {
  jest.resetAllMocks();
  getSnapshotAssets.mockResolvedValue(null);
  snapshotMeta.mockResolvedValue({ lastSync: "waktu-cache" });
  isSnapshotExpired.mockReturnValue(false);
});

test.each([false, true])("muat ulang %s tidak memundurkan versi WS/simpan yang sudah tampil", async luring => {
  const p = layar({ isOnlineRef: { current: !luring } });
  const baru = { id: "aset", version: 8, asset_name: "Terbaru" };
  p.state.Assets = [baru]; p.state.MobileAssets = [baru];
  const lama = { ...baru, version: 7, asset_name: "Lama" };
  axios.get.mockResolvedValue({ data: { items: [lama], total: 1, total_pages: 1, page: 1 } });
  getSnapshotAssets.mockResolvedValue([lama]);
  await muat(p);
  expect(p.state.Assets).toEqual([baru]);
  expect(p.state.MobileAssets).toEqual([baru]);
});

test("respons daftar mempertahankan edit yang masih antre tanpa mengubah filter/urutan", async () => {
  const p = layar();
  const lokal = { id: "aset", version: 5, asset_name: "Edit lokal" };
  p.state.Assets = [lokal]; p.state.MobileAssets = [lokal];
  p.k.getPendingItems.mockReturnValue([{ isEdit: true, editId: "aset", payload: { asset_name: "Edit lokal" } }]);
  axios.get.mockResolvedValue({ data: { items: [{ id: "lain" }, { id: "aset", version: 6, asset_name: "Rekan" }], total: 2, total_pages: 1, page: 1 } });
  await muat(p);
  expect(p.state.Assets).toEqual([{ id: "lain" }, lokal]);
  expect(p.state.MobileAssets).toEqual([{ id: "lain" }, lokal]);
});

test.each([false, true])("daftar A tidak menimpa B yang selesai dahulu; gagal A=%s", async gagal => {
  const a = tertunda(), b = tertunda();
  axios.get.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const p = layar();
  const lama = muat(p), baru = muat(p, 2);
  b.resolve(respons("baru", 2));
  await baru;
  const stateBaru = { ...p.state };
  if (gagal) a.reject(new Error("lama")); else a.resolve(respons("lama"));
  expect(await lama).toBe(HASIL_USANG);
  expect(p.state).toEqual(stateBaru);
  expect(getSnapshotAssets).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
});

test.each(["lingkup", "unmount"])("respons ditolak setelah %s meski belum ada request pengganti", async sebab => {
  const a = tertunda(); axios.get.mockReturnValue(a.promise);
  const p = layar(); const lama = muat(p);
  if (sebab === "lingkup") p.k.penjaga.aktifkan("B"); else p.k.penjaga.tutup();
  a.resolve(respons("lama"));
  expect(await lama).toBe(HASIL_USANG);
  expect(p.k.setAssets).not.toHaveBeenCalled();
  expect(await muat(p)).toBe(HASIL_USANG); // closure A juga tidak boleh mulai lagi
  expect(axios.get).toHaveBeenCalledTimes(1);
});

test("statistik terakhir menang, perakit parameter daftar dan statistik sama", async () => {
  const a = tertunda(), b = tertunda();
  axios.get.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise).mockResolvedValueOnce(respons("aset"));
  const p = layar();
  const lama = p.doFetchStats("lama"), baru = p.doFetchStats("baru");
  b.resolve({ data: { total_assets: 2, total_value: 1000 } }); await baru;
  a.resolve({ data: { total_assets: 999 } }); expect(await lama).toBe(HASIL_USANG);
  expect(p.state.Stats.totalAssets).toBe(2);
  await muat(p);
  expect(p.k.buildFilterParams).toHaveBeenCalledTimes(3);
  for (const [url] of axios.get.mock.calls) {
    expect(url).toContain("condition=Baik");
    expect(url).toContain("activity_id=kegiatan-a");
  }
});

test.each(["baris", "metadata"])("snapshot %s yang tertunda tidak mengubah state sesudah lingkup berganti", async tahap => {
  const d = tertunda();
  if (tahap === "baris") getSnapshotAssets.mockReturnValue(d.promise);
  else { getSnapshotAssets.mockResolvedValue([{ id: "cache" }]); snapshotMeta.mockReturnValue(d.promise); }
  const p = layar({ isOnlineRef: { current: false } });
  const lama = muat(p); await giliran();
  expect(p.k.setAssets).not.toHaveBeenCalled(); // metadata harus siap sebelum commit
  p.k.penjaga.aktifkan("B");
  d.resolve(tahap === "baris" ? [{ id: "cache" }] : { lastSync: "lama" });
  expect(await lama).toBe(HASIL_USANG);
  expect(p.k.setAssets).not.toHaveBeenCalled();
  expect(p.k.setOfflineServed).not.toHaveBeenCalled();
  expect(axios.get).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
});

test("metadata fallback kedua yang usang tidak memunculkan toast kegagalan", async () => {
  const d = tertunda();
  axios.get.mockRejectedValue(new Error("jaringan"));
  snapshotMeta.mockResolvedValueOnce(null).mockReturnValueOnce(d.promise);
  const p = layar(); const lama = muat(p);
  for (let i = 0; i < 5; i++) await giliran();
  expect(snapshotMeta).toHaveBeenCalledTimes(2);
  p.k.penjaga.aktifkan("B"); d.resolve(null);
  expect(await lama).toBe(HASIL_USANG);
  expect(toast.error).not.toHaveBeenCalled();
});

test("snapshot mengembalikan baris Simpan Lanjut dan membatalkan statistik daring tertunda", async () => {
  const stat = tertunda(); axios.get.mockReturnValue(stat.promise);
  const p = layar(); const statistik = p.doFetchStats("");
  p.k.isOnlineRef.current = false;
  getSnapshotAssets.mockResolvedValue([{ id: "cache", purchase_price: 50 }]);
  expect(await muat(p)).toEqual([{ id: "cache", purchase_price: 50 }]);
  expect(p.state.Stats.totalAssets).toBe(1);
  stat.resolve({ data: { total_assets: 999 } });
  expect(await statistik).toBe(HASIL_USANG);
  expect(p.state.Stats.totalAssets).toBe(1);
  expect(p.state.OfflineLastSync).toBe("waktu-cache");
});

test.each([false, true])("preserveMobile berlaku juga setelah clamp; offline=%s", async offline => {
  const p = layar({ isOnlineRef: { current: !offline } });
  if (offline) getSnapshotAssets.mockResolvedValue([{ id: "cache" }]);
  else axios.get.mockResolvedValueOnce({ data: { items: [], total: 1, total_pages: 1 } }).mockResolvedValueOnce(respons("server"));
  await muat(p, 9, true);
  expect(p.state.CurrentPage).toBe(1);
  expect(p.state.MobileAssets).toEqual([{ id: "awal" }]);
  expect(p.k.setMobileCurrentPage).not.toHaveBeenCalled();
  expect(p.k.setMobileFirstPage).not.toHaveBeenCalled();
  if (!offline) expect(axios.get.mock.calls[1][0]).toContain("page=1&");
});

test("clamp lama tidak merebut prioritas request baru", async () => {
  const clamp = tertunda(), baru = tertunda();
  axios.get.mockResolvedValueOnce({ data: { items: [], total: 1, total_pages: 1 } })
    .mockReturnValueOnce(clamp.promise).mockReturnValueOnce(baru.promise);
  const p = layar(); const lama = muat(p, 9); await giliran();
  expect(axios.get).toHaveBeenCalledTimes(2);
  const terkini = muat(p, 3); baru.resolve(respons("baru", 3)); await terkini;
  clamp.resolve(respons("clamp")); expect(await lama).toBe(HASIL_USANG);
  expect(p.state.Assets).toEqual([{ id: "baru" }]);
});

test.each(["loadMoreMobile", "loadPrevMobile"])("%s terserial secara sinkron, bukan menunggu setState", async metode => {
  const d = tertunda(); axios.get.mockReturnValue(d.promise);
  const p = layar(); const pertama = p[metode]();
  expect(p.state.MobileLoading).toBe(metode === "loadMoreMobile" ? "next" : "prev");
  expect(await p.loadMoreMobile()).toBe(HASIL_USANG);
  expect(await p.loadPrevMobile()).toBe(HASIL_USANG);
  expect(axios.get).toHaveBeenCalledTimes(1);
  d.resolve(respons("tambahan")); await pertama;
  expect(p.state.MobileAssets.map(a => a.id)).toEqual(metode === "loadMoreMobile" ? ["awal", "tambahan"] : ["tambahan", "awal"]);
  expect(p.state.MobileLoading).toBeNull();
});

test.each([false, true])("penggantian daftar membatalkan append/prepend lama termasuk finally; gagal=%s", async gagal => {
  const a = tertunda(), b = tertunda(), c = tertunda();
  axios.get.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise).mockReturnValueOnce(c.promise);
  const p = layar(); const lama = p.loadMoreMobile(); const daftar = muat(p);
  expect(await p.loadPrevMobile()).toBe(HASIL_USANG); // jendela sedang diganti
  b.resolve(respons("baru")); await daftar;
  const mobileBaru = p.loadPrevMobile();
  expect(p.state.MobileLoading).toBe("prev");
  if (gagal) a.reject(new Error("lama")); else a.resolve(respons("lama"));
  expect(await lama).toBe(HASIL_USANG);
  expect(p.state.MobileLoading).toBe("prev");
  expect(p.state.MobileAssets).toEqual([{ id: "baru" }]);
  expect(toast.error).not.toHaveBeenCalled();
  c.resolve(respons("sebelumnya")); await mobileBaru;
  expect(p.state.MobileAssets.map(a => a.id)).toEqual(["sebelumnya", "baru"]);
  expect(p.state.MobileLoading).toBeNull();
});

test("refresh preserveMobile tidak membatalkan append yang sedang berjalan", async () => {
  const a = tertunda(); axios.get.mockReturnValueOnce(a.promise).mockResolvedValueOnce(respons("tabel"));
  const p = layar(); const mobile = p.loadMoreMobile(); await muat(p, 2, true);
  a.resolve(respons("tambahan")); await mobile;
  expect(p.state.Assets).toEqual([{ id: "tabel" }]);
  expect(p.state.MobileAssets.map(a => a.id)).toEqual(["awal", "tambahan"]);
});

test.each([false, true])("pending CREATE tetap terlihat dan hanya kegiatan aktif; offline=%s", async offline => {
  const p = layar({ isOnlineRef: { current: !offline } });
  p.k.getPendingItems.mockReturnValue([
    { tempId: "temp", payload: { activity_id: "kegiatan-a" } },
    { tempId: "lain", payload: { activity_id: "kegiatan-b" } },
  ]);
  if (offline) getSnapshotAssets.mockResolvedValue([{ id: "cache" }]);
  else axios.get.mockResolvedValue(respons("server"));
  const rows = await muat(p);
  expect(rows.map(a => a.id)).toEqual(["temp", offline ? "cache" : "server"]);
});

test("snapshot kedaluwarsa tetap memberi pesan yang dapat ditindaklanjuti", async () => {
  const p = layar(); axios.get.mockRejectedValue(new Error("jaringan"));
  isSnapshotExpired.mockReturnValue(true);
  await muat(p);
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("kedaluwarsa"), expect.any(Object));
  expect(p.state.LoadingMessage).toContain("kedaluwarsa");
});

test.each(["loadMoreMobile", "loadPrevMobile"])("%s membedakan batas halaman sah dari callback lingkup usang", async metode => {
  const p = layar({ mobileCurrentPage: 10, mobileFirstPage: 1 });
  expect(await p[metode]()).toBeNull();
  expect(p.k.penjaga.sibuk("mobile")).toBe(false);
  p.k.penjaga.aktifkan("B");
  expect(await p[metode]()).toBe(HASIL_USANG);
  expect(axios.get).not.toHaveBeenCalled();
  expect(p.k.setMobileLoading).not.toHaveBeenCalled();
});

const isiHalaman = (page, total = 6) => ({
  data: { items: Array.from({ length: Math.min(2, Math.max(0, total - (page - 1) * 2)) },
    (_, i) => ({ id: String((page - 1) * 2 + i + 1), version: 2 })),
  total, total_pages: Math.max(1, Math.ceil(total / 2)), page },
});

test("massal memuat seluruh jendela secara atomic dengan filter, urutan, dan halaman aktif", async () => {
  const akhir = tertunda();
  const sebelumGantiJendela = jest.fn();
  const p = layar({ mobileFirstPage: 1, mobileCurrentPage: 3, sebelumGantiJendela });
  axios.get.mockImplementation(url => {
    const page = Number(new URL(url, "http://uji").searchParams.get("page"));
    return page === 3 ? akhir.promise : Promise.resolve(isiHalaman(page));
  });
  const hasil = p.doFetchJendela(2, 2, "meja", [], "name_asc");
  await giliran();
  expect(p.state.MobileAssets).toEqual([{ id: "awal" }]);
  expect(p.k.setAssets).not.toHaveBeenCalled();
  expect(sebelumGantiJendela).not.toHaveBeenCalled();
  akhir.resolve(isiHalaman(3));
  await hasil;
  expect(p.state.Assets.map(a => a.id)).toEqual(["3", "4"]);
  expect(p.state.MobileAssets.map(a => a.id)).toEqual(["1", "2", "3", "4", "5", "6"]);
  expect(p.state.CurrentPage).toBe(2);
  expect(p.state.MobileFirstPage).toBe(1);
  expect(p.state.MobileCurrentPage).toBe(3);
  expect(p.k.setMobileAssets).toHaveBeenCalledTimes(1);
  expect(sebelumGantiJendela).toHaveBeenCalledTimes(1);
  for (const [url] of axios.get.mock.calls) {
    const query = new URL(url, "http://uji").searchParams;
    expect(query.get("condition")).toBe("Baik");
    expect(query.get("sort_by")).toBe("name_asc");
    expect(query.get("search")).toBe("meja");
    expect(query.get("activity_id")).toBe("kegiatan-a");
  }
});

test("massal menjepit jendela dan halaman desktop saat hasil filter menyusut", async () => {
  const p = layar({ mobileFirstPage: 4, mobileCurrentPage: 6 });
  axios.get.mockImplementation(url => Promise.resolve(isiHalaman(Number(new URL(url, "http://uji").searchParams.get("page")))));
  await p.doFetchJendela(6, 2, "", [], "newest");
  expect(p.state.MobileAssets.map(a => a.id)).toEqual(["5", "6"]);
  expect(p.state.MobileFirstPage).toBe(3);
  expect(p.state.MobileCurrentPage).toBe(3);
  expect(p.state.CurrentPage).toBe(3);
  expect(axios.get).toHaveBeenCalledTimes(2);
});

test.each(["gagal", "berubah", "luring"])("massal gagal %s tidak mengganti separuh daftar atau memakai snapshot usang", async sebab => {
  const p = layar({ mobileFirstPage: 1, mobileCurrentPage: 3, isOnlineRef: { current: sebab !== "luring" }, sebelumGantiJendela: jest.fn() });
  axios.get.mockResolvedValueOnce(isiHalaman(1));
  if (sebab === "gagal") axios.get.mockRejectedValue(new Error("putus"));
  else axios.get.mockResolvedValue(isiHalaman(2, 5));
  expect(await p.doFetchJendela(1, 2, "", [], "newest")).toBeNull();
  expect(p.state.MobileAssets).toEqual([{ id: "awal" }]);
  expect(p.k.setAssets).not.toHaveBeenCalled();
  expect(p.k.setMobileFirstPage).not.toHaveBeenCalled();
  expect(p.k.sebelumGantiJendela).not.toHaveBeenCalled();
  expect(getSnapshotAssets).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Perubahan tersimpan"));
  expect(p.k.penjaga.sibuk("jendela")).toBe(false);
});

test("massal tidak menghidupkan hasil atau anchor lingkup yang sudah ditinggalkan", async () => {
  const akhir = tertunda();
  const p = layar({ mobileFirstPage: 1, mobileCurrentPage: 3, sebelumGantiJendela: jest.fn() });
  axios.get.mockResolvedValueOnce(isiHalaman(1)).mockReturnValue(akhir.promise);
  const hasil = p.doFetchJendela(1, 2, "", [], "newest");
  await giliran();
  p.k.penjaga.aktifkan("B");
  akhir.resolve(isiHalaman(2));
  expect(await hasil).toBe(HASIL_USANG);
  expect(p.k.setAssets).not.toHaveBeenCalled();
  expect(p.k.sebelumGantiJendela).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
});

test("massal membatalkan append lama dan menahan sentinel sampai jendela baru lengkap", async () => {
  const lama = tertunda(), baru = tertunda();
  const p = layar({ mobileFirstPage: 1, mobileCurrentPage: 2 });
  axios.get.mockReturnValueOnce(lama.promise).mockResolvedValueOnce(isiHalaman(1)).mockReturnValueOnce(baru.promise);
  const append = p.loadMoreMobile();
  const hasil = p.doFetchJendela(1, 2, "", [], "newest");
  await giliran();
  expect(await p.loadMoreMobile()).toBe(HASIL_USANG);
  expect(await p.loadPrevMobile()).toBe(HASIL_USANG);
  lama.resolve(isiHalaman(3));
  expect(await append).toBe(HASIL_USANG);
  expect(p.state.MobileAssets).toEqual([{ id: "awal" }]);
  baru.resolve(isiHalaman(2));
  await hasil;
  expect(p.state.MobileAssets.map(a => a.id)).toEqual(["1", "2", "3", "4"]);
});

test("massal tetap merekonsiliasi versi terbaru, pending edit, dan ID duplikat antarhalaman", async () => {
  const p = layar({ mobileFirstPage: 1, mobileCurrentPage: 2 });
  const baru = { id: "1", version: 9, asset_name: "Versi WS" };
  const lokal = { id: "2", version: 4, asset_name: "Belum sinkron" };
  p.state.Assets = [baru, lokal]; p.state.MobileAssets = [baru, lokal];
  p.k.getPendingItems.mockReturnValue([{ isEdit: true, editId: "2", payload: { asset_name: "Belum sinkron" } }]);
  axios.get.mockResolvedValueOnce(isiHalaman(1, 4))
    .mockResolvedValueOnce({ data: { ...isiHalaman(2, 4).data, items: [{ id: "2", version: 2 }, { id: "4", version: 2 }] } });
  await p.doFetchJendela(1, 2, "", [], "newest");
  expect(p.state.MobileAssets).toEqual([baru, lokal, { id: "4", version: 2 }]);
  expect(p.state.Assets).toEqual([baru, lokal]);
});

test("massal yang mengeluarkan semua barang dari filter menampilkan hasil kosong sah", async () => {
  const p = layar({ mobileFirstPage: 1, mobileCurrentPage: 3 });
  axios.get.mockResolvedValue(isiHalaman(1, 0));
  expect(await p.doFetchJendela(1, 2, "", [], "newest")).toEqual([]);
  expect(p.state.MobileAssets).toEqual([]);
  expect(p.state.TotalItems).toBe(0);
  expect(p.state.MobileCurrentPage).toBe(1);
  expect(toast.error).not.toHaveBeenCalled();
});

test("read dashboard lama dibatalkan tanpa fallback luring dan tidak menghapus tiket baru", async () => {
  const a = tertunda(), b = tertunda();
  axios.get.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const p = layar();
  const lama = muat(p), signal = axios.get.mock.calls[0][1].signal;
  const baru = muat(p, 2);
  expect(signal.aborted).toBe(true);
  a.reject(Object.assign(new Error("canceled"), { code: "ERR_CANCELED" }));
  expect(await lama).toBe(HASIL_USANG);
  expect(getSnapshotAssets).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
  b.resolve(respons("baru", 2)); await baru;
  expect(p.state.Assets).toEqual([{ id: "baru" }]);
});

test("reader halaman baru meneruskan scope dan memakai count/statistik query cache tanpa scan legacy", async () => {
  getSnapshotPage.mockResolvedValue({ items: [{ id: "cached-page" }], total: 123, totalPages: 62, currentPage: 2,
    stats: { totalAssets: 123, totalValue: "2.460", activeCount: 100, maintenanceCount: 23 }, meta: { lastSync: "baru" } });
  const p = layar({ pagedSnapshot: true, ownerId: "u", kodeSatker: "s", isOnlineRef: { current: false } });
  await muat(p, 2);
  expect(getSnapshotPage).toHaveBeenCalledWith("kegiatan-a", expect.objectContaining({ ownerId: "u", kodeSatker: "s", page: 2, size: 2, sort: "newest" }));
  expect(getSnapshotAssets).not.toHaveBeenCalled(); expect(p.k.filterSnapshotRows).not.toHaveBeenCalled();
  expect(p.state.TotalItems).toBe(123); expect(p.state.Stats.totalAssets).toBe(123);
});
test("reader halaman baru yang selesai setelah scope berubah tidak mengubah daftar/statistik", async () => {
  const pending = tertunda(); getSnapshotPage.mockReturnValue(pending.promise);
  const p = layar({ pagedSnapshot: true, isOnlineRef: { current: false } }); const request = muat(p);
  p.k.penjaga.aktifkan("B");
  pending.resolve({ items: [{ id: "old" }], total: 1, totalPages: 1, currentPage: 1, stats: {}, meta: {} });
  expect(await request).toBe(HASIL_USANG); expect(p.k.setAssets).not.toHaveBeenCalled(); expect(p.k.setStats).not.toHaveBeenCalled();
});

test("cache mobile absolut membatasi refresh pada jendela terlihat dengan margin", async () => {
  const { buatCacheHalamanAset } = require("../cacheHalamanAset");
  const cache = buatCacheHalamanAset();
  for (let page = 1; page <= 6; page++) cache.put(page, [{ id: `p${page}`, version: 1 }]);
  cache.setVisible(["p4"]);
  const p = layar({ mobilePageCache: cache, mobileFirstPage: 1, mobileCurrentPage: 6, pageSize: 2 });
  axios.get.mockImplementation(async url => {
    const page = Number(new URL(url, "http://test").searchParams.get("page"));
    return { data: { items: [{ id: `p${page}`, version: 2 }], page, total: 400, total_pages: 200 } };
  });
  await p.doFetchJendela(1, 2, "meja", [], "newest");
  const pages = axios.get.mock.calls.map(([u]) => Number(new URL(u, "http://test").searchParams.get("page"))).sort((a,b) => a-b);
  expect(pages).toEqual([1,3,4,5]);
  expect(p.state.MobileAssets.map(row => row.id)).toEqual(["p3","p4","p5"]);
  expect(p.state.MobileFirstPage).toBe(3); expect(p.state.MobileCurrentPage).toBe(5);
});

test.each(["gagal", "berubah"])("penyegaran LATAR yang gagal (%s) senyap: tampilan utuh, tanpa toast 'Perubahan tersimpan'", async sebab => {
  // Penyegaran karena event rekan/tersambung ulang tidak didahului simpanan
  // pengguna — pesan "Perubahan tersimpan" di sana menyesatkan.
  const p = layar({ mobileFirstPage: 1, mobileCurrentPage: 3, sebelumGantiJendela: jest.fn() });
  axios.get.mockResolvedValueOnce(isiHalaman(1));
  if (sebab === "gagal") axios.get.mockRejectedValue(new Error("putus"));
  else axios.get.mockResolvedValue(isiHalaman(2, 5));
  expect(await p.doFetchJendela(1, 2, "", [], "newest", { latar: true })).toBeNull();
  expect(p.state.MobileAssets).toEqual([{ id: "awal" }]);
  expect(p.k.sebelumGantiJendela).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
});

// F7 (tinjauan mutu Nov 2026): offline TANPA snapshot dulu berakhir di layar
// "Belum ada aset — Tambah aset pertama" walau kegiatan berisi ratusan aset.
// Pemuat kini memberi tanda tersendiri agar layar menjelaskan keadaannya.
test("offline tanpa data tersimpan memberi tanda khusus dan pesan yang benar", async () => {
  const setOfflineTanpaData = jest.fn();
  const p = layar({ isOnlineRef: { current: false }, setOfflineTanpaData });
  axios.get.mockRejectedValue(new Error("jaringan"));
  await muat(p);
  expect(setOfflineTanpaData).toHaveBeenLastCalledWith(true);
  const [pesan] = toast.error.mock.calls[0];
  expect(pesan).toContain("belum tersimpan di perangkat");
  expect(pesan).not.toMatch(/^Anda sedang offline dan belum ada data tersimpan/);
});

test.each([
  ["data daring tampil", () => axios.get.mockResolvedValue(respons("server")), true],
  ["snapshot luring tampil", () => {
    axios.get.mockRejectedValue(new Error("jaringan"));
    getSnapshotAssets.mockResolvedValue([{ id: "cache" }]);
  }, false],
])("tanda offline-tanpa-data dihapus saat %s", async (_nama, siapkan, daring) => {
  const setOfflineTanpaData = jest.fn();
  const p = layar({ isOnlineRef: { current: daring }, setOfflineTanpaData });
  siapkan();
  await muat(p);
  expect(setOfflineTanpaData).toHaveBeenLastCalledWith(false);
  expect(setOfflineTanpaData).not.toHaveBeenCalledWith(true);
});

test("pemanggil lama tanpa setOfflineTanpaData tetap berjalan", async () => {
  const p = layar({ isOnlineRef: { current: false } });
  axios.get.mockRejectedValue(new Error("jaringan"));
  await expect(muat(p)).resolves.not.toThrow();
  expect(p.state.LoadingMessage).toContain("data tersimpan belum tersedia");
});

test("respons 403 mengosongkan tampilan dan tidak memakai salinan luring", async () => {
  const p = layar({ ownerId: "u" });
  p.state.Assets = [{ id: "cache" }];
  axios.get.mockRejectedValue({ response: { status: 403 } });
  await muat(p);

  expect(clearSnapshot).toHaveBeenCalledWith("kegiatan-a", "u");
  expect(getSnapshotAssets).not.toHaveBeenCalled();
  expect(p.state.Assets).toEqual([]);
  expect(p.state.MobileAssets).toEqual([]);
});
