/**
 * Offline read-cache (snapshot) for the asset list — inventory mode.
 *
 * The write path already survives offline via useOptimisticQueue (IndexedDB
 * save queue + auto-flush on reconnect). This module adds the READ path: a
 * per-activity snapshot of the *list projection* (NO photos, NO full
 * document_checklist — verified server-side by GET /assets/offline-snapshot
 * which projects with the same LIST_PROJECTION as GET /assets) so the
 * dashboard list still loads with zero connectivity.
 *
 * Security policy:
 * - Snapshot is scoped by userId + activityId (meta store); a login by a
 *   DIFFERENT user must call ensureSnapshotOwner() → clearAllSnapshots().
 * - TTL 7 days: an older snapshot is never served (treated as absent).
 * - Manual logout clears everything (clearAllSnapshots from App.js);
 *   auto-401/idle logout does NOT — field data protection.
 */
import { openDB } from "idb";
import { abortOnFailure } from "./idbTransaction";
import { ASSET_SCALAR_FIELDS } from "./assetFields";
import axios from "axios";
import { isQuotaExceeded } from "./idbErrors";
import { TENGGAT_BAKA, muatAndal } from "./muatAndal";
import { gabungVersiBaris, versiBaris } from "./rekonsiliasiBaris";
import { buatCacheQuerySnapshot, queryHalamanSnapshot, queryRow } from "./cacheQuerySnapshot";
import { perluProyeksiFilterDetail } from "./querySnapshotAset";
import { idPenggunaAktif } from "./pemilikAntrean";
import { operationId } from "./saveOutbox";

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

const DB_NAME = "aman_offline_snapshot";
// v4 mencegah tab rilis lama membuka ulang DB tanpa pemeriksaan pemilik
// dan penanda sinkron. Store dan proyeksi lama tetap dapat dibaca rilis ini.
export const SNAPSHOT_DB_VERSION = 4;
// Muat ulang proyeksi saat daring tanpa menghapus cache baca/antrean luring.
// v3 memuat SIMAN/PSP yang telah diverifikasi satkernya. Sanitasi proyeksi
// tidak mengubah version/updated_at aset, sehingga delta tidak memperbaiki
// badge lama. Tarik penuh sekali saat daring; cache dan antrean tetap ada.
// v4 juga memuat kolom filter tambahan di indeks ringan.
const VERSI_PROYEKSI = 4;
const ASSET_STORE = "assets"; // keyed by asset id, indexed by activity_id
const META_STORE = "meta";    // keyed by activityId → {activityId, userId, lastSync, count}
const QUERY_STORE = "query_rows";
const WRITE_STORES = [ASSET_STORE, QUERY_STORE, META_STORE];
const projectQuery = row => ({ ...queryRow(row).row, activity_id: row.activity_id });

const queryCache = buatCacheQuerySnapshot();
let revisionChannel;
function invalidateQueryCache(activityId) {
  queryCache.clear();
  try { revisionChannel?.postMessage({ activityId }); } catch { /* cache tetap lokal */ }
}
function listenForRevisions() {
  if (revisionChannel || typeof window === "undefined" || !window.BroadcastChannel) return;
  revisionChannel = new window.BroadcastChannel("aman-snapshot-revision");
  revisionChannel.onmessage = () => queryCache.clear();
  // Tab frontend lama tidak menaikkan revision ketika upsert; kembali ke tab
  // ini tetap membaca ulang index sebelum memakai hasil cache sebelumnya.
  window.addEventListener("focus", () => queryCache.clear());
  revisionChannel.unref?.();
}
async function bumpRevision(tx, activityId, localChange) {
  const store = tx.objectStore(META_STORE);
  const meta = await store.get(activityId);
  if (!meta) return;
  if (localChange && meta.syncId) {
    meta.syncChanges = { ...meta.syncChanges, [localChange.id]: localChange.type };
  }
  await store.put({ ...meta, revision: (Number(meta.revision) || 0) + 1 });
}

const PAGE_LIMIT = 1000;
// Refuse to serve a snapshot older than this — stale field data is worse
// than an explicit "reconnect to resync" message.
export const SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 hari

// Fields we allow into the snapshot store — mirrors the backend
// LIST_PROJECTION. Anything else (full photos, document_checklist, photo
// blobs from optimistic payloads) is stripped before writing.
const SNAPSHOT_FIELDS = [
  ...ASSET_SCALAR_FIELDS,
  "id", "bast_file_id", "bast_filename", "bast_terakhir", "amanah_bast",
  "thumbnail", "thumbnail_index", "gallery_thumbnail", "created_at", "updated_at",
  "activity_id", "kode_satker", "version", "stiker_photo_index", "di_denah", "denah_nama",
  "denah_jalur", "denah_titik", "photo_count", "doc_total", "doc_checked",
  "doc_summary", "siman", "psp",
];

let databasePromise;
function getDB() {
  if (databasePromise) return databasePromise;
  databasePromise = openDB(DB_NAME, SNAPSHOT_DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(ASSET_STORE)) {
        const store = db.createObjectStore(ASSET_STORE, { keyPath: "id" });
        store.createIndex("by-activity", "activity_id", { unique: false });
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: "activityId" });
      }
      if (!db.objectStoreNames.contains(QUERY_STORE)) {
        const store = db.createObjectStore(QUERY_STORE, { keyPath: "id" });
        store.createIndex("by-activity-id", ["activity_id", "id"]);
      }
    },
    blocking() { databasePromise?.then(db => db.close()); databasePromise = null; },
    terminated() { databasePromise = null; },
  }).catch(error => { databasePromise = null; throw error; });
  return databasePromise;
}

const indexing = new Map();
async function ensureQueryIndex(db, activityId) {
  if (indexing.has(activityId)) return indexing.get(activityId);
  const work = (async () => {
    const meta = await db.get(META_STORE, activityId);
    if (!meta || meta.queryReady) return !!meta?.queryReady;
    if (!pemilikAktif(meta.userId)) return false;
    const keys = await db.getAllKeysFromIndex(ASSET_STORE, "by-activity", activityId);
    const remaining = keys.filter(id => !meta.queryCursor || id > meta.queryCursor);
    for (let i = 0; i < remaining.length; i += 256) {
      const ids = remaining.slice(i, i + 256);
      const tx = db.transaction(WRITE_STORES, "readwrite");
      const written = await abortOnFailure(tx, async () => {
        const current = await tx.objectStore(META_STORE).get(activityId);
        if (!current || current.userId !== meta.userId || !pemilikAktif(meta.userId)) { await tx.done; return false; }
        for (const id of ids) {
          const row = await tx.objectStore(ASSET_STORE).get(id);
          if (row?.activity_id === activityId) await tx.objectStore(QUERY_STORE).put(projectQuery(row));
        }
        await tx.objectStore(META_STORE).put({ ...current, queryCursor: ids[ids.length - 1] });
        await tx.done;
        return true;
      });
      if (!written) return false;
    }
    const tx = db.transaction(META_STORE, "readwrite");
    const completed = await abortOnFailure(tx, async () => {
      const current = await tx.store.get(activityId);
      if (!current || current.userId !== meta.userId || !pemilikAktif(meta.userId)) { await tx.done; return false; }
      await tx.store.put({ ...current, queryReady: true, queryCursor: null, revision: (Number(current.revision) || 0) + 1 });
      await tx.done;
      return true;
    });
    if (!completed) return false;
    invalidateQueryCache(activityId);
    return true;
  })().catch(() => false).finally(() => indexing.delete(activityId));
  indexing.set(activityId, work);
  return work;
}

async function deleteRows(tx, ids) {
  for (const id of ids) {
    await tx.objectStore(ASSET_STORE).delete(id);
    await tx.objectStore(QUERY_STORE).delete(id);
  }
}

function assetIndex(tx) {
  return tx.objectStore(ASSET_STORE).index("by-activity");
}

function pemilikAktif(ownerId) {
  return !!ownerId && ownerId === idPenggunaAktif();
}

function bolehBaca(meta, ownerId) {
  return pemilikAktif(ownerId) && meta?.userId === ownerId && !isExpired(meta);
}

function hentikanSinkron() {
  return new DOMException("Sinkronisasi digantikan atau akun berubah", "AbortError");
}

// Ask the browser to protect our IndexedDB from storage-pressure eviction.
// Request at most once per session — repeated calls can re-prompt on some
// browsers.
let persistRequested = false;
async function requestPersistentStorage() {
  if (persistRequested) return;
  persistRequested = true;
  try {
    if (navigator.storage?.persist) await navigator.storage.persist();
  } catch {
    // Best-effort — snapshot still works, just evictable under pressure.
  }
}

// Keep only list-projection fields (never photos / full checklist).
function toSnapshotRow(row) {
  const clean = {};
  for (const f of SNAPSHOT_FIELDS) {
    if (row[f] !== undefined) clean[f] = row[f];
  }
  return clean;
}

function isExpired(meta) {
  // Kesegaran dibaca dari `disegarkanPada` — stempel "kapan terakhir kali kita
  // benar-benar menarik data", yang SELALU ditulis. Ia sengaja DIPISAH dari
  // `lastSync`, yang kini murni kursor delta dan berhenti maju saat kuota
  // penuh (lihat _syncSnapshot). Tanpa pemisahan ini, sinkron parsial di
  // perangkat penuh akan membuat cache-nya langsung dianggap kedaluwarsa —
  // persis cache sebagian yang tadi susah payah kita pertahankan.
  // Rekaman lama (sebelum PR ini) tak punya stempelnya → jatuh ke lastSync.
  const stempel = meta?.disegarkanPada || meta?.lastSync;
  if (!stempel) return true;
  const age = Date.now() - new Date(stempel).getTime();
  return !Number.isFinite(age) || age > SNAPSHOT_TTL_MS;
}

/** Raw meta record for an activity ({activityId, userId, lastSync, count}) or null. */
export async function snapshotMeta(activityId, ownerId = idPenggunaAktif()) {
  if (!activityId || !pemilikAktif(ownerId)) return null;
  try {
    const meta = await (await getDB()).get(META_STORE, activityId);
    return pemilikAktif(ownerId) && meta?.userId === ownerId ? meta : null;
  } catch {
    return null;
  }
}

/** True when a snapshot exists but is past its 7-day TTL. */
export function isSnapshotExpired(meta) {
  return !!meta && isExpired(meta);
}

// Web Locks menyeri permintaan lintas tab. Penanda di IndexedDB menjaga
// setiap commit, termasuk pada WebView tanpa Web Locks atau setelah keluar.
const sinkronBerjalan = new Map();

export function syncSnapshot(activityId, userId, onProgress, opsi = {}) {
  if (!activityId || !pemilikAktif(userId)) return Promise.reject(hentikanSinkron());
  const key = JSON.stringify([activityId, userId]);
  const berjalan = sinkronBerjalan.get(key);
  if (berjalan) return berjalan;
  const run = async () => {
    await requestPersistentStorage();
    const db = await getDB();
    const syncId = operationId();
    const tx = db.transaction(WRITE_STORES, "readwrite");
    const meta = await abortOnFailure(tx, async () => {
      const store = tx.objectStore(META_STORE);
      const current = await store.get(activityId);
      if (!pemilikAktif(userId)) throw hentikanSinkron();
      // Proyeksi akun berbeda atau baris yatim dari rilis lama dikeluarkan
      // sebelum sebuah metadata baru bisa menunjuk ke baris kegiatan ini.
      const sameOwner = current?.userId === userId;
      if (!sameOwner) await deleteRows(tx, await assetIndex(tx).getAllKeys(activityId));
      await store.put({ ...(sameOwner ? current : { activityId, userId }), syncId, syncChanges: {} });
      await tx.done;
      return sameOwner ? current : null;
    });
    try {
      return await tarikSnapshot({ db, activityId, userId, syncId, meta, onProgress, ...opsi });
    } finally {
      // Setelah batal/gagal, jangan terus mengumpulkan perubahan lokal.
      try {
        const cleanup = db.transaction(META_STORE, "readwrite");
        await abortOnFailure(cleanup, async () => {
          const current = await cleanup.store.get(activityId);
          if (current?.syncId === syncId) {
            delete current.syncId;
            delete current.syncChanges;
            await cleanup.store.put(current);
          }
          await cleanup.done;
        });
      } catch { /* Koneksi/kuota IndexedDB berubah. Penanda diganti pada sinkron berikutnya. */ }
    }
  };
  const locks = navigator.locks;
  const janji = (locks?.request ? locks.request(`aman-snapshot:${activityId}`, run) : run())
    .finally(() => sinkronBerjalan.delete(key));
  sinkronBerjalan.set(key, janji);
  return janji;
}

async function pastikanSinkron(tx, activityId, userId, syncId) {
  const meta = await tx.objectStore(META_STORE).get(activityId);
  if (!pemilikAktif(userId) || meta?.userId !== userId || meta.syncId !== syncId) {
    throw hentikanSinkron();
  }
  return meta;
}

async function tarikSnapshot({ db, activityId, userId, syncId, meta, onProgress, forceFull = false }) {
  // Delta only when the snapshot belongs to this user and is still fresh —
  // otherwise resync from scratch (also the different-user defense in depth;
  // the primary guard is ensureSnapshotOwner on login).
  const canDelta = !forceFull && !!meta && meta.userId === userId && !isExpired(meta)
    && meta.versiProyeksi === VERSI_PROYEKSI;
  const since = canDelta ? meta.lastSync : "";
  const fullSync = !since;

  let lastSyncCursor = null; // server_time of the FIRST page = next delta cursor
  const fetchedIds = fullSync ? new Set() : null;
  let cursor = ""; // keyset: id item terakhir halaman sebelumnya (ganti offset skip)
  let total = 0;
  let loaded = 0;
  // Kuota IndexedDB terlampaui di tengah sync (perangkat nyaris penuh): berhenti
  // menulis dengan anggun, layani cache sebagian yang sudah ada — jangan crash.
  let quotaHit = false;

  for (;;) {
    const params = new URLSearchParams({ activity_id: activityId, limit: String(PAGE_LIMIT) });
    if (cursor) params.append("cursor", cursor);
    params.set("dengan_masa_manfaat", "true");
    if (since) params.append("since", since);
    // Sinkron ini berhalaman-halaman: satu kegiatan besar bisa puluhan
    // permintaan berturut-turut, dan justru dilakukan tepat sebelum berangkat
    // ke lapangan — sering di sinyal yang paling buruk. Dulu SATU halaman yang
    // gagal membatalkan seluruh sinkron dan operator berangkat tanpa cache.
    // Kini tiap halaman diulang otomatis untuk kegagalan yang memang layak
    // diulang (jaringan/tenggat/server), dengan jeda menanjak. Aman diulang:
    // ini GET, dan kursor keyset-nya tak bergerak sebelum halaman berhasil.
    // TENGGAT_BAKA, bukan TENGGAT_BERAT: dengan 3 percobaan, 60 dtk per
    // percobaan berarti satu halaman bisa menahan sinkron ~3 menit dan bar
    // progresnya BEKU selama itu — petugas menyimpulkan macet lalu memulai
    // sinkron kedua. 20 dtk menahan paling lama ~63 dtk per halaman.
    const r = await muatAndal(() => {
      if (!pemilikAktif(userId)) throw hentikanSinkron();
      const token = localStorage.getItem("token");
      return axios.get(`${API}/assets/offline-snapshot?${params.toString()}`, {
        timeout: TENGGAT_BAKA,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      });
    });
    const { items = [], deleted_ids: deletedIds = [], requires_full_refresh: needsFull,
            next_cursor: nextCursor = "" } = r.data || {};
    total = r.data?.total ?? total;
    if (lastSyncCursor === null) {
      lastSyncCursor = r.data?.server_time || new Date().toISOString();
      if (Date.parse(lastSyncCursor) < Date.parse(meta?.lastSync)) throw hentikanSinkron();
    }

    // A bulk delete happened since our cursor — tombstones don't carry ids
    // for it, so restart as a full sync (reconciles all deletes).
    if (needsFull && !fullSync) {
      return tarikSnapshot({ db, activityId, userId, syncId, meta, onProgress, forceFull: true });
    }

    if (items.length || deletedIds.length) {
      const staged = [];
      for (const item of items) {
        const row = toSnapshotRow(item);
        if (row.id && row.activity_id === activityId) staged.push(row);
      }
      try {
        const tx = db.transaction(WRITE_STORES, "readwrite");
        await abortOnFailure(tx, async () => {
          const latestMeta = await pastikanSinkron(tx, activityId, userId, syncId);
          const changed = latestMeta.syncChanges;
          await deleteRows(tx, deletedIds.filter(id => !Object.prototype.hasOwnProperty.call(changed, id)));
          for (const row of staged) {
            if (changed[row.id] === "delete") continue;
            const lama = await tx.objectStore(ASSET_STORE).get(row.id);
            if (changed[row.id] === "upsert" && lama && (versiBaris(row) || 0) <= (versiBaris(lama) || 0)) continue;
            const merged = gabungVersiBaris(lama, row);
            await tx.objectStore(ASSET_STORE).put(merged);
            await tx.objectStore(QUERY_STORE).put(projectQuery(merged));
          }
          await bumpRevision(tx, activityId);
          await tx.done;
        });
        invalidateQueryCache(activityId);
        for (const row of staged) fetchedIds?.add(row.id);
        loaded += items.length;
      } catch (e) {
        // Kuota penuh → hentikan sync dengan anggun (cache sebalumnya tetap
        // dilayani). Error lain (mis. store hilang) dilempar ke pemanggil.
        if (!isQuotaExceeded(e)) throw e;
        quotaHit = true;
        break;
      }
    }

    onProgress?.({ loaded, total, pct: total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 100 });

    if (items.length < PAGE_LIMIT) break;
    // Keyset: lanjut dari id item terakhir (server kirim next_cursor). Bila
    // server tak beri kursor lagi, berhenti — jaga dari loop tak berujung.
    cursor = nextCursor;
    if (!cursor) break;
  }

  // Rekonsiliasi dan metadata harus berhasil dalam transaksi yang sama.
  // Kuota penuh ⇒ pertahankan kursor lama agar halaman yang gagal ditarik ulang.
  let result = { count: meta?.count ?? 0, lastSync: meta?.lastSync || "", partial: true };
  try {
    const tx = db.transaction(WRITE_STORES, "readwrite");
    result = await abortOnFailure(tx, async () => {
      const latestMeta = await pastikanSinkron(tx, activityId, userId, syncId);
      const index = assetIndex(tx);
      if (fullSync && !quotaHit) {
        const existing = await index.getAllKeys(activityId);
        const stale = existing.filter(id => !fetchedIds.has(id) && latestMeta.syncChanges[id] !== "upsert");
        await deleteRows(tx, stale);
      }
      const count = await index.count(activityId);
      const lastSync = quotaHit ? (meta?.lastSync || "") : lastSyncCursor;
      await tx.objectStore(META_STORE).put({
        activityId, userId, count, lastSync,
        versiProyeksi: quotaHit ? meta?.versiProyeksi : VERSI_PROYEKSI,
        disegarkanPada: new Date().toISOString(),
        revision: (Number(latestMeta.revision) || 0) + 1,
        queryReady: !!latestMeta.queryReady || (fullSync && !quotaHit),
        queryCursor: latestMeta.queryCursor || null,
      });
      await tx.done;
      return { count, lastSync, partial: quotaHit };
    });
    invalidateQueryCache(activityId);
  } catch (e) {
    if (!isQuotaExceeded(e)) throw e;
  }
  return result;
}

/** Paged dashboard reader: cache IDs/statistics, fetch media only for the page. */
export async function getSnapshotPage(activityId, { ownerId, kodeSatker = "", search = "", category = [],
  filters = {}, sort = "newest", page = 1, size = 50, pendingRevision = "", signal } = {}) {
  if (!activityId || !pemilikAktif(ownerId)) return null;
  listenForRevisions();
  const db = await getDB();
  const initialMeta = await db.get(META_STORE, activityId);
  if (!bolehBaca(initialMeta, ownerId)) return null;
  await ensureQueryIndex(db, activityId);
  for (let attempt = 0; attempt < 2; attempt++) {
    const meta = await db.get(META_STORE, activityId);
    if (!bolehBaca(meta, ownerId)) return null;
    // Snapshot lama masih menyimpan baris lengkap. Saat filter baru aktif,
    // baca baris itu sampai sinkron daring mengisi ulang indeks ringan.
    const indeksSiap = meta.queryReady && (meta.versiProyeksi === VERSI_PROYEKSI || !perluProyeksiFilterDetail(filters));
    const baca = (storeName, fn) => {
      const tx = db.transaction([META_STORE, storeName], "readonly");
      return abortOnFailure(tx, async () => {
        const current = await tx.objectStore(META_STORE).get(activityId);
        const result = bolehBaca(current, ownerId) ? await fn(tx.objectStore(storeName)) : [];
        await tx.done;
        return result;
      });
    };
    const source = {
      keys: () => baca(ASSET_STORE, store => store.index("by-activity").getAllKeys(activityId)),
      queryRows: indeksSiap ? async ids => {
        if (!ids.length) return [];
        const rows = await baca(QUERY_STORE, store => store.index("by-activity-id").getAll(
          IDBKeyRange.bound([activityId, ids[0]], [activityId, ids[ids.length - 1]])));
        const selected = new Set(ids);
        return rows.filter(row => selected.has(row.id));
      } : undefined,
      rows: async ids => {
        if (!ids.length) return [];
        const rows = await baca(ASSET_STORE, store => Promise.all(ids.map(id => store.get(id))));
        return rows.filter(row => row?.activity_id === activityId);
      },
    };
    const result = await queryHalamanSnapshot({ source, cache: queryCache,
      scope: [ownerId, kodeSatker, activityId], meta,
      query: { search, category, filters, sort }, page, size, pendingRevision, signal, batchSize: 512 });
    const latestMeta = await db.get(META_STORE, activityId);
    if (bolehBaca(latestMeta, ownerId) && latestMeta.revision === meta.revision &&
      latestMeta.lastSync === meta.lastSync) return { ...result, meta: latestMeta };
    queryCache.clear();
  }
  throw new Error("Data offline sedang diperbarui. Coba muat ulang daftar setelah sinkron selesai.");
}

/**
 * Legacy/full-map reader: all snapshot rows for an activity, sorted created_at desc.
 * Returns null when no servable snapshot exists (absent OR past the 7-day
 * TTL — check isSnapshotExpired(await snapshotMeta(id)) to tell them apart).
 */
export async function getSnapshotAssets(activityId, ownerId) {
  if (!activityId || !pemilikAktif(ownerId)) return null;
  try {
    const db = await getDB();
    const tx = db.transaction([META_STORE, ASSET_STORE], "readonly");
    const rows = await abortOnFailure(tx, async () => {
      const meta = await tx.objectStore(META_STORE).get(activityId);
      const items = bolehBaca(meta, ownerId) ? await assetIndex(tx).getAll(activityId) : null;
      await tx.done;
      return items;
    });
    if (!rows || !pemilikAktif(ownerId)) return null;
    rows.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    return rows;
  } catch {
    return null;
  }
}

/**
 * Upsert one (optimistically edited) row so an offline reload shows the
 * change. No-ops unless a snapshot already exists for the activity, and
 * always strips non-projection fields (photos etc.) before writing.
 */
export async function upsertSnapshotAsset(activityId, row, ownerId) {
  if (!activityId || !row?.id || !pemilikAktif(ownerId)) return;
  try {
    const db = await getDB();
    // BACA-GABUNG-TULIS, bukan ganti-buta (temuan audit G3 — tiga cacat
    // berakar di sini): (1) pemanggil sering hanya membawa POTONGAN baris
    // (PATCH edit luring; baris tak ketemu di daftar state karena galeri &
    // kartu HP memakai daftar berbeda) → ganti-buta menjadikan potongan itu
    // seluruh baris, field lain lenyap dari data luring; (2) respons tulis
    // server tak memuat field turunan proyeksi list (doc_total/doc_checked/
    // doc_summary/siman) → ganti-buta menghapus nilainya yang sudah benar.
    // Menggabung dengan rekaman lama membuat potongan tetap potongan.
    // Satu transaksi baca-tulis: dua upsert paralel tidak boleh membaca dasar
    // yang sama lalu menimpa hasil satu sama lain (termasuk versi lebih baru).
    const tx = db.transaction(WRITE_STORES, "readwrite");
    await abortOnFailure(tx, async () => {
      const meta = await tx.objectStore(META_STORE).get(activityId);
      if (meta?.userId !== ownerId || !pemilikAktif(ownerId)) return tx.done;
      const lama = await tx.objectStore(ASSET_STORE).get(row.id);
      const dasar = lama && lama.activity_id === activityId ? lama : {};
      const clean = toSnapshotRow({ ...gabungVersiBaris(dasar, row), activity_id: activityId });
      await tx.objectStore(ASSET_STORE).put(clean);
      await tx.objectStore(QUERY_STORE).put(projectQuery(clean));
      await bumpRevision(tx, activityId, { id: row.id, type: "upsert" });
      await tx.done;
    });
    invalidateQueryCache(activityId);
  } catch {
    // Best-effort cache maintenance — the queue still holds the real change.
  }
}

/** Hapus SATU baris dari snapshot (setelah aset dihapus) agar reload offline
 *  tidak menampilkan aset yang sudah tidak ada. */
export async function removeSnapshotAsset(activityId, id, ownerId) {
  if (!activityId || !id || !pemilikAktif(ownerId)) return;
  try {
    const db = await getDB();
    const tx = db.transaction(WRITE_STORES, "readwrite");
    await abortOnFailure(tx, async () => {
      const meta = await tx.objectStore(META_STORE).get(activityId);
      if (meta?.userId !== ownerId || !pemilikAktif(ownerId)) return tx.done;
      const row = await tx.objectStore(ASSET_STORE).get(id);
      if (row?.activity_id === activityId) await deleteRows(tx, [id]);
      // GET yang masih berjalan mungkin sudah membawa id yang belum ada di cache.
      await bumpRevision(tx, activityId, { id, type: "delete" });
      await tx.done;
    });
    invalidateQueryCache(activityId);
  } catch {
    // best-effort — TTL akan membereskan bila gagal
  }
}

/** Remove one activity's snapshot (rows + meta). */
export async function clearSnapshot(activityId, ownerId) {
  if (!activityId || !pemilikAktif(ownerId)) return;
  invalidateQueryCache(activityId);
  try {
    const db = await getDB();
    const tx = db.transaction(WRITE_STORES, "readwrite");
    await abortOnFailure(tx, async () => {
      const store = tx.objectStore(META_STORE);
      const meta = await store.get(activityId);
      if (!pemilikAktif(ownerId) || meta?.userId !== ownerId) return tx.done;
      await deleteRows(tx, await assetIndex(tx).getAllKeys(activityId));
      await store.delete(activityId);
      await tx.done;
    });
  } catch {
    // ignore — worst case the TTL retires it
  }
}

/** Wipe every snapshot (all activities). Used on manual logout / user switch. */
export async function clearAllSnapshots() {
  invalidateQueryCache();
  try {
    const db = await getDB();
    const tx = db.transaction(WRITE_STORES, "readwrite");
    await abortOnFailure(tx, async () => {
      tx.objectStore(ASSET_STORE).clear();
      tx.objectStore(QUERY_STORE).clear();
      tx.objectStore(META_STORE).clear();
      await tx.done;
    });
  } catch {
    // ignore
  }
}

/**
 * Login guard: if any stored snapshot belongs to a DIFFERENT user, wipe all
 * snapshots first — cached asset data must never leak across accounts on a
 * shared device. Same-user re-login keeps the cache (field data protection).
 */
export async function ensureSnapshotOwner(userId) {
  if (!pemilikAktif(userId)) return;
  try {
    const db = await getDB();
    const tx = db.transaction(WRITE_STORES, "readwrite");
    await abortOnFailure(tx, async () => {
      const store = tx.objectStore(META_STORE);
      const metas = await store.getAll();
      if (!pemilikAktif(userId)) return tx.done;
      for (const meta of metas) {
        if (meta.userId === userId) continue;
        await deleteRows(tx, await assetIndex(tx).getAllKeys(meta.activityId));
        await store.delete(meta.activityId);
      }
      await tx.done;
    });
    invalidateQueryCache();
  } catch {
    // Cache tanpa pemilik yang cocok tetap tertutup bagi pembaca.
  }
}
