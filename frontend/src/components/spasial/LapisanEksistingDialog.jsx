// Kelola LAPISAN EKSISTING — dialog admin di halaman Hierarki Spasial.
//
// Citra: pilih berkas GeoTIFF → lokasi, batas, dan zoom terbaca otomatis →
// unggahan bertahap, server membuat ubin Web Mercator.
// Gambar: titik/garis/area yang digambar langsung di peta (EditorGambarPeta).
// Urutan: tombol naik/turun per jenis; gambar selalu di atas citra.
import React, { Suspense, lazy, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import axios from "axios";
import { toast } from "sonner";
import {
  ChevronDown, ChevronUp, Image as IkonGambar, Loader2, PenLine, Pencil, Plus, Satellite,
  Trash2, Upload, Download, Pause, Play,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { formatTanggalCitra, lupakanDaftarCitra } from "@/lib/lapisanCitra";

import { authMediaUrl } from "@/lib/mediaUrl";
import { amatiCitra, statusCitra, mulaiCitra, lanjutCitra, jedaCitra, lupakanTugas } from "@/lib/unggah-citra";

const EditorGambarPeta = lazy(() => import("./EditorGambarPeta"));

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

const hariIni = () => new Date().toISOString().slice(0, 10);
const namaDariBerkas = (n) => String(n || "").replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 120);
const ukuranMb = (b) => (b / 1024 / 1024).toLocaleString("id-ID", { maximumFractionDigits: 1 });

/** Body PUT dari item daftar (bidang yang boleh diubah per jenis). */
function bodyUbah(l, ubah = {}) {
  const dasar = l.jenis === "citra"
    ? { jenis: "citra", nama: l.nama, sumber: l.sumber || "", tanggal_rekam: l.tanggal_rekam, opasitas: l.opasitas, aktif: l.aktif }
    : { jenis: "gambar", nama: l.nama, fitur: l.fitur || [], label_zoom_min: l.label_zoom_min, aktif: l.aktif };
  return { ...dasar, ...ubah, version: l.version };
}

function infoLapisan(l, progres) {
  if (l.jenis === "gambar") return `${(l.fitur || []).length} objek`;
  const t = l.transfer;
  if (l.status !== "memproses") {
    return `${formatTanggalCitra(l.tanggal_rekam)} · ${ukuranMb(t?.ukuran || l.ukuran_byte || 0)} MB`;
  }
  if (t?.fase === "unggah") {
    const posisi = progres?.id === l.id && progres.fase !== "periksa" ? Math.max(t.offset, progres.posisi) : t.offset;
    return `${ukuranMb(posisi)} / ${ukuranMb(t.ukuran)} MB tersimpan`;
  }
  if (t?.fase === "gagal") return t.pesan || "Pengolahan terhenti";
  if (t?.fase === "antre") return "Menunggu pengolahan server";
  if (t?.fase === "proses") return t.total ? `Mengolah ${t.lewat} / ${t.total} ubin` : "Membaca GeoTIFF…";
  return "Unggahan lama belum selesai";
}

function BarisLapisan({ l, pertama, terakhir, onNaik, onTurun, onAktif, onUbah, onHapus, onLanjut, progres }) {
  const memproses = l.jenis === "citra" && l.status === "memproses";
  const sumberAda = l.transfer && !l.transfer.sumber_dihapus;
  const format = l.jenis === "gambar" ? "GeoJSON" : sumberAda ? "GeoTIFF" : "ZIP ubin XYZ";
  const batasUnduh = sumberAda && l.transfer.sumber_hapus_setelah;
  const judulUnduh = batasUnduh
    ? `Unduh GeoTIFF asli hingga ${new Date(batasUnduh).toLocaleString("id-ID")}`
    : `Unduh ${format}`;
  const sedang = progres?.id === l.id;
  const proses = l.transfer?.fase === "proses";
  const cobaLagi = l.transfer?.fase === "gagal";
  const bolehLanjut = l.transfer?.fase === "unggah" && l.transfer.bisa_lanjut;
  return (
    <div className="flex flex-wrap items-center gap-1 sm:gap-2 rounded-lg border border-border px-2 py-2" data-testid={`lapisan-${l.id}`}>
      <div className="flex flex-col">
        <button type="button" onClick={onNaik} disabled={pertama} aria-label={`Naikkan ${l.nama}`}
          className="min-w-0 min-h-0 w-8 h-6 sm:w-6 sm:h-5 flex items-center justify-center rounded hover:bg-muted disabled:opacity-30"
          data-testid={`lapisan-naik-${l.id}`}><ChevronUp className="w-4 h-4" /></button>
        <button type="button" onClick={onTurun} disabled={terakhir} aria-label={`Turunkan ${l.nama}`}
          className="min-w-0 min-h-0 w-8 h-6 sm:w-6 sm:h-5 flex items-center justify-center rounded hover:bg-muted disabled:opacity-30"
          data-testid={`lapisan-turun-${l.id}`}><ChevronDown className="w-4 h-4" /></button>
      </div>
      <div className="min-w-[6rem] flex-1">
        <div className="text-sm font-medium truncate">{l.nama}</div>
        <div className={`text-xs break-words ${memproses ? "text-amber-600" : "text-muted-foreground"}`}>{infoLapisan(l, progres)}</div>
      </div>
      {l.bisa_ubah && !memproses && (
        <Button variant="ghost" size="icon" asChild>
          <a href={authMediaUrl(`${API}/peta-lapisan/${l.id}/unduh`)} download
            referrerPolicy="no-referrer" aria-label={`Unduh ${l.nama} (${format})`} title={judulUnduh}>
            <Download className="w-4 h-4" />
          </a>
        </Button>
      )}
      {l.bisa_ubah && (cobaLagi || (bolehLanjut && !sedang)) && (
        <Button size="sm" variant="outline" onClick={() => onLanjut(l)} disabled={!cobaLagi && !!progres}>
          {cobaLagi ? "Proses ulang" : "Lanjutkan"}
        </Button>
      )}
      {!memproses && (
        <Switch className="min-w-0 min-h-0" checked={!!l.aktif} onCheckedChange={onAktif} disabled={!l.bisa_ubah}
          aria-label={l.aktif ? `Sembunyikan ${l.nama}` : `Tampilkan ${l.nama}`} data-testid={`lapisan-aktif-${l.id}`} />
      )}
      {l.bisa_ubah && !memproses && (
        <Button variant="ghost" size="icon" onClick={onUbah} aria-label={`Ubah ${l.nama}`} data-testid={`lapisan-ubah-${l.id}`}>
          {l.jenis === "gambar" ? <PenLine className="w-4 h-4" /> : <Pencil className="w-4 h-4" />}
        </Button>
      )}
      {l.bisa_ubah && (
        <Button variant="ghost" size="icon" onClick={onHapus} disabled={proses || (sedang && progres.fase !== "jeda")} aria-label={`Hapus ${l.nama}`} data-testid={`lapisan-hapus-${l.id}`}>
          <Trash2 className="w-4 h-4 text-red-600" />
        </Button>
      )}
    </div>
  );
}

function Bagian({ judul, ikon: Ikon, daftar, kosong, onPindah, ...aksi }) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
        <Ikon className="w-3.5 h-3.5" /> {judul}
        {daftar.length > 1 && <span className="font-normal">· atas = paling depan</span>}
      </h3>
      {daftar.length === 0 && <p className="text-xs text-muted-foreground px-1">{kosong}</p>}
      {daftar.map((l, i) => (
        <BarisLapisan key={l.id} l={l} pertama={i === 0} terakhir={i === daftar.length - 1}
          onLanjut={aksi.onLanjut} progres={aksi.progres} onNaik={() => onPindah(daftar, i, -1)} onTurun={() => onPindah(daftar, i, 1)}
          onAktif={(v) => aksi.onAktif(l, v)} onUbah={() => aksi.onUbah(l)} onHapus={() => aksi.onHapus(l)} />
      ))}
    </section>
  );
}

export default function LapisanEksistingDialog({ onClose }) {
  const [daftar, setDaftar] = useState([]);
  const [memuat, setMemuat] = useState(true);
  const [form, setForm] = useState(null);        // {mode: "citra"|"ubah"|"gambar", ...}
  const [sibuk, setSibuk] = useState(false);
  const progres = useSyncExternalStore(amatiCitra, statusCitra);
  const [editor, setEditor] = useState(null);    // lapisan gambar yang dibuka
  const sumberRef = useRef(null);
  const lanjutRef = useRef(null);
  const fileRef = useRef(null);
  const { confirm, confirmDialog } = useConfirm();

  const nomorMuat = useRef(0);
  const muat = useCallback(async (senyap = false, hanyaCitra = false) => {
    const nomor = ++nomorMuat.current;
    if (!senyap) setMemuat(true);
    try {
      const r = await axios.get(`${API}/peta-lapisan${hanyaCitra ? "?hanya_citra=true" : ""}`);
      if (nomor !== nomorMuat.current) return;
      const items = Array.isArray(r.data?.items) ? r.data.items : [];
      if (hanyaCitra) {
        setDaftar((lama) => [...lama.filter((l) => l.jenis === "gambar"), ...items]);
      } else {
        setDaftar(items);
      }
      lupakanDaftarCitra();
    } catch (e) {
      if (!senyap) toast.error(e?.response?.data?.detail || "Daftar lapisan gagal dimuat");
    } finally {
      if (nomor === nomorMuat.current) setMemuat(false);
    }
  }, []);
  useEffect(() => { muat(!!progres?.id); }, [muat, progres?.id]);
  const mengolah = daftar.some((l) => ["antre", "proses"].includes(l.transfer?.fase));
  useEffect(() => {
    if (!mengolah) return undefined;
    let terhenti = false;
    let timer;
    const perbarui = async () => {
      if (!document.hidden) await muat(true, true);
      if (!terhenti) timer = setTimeout(perbarui, 6000);
    };
    timer = setTimeout(perbarui, 6000);
    return () => { terhenti = true; clearTimeout(timer); };
  }, [mengolah, muat]);

  const urut = (jenis) => daftar.filter((l) => l.jenis === jenis).sort((a, b) => (b.urutan || 0) - (a.urutan || 0));
  const citra = urut("citra");
  const gambar = urut("gambar");

  const selesaiUbah = () => { lupakanDaftarCitra(); muat(); };

  const pindah = async (bagian, i, arah) => {
    const j = i + arah;
    if (j < 0 || j >= bagian.length) return;
    const baru = [...bagian];
    [baru[i], baru[j]] = [baru[j], baru[i]];
    try {
      // Tampilan: atas → bawah; server: indeks pertama = paling bawah.
      await axios.put(`${API}/peta-lapisan-urutan`, { ids: [...baru].reverse().map((l) => l.id) });
      selesaiUbah();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Urutan gagal disimpan");
    }
  };

  const aturAktif = async (l, aktif) => {
    try {
      await axios.put(`${API}/peta-lapisan/${l.id}`, bodyUbah(l, { aktif }));
      selesaiUbah();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal mengubah lapisan");
    }
  };

  const hapus = async (l) => {
    const ok = await confirm({ title: `Hapus "${l.nama}"?`, description: "Lapisan ini hilang dari peta semua pengguna.", confirmText: "Hapus", danger: true });
    if (!ok) return;
    try {
      await axios.delete(`${API}/peta-lapisan/${l.id}`);
      lupakanTugas(l.id);
      toast.success("Lapisan dihapus");
      selesaiUbah();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal menghapus lapisan");
    }
  };

  const ubah = (l) => {
    if (l.jenis === "gambar") { setEditor(l); return; }
    setForm({ mode: "ubah", l, nama: l.nama, tanggal_rekam: l.tanggal_rekam, sumber: l.sumber || "",
      opasitas: Math.round((l.opasitas ?? 1) * 100) });
  };

  // ── Unggah citra ──────────────────────────────────────────────────────────
  const baca = async (file, handle = null) => {
    if (!file) return;
    const lanjut = lanjutRef.current;
    lanjutRef.current = null;
    if (lanjut) {
      mulaiCitra(file, handle, lanjut);
      return;
    }
    setForm({ mode: "citra", membaca: true, namaBerkas: file.name });
    try {
      const { bukaGeoTiff } = await import("@/lib/ubinCitra");
      const s = await bukaGeoTiff(file);
      sumberRef.current = { file, handle };
      setForm({ mode: "citra", namaBerkas: file.name, nama: namaDariBerkas(file.name),
        tanggal_rekam: s?.tanggal || hariIni(), sumber: "", pratinjau: s, ukuran: file.size });
    } catch (err) {
      setForm(null);
      toast.error(err?.message || "Berkas tidak bisa dibaca");
    }
  };

  const pilihBerkas = async (lanjut = null) => {
    lanjutRef.current = lanjut;
    if (window.showOpenFilePicker) {
      try {
        const [handle] = await window.showOpenFilePicker({
          types: [{ description: "GeoTIFF", accept: { "image/tiff": [".tif", ".tiff"] } }],
        });
        await baca(await handle.getFile(), handle);
        return;
      } catch (err) {
        if (err.name === "AbortError") return;
      }
    }
    fileRef.current?.click();
  };

  const mulaiUnggah = () => {
    if (!form?.nama?.trim() || !form.tanggal_rekam) {
      toast.error("Isi nama dan tanggal rekam citra.");
      return;
    }
    const { file, handle } = sumberRef.current;
    mulaiCitra(file, handle, { nama: form.nama.trim(), tanggal_rekam: form.tanggal_rekam, sumber: form.sumber });
    sumberRef.current = null;
    setForm(null);
  };

  const lanjut = async (l) => {
    if (l.transfer.fase === "unggah") {
      await pilihBerkas({ id: l.id, nama: l.nama, ukuran: l.transfer.ukuran });
      return;
    }
    try {
      await axios.post(`${API}/peta-lapisan/${l.id}/proses`);
      muat(true);
    } catch (err) {
      toast.error(err.response?.data?.detail || "Gagal memulai pengolahan");
    }
  };

  const simpanUbahCitra = async () => {
    setSibuk(true);
    try {
      await axios.put(`${API}/peta-lapisan/${form.l.id}`, bodyUbah(form.l, {
        nama: form.nama, tanggal_rekam: form.tanggal_rekam, sumber: form.sumber, opasitas: form.opasitas / 100,
      }));
      setForm(null);
      selesaiUbah();
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal menyimpan");
    } finally {
      setSibuk(false);
    }
  };

  const buatGambar = async () => {
    if (!form?.nama?.trim()) { toast.error("Nama lapisan wajib diisi"); return; }
    setSibuk(true);
    try {
      const r = await axios.post(`${API}/peta-lapisan`, { jenis: "gambar", nama: form.nama.trim(), fitur: [] });
      setForm(null);
      selesaiUbah();
      setEditor({ ...r.data, bisa_ubah: true });
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Gagal membuat lapisan");
    } finally {
      setSibuk(false);
    }
  };

  const isi = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const persen = progres?.ukuran ? Math.floor(progres.posisi / progres.ukuran * 100) : 0;

  return (
    <>
      {/* Dialog disembunyikan selama editor terbuka: dialog modal menahan
          klik di luar isinya, padahal editor berada di luar dialog. */}
      <Dialog open={!editor} onOpenChange={(v) => { if (!v && !editor) onClose?.(); }}>
        {confirmDialog}
        <DialogContent className="max-w-2xl max-h-[90dvh] overflow-y-auto" data-testid="lapisan-eksisting-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Satellite className="w-5 h-5 text-amber-600" /> Lapisan Eksisting</DialogTitle>
            <DialogDescription>Citra dan gambar kondisi lapangan terbaru di atas peta.</DialogDescription>
          </DialogHeader>
          <input ref={fileRef} type="file" accept=".tif,.tiff,image/tiff" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; baca(file); }}
            data-testid="lapisan-berkas" />

          {progres && (
            <div className="space-y-2 rounded-lg bg-muted p-3 text-sm" data-testid="progres-unggah">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="min-w-0 truncate">{progres.nama}</strong>
                {progres.fase === "jeda"
                  ? <div className="flex flex-wrap gap-1">
                      <Button size="sm" onClick={() => { if (!lanjutCitra()) pilihBerkas(progres); }}>
                        <Play className="mr-1 h-4 w-4" /> Lanjutkan
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => pilihBerkas(progres)}>Pilih ulang</Button>
                      <Button size="sm" variant="ghost" onClick={() => lupakanTugas(progres.id)}>Tutup</Button>
                    </div>
                  : <Button size="sm" variant="outline" onClick={jedaCitra}>
                      <Pause className="mr-1 h-4 w-4" /> Jeda
                    </Button>}
              </div>
              <progress aria-label="Progres citra" className="block w-full h-2 accent-teal-600" value={persen} max={100} />
              <p className="text-xs" role="status">{progres.pesan ||
                `${progres.fase === "periksa" ? "Memeriksa berkas" : "Mengunggah"} ${persen}% · Dialog boleh ditutup.`}</p>
            </div>
          )}

          {!form && (memuat
            ? <div className="py-6 flex justify-center"><Loader2 className="w-5 h-5 animate-spin" /></div>
            : <div className="space-y-4">
                <Bagian judul="Gambar" ikon={PenLine} daftar={gambar} kosong="Belum ada gambar."
                  onPindah={pindah} onAktif={aturAktif} onUbah={ubah} onHapus={hapus} />
                <Bagian judul="Citra" ikon={IkonGambar} daftar={citra} progres={progres} onLanjut={lanjut} kosong="Belum ada citra."
                  onPindah={pindah} onAktif={aturAktif} onUbah={ubah} onHapus={hapus} />
              </div>)}

          {form?.mode === "citra" && (
            <div className="space-y-3" data-testid="form-unggah-citra">
              <p className="text-sm text-muted-foreground truncate">{form.namaBerkas}</p>
              {form.membaca
                ? <div className="flex items-center gap-2 text-sm"><Loader2 className="w-4 h-4 animate-spin" /> Membaca lokasi citra…</div>
                : <>
                    <div className="rounded-lg bg-muted px-3 py-2 text-xs space-y-0.5" data-testid="ringkasan-citra">
                      <div>{ukuranMb(form.ukuran)} MB {form.pratinjau &&
                        `· ${form.pratinjau.lebar} × ${form.pratinjau.tinggi} px · ±${(form.pratinjau.meterPerPiksel * 100).toFixed(1)} cm/px`}</div>
                      <div>Biarkan tab terbuka sampai berkas terkirim. Server lalu mengolah lokasi dan ubin secara otomatis.</div>
                      <div>Berkas asli bisa diunduh selama 24 jam setelah citra siap. Setelah itu tersedia ZIP ubin.</div>
                    </div>
                    <Input maxLength={120} value={form.nama} onChange={isi("nama")} placeholder="Nama citra" disabled={sibuk} data-testid="citra-nama" />
                    <div className="grid grid-cols-2 gap-2">
                      <Input type="date" value={form.tanggal_rekam} onChange={isi("tanggal_rekam")} disabled={sibuk}
                        aria-label="Tanggal rekam" data-testid="citra-tanggal" />
                      <Input maxLength={120} value={form.sumber} onChange={isi("sumber")} placeholder="Sumber (opsional)" disabled={sibuk}
                        data-testid="citra-sumber" />
                    </div>
                  </>}
            </div>
          )}

          {form?.mode === "ubah" && (
            <div className="space-y-2" data-testid="form-ubah-citra">
              <Input maxLength={120} value={form.nama} onChange={isi("nama")} placeholder="Nama citra" data-testid="ubah-nama" />
              <div className="grid grid-cols-2 gap-2">
                <Input type="date" value={form.tanggal_rekam} onChange={isi("tanggal_rekam")} aria-label="Tanggal rekam" />
                <Input value={form.sumber} onChange={isi("sumber")} placeholder="Sumber" />
              </div>
              <label className="flex items-center gap-2 text-xs">
                <span className="text-muted-foreground">Opasitas</span>
                <input type="range" min={10} max={100} value={form.opasitas} onChange={isi("opasitas")}
                  className="flex-1 min-w-0 min-h-0 h-4 accent-teal-600" data-testid="ubah-opasitas" />
                <span className="w-9 text-right tabular-nums">{form.opasitas}%</span>
              </label>
            </div>
          )}

          {form?.mode === "gambar" && (
            <Input value={form.nama || ""} onChange={isi("nama")} placeholder="Nama gambar, mis. Jalan baru 2026" autoFocus
              data-testid="gambar-nama" />
          )}

          <DialogFooter className="gap-2">
            {!form && (
              <>
                <Button variant="outline" onClick={() => setForm({ mode: "gambar", nama: "" })} data-testid="lapisan-gambar-baru">
                  <Plus className="w-4 h-4 mr-1" /> Gambar baru
                </Button>
                <Button disabled={!!progres} onClick={() => pilihBerkas()} data-testid="lapisan-unggah-citra">
                  <Upload className="w-4 h-4 mr-1" /> Unggah citra
                </Button>
              </>
            )}
            {form && (
              <Button variant="outline" disabled={sibuk || form.membaca}
                onClick={() => { sumberRef.current = null; setForm(null); }}
                data-testid="lapisan-batal">
                Batal
              </Button>
            )}
            {form?.mode === "citra" && !form.membaca && (
              <Button onClick={mulaiUnggah} disabled={sibuk} data-testid="citra-mulai">
                {sibuk ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Upload className="w-4 h-4 mr-1" />} Unggah
              </Button>
            )}
            {form?.mode === "ubah" && (
              <Button onClick={simpanUbahCitra} disabled={sibuk} data-testid="ubah-simpan">Simpan</Button>
            )}
            {form?.mode === "gambar" && (
              <Button onClick={buatGambar} disabled={sibuk} data-testid="gambar-buat">Mulai menggambar</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {editor && (
        <Suspense fallback={null}>
          <EditorGambarPeta lapisan={editor} onClose={() => { setEditor(null); selesaiUbah(); }}
            onSaved={(baru) => { setEditor({ ...editor, ...baru }); selesaiUbah(); }} />
        </Suspense>
      )}
    </>
  );
}
