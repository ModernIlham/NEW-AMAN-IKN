import React, { useEffect, useRef, useState } from "react";
import { ImagePlus, X } from "lucide-react";
import {
  BATAS_DAUN_RAMBU, BENTUK_RAMBU, DAUN_BAWAAN, HURUF_PAPAN, konfigurasiRambu,
  MAKS_GAMBAR_RAMBU, opsiMarkerRambu, PAPAN_RAMBU, TIANG_RAMBU, tataHurufPapan,
} from "../../lib/markerRambu";
import { siapkanIkonPin } from "../../lib/markerPin";

const field = "block min-w-0 space-y-1 text-xs";
const pilihan = "w-full min-w-0 rounded-md border border-border bg-background px-2 py-2 text-xs";

function PilihGaleriRambu({ label, gambar, disabled, onFile, onRemove, fotoAset, onFoto }) {
  const input = useRef(null);
  return <div className="space-y-2"><div className="flex items-center gap-2">
    {gambar && <img className="h-9 w-9 shrink-0 rounded border border-border object-contain" alt="" src={gambar} />}
    <button type="button" disabled={disabled} className="inline-flex min-h-9 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border px-2 text-left text-xs font-medium text-primary"
      onClick={() => input.current?.click()}><ImagePlus className="h-4 w-4 shrink-0" />{label}</button>
    <input ref={input} className="hidden" type="file" aria-label={label} accept="image/*"
      onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) onFile(file); }} />
    {gambar && <button type="button" className="min-h-9 min-w-9 inline-flex items-center justify-center rounded-md text-destructive"
      aria-label={`Hapus gambar ${label.toLowerCase()}`} onClick={onRemove}><X className="h-4 w-4" /></button>}
  </div>
    {fotoAset.length > 0 && <details className="rounded-md border border-border px-2 py-1">
      <summary className="cursor-pointer py-1 text-xs">Pilih dari foto aset</summary>
      <div className="flex flex-wrap gap-2 py-2" role="group" aria-label={`Foto aset untuk ${label.toLowerCase()}`}>
        {fotoAset.map((foto, index) => <button key={index} type="button" disabled={disabled}
          className="h-11 w-11 overflow-hidden rounded-md border border-border"
          aria-label={`Foto aset ${index + 1} untuk ${label.toLowerCase()}`} onClick={() => onFoto(foto)}>
          <img className="h-full w-full object-cover" src={foto.thumbnail || foto.src} alt="" loading="lazy" />
        </button>)}
      </div>
    </details>}
  </div>;
}

async function ambilFotoAset(foto) {
  for (const url of new Set([foto.src, foto.thumbnail].filter(Boolean))) {
    try {
      const response = await fetch(url);
      if (response.ok) return await response.blob();
    } catch { /* jika luring, coba thumbnail yang sudah tersimpan */ }
  }
  throw new Error("Foto aset belum tersedia. Hubungkan internet untuk memuat foto.");
}

export default function MarkerRambuEditor({ value, onChange, onBusyChange, disabled, color, scopeKey, fotoAset = [] }) {
  const d = konfigurasiRambu(value);
  const [busy, setBusy] = useState(false);
  const [galat, setGalat] = useState("");
  const tiketRef = useRef(0);
  useEffect(() => {
    tiketRef.current += 1;
    setBusy(false);
    setGalat("");
    return () => { tiketRef.current += 1; };
  }, [scopeKey]);
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false); }, [busy, onBusyChange]);
  const ubah = patch => onChange(JSON.stringify({ ...d, ...patch }));
  const ubahDaun = (index, patch) => ubah({ daun: d.daun.map((item, i) => i === index ? { ...item, ...patch } : item) });
  const unggah = async (i, key, sumber) => {
    const tiket = ++tiketRef.current;
    setGalat(""); setBusy(true);
    try {
      const file = sumber instanceof Blob ? sumber : await ambilFotoAset(sumber);
      const gambar = await siapkanIkonPin(file, { maksByte: MAKS_GAMBAR_RAMBU, maksDimensi: 8192, fotoAset: true });
      if (tiketRef.current === tiket) ubahDaun(i, { [key]: gambar, ...(key === "gambar" ? { jenis: "" } : {}) });
    } catch (error) {
      if (tiketRef.current === tiket) setGalat(error.message);
    } finally {
      if (tiketRef.current === tiket) setBusy(false);
    }
  };
  const preview = opsiMarkerRambu({ konfigurasi: d, daun: d.daun, jumlahDaun: d.daun.length }, { color });

  return (
    <fieldset disabled={disabled || busy} className="min-w-0 space-y-2.5 rounded-lg border border-border bg-card p-3" data-testid="marker-rambu-editor">
      <legend className="px-1 text-xs font-semibold">Rambu Tidak Bersuar</legend>
      <div className="flex items-center gap-3">
        <div className="min-h-[80px] w-[92px] shrink-0 flex items-center justify-center rounded-md bg-muted py-2"
          aria-label="Pratinjau rambu" data-testid="marker-rambu-preview" dangerouslySetInnerHTML={{ __html: preview.html }} />
        <p className="min-w-0 text-xs text-muted-foreground">Rambu pada koordinat yang sama dan berjenis tiang sama tampil pada satu marker.</p>
      </div>
      {busy && <p role="status" className="text-xs text-muted-foreground">Menyiapkan gambar rambu…</p>}
      {galat && <p role="alert" className="text-xs text-destructive">{galat}</p>}
      <label className={field}>Jenis tiang
        <select className={pilihan} value={d.tiang} onChange={e => ubah({ tiang: e.target.value, ...(e.target.value === "gawang" ? { susunan: "standar" } : {}) })}>
          {Object.entries(TIANG_RAMBU).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      {d.tiang !== "gawang" && <label className={field}>Susunan daun
        <select className={pilihan} value={d.susunan} onChange={e => ubah({ susunan: e.target.value })}>
          <option value="standar">Bertumpuk</option><option value="kupu">Kupu-kupu</option>
        </select>
      </label>}
      {(d.tiang === "f" || d.susunan === "kupu") && <button type="button"
        className="min-h-9 text-xs font-medium text-primary" onClick={() => ubah({ lengan: d.lengan === "kiri" ? "kanan" : "kiri" })}>
        {d.susunan === "kupu" ? "Balik susunan daun" : "Balik arah lengan"}
      </button>}
      {d.tiang === "gawang" && <label className={field}>Jumlah tiang penyangga
        <select className={pilihan} value={d.penyangga} onChange={e => ubah({ penyangga: Number(e.target.value) })}>
          {[2, 3, 4].map(n => <option key={n} value={n}>{n} tiang</option>)}
        </select>
      </label>}
      {d.daun.map((daun, i) => <div className="space-y-2 rounded-md border border-border p-2" key={i}>
        <label className={field}>Bentuk daun {i + 1}
          <select className={pilihan} value={daun.bentuk} onChange={e => ubahDaun(i, { bentuk: e.target.value, jenis: "" })}>
            {Object.entries(BENTUK_RAMBU).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex min-h-9 items-center gap-2 text-xs">
            <input type="checkbox" aria-label={`Outline daun ${i + 1}`} checked={daun.outline !== false}
              onChange={e => ubahDaun(i, { outline: e.target.checked })} />Outline
          </label>
          {daun.outline !== false && <label className="inline-flex items-center gap-2 text-xs">Warna outline
            <input type="color" className="h-9 w-10 rounded border border-border"
              aria-label={`Warna outline daun ${i + 1}`} value={daun.warnaOutline || "#1e293b"}
              onChange={e => ubahDaun(i, { warnaOutline: e.target.value })} />
          </label>}
        </div>
        <PilihGaleriRambu label={`Galeri daun ${i + 1}`} gambar={daun.gambar} disabled={busy} fotoAset={fotoAset}
          onFoto={foto => unggah(i, "gambar", foto)} onFile={file => unggah(i, "gambar", file)} onRemove={() => ubahDaun(i, { gambar: "" })} />
        <label className={field}>Papan tambahan {i + 1}
          <select className={pilihan} value={daun.papan} onChange={e => ubahDaun(i, { papan: e.target.value })}>
            <option value="">Tanpa papan tambahan</option>
            {Object.entries(PAPAN_RAMBU).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {daun.papan && <div className="space-y-2 border-t border-border pt-2">
          <PilihGaleriRambu label={`Galeri papan ${i + 1}`} gambar={daun.gambarPapan} disabled={busy} fotoAset={fotoAset}
            onFoto={foto => unggah(i, "gambarPapan", foto)} onFile={file => unggah(i, "gambarPapan", file)} onRemove={() => ubahDaun(i, { gambarPapan: "" })} />
          <label className={field}>Tulisan papan {i + 1}
            <input className={pilihan} value={daun.teksPapan} maxLength={120}
              style={tataHurufPapan(daun.hurufPapan)} onChange={e => ubahDaun(i, { teksPapan: e.target.value })} />
          </label>
          <label className={field}>Jenis huruf papan {i + 1}
            <select className={pilihan} value={daun.hurufPapan} onChange={e => ubahDaun(i, { hurufPapan: e.target.value })}>
              {Object.entries(HURUF_PAPAN).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
        </div>}
        {i > 0 && <button type="button" className="min-h-9 text-xs font-medium text-destructive"
          onClick={() => ubah({ daun: d.daun.filter((_, idx) => idx !== i) })}>Hapus daun {i + 1}</button>}
      </div>)}
      {d.daun.length < BATAS_DAUN_RAMBU && <button type="button" className="min-h-9 text-xs font-medium text-primary"
        onClick={() => ubah({ daun: [...d.daun, { ...DAUN_BAWAAN, bentuk: "mendatar" }] })}>+ Tambah daun rambu</button>}
    </fieldset>
  );
}
