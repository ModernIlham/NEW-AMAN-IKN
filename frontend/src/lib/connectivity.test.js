import { checkReachable } from "./connectivity";

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

test.each([
  ["backend sehat", { ok: true, json: async () => ({ ok: true }) }, true],
  ["Wi-Fi menampilkan portal HTML", { ok: true, json: async () => { throw new SyntaxError(); } }, false],
  ["JSON dari layanan lain", { ok: true, json: async () => ({ status: "ok" }) }, false],
  ["backend dalam pemeliharaan", { ok: false }, false],
])("probe keterjangkauan: %s", async (_label, response, expected) => {
  global.fetch = jest.fn().mockResolvedValue(response);
  expect(await checkReachable()).toBe(expected);
});
