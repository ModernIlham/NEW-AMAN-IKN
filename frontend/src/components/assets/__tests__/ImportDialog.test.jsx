import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { downloadFileWithProgress } from "../../../lib/downloadFile";
import ImportDialog from "../ImportDialog";

jest.mock("../../../lib/downloadFile", () => ({
  downloadFileWithProgress: jest.fn().mockResolvedValue(undefined),
}));

test("satu unduhan Excel mengirim .xlsm dan ikon info menunjukkan cara membuka blokir", () => {
  render(<ImportDialog activityId="kegiatan" open onClose={jest.fn()} onSuccess={jest.fn()} />);

  const tombolExcel = screen.getAllByRole("button", { name: /^Excel/ });
  expect(tombolExcel).toHaveLength(1);
  fireEvent.click(tombolExcel[0]);
  expect(downloadFileWithProgress).toHaveBeenCalledWith(
    expect.stringMatching(/\/templates\/xlsm$/),
    "template_import_aset.xlsm",
    { label: "Template Excel" }
  );

  expect(screen.queryByText("Unblock")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cara membuka template Excel" }));
  expect(screen.getByText("Unblock")).toBeVisible();
  expect(screen.getByText(/unduh langsung dari AMAN/)).toBeVisible();
  expect(screen.getByText(/Simpan sebagai .xlsx sebelum mengunggah/)).toBeVisible();
});
