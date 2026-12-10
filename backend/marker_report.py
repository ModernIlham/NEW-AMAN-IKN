"""Lembar dan laporan cetak marker khusus. ID tiang mengikat ringkasan dan daun."""
import base64
from xml.sax.saxutils import escape

from PIL import Image
from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Image as PdfImage, LongTable, Paragraph, TableStyle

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


def tulis_lembar_marker(ringkasan, rincian, tiang, galeri, posisi, judul, sel, baris_aset):
    for sheet, header, lebar in (
        (ringkasan, HEAD_TIANG, (14, 23, 23, 18, 18, 37, 13, 13, 22)),
        (rincian, HEAD_DAUN, (14, 17, 16, 10, 32, 13, 23, 18, 36, 16, 17)),
    ):
        sheet.freeze_panes(1, 1)
        sheet.set_landscape()
        sheet.set_tab_color("#1e40af")
        sheet.set_zoom(90)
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
            rincian.write_url(row_daun, 2, f"internal:'Data Aset'!C{baris_aset[aset['id']]}", sel, aset["asset_code"])
            sisipkan_gambar(rincian, row_daun, 10, gambar_daun(daun, galeri), posisi, sel, (110, 80))
            row_daun += 1
        row_tiang += 1
    if row_tiang == 1:
        for sheet in (ringkasan, rincian):
            sheet.merge_range(1, 0, 1, 5, "Tidak ada marker khusus pada hasil filter ini.", sel)
    else:
        ringkasan.autofilter(0, 0, row_tiang - 1, len(HEAD_TIANG) - 1)
        rincian.autofilter(0, 0, row_daun - 1, len(HEAD_DAUN) - 1)


def tabel_marker_khusus(tiang, galeri):
    kecil = ParagraphStyle("sel_marker", fontSize=7.4, leading=9.4, splitLongWords=True)
    kepala = ParagraphStyle("header_marker", parent=kecil, fontName="Helvetica-Bold", textColor=colors.white)

    def paragraf(v, s=kecil):
        return Paragraph(escape(str("—" if v in (None, "") else v).replace("\n", " ")[:300]), s)

    def tabel(head, rows, widths):
        result = LongTable([[paragraf(v, kepala) for v in head], *rows], colWidths=[w*mm for w in widths], repeatRows=1)
        result.setStyle(TableStyle([
            ("BACKGROUND", (0,0), (-1,0), colors.HexColor("#1e40af")),
            ("ROWBACKGROUNDS", (0,1), (-1,-1), [colors.white, colors.HexColor("#f8fafc")]),
            ("VALIGN", (0,0), (-1,-1), "MIDDLE"),
            ("GRID", (0,0), (-1,-1), .4, colors.HexColor("#e2e8f0")),
            ("TOPPADDING", (0,1), (-1,-1), 4), ("BOTTOMPADDING", (0,1), (-1,-1), 4),
        ]))
        return result

    ringkasan, detail = [], []
    for t in tiang:
        ringkasan.append([*[paragraf(v) for v in nilai_tiang(t)], PdfImage(t.gambar(galeri), 22*mm, 36*mm, kind="proportional")])
        for idx, (aset, nomor_aset, daun) in enumerate(t.daun, 1):
            detail.append([*[paragraf(v) for v in nilai_daun(t,idx,aset,nomor_aset,daun)],
                           PdfImage(gambar_daun(daun,galeri), 16*mm, 16*mm, kind="proportional")])
    return tabel(HEAD_TIANG, ringkasan, (18,32,33,28,28,55,19,19,25)), tabel(
        HEAD_DAUN, detail, (18,17,20,12,39,16,27,20,42,20,21))


def baris_pdf_marker(aset, koleksi_tiang, galeri, rentang_nup, *, gambar_marker=True):
    """Satu baris per tiang di irisan laporan, dengan data aset tanpa pengulangan."""
    bagian = {}
    for i, a in enumerate(aset):
        kunci = a["kunci_tiang"]
        bagian.setdefault(kunci if kunci else i, []).append(a)

    def unik(anggota, field):
        return list(dict.fromkeys(a[field] for a in anggota if a[field] not in ("", "-", None)))

    rows = []
    for kunci, anggota in bagian.items():
        daftar = koleksi_tiang.get(kunci)
        tiang = next(iter(daftar)) if daftar else None
        identitas = {}
        for a in anggota:
            kode = identitas.setdefault(a["category_label"], {})
            kode.setdefault(a["asset_code"], []).append(a["nup"])
        gambar = ""
        if tiang and gambar_marker:
            gambar = "data:image/png;base64," + base64.b64encode(tiang.gambar(galeri, skala=3).getvalue()).decode("ascii")
        kondisi = (
            (a["condition_badge"] or a["kondisi"], a["condition_badge_class"]) for a in anggota
        )
        status = ((a["status_badge"], a["status_badge_class"]) for a in anggota)
        rows.append({
            "id_tiang": tiang.identitas if tiang else "",
            "tiang": tiang.label_tiang if tiang else "",
            "gambar": gambar,
            "cover": next((a["photo_url"] for a in anggota if a["photo_url"]), ""),
            "stiker": next((a.get("stiker_url") for a in anggota if a.get("stiker_url")), ""),
            "identitas": [(kategori, [(kode, rentang_nup(nup)) for kode, nup in kelompok.items()])
                          for kategori, kelompok in identitas.items()],
            "nama": " & ".join(unik(anggota, "asset_name")) or "-",
            "merk": " & ".join(unik(anggota, "brand_model")),
            "tahun": ", ".join(unik(anggota, "year")),
            "nilai": f"{int(sum(a['nilai'] for a in anggota)):,}".replace(",", "."),
            "badges": list(dict.fromkeys((*kondisi, *status))),
            "status": ", ".join(unik(anggota, "status")),
            "detail": unik(anggota, "status_detail"),
            "detail_lines": [{"label": label, "value": value} for label, value in dict.fromkeys(
                (line["label"], line["value"]) for a in anggota for line in a.get("detail_lines", []))],
            "eselon": " · ".join(dict.fromkeys(
                a[k] for a in anggota for k in ("eselon1", "eselon2") if a.get(k))),
            "lokasi": " & ".join(unik(anggota, "location")) or "-",
            "pengguna": " & ".join(unik(anggota, "user")),
            "koordinat": f"{tiang.lat}, {tiang.lng}" if tiang and tiang.lat is not None and tiang.lng is not None
                         else " · ".join(unik(anggota, "coords")),
            "dokumen": " & ".join(unik(anggota, "kelengkapan")),
            "catatan": " & ".join(unik(anggota, "notes")),
        })
    return rows
