import L from "leaflet";
import { titikDalamCincin } from "./gambarPeta";
import { ZOOM_MAKS_PETA } from "./petaDasar";

export const OPSI_PETA_EDITOR = {
  maxZoom: ZOOM_MAKS_PETA, zoomAnimation: false, markerZoomAnimation: false, wheelPxPerZoomLevel: 100,
};

export function hentikanAlatPeta(map) {
  const pm = map?.pm;
  if (!pm) return;
  pm.disableDraw();
  pm.disableGlobalEditMode();
  pm.disableGlobalDragMode();
  pm.disableGlobalRemovalMode();
}

export function alatPetaAktif(map) {
  const pm = map.pm;
  return pm && (pm.globalDrawModeEnabled() || pm.globalEditModeEnabled() ||
    pm.globalDragModeEnabled() || pm.globalRemovalModeEnabled());
}

export function pasangNavigasiEditor(map, kunci) {
  const storageKey = `aman-editor-peta:${kunci}`;
  let tersimpan;
  try { tersimpan = JSON.parse(sessionStorage.getItem(storageKey)); } catch { /* storage opsional */ }
  const { lat, lng, zoom } = tersimpan || {};
  const sah = [lat, lng, zoom].every(Number.isFinite) && Math.abs(lat) <= 85 && zoom >= 0 && zoom <= ZOOM_MAKS_PETA;
  const simpan = () => {
    const pusat = map.getCenter();
    try { sessionStorage.setItem(storageKey, JSON.stringify({ lat: pusat.lat, lng: pusat.lng, zoom: map.getZoom() })); }
    catch { /* storage opsional */ }
  };
  L.control.scale({ position: "bottomleft", imperial: false }).addTo(map);
  map.on("moveend zoomend", simpan);
  return { pulihkan() { if (sah) map.setView([lat, lng], zoom, { animate: false }); return sah; },
    lepas() { map.off("moveend zoomend", simpan); } };
}

export function sambungKoordinatGaris(garis, sambungan, dariAwal) {
  const ujung = garis[dariAwal ? 0 : garis.length - 1];
  const [awal, ...tambahan] = sambungan;
  if (!ujung || !awal || !tambahan.length || Math.abs(awal[0] - ujung[0]) > 1e-7 || Math.abs(awal[1] - ujung[1]) > 1e-7) return null;
  return dariAwal ? [...tambahan.reverse(), ...garis] : [...garis, ...tambahan];
}

// Geoman can return several pieces for one object. Store each piece in the
// existing LineString/Polygon format and keep any rings in the same polygon.
export function fiturSetelahPotong(asal, hasil, idBaru, batas = []) {
  const tipe = asal.geometri.type;
  if (!["LineString", "Polygon"].includes(tipe)) return null;
  const fitur = hasil?.type === "FeatureCollection" ? hasil.features : [hasil];
  const geometri = [];
  for (const bagian of fitur) {
    const g = bagian?.geometry;
    if (g?.type === tipe) geometri.push(g);
    else if (g?.type === `Multi${tipe}`) {
      geometri.push(...g.coordinates.map((coordinates) => ({ type: tipe, coordinates })));
    } else return null;
  }
  // The server stores at most 20 rings per polygon. Keep the original if
  // the new cut would otherwise be discarded during normalization.
  if (tipe === "Polygon" && geometri.some((g) => g.coordinates.length > 20)) return null;
  // A rounded intersection can put the end of an interior fragment just
  // outside the mask. Check segment midpoints so that fragment is removed.
  const sisa = tipe === "LineString" && batas.length ? geometri.filter(({ coordinates }) =>
    coordinates.slice(1).some(([x, y], i) => {
      const [awalX, awalY] = coordinates[i];
      return !titikDalamCincin([(awalX + x) / 2, (awalY + y) / 2], batas);
    })) : geometri;
  return sisa.map((g, i) => ({ ...asal, id: i === 0 ? asal.id : idBaru(), geometri: g }));
}
