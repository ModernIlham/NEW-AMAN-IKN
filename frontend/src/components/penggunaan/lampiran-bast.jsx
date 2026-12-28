import PropTypes from "prop-types";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

export default function LampiranBast({
  isTersedia,
  isSalinan = false,
  wakilUnit = false,
  sptjUnit = false,
  alasanSppbmn = "",
  isDrafPernyataan = false,
  isOperasional,
  isSppbmn,
  isFoto,
  isSurat,
  isNilai,
  nomor,
  dasar,
  tujuan,
  onChange,
}) {
  const opsi = [
    ["sertakan_foto", "foto", "Foto barang dan serah terima", isFoto],
    [
      "surat_pernyataan",
      "surat-pernyataan",
      wakilUnit ? "SPTJ per koordinator dan PJ operasional" : "Surat Pernyataan Tanggung Jawab per orang",
      isSurat,
      isDrafPernyataan,
    ],
    ["tampilkan_nilai", "tampilkan-nilai", "Nilai perolehan pada PDF", isNilai],
  ].filter(([key]) => !wakilUnit || sptjUnit || key !== "surat_pernyataan");
  const pilihan =
    isTersedia || isSalinan
      ? [
          [
            "sertakan_sppbmn",
            "sppbmn",
            wakilUnit ? "SPPBMN kolektif unit kerja · Tanda tangan KPB" : "SPPBMN · Tanda tangan KPB",
            isSppbmn,
            !isTersedia && !alasanSppbmn,
            alasanSppbmn,
          ],
          ...opsi,
        ]
      : opsi;
  return (
    <fieldset className="min-w-0 rounded-xl border border-border px-4 pb-4">
      <legend className="px-1 font-semibold">Isi dan lampiran PDF</legend>
      <div
        className={
          isSalinan ? "grid py-2" : "grid gap-x-5 gap-y-1 py-2 sm:grid-cols-2"
        }
      >
        {pilihan.map(([key, id, label, isChecked, isDraf, alasan]) => (
          <label
            className={`flex min-h-11 items-center gap-3 py-2 ${alasan ? "cursor-not-allowed" : "cursor-pointer"}`}
            key={key}
          >
            <input
              checked={isChecked}
              disabled={!!alasan}
              className="size-4 shrink-0 accent-sky-600"
              data-testid={`bast-${id}`}
              onChange={(e) => onChange(key, e.target.checked)}
              type="checkbox"
            />
            <span className="min-w-0">
              <span
                className={
                  isSalinan && !isChecked
                    ? "text-muted-foreground line-through decoration-1"
                    : ""
                }
              >
                {label}
              </span>
              {!!isSalinan && !!isDraf && (
                <span className="ml-2 inline-block rounded-md bg-sky-50 px-1.5 py-0.5 text-xs font-medium text-sky-800 dark:bg-sky-950 dark:text-sky-200">
                  Draf
                </span>
              )}
              {!!alasan && (
                <span className="mt-1 block text-xs text-muted-foreground">
                  {alasan}
                </span>
              )}
            </span>
          </label>
        ))}
      </div>
      {!isSalinan && !!isTersedia && !!isSppbmn && (
        <div className="grid gap-4 border-t pt-4 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <h3 className="font-semibold">
              Surat Penunjukan Penggunaan Barang Milik Negara
            </h3>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Hanya KPB satker yang menjabat pada tanggal BAST yang
              menandatangani surat ini.
              {wakilUnit
                ? " Surat menunjuk unit kerja serta memuat cakupan koordinasi dan pembagian NUP per petugas."
                : isOperasional
                ? " Penerima dan setiap penanggung jawab harus terdaftar sebagai pegawai aktif. Pembagian barang mengikuti BAST."
                : " Nama dan NIP/NIK penerima harus sesuai dengan Master Pegawai aktif."}
            </p>
          </div>
          <label className="grid gap-1.5 text-sm sm:col-span-2">
            Nomor SPPBMN (opsional)
            <Input
              data-testid="bast-sppbmn-nomor"
              maxLength={120}
              onChange={(e) => onChange("nomor_sppbmn", e.target.value)}
              placeholder="Kosongkan jika cukup merujuk nomor BAST"
              value={nomor}
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            Dasar tambahan (opsional)
            <Textarea
              data-testid="bast-sppbmn-dasar"
              maxLength={500}
              onChange={(e) => onChange("dasar_sppbmn", e.target.value)}
              placeholder="Nomor dan tanggal surat tugas"
              rows={2}
              value={dasar}
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            Keperluan dinas (opsional)
            <Textarea
              data-testid="bast-sppbmn-tujuan"
              maxLength={350}
              onChange={(e) => onChange("tujuan_sppbmn", e.target.value)}
              placeholder="Tugas yang memerlukan BMN ini"
              rows={2}
              value={tujuan}
            />
          </label>
        </div>
      )}
    </fieldset>
  );
}

LampiranBast.propTypes = {
  alasanSppbmn: PropTypes.string,
  dasar: PropTypes.string.isRequired,
  isDrafPernyataan: PropTypes.bool,
  isFoto: PropTypes.bool.isRequired,
  isNilai: PropTypes.bool.isRequired,
  isOperasional: PropTypes.bool.isRequired,
  isSalinan: PropTypes.bool,
  wakilUnit: PropTypes.bool,
  sptjUnit: PropTypes.bool,
  isSppbmn: PropTypes.bool.isRequired,
  isSurat: PropTypes.bool.isRequired,
  isTersedia: PropTypes.bool.isRequired,
  nomor: PropTypes.string.isRequired,
  onChange: PropTypes.func.isRequired,
  tujuan: PropTypes.string.isRequired,
};
