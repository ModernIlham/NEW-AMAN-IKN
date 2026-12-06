import "../uji/indexedDB";
import { deleteDB, openDB } from "idb";
import axios from "axios";
import { getSnapshotPage, getSnapshotAssets, syncSnapshot, upsertSnapshotAsset, removeSnapshotAsset, clearAllSnapshots } from "./offlineSnapshot";
jest.mock("axios", () => ({ get: jest.fn() }));
beforeEach(async () => {
  localStorage.setItem("user", JSON.stringify({ id: "u" }));
  await deleteDB("aman_offline_snapshot");
});

async function seedLegacy(count = 600) {
  const db = await openDB("aman_offline_snapshot", 2, { upgrade(db) {
    db.createObjectStore("assets", { keyPath: "id" }).createIndex("by-activity", "activity_id");
    db.createObjectStore("meta", { keyPath: "activityId" });
  } });
  const tx = db.transaction(["assets", "meta"], "readwrite");
  for (let i = 0; i < count; i++) tx.objectStore("assets").put({ id: String(i).padStart(4, "0"), activity_id: "act",
    asset_name: `Meja ${i}`, purchase_price: i, thumbnail: "media".repeat(1000) });
  tx.objectStore("meta").put({ activityId: "act", userId: "u", lastSync: new Date().toISOString(), count });
  await tx.done; db.close();
}

test("v2 migration retains all assets and builds a media-free projection; updates and deletes stay consistent", async () => {
  await seedLegacy();
  const first = await getSnapshotPage("act", { ownerId: "u", sort: "price_desc" });
  expect(first.total).toBe(600); expect(first.items[0].id).toBe("0599");
  const db = await openDB("aman_offline_snapshot", 4);
  expect(await db.count("assets")).toBe(600);
  expect(await db.count("query_rows")).toBe(600);
  expect((await db.get("query_rows", "0599")).thumbnail).toBeUndefined();
  expect((await db.get("meta", "act")).queryReady).toBe(true);
  await upsertSnapshotAsset("act", { id: "0001", purchase_price: 9999 }, "u");
  expect((await getSnapshotPage("act", { ownerId: "u", sort: "price_desc" })).items[0].id).toBe("0001");
  await removeSnapshotAsset("act", "0001", "u");
  expect(await db.get("query_rows", "0001")).toBeUndefined();
  expect((await getSnapshotPage("act", { ownerId: "u" })).total).toBe(599);
  expect(await getSnapshotPage("act", { ownerId: "other" })).toBeNull();
  await clearAllSnapshots(); expect(await db.count("query_rows")).toBe(0);
  db.close();
});

test("interrupted backfill resumes at its committed cursor without deleting original media", async () => {
  await seedLegacy(5);
  const db = await openDB("aman_offline_snapshot", 4, { upgrade(db) {
    db.createObjectStore("query_rows", { keyPath: "id" }).createIndex("by-activity-id", ["activity_id", "id"]);
  } });
  const tx = db.transaction(["assets", "query_rows", "meta"], "readwrite");
  const original = await tx.objectStore("assets").get("0000");
  const { thumbnail, ...thin } = original;
  await tx.objectStore("query_rows").put(thin);
  const meta = await tx.objectStore("meta").get("act");
  await tx.objectStore("meta").put({ ...meta, queryCursor: "0000" });
  await tx.done;
  expect((await getSnapshotPage("act", { ownerId: "u" })).total).toBe(5);
  expect(await db.count("query_rows")).toBe(5);
  expect((await db.get("assets", "0000")).thumbnail).toBe(thumbnail);
  db.close();
});

test("quota failure preserves old snapshot, falls back to full rows, and rolls back partial upserts", async () => {
  await seedLegacy(5);
  const original = IDBObjectStore.prototype.put;
  const fail = jest.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (...args) {
    if (this.name === "query_rows") throw new DOMException("Full", "QuotaExceededError");
    return original.apply(this, args);
  });
  const fallback = await getSnapshotPage("act", { ownerId: "u" });
  expect(fallback.total).toBe(5); expect(fallback.items[0].thumbnail).toBe("media".repeat(1000));
  const db = await openDB("aman_offline_snapshot", 4);
  expect((await db.get("meta", "act")).queryReady).toBeUndefined();
  await upsertSnapshotAsset("act", { id: "0000", asset_name: "Uncommitted" }, "u");
  expect((await db.get("assets", "0000")).asset_name).toBe("Meja 0");
  fail.mockRestore();
  expect((await getSnapshotPage("act", { ownerId: "u" })).total).toBe(5);
  expect((await db.get("meta", "act")).queryReady).toBe(true);
  db.close();
});

test("filter detail luring membaca data lengkap saat indeks berasal dari rilis lama", async () => {
  await seedLegacy(2);
  // Modelkan indeks lama yang sudah siap tetapi belum punya kolom baru.
  const db = await openDB("aman_offline_snapshot", 3, { upgrade(db) {
    db.createObjectStore("query_rows", { keyPath: "id" }).createIndex("by-activity-id", ["activity_id", "id"]);
  } });
  await db.put("query_rows", { id: "0000", activity_id: "act", asset_name: "Meja A" });
  await db.put("query_rows", { id: "0001", activity_id: "act", asset_name: "Meja B" });
  await db.put("assets", { id: "0000", activity_id: "act", asset_name: "Meja A",
    pengguna_nip: "00123", pengguna_melekat_ke: "Operasional", operasional_jenis: "Kegiatan/Acara/Kebutuhan",
    psp: { no_psp: "SK/123" }, stiker_ukuran: "besar", garansi_hingga: "2027-01-01T12:00:00",
    garansi_jenis: "Pabrikan", temuan_pencatatan: "Kodefikasi Tidak Sesuai Fisik" });
  await db.put("assets", { id: "0001", activity_id: "act", asset_name: "Meja B", pengguna_nip: "001234" });
  await db.put("meta", { ...(await db.get("meta", "act")), versiProyeksi: 3, queryReady: true });
  db.close();

  expect((await getSnapshotPage("act", { ownerId: "u" })).total).toBe(2);
  const hasil = await getSnapshotPage("act", { ownerId: "u", filters: {
    pegawai: { nip: "00123" }, nomorPsp: "sk/123", melekatKe: ["Operasional"], operasional: ["Unit/Tempat/Tugas"],
    ukuranStiker: ["Besar"], jenisGaransi: "pabrik", garansiSampai: "2027-01-01",
    temuanPencatatan: ["Kodefikasi Tidak Sesuai Fisik"],
  } });
  expect(hasil.items.map(a => a.id)).toEqual(["0000"]);
});

test("peta dan daftar membaca salinan hanya untuk pemilik yang aktif", async () => {
  await seedLegacy(2);
  expect((await getSnapshotAssets("act", "u")).map(row => row.id)).toEqual(["0000", "0001"]);
  expect(await getSnapshotAssets("act")).toBeNull();

  localStorage.setItem("user", JSON.stringify({ id: "baru" }));
  expect(await getSnapshotAssets("act", "u")).toBeNull();
  expect(await getSnapshotAssets("act", "baru")).toBeNull();
  expect(await getSnapshotPage("act", { ownerId: "baru" })).toBeNull();
});

test("pergantian akun menahan commit sinkron yang sedang menunggu jaringan", async () => {
  let jawab;
  let mulai;
  const menungguJaringan = new Promise(resolve => { mulai = resolve; });
  axios.get.mockImplementationOnce(() => new Promise(resolve => { jawab = resolve; mulai(); }));
  const lama = syncSnapshot("act", "u");
  const dibatalkan = expect(lama).rejects.toHaveProperty("name", "AbortError");
  await menungguJaringan;

  localStorage.setItem("user", JSON.stringify({ id: "baru" }));
  axios.get.mockResolvedValueOnce({ data: { items: [{ id: "baru", activity_id: "act" }] } });
  await syncSnapshot("act", "baru");
  jawab({ data: { items: [{ id: "lama", activity_id: "act" }] } });

  await dibatalkan;
  expect((await getSnapshotAssets("act", "baru")).map(row => row.id)).toEqual(["baru"]);
});

test("hasil penuh yang terlambat tidak memundurkan salinan pada WebView tanpa Web Locks", async () => {
  let tabKedua;
  jest.isolateModules(() => { tabKedua = require("./offlineSnapshot"); });
  let jawab;
  let mulai;
  const menungguJaringan = new Promise(resolve => { mulai = resolve; });
  axios.get.mockImplementationOnce(() => new Promise(resolve => { jawab = resolve; mulai(); }));
  const lama = syncSnapshot("act", "u");
  const dibatalkan = expect(lama).rejects.toHaveProperty("name", "AbortError");
  await menungguJaringan;

  const waktuBaru = new Date().toISOString();
  const waktuLama = new Date(Date.parse(waktuBaru) - 5000).toISOString();
  axios.get.mockResolvedValueOnce({ data: { items: [
    { id: "a", activity_id: "act" }, { id: "b", activity_id: "act" },
  ], server_time: waktuBaru } });
  await tabKedua.syncSnapshot("act", "u");
  jawab({ data: { items: [{ id: "a", activity_id: "act" }], server_time: waktuLama } });

  await dibatalkan;
  const hasil = await getSnapshotPage("act", { ownerId: "u" });
  expect(hasil.items.map(row => row.id).sort()).toEqual(["a", "b"]);
  expect(hasil.meta.lastSync).toBe(waktuBaru);
});

test("reconciliation keeps a new local row and a local deletion while accepting a newer server version", async () => {
  await seedLegacy(3);
  let jawab;
  let mulai;
  const menungguJaringan = new Promise(resolve => { mulai = resolve; });
  axios.get.mockImplementationOnce(() => new Promise(resolve => { jawab = resolve; mulai(); }));
  const sinkron = syncSnapshot("act", "u", undefined, { forceFull: true });
  await menungguJaringan;

  await upsertSnapshotAsset("act", { id: "baru", version: 1 }, "u");
  await upsertSnapshotAsset("act", { id: "0000", version: 2 }, "u");
  await removeSnapshotAsset("act", "0001", "u");
  jawab({ data: { items: [
    { id: "0000", activity_id: "act", version: 3 },
    { id: "0001", activity_id: "act", version: 1 },
  ] } });
  await sinkron;

  const rows = await getSnapshotAssets("act", "u");
  expect(rows.map(row => row.id).sort()).toEqual(["0000", "baru"]);
  expect(rows.find(row => row.id === "0000").version).toBe(3);
});
