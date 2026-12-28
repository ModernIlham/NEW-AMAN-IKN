import { Download, Eye, RotateCcw } from "lucide-react";
import PropTypes from "prop-types";
import { useState } from "react";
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
import { authMediaUrl } from "@/lib/mediaUrl";
import LampiranBast from "./lampiran-bast";

const ALASAN = "alasan_sppbmn";
const SPPBMN = "sertakan_sppbmn";
const FOTO = "sertakan_foto";
const SURAT = "surat_pernyataan";
const NILAI = "tampilkan_nilai";
const kolom = [SPPBMN, FOTO, SURAT, NILAI];

export default function PilihanPdfBast({ url, opsi, onClose }) {
  const [perubahan, setPerubahan] = useState({});
  const [isMengunduh, setIsMengunduh] = useState(false);
  const pilihan = { ...opsi, ...perubahan };
  const parameter = new URLSearchParams();
  for (const key of kolom) {
    parameter.set(
      key === NILAI ? "nilai" : key,
      pilihan[key] === true ? "1" : "0"
    );
  }
  const pdf = `${url}/pdf?${parameter}`;
  const pratinjau = () => {
    window.open(
      authMediaUrl(`${pdf}&pratinjau=true`),
      "_blank",
      "noopener,noreferrer"
    );
  };
  const unduh = async () => {
    const nama = (
      opsi.nomor || `BAST_${opsi.penerima || "pengguna"}`
    ).replaceAll(/[^a-zA-Z0-9.-]+/gu, "_");
    setIsMengunduh(true);
    try {
      await downloadFileWithProgress(pdf, `Salinan_${nama}.pdf`, {
        label: "Salinan BAST",
      });
    } catch {
      // Pengunduh sudah menampilkan galat. Pertahankan pilihan agar dapat dicoba lagi.
    }
    setIsMengunduh(false);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent className="max-w-lg rounded-xl text-sm">
        <DialogHeader>
          <DialogTitle>Pilih isi PDF BAST</DialogTitle>
          <DialogDescription className="break-words">
            {opsi
              ? [
                  opsi.nomor || "Tanpa nomor",
                  opsi.tanggal,
                  opsi.penerima,
                  `${opsi.jumlah} aset`,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "Memuat pilihan PDF…"}
          </DialogDescription>
        </DialogHeader>
        {!!opsi && (
          <>
            {!!opsi.peringatan && (
              <p className="text-amber-700 dark:text-amber-300">
                {opsi.peringatan}.
              </p>
            )}
            <p className="text-muted-foreground">
              Centang untuk menyertakan bagian yang dicoret. Surat yang belum
              ada dibuat sebagai draf. Arsip dan tanda tangan tetap sama.
            </p>
            <LampiranBast
              isSalinan
              sptjUnit={opsi.sptj_unit_tersedia}
              wakilUnit={opsi.kapasitas_penerima === "unit_kerja"}
              alasanSppbmn={opsi[ALASAN]}
              isDrafPernyataan={opsi[SURAT] === false}
              isTersedia={opsi[SPPBMN]}
              isOperasional={opsi.jenis === "operasional_unit"}
              isSppbmn={pilihan[SPPBMN]}
              isFoto={pilihan[FOTO]}
              isSurat={pilihan[SURAT]}
              isNilai={pilihan[NILAI]}
              nomor=""
              dasar=""
              tujuan=""
              onChange={(key, nilai) =>
                setPerubahan((prev) => ({ ...prev, [key]: nilai }))
              }
            />
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                className="min-h-11 sm:mr-auto"
                onClick={() => setPerubahan({})}
                disabled={kolom.every((key) => pilihan[key] === opsi[key])}
              >
                <RotateCcw aria-hidden="true" />
                Sesuai arsip
              </Button>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={pratinjau}
              >
                <Eye aria-hidden="true" />
                Pratinjau
              </Button>
              <Button
                type="button"
                className="min-h-11"
                disabled={isMengunduh}
                onClick={unduh}
              >
                <Download aria-hidden="true" />
                {isMengunduh ? "Mengunduh…" : "Unduh PDF"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

PilihanPdfBast.propTypes = {
  onClose: PropTypes.func.isRequired,
  opsi:
    /* @__PURE__ */
    PropTypes.shape({
      nomor: PropTypes.string,
      tanggal: PropTypes.string,
      jenis: PropTypes.string,
      sptj_unit_tersedia: PropTypes.bool,
      kapasitas_penerima: PropTypes.string,
      penerima: PropTypes.string,
      jumlah: PropTypes.number,
      peringatan: PropTypes.string,
      [ALASAN]: PropTypes.string,
      [SPPBMN]: PropTypes.bool,
      [FOTO]: PropTypes.bool,
      [SURAT]: PropTypes.bool,
      [NILAI]: PropTypes.bool,
    }),
  url: PropTypes.string.isRequired,
};
