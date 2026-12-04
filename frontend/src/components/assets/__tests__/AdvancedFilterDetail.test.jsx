import { fireEvent, render, screen } from "@testing-library/react";
import axios from "axios";
import AdvancedFilter from "../AdvancedFilter";
import { useAssetFilters } from "@/hooks/useAssetFilters";

jest.mock("axios");

function Uji() {
  const f = useAssetFilters({ activityId: "keg" });
  const url = f.buildFilterParams(new URLSearchParams()).toString();
  return <>
    <output data-testid="query-filter">{url}</output>
    <AdvancedFilter isOpen filters={f.filters} filterOptions={f.filterOptions} opsiEselon={f.opsiEselon}
      onFilterChange={f.handleAdvancedFilterChange} onReset={f.resetAdvancedFilters} activeFilterCount={f.activeFilterCount} />
  </>;
}

test("memilih pegawai memfilter tepat menurut NIP dan menghapus filter manual sebelumnya", async () => {
  axios.get.mockResolvedValue({ data: { items: [
    { id: "i-1", nama: "Nama Sama", nip: "00123" },
    { id: "i-2", nama: "Nama Sama", nip: "001234" },
  ] } });
  render(<Uji />);
  const input = screen.getByTestId("filter-user");
  fireEvent.change(input, { target: { value: "Nama berbeda" } });
  fireEvent.blur(input);
  fireEvent.click(screen.getByTestId("filter-pilih-pegawai"));
  expect(screen.getByTestId("filter-pilih-pegawai-kelompok-eksternal")).toBeVisible();
  expect(screen.getByTestId("filter-pilih-pegawai-kelompok-pihak_ketiga")).toBeVisible();
  fireEvent.click(await screen.findByTestId("filter-pilih-pegawai-opt-00123"));
  expect(screen.getByTestId("query-filter")).toHaveTextContent(/^pegawai_nip=00123$/);
  fireEvent.click(screen.getByRole("button", { name: "Lepas pegawai terpilih" }));
  expect(screen.getByTestId("query-filter")).toBeEmptyDOMElement();
});

test("filter ukuran, PSP, dan tanggal garansi berbagi query dan reset", () => {
  render(<Uji />);
  fireEvent.click(screen.getByTestId("filter-ukuran-stiker"));
  fireEvent.click(screen.getByText("Besar"));
  fireEvent.keyDown(document.activeElement, { key: "Escape", code: "Escape" });
  const psp = screen.getByTestId("filter-nomor-psp");
  fireEvent.change(psp, { target: { value: "KEP/1" } });
  fireEvent.blur(psp);
  fireEvent.change(screen.getByTestId("filter-garansi-sampai"), { target: { value: "2027-12-31" } });
  const query = new URLSearchParams(screen.getByTestId("query-filter").textContent);
  expect(query.get("stiker_ukuran")).toBe("Besar");
  expect(query.get("nomor_psp")).toBe("KEP/1");
  expect(query.get("garansi_sampai")).toBe("2027-12-31");
  fireEvent.click(screen.getByTestId("filter-reset-btn"));
  expect(screen.getByTestId("query-filter")).toBeEmptyDOMElement();
});

test.each(["eksternal", "pihak_ketiga"])("memilih orang dari kelompok %s", async (kelompok) => {
  axios.get.mockImplementation(async (_url, config) => ({ data: { items: config?.params?.kelompok === kelompok
    ? [{ id: "luar", nama: "Nama Mitra", nip: "09001" }] : [] } }));
  render(<Uji />);
  fireEvent.click(screen.getByTestId("filter-pilih-pegawai"));
  fireEvent.click(screen.getByTestId("filter-pilih-pegawai-kelompok-" + kelompok));
  fireEvent.click(await screen.findByTestId("filter-pilih-pegawai-luar-opt-luar"));
  expect(screen.getByTestId("query-filter")).toHaveTextContent(/^pegawai_nip=09001$/);
});
