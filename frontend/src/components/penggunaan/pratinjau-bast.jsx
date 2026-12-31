import PropTypes from "prop-types";
import axios from "axios";
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Save,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { downloadFileWithProgress } from "@/lib/downloadFile";
import {
  galatNaskah,
  HasilNaskah,
  TombolBerkas,
  UnggahDocx,
} from "./naskah-docx";

const HALAMAN_AWAL = 1;
const LANGKAH_HALAMAN = 1;
const BELUM_TAMPIL = 0;
const ZOOM_NORMAL = 100;
const ZOOM_MIN = 75;
const ZOOM_MAX = 300;
const LANGKAH_ZOOM = 25;
const muatPembaca = () => import("@/lib/buka-pdf-bast");

const pesanGalat = (error) => {
  let data = error.response?.data;
  if (data instanceof ArrayBuffer) {
    try {
      const decoder = new TextDecoder();
      data = JSON.parse(decoder.decode(data));
    } catch {
      data = null;
    }
  }
  return typeof data?.detail === "string"
    ? data.detail
    : "Pratinjau gagal dimuat. Coba lagi atau periksa isian BAST.";
};

export default function PratinjauBast({
  api,
  payload,
  onNaskah,
  onTutup,
  onSimpan,
  saving,
}) {
  const [pdf, setPdf] = useState(null);
  const [halaman, setHalaman] = useState(HALAMAN_AWAL);
  const [terlihat, setTerlihat] = useState(BELUM_TAMPIL);
  const [zoom, setZoom] = useState(ZOOM_NORMAL);
  const [galat, setGalat] = useState("");
  const [hasil, setHasil] = useState(null);
  const [proses, setProses] = useState("");
  const url = `${api}/pratinjau`;
  const canvas = useRef(null);
  const panel = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let pembaca;
    const muat = async () => {
      try {
        const [{ data }, { bukaPdfBast }] = await Promise.all([
          axios.post(url, payload, { responseType: "arraybuffer", signal }),
          muatPembaca(),
        ]);
        if (signal.aborted) {
          return;
        }
        pembaca = bukaPdfBast(data);
        const dokumen = await pembaca.siap;
        if (!signal.aborted) {
          setPdf(dokumen);
        }
      } catch (error) {
        if (!signal.aborted) {
          setGalat(pesanGalat(error));
        }
      }
    };
    void muat();
    return () => {
      controller.abort();
      void pembaca?.tutup();
    };
  }, [url, payload]);

  useEffect(() => {
    if (!pdf) {
      return undefined;
    }
    let isBatal = false;
    let gambar;
    const tampil = async () => {
      try {
        const page = await pdf.getPage(halaman);
        if (isBatal) {
          return;
        }
        const viewport = page.getViewport({ scale: 2.5 });
        const el = canvas.current;
        el.width = viewport.width;
        el.height = viewport.height;
        gambar = page.render({
          canvas: el,
          canvasContext: el.getContext("2d"),
          viewport,
        });
        await gambar.promise;
        if (!isBatal) {
          panel.current.scrollTop = 0;
          panel.current.scrollLeft = 0;
          setTerlihat(halaman);
        }
      } catch {
        if (!isBatal) {
          setGalat(
            "Halaman PDF gagal ditampilkan. Kembali ke formulir dan coba lagi."
          );
        }
      }
    };
    void tampil();
    return () => {
      isBatal = true;
      gambar?.cancel();
    };
  }, [pdf, halaman]);

  const isSiap = !galat && terlihat === halaman;
  const isSibuk = saving || !!proses;

  const pakaiNaskah = (naskah) => {
    setPdf(null);
    setGalat("");
    setHalaman(HALAMAN_AWAL);
    setTerlihat(BELUM_TAMPIL);
    onNaskah(naskah);
  };
  const unduh = async (jenis) => {
    const isPdf = jenis === "pdf";
    setProses(jenis);
    try {
      await downloadFileWithProgress(
        isPdf ? url : `${api}/naskah-docx`,
        `Naskah_BAST.${jenis}`,
        {
          label: isPdf ? "Pratinjau PDF BAST" : "Naskah DOCX BAST",
          method: "post",
          data: payload,
        }
      );
    } catch {
      // Pengunduh sudah menampilkan galat.
    }
    setProses("");
  };
  const unggah = async (file) => {
    const isian = new FormData();
    isian.append("payload", JSON.stringify(payload));
    isian.append("file", file);
    setProses("unggah");
    setHasil(null);
    try {
      const { data } = await axios.post(`${api}/naskah-docx/baca`, isian, {
        headers: { "Content-Type": "multipart/form-data" },
        timeout: 60_000,
      });
      setHasil(data);
      if (data.perubahan.berubah) {
        pakaiNaskah(data.naskah);
      }
    } catch (error) {
      setHasil({ galat: galatNaskah(error) });
    }
    setProses("");
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isSibuk) {
          onTutup();
        }
      }}
    >
      <DialogContent className="flex h-[var(--tinggi-dialog)] w-[calc(100%-1rem)] max-w-5xl flex-col gap-2 rounded-xl p-3 sm:p-5">
        <DialogHeader className="space-y-1 text-left">
          <DialogTitle>Pratinjau BAST</DialogTitle>
          <DialogDescription className="text-xs sm:text-sm">
            Belum disimpan. Periksa identitas, barang, dan lampiran.
            {!!payload.booking_otomatis &&
              " Nomor otomatis baru dipesan saat disimpan."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <TombolBerkas
            isDisabled={!isSiap || isSibuk}
            onUnduh={unduh}
            proses={proses}
          />
          <UnggahDocx
            isDisabled={isSibuk}
            isProses={proses === "unggah"}
            onPilih={unggah}
          />
          {!!payload.naskah && (
            <Button
              type="button"
              variant="ghost"
              className="min-h-11"
              disabled={isSibuk}
              data-testid="bast-lepas-naskah"
              onClick={() => {
                setHasil(null);
                pakaiNaskah(null);
              }}
            >
              Kembali ke pasal baku
            </Button>
          )}
        </div>
        <HasilNaskah hasil={hasil} />
        {!!pdf && !galat && (
          <div className="flex flex-wrap items-center justify-between gap-1 text-xs tabular-nums">
            <div className="flex items-center">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Halaman sebelumnya"
                disabled={!isSiap || halaman === HALAMAN_AWAL}
                onClick={() => setHalaman(halaman - LANGKAH_HALAMAN)}
              >
                <ChevronLeft />
              </Button>
              <span aria-live="polite">
                {halaman} / {pdf.numPages}
              </span>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Halaman berikutnya"
                disabled={!isSiap || halaman === pdf.numPages}
                onClick={() => setHalaman(halaman + LANGKAH_HALAMAN)}
              >
                <ChevronRight />
              </Button>
            </div>
            <div className="flex items-center">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Perkecil"
                disabled={zoom <= ZOOM_MIN}
                onClick={() => setZoom(zoom - LANGKAH_ZOOM)}
              >
                <ZoomOut />
              </Button>
              <span>{zoom}%</span>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Perbesar"
                disabled={zoom >= ZOOM_MAX}
                onClick={() => setZoom(zoom + LANGKAH_ZOOM)}
              >
                <ZoomIn />
              </Button>
            </div>
          </div>
        )}
        <div
          ref={panel}
          tabIndex={0}
          role="region"
          aria-label="Halaman PDF BAST"
          className="min-h-32 flex-1 overflow-auto overscroll-contain rounded-lg border bg-muted p-1 sm:p-3"
        >
          {!!galat && (
            <p role="alert" className="p-4 text-sm text-destructive">
              {galat}
            </p>
          )}
          {!galat && !isSiap && (
            <p
              role="status"
              className="flex items-center justify-center gap-2 py-8 text-sm"
            >
              <Loader2 className="size-4 animate-spin" />
              Menyiapkan pratinjau…
            </p>
          )}
          <canvas
            ref={canvas}
            hidden={!isSiap}
            aria-label={`Halaman ${halaman} BAST`}
            className="mx-auto bg-white shadow-md"
            style={{ width: `${zoom}%` }}
          />
        </div>
        <DialogFooter>
          <Button
            className="min-h-11"
            variant="outline"
            onClick={onTutup}
            disabled={isSibuk}
          >
            Kembali ke formulir
          </Button>
          <Button
            className="min-h-11"
            onClick={onSimpan}
            disabled={!isSiap || isSibuk}
            data-testid="bast-konfirmasi"
          >
            {saving ? <Loader2 className="animate-spin" /> : <Save />}
            Simpan BAST
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

PratinjauBast.propTypes = {
  api: PropTypes.string.isRequired,
  payload:
    /* @__PURE__ */
    PropTypes.shape({
      booking_otomatis: PropTypes.bool,
      naskah: PropTypes.shape({}),
    }).isRequired,
  onNaskah: PropTypes.func.isRequired,
  onTutup: PropTypes.func.isRequired,
  onSimpan: PropTypes.func.isRequired,
  saving: PropTypes.bool.isRequired,
};
