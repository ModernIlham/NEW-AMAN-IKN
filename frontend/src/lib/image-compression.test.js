import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { compressDataUrl } from "./imageCompression";

describe("kompresi ulang foto kamera", () => {
  const sekali = 1;
  const close = jest.fn();
  const aslinya = new Map();

  const pasang = (nama, value) => {
    aslinya.set(nama, Object.getOwnPropertyDescriptor(globalThis, nama));
    Object.defineProperty(globalThis, nama, { configurable: true, value });
  };

  beforeEach(() => {
    pasang(
      "fetch",
      jest.fn().mockResolvedValue({
        ok: true,
        blob: jest.fn().mockResolvedValue(new Blob()),
      })
    );
    pasang(
      "createImageBitmap",
      jest.fn().mockResolvedValue({ width: 1920, height: 1024, close })
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    close.mockClear();
    for (const [nama, asli] of aslinya) {
      if (asli) {
        Object.defineProperty(globalThis, nama, asli);
      } else {
        Reflect.deleteProperty(globalThis, nama);
      }
    }
  });

  it.each(["jpeg", "webp", "png"])(
    "mempertahankan byte %s yang memenuhi batas",
    async (format) => {
      const data = `data:image/${format};base64,AAAA`;
      const draw = jest.spyOn(HTMLCanvasElement.prototype, "getContext");

      await expect(
        compressDataUrl(data, { reuseCameraOutput: true })
      ).resolves.toBe(data);
      expect(draw).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledTimes(sekali);
    }
  );

  it.each([{ maxDim: 900 }, { maxBytes: 2 }, { reuseCameraOutput: false }])(
    "melakukan enkode bila perlu %j",
    async (opts) => {
      const data = "data:image/jpeg;base64,AAAA";
      const drawImage = jest.fn();
      jest
        .spyOn(HTMLCanvasElement.prototype, "getContext")
        .mockReturnValue({ drawImage });
      jest
        .spyOn(HTMLCanvasElement.prototype, "toDataURL")
        .mockReturnValue("data:image/jpeg;base64,BB");

      await expect(
        compressDataUrl(data, { reuseCameraOutput: true, ...opts })
      ).resolves.not.toBe(data);
      expect(drawImage).toHaveBeenCalledTimes(sekali);
      expect(close).toHaveBeenCalledTimes(sekali);
    }
  );
});
