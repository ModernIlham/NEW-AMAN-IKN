import { useEffect, useState } from "react";
import { Frame, Magnet, Redo2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";

// Tombol aksi Geoman tetap memakai handler & nama aksesibel bawaan plugin.
// Ikon menggantikan teks yang lebarnya melebihi tombol di layar sentuh.
const CSS = `
[data-editor-peta] .leaflet-pm-toolbar .leaflet-pm-action {
  min-width: 40px; height: 38px; padding: 0; font-size: 0; line-height: 38px;
  color: #fff; background: #334155; text-align: center;
}
[data-editor-peta] .leaflet-pm-toolbar .leaflet-pm-action:hover,
[data-editor-peta] .leaflet-pm-toolbar .leaflet-pm-action:focus-visible { background: #0f766e; }
[data-editor-peta] .leaflet-pm-action::before { display: inline-block; font: 700 19px/38px system-ui; }
[data-editor-peta] .leaflet-pm-action.action-finish::before,
[data-editor-peta] .leaflet-pm-action.action-finishMode::before { content: '✓'; }
[data-editor-peta] .leaflet-pm-action.action-removeLastVertex::before { content: '↶'; }
[data-editor-peta] .leaflet-pm-action.action-cancel::before { content: '×'; }
`;

export default function AlatEditorPeta({ map, nonaktif = false, menggambar = false, riwayat, onBingkai }) {
  const [snap, setSnap] = useState(true);
  const [zoom, setZoom] = useState(null);
  const { bisaMundur, bisaMaju, pindah } = riwayat;

  useEffect(() => {
    if (!map) return undefined;
    const perbarui = () => setZoom(map.getZoom() ?? null);
    perbarui();
    map.on("zoomend load", perbarui);
    return () => map.off("zoomend load", perbarui);
  }, [map]);

  useEffect(() => {
    if (nonaktif || menggambar || !map) return undefined;
    const tombol = (e) => {
      if (e.defaultPrevented || e.altKey || !(e.ctrlKey || e.metaKey) ||
          e.target.closest?.("input, textarea, select, [contenteditable=true]")) return;
      const kunci = e.key.toLowerCase();
      if (kunci !== "z" && kunci !== "y") return;
      const maju = kunci === "y" || e.shiftKey;
      if (maju ? !bisaMaju : !bisaMundur) return;
      e.preventDefault();
      pindah(maju ? 1 : -1);
    };
    document.addEventListener("keydown", tombol);
    return () => document.removeEventListener("keydown", tombol);
  }, [map, nonaktif, menggambar, bisaMaju, bisaMundur, pindah]);

  const gantiSnap = () => {
    if (!map?.pm) return;
    map.pm.setGlobalOptions({ snappable: !snap });
    setSnap(!snap);
  };
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-2 py-1"
      role="group" aria-label="Alat editor peta">
      <style>{CSS}</style>
      <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label="Urungkan" title="Urungkan · Ctrl/⌘ Z"
        disabled={nonaktif || menggambar || !bisaMundur} onClick={() => pindah(-1)} data-testid="editor-peta-undo"><Undo2 className="w-4 h-4" /></Button>
      <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label="Ulangi" title="Ulangi · Ctrl/⌘ Shift Z"
        disabled={nonaktif || menggambar || !bisaMaju} onClick={() => pindah(1)} data-testid="editor-peta-redo"><Redo2 className="w-4 h-4" /></Button>
      <Button type="button" variant={snap ? "secondary" : "ghost"} size="icon" className="shrink-0" aria-label="Kaitkan ke titik dan garis terdekat"
        title="Kaitkan ke titik dan garis terdekat" aria-pressed={snap} disabled={nonaktif || !map?.pm}
        onClick={gantiSnap} data-testid="editor-peta-snap"><Magnet className="w-4 h-4" /></Button>
      <Button type="button" variant="ghost" size="icon" className="shrink-0" aria-label="Pusatkan pada gambar"
        title="Pusatkan pada gambar" disabled={nonaktif || !map} onClick={onBingkai}
        data-testid="editor-peta-bingkai"><Frame className="w-4 h-4" /></Button>
      {zoom != null && <span className="ml-auto whitespace-nowrap px-2 text-xs tabular-nums text-muted-foreground">Zoom {zoom}</span>}
    </div>
  );
}
