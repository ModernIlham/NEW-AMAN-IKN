import PropTypes from "prop-types";
import React, { useEffect, useRef, useState } from "react";
import { ArrowDownUp, ArrowLeft, ArrowLeftRight, ArrowRight, Check, ChevronDown, Image as ImageIcon, ImagePlus, Images, Signpost, Crosshair, Trash2, Upload, X } from "lucide-react";
import {
  BATAS_DAUN_RAMBU, BENTUK_RAMBU, DAUN_BAWAAN, HURUF_PAPAN, konfigurasiRambu, enkodeRambu,
  MAKS_GAMBAR_RAMBU, MAKS_JSON_RAMBU, opsiMarkerRambu, PAPAN_RAMBU, TIANG_RAMBU, formatArahMuka, tataHurufPapan, sumberGambarRambu,
} from "../../lib/markerRambu";
import BidikArahRambu from "./BidikArahRambu";
import { siapkanIkonPin } from "../../lib/markerPin";
import {
  arsipFotoBersama, bacaGaleriRambu, gambarGaleriRambu, lingkupGaleriRambu,
  muatGaleriBersama, tambahFotoBersama, urutkanFotoBersama,
} from "../../lib/galeriRambu";

const field = "block min-w-0 space-y-1 text-xs";
const pilihan = "w-full min-w-0 rounded-md border border-border bg-background px-2 py-2 text-xs";

function PilihGaleriRambu({ label, gambar, disabled, onFile, onRemove, fotoAset, onFoto, galeri, idFoto, onPilihGaleri, aksiGaleri, kelolaDiSini = false }) {
  const input = useRef(null);
  const [pilihanFoto, setPilihanFoto] = useState(null);
  const [kelola, setKelola] = useState(false);
  const [dipilih, setDipilih] = useState("");
  const [cari, setCari] = useState("");
  const unggahGaleri = useRef(null);
  const indexKelola = galeri.foto.findIndex(f => f.id === dipilih);
  const ubahUrutan = arah => {
    const urutan = galeri.foto.map(f => f.id);
    const tujuan = indexKelola + arah;
    [urutan[indexKelola], urutan[tujuan]] = [urutan[tujuan], urutan[indexKelola]];
    aksiGaleri.urut(urutan);
  };
  return <div className="space-y-1 rounded-lg bg-muted/45 p-1.5"><div className="flex items-center gap-1.5">
    <span className="grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-md border border-border bg-background text-muted-foreground">
      {gambar ? <img className="h-full w-full object-contain" alt="" src={gambar} /> : <Images className="h-4 w-4" />}
    </span>
    <span className="min-w-0 flex-1 break-words text-xs font-medium">{label}</span>
    <button type="button" disabled={disabled} className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-primary hover:bg-background"
      aria-label={`Unggah khusus ${label.toLowerCase()}`} title="Unggah untuk marker ini saja" onClick={() => input.current?.click()}><Upload className="h-4 w-4" /></button>
    <input ref={input} className="hidden" type="file" aria-label={`Unggah ${label.toLowerCase()}`} accept="image/*"
      onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) onFile(file); }} />
    {gambar && <button type="button" className="grid h-9 w-9 shrink-0 place-items-center rounded-md text-destructive hover:bg-background"
      aria-label={`Hapus gambar ${label.toLowerCase()}`} onClick={onRemove}><X className="h-4 w-4" /></button>}
  </div>
    {fotoAset.length > 0 && <details className="group rounded-md border border-border bg-background px-2">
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
      </div>
    </details>}
    <details className="rounded-md border border-border bg-background px-2" onToggle={e => { if (e.currentTarget.open) aksiGaleri.muat(); }}>
      <summary className="min-h-8 cursor-pointer py-1.5 text-xs font-medium">Galeri rambu <span className="ml-1 text-muted-foreground">{galeri.foto.length}</span></summary>
      <div className="space-y-1.5 pb-2">
        <div className="flex items-center gap-1">
          <input type="search" value={cari} onChange={e => setCari(e.target.value)}
            placeholder="Cari foto rambu" aria-label={`Cari foto untuk ${label.toLowerCase()}`} className={`${pilihan} flex-1`} />
          {kelolaDiSini && galeri.boleh_kelola && <>
            <button type="button" className="grid h-9 w-9 shrink-0 place-items-center rounded border border-border text-primary" title="Tambah ke galeri bersama"
              aria-label="Tambah ke galeri rambu" onClick={() => unggahGaleri.current?.click()}><ImagePlus className="h-4 w-4" /></button>
            <input ref={unggahGaleri} className="hidden" type="file" accept="image/*" multiple aria-label="Unggah ke galeri rambu"
              onChange={e => { const berkas = Array.from(e.target.files || []); e.target.value = ""; aksiGaleri.tambah(berkas); }} />
            <button type="button" aria-pressed={kelola} onClick={() => setKelola(v => !v)}
              className="h-9 rounded border border-border px-2 text-xs aria-pressed:bg-muted">Atur</button>
          </>}
        </div>
        {galeri.galat && <p role="status" className="text-xs text-destructive">{galeri.galat} <button type="button" className="underline" onClick={() => aksiGaleri.muat(true)}>Coba lagi</button></p>}
        {!galeri.foto.length && !galeri.galat && <p className="text-xs text-muted-foreground">Galeri rambu kosong.</p>}
        <div className="grid max-h-44 grid-cols-[repeat(auto-fill,minmax(2.375rem,1fr))] gap-1 overflow-y-auto p-0.5">
          {galeri.foto.filter(f => f.nama.toLocaleLowerCase("id").includes(cari.trim().toLocaleLowerCase("id"))).map(foto => {
            const aktif = kelola ? foto.id === dipilih : foto.id === idFoto;
            return <button key={foto.id} type="button" disabled={disabled} title={foto.nama}
              className={`aspect-square overflow-hidden rounded border ${aktif ? "border-primary ring-1 ring-primary" : "border-border"}`}
              aria-label={`Pilih ${foto.nama} untuk ${label.toLowerCase()}`} aria-pressed={aktif}
              onClick={() => kelola ? setDipilih(foto.id) : onPilihGaleri(foto.id)}>
              <img src={gambarGaleriRambu(foto.id)} alt="" loading="lazy" className="h-full w-full object-contain" />
            </button>;
          })}
        </div>
        {kelola && kelolaDiSini && galeri.boleh_kelola && <>
          {indexKelola >= 0 && <div className="flex items-center gap-1 text-xs">
            <span className="min-w-0 flex-1 truncate">{galeri.foto[indexKelola].nama}</span>
            <button type="button" className="p-2 disabled:opacity-35" disabled={indexKelola === 0} aria-label="Geser foto lebih awal" onClick={() => ubahUrutan(-1)}><ArrowLeft className="h-4 w-4" /></button>
            <button type="button" className="p-2 disabled:opacity-35" disabled={indexKelola === galeri.foto.length - 1} aria-label="Geser foto lebih akhir" onClick={() => ubahUrutan(1)}><ArrowRight className="h-4 w-4" /></button>
            <button type="button" className="p-2 text-destructive" aria-label="Arsipkan foto dari galeri" onClick={() => aksiGaleri.arsip(dipilih)}><Trash2 className="h-4 w-4" /></button>
          </div>}
          <button type="button" className="text-xs text-primary underline" onClick={aksiGaleri.impor}>Impor galeri lama perangkat ini</button>
        </>}
      </div>
    </details>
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

const PilihanGayaRambu = ({ gaya, onChange }) => {
  const isKhusus = gaya === "rambu";
  return (
    <div
      role="group"
      aria-label="Tampilan marker foto"
      className="bg-muted relative grid grid-cols-2 rounded-xl p-1"
    >
      <span
        aria-hidden="true"
        className={`bg-primary absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-lg shadow-sm motion-safe:transition-transform motion-safe:duration-200 ${isKhusus ? "" : "translate-x-full"}`}
      />
      {[
        ["rambu", "Rambu", Signpost],
        ["standar", "Sampul", ImageIcon],
      ].map(([nilai, teks, Ikon]) => (
        <button
          type="button"
          key={nilai}
          aria-pressed={gaya === nilai}
          aria-label={
            nilai === "rambu" ? "Khusus rambu" : "Foto sampul standar"
          }
          className="text-muted-foreground aria-pressed:text-primary-foreground relative flex min-h-11 items-center justify-center gap-1.5 rounded-lg text-xs font-medium motion-safe:transition-colors"
          onClick={() => {
            if (gaya !== nilai) {
              onChange(nilai);
            }
          }}
        >
          <Ikon size={17} aria-hidden="true" />
          {teks}
        </button>
      ))}
    </div>
  );
};
PilihanGayaRambu.propTypes = {
  gaya: PropTypes.oneOf(["rambu", "standar"]).isRequired,
  onChange: PropTypes.func.isRequired,
};

const TombolSusunan = ({ label, ikon: Ikon, onClick }) => {
  return (
    <button
      type="button"
      aria-label={label}
      className="border-border bg-muted text-primary hover:bg-accent focus-visible:ring-ring grid size-11 shrink-0 place-items-center rounded-md border focus-visible:ring-2 motion-safe:transition-transform motion-safe:active:scale-90"
      onClick={onClick}
    >
      <Ikon size={18} aria-hidden="true" />
    </button>
  );
};
TombolSusunan.propTypes = {
  ikon: PropTypes.elementType.isRequired,
  label: PropTypes.string.isRequired,
  onClick: PropTypes.func.isRequired,
};

const posisiDaun = (desain, indeks) => {
  if (desain.tiang === "gawang") {
    return ["Kiri", "Kanan"][indeks];
  }
  if (desain.susunan !== "kupu") {
    return ["Atas", "Bawah"][indeks];
  }
  const sisi = desain.lengan === "kanan" ? ["Kanan", "Kiri"] : ["Kiri", "Kanan"];
  return sisi[indeks];
};

export default function MarkerRambuEditor({ value, onChange, onBusyChange, disabled, color, scopeKey, latitude, longitude, fotoAset = [], bersama, onSusunan, template = false }) {
  const d = konfigurasiRambu(value);
  const [bidik, setBidik] = useState(null);
  const [busy, setBusy] = useState(false);
  const [galat, setGalat] = useState("");
  const [galeri, setGaleri] = useState({ foto: [], boleh_kelola: false, galat: "" });
  const galeriDimuat = useRef(false);
  const muat = async (paksa = false) => {
    if (galeriDimuat.current && !paksa) return;
    galeriDimuat.current = true;
    try { setGaleri({ ...(await muatGaleriBersama()), galat: "" }); }
    catch { setGaleri(prev => ({ ...prev, galat: "Galeri rambu belum dapat dimuat." })); }
  };
  const tiketRef = useRef(0);
  useEffect(() => {
    tiketRef.current += 1;
    setBusy(false);
    setBidik(null);
    setGalat("");
    return () => { tiketRef.current += 1; };
  }, [scopeKey]);
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false); }, [busy, onBusyChange]);
  const ubah = patch => {
    const encoded = enkodeRambu({ ...d, ...patch });
    if (encoded.length > MAKS_JSON_RAMBU) {
      setGalat("Desain rambu terlalu besar. Kurangi gambar yang dipakai pada desain ini.");
      return false;
    }
    setGalat("");
    setBidik(null);
    onChange(encoded);
    return true;
  };
  const ubahDaun = (index, patch) => ubah({ daun: d.daun.map((item, i) => i === index ? { ...item, ...patch } : item) });
  const tukarDaun = (asal, tujuan) => {
    const daun = [...d.daun];
    [daun[asal], daun[tujuan]] = [daun[tujuan], daun[asal]];
    ubah({ daun });
  };
  const unggah = async (i, key, sumber) => {
    const tiket = ++tiketRef.current;
    setGalat(""); setBusy(true);
    try {
      const file = sumber instanceof Blob ? sumber : await ambilFotoAset(sumber);
      const gambar = await siapkanIkonPin(file, { maksByte: MAKS_GAMBAR_RAMBU, maksDimensi: 8192, fotoAset: true });
      if (tiketRef.current === tiket && ubahDaun(i, { [key]: gambar, ...(key === "gambar" ? { jenis: "", galeri: "" } : { galeriPapan: "" }) })) return gambar;
    } catch (error) {
      if (tiketRef.current === tiket) setGalat(error.message);
    } finally {
      if (tiketRef.current === tiket) setBusy(false);
    }
  };
  const kelolaGaleri = async kerja => {
    if (!galeri.boleh_kelola || busy) return;
    const tiket = ++tiketRef.current;
    setBusy(true);
    setGalat("");
    try { await kerja(); }
    catch (error) {
      if (tiket === tiketRef.current) setGalat(error?.response?.data?.detail || error.message);
    } finally {
      if (tiket === tiketRef.current) {
        await muat(true);
        if (tiket === tiketRef.current) setBusy(false);
      }
    }
  };
  const aksiGaleri = {
    muat,
    tambah: berkas => berkas.length > 0 && kelolaGaleri(async () => {
      const gagal = [];
      for (const file of berkas) {
        try {
          const gambar = await siapkanIkonPin(file, { maksByte: MAKS_GAMBAR_RAMBU, maksDimensi: 8192, fotoAset: true });
          await tambahFotoBersama({ gambar, nama: file.name.slice(0, 200) });
        } catch (error) { gagal.push(`${file.name}: ${error?.response?.data?.detail || error.message}`); }
      }
      if (gagal.length) throw new Error(gagal.join(" · "));
    }),
    urut: ids => kelolaGaleri(() => urutkanFotoBersama(ids)),
    arsip: id => kelolaGaleri(() => arsipFotoBersama(id)),
    impor: () => kelolaGaleri(async () => {
      const lama = await bacaGaleriRambu(lingkupGaleriRambu());
      if (!lama.length) throw new Error("Galeri lama di perangkat ini kosong.");
      for (const { nama, gambar } of lama) await tambahFotoBersama({ nama: nama.slice(0, 200), gambar });
    }),
  };
  const gawang = d.tiang === "gawang";
  const susunan = bersama?.susunan ?? d.susunan;
  const kupu = susunan === "kupu";
  const lengan = bersama?.lengan ?? d.lengan;
  const ubahTiang = patch => {
    if (bersama) {
      setBidik(null);
      onSusunan(bersama.rancang(patch));
    } else {
      ubah(patch);
    }
  };
  const balikLengan = () => ubahTiang({ lengan: lengan === "kiri" ? "kanan" : "kiri" });
  const IkonLengan = lengan === "kiri" ? ArrowRight : ArrowLeft;
  const tampilSusunan = Boolean(bersama || (template && d.daun.length === 2));
  const tampilTukar = Boolean(bersama || d.daun.length === 2);
  const tukar = () => bersama ? ubahTiang({ terbalik: !bersama.terbalik }) : tukarDaun(0, 1);
  const preview = opsiMarkerRambu(bersama?.preview ?? { konfigurasi: d, daun: d.daun, jumlahDaun: d.daun.length }, { color });
  const tombolTukar = tampilTukar && <TombolSusunan label="Tukar posisi daun 1 dan 2"
    ikon={kupu || gawang ? ArrowLeftRight : ArrowDownUp} onClick={tukar} />;

  return (
    <fieldset disabled={disabled || busy} className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3" data-testid="marker-rambu-editor">
      <legend className="px-1 text-xs font-semibold">Rambu Tidak Bersuar</legend>
      <PilihanGayaRambu gaya={d.gayaFoto} onChange={gayaFoto => ubah({ gayaFoto })} />
      {busy && <p role="status" className="text-xs text-muted-foreground">Menyiapkan gambar rambu…</p>}
      {galat && <p role="alert" className="text-xs text-destructive">{galat}</p>}
      {d.gayaFoto === "rambu" && <>
        <div className="flex flex-wrap items-center gap-2">
          <div className="peta-rambu-muncul flex min-h-24 min-w-[92px] flex-1 items-center justify-center rounded-lg bg-muted py-3"
            aria-label="Pratinjau rambu" data-testid="marker-rambu-preview" dangerouslySetInnerHTML={{ __html: preview.html }} />
          <div className="min-w-0 flex-[3_1_10rem] space-y-2">
            <div className="flex items-end gap-1.5">
              <label className={`${field} flex-1`}>Jenis tiang
                <select className={`${pilihan} h-11`} value={d.tiang} onChange={e => ubah({ tiang: e.target.value, ...(e.target.value === "gawang" ? { susunan: "standar" } : {}) })}>
                  {Object.entries(TIANG_RAMBU).map(([key, label]) => <option key={key} value={key} disabled={key !== "gawang" && d.daun.length > BATAS_DAUN_RAMBU}>{label}</option>)}
                </select>
              </label>
              {d.tiang === "f" && !kupu && <TombolSusunan label="Balik arah lengan" ikon={IkonLengan} onClick={balikLengan} />}
            </div>
            {(gawang || tampilSusunan) && <div className="flex items-end gap-1.5">
              {gawang ? <label className={`${field} flex-1`}>Jumlah tiang penyangga
                <select className={`${pilihan} h-11`} value={bersama?.penyangga ?? d.penyangga} onChange={e => ubahTiang({ penyangga: Number(e.target.value) })}>
                  {[2, 3, 4].map(n => <option key={n} value={n}>{n} tiang</option>)}
                </select>
              </label> : <label className={`${field} flex-1`}>Susunan daun
                <select className={`${pilihan} h-11`} value={susunan} onChange={e => ubahTiang({ susunan: e.target.value })}>
                  <option value="standar">Bertumpuk</option><option value="kupu">Kupu-kupu</option>
                </select>
              </label>}
              {tombolTukar}
            </div>}
          </div>
        </div>
      {bersama && <div role="status" className="flex flex-wrap items-center justify-between gap-1 text-xs">
        <span className="text-muted-foreground">Satu tiang dengan NUP {bersama.pasangan.NUP || "—"}</span>
        <span className="rounded-md bg-muted px-2 py-1 font-medium text-primary">
          Posisi aset ini · {posisiDaun(bersama.preview.konfigurasi, bersama.indeks)}
        </span>
      </div>}
      {d.daun.map((daun, i) => <div className="space-y-2 rounded-lg border border-border p-2.5" key={i}>
        {d.daun.length === 2 && <div className="flex items-center justify-between text-xs font-semibold">
          Daun {i + 1}
          {!gawang && !tampilSusunan && i === 0 && tombolTukar}
          <span className="rounded-md bg-muted px-2 py-1 font-medium text-primary">{posisiDaun(d, i)}</span>
        </div>}
        <label className={field}>Bentuk daun {i + 1}
          <select className={pilihan} value={daun.bentuk} onChange={e => ubahDaun(i, { bentuk: e.target.value, jenis: "" })}>
            {Object.entries(BENTUK_RAMBU).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {d.daun.length > 2 && <label className={field}>Tukar posisi daun {i + 1}
          <select className={pilihan} value="" onChange={e => tukarDaun(i, Number(e.target.value))}>
            <option value="" disabled>Pilih daun tujuan</option>
            {d.daun.map((_, tujuan) => tujuan !== i &&
              <option key={tujuan} value={tujuan}>Daun {tujuan + 1}</option>)}
          </select>
        </label>}
        <div className="flex items-center gap-1">
          <button type="button" className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-background px-2 text-left text-xs hover:bg-muted"
            aria-expanded={bidik === i} onClick={() => setBidik(bidik === i ? null : i)}>
            <Crosshair size={16} className="shrink-0 text-primary" />
            <span>Arah muka daun {i + 1}<strong className="block text-primary">
              {daun.arahMuka == null ? "Bidik arah" : formatArahMuka(daun.arahMuka)}
            </strong></span>
          </button>
          {daun.arahMuka != null && <button type="button" aria-label={`Hapus arah muka daun ${i + 1}`}
            className="grid h-10 w-9 place-items-center rounded-md hover:bg-muted"
            onClick={() => ubahDaun(i, { arahMuka: null })}><X size={16} /></button>}
        </div>
        {bidik === i && !disabled && !busy && <BidikArahRambu latitude={latitude} longitude={longitude}
          nomor={i + 1} awal={daun.arahMuka} onBatal={() => setBidik(null)}
          onPilih={arahMuka => ubahDaun(i, { arahMuka })} />}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,7.5rem),1fr))] gap-1.5">
          <OpsiOutline label="Outline" nama="outline" index={i} aktif={daun.outline !== false}
            warna={daun.warnaOutline || "#1e293b"} onChange={patch => ubahDaun(i, patch)} />
          <OpsiOutline label="Outline luar" nama="outlineLuar" index={i} aktif={daun.outlineLuar}
            warna={daun.warnaOutlineLuar || "#ffffff"} onChange={patch => ubahDaun(i, patch)} />
        </div>
        <PilihGaleriRambu label={`Galeri daun ${i + 1}`} gambar={sumberGambarRambu(daun.gambar, daun.galeri)} idFoto={daun.galeri} disabled={busy} fotoAset={fotoAset}
          galeri={galeri} aksiGaleri={aksiGaleri} kelolaDiSini={i < 2} onPilihGaleri={galeri => ubahDaun(i, { galeri, gambar: "", jenis: "" })}
          onFoto={foto => unggah(i, "gambar", foto)} onFile={file => unggah(i, "gambar", file)} onRemove={() => ubahDaun(i, { gambar: "", galeri: "" })} />
        <label className={field}>Papan tambahan {i + 1}
          <select className={pilihan} value={daun.papan} onChange={e => ubahDaun(i, { papan: e.target.value })}>
            <option value="">Tanpa papan tambahan</option>
            {Object.entries(PAPAN_RAMBU).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {daun.papan && <div className="space-y-2 border-t border-border pt-2">
          <PilihGaleriRambu label={`Galeri papan ${i + 1}`} gambar={sumberGambarRambu(daun.gambarPapan, daun.galeriPapan)} idFoto={daun.galeriPapan} disabled={busy} fotoAset={fotoAset}
            galeri={galeri} aksiGaleri={aksiGaleri} onPilihGaleri={galeriPapan => ubahDaun(i, { galeriPapan, gambarPapan: "" })}
            onFoto={foto => unggah(i, "gambarPapan", foto)} onFile={file => unggah(i, "gambarPapan", file)} onRemove={() => ubahDaun(i, { gambarPapan: "", galeriPapan: "" })} />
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
