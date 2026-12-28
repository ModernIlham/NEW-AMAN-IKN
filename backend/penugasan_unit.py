"""Pembagian operasional dan koordinasi pada BAST penerimaan unit kerja."""
from fastapi import HTTPException

from identitas_bast import nomor_baku, pegawai_satker

PERAN = {"koordinator": "Koordinator penggunaan BMN", "operasional": "PJ operasional"}


async def siapkan(db, payload, satker, kpb, penyerah):
    """Bekukan cakupan tiap orang sebelum nomor surat dipesan."""
    daftar = payload.penanggung_jawab_tambahan or []
    if payload.surat_pernyataan and not daftar:
        raise HTTPException(400, "Surat pernyataan memerlukan koordinator atau PJ operasional.")
    if not daftar:
        return
    dilarang = {nomor_baku(x) for x in (penyerah["nip"], kpb["nip"], payload.pihak_kedua.nip)}
    petugas = set()
    master = await pegawai_satker(db, satker, [p.model_dump() for p in daftar])
    for i, (p, (pegawai, alasan)) in enumerate(zip(daftar, master, strict=True), 1):
        if alasan:
            raise HTTPException(400, f"Penugasan {i} — {alasan}")
        nip = nomor_baku(pegawai["nip"])
        if nip in dilarang:
            raise HTTPException(400, "Pilih petugas selain KPB, penyerah dan wakil unit.")
        if nip in petugas:
            raise HTTPException(400, "Gabungkan cakupan tiap petugas dalam satu penugasan.")
        petugas.add(nip)
        p.nama, p.nip, p.pegawai_id = pegawai["nama"].strip(), str(pegawai["nip"]).strip(), pegawai["id"]
        if p.cakupan_semua:
            if p.peran_unit != "koordinator":
                raise HTTPException(400, "Pilih NUP secara eksplisit untuk PJ operasional.")
            p.asset_ids = list(dict.fromkeys(payload.asset_ids))
        if not p.asset_ids:
            raise HTTPException(400, f"Pilih cakupan NUP untuk {p.nama}.")
        if len(set(p.asset_ids)) != len(p.asset_ids):
            raise HTTPException(400, f"NUP ganda pada penugasan {p.nama}.")


def penyata(b):
    """Wakil unit tidak mewarisi NUP yang belum dibagi."""
    from bast_pasal import daftar_penyata
    daftar = b.get("penanggung_jawab_tambahan") or []
    aset = b.get("aset") or []
    if b.get("kapasitas_penerima") != "unit_kerja":
        return daftar_penyata(b.get("jenis"), b.get("pihak_kedua"), b.get("pihak_pertama"), daftar, aset)
    hasil = []
    for p in daftar:
        ids = set(p["asset_ids"])
        tugas = p.get("unit_tempat_tugas")
        hasil.append({"nama": p["nama"], "nip": p["nip"], "jabatan": PERAN[p["peran_unit"]],
                      "peran": p["peran_unit"],
                      "unit": " — ".join(filter(None, [b["unit_kerja_penerima"], tugas])),
                      "aset": [a for a in aset if a["id"] in ids]})
    return hasil


def isi_pernyataan(peran):
    if peran == "koordinator":
        return [
            "Saya mengoordinasikan penggunaan bersama BMN dalam daftar cakupan di bawah ini, "
            "memantau lokasi serta kondisinya dan memastikan pemegang fisik setiap giliran dicatat.",
            "Saya mengoordinasikan pemeliharaan dan melaporkan perubahan, kerusakan atau kehilangan "
            "kepada pimpinan unit serta petugas BMN satuan kerja.",
            "Tugas koordinasi ini tidak dengan sendirinya menjadikan saya pemegang fisik barang.",
        ]
    return [
        "Saya bertanggung jawab atas penggunaan, pengamanan dan pemeliharaan operasional BMN "
        "dalam daftar di bawah sesuai penugasan dan penguasaan fisik yang sebenarnya.",
        "Saya menggunakan BMN untuk kedinasan, mencatat perpindahan, melaporkan kerusakan atau "
        "kehilangan dan menyerahkan kembali barang saat penugasan berakhir.",
        "Penentuan tanggung jawab atas kerugian negara mengikuti ketentuan peraturan perundang-undangan.",
    ]


def peta_ttd(b, signers, halaman, batas):
    """Halaman blok tanda tangan SPTJ dalam urutan penugasan di PDF."""
    hasil = {}
    terakhir = 0
    for i, p in enumerate(penyata(b)):
        cocok = [s for s in signers if nomor_baku(s.get("nip")) == nomor_baku(p["nip"])]
        h = halaman[i] if i < len(halaman) else None
        if (len(cocok) != 1 or cocok[0].get("jumlah_ttd") != 1 or not cocok[0].get("signer_id")
                or not isinstance(h, int) or not terakhir < h < batas):
            raise HTTPException(409, "Periksa penanda tangan dan urutan halaman SPTJ unit.")
        terakhir = h
        hasil[cocok[0]["signer_id"]] = h
    if not hasil or len(hasil) != len(halaman):
        raise HTTPException(409, "Halaman SPTJ unit tidak lengkap.")
    return hasil


def cek_posisi(peta, signer, utama, tambahan, bast=None):
    wajib = peta.get(signer["signer_id"])
    halaman = [p.get("halaman") for p in [utama, *(tambahan or [])] if isinstance(p, dict)]
    if wajib and halaman != [wajib]:
        raise HTTPException(400, f"Tandatangani SPTJ Anda di halaman {wajib}.")
    if not wajib and bast and (bast not in halaman or (signer.get("jumlah_ttd") == 1 and halaman != [bast])):
        raise HTTPException(400, f"Tandatangani BAST unit di halaman {bast}.")
    if not wajib and any(h in peta.values() for h in halaman):
        raise HTTPException(400, "Halaman SPTJ hanya untuk penyata yang ditugaskan.")
