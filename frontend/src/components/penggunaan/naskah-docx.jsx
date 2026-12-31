import { FileText, FileType2, Loader2, Upload } from "lucide-react";
import PropTypes from "prop-types";
import { useRef } from "react";
import { Button } from "@/components/ui/button";

export const galatNaskah = (error) => {
  const detail = error.response?.data?.detail;
  return typeof detail === "string"
    ? detail
    : "DOCX gagal diproses. Periksa koneksi lalu coba lagi.";
};

const FORMAT = [
  { jenis: "pdf", label: "Unduh PDF", Ikon: FileText },
  { jenis: "docx", label: "Unduh DOCX", Ikon: FileType2 },
];

export function TombolBerkas({ isDisabled, onUnduh, proses }) {
  return FORMAT.map(({ jenis, label, Ikon }) => (
    <Button
      key={jenis}
      type="button"
      variant="outline"
      className="min-h-11"
      disabled={isDisabled}
      data-testid={`bast-berkas-${jenis}`}
      onClick={() => onUnduh(jenis)}
    >
      {proses === jenis ? (
        <Loader2 aria-hidden="true" className="animate-spin" />
      ) : (
        <Ikon aria-hidden="true" />
      )}
      {label}
    </Button>
  ));
}

TombolBerkas.propTypes = {
  isDisabled: PropTypes.bool.isRequired,
  onUnduh: PropTypes.func.isRequired,
  proses: PropTypes.string.isRequired,
};

export function UnggahDocx({ isDisabled, isProses, onPilih }) {
  const input = useRef(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".docx"
        className="hidden"
        aria-label="Berkas DOCX hasil suntingan"
        data-testid="bast-docx-input"
        onChange={(event) => {
          const [file] = event.target.files;
          event.target.value = "";
          if (file) {
            onPilih(file);
          }
        }}
      />
      <Button
        type="button"
        variant="outline"
        className="min-h-11"
        disabled={isDisabled}
        data-testid="bast-docx-unggah"
        onClick={() => input.current.click()}
      >
        {isProses ? (
          <Loader2 aria-hidden="true" className="animate-spin" />
        ) : (
          <Upload aria-hidden="true" />
        )}
        {isProses ? "Membaca DOCX…" : "Unggah DOCX hasil edit"}
      </Button>
    </>
  );
}

UnggahDocx.propTypes = {
  isDisabled: PropTypes.bool.isRequired,
  isProses: PropTypes.bool.isRequired,
  onPilih: PropTypes.func.isRequired,
};

const ringkas = (perubahan) => {
  if (!perubahan.berubah) {
    return "Tidak ada perubahan pasal pada DOCX ini.";
  }
  const bagian = [
    `${perubahan.butir_baru} butir baru/berubah`,
    `${perubahan.butir_hilang} butir lama dilepas`,
  ];
  if (perubahan.pasal_baru.length > 0) {
    bagian.push(`pasal baru: ${perubahan.pasal_baru.join(", ")}`);
  }
  if (perubahan.pasal_hilang.length > 0) {
    bagian.push(`pasal dilepas: ${perubahan.pasal_hilang.join(", ")}`);
  }
  return `PDF memakai naskah DOCX (${bagian.join("; ")}).`;
};

// Hasil pembacaan DOCX: apa yang dipakai, dan apa yang sengaja tidak dipakai.
export function HasilNaskah({ hasil }) {
  if (!hasil) {
    return null;
  }
  if (hasil.galat) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {hasil.galat}
      </p>
    );
  }
  return (
    <div
      role="status"
      className="max-h-40 overflow-y-auto rounded-lg border p-3 text-xs"
      data-testid="bast-hasil-docx"
    >
      <p className="font-medium">{ringkas(hasil.perubahan)}</p>
      {hasil.peringatan.length > 0 && (
        <div className="mt-2 text-amber-700 dark:text-amber-300">
          <p>
            Identitas, daftar barang, dan tanda tangan hanya dapat diubah lewat
            formulir:
          </p>
          <ul className="list-disc pl-4 [overflow-wrap:anywhere]">
            {hasil.peringatan.map((teks) => (
              <li key={teks}>{teks}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

HasilNaskah.propTypes = {
  hasil:
    /* @__PURE__ */
    PropTypes.shape({
      galat: PropTypes.string,
      perubahan: PropTypes.shape({ berubah: PropTypes.bool }),
      peringatan: PropTypes.arrayOf(PropTypes.string),
    }),
};
