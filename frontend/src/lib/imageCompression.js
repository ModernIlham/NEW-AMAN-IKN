// Batas untuk masukan kamera dan berkas pada antrean luring.
export const MAKS_FOTO_ASET_MB = 15;
const KIB = 1024;
const BATAS_UNGGAH = { maxDim: 1920, quality: 0.85, maxBytes: 921_600 };
const MUTU_MINIMUM = 0.4;
const LANGKAH_MUTU = 0.1;
const SISI_THUMBNAIL = 100;
const MUTU_THUMBNAIL = 0.7;
const PNG = "image/png";
const WEBP = "image/webp";
const JPEG = "image/jpeg";
const ASAL = 0;
const SATU_PIKSEL = 1;
const SKALA_ASLI = 1;
const TENGAH = 0.5;
const BYTE_PER_KARAKTER_BASE64 = 0.75;
const AWAL_PAYLOAD = 1;

export const galatFotoAset = (file) => {
  if (!file?.type?.startsWith("image/")) {
    return "Berkas harus berupa gambar";
  }
  if (file.size > MAKS_FOTO_ASET_MB * KIB * KIB) {
    return `Ukuran foto maksimal ${MAKS_FOTO_ASET_MB} MB`;
  }
  return "";
};

// Perkiraan ukuran setelah dekode, tanpa menyalin string besar.
export const dataUrlBytes = (dataUrl) => {
  if (typeof dataUrl !== "string") {
    return ASAL;
  }
  const awal = dataUrl.indexOf(",") + AWAL_PAYLOAD;
  return Math.floor((dataUrl.length - awal) * BYTE_PER_KARAKTER_BASE64);
};

const bacaGambar = async (url) => {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
};

const muatBerkas = async (file) => {
  const url = URL.createObjectURL(file);
  try {
    return await bacaGambar(url);
  } finally {
    URL.revokeObjectURL(url);
  }
};

// Pertahankan alfa dan tepi huruf selama ukuran PNG masih memadai.
const enkodeKanvas = (canvas, tipe, { quality, maxBytes }) => {
  const isGrafis = tipe === PNG || tipe === WEBP;
  if (isGrafis) {
    const png = canvas.toDataURL(PNG);
    if (dataUrlBytes(png) <= maxBytes) {
      return png;
    }
  }
  let format = isGrafis ? WEBP : JPEG;
  let mutu = quality;
  let hasil = canvas.toDataURL(format, mutu);
  if (isGrafis && !hasil.startsWith("data:image/webp;")) {
    // Peramban lama mengembalikan PNG jika encoder WebP tidak tersedia.
    // Latar putih mencegah tinta hitam hilang saat JPEG membuang alfa.
    const ctx = canvas.getContext("2d");
    ctx.globalCompositeOperation = "destination-over";
    ctx.fillStyle = "white";
    ctx.fillRect(ASAL, ASAL, canvas.width, canvas.height);
    format = JPEG;
    hasil = canvas.toDataURL(format, mutu);
  }
  while (dataUrlBytes(hasil) > maxBytes && mutu > MUTU_MINIMUM) {
    mutu = Math.max(MUTU_MINIMUM, mutu - LANGKAH_MUTU);
    hasil = canvas.toDataURL(format, mutu);
  }
  return hasil;
};

const encodeScaled = (source, tipe, opsi) => {
  const skala = Math.min(
    SKALA_ASLI,
    opsi.maxDim / Math.max(source.width, source.height)
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(SATU_PIKSEL, Math.round(source.width * skala));
  canvas.height = Math.max(SATU_PIKSEL, Math.round(source.height * skala));
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, ASAL, ASAL, canvas.width, canvas.height);
  return enkodeKanvas(canvas, tipe, opsi);
};

const buatBitmap = async (input) => {
  let blob = input;
  if (typeof input === "string") {
    const response = await fetch(input);
    if (!response.ok) {
      throw new Error("Gagal membaca gambar");
    }
    blob = await response.blob();
  }
  return createImageBitmap(blob, { imageOrientation: "from-image" });
};

// Bitmap sudah tegak sesuai EXIF. Rotasi manual bisa memutarnya dua kali.
const gambarTegak = async (input) => {
  if (typeof createImageBitmap === "function") {
    try {
      return await buatBitmap(input);
    } catch {
      // WebView lama bisa menyediakan fungsi ini tanpa dukungan format terkait.
    }
  }
  return (typeof input === "string" ? bacaGambar : muatBerkas)(input);
};

// Foto pada antrean kamera sudah melalui canvas. Pada percobaan ulang
// luring, pertahankan byte asli jika ukuran dan resolusi sudah memenuhi batas.
const pilihHasil = (source, tipe, opts, hasilKamera) => {
  const batas = { ...BATAS_UNGGAH, ...opts };
  if (hasilKamera && [JPEG, PNG, WEBP].includes(tipe)) {
    const sisi = Math.max(source.width, source.height);
    if (sisi <= batas.maxDim && dataUrlBytes(hasilKamera) <= batas.maxBytes) {
      return hasilKamera;
    }
  }
  return encodeScaled(source, tipe, batas);
};

const kompresGambar = (source, tipe, opts, hasilKamera) => {
  try {
    return pilihHasil(source, tipe, opts, hasilKamera);
  } finally {
    // ImageBitmap mewajibkan close(), HTMLImageElement tidak punya metode ini.
    if (typeof source.close === "function") {
      source.close();
    }
  }
};

export const compressDataUrl = async (srcDataUrl, opts = {}) => {
  if (typeof srcDataUrl !== "string" || !srcDataUrl.startsWith("data:image/")) {
    throw new Error("Bukan data URL gambar");
  }
  const [header] = srcDataUrl.split(/[;,]/u, AWAL_PAYLOAD);
  const source = await gambarTegak(srcDataUrl);
  return kompresGambar(
    source,
    header.slice("data:".length),
    opts,
    opts.reuseCameraOutput ? srcDataUrl : undefined
  );
};

export const compressImageFile = async (file, opts = {}) => {
  if (!file?.type?.startsWith("image/")) {
    throw new Error("Berkas harus berupa gambar");
  }
  const source = await gambarTegak(file);
  return kompresGambar(source, file.type, opts);
};

export const generateThumbnailFromDataUrl = async (
  dataUrl,
  size = SISI_THUMBNAIL,
  quality = MUTU_THUMBNAIL
) => {
  const img = await bacaGambar(dataUrl);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const sisi = Math.min(img.width, img.height);
  const x = (img.width - sisi) * TENGAH;
  const y = (img.height - sisi) * TENGAH;
  ctx.fillStyle = "white";
  ctx.fillRect(ASAL, ASAL, size, size);
  ctx.drawImage(img, x, y, sisi, sisi, ASAL, ASAL, size, size);
  return canvas.toDataURL(JPEG, quality);
};
