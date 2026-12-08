import { useEffect, useRef } from "react";
import L from "leaflet";

import { formatJarakPin, jarakMeter } from "../lib/ukurPeta";

const JUMLAH_TETANGGA = 3;
const MAKS_LABEL = 120;
const GAYA_JARAK = { color: "#2563eb", weight: 2, opacity: 0.7, dashArray: "6 6", interactive: false };
const GAYA_GESER = { color: "#7c3aed", weight: 3, dashArray: "8 5", interactive: false };

export function useJarakAntarPin(mapRef, markersRef, aktif) {
  const ukurRef = useRef(null);
  const jumlahTetangga = useRef(JUMLAH_TETANGGA);
  useEffect(() => {
    const map = mapRef.current;
    if (!aktif || !map) return undefined;
    const ukur = pasangJarakAntarPin(map, markersRef, jumlahTetangga);
    ukurRef.current = ukur;
    return () => {
      ukurRef.current = null;
      ukur.lepas();
    };
  }, [aktif, mapRef, markersRef]);
  return ukurRef;
}

function pasangJarakAntarPin(map, markersRef, jumlahTetangga) {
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
  const kontrol = document.createElement("div");
  kontrol.className = "peta-jarak-kontrol";
  kontrol.setAttribute("role", "group");
  kontrol.setAttribute("aria-label", "Jumlah pin pembanding");
  L.DomEvent.disableClickPropagation(kontrol);
  L.DomEvent.on(kontrol, "keydown", L.DomEvent.stopPropagation);
  const angka = document.createElement("output");
  angka.setAttribute("aria-label", "Pin pembanding yang ditampilkan");
  const kurang = buatTombol("−", "Kurangi pin pembanding", -1);
  const tambah = buatTombol("+", "Tambah pin pembanding", 1);
  kontrol.append(kurang, angka, tambah);
  const markerKontrol = L.marker([0, 0], {
    interactive: false, keyboard: false, zIndexOffset: 10000,
    icon: L.divIcon({ className: "peta-jarak-jangkar", html: kontrol, iconSize: [0, 0], iconAnchor: [0, 0] }),
  });
  const label = new Map();
  let idAktif = null;
  let markerAktif = null;
  let asal = null;
  let menggeser = false;
  let frame = null;
  let jumlahTampil = 0;

  function buatTombol(teks, judul, langkah) {
    const tombol = document.createElement("button");
    tombol.type = "button";
    tombol.textContent = teks;
    tombol.title = judul;
    tombol.setAttribute("aria-label", judul);
    tombol.addEventListener("click", () => {
      jumlahTetangga.current = jumlahTampil + langkah;
      gambar();
    });
    return tombol;
  }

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
    jumlahTampil = Math.min(jumlahTetangga.current, tetangga.length);
    const hasil = tetangga.sort((a, b) => a.meter - b.meter).slice(0, jumlahTampil);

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
    if (sumber.marker.getElement() && awal.x >= 0 && awal.x <= ukuran.x && awal.y >= 0 && awal.y <= ukuran.y) {
      const ikon = sumber.marker.options.icon?.options;
      const atasIkon = (ikon?.iconAnchor ? L.point(ikon.iconAnchor).y : 22) + 12;
      const tepi = Math.min(44, ukuran.x / 2);
      const tengah = Math.max(tepi, Math.min(ukuran.x - tepi, awal.x));
      kontrol.style.setProperty("--peta-jarak-geser-x", `${tengah - awal.x}px`);
      kontrol.style.setProperty("--peta-jarak-atas-ikon", `${atasIkon}px`);
      kontrol.classList.toggle("peta-jarak-kontrol-bawah", awal.y < atasIkon + 32);
      if (angka.value !== String(jumlahTampil)) angka.value = String(jumlahTampil);
      kurang.disabled = jumlahTampil <= 1;
      tambah.disabled = jumlahTampil >= tetangga.length;
      markerKontrol.setLatLng(posisi);
      if (!lapis.hasLayer(markerKontrol)) lapis.addLayer(markerKontrol);
    } else {
      lapis.removeLayer(markerKontrol);
    }

    function tampilkanLabel({ id, posisi: ujung, meter }, geser = false) {
      const akhir = map.latLngToContainerPoint(ujung);
      const dx = akhir.x - awal.x;
      const dy = akhir.y - awal.y;
      const tengahX = awal.x + dx / 2;
      const tengahY = awal.y + dy / 2;
      if (menggeser && !geser && (tengahX < 0 || tengahY < 0 || tengahX > ukuran.x || tengahY > ukuran.y)) return;

      let sudut = Math.atan2(dy, dx);
      if (sudut > Math.PI / 2) sudut -= Math.PI;
      if (sudut < -Math.PI / 2) sudut += Math.PI;
      const cos = Math.cos(sudut);
      const sin = Math.sin(sudut);
      const teks = `${geser ? "Geser " : ""}${formatJarakPin(meter)}`;
      const setengahPanjang = teks.length * 3.8 + 4;
      const setengahTinggi = 10;
      const lebar = Math.abs(cos) * setengahPanjang + Math.abs(sin) * setengahTinggi;
      const tinggi = Math.abs(sin) * setengahPanjang + Math.abs(cos) * setengahTinggi;
      const muat = ({ x, y }) => (
        x >= lebar && x <= ukuran.x - lebar && y >= tinggi && y <= ukuran.y - tinggi
        && !kotakLabel.some((k) => Math.abs(k.x - x) < k.lebar + lebar && Math.abs(k.y - y) < k.tinggi + tinggi)
      );
      // Cari tempat sepanjang ruas sebelum menggeser label ke samping.
      const ruangGeser = Math.max(0, 0.5 - (setengahPanjang + 8) / Math.hypot(dx, dy));
      const kandidat = (ruangGeser ? [0, -0.6, 0.6, -1, 1] : [0]).map((f) => ({
        x: tengahX + dx * ruangGeser * f, y: tengahY + dy * ruangGeser * f,
      }));
      let letak = kandidat.find(muat);
      if (!letak && (!menggeser || geser)) {
        const langkah = 2 * (Math.abs(sin) * lebar + Math.abs(cos) * tinggi);
        letak = [1, -1, 2, -2, 3, -3].map((n) => ({
          x: tengahX - sin * langkah * n, y: tengahY + cos * langkah * n,
        })).find(muat);
      }
      if (!letak) return;
      const { x, y } = letak;
      kotakLabel.push({ x, y, lebar, tinggi });

      const latLng = map.containerPointToLatLng([x, y]);
      const rotasi = `rotate(${sudut}rad)`;
      let item = label.get(id);
      if (!item) {
        const tulisan = document.createElement("span");
        tulisan.textContent = teks;
        tulisan.style.transform = rotasi;
        const tip = L.tooltip({
          className: geser ? "peta-jarak-label peta-jarak-label-geser" : "peta-jarak-label",
          direction: "center", interactive: false, opacity: 1,
        }).setLatLng(latLng).setContent(tulisan).addTo(lapis);
        item = { tip, tulisan };
        label.set(id, item);
      } else {
        if (item.tulisan.textContent !== teks) item.tulisan.textContent = teks;
        item.tulisan.style.transform = rotasi;
        item.tip.setLatLng(latLng);
      }
      labelTampil.add(id);
    }

    if (jejak > 0) tampilkanLabel({ id: idAktif, posisi: asal, meter: jejak }, true);
    for (const ruas of menggeser ? hasil : [...hasil].reverse()) {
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
    markerAktif?.off("move add remove", perbarui);
    markerAktif = null;
    idAktif = null;
    asal = null;
    menggeser = false;
    lapis.clearLayers();
    label.clear();
  }

  function aktifkan(id, marker) {
    bersihkan();
    idAktif = id;
    markerAktif = marker;
    marker.on("move add remove", perbarui);
  }

  map.on("click", bersihkan);
  map.on("moveend zoomend resize", perbarui);
  return {
    pilih(id) {
      const sumber = markersRef.current.get(id);
      if (!sumber || sumber.deleted) return false;
      aktifkan(id, sumber.marker);
      gambar();
      return true;
    },
    mulaiGeser(id) {
      const sumber = markersRef.current.get(id);
      if (!sumber || sumber.deleted) return;
      aktifkan(id, sumber.marker);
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
    pindahSumber(lama, baru) {
      const sumber = markersRef.current.get(baru);
      if (idAktif !== lama || !sumber) return;
      markerAktif?.off("move add remove", perbarui);
      idAktif = baru;
      markerAktif = sumber.marker;
      markerAktif.on("move add remove", perbarui);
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
