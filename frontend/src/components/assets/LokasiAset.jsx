import React from "react";
import { labelBarisLokasi, punyaKoordinat } from "@/lib/koordinatAset";
import IkonLokasiAset from "./IkonLokasiAset";

export default function LokasiAset({ asset, onOpenMap, ringkas = false, className = "", iconClassName }) {
  const lokasi = labelBarisLokasi(asset);
  if (!lokasi) return null;

  const kelas = `inline-flex min-w-0 max-w-full items-center gap-1 ${className}`;
  const isi = (
    <>
      <IkonLokasiAset asset={asset} className={iconClassName} />
      {!ringkas && <span className="min-w-0 truncate">{lokasi}</span>}
    </>
  );
  if (!onOpenMap || !punyaKoordinat(asset)) return <span className={`${kelas} text-muted-foreground`} title={lokasi}>{isi}</span>;

  return (
    <button
      type="button"
      className={`${kelas} min-h-0 rounded-sm text-left text-teal-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:text-teal-300`}
      title={`Lihat di peta: ${lokasi}`}
      aria-label={`Lihat lokasi ${asset.asset_name || asset.asset_code || lokasi} di peta`}
      onClick={(event) => { event.stopPropagation(); onOpenMap(asset); }}
    >
      {isi}
    </button>
  );
}
