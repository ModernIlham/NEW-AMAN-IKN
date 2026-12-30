import { getDocument, PDFWorker } from "pdfjs-dist/legacy/build/pdf.mjs";

// Worker disajikan dari aplikasi sendiri. PDF tidak dikirim ke layanan luar.
export const bukaPdfBast = (data) => {
  const port = new Worker(
    new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url),
    { type: "module" }
  );
  const worker = PDFWorker.create({ port });
  const task = getDocument({ data, worker, isEvalSupported: false });
  const gagal = new Promise((_resolve, reject) => {
    port.addEventListener(
      "error",
      () => reject(new Error("Gagal memuat pembaca PDF.")),
      { once: true }
    );
  });
  return {
    siap: Promise.race([task.promise, gagal]),
    async tutup() {
      try {
        await task.destroy();
      } finally {
        worker.destroy();
        port.terminate();
      }
    },
  };
};
