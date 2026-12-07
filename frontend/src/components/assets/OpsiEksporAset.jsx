import { useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const opsiRadio = "flex cursor-pointer items-start gap-2 rounded-md border border-input px-3 py-2.5 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5";

export default function OpsiEksporAset({ format, onTutup, onEkspor }) {
  const [tataLetak, setTataLetak] = useState("aset");
  const [posisi, setPosisi] = useState("di_luar");
  const [gambarMarker, setGambarMarker] = useState(false);
  const excel = format === "xlsx";
  return <Dialog open onOpenChange={open => { if (!open) onTutup(); }}>
    <DialogContent className="max-w-md" data-testid="opsi-ekspor-aset">
      <DialogHeader>
        <DialogTitle>Ekspor {excel ? "Excel" : "PDF"} Aset</DialogTitle>
        <DialogDescription>Laporan mengikuti filter aset yang aktif.</DialogDescription>
      </DialogHeader>
      <fieldset className="space-y-1.5">
        <legend className="mb-1 text-xs font-semibold text-muted-foreground">Tata letak laporan</legend>
        <label className={opsiRadio}>
          <input type="radio" name="tata-letak-ekspor" checked={tataLetak === "aset"} onChange={() => setTataLetak("aset")} />
          <span>Detail per aset</span>
        </label>
        <label className={opsiRadio}>
          <input type="radio" name="tata-letak-ekspor" checked={tataLetak === "marker_khusus"} onChange={() => setTataLetak("marker_khusus")} />
          <span><span className="block font-medium">Marker khusus</span><span className="block text-xs text-muted-foreground">Detail seluruh aset tetap disertakan, ditambah gambar tiang dan rincian daun Rambu Tidak Bersuar.</span></span>
        </label>
      </fieldset>
      {excel && <>
        <fieldset className="space-y-1.5">
          <legend className="mb-1 text-xs font-semibold text-muted-foreground">Posisi semua gambar</legend>
          <label className={opsiRadio}>
            <input type="radio" name="posisi-gambar-ekspor" checked={posisi === "di_luar"} onChange={() => setPosisi("di_luar")} />
            <span>Di luar cell <span className="text-muted-foreground">(gambar mengambang)</span></span>
          </label>
          <label className={opsiRadio}>
            <input type="radio" name="posisi-gambar-ekspor" checked={posisi === "di_dalam"} onChange={() => setPosisi("di_dalam")} />
            <span>Di dalam cell <span className="block text-xs text-muted-foreground">Gunakan Excel yang mendukung fitur Tempatkan di Sel.</span></span>
          </label>
        </fieldset>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={gambarMarker} onChange={e => setGambarMarker(e.target.checked)} />
          <span><span className="block font-medium">Tambahkan tiga kolom gambar marker</span><span className="block text-xs text-muted-foreground">Marker Pin, Marker Foto Sampul, dan Marker Khusus.</span></span>
        </label>
      </>}
      <DialogFooter>
        <Button variant="outline" onClick={onTutup}>Batal</Button>
        <Button data-testid="konfirmasi-ekspor-aset" onClick={() => onEkspor(format, {
          tata_letak: tataLetak, ...(excel ? { posisi_gambar: posisi, gambar_marker: gambarMarker } : {}),
        })}><Download className="h-4 w-4" /> Ekspor {excel ? "Excel" : "PDF"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
