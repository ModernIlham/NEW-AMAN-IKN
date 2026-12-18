import { useEffect, useState } from "react";
import { jadwalkanPencarian } from "../lib/layanan-pasangan-rambu";
import { konfigurasiRambu } from "../lib/markerRambu";
import { pasanganDiTitik, titikRambu } from "../lib/pasangan-rambu";

const DAUN_TUNGGAL = 1;

export const usePasanganRambu = (aset, pemilik) => {
  const [hasil, setHasil] = useState(null);
  const titik = aset && titikRambu(aset);
  const desain = titik && konfigurasiRambu(aset.marker_pin);
  const id = aset?.id;
  const kegiatan = aset?.activity_id;
  const tiang = desain?.tiang;
  const lat = titik?.lat;
  const lng = titik?.lng;
  const isTunggal =
    desain?.gayaFoto === "rambu" && desain.daun.length === DAUN_TUNGGAL;
  const kunci =
    id && kegiatan && isTunggal
      ? JSON.stringify([kegiatan, id, lat, lng, tiang])
      : null;

  useEffect(
    () =>
      kunci
        ? jadwalkanPencarian(
            kunci,
            { id, kegiatan, pemilik, lat, lng, tiang },
            setHasil
          )
        : undefined,
    [id, kegiatan, kunci, lat, lng, pemilik, tiang]
  );

  return kunci && hasil?.kunci === kunci
    ? pasanganDiTitik(aset, hasil.daftar)
    : null;
};
