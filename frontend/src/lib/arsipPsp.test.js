import axios from "axios";
import { kirimArsipPsp } from "./arsipPsp";

jest.mock("axios");
beforeEach(() => jest.resetAllMocks());

test("unggahan terputus hanya dikonfirmasi dengan jenis dan sidik berkas yang cocok", async () => {
  const semula = globalThis.crypto;
  Object.defineProperty(globalThis, "crypto", { configurable: true, value: {
    subtle: { digest: async () => new Uint8Array([1, 255]).buffer },
  } });
  try {
    const file = new File(["scan"], "SK.pdf");
    file.arrayBuffer = async () => new ArrayBuffer(4);
    const lampiran = [{ jenis: "sk_psp", sha256_asli: "01ff" }];
    axios.post.mockRejectedValue({ code: "ECONNABORTED" });
    axios.get.mockResolvedValue({ data: { lampiran } });
    await expect(kirimArsipPsp("/sk", { file, jenis: "sk_psp" })).resolves.toEqual({ lampiran });
    await expect(kirimArsipPsp("/sk", { file, jenis: "lain" })).rejects.toThrow(/belum dapat dikonfirmasi/);
    expect(axios.post).toHaveBeenCalledTimes(2);
  } finally {
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: semula });
  }
});

test("penolakan admin atau tanggal tidak dianggap sebagai gangguan jaringan", async () => {
  axios.post.mockRejectedValueOnce({ response: { status: 403, data: { detail: "Khusus admin" } } });
  await expect(kirimArsipPsp("/sk", { penetapan: { nomor: "A", tanggal: "2025-01-01" } }))
    .rejects.toThrow("Khusus admin");
  expect(axios.get).not.toHaveBeenCalled();
});
