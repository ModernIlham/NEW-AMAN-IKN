import React, { memo, useState, useCallback, useRef, useMemo, useEffect, useId } from "react";
import {
  X, Loader2, CheckSquare, Tag, MapPin, Wrench, ClipboardList,
  Sticker, Building2, Camera, Images, FileCheck, Receipt,
  Calendar, DollarSign, Navigation, Package, Truck,
  LocateFixed, Search, FileUp, FileText, Check, ChevronDown,
  Eraser, Trash2, Power, UserRound, StickyNote, Plus, ChevronUp,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { compressImageFile } from "../../lib/imageCompression";
import { compressPdfFile } from "../../lib/pdfCompression";
import { acquireAccuratePosition } from "../../lib/geolocation";
import { toast } from "sonner";

import {
  PENGGUNA_MELEKAT_OPTIONS, PENGGUNA_NAME_LABELS, OPERASIONAL_JENIS_OPTIONS,
  CONDITION_OPTIONS, STATUS_OPTIONS,
} from "./InventoryFieldSheet";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import axios from "axios";
import {
  susunPohonUnit, unitDalamLingkup, perubahanEselonMassal,
} from "@/lib/pohonUnit";
import { fieldLevel, labelLevel, levelAkar, levelRingkas } from "@/lib/eselonSatker";
import { UKURAN_STIKER } from "@/lib/stikerAset";
import jenisDokumen from "@/lib/jenisDokumenPengadaan.json";
import { isNonKontrak } from "@/lib/jenisDokumenPengadaan";
import PemilihUnitOrganisasi from "./PemilihUnitOrganisasi";
import MarkerPinEditor from "./MarkerPinEditor";
import { PIN_BAWAAN } from "../../lib/markerPin";
import MarkerRambuEditor from "./MarkerRambuEditor";
import { enkodeRambu, RAMBU_BAWAAN } from "../../lib/markerRambu";
import MarkerDesignIcon from "./MarkerDesignIcon";
import IkonKelompok from "../pegawai/IkonKelompok";
import TombolPilihPengguna from "../pegawai/TombolPilihPengguna";

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;

const STIKER_STATUSES = ["Belum Terpasang", "Sudah Terpasang"];
const MAX_BATCH_PHOTOS = 6;
// Satu sumber opsi: InventoryFieldSheet (konvensi repo — jangan duplikasi)
const CONDITIONS = CONDITION_OPTIONS.map((o) => o.value);
const INVENTORY_STATUSES = ["Belum Diinventarisasi",
  ...STATUS_OPTIONS.map((o) => o.value)];
// Selaras dengan opsi Status pada form aset (AssetForm).
const ASSET_STATUSES = ["Aktif", "Idle", "Maintenance", "Nonaktif"];

/** Searchable category dropdown for batch edit */
function BatchCategorySelect({ categories, value, categoryId, onChange }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const inputRef = useRef(null);

  const filtered = useMemo(() => {
    const cats = Array.isArray(categories) ? categories : [];
    if (!q.trim()) return cats.slice(0, 150);
    const s = q.toLowerCase();
    return cats.filter(c => (c.label || '').toLowerCase().includes(s) || (c.kode_aset || '').toLowerCase().includes(s)).slice(0, 150);
  }, [categories, q]);

  const isClear = value === "__clear__";
  const terpilih = categories?.find?.(c => categoryId ? c.id === categoryId : c.label === value);
  const namaKategori = c => c.kode_aset ? `${c.kode_aset} - ${c.label}` : c.label;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={`flex items-center justify-between w-full h-9 min-w-0 px-3 text-[13px] border rounded-md hover:bg-accent ${isClear ? 'bg-red-50 dark:bg-red-900/20 border-red-300 dark:border-red-700 text-red-600 dark:text-red-400' : 'bg-background'}`} data-testid="batch-category-select">
          <span className="truncate">{isClear ? "— Kosongkan —" : terpilih ? namaKategori(terpilih) : value || "— Tidak diubah —"}</span>
          <ChevronDown className="w-3 h-3 flex-shrink-0 ml-1 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12}
        className="z-[160] flex max-h-[var(--radix-popover-content-available-height)] w-[max(20rem,var(--radix-popover-trigger-width))] max-w-[calc(100vw-24px)] flex-col p-0"
        onOpenAutoFocus={event => { event.preventDefault(); inputRef.current?.focus({ preventScroll: true }); }}>
        <div className="p-2 border-b">
          <div className="relative">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
            <Input ref={inputRef} aria-label="Cari kategori" placeholder="Cari kode atau nama kategori" value={q}
              onChange={e => setQ(e.target.value)} className="pl-7 h-10" />
          </div>
        </div>
        <div className="min-h-0 max-h-[min(42vh,320px)] overflow-y-auto overscroll-contain">
          <div className="p-1">
            <button onClick={() => { onChange("__none__"); setOpen(false); setQ(""); }} className={`w-full flex items-center gap-1.5 px-2 py-1 text-xs rounded hover:bg-muted ${!value || value === "__none__" ? "bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300" : ""}`}>
              <Check className={`w-3 h-3 ${!value || value === "__none__" ? "opacity-100" : "opacity-0"}`} />— Tidak diubah —
            </button>
            <button onClick={() => { onChange("__clear__"); setOpen(false); setQ(""); }} className={`w-full flex items-center gap-1.5 px-2 py-1 text-xs rounded hover:bg-red-50 dark:hover:bg-red-900/30 ${isClear ? "bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400" : "text-red-500"}`}>
              <Eraser className={`w-3 h-3 ${isClear ? "opacity-100" : "opacity-50"}`} />— Kosongkan —
            </button>
            <div className="border-t my-0.5" />
            {filtered.map(c => (
              <button type="button" key={c.id || c.label} onClick={() => { onChange(c.label, c.id); setOpen(false); setQ(""); }}
                className={`w-full flex items-center gap-1.5 px-2 py-1 text-xs rounded hover:bg-muted text-left ${terpilih === c ? "bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300" : ""}`}>
                <Check className={`w-3 h-3 flex-shrink-0 ${terpilih === c ? "opacity-100" : "opacity-0"}`} />
                <span className="min-w-0 break-words">{namaKategori(c)}</span>
              </button>
            ))}
            {filtered.length === 0 && <div className="text-xs text-center text-muted-foreground py-2">Tidak ditemukan</div>}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Clearable text input for batch edit */
function ClearableInput({ value, onChange, onClear, isClear, ...props }) {
  if (isClear) {
    return (
      <div className="flex items-center min-h-9 min-w-0 pl-3 text-xs border rounded-md bg-red-50 dark:bg-red-900/20 border-red-300 dark:border-red-700">
        <Eraser className="w-3 h-3 text-red-500 mr-1 flex-shrink-0" />
        <span className="text-red-600 dark:text-red-400 flex-1 text-[10px]">Akan dikosongkan</span>
        <button type="button" onClick={onClear} className="self-stretch min-h-9 shrink-0 px-2 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900/30" title="Batalkan kosongkan">
          Batalkan
        </button>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-ring/70">
      <Input className="h-9 text-base sm:text-[13px] min-w-0 flex-1 border-0 shadow-none focus-visible:ring-0" value={value || ""} onChange={onChange} {...props} />
      <button type="button" onClick={onClear} className="h-9 w-9 flex items-center justify-center rounded-r-md border-l border-border hover:bg-red-50 dark:hover:bg-red-900/30 text-muted-foreground hover:text-red-600 transition-colors shrink-0" title="Kosongkan field ini pada semua aset terpilih" aria-label="Kosongkan field ini pada semua aset terpilih" data-testid="clear-field-btn">
        <Eraser className="w-4 h-4" />
      </button>
    </div>
  );
}

/** Select with clear option */
function ClearableSelect({ value, onValueChange, children, placeholder, triggerId, ...props }) {
  const isClear = value === "__clear__";
  return (
    <Select value={value || "__none__"} onValueChange={onValueChange} {...props}>
      <SelectTrigger id={triggerId} className={`h-9 min-w-0 text-[13px] bg-background ${isClear ? 'bg-red-50 dark:bg-red-900/20 border-red-300 dark:border-red-700 text-red-600 dark:text-red-400' : ''}`}>
        <SelectValue placeholder={placeholder || "—"} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="__none__">— Tidak diubah —</SelectItem>
        <SelectItem value="__clear__" className="text-red-500">
          <span className="flex items-center gap-1"><Eraser className="w-3 h-3" />Kosongkan</span>
        </SelectItem>
        {children}
      </SelectContent>
    </Select>
  );
}

// Seksi berkategori — header ringkas (ikon + judul kecil) + isi. Membuat panel
// Ubah Massal terbaca BERKELOMPOK/terkategori & padat tanpa makan banyak ruang.
// `right` = elemen aksi opsional (mis. tombol Hapus Semua) di kanan judul.
function Section({ icon: Icon, title, right, children, first = false }) {
  return (
    <section className={`rounded-lg border border-border bg-card p-2.5 sm:p-3 ${first ? "" : "mt-2"}`}>
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <h3 className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
          {Icon && <Icon className="w-4 h-4 shrink-0 text-teal-700 dark:text-teal-400" />}
          {title}
        </h3>
        {right && <div className="ml-auto">{right}</div>}
      </div>
      {children}
    </section>
  );
}

const BatchEditPanel = memo(function BatchEditPanel({
  selectedCount, categories, onApply, onPrepare, onClose, updating, activity, assets, selectedAssets,
  attached = false,
}) {
  const [updates, setUpdates] = useState({});
  const pengadaanId = useId();
  const nonKontrak = isNonKontrak(updates.jenis_dokumen_pengadaan);
  const [preparing, setPreparing] = useState(false);
  const applyingRef = useRef(false);
  // Versi saat draf dibuka, bukan versi baru dari WS yang tiba ketika mengetik.
  const draftVersionsRef = useRef({});
  useEffect(() => {
    for (const asset of assets || []) {
      if (selectedAssets?.has(asset.id) && !(asset.id in draftVersionsRef.current)) {
        draftVersionsRef.current[asset.id] = Number(asset.version) || 1;
      }
    }
  }, [assets, selectedAssets]);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [markerBusy, setMarkerBusy] = useState(false);
  const [rambuBusy, setRambuBusy] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [clearPhotos, setClearPhotos] = useState(false);
  const [clearDocChecklist, setClearDocChecklist] = useState(false);
  const photoInputRef = useRef(null);
  const { confirm, confirmDialog } = useConfirm();

  // Nama kelengkapan yang bisa dicentang massal = GABUNGAN nama yang benar-benar
  // ada pada aset terpilih. Dulu daftar bawaan lima item (Buku Manual, Kabel
  // USB, CD Driver, …) ikut disemai di sini, jadi memilih sepuluh bidang tanah
  // pun tetap menawarkan "Kabel USB" untuk dicentang massal. Kini yang
  // ditawarkan hanya yang nyata dipunyai aset itu.
  const docItemNames = useMemo(() => {
    if (!assets || !selectedAssets) return [];
    const names = new Set();
    const selectedIds = selectedAssets instanceof Set ? selectedAssets : new Set(selectedAssets);
    (assets || []).forEach(a => {
      if (selectedIds.has(a.id) && a.document_checklist) {
        a.document_checklist.forEach(item => {
          if (item.name) names.add(item.name);
        });
      }
    });
    return Array.from(names);
  }, [assets, selectedAssets]);

  // Doc checklist state: active items + their files
  const [docItems, setDocItems] = useState([]);
  // Input "tambah dokumen baru" (nama kustom) — agar bisa menambah kelengkapan
  // dokumen yang belum ada di daftar bawaan, secara MASSAL ke semua aset terpilih.
  const [customDoc, setCustomDoc] = useState("");

  // Rebuild doc items when docItemNames changes
  useEffect(() => {
    setDocItems(docItemNames.map(name => ({
      name, _active: false, checked: false, photos: [], documents: [],
    })));
  }, [docItemNames]);

  // Extract eselon data from activity — jalur LAMA, dipakai hanya bila master
  // unit masih kosong.
  const eselon1List = (activity?.eselon1 || []).map(e => typeof e === 'string' ? { nama: e, eselon2: [] } : e);

  // Master unit, dibatasi lingkup kegiatan — sumber yang SAMA dengan form
  // aset. Dua sumber terpisah adalah cara tercepat membuat ubah massal
  // menuliskan unit yang tak pernah bisa dipilih satu per satu.
  const [unitPohon, setUnitPohon] = useState([]);
  // Puncak satker — menentukan kolom eselon mana yang ditulis jalur warisan
  // di bawah. Dipatok eselon1/eselon2, ubah massal menuliskan unit sebuah
  // Lapas sebagai Eselon I-nya, ke SELURUH aset terpilih sekaligus.
  const [akarUnit, setAkarUnit] = useState(levelAkar());
  useEffect(() => {
    let batal = false;
    axios.get(`${API}/unit-kerja`).then((r) => {
      if (batal) return;
      const arr = Array.isArray(r.data) ? r.data : (r.data?.items || []);
      setAkarUnit(levelAkar(r.data?.level_akar));
      setUnitPohon(susunPohonUnit(arr));
    }).catch(() => {});
    return () => { batal = true; };
  }, []);
  const [lvRingkas1, lvRingkas2] = levelRingkas(akarUnit);
  const fRingkas1 = fieldLevel(lvRingkas1);
  const fRingkas2 = lvRingkas2 ? fieldLevel(lvRingkas2) : "";
  const selectedEselon1 = updates[fRingkas1] || "";
  const eselon2List = eselon1List.find(e => e.nama === selectedEselon1)?.eselon2 || [];
  const unitPilihan = useMemo(
    () => unitDalamLingkup(unitPohon, activity?.lingkup_unit || []),
    [unitPohon, activity]);

  const setField = useCallback((field, value) => {
    setUpdates(prev => {
      // __clear__ is a valid value — means "clear this field"
      if (value === "__clear__") {
        return { ...prev, [field]: "__clear__" };
      }
      if (value === undefined || value === null || value === "" || value === "__none__") {
        const next = { ...prev };
        delete next[field];
        return next;
      }
      return { ...prev, [field]: value };
    });
  }, []);

  // Toggle clear mode for text fields
  const toggleClearField = useCallback((field) => {
    setUpdates(prev => {
      if (prev[field] === "__clear__") {
        const next = { ...prev };
        delete next[field];
        return next;
      }
      return { ...prev, [field]: "__clear__" };
    });
  }, []);

  // Pengguna "melekat ke": klik ulang = batal (tidak diubah). Sub-field yang
  // tak relevan dilepas dari daftar perubahan (mis. pindah ke Individual
  // melepas jabatan & jenis operasional) — konsisten dengan form edit, tanpa
  // memaksa pengosongan tersembunyi pada aset.
  const setPenggunaMelekat = useCallback((v) => {
    setUpdates(prev => {
      const next = { ...prev };
      if (prev.pengguna_melekat_ke === v) {
        delete next.pengguna_melekat_ke;
        delete next.pengguna_jabatan;
        delete next.operasional_jenis;
        return next;
      }
      next.pengguna_melekat_ke = v;
      if (v !== "Jabatan") delete next.pengguna_jabatan;
      if (v !== "Operasional") delete next.operasional_jenis;
      return next;
    });
  }, []);

  const setOperasionalJenis = useCallback((v) => {
    setUpdates(prev => {
      const next = { ...prev };
      if (prev.operasional_jenis === v) delete next.operasional_jenis;
      else next.operasional_jenis = v;
      return next;
    });
  }, []);

  // GPS fetch — realtime & akurat (watchPosition + maximumAge:0, ambil akurasi terbaik)
  const fetchGPS = useCallback(() => {
    if (!navigator.geolocation) { toast.error("GPS tidak didukung di browser ini"); return; }
    setGpsLoading(true);
    acquireAccuratePosition({
      onUpdate: ({ lat, lng }) => setUpdates(prev => ({ ...prev, koordinat_latitude: lat, koordinat_longitude: lng })),
    }).then(({ lat, lng, accuracy }) => {
      setGpsLoading(false);
      const acc = Number.isFinite(accuracy) ? Math.round(accuracy) : null;
      // Ikut aturan kamera: koordinat hanya disimpan bila akurasi ≤8 m. Di atas
      // itu, buang koordinat sementara (dari onUpdate) agar tak terekam ke banyak
      // aset dengan radius terlalu lebar.
      if (acc != null && acc > 8) {
        setUpdates(prev => { const n = { ...prev }; delete n.koordinat_latitude; delete n.koordinat_longitude; return n; });
        toast.error(`Akurasi GPS ±${acc} m terlalu lebar (maks ±8 m) — koordinat tidak disimpan. Coba lagi di tempat lebih terbuka.`);
        return;
      }
      setUpdates(prev => ({ ...prev, koordinat_latitude: lat, koordinat_longitude: lng }));
      toast.success(`Koordinat GPS diperbarui${acc != null ? ` (±${acc} m)` : ""}`);
    }).catch(err => {
      setGpsLoading(false);
      if (err?.code === 1) toast.error("Akses lokasi ditolak. Izinkan di pengaturan browser.");
      else toast.error("Gagal mendapatkan lokasi GPS");
    });
  }, []);

  // Upload foto MASSAL — banyak foto, tiap foto lewat kompresi klien. Disimpan
  // di updates.batch_photos (array data-URL); backend distribusi ke tiap aset
  // menghormati batas 6 foto/aset.
  const handlePhotoUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const existing = (updates.batch_photos || []).length;
    const room = MAX_BATCH_PHOTOS - existing;
    if (room <= 0) { toast.error(`Maksimal ${MAX_BATCH_PHOTOS} foto`); e.target.value = ""; return; }
    const picked = files.slice(0, room);
    if (files.length > room) toast.warning(`Hanya ${room} foto ditambahkan (maks ${MAX_BATCH_PHOTOS}).`);
    const toastId = toast.loading("Mengompresi foto...");
    try {
      const compressedList = [];
      for (const file of picked) {
        if (file.size > 15 * 1024 * 1024) { toast.error(`${file.name || "Foto"} terlalu besar (maks 15MB)`); continue; }
        if (!file.type.startsWith('image/')) { toast.error("File harus berupa gambar"); continue; }
        compressedList.push(await compressImageFile(file));
      }
      if (compressedList.length) {
        setUpdates(prev => ({ ...prev, batch_photos: [...(prev.batch_photos || []), ...compressedList].slice(0, MAX_BATCH_PHOTOS) }));
        setClearPhotos(false);
      }
      toast.dismiss(toastId);
    } catch (err) {
      toast.dismiss(toastId);
      toast.error(`Gagal memproses foto: ${err.message || err}`);
    }
    e.target.value = "";
  };

  const removePhoto = (idx) => {
    setUpdates(prev => {
      const arr = (prev.batch_photos || []).filter((_, i) => i !== idx);
      const next = { ...prev };
      if (arr.length) next.batch_photos = arr; else delete next.batch_photos;
      return next;
    });
  };

  // Tambah item kelengkapan dokumen BARU (nama kustom) — langsung AKTIF supaya
  // ikut diterapkan ke semua aset terpilih. Dedupe nama (case-insensitive)
  // terhadap item yang sudah ada (bawaan + existing + kustom sebelumnya).
  const addCustomDoc = useCallback(() => {
    const name = customDoc.trim();
    if (!name) return;
    if (docItems.some(d => (d.name || "").toLowerCase() === name.toLowerCase())) {
      toast.error("Dokumen sudah ada di daftar");
      return;
    }
    setDocItems(prev => [...prev, { name, _active: true, checked: true, photos: [], documents: [] }]);
    setCustomDoc("");
  }, [customDoc, docItems]);

  // Doc checklist toggle + file upload
  const toggleDocItem = (idx) => {
    setDocItems(prev => {
      const next = [...prev];
      next[idx] = { ...next[idx], _active: !next[idx]._active, checked: !next[idx]._active, photos: !next[idx]._active ? next[idx].photos : [], documents: !next[idx]._active ? next[idx].documents : [] };
      return next;
    });
  };

  const handleDocFileUpload = async (idx, e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    for (const file of files) {
      if (file.size > 25 * 1024 * 1024) { toast.error(`${file.name} terlalu besar (maks 25MB)`); continue; }
      try {
        if (file.type === 'application/pdf') {
          // PDFs: compress via backend (iLoveAPI → WhipDoc fallback)
          const tId = toast.loading(`Mengompres ${file.name}...`);
          const { dataUrl, originalBytes, compressedBytes, method, savingsPercent, error } =
            await compressPdfFile(file);
          if (compressedBytes > 8 * 1024 * 1024) { toast.error(`${file.name}: PDF setelah kompresi melebihi 8 MB`, { id: tId }); continue; }
          if (error) {
            toast.warning(`${file.name}: kompresi gagal, file asli digunakan`, { id: tId });
          } else if (savingsPercent > 0) {
            toast.success(
              `${file.name}: ${(originalBytes/1024/1024).toFixed(1)}MB → ${(compressedBytes/1024/1024).toFixed(1)}MB (-${savingsPercent}% via ${method})`,
              { id: tId }
            );
          } else {
            toast.success(`${file.name} berhasil diupload`, { id: tId });
          }
          setDocItems(prev => {
            const next = [...prev];
            if ((next[idx].documents || []).length >= 1) { toast.error("Maks 1 PDF per item"); return prev; }
            next[idx] = { ...next[idx], documents: [...(next[idx].documents || []), { name: file.name, data: dataUrl }] };
            return next;
          });
        } else if (file.type.startsWith('image/')) {
          // Images: compress client-side first
          const compressed = await compressImageFile(file);
          setDocItems(prev => {
            const next = [...prev];
            if ((next[idx].photos || []).length >= 3) { toast.error("Maks 3 foto per item"); return prev; }
            next[idx] = { ...next[idx], photos: [...(next[idx].photos || []), compressed] };
            return next;
          });
          toast.success(`${file.name} berhasil diupload`);
        }
      } catch (err) {
        toast.error(`Gagal memproses ${file.name}: ${err.message || err}`);
      }
    }
    e.target.value = "";
  };

  const removeDocFile = (idx, type, fileIdx) => {
    setDocItems(prev => {
      const next = [...prev];
      if (type === 'photo') next[idx] = { ...next[idx], photos: (next[idx].photos || []).filter((_, i) => i !== fileIdx) };
      else next[idx] = { ...next[idx], documents: (next[idx].documents || []).filter((_, i) => i !== fileIdx) };
      return next;
    });
  };

  const perubahan = { ...updates };
  delete perubahan.category_id;
  if (nonKontrak) {
    perubahan.nomor_kontrak = "__clear__";
    delete perubahan.cara_bayar_kontrak;
  }
  const clearFieldCount = Object.values(perubahan).filter(v => v === "__clear__").length;
  const setFieldCount = Object.keys(perubahan).length - clearFieldCount;

  const handleApply = async () => {
    if (markerBusy || rambuBusy || updating || applyingRef.current) return;
    // Snapshot ID aset terpilih SEKARANG (sinkron, sebelum dialog konfirmasi /
    // render ulang) agar simpan massal tetap jalan walau pengguna langsung
    // menekan "Kosongkan" seleksi sesudah menekan Terapkan.
    const targetIds = selectedAssets instanceof Set
      ? Array.from(selectedAssets) : [...(selectedAssets || [])];
    const finalUpdates = { ...perubahan };
    if (updates.category_id) finalUpdates.category_id = updates.category_id;
    // `__unit_id` hanya penanda pilihan di layar — yang dikirim adalah lima
    // kolom eselon yang sudah diturunkan darinya. Membiarkannya ikut terkirim
    // menambahkan field yang bukan milik registry aset ke muatan tulis.
    delete finalUpdates.__unit_id;

    // Add active doc checklist items with their files
    const activeItems = docItems.filter(d => d._active);
    if (activeItems.length > 0) {
      finalUpdates.document_checklist_items = activeItems.map(d => ({
        name: d.name, checked: d.checked,
        photos: d.photos || [], documents: d.documents || [],
      }));
    }

    // Add clear flags
    if (clearPhotos) finalUpdates.clear_photos = true;
    if (clearDocChecklist) finalUpdates.clear_document_checklist = true;

    // Count how many fields are being changed
    const totalChanges = clearFieldCount + setFieldCount + activeItems.length + (clearPhotos ? 1 : 0) + (clearDocChecklist ? 1 : 0);

    if (totalChanges === 0) {
      toast.error("Tidak ada perubahan yang dipilih");
      return;
    }

    applyingRef.current = true;
    setPreparing(true);
    try {
    const plan = onPrepare ? await onPrepare(finalUpdates, targetIds, { ...draftVersionsRef.current }) : null;

    // Confirmation for destructive clear actions
    const clearActions = [];
    if (clearPhotos) clearActions.push("semua foto");
    if (clearDocChecklist) clearActions.push("semua dokumen kelengkapan");
    if (nonKontrak) clearActions.push("nomor kontrak");
    const clearLain = clearFieldCount - Number(nonKontrak);
    if (clearLain > 0) clearActions.push(`${clearLain} field data`);

    if (clearActions.length > 0 || plan) {
      const ok = await confirm({
        title: clearActions.length ? "Kosongkan Data Massal" : "Terapkan Ubah Massal",
        description: `${plan ? `${targetIds.length} aset telah diperiksa sebelum konfirmasi. ` : ""}${clearActions.length ? `Anda akan mengosongkan ${clearActions.join(", ")}. ` : ""}Perubahan memakai versi saat draf disiapkan; aset yang sudah berubah akan dilaporkan sebagai konflik. Lanjutkan?`,
        confirmLabel: clearActions.length ? "Ya, Kosongkan" : "Ya, Terapkan",
        variant: clearActions.length ? "danger" : "default",
      });
      if (!ok) return;
    }

    if (plan) await onApply(finalUpdates, targetIds, plan);
    else await onApply(finalUpdates, targetIds);
    } catch (error) {
      const detail = error?.response?.data?.detail;
      toast.error((typeof detail === "string" ? detail : detail?.message) || error?.message || "Persiapan ubah massal gagal");
    } finally { applyingRef.current = false; setPreparing(false); }
  };

  const activeDocCount = docItems.filter(d => d._active).length;
  const clearCount = clearFieldCount + (clearPhotos ? 1 : 0) + (clearDocChecklist ? 1 : 0);
  const setCount = setFieldCount + activeDocCount;
  const hasUpdates = setCount > 0 || clearCount > 0;

  return (
    // Panel menyambung ke toolbar seleksi; aksi panel dan seleksi terpisah.
    <div className={`batch-edit-panel bg-muted/40 border border-blue-200 dark:border-blue-800 p-2.5 sm:p-3 print:hidden ${attached ? "rounded-b-lg border-t-0" : "rounded-lg"}`} data-testid="batch-edit-panel" data-asset-density="compact">
      {confirmDialog}
      <div className="flex flex-wrap items-start justify-between gap-2 mb-2">
        {!attached && (
          <div className="flex items-center gap-2">
            <CheckSquare className="w-4 h-4 text-blue-600" />
            <span className="text-[13px] font-medium text-blue-800 dark:text-blue-300">
              {selectedCount} aset dipilih — Ubah Massal
            </span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setShowMore(!showMore)} aria-expanded={showMore} aria-controls="batch-additional-fields" className="flex items-center gap-2 min-h-9 rounded-md border border-input bg-card px-3 text-xs font-medium text-foreground hover:bg-accent" data-testid="batch-toggle-more">
            {showMore ? <ChevronUp className="w-4 h-4" /> : <Plus className="w-4 h-4" />}{showMore ? "Sembunyikan kolom tambahan" : "Kolom tambahan"}
          </button>
          {!attached && <Button type="button" variant="outline" className="h-9 text-xs" onClick={onClose}><ChevronUp className="w-4 h-4" />Sembunyikan panel</Button>}
        </div>
      </div>
      <p className="text-[11px] leading-snug text-muted-foreground mb-2">Isi hanya kolom yang ingin diubah pada {selectedCount} aset. Kolom kosong atau “Tidak diubah” mempertahankan data lama. Tombol penghapus menandai data untuk dikosongkan saat diterapkan.</p>

      {/* ── Klasifikasi & Lokasi (selalu tampil) ── */}
      <Section icon={Tag} title="Klasifikasi & Lokasi" first>
        <div className="batch-field-grid grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
          {/* Kategori - with search */}
          <div className="space-y-0.5">
            <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Tag className="w-2.5 h-2.5" />Kategori</label>
            <BatchCategorySelect categories={categories} value={updates.category} categoryId={updates.category_id}
              onChange={(category, id) => setUpdates(prev => {
                const next = { ...prev };
                delete next.category_id;
                if (category === "__none__") delete next.category;
                else next.category = category;
                if (id) next.category_id = id;
                return next;
              })} />
          </div>

          {/* Lokasi */}
          <div className="space-y-0.5">
            <label className="text-[10px] text-muted-foreground flex items-center gap-1"><MapPin className="w-2.5 h-2.5" />Lokasi</label>
            <ClearableInput placeholder="—" value={updates.location === "__clear__" ? "" : updates.location} isClear={updates.location === "__clear__"} onChange={e => setField("location", e.target.value)} onClear={() => toggleClearField("location")} />
          </div>

          {/* Unit organisasi — SATU pilihan mengisi Eselon I–V sekaligus.
              Tingkat yang tak terpakai oleh unit terpilih ikut DIKOSONGKAN
              ("__clear__"); tanpa itu sisa unit sebelumnya tertinggal pada
              aset yang dipindahkan ke cabang lebih dangkal, dan terbaca
              sebagai unit yang tak pernah ada di sana. */}
          {unitPilihan.length > 0 ? (
            <div className="space-y-0.5 sm:col-span-2 xl:col-span-3">
              <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Building2 className="w-2.5 h-2.5" />Unit Organisasi</label>
              {/* Pemilih yang SAMA dengan form aset. Sebelumnya `<select>`
                  bawaan dengan jorokan spasi — yang tak terlihat pada pemilih
                  Android — dan akhiran "(E1)" yang tersangkut di ujung nama
                  panjang. Dua pemilih berbeda untuk satu pilihan yang sama
                  membuat orang belajar dua kali. */}
              <PemilihUnitOrganisasi
                testId="batch-unit" pilihan={unitPilihan} pohon={unitPohon}
                nilai={updates.__unit_id || ""}
                teksBelumDipilih="— jangan ubah unit organisasi —"
                teksKosongkan="— Jangan ubah unit organisasi —"
                keterangan="Memilih satu unit mengisi Eselon I–V SELURUH aset terpilih sekaligus."
                onPilih={(id) => {
                  const ubah = perubahanEselonMassal(id, unitPohon);
                  setUpdates((prev) => {
                    const next = { ...prev };
                    // Membatalkan pilihan harus MENGHAPUS penandanya, bukan
                    // mengosongkannya: `__unit_id: ""` tetap terhitung sebagai
                    // perubahan, sehingga "Terapkan ke N aset" menyala padahal
                    // tak ada satu pun field yang berubah — dan menekannya
                    // menaikkan versi serta mencatat audit N aset tanpa sebab.
                    if (id) next.__unit_id = id; else delete next.__unit_id;
                    for (let n = 1; n <= 5; n += 1) {
                      const k = `eselon${n}`;
                      if (id) next[k] = ubah[k]; else delete next[k];
                    }
                    return next;
                  });
                }} />
            </div>
          ) : (
            <>
              {/* Jalur WARISAN — tingkat DAN kolom tujuannya mengikuti puncak
                  satker, bukan dipatok Eselon I/II. */}
              <div className="space-y-0.5">
                <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Building2 className="w-2.5 h-2.5" />{labelLevel(lvRingkas1)}</label>
                <ClearableSelect value={updates[fRingkas1] || "__none__"} onValueChange={v => { setField(fRingkas1, v); if ((v === "__clear__" || v === "__none__") && fRingkas2) setField(fRingkas2, undefined); }}>
                  {eselon1List.map(e => <SelectItem key={e.nama} value={e.nama}>{e.nama}</SelectItem>)}
                </ClearableSelect>
              </div>

              {fRingkas2 && (
              <div className="space-y-0.5">
                <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Building2 className="w-2.5 h-2.5" />{labelLevel(lvRingkas2)}</label>
                <ClearableSelect value={updates[fRingkas2] || "__none__"} onValueChange={v => setField(fRingkas2, v)} disabled={!selectedEselon1 || selectedEselon1 === "__clear__" || eselon2List.length === 0} placeholder={selectedEselon1 && selectedEselon1 !== "__clear__" ? "—" : `Pilih ${labelLevel(lvRingkas1)} dulu`}>
                  {eselon2List.map(e2 => <SelectItem key={e2} value={e2}>{e2}</SelectItem>)}
                </ClearableSelect>
              </div>
              )}
            </>
          )}
        </div>
      </Section>

      {/* ── Kondisi & Status (selalu tampil) ── */}
      <Section icon={ClipboardList} title="Kondisi & Status">
        <div className="batch-field-grid grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
          {/* Kondisi */}
          <div className="space-y-0.5">
            <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Wrench className="w-2.5 h-2.5" />Kondisi</label>
            <ClearableSelect value={updates.condition || "__none__"} onValueChange={v => setField("condition", v)}>
              {CONDITIONS.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
            </ClearableSelect>
          </div>

          {/* Status Inventaris */}
          <div className="space-y-0.5">
            <label className="text-[10px] text-muted-foreground flex items-center gap-1"><ClipboardList className="w-2.5 h-2.5" />Status Inventaris</label>
            <ClearableSelect value={updates.inventory_status || "__none__"} onValueChange={v => setField("inventory_status", v)}>
              {INVENTORY_STATUSES.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
            </ClearableSelect>
          </div>

          {/* Status Aset */}
          <div className="space-y-0.5">
            <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Power className="w-2.5 h-2.5" />Status Aset</label>
            <ClearableSelect value={updates.status || "__none__"} onValueChange={v => setField("status", v)}>
              {ASSET_STATUSES.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
            </ClearableSelect>
          </div>

          {/* Stiker Status */}
          <div className="space-y-0.5">
            <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Sticker className="w-2.5 h-2.5" />Status Stiker</label>
            <ClearableSelect value={updates.stiker_status || "__none__"} onValueChange={v => setField("stiker_status", v)}>
              {STIKER_STATUSES.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
            </ClearableSelect>
          </div>

          {/* Stiker Ukuran */}
          <div className="space-y-0.5">
            <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Sticker className="w-2.5 h-2.5" />Ukuran Stiker</label>
            <ClearableSelect value={updates.stiker_ukuran || "__none__"} onValueChange={v => setField("stiker_ukuran", v)}>
              {UKURAN_STIKER.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
            </ClearableSelect>
          </div>
        </div>
      </Section>

      <Section icon={MarkerDesignIcon} title="Desain marker pin">
        <label className="block space-y-1 text-xs">Pengaturan pin
          <select className="w-full rounded-md border border-input bg-background p-2 text-sm" data-testid="batch-marker-enable"
            disabled={updating} value={updates.marker_pin && updates.marker_pin !== "__clear__" ? "template" : updates.marker_pin || "__none__"}
            onChange={e => setField("marker_pin", e.target.value === "template" ? JSON.stringify(PIN_BAWAAN) : e.target.value)}>
            <option value="__none__">Tidak diubah</option>
            <option value="__clear__">Kosongkan</option>
            <option value="template">Atur desain pin</option>
          </select>
        </label>
        {updates.marker_pin && updates.marker_pin !== "__clear__" && <MarkerPinEditor value={updates.marker_pin}
          onChange={v => setField("marker_pin", v || "__clear__")} onBusyChange={setMarkerBusy} disabled={updating} />}
      </Section>

      <Section icon={MapPin} title="Rambu Tidak Bersuar">
        <label className="block space-y-1 text-xs">Pengaturan marker foto
          <select className="w-full rounded-md border border-input bg-background p-2 text-sm" data-testid="batch-rambu-style" disabled={updating}
            value={!updates.rambu_style || ["rambu", "standar", "__clear__"].includes(updates.rambu_style) ? updates.rambu_style || "__none__" : "template"}
            onChange={e => setField("rambu_style", e.target.value === "template" ? enkodeRambu(RAMBU_BAWAAN) : e.target.value)}>
            <option value="__none__">Tidak diubah</option>
            <option value="__clear__">Kosongkan</option>
            <option value="standar">Pakai foto sampul standar</option>
            <option value="rambu">Pakai tampilan khusus rambu</option>
            <option value="template">Terapkan desain rambu lengkap</option>
          </select>
        </label>
        {updates.rambu_style === "__clear__" && <p className="pt-1 text-xs text-destructive">Desain rambu akan dihapus. Pin biasa dan foto aset tetap tersimpan.</p>}
        {updates.rambu_style && !["rambu", "standar", "__clear__"].includes(updates.rambu_style) && <>
          <p className="py-1 text-xs text-muted-foreground">Desain ini menggantikan susunan tiang, daun, dan papan pada rambu terpilih.</p>
          <MarkerRambuEditor template value={updates.rambu_style} onChange={v => setField("rambu_style", v)}
            onBusyChange={setRambuBusy} disabled={updating} scopeKey="massal" />
        </>}
      </Section>

      {/* Extended Fields */}
      <div id="batch-additional-fields" hidden={!showMore}>
      {showMore && (
        <>
          {/* ── Administrasi Perolehan ── */}
          <Section icon={Receipt} title="Administrasi Perolehan">
          <div className="batch-field-grid grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
            <div className="space-y-0.5">
              <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Receipt className="w-2.5 h-2.5" />Nomor SPM</label>
              <ClearableInput placeholder="—" value={updates.nomor_spm === "__clear__" ? "" : updates.nomor_spm} isClear={updates.nomor_spm === "__clear__"} onChange={e => setField("nomor_spm", e.target.value)} onClear={() => toggleClearField("nomor_spm")} />
            </div>
            <div className="space-y-0.5">
              <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Truck className="w-2.5 h-2.5" />Perolehan Dari</label>
              <ClearableInput placeholder="—" value={updates.perolehan_dari_nama === "__clear__" ? "" : updates.perolehan_dari_nama} isClear={updates.perolehan_dari_nama === "__clear__"} onChange={e => setField("perolehan_dari_nama", e.target.value)} onClear={() => toggleClearField("perolehan_dari_nama")} />
            </div>
            <div className="space-y-0.5">
              <label className="text-[10px] text-muted-foreground flex items-center gap-1"><FileCheck className="w-2.5 h-2.5" />Bukti Perolehan (BAST)</label>
              <ClearableInput placeholder="—" value={updates.nomor_bukti_perolehan === "__clear__" ? "" : updates.nomor_bukti_perolehan} isClear={updates.nomor_bukti_perolehan === "__clear__"} onChange={e => setField("nomor_bukti_perolehan", e.target.value)} onClear={() => toggleClearField("nomor_bukti_perolehan")} />
            </div>
            <div className="space-y-0.5">
              <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Package className="w-2.5 h-2.5" />Supplier</label>
              <ClearableInput placeholder="—" value={updates.supplier === "__clear__" ? "" : updates.supplier} isClear={updates.supplier === "__clear__"} onChange={e => setField("supplier", e.target.value)} onClear={() => toggleClearField("supplier")} />
            </div>
            <div className="space-y-0.5">
              <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Calendar className="w-2.5 h-2.5" />Tanggal Beli</label>
              <ClearableInput type="date" value={updates.purchase_date === "__clear__" ? "" : updates.purchase_date} isClear={updates.purchase_date === "__clear__"} onChange={e => setField("purchase_date", e.target.value)} onClear={() => toggleClearField("purchase_date")} />
            </div>
            <div className="space-y-0.5">
              <label className="text-[10px] text-muted-foreground flex items-center gap-1"><DollarSign className="w-2.5 h-2.5" />Harga (Rp)</label>
              <ClearableInput type="number" placeholder="—" value={updates.purchase_price === "__clear__" ? "" : updates.purchase_price} isClear={updates.purchase_price === "__clear__"} onChange={e => setField("purchase_price", e.target.value)} onClear={() => toggleClearField("purchase_price")} />
            </div>
            <div className="space-y-0.5">
              <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Calendar className="w-2.5 h-2.5" />Garansi Hingga</label>
              <ClearableInput type="date" value={updates.garansi_hingga === "__clear__" ? "" : updates.garansi_hingga} isClear={updates.garansi_hingga === "__clear__"} onChange={e => setField("garansi_hingga", e.target.value)} onClear={() => toggleClearField("garansi_hingga")} />
            </div>
            <div className="space-y-0.5">
              <label className="text-[10px] text-muted-foreground flex items-center gap-1"><FileCheck className="w-2.5 h-2.5" />Jenis Garansi</label>
              <ClearableInput list="batch-garansi-jenis-opsi" placeholder="mis. Pabrikan" value={updates.garansi_jenis === "__clear__" ? "" : updates.garansi_jenis} isClear={updates.garansi_jenis === "__clear__"} onChange={e => setField("garansi_jenis", e.target.value)} onClear={() => toggleClearField("garansi_jenis")} />
              <datalist id="batch-garansi-jenis-opsi">
                {["Pabrikan", "Distributor", "Toko", "Purna Jual", "Lainnya"].map(j => <option key={j} value={j} />)}
              </datalist>
            </div>
          </div>
          <div className="mt-2 grid grid-cols-1 gap-2 rounded-md border border-border bg-muted/30 p-2 sm:grid-cols-2">
            <div className="min-w-0 space-y-0.5">
              <label htmlFor={`${pengadaanId}-jenis`} className="text-[10px] text-muted-foreground flex items-center gap-1"><FileText className="w-2.5 h-2.5" />Jenis Dokumen Pengadaan</label>
              <ClearableSelect triggerId={`${pengadaanId}-jenis`} value={updates.jenis_dokumen_pengadaan} onValueChange={v => setField("jenis_dokumen_pengadaan", v)}>
                {jenisDokumen.map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}
              </ClearableSelect>
            </div>
            <div className="min-w-0 space-y-0.5">
              <label htmlFor={`${pengadaanId}-bayar`} className="text-[10px] text-muted-foreground flex items-center gap-1"><FileCheck className="w-2.5 h-2.5" />Cara Bayar Kontrak</label>
              <ClearableSelect triggerId={`${pengadaanId}-bayar`} disabled={nonKontrak} value={nonKontrak ? "__none__" : updates.cara_bayar_kontrak} onValueChange={v => setField("cara_bayar_kontrak", v)}>
                <SelectItem value="Sekaligus">Sekaligus</SelectItem>
                <SelectItem value="Bertahap (Termin)">Bertahap (Termin)</SelectItem>
              </ClearableSelect>
            </div>
            <div className="min-w-0 space-y-0.5 sm:col-span-2">
              <label htmlFor={`${pengadaanId}-nomor`} className="text-[10px] text-muted-foreground flex items-center gap-1"><FileCheck className="w-2.5 h-2.5" />Nomor Kontrak</label>
              {nonKontrak ? (
                <Input id={`${pengadaanId}-nomor`} className="h-9 text-[13px]" disabled placeholder="Akan dikosongkan pada aset terpilih" />
              ) : (
                <ClearableInput id={`${pengadaanId}-nomor`} placeholder="—" value={updates.nomor_kontrak === "__clear__" ? "" : updates.nomor_kontrak} isClear={updates.nomor_kontrak === "__clear__"} onChange={e => setField("nomor_kontrak", e.target.value)} onClear={() => toggleClearField("nomor_kontrak")} />
              )}
            </div>
          </div>
          </Section>

          {/* ── Identitas & Catatan ── */}
          <Section icon={Package} title="Identitas & Catatan">
          <div className="batch-field-grid grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
            <div className="space-y-0.5 sm:col-span-2 xl:col-span-3">
              <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Package className="w-2.5 h-2.5" />Nama Aset</label>
              <ClearableInput placeholder="—" value={updates.asset_name === "__clear__" ? "" : updates.asset_name} isClear={updates.asset_name === "__clear__"} onChange={e => setField("asset_name", e.target.value)} onClear={() => toggleClearField("asset_name")} />
            </div>
            <div className="space-y-0.5">
              <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Tag className="w-2.5 h-2.5" />Brand</label>
              <ClearableInput placeholder="—" value={updates.brand === "__clear__" ? "" : updates.brand} isClear={updates.brand === "__clear__"} onChange={e => setField("brand", e.target.value)} onClear={() => toggleClearField("brand")} />
            </div>
            <div className="space-y-0.5">
              <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Tag className="w-2.5 h-2.5" />Model</label>
              <ClearableInput placeholder="—" value={updates.model === "__clear__" ? "" : updates.model} isClear={updates.model === "__clear__"} onChange={e => setField("model", e.target.value)} onClear={() => toggleClearField("model")} />
            </div>

            {/* Catatan */}
            <div className="space-y-0.5 sm:col-span-2 xl:col-span-3">
              <label className="text-[10px] text-muted-foreground flex items-center gap-1"><StickyNote className="w-2.5 h-2.5" />Catatan</label>
              <ClearableInput placeholder="—" value={updates.notes === "__clear__" ? "" : updates.notes} isClear={updates.notes === "__clear__"} onChange={e => setField("notes", e.target.value)} onClear={() => toggleClearField("notes")} />
            </div>
          </div>
          </Section>

          {/* ── Pengguna / Penanggung Jawab — struktur sama seperti form edit ── */}
          <Section icon={UserRound} title="Pengguna / Penanggung Jawab">
            <div>
              <div className="batch-field-grid grid grid-cols-1 sm:grid-cols-2 gap-2">
                {/* Melekat ke */}
                <div className="space-y-0.5 sm:col-span-2">
                  <label className="block text-[10px] text-muted-foreground">Melekat ke</label>
                  <div className="grid grid-cols-3 gap-1">
                    {PENGGUNA_MELEKAT_OPTIONS.map(o => (
                      <button key={o} type="button" onClick={() => setPenggunaMelekat(o)}
                        aria-pressed={updates.pengguna_melekat_ke === o} className={`min-h-9 rounded-md border text-xs font-medium leading-tight px-2 transition-colors ${updates.pengguna_melekat_ke === o ? 'bg-teal-700 border-teal-700 text-white' : 'bg-background border-border text-foreground/80 hover:bg-accent'}`}>
                        {o}
                      </button>
                    ))}
                  </div>
                </div>
                {/* Nama pengguna — di HP tampil SETELAH Jenis Operasional/Jabatan
                    (order-2); di desktop kembali ke urutan sumber (grid 2 kolom). */}
                <div className="space-y-0.5 order-2 sm:order-none">
                  <label className="text-[10px] text-muted-foreground flex items-center gap-1">
                    {PENGGUNA_NAME_LABELS[updates.pengguna_melekat_ke] || "Nama Pengguna"}
                    <IkonKelompok nomor={updates.pengguna_nip === "__clear__" ? "" : updates.pengguna_nip} ukuran={12} />
                  </label>
                  {/* items-stretch: tombol Pilih setinggi isiannya di semua lebar layar */}
                  <div className="flex items-stretch gap-1">
                    <div className="flex-1 min-w-0">
                      <ClearableInput placeholder="—" value={updates.user === "__clear__" ? "" : updates.user} isClear={updates.user === "__clear__"} onChange={e => setField("user", e.target.value)} onClear={() => toggleClearField("user")} />
                    </div>
                    {/* Pemilih SEMUA kelompok: pegawai internal (Master Pegawai)
                        + instansi eksternal + pihak ketiga. Dulu hanya ada tombol
                        "Orang luar", jadi pegawai satker sendiri harus diketik. */}
                    <TombolPilihPengguna testId="batch-pengguna-pilih"
                      terpilihNip={updates.pengguna_nip === "__clear__" ? "" : updates.pengguna_nip}
                      onPilih={(o) => {
                        setField("user", o.nama || "");
                        setField("pengguna_nip", o.nip || "");
                        // Jabatan hanya ikut bila aset memang melekat ke Jabatan —
                        // ubah massal menimpa SEMUA aset terpilih.
                        if (updates.pengguna_melekat_ke === "Jabatan" && (o.jabatan || "").trim()) {
                          setField("pengguna_jabatan", o.jabatan.trim());
                        }
                      }} />
                  </div>
                </div>
                {/* NIP/NIK pegawai pengguna */}
                <div className="space-y-0.5 order-2 sm:order-none">
                  <label className="block text-[10px] text-muted-foreground">NIP/NIK Pegawai</label>
                  <ClearableInput placeholder="—" value={updates.pengguna_nip === "__clear__" ? "" : updates.pengguna_nip} isClear={updates.pengguna_nip === "__clear__"} onChange={e => setField("pengguna_nip", e.target.value)} onClear={() => toggleClearField("pengguna_nip")} />
                </div>
                {/* Nama Jabatan (bila melekat ke Jabatan) — di HP di atas Nama */}
                {updates.pengguna_melekat_ke === "Jabatan" && (
                  <div className="space-y-0.5 order-1 sm:order-none">
                    <label className="block text-[10px] text-muted-foreground">Nama Jabatan</label>
                    <ClearableInput placeholder="Contoh: Kepala Subbagian Umum" value={updates.pengguna_jabatan === "__clear__" ? "" : updates.pengguna_jabatan} isClear={updates.pengguna_jabatan === "__clear__"} onChange={e => setField("pengguna_jabatan", e.target.value)} onClear={() => toggleClearField("pengguna_jabatan")} />
                  </div>
                )}
                {/* Jenis Operasional (bila melekat ke Operasional) — di HP di atas Nama */}
                {updates.pengguna_melekat_ke === "Operasional" && (
                  <div className="space-y-0.5 order-1 sm:order-none">
                    <label className="block text-[10px] text-muted-foreground">Jenis Operasional</label>
                    <div className="grid grid-cols-2 gap-1">
                      {OPERASIONAL_JENIS_OPTIONS.map(o => (
                        <button key={o} type="button" onClick={() => setOperasionalJenis(o)}
                          aria-pressed={updates.operasional_jenis === o} className={`min-h-9 rounded-md border text-xs font-medium leading-tight px-2 transition-colors ${updates.operasional_jenis === o ? 'bg-teal-700 border-teal-700 text-white' : 'bg-background border-border text-foreground/80 hover:bg-muted'}`}>
                          {o}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {/* Nomor BAST — selalu paling bawah di blok pengguna */}
                <div className="space-y-0.5 order-3 sm:order-none">
                  <label className="text-[10px] text-muted-foreground flex items-center gap-1"><FileCheck className="w-2.5 h-2.5" />Nomor BAST</label>
                  <ClearableInput placeholder="—" value={updates.nomor_bast === "__clear__" ? "" : updates.nomor_bast} isClear={updates.nomor_bast === "__clear__"} onChange={e => setField("nomor_bast", e.target.value)} onClear={() => toggleClearField("nomor_bast")} />
                </div>
              </div>
            </div>
          </Section>

          {/* ── Koordinat GPS ── */}
          <Section icon={Navigation} title="Koordinat GPS">
            <div className="batch-field-grid grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
              <div className="space-y-0.5">
                <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Navigation className="w-2.5 h-2.5" />Latitude</label>
                <ClearableInput placeholder="—" value={updates.koordinat_latitude === "__clear__" ? "" : updates.koordinat_latitude} isClear={updates.koordinat_latitude === "__clear__"} onChange={e => setField("koordinat_latitude", e.target.value)} onClear={() => toggleClearField("koordinat_latitude")} />
              </div>
              <div className="space-y-0.5">
                <label className="text-[10px] text-muted-foreground flex items-center gap-1"><Navigation className="w-2.5 h-2.5" />Longitude</label>
                <ClearableInput placeholder="—" value={updates.koordinat_longitude === "__clear__" ? "" : updates.koordinat_longitude} isClear={updates.koordinat_longitude === "__clear__"} onChange={e => setField("koordinat_longitude", e.target.value)} onClear={() => toggleClearField("koordinat_longitude")} />
              </div>
              <div className="space-y-0.5">
                <label className="block text-[10px] text-muted-foreground">Ambil Otomatis</label>
                <button
                  type="button"
                  onClick={fetchGPS}
                  disabled={gpsLoading}
                  className="w-full h-9 px-2 flex items-center justify-center gap-1 text-[11px] font-medium bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 rounded-md border border-emerald-300 dark:border-emerald-700 hover:bg-emerald-200 dark:hover:bg-emerald-900/50 transition-colors"
                  data-testid="batch-gps-btn"
                  title="Ambil lokasi GPS saat ini"
                >
                  {gpsLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : <LocateFixed className="w-3 h-3" />}
                  Ambil GPS
                </button>
              </div>
            </div>
          </Section>

          {/* ── Foto ── */}
          <Section icon={Camera} title="Foto aset">
            {clearPhotos ? (
              <div className="flex items-center gap-2 p-2 bg-red-50 dark:bg-red-900/20 border border-red-300 dark:border-red-700 rounded-md">
                <Trash2 className="w-4 h-4 text-red-500 flex-shrink-0" />
                <span className="text-xs text-red-600 dark:text-red-400 flex-1">Semua foto akan dihapus dari {selectedCount} aset</span>
                <button type="button" onClick={() => setClearPhotos(false)} className="min-h-9 px-2 text-xs text-red-600 dark:text-red-400">Batalkan</button>
              </div>
            ) : (
              <div className="space-y-1.5">
                {(updates.batch_photos || []).length > 0 && (
                  <>
                    <div className="grid grid-cols-[repeat(3,minmax(0,64px))] sm:grid-cols-[repeat(6,minmax(0,64px))] gap-1.5">
                      {(updates.batch_photos || []).map((p, i) => (
                        <div key={i} className="min-w-0 rounded-lg overflow-hidden border bg-card">
                          <img src={p} alt={`Foto ${i + 1}`} className="w-full aspect-square object-cover" />
                          <button onClick={() => removePhoto(i)} title="Hapus foto ini" aria-label={`Hapus foto ${i + 1}`}
                            type="button" className="h-8 w-full flex items-center justify-center gap-1 text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20">
                            <Trash2 className="w-3.5 h-3.5" />Hapus
                          </button>
                        </div>
                      ))}
                    </div>
                    <span className="text-[10px] text-muted-foreground">{(updates.batch_photos || []).length} foto akan ditambahkan ke {selectedCount} aset (maks {MAX_BATCH_PHOTOS}/aset)</span>
                  </>
                )}
                {(updates.batch_photos || []).length < MAX_BATCH_PHOTOS && (
                  <div className="flex flex-wrap gap-2">
                    {/* Dua opsi sumber: KAMERA (jepret langsung) & GALERI (multi-pilih). */}
                    <label className="min-h-9 flex-1 flex items-center justify-center gap-1.5 text-xs text-blue-600 dark:text-blue-400 bg-blue-100/50 dark:bg-blue-900/30 hover:bg-blue-100 dark:hover:bg-blue-900/50 rounded-md p-2 cursor-pointer border border-dashed border-blue-300 dark:border-blue-700" data-testid="batch-photo-camera">
                      <Camera className="w-4 h-4" />Kamera
                      <input type="file" accept="image/*" capture="environment" className="hidden" onChange={handlePhotoUpload} />
                    </label>
                    <label className="min-h-9 flex-1 flex items-center justify-center gap-1.5 text-xs text-blue-600 dark:text-blue-400 bg-blue-100/50 dark:bg-blue-900/30 hover:bg-blue-100 dark:hover:bg-blue-900/50 rounded-md p-2 cursor-pointer border border-dashed border-blue-300 dark:border-blue-700" data-testid="batch-photo-upload">
                      <Images className="w-4 h-4" />Galeri
                      <input ref={photoInputRef} type="file" accept="image/*" multiple className="hidden" onChange={handlePhotoUpload} />
                    </label>
                    <button
                      onClick={() => setClearPhotos(true)}
                      className="flex items-center justify-center text-red-500 hover:text-red-700 bg-red-50 dark:bg-red-900/20 hover:bg-red-100 dark:hover:bg-red-900/40 rounded-md px-2.5 py-2 border border-dashed border-red-300 dark:border-red-700 transition-colors flex-shrink-0"
                      data-testid="batch-clear-photos-btn"
                      title="Hapus semua foto dari aset terpilih"
                      aria-label="Hapus semua foto"
                    >
                      <Trash2 className="w-3.5 h-3.5 mr-1" /><span className="text-xs">Hapus semua</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </Section>

          {/* ── Kelengkapan Dokumen & Peralatan ── */}
          <section className="mt-2 rounded-lg border border-border bg-card p-2.5 sm:p-3">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <h3 className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-foreground">
                <FileCheck className="w-4 h-4 shrink-0 text-teal-700 dark:text-teal-400" />Kelengkapan Dokumen & Peralatan
                {activeDocCount > 0 && <span className="text-[11px] bg-blue-200 dark:bg-blue-800/50 text-blue-700 dark:text-blue-300 px-1 rounded-full ml-1 normal-case">{activeDocCount} aktif</span>}
              </h3>
              {!clearDocChecklist && (
                <button
                  onClick={() => setClearDocChecklist(true)}
                  type="button" className="flex items-center gap-1.5 min-h-9 rounded-md px-2 text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
                  data-testid="batch-clear-docs-btn"
                >
                  <Trash2 className="w-4 h-4" />Hapus semua dokumen
                </button>
              )}
            </div>

            {clearDocChecklist ? (
              <div className="flex items-center gap-2 p-2 bg-red-50 dark:bg-red-900/20 border border-red-300 dark:border-red-700 rounded-md">
                <Trash2 className="w-4 h-4 text-red-500 flex-shrink-0" />
                <span className="text-xs text-red-600 dark:text-red-400 flex-1">Semua dokumen kelengkapan akan dihapus dari {selectedCount} aset</span>
                <button type="button" onClick={() => setClearDocChecklist(false)} className="min-h-9 px-2 text-xs text-red-600 dark:text-red-400">Batalkan</button>
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  {docItems.map((item, idx) => (
                    <div key={idx}
                      className={`rounded-md border transition-all ${item._active ? 'border-blue-400 dark:border-teal-700 bg-blue-50 dark:bg-blue-900/30' : 'border-border bg-card hover:bg-muted/50'}`}
                      data-testid={`batch-doc-item-${idx}`}
                    >
                      {/* Toggle row */}
                      <button type="button" aria-pressed={item._active} aria-label={`Ubah kelengkapan ${item.name}`} className="flex w-full min-h-9 items-center gap-2 p-2 text-left" onClick={() => toggleDocItem(idx)}>
                        <div className={`w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 ${item._active ? 'bg-blue-500 border-blue-500 text-white' : 'border-border'}`}>
                          {item._active && <Check className="w-2.5 h-2.5" />}
                        </div>
                        <span className={`text-[13px] flex-1 min-w-0 break-words ${item._active ? 'text-blue-800 dark:text-blue-300 font-medium' : 'text-muted-foreground'}`}>{item.name}</span>
                        {item._active && ((item.photos?.length || 0) + (item.documents?.length || 0) > 0) && (
                          <span className="text-[11px] bg-emerald-100 dark:bg-emerald-900/40 text-emerald-600 dark:text-emerald-400 px-1 rounded">{(item.photos?.length || 0) + (item.documents?.length || 0)} file</span>
                        )}
                      </button>

                      {/* Upload area when active */}
                      {item._active && (
                        <div className="px-2 pb-2 space-y-1.5">
                          <label className="flex min-h-9 items-center justify-center gap-2 text-xs text-blue-700 dark:text-blue-400 bg-blue-100/50 dark:bg-blue-900/20 hover:bg-blue-100 dark:hover:bg-blue-900/40 rounded-md px-2 py-2 cursor-pointer border border-dashed border-blue-300 dark:border-blue-700">
                            <FileUp className="w-4 h-4 shrink-0" />Tambah foto / PDF untuk semua aset
                            <input type="file" aria-label={`Tambah foto atau PDF massal ${item.name}`} accept="image/*,.pdf" multiple className="sr-only" onChange={e => handleDocFileUpload(idx, e)} />
                          </label>
                          <div className="text-[11px] text-muted-foreground">3 foto + 1 PDF · Foto 5 MB · PDF 8 MB · total lampiran 12 MB</div>

                          {/* Uploaded files preview */}
                          {((item.photos?.length || 0) + (item.documents?.length || 0) > 0) && (
                            <div className="space-y-1">
                              {(item.photos || []).map((photo, pi) => (
                                <div key={`p${pi}`} className="flex items-center gap-1.5 bg-card rounded p-1 border border-border">
                                  <img src={photo} alt="" className="w-8 h-8 object-cover rounded" />
                                  <span className="text-xs text-muted-foreground flex-1">Foto {pi + 1}</span>
                                  <button type="button" aria-label={`Hapus foto ${pi + 1} ${item.name}`} onClick={() => removeDocFile(idx, 'photo', pi)} className="flex items-center gap-1 min-h-9 px-2 text-xs text-red-600 dark:text-red-400"><Trash2 className="w-3.5 h-3.5" />Hapus</button>
                                </div>
                              ))}
                              {(item.documents || []).map((doc, di) => (
                                <div key={`d${di}`} className="flex items-center gap-1.5 bg-red-50 dark:bg-red-900/20 rounded p-1 border border-red-200 dark:border-red-700">
                                  <FileText className="w-4 h-4 text-red-600 dark:text-red-400 flex-shrink-0" />
                                  <span className="text-xs text-foreground min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{doc.name}</span>
                                  <button type="button" aria-label={`Hapus PDF ${doc.name}`} onClick={() => removeDocFile(idx, 'doc', di)} className="flex shrink-0 items-center gap-1 min-h-9 px-2 text-xs text-red-600 dark:text-red-400"><Trash2 className="w-3.5 h-3.5" />Hapus</button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                {/* Tambah dokumen kelengkapan BARU (nama kustom) → langsung
                    aktif & diterapkan massal ke semua aset terpilih. */}
                <div className="flex gap-2 mt-2">
                  <Input
                    placeholder="Tambah dokumen baru…"
                    value={customDoc}
                    onChange={e => setCustomDoc(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addCustomDoc(); } }}
                    className="h-9 text-[13px] min-w-0 flex-1"
                    data-testid="batch-doc-custom-input"
                  />
                  <button
                    type="button"
                    onClick={addCustomDoc}
                    disabled={!customDoc.trim()}
                    className="h-9 px-3 rounded-md border border-blue-300 dark:border-blue-700 bg-blue-100/50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 text-[11px] font-semibold flex items-center gap-1 flex-shrink-0 hover:bg-blue-100 dark:hover:bg-blue-900/50 transition-colors disabled:opacity-40 disabled:pointer-events-none"
                    data-testid="batch-doc-custom-add"
                  >
                    <Plus className="w-3 h-3" />Tambah
                  </button>
                </div>
                <p className="text-[11px] leading-snug text-muted-foreground mt-2">Aktifkan item atau tambah item baru. Foto dan PDF yang diunggah akan diterapkan ke semua aset terpilih.</p>
              </>
            )}
          </section>
        </>
      )}
      </div>

      {/* Action Buttons */}
      <div className="mt-3 border-t border-border pt-3 space-y-2">
        <p className="text-xs text-muted-foreground" role="status">
          {setCount > 0 && <span className="text-blue-700 dark:text-blue-400">{setCount} kolom/item diubah</span>}
          {setCount > 0 && clearCount > 0 && <span className="mx-1">·</span>}
          {clearCount > 0 && <span className="text-red-600 dark:text-red-400">{clearCount} dikosongkan</span>}
          {setCount === 0 && clearCount === 0 && "Belum ada perubahan"}
        </p>
        <div className="flex flex-wrap items-center gap-2">
        {/* Ditahan juga selama AKUISISI GPS berjalan (temuan audit G3): selama
            jendela itu updates.koordinat_* berisi nilai SEMENTARA dari onUpdate
            yang belum lolos gerbang ±8 m. Menerapkan saat itu menulis titik
            kasar ke BANYAK aset sekaligus — lalu gerbang selesai, koordinatnya
            dibuang dari form, dan muncul pesan "koordinat tidak disimpan" yang
            keliru: sudah terlanjur tersimpan. */}
        <Button onClick={handleApply} disabled={!hasUpdates || updating || preparing || gpsLoading || markerBusy || rambuBusy}
          title={gpsLoading ? "Menunggu GPS mengunci — koordinat sementara belum lolos gerbang akurasi ±8 m" : undefined}
          className="bg-teal-700 hover:bg-teal-800 text-white h-9 text-xs flex-1 sm:flex-none" data-testid="batch-apply-btn">
          {updating || preparing ? <Loader2 className="w-3 h-3 mr-1 animate-spin" /> : <CheckSquare className="w-3 h-3 mr-1" />}
          {gpsLoading ? "Menunggu GPS…" : `Terapkan ke ${selectedCount} aset`}
        </Button>
        <Button type="button" variant="outline" className="h-9 text-xs" onClick={onClose}><ChevronUp className="w-4 h-4" />Sembunyikan</Button>
        </div>
        <p className="text-[11px] text-muted-foreground">Sembunyikan panel tetap mempertahankan seleksi. Gunakan “Hapus seleksi” untuk mengakhiri pilihan aset.</p>
      </div>
    </div>
  );
});

export default BatchEditPanel;
