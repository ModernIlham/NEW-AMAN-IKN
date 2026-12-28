"""Penunjukan internal pada lampiran BAST. Identitas berlaku pada tanggal BAST."""
from datetime import date
from xml.sax.saxutils import escape

from fastapi import HTTPException

from bast_pasal import baris_pj_tambahan, label_unit, rujukan_pasal1
from identitas_bast import nomor_baku, pegawai_satker
from pejabat_utils import (
    jabatan_kapasitas_kpb, pejabat_berlaku_untuk_peran, penandatangan_kpb,
    peran_penyerah_bast,
)

JENIS = frozenset({"penggunaan_melekat", "operasional_unit"})
PERAN = "kuasa_pengguna_barang"


def _teks(x):
    return " ".join(str(x or "").split())


def _identitas(p):
    return _teks(p.get("nip")), _teks(p.get("nama")).casefold()


async def siapkan(database, payload, kode, tanggal, aset):
    """Sebelum pemesanan nomor, pastikan orang dan peran tepat di satker penerbit."""
    if payload.jenis not in JENIS or payload.revisi_mode == "mencabut":
        raise HTTPException(400, "SPPBMN hanya untuk penyerahan perorangan atau operasional.")
    if not kode:
        raise HTTPException(400, "Satker penerbit SPPBMN belum diketahui.")
    try:
        if date.fromisoformat(tanggal).isoformat() != tanggal:
            raise ValueError
    except ValueError:
        raise HTTPException(400, "Tanggal penunjukan tidak sah.") from None
    kegiatan = list({a["activity_id"] for a in aset if a.get("activity_id")})
    if kegiatan:
        induk = await database.inventory_activities.find(
            {"id": {"$in": kegiatan}}, {"_id": 0, "kode_satker": 1}).to_list(None)
        if len(induk) != len(kegiatan) or any(_teks(i.get("kode_satker")) != kode for i in induk):
            raise HTTPException(400, "Seluruh kegiatan untuk SPPBMN harus berasal dari satu satker penerbit.")
    if any(a.get("kode_satker") and _teks(a["kode_satker"]) != kode for a in aset):
        raise HTTPException(400, "Aset SPPBMN harus berada dalam kewenangan satker penerbit.")
    pejabat = await database.pejabat.find({"kode_satker": kode}, {"_id": 0}).to_list(None)
    calon = pejabat_berlaku_untuk_peran(pejabat, PERAN, tanggal)
    if not calon:
        raise HTTPException(400, "Lengkapi KPB aktif satker pada tanggal BAST di Referensi Pejabat.")
    utama = calon[0]
    if any(_teks(p.get("berlaku_mulai")) == _teks(utama.get("berlaku_mulai")) and
           _identitas(p) != _identitas(utama) for p in calon[1:]):
        raise HTTPException(400, "Ada lebih dari satu KPB dengan awal masa tugas yang sama. Periksa Referensi Pejabat.")
    kpb = penandatangan_kpb({}, [utama], tanggal)
    if "-" in _identitas(kpb):
        raise HTTPException(400, "Nama dan nomor identitas KPB wajib lengkap untuk SPPBMN.")
    # Spesimen tersimpan bukan persetujuan atas surat penunjukan baru.
    kpb.pop("ttd_file_id", None)
    kpb["sk_nomor"] = _teks(utama.get("sk_nomor"))
    pertama = payload.pihak_pertama
    if payload.penyerah_atas_nama_kpb:
        sah = [p for peran in peran_penyerah_bast() if peran != PERAN
               for p in pejabat_berlaku_untuk_peran(pejabat, peran, tanggal)]
        if (not pertama or not _teks(pertama.nip) or _teks(pertama.nip) == kpb["nip"]
                or _identitas(pertama.model_dump()) not in {_identitas(p) for p in sah}):
            raise HTTPException(400, "Pilih pejabat penyerah a.n. KPB yang berlaku pada tanggal BAST.")
    elif pertama and _teks(pertama.nama) and _identitas(pertama.model_dump()) not in {
            _identitas(kpb), _identitas(utama)}:
        raise HTTPException(400, "Penyerah berbeda dengan KPB aktif. Gunakan KPB otomatis atau penyerah a.n. KPB.")

    if payload.kapasitas_penerima == "unit_kerja":
        # Objek penunjukan adalah unit. Validasi wakil dan petugas per NUP
        # dilakukan sebelum booking, juga untuk BAST tanpa lampiran ini.
        return {"kpb": kpb, "nomor": _teks(payload.nomor_sppbmn),
                "dasar": _teks(payload.dasar_sppbmn), "tujuan": _teks(payload.tujuan_sppbmn)}

    tambahan = [p for p in payload.penanggung_jawab_tambahan or [] if _teks(p.nama)]
    if tambahan and payload.jenis != "operasional_unit":
        raise HTTPException(400, "Penanggung jawab tambahan hanya untuk penyerahan operasional.")
    orang = [payload.pihak_kedua, *tambahan]
    nomor = [nomor_baku(p.nip) for p in orang]
    if any(n in ("", "-") for n in nomor):
        raise HTTPException(400, "Lengkapi NIP/NIK setiap penerima SPPBMN dari Master Pegawai.")
    if nomor_baku(kpb["nip"]) in nomor or (payload.penyerah_atas_nama_kpb and nomor_baku(pertama.nip) in nomor):
        raise HTTPException(400, "KPB dan penyerah tidak dapat menunjuk diri sendiri sebagai penerima.")
    if len(set(nomor)) != len(nomor):
        raise HTTPException(400, "Satu penerima cukup dicantumkan sekali. Gabungkan pilihan barangnya.")
    master = await pegawai_satker(database, kode, [p.model_dump() for p in orang])
    for i, (pegawai, alasan) in enumerate(master):
        if alasan:
            label = f"Penanggung jawab {i}" if i else "Penerima utama"
            raise HTTPException(400, f"{label} — {alasan}")
        # PDF, e-sign dan rencana penugasan harus memakai identitas yang sama.
        orang[i].nama = pegawai["nama"].strip()
        orang[i].nip = str(pegawai["nip"]).strip()
        orang[i].pegawai_id = str(pegawai.get("id") or "")
    return {"kpb": kpb, "nomor": _teks(payload.nomor_sppbmn),
            "dasar": _teks(payload.dasar_sppbmn), "tujuan": _teks(payload.tujuan_sppbmn)}


def peserta(bast, signers, penyata):
    """Tambah satu slot KPB, serta slot SPTJ untuk PJ yang tidak meneken BAST."""
    if bast.get("sppbmn"):
        kpb = bast["sppbmn"]["kpb"]
        kandidat = [s for s in signers if _identitas(s) == _identitas(kpb)]
        if len(kandidat) != 1:
            raise HTTPException(409, "Penanda tangan KPB tidak cocok dengan SPPBMN.")
        kandidat[0]["jumlah_ttd"] += 1
    elif bast.get("kapasitas_penerima") != "unit_kerja":
        return signers
    for p in penyata:
        if not any(_identitas(p) == _identitas(s) for s in signers):
            signers.append({"nama": p["nama"], "nip": p["nip"],
                            "jabatan": p.get("jabatan") or "Penanggung jawab", "jumlah_ttd": 1})
    return signers


def cek_posisi(aturan, signer, utama, tambahan):
    """SPPBMN berada pada akhir paket. Halaman terakhir memuat blok KPB."""
    if not aturan:
        return
    halaman = [p.get("halaman") for p in [utama, *(tambahan or [])] if isinstance(p, dict)]
    awal, akhir = aturan["awal"], aturan["akhir"]
    if not isinstance(utama, dict) or any(not isinstance(h, int) or h < 1 or h > akhir for h in halaman):
        raise HTTPException(400, "Tempatkan tanda tangan pada halaman dokumen yang sesuai.")
    pada_surat = [h for h in halaman if h >= awal]
    if signer.get("signer_id") == aturan["kpb_id"]:
        if sorted(halaman) != [aturan["bast"], akhir]:
            raise HTTPException(400, f"KPB wajib menandatangani BAST di halaman {aturan['bast']} dan SPPBMN di halaman {akhir}.")
    elif pada_surat:
        raise HTTPException(400, f"Mulai halaman {awal} khusus SPPBMN. Hanya KPB yang menandatangani.")


def penanda(halaman, kunci):
    """Catat halaman cetak sebenarnya setelah pemenggalan tabel dan blok tanda tangan."""
    from reportlab.platypus import Flowable

    class PenandaHalaman(Flowable):
        def draw(self):
            halaman[kunci] = self.canv.getPageNumber()

    return PenandaHalaman()


def lampiran(bast, settings, lebar, gaya, tabel, urut, halaman, *, draf=False):
    """Satu surat kolektif. Nomor barang berasal dari tabel yang benar-benar dicetak."""
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.platypus import PageBreak, Paragraph, Spacer
    from pegawai_utils import baris_identitas_ttd, nomor_identitas_berlabel
    from routes.reports import (_fmt_tanggal_id, _kop_surat_flowables, _signature_block,
                                _tempat_tanggal_laporan, _title_block)

    surat = bast["sppbmn"]
    kpb = surat["kpb"]
    penerima = bast["pihak_kedua"]
    unit = bast["jenis"] == "operasional_unit"
    nomor = escape(bast.get("nomor") or "…………")
    tanggal = _fmt_tanggal_id(bast["tanggal"])
    teks = ParagraphStyle("IsiSPPBMN", parent=gaya, fontSize=10, leading=13, spaceAfter=5)

    def isi(kalimat):
        return Paragraph(kalimat, teks)

    el = [PageBreak(), penanda(halaman, "awal"), *_kop_surat_flowables(settings, lebar)]
    el.extend(_title_block("SURAT PENUNJUKAN PENGGUNAAN BARANG MILIK NEGARA\n(SPPBMN)",
                           nomor=escape(surat["nomor"]),
                           subjudul=f"Lampiran BAST Nomor {nomor} tanggal {tanggal}"))
    if draf:
        el.append(isi("<b>DRAF — Belum disahkan oleh KPB.</b>"))
        if not kpb.get("nip"):
            el.append(isi("Identitas penanda tangan dikosongkan karena data penunjukan belum terverifikasi."))
    if bast.get("direvisi_oleh"):
        status = "DICABUT" if bast.get("direvisi_mode") == "mencabut" else "DIGANTI"
        el.append(isi(f"<b>ARSIP — PENUNJUKAN TELAH {status} BERSAMA BAST ASAL.</b>"))
    if bast.get("revisi_dari"):
        asal = escape(bast.get("revisi_dari_nomor") or "terdahulu")
        el.append(isi(f"Koreksi atas BAST {asal}. Penggantian berlaku setelah BAST revisi disahkan."))
    dasar = [f"SK KPB Nomor {kpb['sk_nomor']}"] if kpb["sk_nomor"] else []
    if surat["dasar"]:
        dasar.append(surat["dasar"])
    if dasar:
        el.append(isi("<b>Dasar penunjukan</b> · " + " dan ".join(map(escape, dasar))))
    kapasitas = jabatan_kapasitas_kpb(kpb)
    kolektif = bast.get("kapasitas_penerima") == "unit_kerja"
    if kolektif:
        from penugasan_unit import PERAN
        nama_unit = escape(bast["unit_kerja_penerima"])
        el.append(isi(f"Saya, <b>{escape(kpb['nama'])}</b>, selaku {kapasitas} pada satuan kerja "
                      f"{escape(bast['kode_satker'])}, menunjuk <b>{nama_unit}</b> sebagai unit kerja "
                      "yang bertanggung jawab atas penggunaan operasional BMN dalam daftar surat ini."))
        el.append(isi("Pimpinan unit mengoordinasikan penggunaan, pengamanan, pemeliharaan dan pelaporan "
                      "sesuai kewenangannya. Penerimaan atas nama unit tidak dengan sendirinya "
                      "menjadikan pimpinan sebagai pemegang fisik barang."))
        petugas = baris_pj_tambahan(bast.get("penanggung_jawab_tambahan"), bast["aset"])
        if petugas:
            el.append(isi("<b>Penugasan pegawai</b> • Nomor urut mengacu pada kode barang dan NUP dalam tabel di bawah."))
        for p in petugas:
            tugas = PERAN[p["peran_unit"]]
            cakupan = rujukan_pasal1(p["aset"], urut)
            lokasi = label_unit(p)
            el.append(isi(f"<b>{p['no']}. {escape(p['nama'])}</b> · "
                          + escape(nomor_identitas_berlabel(p["nip"]) or "")
                          + (" · " + escape(lokasi) if lokasi != "-" else "")
                          + f"<br/>{tugas} untuk BMN nomor {cakupan}."))
        if any(p["peran_unit"] == "koordinator" for p in petugas):
            el.append(isi("Koordinator memantau penggunaan bersama, pencatatan pemegang fisik serta "
                          "pelaporan kondisi barang. Cakupan koordinasi tidak menetapkan penguasaan fisik."))
        if any(p["peran_unit"] == "operasional" for p in petugas):
            el.append(isi("PJ operasional menjaga dan memelihara BMN sesuai pembagian, melaporkan "
                          "kehilangan atau kerusakan dan menyerahkan kembali barang saat tugas berakhir."))
        el.append(isi("BMN tanpa PJ operasional tetap dalam tanggung jawab unit kerja. "
                      "Setiap perubahan penugasan dicatat sesuai prosedur satuan kerja."))
    else:
        el.append(isi(f"Saya, <b>{escape(kpb['nama'])}</b>, selaku {kapasitas} pada satuan kerja "
                      f"{escape(bast['kode_satker'])}, menunjuk pegawai berikut untuk menggunakan dan "
                      "menjaga BMN dalam pelaksanaan tugas kedinasan."))
        pj = baris_pj_tambahan(bast.get("penanggung_jawab_tambahan"), bast.get("aset") or []) if unit else []
        dibagi = {aid for p in pj for aid in p["aset"]}
        sisa = [aid for aid in urut if aid not in dibagi]
        peran = "Penanggung jawab unit" if unit else "Pengguna perorangan"
        tugas = "Seluruh BMN dalam daftar" if not dibagi else (
            "BMN nomor " + rujukan_pasal1(sisa, urut) if sisa else "Koordinasi penggunaan bersama")
        identitas = [nomor_identitas_berlabel(penerima.get("nip") or ""), penerima.get("jabatan"), penerima.get("alamat")]
        el.append(isi(f"<b>{peran} — {escape(penerima['nama'])}</b><br/>"
                      + escape(" · ".join(filter(None, identitas))) + f"<br/>{tugas}."))
        for p in pj:
            tugas = ("BMN nomor " + rujukan_pasal1(p["aset"], urut) if p["aset"] else
                     "Tugas unit tanpa barang yang dilekatkan secara khusus")
            lokasi = label_unit(p)
            el.append(isi(f"<b>{p['no']}. {escape(p['nama'])}</b> · "
                          + escape(nomor_identitas_berlabel(p["nip"]) or "")
                          + (" · " + escape(lokasi) if lokasi != "-" else "") + f"<br/>{tugas}."))
    if surat["tujuan"]:
        el.append(isi("<b>Keperluan dinas</b> · " + escape(surat["tujuan"])))
    el.extend([isi("<b>Daftar BMN yang ditunjuk</b>"), tabel, Spacer(1, 8)])
    if not kolektif:
        if unit:
            el.append(isi("Penanggung jawab unit mengatur pemakaian bersama dan mencatat siapa yang "
                          "menguasai barang pada setiap giliran."))
        el.append(isi("Penerima wajib memelihara BMN, "
                      "melaporkan kehilangan atau kerusakan, dan mengembalikan barang saat tugas berakhir "
                      "atau penunjukan dicabut. Pengalihan memerlukan persetujuan pejabat berwenang."))
    el.append(isi("Penunjukan ini hanya untuk penggunaan internal dan tidak mengalihkan hak milik negara, "
                  "pencatatan BMN, atau kewenangan KPB kepada penerima."))
    penutup = isi(f"Penunjukan berlaku setelah surat ini ditandatangani dan serah terima dalam BAST "
                  f"Nomor {nomor} tanggal {tanggal} sah, sampai tugas berakhir, diganti, atau dicabut.")
    ttd = _signature_block([{"pre": [_tempat_tanggal_laporan(settings, "…………" if draf else bast["tanggal"])],
                             "header": kapasitas + ",", "nama": escape(kpb["nama"]),
                             "after": baris_identitas_ttd(kpb["nip"], kpb.get("status_kepegawaian"))}],
                           lebar, celah_mm=22, pengantar=[penutup, Spacer(1, 5)])
    el.extend(ttd)
    return el


def aturan_ttd(surat, signers, awal, akhir, bast):
    kpb = [s for s in signers if _identitas(s) == _identitas(surat["kpb"])]
    if (len(kpb) != 1 or not kpb[0].get("signer_id") or kpb[0].get("jumlah_ttd") != 2
            or not all(isinstance(h, int) for h in (bast, awal, akhir)) or not 1 <= bast < awal <= akhir):
        raise HTTPException(409, "Periksa halaman dan dua bidang tanda tangan KPB untuk BAST dan SPPBMN.")
    return {"awal": awal, "akhir": akhir, "bast": bast, "kpb_id": kpb[0]["signer_id"]}
