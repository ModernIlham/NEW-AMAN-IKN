import PropTypes from "prop-types";
import { useMemo, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { labelAset } from "@/lib/pjTambahan";

const urutan = /* @__PURE__ */ new Intl.Collator("id", { numeric: true, sensitivity: "base" });
const bandingkan = (a, b) =>
  urutan.compare(a.asset_name, b.asset_name) ||
  urutan.compare(a.asset_code, b.asset_code) ||
  urutan.compare(a.NUP, b.NUP);

const Identitas = ({ aset }) => (
  <span className="grid min-w-0 flex-1 items-center gap-1 text-sm [overflow-wrap:anywhere] sm:grid-cols-[minmax(0,1fr)_10rem_6rem] sm:gap-3">
    <span className="font-medium">{aset.asset_name || "Aset"}</span>
    <span className="font-mono text-xs text-muted-foreground">
      Kode {aset.asset_code || "—"}
    </span>
    <span className="w-fit rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
      NUP {aset.NUP ?? "—"}
    </span>
  </span>
);

export default function DaftarBmnBast({
  daftar,
  pilihan,
  onChange,
  judul,
  indeks,
  pilihSemua,
}) {
  const [cari, setCari] = useState("");
  const [terbuka, setTerbuka] = useState(false);
  const isUntukPj = indeks !== undefined;
  const id = `bast-pj-pilih-aset-${indeks}`;
  const urut = useMemo(() => [...daftar].sort(bandingkan), [daftar]);
  const dipilih = urut.filter((a) => pilihan.has(a.id));
  const tersedia = isUntukPj ? urut.filter((a) => !pilihan.has(a.id)) : urut;
  const kata = cari.trim().toLocaleLowerCase("id");
  const hasil = tersedia.filter(
    (a) =>
      !kata ||
      `${labelAset(a)} NUP ${a.NUP}`.toLocaleLowerCase("id").includes(kata)
  );
  const adaPilihan = Boolean(dipilih.length);
  const adaTersedia = Boolean(tersedia.length);
  const tersisaSatu = tersedia.length === 1;
  const banyakHasil = hasil.length > 1;
  const ubah = (asetId, aktif) => {
    const berikut = new Set(pilihan);
    if (aktif) {
      berikut.add(asetId);
    } else {
      berikut.delete(asetId);
    }
    onChange(berikut);
    if (!(isUntukPj && aktif && tersisaSatu)) {
      return;
    }

    setTerbuka(false);
    setCari("");
  };

  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm font-semibold">
        {judul}{" "}
        <span className="text-xs font-normal text-muted-foreground">
          ({dipilih.length} dipilih)
        </span>
      </legend>
      {isUntukPj && adaPilihan && (
        <ul className="max-h-60 divide-y overflow-y-auto rounded-lg border">
          {dipilih.map((a) => (
            <li
              className="flex items-center gap-2 py-1 pl-3 pr-1"
              key={a.id}
              data-testid={`bast-pj-${indeks}-aset-${a.id}`}
            >
              <Identitas aset={a} />
              <button
                type="button"
                className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                aria-label={`Lepas ${a.asset_name || a.id}, NUP ${a.NUP}`}
                onClick={() => ubah(a.id, false)}
              >
                <X className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {isUntukPj && !adaTersedia && (
        <p className="text-xs text-muted-foreground" role="status">
          Tidak ada barang lain yang tersedia untuk penugasan ini.
        </p>
      )}
      {isUntukPj && adaTersedia && (
        <button
          type="button"
          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border bg-card px-3 text-left text-sm font-medium hover:bg-muted"
          data-testid={id}
          aria-expanded={terbuka}
          onClick={() => {
            setTerbuka(!terbuka);
            setCari("");
          }}
        >
          Pilih BMN ({tersedia.length} tersedia)
          <ChevronDown
            className={`size-4 shrink-0 ${terbuka ? "rotate-180" : ""}`}
          />
        </button>
      )}
      {(!isUntukPj || (terbuka && adaTersedia)) && (
        <div className="overflow-hidden rounded-lg border bg-card">
          <div className="flex flex-wrap items-center gap-2 border-b p-2">
            <Input
              type="search"
              className="min-h-10 min-w-0 flex-[1_1_15rem]"
              aria-label={`Cari ${judul}`}
              placeholder="Cari nama, kode atau NUP"
              value={cari}
              onChange={(event) => setCari(event.target.value)}
            />
            {!!pilihSemua && banyakHasil && (
              <button
                type="button"
                className="min-h-10 px-2 text-xs font-medium text-primary underline"
                onClick={() => {
                  const berikut = new Set(pilihan);
                  for (const a of hasil) {
                    berikut.add(a.id);
                  }
                  onChange(berikut);
                  setTerbuka(false);
                  setCari("");
                }}
              >
                Pilih semua {kata ? "hasil" : "NUP tersedia"} ({hasil.length})
              </button>
            )}
          </div>
          <div className="max-h-60 divide-y overflow-y-auto">
            {hasil.map((a) => (
              <label
                key={a.id}
                className="flex min-h-12 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted has-[:checked]:bg-primary/5"
              >
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-primary"
                  checked={pilihan.has(a.id)}
                  data-testid={
                    isUntukPj ? `${id}-option-${a.id}` : `bast-aset-${a.id}`
                  }
                  onChange={(event) => ubah(a.id, event.target.checked)}
                />
                <Identitas aset={a} />
              </label>
            ))}
            {!hasil.length && (
              <p className="p-3 text-sm text-muted-foreground" role="status">
                Tidak ada BMN yang sesuai.
              </p>
            )}
          </div>
        </div>
      )}
    </fieldset>
  );
}

const tipeAset = PropTypes.shape({
  id: PropTypes.string.isRequired,
  asset_name: PropTypes.string,
  asset_code: PropTypes.string,
  NUP: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
});
Identitas.propTypes = { aset: tipeAset.isRequired };
DaftarBmnBast.propTypes = {
  daftar: PropTypes.arrayOf(tipeAset).isRequired,
  pilihan: PropTypes.instanceOf(Set).isRequired,
  onChange: PropTypes.func.isRequired,
  judul: PropTypes.string.isRequired,
  indeks: PropTypes.number,
  pilihSemua: PropTypes.bool,
};
