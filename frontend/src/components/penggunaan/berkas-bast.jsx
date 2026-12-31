import axios from "axios";
import PropTypes from "prop-types";
import { useRef, useState } from "react";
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

const VERSI_AWAL = 1;
const BUKAN_NAMA_BERKAS = /[^a-zA-Z0-9.-]+/gu;

// Cerminan gerbang server; server tetap memeriksa ulang saat unggah.
const isTerkunci = (bast) => {
  const isDikirimTtd = !!bast.ttd?.id && bast.ttd.status !== "batal";
  return (
    !!bast.direvisi_oleh ||
    !!bast.bukti?.file_id ||
    bast.dokumen_akhir?.length > 0 ||
    !!bast.portal_otomasi?.ever_applied ||
    isDikirimTtd
  );
};

export default function BerkasBast({
  api,
  bast,
  editable,
  isBaru,
  onBerubah,
  onTutup,
}) {
  const [versi, setVersi] = useState(bast.naskah_version ?? VERSI_AWAL);
  const [proses, setProses] = useState("");
  const [hasil, setHasil] = useState(null);
  // Kunci dipertahankan untuk berkas yang sama agar coba ulang tidak menggandakan.
  const kiriman = useRef({});
  const url = `${api}/${encodeURIComponent(bast.id)}`;
  const terkunci = isTerkunci(bast);
  const nama = (
    bast.nomor || `BAST_${bast.pihak_kedua?.nama || "pengguna"}`
  ).replaceAll(BUKAN_NAMA_BERKAS, "_");

  const unduh = async (jenis) => {
    setProses(jenis);
    try {
      await downloadFileWithProgress(`${url}/${jenis}`, `${nama}.${jenis}`, {
        label: `BAST ${jenis.toUpperCase()}`,
      });
    } catch {
      // Pengunduh sudah menampilkan galat.
    }
    setProses("");
  };

  const unggah = async (file) => {
    const sidik = `${file.name}:${file.size}:${file.lastModified}:${versi}`;
    if (kiriman.current.sidik !== sidik) {
      kiriman.current = { sidik, kunci: crypto.randomUUID() };
    }
    const isian = new FormData();
    isian.append("file", file);
    setProses("unggah");
    setHasil(null);
    try {
      const { data } = await axios.post(`${url}/naskah`, isian, {
        headers: {
          "Content-Type": "multipart/form-data",
          "If-Match": String(versi),
          "Idempotency-Key": kiriman.current.kunci,
        },
        timeout: 60_000,
      });
      setVersi(data.version);
      setHasil(data);
      if (data.perubahan.berubah) {
        onBerubah();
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
        if (!open && !proses) {
          onTutup();
        }
      }}
    >
      <DialogContent className="max-w-xl rounded-xl text-sm">
        <DialogHeader>
          <DialogTitle>{isBaru ? "BAST tersimpan" : "Berkas BAST"}</DialogTitle>
          <DialogDescription className="break-words">
            {bast.nomor || "Tanpa nomor"} · {bast.pihak_kedua?.nama}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          <TombolBerkas
            isDisabled={!!proses}
            onUnduh={unduh}
            proses={proses}
          />
          {!!editable && !terkunci && (
            <UnggahDocx
              isDisabled={!!proses}
              isProses={proses === "unggah"}
              onPilih={unggah}
            />
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {terkunci
            ? "Isi BAST ini sudah terkunci. Gunakan Revisi untuk mengubah pasal."
            : "Sunting paragraf dasar dan Pasal 2 dan seterusnya di Word, lalu unggah DOCX-nya. PDF resmi dan dokumen TTD memakai hasil suntingan. Lampiran ditambahkan otomatis pada PDF."}
        </p>
        <HasilNaskah hasil={hasil} />
        <DialogFooter>
          <Button
            className="min-h-11"
            variant="outline"
            disabled={!!proses}
            onClick={onTutup}
          >
            Tutup
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

BerkasBast.propTypes = {
  api: PropTypes.string.isRequired,
  bast:
    /* @__PURE__ */
    PropTypes.shape({
      id: PropTypes.string.isRequired,
      nomor: PropTypes.string,
      naskah_version: PropTypes.number,
      pihak_kedua: PropTypes.shape({ nama: PropTypes.string }),
    }).isRequired,
  editable: PropTypes.bool.isRequired,
  isBaru: PropTypes.bool.isRequired,
  onBerubah: PropTypes.func.isRequired,
  onTutup: PropTypes.func.isRequired,
};
