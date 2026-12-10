import "../../uji/indexedDB";
import { deleteDB } from "idb";
import { act, renderHook, waitFor } from "@testing-library/react";
import axios from "axios";
import { useOptimisticQueue } from "../useOptimisticQueue";
import { kunciDraf, muatDraf } from "../../lib/drafAset";

jest.mock("axios", () => {
  const upload = { patch: jest.fn(), put: jest.fn(), post: jest.fn(), get: jest.fn(), interceptors: { request: { use: () => {} } } };
  return { create: () => upload, upload };
});
jest.mock("sonner", () => ({ toast: { error: jest.fn() } }));
jest.mock("../../lib/connectivity", () => ({ checkReachable: async () => true, REACHABILITY_RETRY_MS: 10000 }));


function tertunda() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
const item = asset_name => ({ tempId: "a", isEdit: true, editId: "a", usePatch: true,
  baseVersion: 5, payload: { asset_name, activity_id: "keg" } });

beforeEach(async () => { await deleteDB("aman_save_queue"); localStorage.setItem("user", JSON.stringify({ id: "alice" })); });

test("callback simpan pertama melihat edit kedua, callback terakhir melihat antrean kosong", async () => {
  const a = tertunda(), b = tertunda();
  axios.upload.patch.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const terlihat = [];
  const onItemSaved = jest.fn();
  const p = renderHook(() => useOptimisticQueue({ onItemSaved,
    onRowSynced: () => terlihat.push(p.result.current.getPendingItems().map(it => it.payload.asset_name)) }));
  let pertama, kedua;
  act(() => { pertama = p.result.current.enqueue(item("Pertama")); });
  act(() => { kedua = p.result.current.enqueue(item("Kedua")); });
  await act(async () => { await pertama.persisted; });
  await waitFor(() => expect(axios.upload.patch).toHaveBeenCalledTimes(1));
  await act(async () => { a.resolve({ data: { id: "a", version: 6 } }); await pertama; });
  expect(terlihat).toEqual([["Kedua"]]);
  expect(onItemSaved).not.toHaveBeenCalled();
  await waitFor(() => expect(p.result.current.syncStatuses.a.status).toBe("saving"));
  expect(axios.upload.patch.mock.calls[1][2].headers["If-Match"]).toBe("6");
  await act(async () => { b.resolve({ data: { id: "a", version: 7 } }); await kedua; });
  expect(terlihat).toEqual([["Kedua"], []]);
  expect(onItemSaved).toHaveBeenCalledTimes(1);
  expect(p.result.current.getPendingItems()).toEqual([]);
});

test("versi rekan tidak diambil otomatis untuk melewati pemeriksaan konflik server", async () => {
  const p = renderHook(() => useOptimisticQueue({ getLatestVersion: () => 99 }));
  axios.upload.patch.mockResolvedValue({ data: { id: "a", version: 6 } });
  await act(async () => { await p.result.current.enqueue(item("Edit")); });
  expect(axios.upload.patch.mock.calls[0][2].headers["If-Match"]).toBe("5");
});

test("antrean menunggu kunci dari server dan mengirim setelah kunci tersedia", async () => {
  const pastikanKunci = jest.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  axios.upload.patch.mockResolvedValue({ data: { id: "a", version: 6 } });
  const p = renderHook(() => useOptimisticQueue({ pastikanKunci }));
  await act(async () => { await p.result.current.enqueue(item("Edit aset")).persisted; });
  await waitFor(() => expect(p.result.current.syncStatuses.a?.error).toMatch(/Menunggu pengguna lain/));
  expect(axios.upload.patch).not.toHaveBeenCalled();
  act(() => p.result.current.flushPending());
  await waitFor(() => expect(axios.upload.patch).toHaveBeenCalledTimes(1));
  expect(axios.upload.patch.mock.calls[0][2].headers["If-Match"]).toBe("5");
});

test.each([["Merek asal", true], ["Merek rekan", false]])("rebase skalar terhadap merek server %p", async (brand, aman) => {
  axios.upload.get.mockResolvedValue({ data: { id: "a", version: 6, brand, notes: "Catatan rekan" } });
  axios.upload.patch.mockRejectedValueOnce({ response: { status: 409, data: { detail: { current_version: 6 } } } })
    .mockResolvedValue({ data: { id: "a", version: 7 } });
  const p = renderHook(() => useOptimisticQueue({}));
  await act(async () => { await p.result.current.enqueue({ ...item("Edit"), payload: { brand: "Merek saya" },
    baseValues: { brand: "Merek asal" } }).persisted; });
  if (aman) {
    await waitFor(() => expect(p.result.current.getPendingItems()).toHaveLength(0));
    const [awal, berikut] = axios.upload.patch.mock.calls;
    expect(berikut[1]).toEqual(awal[1]);
    expect(berikut[2].headers["If-Match"]).toBe("6");
    expect(berikut[2].headers["Idempotency-Key"]).not.toBe(awal[2].headers["Idempotency-Key"]);
  } else {
    await waitFor(() => expect(p.result.current.syncStatuses.a?.status).toBe("conflict"));
    expect(axios.upload.patch).toHaveBeenCalledTimes(1);
  }
});

test("409 idempotensi sedang diproses mengulang kunci identik tanpa konflik/rebase", async () => {
  const onConflict = jest.fn();
  axios.upload.patch.mockRejectedValueOnce({ response: { status: 409,
    data: { detail: "Permintaan dengan kunci idempotensi ini sedang diproses, coba lagi sebentar" } } });
  axios.upload.patch.mockResolvedValue({ data: { id: "a", version: 6 } });
  const p = renderHook(() => useOptimisticQueue({ onConflict, getLatestVersion: () => 99 }));
  let saving;
  await act(async () => { saving = p.result.current.enqueue(item("Photo retry")); await saving.persisted; });
  await act(async () => { await saving.catch(() => {}); });
  expect(onConflict).not.toHaveBeenCalled();
  act(() => p.result.current.flushPending());
  await waitFor(() => expect(axios.upload.patch).toHaveBeenCalledTimes(2));
  const first = axios.upload.patch.mock.calls[0], next = axios.upload.patch.mock.calls[1];
  expect(next[1]).toEqual(first[1]);
  expect(next[2].headers["Idempotency-Key"]).toBe(first[2].headers["Idempotency-Key"]);
  expect(next[2].headers["If-Match"]).toBe("5");
  await waitFor(() => expect(p.result.current.getPendingItems()).toHaveLength(0));
});

test.each([
  ["koneksi putus sebelum respons", () => Promise.reject(new Error("Network Error"))],
  ["API sementara menolak mutasi", () => Promise.reject({ response: { status: 503 } })],
  ["respons menunjuk aset yang keliru", () => Promise.resolve({ data: { id: "other", version: 6 } })],
])("%s mempertahankan foto dan kunci sampai konfirmasi sah", async (_label, firstResponse) => {
  axios.upload.patch.mockImplementationOnce(firstResponse).mockResolvedValue({ data: { id: "a", version: 6 } });
  const p = renderHook(() => useOptimisticQueue({}));
  const edit = { ...item("Foto"), payload: { photo_ops: { add: ["foto"] } } };
  let saving;
  await act(async () => {
    saving = p.result.current.enqueue(edit);
    await saving.persisted;
    await saving.catch(() => {});
  });
  expect(p.result.current.getPendingItems()[0].payload).toEqual(edit.payload);
  act(() => p.result.current.flushPending());
  await waitFor(() => expect(p.result.current.getPendingItems()).toHaveLength(0));
  const [first, second] = axios.upload.patch.mock.calls;
  expect(second.slice(0, 2)).toEqual(first.slice(0, 2));
  expect(second[2].headers).toEqual(first[2].headers);
});

test.each([401, 403, 422, 423])("HTTP %s menyimpan muatan untuk tindakan pengguna", async status => {
  axios.upload.patch.mockRejectedValueOnce({ response: { status } });
  const p = renderHook(() => useOptimisticQueue({}));
  const edit = { ...item("Perubahan tertunda"), payload: { photo_ops: { add: ["foto"] } } };
  let saving;
  await act(async () => {
    saving = p.result.current.enqueue(edit);
    await saving.persisted;
    await saving.catch(() => {});
  });
  await waitFor(() => expect(p.result.current.syncStatuses.a).toMatchObject({ status: "failed", locked: true }));
  expect(p.result.current.actionCount).toBe(1);
  expect(p.result.current.getPendingItems()[0].payload).toEqual(edit.payload);

  await act(async () => { p.result.current.flushPending(); });
  expect(axios.upload.patch).toHaveBeenCalledTimes(1);
  expect(p.result.current.getPendingItems()).toHaveLength(1);
});

test("batal menghapus mempertahankan foto; konfirmasi menghapus seluruh operasi satu aset sekali", async () => {
  const confirm = jest.spyOn(window, "confirm").mockReturnValue(false);
  const online = jest.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const onItemDismissed = jest.fn();
  const p = renderHook(() => useOptimisticQueue({ onItemDismissed }));
  await act(async () => {
    await p.result.current.enqueue({ ...item("first"), payload: { photo_ops: { add: ["foto"] } } }).persisted;
    await p.result.current.enqueue(item("second")).persisted;
  });
  act(() => p.result.current.dismiss("a"));
  expect(p.result.current.getPendingItems()).toHaveLength(2);
  expect(onItemDismissed).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  act(() => p.result.current.dismiss("a"));
  await waitFor(() => expect(p.result.current.getPendingItems()).toHaveLength(0));
  expect(onItemDismissed).toHaveBeenCalledTimes(1);
  online.mockRestore(); confirm.mockRestore();
});


test("konflik dengan foto dipindahkan dari antrean ke draf lokal", async () => {
  const onConflict = jest.fn();
  axios.upload.patch.mockRejectedValueOnce({ response: { status: 409, data: {
    detail: { current_version: 6, current: { activity_id: "keg" } },
  } } });
  const p = renderHook(() => useOptimisticQueue({ onConflict }));
  const operasi = { ...item("Edit"), editId: "foto-konflik", activityId: "keg",
    payload: { notes: "", photo_ops: { keep: [0], add: ["foto-baru"] } },
    baseValues: { notes: "Catatan lama" } };
  await act(async () => {
    const simpan = p.result.current.enqueue(operasi);
    await simpan.persisted;
    await simpan.catch(() => {});
  });
  await waitFor(() => expect(p.result.current.getPendingItems()).toHaveLength(0));
  const draf = await muatDraf(kunciDraf("alice", "keg", "foto-konflik"));
  expect(draf.formData.notes).toBe("");
  expect(draf.fieldPerubahan).toContain("notes");
  expect(draf.fotoBaru[0].newData).toBe("foto-baru");
  expect(onConflict).toHaveBeenCalledWith("foto-konflik", expect.objectContaining({ message: expect.stringContaining("draf") }));
});
