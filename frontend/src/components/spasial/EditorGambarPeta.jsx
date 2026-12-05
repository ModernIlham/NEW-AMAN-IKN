// Editor GAMBAR kondisi eksisting: titik, garis, area + gaya & label.
// Dimuat LAZY dari dialog Lapisan Eksisting (Leaflet + geoman berat).
//
// Citra eksisting yang aktif selalu tampil di bawah sebagai alas jiplak, jadi
// jalan atau bangunan baru bisa digambar persis di atas fotonya.
import React, { useCallback, useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "@geoman-io/leaflet-geoman-free";
import "@geoman-io/leaflet-geoman-free/dist/leaflet-geoman.css";
import axios from "axios";
import { toast } from "sonner";
import { ArrowLeftToLine, ArrowRightToLine, Loader2, Save, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useRiwayatPeta } from "@/hooks/useRiwayatPeta";
import { pasangPetaDasar } from "@/lib/petaDasar";
import {
  alatPetaAktif, fiturSetelahPotong, hentikanAlatPeta, OPSI_PETA_EDITOR, pasangNavigasiEditor, sambungKoordinatGaris,
} from "@/lib/editorPeta";
import { ARAH_GARIS, BENTUK_PANAH } from "@/lib/arahGarisPeta";
import { ambilDaftarCitra, buatPengelolaCitra, lupakanDaftarCitra } from "@/lib/lapisanCitra";
import { idPenggunaAktif } from "@/lib/pemilikAntrean";
import { getSatkerAktif } from "@/lib/satkerAktif";
import { operationId } from "@/lib/saveOutbox";
import { bacaDrafGambar, dataGambar, gabungGambar, tulisDrafGambar } from "@/lib/simpanGambarPeta";
import {
  GAYA_BAWAAN, LABEL_BAWAAN, POSISI_LABEL, batasFitur, buatLabelPeta, buatLayerFitur,
  geometriDariLayer, lengkapiFitur, opsiGaya, pasangSkalaGaris, tebalPadaZoom, tipeDariGeometri,
} from "@/lib/gambarPeta";
import AlatEditorPeta from "./AlatEditorPeta";

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;
const PUSAT_IKN = [-0.966, 116.705];

const TERJEMAHAN = {
  tooltips: {
    placeCircleMarker: "Ketuk untuk menaruh titik",
    firstVertex: "Ketuk untuk titik pertama",
    continueLine: "Ketuk untuk titik berikutnya",
    finishLine: "Ketuk titik terakhir lagi untuk selesai",
    finishPoly: "Ketuk titik pertama untuk menutup area",
  },
  buttonTitles: {
    drawCircleMarkerButton: "Gambar titik",
    drawLineButton: "Gambar garis",
    drawPolyButton: "Gambar area",
    editButton: "Ubah titik sudut",
    dragButton: "Geser objek",
    deleteButton: "Hapus objek",
    cutButton: "Potong area atau garis",
  },
  actions: { finish: "Selesai", cancel: "Batal", removeLastVertex: "Hapus titik terakhir" },
};

const NAMA_TIPE = { titik: "Titik", garis: "Garis", area: "Area" };
const NAMA_POSISI = { atas: "Atas", kanan: "Kanan", bawah: "Bawah", kiri: "Kiri", ikut: "Ikut garis", tengah: "Di tengah" };

function idBaru() { return Math.random().toString(36).slice(2, 12); }

function Baris({ label, children }) {
  return (
    <label className="flex items-center gap-2 text-xs">
      <span className="w-20 shrink-0 text-muted-foreground">{label}</span>
      <div className="flex-1 min-w-0 flex items-center gap-2">{children}</div>
    </label>
  );
}

function Geser({ nilai, min, max, langkah = 1, onUbah, satuan = "", testid }) {
  return (
    <>
      <input type="range" min={min} max={max} step={langkah} value={nilai}
        onChange={(e) => onUbah(Number(e.target.value))}
        className="flex-1 min-w-0 min-h-0 h-4 accent-teal-600" data-testid={testid} />
      <span className="w-10 text-right tabular-nums">{nilai}{satuan}</span>
    </>
  );
}

function Warna({ nilai, onUbah, testid }) {
  return (
    <input type="color" value={nilai} onChange={(e) => onUbah(e.target.value)}
      className="min-w-0 min-h-0 w-9 h-7 rounded border border-border bg-transparent p-0.5 cursor-pointer"
      data-testid={testid} />
  );
}

/** Panel gaya & label objek terpilih. */
function PanelObjek({ fitur, zoom, onUbah, onHapus, onSambung, nonaktif }) {
  const g = fitur.gaya; const lb = fitur.label;
  const gp = fitur.gaya_panah;
  const gaya = (k, v) => onUbah({ ...fitur, gaya: { ...g, [k]: v } }, `gaya:${k}`);
  const label = (k, v) => onUbah({ ...fitur, label: { ...lb, [k]: v } }, `label:${k}`);
  const panah = (k, v) => onUbah({ ...fitur, gaya_panah: { ...gp, [k]: v } }, `panah:${k}`);
  const ubahTebal = (tebal) => onUbah({ ...fitur, gaya: { ...g, tebal, tebal_zoom: zoom } }, "gaya:tebal");
  const tebalTampil = tebalPadaZoom(fitur, zoom);
  return (
    <div className="space-y-3" data-testid="editor-panel-objek">
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold">{NAMA_TIPE[fitur.tipe]}</span>
        <Button variant="ghost" size="sm" disabled={nonaktif} onClick={onHapus} className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950"
          data-testid="editor-hapus-objek">
          <Trash2 className="w-4 h-4 mr-1" /> Hapus
        </Button>
      </div>
      {fitur.tipe === "garis" && (
        <div className="flex flex-wrap gap-1" role="group" aria-label="Sambung garis">
          <Button type="button" variant="outline" size="sm" disabled={nonaktif} onClick={() => onSambung(true)}
            data-testid="editor-sambung-awal"><ArrowLeftToLine className="mr-1 w-4 h-4" />Sambung awal</Button>
          <Button type="button" variant="outline" size="sm" disabled={nonaktif} onClick={() => onSambung(false)}
            data-testid="editor-sambung-akhir"><ArrowRightToLine className="mr-1 w-4 h-4" />Sambung akhir</Button>
        </div>
      )}
      <fieldset className="min-w-0 space-y-2" disabled={nonaktif}>
        <Baris label={fitur.tipe === "area" ? "Garis tepi" : "Warna"}>
          <Warna nilai={g.warna} onUbah={(v) => gaya("warna", v)} testid="editor-warna" />
        </Baris>
        {fitur.tipe === "titik"
          ? <Baris label="Ukuran"><Geser nilai={g.ukuran} min={2} max={30} onUbah={(v) => gaya("ukuran", v)} testid="editor-ukuran" /></Baris>
          : <Baris label="Tebal"><Geser nilai={tebalTampil} min={0.5} max={20} langkah={fitur.tipe === "garis" ? 0.1 : 0.5} satuan=" px"
              onUbah={fitur.tipe === "garis" ? ubahTebal : (v) => gaya("tebal", v)} testid="editor-tebal" /></Baris>}
        {fitur.tipe === "garis" && (
          <Baris label="Skala tebal">
            <select value={g.skala_tebal}
              onChange={(e) => onUbah({ ...fitur, gaya: { ...g, tebal: tebalTampil, tebal_zoom: zoom, skala_tebal: e.target.value } })}
              className="h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs" data-testid="editor-skala-tebal">
              <option value="adaptif">Adaptif terhadap zoom</option>
              <option value="tetap">Tetap (piksel)</option>
            </select>
          </Baris>
        )}
        {fitur.tipe === "garis" && g.skala_tebal === "adaptif" && (
          <p className="text-xs text-muted-foreground">Acuan {g.tebal} px pada zoom {g.tebal_zoom}. Menggeser tebal memakai zoom saat ini.</p>
        )}
        <Baris label="Opasitas">
          <Geser nilai={Math.round(g.opasitas * 100)} min={0} max={100} satuan="%" onUbah={(v) => gaya("opasitas", v / 100)} testid="editor-opasitas" />
        </Baris>
        {fitur.tipe !== "titik" && (
          <Baris label="Putus-putus">
            <input type="checkbox" checked={g.putus} onChange={(e) => gaya("putus", e.target.checked)}
              className="min-w-0 min-h-0 w-4 h-4" data-testid="editor-putus" />
          </Baris>
        )}
        {fitur.tipe === "garis" && (
          <>
            <Baris label="Arah arus">
              <select value={fitur.arah} onChange={(e) => onUbah({ ...fitur, arah: e.target.value })}
                className="h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs"
                data-testid="editor-arah-garis">
                {Object.entries(ARAH_GARIS).map(([mode, nama]) => <option key={mode} value={mode}>{nama}</option>)}
              </select>
            </Baris>
            {fitur.arah !== "mati" && (
              <>
                <Baris label="Zoom min. panah">
                  <Geser nilai={fitur.arah_zoom_min} min={0} max={22}
                    onUbah={(z) => onUbah({ ...fitur, arah_zoom_min: z }, "zoom-arah")} testid="editor-zoom-arah" />
                </Baris>
                <details className="rounded-md border border-border px-2.5 py-2">
                  <summary className="cursor-pointer text-xs font-semibold" data-testid="editor-gaya-panah">Gaya panah</summary>
                  <div className="mt-2 space-y-2">
                    <Baris label="Bentuk">
                      <select value={gp.bentuk} onChange={(e) => panah("bentuk", e.target.value)}
                        className="h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs" data-testid="editor-bentuk-panah">
                        {Object.entries(BENTUK_PANAH).map(([bentuk, nama]) => <option key={bentuk} value={bentuk}>{nama}</option>)}
                      </select>
                    </Baris>
                    <Baris label="Ukuran">
                      <Geser nilai={gp.ukuran} min={4} max={24} satuan=" px" onUbah={(v) => panah("ukuran", v)} testid="editor-ukuran-panah" />
                    </Baris>
                    <Baris label="Warna"><Warna nilai={gp.warna} onUbah={(v) => panah("warna", v)} testid="editor-warna-panah" /></Baris>
                    <Baris label="Warna outline">
                      <Warna nilai={gp.outline_warna} onUbah={(v) => panah("outline_warna", v)} testid="editor-warna-outline-panah" />
                    </Baris>
                    <Baris label="Tebal outline">
                      <Geser nilai={gp.outline_tebal} min={0} max={4} langkah={0.1} satuan=" px"
                        onUbah={(v) => panah("outline_tebal", v)} testid="editor-tebal-outline-panah" />
                    </Baris>
                  </div>
                </details>
              </>
            )}
          </>
        )}
        {fitur.tipe === "area" && (
          <>
            <Baris label="Warna isi"><Warna nilai={g.isi_warna} onUbah={(v) => gaya("isi_warna", v)} testid="editor-isi-warna" /></Baris>
            <Baris label="Opasitas isi">
              <Geser nilai={Math.round(g.isi_opasitas * 100)} min={0} max={100} satuan="%" onUbah={(v) => gaya("isi_opasitas", v / 100)} testid="editor-isi-opasitas" />
            </Baris>
          </>
        )}
      </fieldset>
      <div className="border-t border-border pt-3 space-y-2">
        <span className="text-sm font-semibold">Label</span>
        <Input value={lb.teks} onChange={(e) => label("teks", e.target.value.slice(0, 120))}
          placeholder="Mis. Jl. Sumbu Baru" data-testid="editor-label-teks" />
        <Baris label="Warna"><Warna nilai={lb.warna} onUbah={(v) => label("warna", v)} testid="editor-label-warna" /></Baris>
        <Baris label="Ukuran"><Geser nilai={lb.ukuran} min={8} max={40} satuan="px" onUbah={(v) => label("ukuran", v)} testid="editor-label-ukuran" /></Baris>
        <Baris label="Tebal">
          <input type="checkbox" checked={lb.tebal} onChange={(e) => label("tebal", e.target.checked)}
            className="min-w-0 min-h-0 w-4 h-4" data-testid="editor-label-tebal" />
        </Baris>
        <Baris label="Garis tepi">
          <input type="checkbox" checked={!!lb.halo} onChange={(e) => label("halo", e.target.checked ? "#ffffff" : "")}
            className="min-w-0 min-h-0 w-4 h-4" data-testid="editor-label-halo" />
          {lb.halo && <Warna nilai={lb.halo} onUbah={(v) => label("halo", v)} testid="editor-label-halo-warna" />}
        </Baris>
        {POSISI_LABEL[fitur.tipe].length > 1 && (
          <Baris label="Posisi">
            <select value={lb.posisi} onChange={(e) => label("posisi", e.target.value)}
              className="h-8 flex-1 rounded-md border border-input bg-background px-2 text-xs" data-testid="editor-label-posisi">
              {POSISI_LABEL[fitur.tipe].map((p) => <option key={p} value={p}>{NAMA_POSISI[p]}</option>)}
            </select>
          </Baris>
        )}
      </div>
    </div>
  );
}

export default function EditorGambarPeta({ lapisan, onClose, onSaved }) {
  const [wadahEl, setWadahEl] = useState(null);
  const mapRef = useRef(null);
  const grupRef = useRef(null);
  const labelRef = useRef(null);
  const sambunganRef = useRef(null);
  const pilihanRef = useRef(null);
  const pasangObjekRef = useRef(null);
  const gayaTerakhirRef = useRef({ ...GAYA_BAWAAN });
  const [nama, setNama] = useState(lapisan.nama || "");
  const [zoomLabel, setZoomLabel] = useState(lapisan.label_zoom_min ?? 15);
  const [pilihId, setPilihId] = useState(null);
  const [pilihFitur, setPilihFitur] = useState(null);
  const [jumlah, setJumlah] = useState(lapisan.fitur?.length || 0);
  const [peta, setPeta] = useState(null);
  const [zoomEditor, setZoomEditor] = useState(17);
  const [alatGambar, setAlatGambar] = useState(null);
  const menggambar = alatGambar !== null;
  const [menyimpan, setMenyimpan] = useState(false);
  const [galat, setGalat] = useState("");
  const [draf, setDraf] = useState(null);
  const [konflik, setKonflik] = useState(null);
  const [pratinjauServer, setPratinjauServer] = useState(false);
  const [memuatDraf, setMemuatDraf] = useState(true);
  const revisiDraf = useRef(null);
  const [pemilikDraf] = useState(idPenggunaAktif);
  const [satkerDraf] = useState(getSatkerAktif);
  const kunciDraf = JSON.stringify([pemilikDraf, satkerDraf, lapisan.id]);
  const { confirm, confirmDialog } = useConfirm();
  // Data awal hanya dipakai sekali saat peta dibuat.
  const awalRef = useRef(lapisan);

  const layerById = useCallback((id) => {
    let hasil = null;
    grupRef.current?.eachLayer((ly) => { if (ly._fitur?.id === id) hasil = ly; });
    return hasil;
  }, []);

  const kumpulkan = useCallback(() => {
    const out = [];
    grupRef.current?.eachLayer((ly) => {
      const geometri = geometriDariLayer(ly);
      if (ly._fitur && geometri) out.push({ ...ly._fitur, geometri });
    });
    return out;
  }, []);

  const segarkanLabel = useCallback(() => {
    labelRef.current?.atur(kumpulkan());
    setJumlah(grupRef.current ? grupRef.current.getLayers().length : 0);
  }, [kumpulkan]);

  const pilih = useCallback((id) => {
    grupRef.current?.eachLayer((ly) => ly.getElement?.()?.classList.toggle("aman-terpilih", ly._fitur?.id === id));
    setPilihId(id);
    pilihanRef.current = id;
    const ly = id ? layerById(id) : null;
    setPilihFitur(ly ? { ...ly._fitur } : null);
  }, [layerById]);
  const pilihRef = useRef(pilih);
  pilihRef.current = pilih;
  const terapkanFitur = (fitur) => {
    const grup = grupRef.current;
    if (!grup) return;
    hentikanAlatPeta(mapRef.current);
    grup.clearLayers();
    fitur.forEach((f) => pasangObjekRef.current?.(buatLayerFitur(f, { interaktif: true })));
    pilih(fitur.some((f) => f.id === pilihanRef.current) ? pilihanRef.current : null);
    segarkanLabel();
  };
  const riwayat = useRiwayatPeta(kumpulkan, terapkanFitur);
  const { mulai: mulaiRiwayat, catat } = riwayat;
  const kotor = riwayat.berubah || nama !== (awalRef.current.nama || "") || zoomLabel !== (awalRef.current.label_zoom_min ?? 15);
  useEffect(() => {
    let aktif = true;
    const muat = pemilikDraf ? bacaDrafGambar(kunciDraf) : Promise.resolve(null);
    muat.then(isi => { if (aktif) setDraf(isi || null); })
      .catch(() => { /* Tetap izinkan penyimpanan langsung bila storage dibatasi. */ })
      .finally(() => { if (aktif) setMemuatDraf(false); });
    return () => { aktif = false; };
  }, [kunciDraf, pemilikDraf]);

  // ── Init peta + geoman ────────────────────────────────────────────────────
  useEffect(() => {
    if (!wadahEl || mapRef.current) return undefined;
    let map;
    try {
      map = L.map(wadahEl, OPSI_PETA_EDITOR);
      map.attributionControl.setPrefix(false);
      pasangPetaDasar(map);
    } catch (e) {
      setGalat(String(e?.message || e || "Peta gagal dimuat"));
      return undefined;
    }
    // Citra eksisting selalu tampil sebagai alas jiplak.
    const latar = buatPengelolaCitra(map);
    let hidup = true;
    let navigasiDimulai = false;
    const navigasi = pasangNavigasiEditor(map, `gambar:${awalRef.current.id}`);
    const adaPosisi = navigasi.pulihkan();
    const adaFitur = (awalRef.current.fitur || []).length > 0;
    ambilDaftarCitra({ paksa: true })
      .then((d) => {
        if (!hidup) return;
        const citra = d.filter((l) => l.jenis === "citra");
        latar.atur(citra);
        // Gambar baru: langsung bidik citra teratas agar bisa langsung menjiplak.
        if (!adaPosisi && !adaFitur && citra.length && !navigasiDimulai && !alatPetaAktif(map)) {
          const b = citra.reduce((a, l) => ((l.urutan || 0) > (a.urutan || 0) ? l : a)).batas;
          map.fitBounds([[b.selatan, b.barat], [b.utara, b.timur]], { maxZoom: 19 });
        }
      })
      .catch(() => { /* tanpa citra pun editor tetap jalan */ });

    const grup = L.featureGroup().addTo(map);
    grupRef.current = grup;
    const pasangKlik = (ly) => {
      ly.options.bubblingMouseEvents = true;
      ly.on("click", (e) => {
        if (alatPetaAktif(map)) return;
        L.DomEvent.stopPropagation(e);
        pilihRef.current(ly._fitur.id);
      });
    };
    const pasangObjek = (ly) => { pasangKlik(ly); grup.addLayer(ly); };
    pasangObjekRef.current = pasangObjek;
    const awal = awalRef.current;
    for (const f of awal.fitur || []) {
      const ly = buatLayerFitur(f, { interaktif: true });
      pasangObjek(ly);
    }
    const bb = batasFitur(awal.fitur);
    if (!adaPosisi) {
      if (bb) map.fitBounds(bb, { padding: [30, 30], maxZoom: 19 });
      else map.setView(PUSAT_IKN, 15);
    }
    map.on("movestart", () => { navigasiDimulai = true; });
    const lepasSkalaGaris = pasangSkalaGaris(map, grup);
    const bacaZoom = () => setZoomEditor(map.getZoom());
    map.on("zoomend", bacaZoom);
    bacaZoom();

    const pane = map.createPane("labelEditor");
    pane.style.zIndex = "650"; pane.style.pointerEvents = "none";
    const rendererLabel = L.svg({ pane: "labelEditor", padding: 0.3 });
    labelRef.current = buatLabelPeta(map, { renderer: rendererLabel, paneLabel: "labelEditor", zoomMin: awal.label_zoom_min ?? 15 });
    labelRef.current.atur(awal.fitur || []);

    map.on("click", () => { if (!alatPetaAktif(map)) pilihRef.current(null); });
    mulaiRiwayat();

    try {
      map.pm.setLang("id_gambar", TERJEMAHAN, "en");
      map.pm.setGlobalOptions({ layerGroup: grup, snappable: true, snapDistance: 18, finishOnEnter: true, continueDrawing: false });
      map.pm.Draw.Cut.setOptions({ allowSelfIntersection: false });
      map.pm.addControls({
        position: "topleft",
        drawCircleMarker: true, drawPolyline: true, drawPolygon: true,
        editMode: true, dragMode: true, removalMode: true,
        drawMarker: false, drawRectangle: false, drawCircle: false, drawText: false,
        cutPolygon: true, rotateMode: false,
      });
      // Geoman emits one cut per object and can also emit remove when the
      // result is empty. Commit once after the entire mask has been applied.
      let potongan = null;
      let pulihkanZoomKlikGanda = false;
      map.on("pm:drawstart", ({ shape, workingLayer }) => {
        if (shape === "Cut") {
          potongan = { workingLayer, hasil: new Map() };
          pulihkanZoomKlikGanda = map.doubleClickZoom.enabled();
          map.doubleClickZoom.disable();
        }
        setAlatGambar(shape);
      });
      map.on("pm:cut", ({ originalLayer, layer }) => {
        if (!potongan || !originalLayer?._fitur || potongan.hasil.has(originalLayer)) return;
        const asal = { ...originalLayer._fitur, geometri: geometriDariLayer(originalLayer) };
        const batas = asal.tipe === "garis" ? potongan.workingLayer.toGeoJSON(false).geometry.coordinates : [];
        const fitur = fiturSetelahPotong(asal, layer.toGeoJSON(false), idBaru, batas);
        potongan.hasil.set(originalLayer, { asal, layer, fitur });
      });
      map.on("pm:drawend", ({ shape }) => {
        sambunganRef.current = null;
        setAlatGambar(null);
        if (shape !== "Cut") return;
        if (pulihkanZoomKlikGanda) map.doubleClickZoom.enable();
        const hasil = [...(potongan?.hasil.values() || [])];
        potongan = null;
        if (!hasil.length) return;
        const gagal = hasil.some(({ fitur }) => fitur === null);
        for (const { layer, asal, fitur } of hasil) {
          grup.removeLayer(layer);
          for (const f of gagal ? [asal] : fitur) {
            pasangObjek(buatLayerFitur(f, { interaktif: true }));
          }
        }
        pilihRef.current(layerById(pilihanRef.current) ? pilihanRef.current : null);
        segarkanLabel();
        catat();
        if (gagal) toast.error("Hasil potongan tidak bisa disimpan. Bentuk semula dipulihkan.");
      });
      map.on("pm:create", (e) => {
        const ly = e.layer;
        const geometri = geometriDariLayer(ly);
        const tipe = tipeDariGeometri(geometri);
        if (!tipe) { grup.removeLayer(ly); return; }
        const sambungan = sambunganRef.current;
        if (sambungan && tipe === "garis") {
          const asal = geometriDariLayer(sambungan.layer);
          const koordinat = sambungKoordinatGaris(asal.coordinates, geometri.coordinates, sambungan.dariAwal);
          grup.removeLayer(ly);
          if (!koordinat) { toast.error("Sambungan harus dimulai dari ujung garis yang dipilih"); return; }
          sambungan.layer.setLatLngs(koordinat.map(([lng, lat]) => [lat, lng]));
          segarkanLabel();
          catat();
          return;
        }
        const f = lengkapiFitur({ id: idBaru(), tipe, geometri, gaya: { ...gayaTerakhirRef.current }, label: { ...LABEL_BAWAAN } });
        ly._fitur = f;
        ly.setStyle?.(opsiGaya(f, map.getZoom()));
        if (tipe === "titik") ly.setRadius?.(f.gaya.ukuran);
        pasangKlik(ly);
        segarkanLabel();
        pilihRef.current(f.id);
        catat();
      });
      map.on("pm:remove", (e) => {
        try { grup.removeLayer(e.layer); } catch { /* sudah lepas */ }
        if (potongan) return;
        segarkanLabel();
        pilihRef.current(null);
        catat();
      });
      grup.on("pm:edit pm:dragend", () => {
        if (!potongan) { segarkanLabel(); catat(); }
      });
    } catch (e) {
      setGalat(`Alat gambar gagal dimuat: ${String(e?.message || e)}`);
    }

    mapRef.current = map;
    setPeta(map);
    const invalidasi = () => map.invalidateSize({ animate: false, debounceMoveend: true });
    const jam = [80, 300].map((ms) => setTimeout(invalidasi, ms));
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(invalidasi) : null;
    ro?.observe(wadahEl);
    return () => {
      hidup = false;
      jam.forEach(clearTimeout);
      ro?.disconnect();
      try { labelRef.current?.lepas(); } catch { /* abaikan */ }
      lepasSkalaGaris();
      map.off("zoomend", bacaZoom);
      navigasi.lepas();
      latar.lepas();
      hentikanAlatPeta(map);
      map.remove();
      mapRef.current = null; grupRef.current = null; labelRef.current = null; pasangObjekRef.current = null;
    };
  }, [wadahEl, segarkanLabel, mulaiRiwayat, catat, layerById]);

  useEffect(() => {
    labelRef.current?.setZoomMin(zoomLabel);
  }, [wadahEl, zoomLabel]);

  const ubahPilihan = useCallback((baru, kelompok) => {
    const ly = layerById(baru.id);
    if (!ly) return;
    const f = lengkapiFitur(baru);
    ly._fitur = f;
    ly.setStyle?.(opsiGaya(f, mapRef.current?.getZoom()));
    if (f.tipe === "titik") ly.setRadius?.(f.gaya.ukuran);
    gayaTerakhirRef.current = { ...f.gaya };
    setPilihFitur({ ...f });
    segarkanLabel();
    catat(kelompok ? `${f.id}:${kelompok}` : null);
  }, [layerById, segarkanLabel, catat]);

  const hapusPilihan = useCallback(() => {
    const ly = pilihId ? layerById(pilihId) : null;
    if (!ly) return;
    grupRef.current.removeLayer(ly);
    segarkanLabel();
    pilih(null);
    catat();
  }, [pilihId, layerById, segarkanLabel, pilih, catat]);

  const sambung = (dariAwal) => {
    const map = mapRef.current;
    const layer = layerById(pilihId);
    if (!map?.pm || layer?._fitur?.tipe !== "garis") return;
    const titik = layer.getLatLngs();
    const ujung = dariAwal ? titik[0] : titik[titik.length - 1];
    hentikanAlatPeta(map);
    if (!map.getBounds().pad(-0.1).contains(ujung)) map.panTo(ujung, { animate: false });
    map.pm.enableDraw("Line", { continueDrawing: false });
    sambunganRef.current = { layer, dariAwal };
    map.fire("click", { latlng: ujung });
  };

  const bingkai = () => {
    const batas = grupRef.current?.getBounds();
    if (batas?.isValid()) mapRef.current.fitBounds(batas, { padding: [30, 30], maxZoom: 19, animate: false });
    else mapRef.current?.setView(PUSAT_IKN, 15, { animate: false });
  };

  const tutup = useCallback(async () => {
    if (kotor || menggambar) {
      const ok = await confirm({ title: "Tutup editor?", description: "Perubahan yang belum tersimpan sebagai draf atau ke server akan hilang.", confirmLabel: "Tutup", variant: "danger" });
      if (!ok) return;
    }
    onClose?.();
  }, [kotor, menggambar, confirm, onClose]);

  const pulihkanDraf = () => {
    revisiDraf.current = draf.revisi;
    awalRef.current = draf.asal;
    terapkanFitur(draf.asal.fitur);
    mulaiRiwayat();
    terapkanFitur(draf.lokal.fitur);
    catat();
    setNama(draf.lokal.nama);
    setZoomLabel(draf.lokal.label_zoom_min);
    setDraf(null);
  };

  const abaikanDraf = async () => {
    if (!await confirm({ title: "Hapus draf gambar?", confirmLabel: "Hapus draf", variant: "danger" })) return;
    try {
      if (await tulisDrafGambar(kunciDraf, draf.revisi, null)) setDraf(null);
      else setDraf(await bacaDrafGambar(kunciDraf) || null);
    } catch { toast.error("Draf belum bisa dihapus. Coba lagi."); }
  };

  const simpan = async (versiDisetujui = null) => {
    if (!nama.trim()) { toast.error("Nama lapisan wajib diisi"); return; }
    if (idPenggunaAktif() !== pemilikDraf || getSatkerAktif() !== satkerDraf) {
      toast.error("Akun atau satker aktif berubah. Kembali ke akun dan satker asal untuk menyimpan.");
      return;
    }
    hentikanAlatPeta(mapRef.current);
    const asal = dataGambar(awalRef.current);
    const lokal = { ...asal, nama: nama.trim(), label_zoom_min: zoomLabel, fitur: kumpulkan() };
    const endpoint = `${API}/peta-lapisan/${lapisan.id}`;
    const opsi = { timeout: 15000 };
    setMenyimpan(true);
    setKonflik(null);
    let amanLokal = false;
    try {
      if (pemilikDraf) {
        const revisi = operationId();
        const ditulis = await tulisDrafGambar(kunciDraf, revisiDraf.current, { asal, lokal, revisi }).catch(() => null);
        if (ditulis === false) {
          toast.error("Draf gambar berubah di tab lain. Selesaikan draf di tab tersebut dahulu.");
          return;
        }
        if (ditulis) {
          revisiDraf.current = revisi;
          amanLokal = true;
        }
      }
      if (!navigator.onLine) {
        if (amanLokal) toast.info("Draf gambar tersimpan di perangkat. Buka kembali dan tekan Simpan saat online.");
        else toast.error("Penyimpanan lokal gagal. Biarkan editor terbuka sampai koneksi pulih.");
        return;
      }

      let hasil;
      let digabung = false;
      try {
        hasil = (await axios.put(endpoint, lokal, opsi)).data;
      } catch (error) {
        if (error?.response?.status !== 409) throw error;
        const terbaru = dataGambar((await axios.get(endpoint, opsi)).data);
        const gabungan = gabungGambar(asal, lokal, terbaru, versiDisetujui === terbaru.version);
        if (gabungan.konflik.length && versiDisetujui !== terbaru.version) {
          setKonflik({ versi: terbaru.version, daftar: gabungan.konflik, lokal, terbaru });
          return;
        }
        hasil = gabungan.samaDenganServer ? terbaru : (await axios.put(endpoint, gabungan.data, opsi)).data;
        digabung = true;
      }
      awalRef.current = { ...lokal, ...hasil };
      const tersimpan = dataGambar(awalRef.current);
      setNama(tersimpan.nama);
      setZoomLabel(tersimpan.label_zoom_min);
      if (digabung) {
        terapkanFitur(tersimpan.fitur);
        mulaiRiwayat();
      } else riwayat.tandaiTersimpan(lokal.fitur);
      if (amanLokal) {
        const dihapus = await tulisDrafGambar(kunciDraf, revisiDraf.current, null).catch(() => false);
        if (dihapus) revisiDraf.current = null;
      }
      lupakanDaftarCitra();
      toast.success(digabung ? "Gambar disimpan bersama perubahan terbaru" : "Gambar disimpan");
      onSaved?.({ ...lapisan, ...hasil });
    } catch (e) {
      const alasan = typeof e?.response?.data?.detail === "string" ? e.response.data.detail : "Gagal menyimpan gambar.";
      toast.error(amanLokal ? `${alasan} Draf tetap tersimpan di perangkat.` : alasan);
    } finally {
      setMenyimpan(false);
    }
  };
  const tinjauLokal = async () => {
    if (await confirm({ title: "Gunakan perubahan Anda pada objek yang bentrok?",
      description: "Perubahan server pada objek lain tetap dipertahankan.", confirmLabel: "Gunakan perubahan saya" })) {
      await simpan(konflik.versi);
    }
  };
  const gantiPratinjau = () => {
    if (pratinjauServer) {
      terapkanFitur(konflik.lokal.fitur);
    } else {
      const fitur = kumpulkan();
      setKonflik(kini => ({ ...kini, lokal: { ...kini.lokal, fitur } }));
      terapkanFitur(konflik.terbaru.fitur);
    }
    setPratinjauServer(!pratinjauServer);
  };
  const nonaktif = menyimpan || memuatDraf || !!draf || pratinjauServer;

  return (
    <div className="fixed inset-0 z-[100] bg-background flex flex-col overflow-hidden" data-testid="editor-gambar" data-editor-peta>
      {confirmDialog}
      <style>{".aman-terpilih{filter:drop-shadow(0 0 2px #f59e0b) drop-shadow(0 0 4px #f59e0b)}"}</style>
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
        <Button variant="ghost" size="icon" onClick={tutup} disabled={menyimpan} aria-label="Tutup editor" data-testid="editor-tutup">
          <X className="w-5 h-5" />
        </Button>
        <Input value={nama} disabled={nonaktif} onChange={(e) => setNama(e.target.value)}
          className="h-9 min-w-0 max-w-xs font-semibold" aria-label="Nama lapisan" data-testid="editor-nama" />
        <span className="hidden sm:inline text-xs text-muted-foreground tabular-nums">{jumlah} objek</span>
        <label className="hidden md:flex items-center gap-1.5 text-xs text-muted-foreground ml-2">
          Label tampil mulai zoom
          <input type="number" min={0} max={22} value={zoomLabel} disabled={nonaktif}
            onChange={(e) => setZoomLabel(Math.max(0, Math.min(22, Number(e.target.value) || 0)))}
            className="w-14 h-8 rounded-md border border-input bg-background px-2 text-xs" data-testid="editor-zoom-label" />
        </label>
        <Button onClick={() => simpan()} disabled={nonaktif || menggambar || (!kotor && revisiDraf.current === null)} className="ml-auto shrink-0" data-testid="editor-simpan">
          {menyimpan ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Save className="w-4 h-4 mr-1" />} Simpan
        </Button>
      </div>
      <AlatEditorPeta map={peta} riwayat={riwayat} onBingkai={bingkai} nonaktif={nonaktif} menggambar={menggambar} />
      {draf && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-2 text-xs" data-testid="editor-draf">
          <span>Draf gambar tersimpan di perangkat ini.</span>
          <Button size="sm" onClick={pulihkanDraf} disabled={!peta}>Pulihkan draf</Button>
          <Button size="sm" variant="outline" onClick={abaikanDraf}>Hapus draf</Button>
        </div>
      )}
      {konflik && (
        <div role="status" className="border-b border-border p-2 text-xs space-y-1" data-testid="editor-konflik">
          <p>Perubahan bentrok dengan versi terbaru. Draf Anda tetap terbuka.</p>
          <ul className="max-h-20 overflow-auto list-disc pl-5">
            {konflik.daftar.map((entri, i) => (
              <li key={entri.id || i}>{entri.nama} · Anda {entri.sisiLokal} · Server {entri.sisiServer}</li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={gantiPratinjau} disabled={menggambar || menyimpan}>
              {pratinjauServer ? "Kembali ke draf saya" : "Lihat gambar di server"}
            </Button>
            <Button size="sm" variant="outline" onClick={tinjauLokal} disabled={nonaktif || menggambar}>Gunakan perubahan saya</Button>
          </div>
        </div>
      )}
      {galat && <div className="px-3 py-1.5 text-xs text-red-600 border-b border-border">{galat}</div>}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        <div ref={setWadahEl} inert={nonaktif} className="flex-1 min-h-0 min-w-0" data-testid="editor-peta" />
        <aside className="h-[min(32dvh,19rem)] md:h-auto md:w-72 shrink-0 border-t md:border-t-0 md:border-l border-border p-3 overflow-y-auto overscroll-contain">
          {alatGambar === "Cut" ? (
            <p className="text-xs text-muted-foreground" data-testid="editor-petunjuk-potong">
              Gambar batas bagian yang akan dibuang. Untuk memotong ruas, buat batas melintasi garis. Tekan ✓ untuk selesai.
            </p>
          ) : pilihFitur
            ? <PanelObjek fitur={pilihFitur} zoom={zoomEditor} onUbah={ubahPilihan} onHapus={hapusPilihan} onSambung={sambung} nonaktif={menggambar || nonaktif} />
            : <p className="text-xs text-muted-foreground leading-relaxed" data-testid="editor-petunjuk">
                Pakai tombol di kiri peta untuk menggambar <b>titik</b>, <b>garis</b>, atau <b>area</b>.
                Ketuk objek untuk mengatur warna, tebal, dan labelnya.
              </p>}
        </aside>
      </div>
    </div>
  );
}
