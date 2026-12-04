import React, { memo } from "react";
import { X, Check, UserRoundSearch } from "lucide-react";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { OptimizedInput } from "../ui/optimized-input";
import FilterMultiSelect, { ringkasTerpilih } from "./FilterMultiSelect";
import TombolPilihPengguna from "@/components/pegawai/TombolPilihPengguna";
import { PENGGUNA_MELEKAT_OPTIONS, TEMUAN_PENCATATAN_OPTIONS } from "./InventoryFieldSheet";
import { OPERASIONAL_JENIS_OPTIONS } from "@/lib/jenisOperasional";
import { UKURAN_STIKER } from "@/lib/stikerAset";

// Pilihan tetap status inventarisasi — daftar kuratif (bukan nilai distinct
// dari data) supaya status yang belum pernah dipakai tetap bisa disaring.
const OPSI_INVENTARISASI = [
  "Belum Diinventarisasi", "Ditemukan", "Tidak Ditemukan", "Berlebih", "Sengketa",
];

// Chip filter aktif untuk filter multi-pilih — urutan sama dengan panelnya.
const CHIP_MULTI = [
  { field: "condition", prefix: "Kondisi", testid: "badge-remove-condition" },
  { field: "status", prefix: "Status", testid: "badge-remove-status" },
  { field: "location", prefix: "Lokasi", testid: "badge-remove-location" },
  { field: "eselon1", prefix: "Es.I", tone: "violet", testid: "badge-remove-eselon1" },
  { field: "eselon2", prefix: "Es.II", tone: "violet", testid: "badge-remove-eselon2" },
  { field: "eselon3", prefix: "Es.III", tone: "violet", testid: "badge-remove-eselon3" },
  { field: "eselon4", prefix: "Es.IV", tone: "violet", testid: "badge-remove-eselon4" },
  { field: "eselon5", prefix: "Es.V", tone: "violet", testid: "badge-remove-eselon5" },
  { field: "stiker", prefix: "Stiker", testid: "badge-remove-stiker" },
  { field: "inventoryStatus", prefix: "Inventarisasi", tone: "amber", testid: "badge-remove-inventory" },
  { field: "melekatKe", prefix: "Melekat ke", tone: "violet", testid: "badge-remove-melekat" },
  { field: "operasional", prefix: "Operasional", tone: "violet", testid: "badge-remove-operasional" },
  { field: "ukuranStiker", prefix: "Ukuran stiker", testid: "badge-remove-ukuran-stiker" },
  { field: "temuanPencatatan", prefix: "Temuan", tone: "amber", testid: "badge-remove-temuan" },
];

// Chip filter aktif — kompak & theme-aware. Tombol X memakai min-h-0/min-w-0
// agar tidak digelembungkan aturan tap-target 44px global (≤1023px), dan warna
// punya varian dark: sehingga tak jadi pil putih mencolok di mode gelap.
const BADGE_TONES = {
  blue: "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-300 dark:border-blue-800",
  violet: "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-900/30 dark:text-violet-300 dark:border-violet-800",
  amber: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800",
};
function FilterBadge({ tone = "blue", children, onRemove, testid }) {
  return (
    <span className={`inline-flex items-center gap-1 h-6 pl-2 pr-0.5 rounded-full border text-[10px] font-medium max-w-full ${BADGE_TONES[tone]}`}>
      <span className="truncate">{children}</span>
      <button
        type="button"
        onClick={onRemove}
        data-testid={testid}
        aria-label="Hapus filter"
        className="min-h-0 min-w-0 inline-flex items-center justify-center w-4 h-4 rounded-full flex-shrink-0 hover:bg-black/10 dark:hover:bg-white/15"
      >
        <X className="w-3 h-3" />
      </button>
    </span>
  );
}

function BagianFilter({ judul, children }) {
  return (
    <fieldset className="min-w-0 rounded-lg border border-border px-3 pb-3 pt-1">
      <legend className="px-1 text-xs font-semibold text-foreground">{judul}</legend>
      <div className="grid grid-cols-2 gap-x-2.5 gap-y-2">{children}</div>
    </fieldset>
  );
}

const labelFilter = "mb-1 block text-xs text-muted-foreground";
const gayaInput = "h-9 w-full min-w-0 px-2 text-xs";
const afiks = (nama) => `filter-${nama}`;

// ============================================================================
// ADVANCED FILTER - Controlled component for filter panel + active badges
// Receives all state from parent's useReducer, no internal state.
// ============================================================================
const AdvancedFilter = memo(({
  isOpen,
  onClose,
  filters,           // { condition, status, location, stiker, priceMin, priceMax, nomorSpm, perolehanDari, eselon1, eselon2 }
  filterOptions,     // { conditions, statuses, locations, stiker_statuses, … }
  opsiEselon,        // { eselon1s … eselon5s } — sudah menyempit bertingkat
  onFilterChange,    // (field, value) => void
  onReset,           // () => void
  activeFilterCount,
  filterCategory,
  onCategoryReset,   // () => void
}) => {
  const pilih = (field, label, opsi, testid, lebar = "") => (
    <div key={field} className={`min-w-0 ${lebar}`}>
      <Label className={labelFilter}>{label}</Label>
      <FilterMultiSelect label={label} opsi={opsi || []} terpilih={filters[field] || []}
        onChange={nilai => onFilterChange(field, nilai)} testid={testid} tinggi="h-9" />
    </div>
  );
  const teks = (field, label, testid, placeholder, lebar = "") => (
    <div className={`min-w-0 ${lebar}`}>
      <Label className={labelFilter} htmlFor={testid}>{label}</Label>
      <OptimizedInput id={testid} name={field} value={filters[field] || ""}
        onChange={e => onFilterChange(field, e.target.value)} placeholder={placeholder}
        maxLength={200} className={gayaInput} debounceMs={400} data-testid={testid} />
    </div>
  );
  const rentang = (label, batas, jenis = "date") => (
    <div className="col-span-2 min-w-0">
      <Label className={labelFilter}>{label}</Label>
      <div className="grid grid-cols-2 gap-2">
        {batas.map(([field, nama, testid]) => {
          const props = { className: gayaInput, name: field, value: filters[field] || "", "aria-label": `${label} ${nama}`,
            onChange: e => onFilterChange(field, e.target.value), "data-testid": testid };
          return jenis === "date"
            ? <input key={field} type="date" {...props} className={`${gayaInput} rounded-md border border-input bg-background`} />
            : <OptimizedInput key={field} type="number" {...props} placeholder={nama} debounceMs={400} />;
        })}
      </div>
    </div>
  );
  const pilihPegawai = (orang) => onFilterChange("pegawai", {
    nama: String(orang.nama || "").trim(), nip: String(orang.nip || "").trim(),
  });
  const pegawai = filters.pegawai;

  return (
    <>
      {isOpen && (
        <div className="mt-1 space-y-2 border-t pt-2" data-testid="advanced-filter-panel">
          <div className="grid max-h-[min(60dvh,34rem)] grid-cols-1 items-start gap-2.5 overflow-y-auto overscroll-contain sm:grid-cols-2 xl:grid-cols-3">
            <BagianFilter judul="Pengguna dan penempatan">
              <div className="col-span-2 min-w-0 flex items-end gap-1.5">
                {pegawai ? (
                  <div className="min-w-0 flex-1">
                    <Label className={labelFilter}>Pegawai terpilih</Label>
                    <div className="flex h-9 items-center gap-1 rounded-md border border-input px-2 text-xs">
                      <UserRoundSearch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate" title={pegawai.nama}>{pegawai.nama || pegawai.nip}</span>
                      <button type="button" aria-label="Lepas pegawai terpilih" onClick={() => onFilterChange("pegawai", null)}
                        className="min-h-0 min-w-0 rounded p-0.5 hover:bg-accent">
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ) : teks("user", "Nama pengguna", "filter-user", "Nama pemegang", "flex-1")}
                <TombolPilihPengguna onPilih={pilihPegawai} terpilihNip={pegawai?.nip} testId="filter-pilih-pegawai" untukFilter />
              </div>
              {!pegawai && teks("penggunaNip", "NIK/NIP pengguna", "filter-pengguna-nip", "NIK/NIP", "col-span-2")}
              {pilih("melekatKe", "Melekat ke", PENGGUNA_MELEKAT_OPTIONS, "filter-melekat-ke")}
              {pilih("operasional", "Jenis operasional", OPERASIONAL_JENIS_OPTIONS, "filter-operasional")}
              {teks("jabatanPengguna", "Jabatan pengguna", "filter-jabatan", "Cari jabatan", "col-span-2")}
              {pilih("location", "Lokasi", filterOptions.locations, "filter-location")}
              {["I", "II", "III", "IV", "V"].map((romawi, i) => {
                const field = `eselon${i + 1}`;
                const opsi = opsiEselon?.[`${field}s`];
                return (opsi?.length || filters[field]?.length)
                  ? pilih(field, `Eselon ${romawi}`, opsi, afiks(field)) : null;
              })}
            </BagianFilter>
            <BagianFilter judul="Status dan inventarisasi">
              {pilih("condition", "Kondisi", filterOptions.conditions, "filter-condition")}
              {pilih("status", "Status aset", filterOptions.statuses, "filter-status")}
              {pilih("stiker", "Status stiker", filterOptions.stiker_statuses, "filter-stiker")}
              {pilih("ukuranStiker", "Ukuran stiker", UKURAN_STIKER, "filter-ukuran-stiker")}
              {pilih("inventoryStatus", "Inventarisasi", OPSI_INVENTARISASI, "filter-inventory-status")}
              {pilih("temuanPencatatan", "Temuan pencatatan", TEMUAN_PENCATATAN_OPTIONS, "filter-temuan-pencatatan", "col-span-2")}
            </BagianFilter>
            <BagianFilter judul="Dokumen, perolehan, dan garansi">
              {teks("nomorPsp", "Nomor PSP", "filter-nomor-psp", "Cari nomor SK PSP")}
              {teks("nomorSpm", "Nomor SPM", "filter-nomor-spm", "Cari nomor SPM")}
              {teks("perolehanDari", "Perolehan dari", "filter-perolehan-dari", "Sumber")}
              {teks("jenisGaransi", "Jenis garansi", "filter-jenis-garansi", "mis. Pabrikan")}
              {rentang("Garansi berakhir (dari – sampai)", [["garansiDari", "dari", "filter-garansi-dari"], ["garansiSampai", "sampai", "filter-garansi-sampai"]])}
              {rentang("Tanggal beli (dari – sampai)", [["dateFrom", "dari", "filter-date-from"], ["dateTo", "sampai", "filter-date-to"]])}
              {rentang("Harga (Rp)", [["priceMin", "Minimum", "filter-price-min"], ["priceMax", "Maksimum", "filter-price-max"]], "number")}
            </BagianFilter>
          </div>
          <div className="flex items-center justify-between pt-1">
            <Button variant="ghost" size="sm" className="text-xs text-muted-foreground" onClick={onReset} data-testid="filter-reset-btn">
              <X className="mr-1 h-3 w-3" />Reset Semua
            </Button>
            <Button variant="outline" size="sm" className="text-xs" onClick={onClose} data-testid="filter-done-btn">
              <Check className="mr-1 h-3 w-3" />Selesai
            </Button>
          </div>
        </div>
      )}

      {/* Active Filter Badges */}
      {activeFilterCount > 0 && !isOpen && (
        <div className="flex items-center gap-1.5 flex-wrap pt-2 border-t" data-testid="active-filter-badges">
          <span className="text-[10px] text-muted-foreground flex-shrink-0">Filter aktif:</span>
          {/* Kategori kini boleh lebih dari satu — SATU chip yang menyebut
              seluruh nilainya, sama seperti chip filter multi lainnya. Tombol
              × melepas seluruh filter kategori; melepas satu nilai dilakukan
              di dropdown-nya. */}
          {(filterCategory || []).length > 0 && (
            <FilterBadge onRemove={onCategoryReset} testid="badge-remove-category">
              Kategori: {ringkasTerpilih(filterCategory, "")}
            </FilterBadge>
          )}
          {/* Filter multi-pilih: SATU chip per filter yang menyebut seluruh
              nilainya. Satu chip per NILAI akan meledak jadi belasan pil
              ketika enam lokasi dicentang — barisnya lebih panjang daripada
              daftar asetnya sendiri di layar HP. Tombol × melepas seluruh
              filter itu; melepas satu nilai dilakukan di panelnya. */}
          {CHIP_MULTI.map(({ field, prefix, tone, testid }) => {
            const nilai = filters[field] || [];
            if (!nilai.length) return null;
            return (
              <FilterBadge key={field} tone={tone} onRemove={() => onFilterChange(field, [])} testid={testid}>
                {prefix}: {nilai.join(", ")}
              </FilterBadge>
            );
          })}
          {(filters.priceMin || filters.priceMax) && (
            <FilterBadge onRemove={() => { onFilterChange("priceMin", ""); onFilterChange("priceMax", ""); }} testid="badge-remove-price">Harga: {filters.priceMin || '0'} - {filters.priceMax || '\u221e'}</FilterBadge>
          )}
          {filters.nomorSpm && (
            <FilterBadge onRemove={() => onFilterChange("nomorSpm", "")} testid="badge-remove-spm">SPM: {filters.nomorSpm}</FilterBadge>
          )}
          {filters.perolehanDari && (
            <FilterBadge onRemove={() => onFilterChange("perolehanDari", "")} testid="badge-remove-perolehan">Perolehan: {filters.perolehanDari}</FilterBadge>
          )}
          {filters.user && (
            <FilterBadge tone="violet" onRemove={() => onFilterChange("user", "")} testid="badge-remove-user">Pengguna: {filters.user}</FilterBadge>
          )}
          {filters.penggunaNip && (
            <FilterBadge tone="violet" onRemove={() => onFilterChange("penggunaNip", "")} testid="badge-remove-pengguna-nip">NIK/NIP: {filters.penggunaNip}</FilterBadge>
          )}
          {pegawai && (
            <FilterBadge tone="violet" onRemove={() => onFilterChange("pegawai", null)} testid="badge-remove-pegawai">
              Pegawai: {pegawai.nama || pegawai.nip}
            </FilterBadge>
          )}
          {[["nomorPsp", "PSP", "psp"], ["jabatanPengguna", "Jabatan", "jabatan"], ["jenisGaransi", "Jenis garansi", "jenis-garansi"]]
            .filter(([field]) => filters[field]).map(([field, label, id]) => (
              <FilterBadge key={field} onRemove={() => onFilterChange(field, "")} testid={`badge-remove-${id}`}>
                {label}: {filters[field]}
              </FilterBadge>
            ))}
          {(filters.garansiDari || filters.garansiSampai) && (
            <FilterBadge onRemove={() => { onFilterChange("garansiDari", ""); onFilterChange("garansiSampai", ""); }} testid="badge-remove-garansi">
              Garansi: {filters.garansiDari || "…"} – {filters.garansiSampai || "…"}
            </FilterBadge>
          )}
          {(filters.dateFrom || filters.dateTo) && (
            <FilterBadge onRemove={() => { onFilterChange("dateFrom", ""); onFilterChange("dateTo", ""); }} testid="badge-remove-date">Tanggal: {filters.dateFrom || '…'} – {filters.dateTo || '…'}</FilterBadge>
          )}
          <button
            type="button"
            onClick={onReset}
            className="min-h-0 min-w-0 text-[10px] text-red-500 hover:text-red-700 underline flex-shrink-0 ml-0.5"
            data-testid="badge-clear-all"
          >
            Hapus semua
          </button>
        </div>
      )}
    </>
  );
});

AdvancedFilter.displayName = "AdvancedFilter";

export default AdvancedFilter;
