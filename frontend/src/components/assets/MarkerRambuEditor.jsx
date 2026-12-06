import React from "react";
import {
  bacaMarkerRambu, BATAS_DAUN_RAMBU, DAUN_RAMBU, opsiMarkerRambu, PAPAN_RAMBU, RAMBU_BAWAAN, TIANG_RAMBU,
} from "../../lib/markerRambu";

const field = "block min-w-0 space-y-1 text-xs";
const pilihan = "w-full min-w-0 rounded-md border border-border bg-background px-2 py-2 text-xs";

export default function MarkerRambuEditor({ value, onChange, disabled, color }) {
  const tersimpan = bacaMarkerRambu(value);
  const d = tersimpan || RAMBU_BAWAAN;
  const ubah = patch => onChange(JSON.stringify({ ...d, ...patch }));
  const ubahDaun = (index, patch) => ubah({ daun: d.daun.map((item, i) => i === index ? { ...item, ...patch } : item) });
  const preview = opsiMarkerRambu({ konfigurasi: d, daun: d.daun, jumlahDaun: d.daun.length }, { color });

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3" data-testid="marker-rambu-editor">
      <legend className="px-1 text-xs font-semibold">Rambu Tidak Bersuar</legend>
      <div className="flex items-center gap-3">
        <div className="min-h-[72px] w-[92px] shrink-0 flex items-center justify-center rounded-md bg-muted"
          aria-label="Pratinjau rambu" data-testid="marker-rambu-preview" dangerouslySetInnerHTML={{ __html: preview.html }} />
        <div className="min-w-0 space-y-1.5">
          <p className="text-xs text-muted-foreground">Aset rambu dengan koordinat yang sama tampil pada satu marker. Maksimal dua daun per tiang.</p>
          {!tersimpan && <button type="button" onClick={() => ubah({})} className="text-xs font-semibold text-primary underline underline-offset-2">
            Gunakan desain ini
          </button>}
        </div>
      </div>
      <label className={field}>Jenis tiang
        <select className={pilihan} value={d.tiang} onChange={e => ubah({ tiang: e.target.value })}>
          {Object.entries(TIANG_RAMBU).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      {d.tiang === "f" && <label className={field}>Arah lengan pada marker
        <select className={pilihan} value={d.lengan} onChange={e => ubah({ lengan: e.target.value })}>
          <option value="kanan">Kanan</option><option value="kiri">Kiri</option>
        </select>
      </label>}
      {d.tiang === "gawang" && <label className={field}>Jumlah tiang penyangga
        <select className={pilihan} value={d.penyangga} onChange={e => ubah({ penyangga: Number(e.target.value) })}>
          {[2, 3, 4].map(n => <option key={n} value={n}>{n} tiang</option>)}
        </select>
      </label>}
      {d.daun.map((daun, i) => <div className="space-y-2 rounded-md border border-border p-2" key={i}>
        <label className={field}>Daun rambu {i + 1}
          <select className={pilihan} value={daun.jenis} onChange={e => ubahDaun(i, { jenis: e.target.value })}>
            {Object.entries(DAUN_RAMBU).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label className={field}>Papan tambahan {i + 1}
          <select className={pilihan} value={daun.papan} onChange={e => ubahDaun(i, { papan: e.target.value })}>
            <option value="">Tanpa papan tambahan</option>
            {Object.entries(PAPAN_RAMBU).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {i > 0 && <button type="button" className="min-h-9 text-xs font-medium text-destructive"
          onClick={() => ubah({ daun: d.daun.filter((_, idx) => idx !== i) })}>Hapus daun {i + 1}</button>}
      </div>)}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {d.daun.length < BATAS_DAUN_RAMBU && <button type="button" className="min-h-9 text-xs font-medium text-primary"
          onClick={() => ubah({ daun: [...d.daun, { jenis: "jurusan", papan: "" }] })}>+ Tambah daun rambu</button>}
        {tersimpan && <button type="button" className="min-h-9 text-xs text-muted-foreground"
          onClick={() => onChange("")}>Tandai belum diatur</button>}
      </div>
      <a className="block w-fit text-[11px] text-muted-foreground underline underline-offset-2"
        href="https://peraturan.bpk.go.id/Details/103683/permenhub-no-13-tahun-2014" target="_blank" rel="noreferrer">PM 13 Tahun 2014</a>
    </fieldset>
  );
}
