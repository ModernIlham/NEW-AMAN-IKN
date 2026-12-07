"""Lembar dan laporan cetak marker khusus. ID tiang mengikat ringkasan dan daun."""
from io import BytesIO
from xml.sax.saxutils import escape

from PIL import Image
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Image as PdfImage, LongTable, PageBreak, Paragraph, SimpleDocTemplate, Spacer, TableStyle

from marker_export import gambar_daun, informasi_daun

HEAD_TIANG = ("ID Tiang", "Skema", "Bentuk Tiang", "Latitude", "Longitude", "Lokasi",
              "Jumlah Aset", "Jumlah Daun", "Gambar Tiang")
HEAD_DAUN = ("ID Tiang", "No. Daun di Tiang", "Kode Aset", "NUP", "Nama Aset", "Daun per Aset",
             "Bentuk Daun", "Papan Tambahan", "Tulisan Papan", "Kondisi", "Gambar Daun")


def sisipkan_gambar(sheet, row, col, buffer, posisi, cell_format, ukuran, *, url=""):
    if posisi == "di_dalam":
        opts = {"cell_format": cell_format}
        if url:
            opts["url"] = url
        sheet.embed_image(row, col, buffer, opts)
    else:
        with Image.open(buffer) as image:
            px, py = image.size
        buffer.seek(0)
        scale = min(ukuran[0]/px, ukuran[1]/py)
        opts = {"x_scale": scale, "y_scale": scale, "x_offset": 3, "y_offset": 3, "object_position": 1}
        if url:
            opts["url"] = url
        sheet.write_blank(row, col, None, cell_format)
        sheet.insert_image(row, col, buffer, opts)


def nilai_tiang(tiang):
    return (tiang.identitas, tiang.skema.label, tiang.label_tiang,
            tiang.lat if tiang.lat is not None else "Belum ada titik",
            tiang.lng if tiang.lng is not None else "Belum ada titik", tiang.lokasi[:400],
            len(tiang.anggota), len(tiang.daun))


def nilai_daun(tiang, nomor, aset, nomor_aset, daun):
    return (tiang.identitas, nomor, aset["asset_code"], aset["NUP"], aset["asset_name"], nomor_aset,
            informasi_daun(daun), (daun.get("papan") or "—").capitalize(), daun.get("teksPapan", ""), aset["condition"])


def tulis_lembar_marker(ringkasan, rincian, tiang, galeri, posisi, judul, sel):
    for sheet, header, lebar in (
        (ringkasan, HEAD_TIANG, (14, 23, 23, 18, 18, 37, 13, 13, 22)),
        (rincian, HEAD_DAUN, (14, 17, 16, 10, 32, 13, 23, 18, 36, 16, 17)),
    ):
        sheet.freeze_panes(1, 1)
        sheet.set_landscape()
        sheet.fit_to_pages(1, 0)
        sheet.repeat_rows(0)
        sheet.set_paper(9)
        sheet.set_row(0, 31)
        sheet.set_column(0, 0, lebar[0])
        for i, w in enumerate(lebar[1:], 1):
            sheet.set_column(i, i, w)
        sheet.write_row(0, 0, header, judul)

    row_daun = 1
    row_tiang = 1
    for t in tiang:
        ringkasan.write_row(row_tiang, 0, nilai_tiang(t), sel)
        ringkasan.set_row(row_tiang, 132)
        sisipkan_gambar(ringkasan, row_tiang, 8, t.gambar(galeri), posisi, sel, (146, 170))
        ringkasan.write_url(row_tiang, 0, f"internal:'{rincian.name}'!A{row_daun + 1}", sel, t.identitas)
        for urutan, (aset, nomor_aset, daun) in enumerate(t.daun, 1):
            rincian.set_row(row_daun, 65)
            rincian.write_row(row_daun, 0, nilai_daun(t, urutan, aset, nomor_aset, daun), sel)
            rincian.write_url(row_daun, 0, f"internal:'{ringkasan.name}'!A{row_tiang + 1}", sel, t.identitas)
            sisipkan_gambar(rincian, row_daun, 10, gambar_daun(daun, galeri), posisi, sel, (110, 80))
            row_daun += 1
        row_tiang += 1
    ringkasan.autofilter(0, 0, row_tiang - 1, len(HEAD_TIANG) - 1)
    rincian.autofilter(0, 0, row_daun - 1, len(HEAD_DAUN) - 1)


def pdf_marker_khusus(tiang, galeri):
    buf = BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=10*mm, rightMargin=10*mm,
                            topMargin=10*mm, bottomMargin=12*mm)
    judul = ParagraphStyle("judul_marker", fontName="Helvetica-Bold", fontSize=15, leading=18)
    kecil = ParagraphStyle("sel_marker", fontSize=7.4, leading=9.4, splitLongWords=True)
    kepala = ParagraphStyle("header_marker", parent=kecil, fontName="Helvetica-Bold", textColor=colors.white)

    def paragraf(v, s=kecil):
        return Paragraph(escape(str("—" if v in (None, "") else v).replace("\n", " ")[:300]), s)

    def tabel(head, rows, widths):
        result = LongTable([[paragraf(v, kepala) for v in head], *rows], colWidths=[w*mm for w in widths], repeatRows=1)
        result.setStyle(TableStyle([
            ("BACKGROUND", (0,0), (-1,0), colors.HexColor("#164e63")),
            ("ROWBACKGROUNDS", (0,1), (-1,-1), [colors.white, colors.HexColor("#f1f5f9")]),
            ("VALIGN", (0,0), (-1,-1), "MIDDLE"),
            ("GRID", (0,0), (-1,-1), .4, colors.HexColor("#cbd5e1")),
            ("TOPPADDING", (0,1), (-1,-1), 4), ("BOTTOMPADDING", (0,1), (-1,-1), 4),
        ]))
        return result

    ringkasan, detail = [], []
    for t in tiang:
        ringkasan.append([*[paragraf(v) for v in nilai_tiang(t)], PdfImage(t.gambar(galeri), 22*mm, 36*mm, kind="proportional")])
        for idx, (aset, nomor_aset, daun) in enumerate(t.daun, 1):
            detail.append([*[paragraf(v) for v in nilai_daun(t,idx,aset,nomor_aset,daun)],
                           PdfImage(gambar_daun(daun,galeri), 16*mm, 16*mm, kind="proportional")])
    konten = [
        Paragraph("Laporan Marker Khusus", judul),
        Spacer(1, 3*mm),
        paragraf("Ringkasan per tiang. ID Tiang menautkan setiap daun dengan kode aset dan NUP pada bagian rincian."),
        Spacer(1, 2*mm),
        tabel(HEAD_TIANG, ringkasan, (18,32,33,28,28,55,19,19,25)),
        PageBreak(),
        Paragraph("Rincian Daun dan Aset", judul),
        Spacer(1, 3*mm),
        tabel(HEAD_DAUN, detail, (18,17,20,12,39,16,27,20,42,20,21)),
    ]

    def nomor(canvas, _doc):
        canvas.setFont("Helvetica", 8)
        canvas.drawRightString(doc.pagesize[0] - 10*mm, 6*mm, str(canvas.getPageNumber()))

    doc.build(konten, onFirstPage=nomor, onLaterPages=nomor)
    return buf.getvalue()
