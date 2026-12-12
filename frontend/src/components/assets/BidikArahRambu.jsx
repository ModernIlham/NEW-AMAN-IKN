import React, { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Minus, Plus, X } from "lucide-react";
import { useBackGuard } from "../../hooks/useBackGuard";
import { parseKoordinat } from "../../lib/koordinatAset";
import { pasangPetaDasar, ZOOM_MAKS_PETA } from "../../lib/petaDasar";
import { formatArahMuka } from "../../lib/markerRambu";

const tombol = "grid h-9 w-9 place-items-center rounded-md bg-white text-slate-800 shadow hover:bg-slate-100";

// Peta Leaflet menghadap utara. Sumbu y layar bertambah ke bawah.
function bidikanPointer(event) {
  const rect = event.currentTarget.getBoundingClientRect();
  const x = event.clientX - rect.left - rect.width / 2;
  const y = event.clientY - rect.top - rect.height / 2;
  const jarak = Math.hypot(x, y);
  if (jarak < 12) return null;
  const arah = (Math.round(Math.atan2(x, -y) * 180 / Math.PI) + 360) % 360;
  return { arah, jarak };
}

export default function BidikArahRambu({ peta, latitude, longitude, nomor, awal, onPilih, onBatal }) {
  const lat = parseKoordinat(latitude);
  const lng = parseKoordinat(longitude);
  const adaTitik = lat !== null && Math.abs(lat) <= 90 && lng !== null;
  const wadah = useRef(null);
  const bidang = useRef(null);
  const petaAktif = useRef(null);
  const [bidikan, setBidikan] = useState(awal == null ? null : { arah: awal, jarak: 72 });
  useBackGuard(onBatal);

  useEffect(() => {
    bidang.current.focus({ preventScroll: true });
    bidang.current.scrollIntoView?.({ block: "center", inline: "nearest" });
    if (!adaTitik) return;
    const map = peta || L.map(wadah.current, {
      zoomControl: false, keyboard: false, maxZoom: ZOOM_MAKS_PETA,
    });
    if (!peta) {
      map.attributionControl.setPrefix(false);
      pasangPetaDasar(map);
    }
    petaAktif.current = map;
    const pusatkan = () => {
      map.invalidateSize({ pan: false });
      map.setView([lat, lng], Math.max(map.getZoom() || 0, 18), { animate: false });
    };
    pusatkan();
    const pengamat = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(pusatkan);
    pengamat?.observe(bidang.current);
    return () => {
      pengamat?.disconnect();
      petaAktif.current = null;
      if (!peta) map.remove();
    };
  }, [peta, adaTitik, lat, lng]);

  const pilih = event => {
    const hasil = bidikanPointer(event);
    if (hasil) onPilih(hasil.arah);
  };
  const ketik = event => {
    if (event.key === "Escape") onBatal();
    else if (event.key === "Enter" || event.key === " ") {
      if (bidikan) onPilih(bidikan.arah);
    } else if (["ArrowLeft", "ArrowDown", "ArrowRight", "ArrowUp"].includes(event.key)) {
      const langkah = event.shiftKey ? 15 : 1;
      const delta = ["ArrowLeft", "ArrowDown"].includes(event.key) ? -langkah : langkah;
      setBidikan({ arah: bidikan ? (bidikan.arah + delta + 360) % 360 : 0, jarak: 72 });
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div data-peta-panel="arah-rambu" className={peta ? "absolute inset-0 z-[700]" : "relative isolate h-64 overflow-hidden rounded-lg border border-border"}>
      {!peta && <div ref={wadah} className="absolute inset-0 z-0 bg-slate-100" />}
      <div ref={bidang} role="slider" tabIndex={0} aria-label={`Bidik arah muka daun ${nomor}`}
        aria-valuemin={0} aria-valuemax={359} aria-valuenow={bidikan?.arah ?? 0}
        aria-valuetext={bidikan ? formatArahMuka(bidikan.arah) : "Belum dipilih"}
        className="absolute inset-0 z-10 cursor-crosshair touch-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-600"
        onPointerMove={event => setBidikan(bidikanPointer(event))}
        onPointerUp={event => {
          if (event.pointerType === "touch" && event.isPrimary) pilih(event);
        }}
        onClick={pilih} onKeyDown={ketik}
        onContextMenu={event => event.preventDefault()}>
        <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
          <g style={{ transform: "translate(50%,50%)" }} fill="none">
            <circle r="46" stroke="white" strokeWidth="3" />
            <circle r="46" stroke="#0369a1" strokeWidth="1.25" />
            <path d="M0 -52v12 M0 40v12 M-52 0h12 M40 0h12" stroke="#075985" strokeWidth="2" />
            {bidikan && <g transform={`rotate(${bidikan.arah})`} strokeLinecap="round" strokeLinejoin="round">
              <path d={`M0 0V-${bidikan.jarak}`} stroke="white" strokeWidth="4" />
              <path d={`M0 0V-${bidikan.jarak}`} stroke="#0369a1" strokeWidth="2" strokeDasharray="5 4" />
              <path d="M0 0V-46M-6 -38L0 -46L6 -38" stroke="white" strokeWidth="5" />
              <path d="M0 0V-46M-6 -38L0 -46L6 -38" stroke="#075985" strokeWidth="2.5" />
            </g>}
            <circle r="4" fill="#075985" stroke="white" strokeWidth="2" />
          </g>
        </svg>
      </div>
      <div className="pointer-events-none absolute left-2 right-12 top-2 z-20 flex justify-center sm:left-12">
        <div className="max-w-full rounded-lg bg-slate-900/95 px-2 py-1.5 text-center text-xs text-white shadow">
          Daun {nomor} · <strong className="tabular-nums">{bidikan ? formatArahMuka(bidikan.arah) : "↑ Utara"}</strong>
          <div className="text-[11px] text-slate-200">Ketuk sisi pembaca rambu</div>
        </div>
      </div>
      <button type="button" aria-label="Batal membidik" onClick={onBatal}
        className={`${tombol} absolute right-2 top-2 z-20`}><X size={17} /></button>
      {adaTitik && <div className="absolute bottom-6 left-2 z-20 space-y-1">
        <button type="button" aria-label="Perbesar peta arah" className={tombol}
          onClick={() => petaAktif.current.zoomIn(1, { animate: false })}><Plus size={17} /></button>
        <button type="button" aria-label="Perkecil peta arah" className={tombol}
          onClick={() => petaAktif.current.zoomOut(1, { animate: false })}><Minus size={17} /></button>
      </div>}
    </div>
  );
}
