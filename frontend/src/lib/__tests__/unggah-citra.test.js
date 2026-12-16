import { createHash, webcrypto } from "node:crypto";
import axios from "axios";
import { openDB } from "idb";
import { waitFor } from "@testing-library/react";
import {
  amatiCitra,
  jedaCitra,
  lanjutCitra,
  mulaiCitra,
  pulihkanCitra,
  putusSesiCitra,
  sidikCitra,
  statusCitra,
} from "../unggah-citra";
import { bukaGeoTiff } from "../ubinCitra";

jest.mock("idb", () => ({ openDB: jest.fn() }));
jest.mock("axios", () => ({ request: jest.fn(), get: jest.fn() }));
jest.mock("sonner", () => ({
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn() },
}));

describe("unggah GeoTIFF", () => {
  const bagian = 4_194_304;
  const ukuran = bagian + 2000;
  const file = (byte = 42) => ({
    size: ukuran,
    slice(i, j) {
      const n = Math.min(j, ukuran) - i;
      return {
        size: n,
        arrayBuffer: () => new Uint8Array(n).fill(byte).buffer,
      };
    },
  });
  const sha = (data) => createHash("sha256").update(data).digest();
  const awal = sha(
    Buffer.concat([Buffer.alloc(32), sha(Buffer.alloc(bagian, 42))])
  );
  const sidik = sha(
    Buffer.concat([awal, sha(Buffer.alloc(2000, 42))])
  ).toString("hex");
  const info = { id: "peta", bagian, ukuran, sidik, offset: bagian };
  const meta = { nama: "Drone", tanggal_rekam: "2026-12-01", sumber: "Uji" };
  const akun = { id: "pemilik", role: "admin", kode_satker: "sat" };
  const kunci = "aman:citra:pemilik:sat";

  beforeEach(() => {
    Object.defineProperty(window, "crypto", {
      value: webcrypto,
      configurable: true,
    });
    localStorage.setItem("token", "awal");
    localStorage.setItem("user", JSON.stringify(akun));
    axios.request.mockReset();
    axios.get.mockReset().mockResolvedValue({ data: info });
  });

  afterEach(() => {
    putusSesiCitra();
    localStorage.clear();
  });

  test("sidik dibaca per bagian, cocok dengan SHA-256 berantai server", async () => {
    const lapor = jest.fn();
    const hasil = await sidikCitra(file(), lapor);

    expect(hasil.sidik).toBe(sidik);
    expect(lapor).toHaveBeenNthCalledWith(1, bagian);
    expect(lapor).toHaveBeenNthCalledWith(2, ukuran);
  });

  test("jaringan putus dan balasan hilang mengulang dengan kunci dan posisi yang sama", async () => {
    axios.request
      .mockRejectedValueOnce({ request: {} })
      .mockResolvedValueOnce({ data: { ...info, offset: 0 } })
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce({ data: info })
      .mockResolvedValueOnce({ data: { offset: ukuran } });
    const berhenti = amatiCitra(() => {
      if (statusCitra()?.fase === "menunggu") {
        setTimeout(() => window.dispatchEvent(new Event("online")), 2);
      }
    });
    await mulaiCitra(file(), null, meta);
    berhenti();
    const req = axios.request.mock.calls.map(([opsi]) => opsi);

    expect(req).toHaveLength(5);
    expect(req[0].data.kunci).toBe(req[1].data.kunci);
    expect(req[2].url).toBe(req[3].url);
    expect(req[4].data.size).toBe(2000);
    expect(statusCitra()).toBeNull();
    expect(localStorage.getItem(kunci)).toBeNull();
  });

  test("401 berhenti, masuk pada satker lain tidak melanjutkan, akun asli meneruskan sisanya", async () => {
    axios.request
      .mockResolvedValueOnce({ data: { ...info, offset: 0 } })
      .mockResolvedValueOnce({ data: info })
      .mockRejectedValueOnce({ response: { status: 401 } });
    await mulaiCitra(file(), null, meta);

    expect(JSON.parse(localStorage.getItem(kunci)).id).toBe("peta");

    localStorage.setItem("token", "baru");
    localStorage.setItem("satker_aktif", "lain");
    await pulihkanCitra();

    expect(axios.request).toHaveBeenCalledTimes(3);

    localStorage.removeItem("satker_aktif");
    axios.request
      .mockResolvedValueOnce({ data: info })
      .mockResolvedValueOnce({ data: { offset: ukuran } });
    await pulihkanCitra();
    await waitFor(() => expect(axios.request).toHaveBeenCalledTimes(5));
    const opsi = axios.request.mock.calls[4][0];

    expect(opsi.url).toMatch(/peta\/bagian\/4194304$/);
    expect(opsi.headers.Authorization).toBe("Bearer baru");
    expect(localStorage.getItem(kunci)).toBeNull();
  });

  test("izin baca yang masih berlaku memulihkan berkas tanpa memilih ulang setelah tab ditutup", async () => {
    const tersimpan = { ...meta, id: "peta", ukuran, kunci: "lokal", sidik };
    localStorage.setItem(kunci, JSON.stringify(tersimpan));
    const handle = {
      queryPermission: jest.fn().mockResolvedValue("granted"),
      getFile: jest.fn().mockResolvedValue(file()),
    };
    const db = {
      get: jest.fn().mockResolvedValue(handle),
      delete: jest.fn().mockResolvedValue(undefined),
      close: jest.fn(),
    };
    openDB.mockResolvedValue(db);
    const asli = Object.getOwnPropertyDescriptor(window, "indexedDB");
    Object.defineProperty(window, "indexedDB", {
      value: {},
      configurable: true,
    });
    const aktivitas = jest.fn();
    window.addEventListener("aman:citra-aktif", aktivitas);
    try {
      axios.request
        .mockResolvedValueOnce({ data: info })
        .mockResolvedValueOnce({ data: { offset: ukuran } });
      await pulihkanCitra();
      expect(db.get).toHaveBeenCalledWith("berkas", "lokal");
      expect(handle.getFile).toHaveBeenCalledTimes(1);
      expect(axios.request.mock.calls[1][0].url).toMatch(/bagian\/4194304$/);
      expect(db.delete).toHaveBeenCalledWith("berkas", "lokal");
      expect(aktivitas).toHaveBeenCalled();
      expect(statusCitra()).toBeNull();
    } finally {
      window.removeEventListener("aman:citra-aktif", aktivitas);
      if (asli) Object.defineProperty(window, "indexedDB", asli);
      else delete window.indexedDB;
    }
  });

  test("balasan terakhir hilang setelah server menerima seluruh berkas", async () => {
    const tersimpan = { ...meta, id: "peta", ukuran, kunci: "akhir", sidik };
    localStorage.setItem(kunci, JSON.stringify(tersimpan));
    axios.get.mockResolvedValueOnce({ data: { ...info, offset: ukuran } });
    await pulihkanCitra();
    expect(localStorage.getItem(kunci)).toBeNull();
    expect(statusCitra()).toBeNull();
    expect(axios.request).not.toHaveBeenCalled();
  });

  test("setelah crash, berkas dengan ukuran sama tetapi isi berbeda ditolak sebelum pengiriman", async () => {
    const tersimpan = { ...meta, id: "peta", ukuran, kunci: "lama", sidik };
    localStorage.setItem(kunci, JSON.stringify(tersimpan));
    await pulihkanCitra();

    expect(statusCitra().fase).toBe("jeda");
    expect(statusCitra().posisi).toBe(bagian);

    await mulaiCitra(file(43), null, statusCitra());

    expect(statusCitra().pesan).toMatch(/berbeda/);
    expect(axios.request).not.toHaveBeenCalled();

    axios.request
      .mockResolvedValueOnce({ data: info })
      .mockResolvedValueOnce({ data: { offset: ukuran } });
    await mulaiCitra(file(), null, tersimpan);

    expect(axios.request.mock.calls[1][0].data.size).toBe(2000);
    expect(statusCitra()).toBeNull();
  });

  test("jeda menghentikan percobaan otomatis sampai pengguna memilih lanjutkan", async () => {
    axios.request.mockRejectedValueOnce({ request: {} });
    const transfer = mulaiCitra(file(), null, meta);
    await waitFor(() => expect(statusCitra()?.fase).toBe("menunggu"));
    jedaCitra();
    await transfer;

    expect(statusCitra().fase).toBe("jeda");

    axios.request
      .mockResolvedValueOnce({ data: info })
      .mockResolvedValueOnce({ data: { offset: ukuran } });

    expect(lanjutCitra()).toBe(true);

    await waitFor(() => expect(statusCitra()).toBeNull());

    expect(axios.request).toHaveBeenCalledTimes(3);
  });

  test("BigTIFF besar dibuka hanya dengan membaca empat byte header", async () => {
    const slice = jest.fn(() => ({
      arrayBuffer: () => new Uint8Array([73, 73, 43, 0]).buffer,
    }));

    await expect(
      bukaGeoTiff({ size: 10 * 1024 ** 3, slice })
    ).resolves.toBeNull();
    expect(slice).toHaveBeenCalledWith(0, 4);
    expect(slice).toHaveBeenCalledTimes(1);
  });
});
