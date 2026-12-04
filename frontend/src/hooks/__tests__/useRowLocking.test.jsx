import { act, renderHook } from "@testing-library/react";
import axios from "axios";
import { useRowLocking } from "../useRowLocking";
jest.mock("axios");
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise }; }
beforeEach(() => jest.clearAllMocks());
test("refresh setelah resync membatalkan polling lama dan respons kegiatan lama tidak mengganti lock", async () => {
  const a = deferred(), b = deferred(), c = deferred();
  axios.get.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise).mockReturnValueOnce(c.promise);
  const props = { activityId: "A", user: { id: "u", kode_satker: "s" }, wsSend: jest.fn() };
  const { result, rerender, unmount } = renderHook(useRowLocking, { initialProps: props });
  let refresh;
  act(() => { refresh = result.current.refreshLocks(); });
  expect(axios.get.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => { b.resolve({ data: { locks: { fresh: { user_name: "Baru" } } } }); await refresh; });
  await act(async () => { a.resolve({ data: { locks: { stale: {} } } }); });
  expect(result.current.rowLocks).toEqual({ fresh: { user_name: "Baru" } });
  rerender({ ...props, activityId: "B" });
  unmount(); expect(axios.get.mock.calls[2][1].signal.aborted).toBe(true);
  await act(async () => { c.resolve({ data: { locks: { wrong: {} } } }); });
});

test("dua sesi editor memakai kunci berbeda dan hilangnya lease terdeteksi saat kembali", async () => {
  axios.get.mockResolvedValue({ data: { locks: {} } });
  axios.post.mockImplementation(async url => ({ data: url.endsWith("/heartbeat") ? { renewed: false } : { locked: true } }));
  const props = { activityId: "A", user: { id: "u" }, wsSend: jest.fn() };
  const a = renderHook(() => useRowLocking(props));
  const b = renderHook(() => useRowLocking(props));
  expect(a.result.current.sessionId).not.toBe(b.result.current.sessionId);
  await act(async () => { await a.result.current.lockAsset("aset-a"); });
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/heartbeat$/), { asset_id: "aset-a" },
    expect.objectContaining({ headers: expect.objectContaining({ "x-session-id": a.result.current.sessionId }) }));
  await act(async () => { await a.result.current.lockAsset("aset-a", { otomatis: true }); });
  expect(props.wsSend).toHaveBeenCalledTimes(2);
});

test("reload memakai kembali lease sebelumnya, navigasi baru memakai sesi baru", () => {
  axios.get.mockResolvedValue({ data: { locks: {} } });
  sessionStorage.setItem("inv_session_id", "sesi-sebelumnya");
  const metodeAsli = performance.getEntriesByType;
  performance.getEntriesByType = jest.fn().mockReturnValueOnce([{ type: "reload" }]).mockReturnValue([{ type: "navigate" }]);
  try {
    const props = { activityId: null, user: { id: "u" }, wsSend: jest.fn() };
    expect(renderHook(() => useRowLocking(props)).result.current.sessionId).toBe("sesi-sebelumnya");
    expect(renderHook(() => useRowLocking(props)).result.current.sessionId).not.toBe("sesi-sebelumnya");
  } finally {
    performance.getEntriesByType = metodeAsli;
    sessionStorage.removeItem("inv_session_id");
  }
});
