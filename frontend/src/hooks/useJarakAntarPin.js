import { useEffect, useRef } from "react";
import L from "leaflet";

import { formatJarakPin, jarakMeter } from "../lib/ukurPeta";

const JUMLAH_TETANGGA = 3;
const MAKS_LABEL = 120;
const GAYA_JARAK = { color: "#2563eb", weight: 2, opacity: 0.7, dashArray: "6 6", interactive: false };
const GAYA_GESER = { color: "#7c3aed", weight: 3, dashArray: "8 5", interactive: false };

export function useJarakAntarPin(mapRef, markersRef, aktif) {
  const ukurRef = useRef(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!aktif || !map) return undefined;
    const ukur = pasangJarakAntarPin(map, markersRef);
    ukurRef.current = ukur;
    return () => {
      ukurRef.current = null;
      ukur.lepas();
    };
  }, [aktif, mapRef, markersRef]);
  return ukurRef;
}

function pasangJarakAntarPin(map, markersRef) {
  const lapis = L.layerGroup().addTo(map);
  const renderer = L.canvas();
  const garisJarak = L.polyline([], { ...GAYA_JARAK, renderer });
  const garisGeser = L.polyline([], { ...GAYA_GESER, renderer });
  const siluet = L.marker([0, 0], {
    interactive: false, keyboard: false, zIndexOffset: -100,
    icon: L.divIcon({
      className: "peta-jarak-siluet",
      html: "<span></span>",
      iconSize: [24, 24], iconAnchor: [12, 23],
    }),
  });
  const label = new Map();
  let idAktif = null;
  let asal = null;
  let menggeser = false;
  let frame = null;

  function gambar() {
    const sumber = markersRef.current.get(idAktif);
    if (!sumber || sumber.deleted) {
      bersihkan();
      return;
    }
    const posisi = sumber.marker.getLatLng();
    const titik = menggeser ? posisi : sumber;
    const tetangga = [];
    for (const [id, entry] of markersRef.current) {
      if (id === idAktif || entry.deleted) continue;
      tetangga.push({ id, posisi: entry.marker.getLatLng(), meter: jarakMeter(titik, entry) });
    }
    const hasil = menggeser ? tetangga : tetangga.sort((a, b) => a.meter - b.meter).slice(0, JUMLAH_TETANGGA);

    garisJarak.setLatLngs(hasil.map((ruas) => [posisi, ruas.posisi]));
    if (!lapis.hasLayer(garisJarak)) lapis.addLayer(garisJarak);

    const jejak = asal && jarakMeter(asal, titik);
    if (asal && (menggeser || jejak > 0)) {
      siluet.setLatLng(asal);
      if (!lapis.hasLayer(siluet)) lapis.addLayer(siluet);
    } else {
      lapis.removeLayer(siluet);
    }
    if (jejak > 0) {
      garisGeser.setLatLngs([asal, posisi]);
      if (!lapis.hasLayer(garisGeser)) lapis.addLayer(garisGeser);
    } else {
      lapis.removeLayer(garisGeser);
    }

    const labelTampil = new Set();
    const kotakLabel = [];
    const ukuran = map.getSize();
    const awal = map.latLngToContainerPoint(posisi);

    function tampilkanLabel({ id, posisi: ujung, meter }, geser = false) {
      const akhir = map.latLngToContainerPoint(ujung);
      const x = (awal.x + akhir.x) / 2;
      let y = (awal.y + akhir.y) / 2 + 12;
      if (menggeser && !geser && (x < 0 || y < 0 || x > ukuran.x || y > ukuran.y)) return;

      const teks = `${geser ? "Geser " : ""}${formatJarakPin(meter)}`;
      const separuhLebar = teks.length * 3.5 + 7;
      const bertindih = () => kotakLabel.some((k) => (
        Math.abs(k.x - x) < k.separuhLebar + separuhLebar && Math.abs(k.y - y) < 22
      ));
      if (menggeser && !geser && bertindih()) return;
      while (bertindih()) y += 22;
      kotakLabel.push({ x, y, separuhLebar });

      const latLng = map.containerPointToLatLng([x, y]);
      let item = label.get(id);
      if (!item) {
        const tip = L.tooltip({
          className: geser ? "peta-jarak-label peta-jarak-label-geser" : "peta-jarak-label",
          direction: "center", interactive: false, opacity: 1,
        }).setLatLng(latLng).setContent(teks).addTo(lapis);
        item = { tip, teks };
        label.set(id, item);
      } else {
        item.tip.setLatLng(latLng);
        if (item.teks !== teks) {
          item.tip.setContent(teks);
          item.teks = teks;
        }
      }
      labelTampil.add(id);
    }

    if (jejak > 0) tampilkanLabel({ id: idAktif, posisi: asal, meter: jejak }, true);
    for (const ruas of hasil) {
      if (labelTampil.size >= MAKS_LABEL) break;
      tampilkanLabel(ruas);
    }
    for (const [id, item] of label) {
      if (labelTampil.has(id)) continue;
      lapis.removeLayer(item.tip);
      label.delete(id);
    }
  }

  function perbarui() {
    if (idAktif === null || frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      gambar();
    });
  }

  function bersihkan() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    idAktif = null;
    asal = null;
    menggeser = false;
    lapis.clearLayers();
    label.clear();
  }

  map.on("click", bersihkan);
  map.on("moveend zoomend resize", perbarui);
  return {
    pilih(id) {
      const sumber = markersRef.current.get(id);
      if (!sumber || sumber.deleted) return false;
      bersihkan();
      idAktif = id;
      gambar();
      return true;
    },
    mulaiGeser(id) {
      const sumber = markersRef.current.get(id);
      if (!sumber || sumber.deleted) return;
      bersihkan();
      idAktif = id;
      asal = { lat: sumber.lat, lng: sumber.lng };
      menggeser = true;
      perbarui();
    },
    saatGeser(id) {
      if (menggeser && id === idAktif) perbarui();
    },
    sedangDigeser(id) {
      return menggeser && id === idAktif;
    },
    selesaiGeser(id, simpanJejak = false) {
      if (!menggeser || id !== idAktif) return;
      menggeser = false;
      if (!simpanJejak) asal = null;
      perbarui();
    },
    perbarui,
    lepas() {
      map.off("click", bersihkan);
      map.off("moveend zoomend resize", perbarui);
      bersihkan();
      lapis.remove();
      map.removeLayer(renderer);
    },
  };
}
