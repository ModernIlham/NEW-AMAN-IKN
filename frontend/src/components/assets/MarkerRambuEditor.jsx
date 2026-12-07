import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ImagePlus, Images, X } from "lucide-react";
import {
  BATAS_DAUN_RAMBU, BENTUK_RAMBU, DAUN_BAWAAN, HURUF_PAPAN, konfigurasiRambu, enkodeRambu,
  MAKS_GAMBAR_RAMBU, MAKS_JSON_RAMBU, opsiMarkerRambu, PAPAN_RAMBU, TIANG_RAMBU, tataHurufPapan,
} from "../../lib/markerRambu";
import { siapkanIkonPin } from "../../lib/markerPin";
import { bacaGaleriRambu, hapusFotoGaleriRambu, lingkupGaleriRambu, simpanFotoGaleriRambu } from "../../lib/galeriRambu";

const field = "block min-w-0 space-y-1 text-xs";
const pilihan = "w-full min-w-0 rounded-md border border-border bg-background px-2 py-2 text-xs";

function PilihGaleriRambu({ label, gambar, disabled, onFile, onRemove, fotoAset, onFoto, onTambahFoto, galeri, onPilihGaleri }) {
  const input = useRef(null);
  const [pilihanFoto, setPilihanFoto] = useState(null);
  return <div className="space-y-1 rounded-lg bg-muted/45 p-1.5"><div className="flex items-center gap-1.5">
    <span className="grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-md border border-border bg-background text-muted-foreground">
      {gambar ? <img className="h-full w-full object-contain" alt="" src={gambar} /> : <Images className="h-4 w-4" />}
    </span>
    <span className="min-w-0 flex-1 truncate px-0.5 text-xs font-medium">{label}</span>
    <button type="button" disabled={disabled} className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-primary hover:bg-background"
      aria-label={label} title="Ambil gambar dari perangkat" onClick={() => input.current?.click()}><ImagePlus className="h-4 w-4" /></button>
    <input ref={input} className="hidden" type="file" aria-label={`Unggah ${label.toLowerCase()}`} accept="image/*"
      onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) onFile(file); }} />
    {gambar && <button type="button" className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-destructive hover:bg-background"
      aria-label={`Hapus gambar ${label.toLowerCase()}`} onClick={onRemove}><X className="h-4 w-4" /></button>}
  </div>
    {(fotoAset.length > 0 || onTambahFoto) && <details className="group rounded-md border border-border bg-background px-2">
      <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 text-xs [&::-webkit-details-marker]:hidden">
        <ChevronDown className="h-3.5 w-3.5 shrink-0 -rotate-90 text-muted-foreground group-open:rotate-0" />
        <span className="flex-1">Pilih dari foto aset</span>
        <span className="text-muted-foreground">{fotoAset.length}</span>
      </summary>
      <div className="flex flex-wrap items-center gap-1.5 pb-2" role="group" aria-label={`Foto aset untuk ${label.toLowerCase()}`}>
        {fotoAset.map((foto, index) => {
          const terpilih = pilihanFoto?.sumber === foto.src && pilihanFoto.gambar === gambar;
          return <button key={index} type="button" disabled={disabled} aria-pressed={terpilih}
            className={`relative h-11 w-11 overflow-hidden rounded-md border ${terpilih ? "border-primary ring-1 ring-primary" : "border-border"}`}
            aria-label={`Foto aset ${index + 1} untuk ${label.toLowerCase()}`} onClick={async () => {
              const hasil = await onFoto(foto);
              if (hasil) setPilihanFoto({ sumber: foto.src, gambar: hasil });
            }}>
            <img className={`h-full w-full object-cover ${terpilih ? "" : "opacity-45"}`} src={foto.thumbnail || foto.src} alt="" loading="lazy" />
            {terpilih && <Check className="absolute bottom-0 right-0 h-3.5 w-3.5 rounded-tl bg-primary text-primary-foreground" />}
          </button>;
        })}
        {onTambahFoto && fotoAset.length < 6 && <button type="button" onClick={onTambahFoto}
          className="grid h-11 w-11 place-items-center rounded-md border border-dashed border-primary/45 text-primary hover:bg-muted"
          aria-label="Tambah foto aset" title="Tambah foto aset"><ImagePlus className="h-4 w-4" /></button>}
      </div>
    </details>}
    {galeri.length > 0 && <details className="rounded-md border border-border bg-background px-2">
      <summary className="min-h-8 cursor-pointer py-1.5 text-xs">Pilih dari galeri rambu</summary>
      <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto pb-2">
        {galeri.map(foto => <button key={foto.id} type="button" disabled={disabled}
          className={`h-11 w-11 overflow-hidden rounded-md border ${foto.gambar === gambar ? "border-primary ring-1 ring-primary" : "border-border opacity-50"}`}
          title={foto.nama} aria-label={`Pilih ${foto.nama} untuk ${label.toLowerCase()}`} aria-pressed={foto.gambar === gambar}
          onClick={() => onPilihGaleri(foto.gambar)}><img src={foto.gambar} alt="" loading="lazy" className="h-full w-full object-contain" /></button>)}
      </div>
    </details>}
  </div>;
}

function OpsiOutline({ label, aktif, warna, nama, index, onChange }) {
  return <span className="flex min-w-0 items-center justify-between gap-1 rounded-md border border-border px-1.5">
    <label className="flex min-h-9 min-w-0 cursor-pointer items-center gap-1.5 text-xs">
      <input type="checkbox" className="accent-primary" aria-label={`${label} daun ${index + 1}`}
        checked={aktif} onChange={e => onChange({ [nama]: e.target.checked })} />{label}
    </label>
    <input type="color" disabled={!aktif} className="h-7 w-7 shrink-0 rounded border border-border p-0.5 disabled:opacity-30"
      aria-label={`Warna ${label.toLowerCase()} daun ${index + 1}`} value={warna}
      onChange={e => onChange({ [nama === "outline" ? "warnaOutline" : "warnaOutlineLuar"]: e.target.value })} />
  </span>;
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

export default function MarkerRambuEditor({ value, onChange, onBusyChange, disabled, color, scopeKey, fotoAset = [], onTambahFoto }) {
  const d = konfigurasiRambu(value);
  const [busy, setBusy] = useState(false);
  const [galat, setGalat] = useState("");
  const [koleksi, setKoleksi] = useState({ lingkup: "", foto: [] });
  const lingkup = lingkupGaleriRambu();
  const galeri = koleksi.lingkup === lingkup ? koleksi.foto : [];
  const inputKoleksi = useRef(null);
  const tiketRef = useRef(0);
  useEffect(() => {
    tiketRef.current += 1;
    setBusy(false);
    setGalat("");
    return () => { tiketRef.current += 1; };
  }, [scopeKey]);
  useEffect(() => {
    let aktif = true;
    bacaGaleriRambu(lingkup)
      .then(foto => { if (aktif) setKoleksi({ lingkup, foto }); })
      .catch(() => {});
    return () => { aktif = false; };
  }, [lingkup]);
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false); }, [busy, onBusyChange]);
  const ubah = patch => {
    const encoded = enkodeRambu({ ...d, ...patch });
    if (encoded.length > MAKS_JSON_RAMBU) {
      setGalat("Desain rambu terlalu besar. Kurangi gambar yang dipakai pada desain ini.");
      return false;
    }
    setGalat("");
    onChange(encoded);
    return true;
  };
  const ubahDaun = (index, patch) => ubah({ daun: d.daun.map((item, i) => i === index ? { ...item, ...patch } : item) });
  const unggah = async (i, key, sumber) => {
    const tiket = ++tiketRef.current;
    setGalat(""); setBusy(true);
    try {
      const file = sumber instanceof Blob ? sumber : await ambilFotoAset(sumber);
      const gambar = await siapkanIkonPin(file, { maksByte: MAKS_GAMBAR_RAMBU, maksDimensi: 8192, fotoAset: true });
      if (tiketRef.current === tiket && ubahDaun(i, { [key]: gambar, ...(key === "gambar" ? { jenis: "" } : {}) })) return gambar;
    } catch (error) {
      if (tiketRef.current === tiket) setGalat(error.message);
    } finally {
      if (tiketRef.current === tiket) setBusy(false);
    }
  };
  const tambahKoleksi = async e => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length || !lingkup || busy) return;
    const tiket = ++tiketRef.current;
    setBusy(true);
    setGalat("");
    try {
      const foto = [], galatBerkas = [];
      for (const file of files) {
        try {
          const gambar = await siapkanIkonPin(file, { maksByte: MAKS_GAMBAR_RAMBU, maksDimensi: 8192, fotoAset: true });
          foto.push({ nama: file.name, gambar });
        } catch (error) { galatBerkas.push(`${file.name}: ${error.message}`); }
      }
      if (tiketRef.current !== tiket || lingkup !== lingkupGaleriRambu()) return;
      if (foto.length) await simpanFotoGaleriRambu(lingkup, foto);
      const terbaru = await bacaGaleriRambu(lingkup);
      if (tiketRef.current === tiket) {
        setKoleksi({ lingkup, foto: terbaru });
        setGalat(galatBerkas.join(" · "));
      }
    } catch {
      if (tiketRef.current === tiket) setGalat("Galeri rambu tidak dapat disimpan di perangkat ini.");
    } finally {
      if (tiketRef.current === tiket) setBusy(false);
    }
  };
  const hapusKoleksi = async id => {
    try {
      await hapusFotoGaleriRambu(lingkup, id);
      if (lingkup === lingkupGaleriRambu()) setKoleksi({ lingkup, foto: await bacaGaleriRambu(lingkup) });
    } catch { setGalat("Foto di galeri rambu tidak dapat dihapus."); }
  };
  const preview = opsiMarkerRambu({ konfigurasi: d, daun: d.daun, jumlahDaun: d.daun.length }, { color });

  return (
    <fieldset disabled={disabled || busy} className="min-w-0 space-y-2.5 rounded-lg border border-border bg-card p-3" data-testid="marker-rambu-editor">
      <legend className="px-1 text-xs font-semibold">Rambu Tidak Bersuar</legend>
      <label className={field}>Tampilan marker foto
        <select className={pilihan} value={d.gayaFoto} onChange={e => ubah({ gayaFoto: e.target.value })}>
          <option value="rambu">Khusus rambu</option><option value="standar">Foto sampul standar</option>
        </select>
      </label>
      {d.gayaFoto === "rambu" && <><div className="flex items-center gap-3">
        <div className="flex max-h-52 min-h-[80px] w-[92px] shrink-0 items-start justify-center overflow-y-auto rounded-md bg-muted py-2"
          aria-label="Pratinjau rambu" data-testid="marker-rambu-preview" dangerouslySetInnerHTML={{ __html: preview.html }} />
        <p className="min-w-0 text-xs text-muted-foreground">Rambu pada koordinat yang sama dan berjenis tiang sama tampil pada satu marker.</p>
      </div>
      {busy && <p role="status" className="text-xs text-muted-foreground">Menyiapkan gambar rambu…</p>}
      {galat && <p role="alert" className="text-xs text-destructive">{galat}</p>}
      {lingkup && <details className="rounded-md border border-border px-2 py-1 text-xs">
        <summary className="min-h-8 cursor-pointer py-1.5 font-medium">Galeri rambu di perangkat ini</summary>
        <input ref={inputKoleksi} className="hidden" type="file" accept="image/*" multiple aria-label="Unggah ke galeri rambu" onChange={tambahKoleksi} />
        <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto py-1.5">
          <button type="button" onClick={() => inputKoleksi.current?.click()} className="flex min-h-11 items-center gap-1.5 rounded-md border border-dashed border-primary/45 px-2 text-primary">
            <ImagePlus className="h-4 w-4" />Tambah foto
          </button>
          {galeri.map(foto => <span key={foto.id} className="relative h-11 w-11 rounded border border-border">
            <img src={foto.gambar} alt={foto.nama} loading="lazy" className="h-full w-full object-contain" />
            <button type="button" onClick={() => hapusKoleksi(foto.id)} aria-label={`Hapus ${foto.nama} dari galeri rambu`}
              className="absolute right-0 top-0 grid h-5 w-5 place-items-center rounded-bl bg-background text-destructive"><X className="h-3.5 w-3.5" /></button>
          </span>)}
        </div>
      </details>}
      <label className={field}>Jenis tiang
        <select className={pilihan} value={d.tiang} onChange={e => ubah({ tiang: e.target.value, ...(e.target.value === "gawang" ? { susunan: "standar" } : {}) })}>
          {Object.entries(TIANG_RAMBU).map(([key, label]) => <option key={key} value={key} disabled={key !== "gawang" && d.daun.length > BATAS_DAUN_RAMBU}>{label}</option>)}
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
        <div className="grid grid-cols-2 gap-1.5">
          <OpsiOutline label="Outline" nama="outline" index={i} aktif={daun.outline !== false}
            warna={daun.warnaOutline || "#1e293b"} onChange={patch => ubahDaun(i, patch)} />
          <OpsiOutline label="Outline luar" nama="outlineLuar" index={i} aktif={daun.outlineLuar}
            warna={daun.warnaOutlineLuar || "#ffffff"} onChange={patch => ubahDaun(i, patch)} />
        </div>
        <PilihGaleriRambu label={`Galeri daun ${i + 1}`} gambar={daun.gambar} disabled={busy} fotoAset={fotoAset} onTambahFoto={onTambahFoto}
          galeri={galeri} onPilihGaleri={gambar => ubahDaun(i, { gambar, jenis: "" })}
          onFoto={foto => unggah(i, "gambar", foto)} onFile={file => unggah(i, "gambar", file)} onRemove={() => ubahDaun(i, { gambar: "" })} />
        <label className={field}>Papan tambahan {i + 1}
          <select className={pilihan} value={daun.papan} onChange={e => ubahDaun(i, { papan: e.target.value })}>
            <option value="">Tanpa papan tambahan</option>
            {Object.entries(PAPAN_RAMBU).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {daun.papan && <div className="space-y-2 border-t border-border pt-2">
          <PilihGaleriRambu label={`Galeri papan ${i + 1}`} gambar={daun.gambarPapan} disabled={busy} fotoAset={fotoAset} onTambahFoto={onTambahFoto}
            galeri={galeri} onPilihGaleri={gambarPapan => ubahDaun(i, { gambarPapan })}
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
      {(d.tiang === "gawang" || d.daun.length < BATAS_DAUN_RAMBU) && <button type="button" className="min-h-9 text-xs font-medium text-primary"
        onClick={() => ubah({ daun: [...d.daun, { ...DAUN_BAWAAN, bentuk: "mendatar" }] })}>+ Tambah daun rambu</button>}
      </>}
    </fieldset>
  );
}
