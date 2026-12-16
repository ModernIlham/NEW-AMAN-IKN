// Pratinjau metadata TIFF kecil saja. Georeferensi dan ubin final dihitung
// dari sumber asli di server, termasuk untuk BigTIFF atau CRS lain.
import {
  crsDariGeoKeys,
  batasWgs84,
  rencanaZoom,
  resolusiMeter,
  tanggalDariTiff,
} from "./proyeksiCitra";

const AWAL = 0;
const HEADER_MIN = 8;
const PANJANG_MAGIC = 4;
const MAKS = 274_877_906_944;
const PRATINJAU = 268_435_456;
const BIG_LE = 0x49_49_2b_00;
const BIG_BE = 0x4d_4d_00_2b;
const TIFF_LE = 0x49_49_2a_00;
const TIFF_BE = 0x4d_4d_00_2a;
const BAGI_DUA = 2;

const bacaMetadata = async (file) => {
  const { fromBlob } = await import("geotiff");
  const tiff = await fromBlob(file);
  const utama = await tiff.getImage(AWAL);
  const crs = crsDariGeoKeys(utama.getGeoKeys());
  if (crs.galat) {
    throw new Error(crs.galat);
  }
  const W = utama.getWidth();
  const H = utama.getHeight();
  const [x0, y0] = utama.getOrigin();
  const [rx, ry] = utama.getResolution();
  const kotak = [
    Math.min(x0, x0 + W * rx),
    Math.min(y0, y0 + H * ry),
    Math.max(x0, x0 + W * rx),
    Math.max(y0, y0 + H * ry),
  ];
  const batas = batasWgs84(kotak, crs);
  const latTengah = (batas.utara + batas.selatan) / BAGI_DUA;
  const mpp = resolusiMeter(rx, crs, latTengah);
  const rencana = rencanaZoom(batas, mpp);

  let tanggal = "";
  try {
    tanggal = tanggalDariTiff(await utama.fileDirectory.loadValue("DateTime"));
  } catch {
    /*
    opsional
    */
  }
  return { lebar: W, tinggi: H, meterPerPiksel: mpp, rencana, tanggal };
};

export const bukaGeoTiff = async (file) => {
  if (file.size < HEADER_MIN) {
    throw new Error("Berkas ini bukan GeoTIFF.");
  }
  if (file.size > MAKS) {
    throw new Error("Ukuran maksimum GeoTIFF 256 GiB.");
  }
  const view = new DataView(
    await file.slice(AWAL, PANJANG_MAGIC).arrayBuffer()
  );
  const kode = view.getUint32(AWAL);
  if (kode === BIG_LE || kode === BIG_BE) {
    return null;
  }
  if (kode !== TIFF_LE && kode !== TIFF_BE) {
    throw new Error("Berkas ini bukan GeoTIFF.");
  }
  if (file.size > PRATINJAU) {
    return null;
  }
  try {
    return await bacaMetadata(file);
  } catch {
    return null;
  }
};
