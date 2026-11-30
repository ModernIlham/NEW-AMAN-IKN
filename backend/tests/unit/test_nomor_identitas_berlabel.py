"""Laporan menyatakan JENIS nomor identitas: NIP, NI PPPK, NRP, atau NIK.

Permintaan pemilik: *"di laporan eksekutif apakah pegawai memakai NIP/NI
PPPK/NRP/NIK masih belum ada tolong perbaiki dan juga di laporan lainnya juga
tolong perhatikan."*

Dulu kolom tabel berjudul "NIP/NIK" berisi angka telanjang, dan kartu personil
mematok "NIP." di depan nomor apa pun — NIK pun tercetak sebagai "NIP.".
Kini tabel/kartu mencetak `nomor_identitas_berlabel` ("NIP 1985…").

Batasnya tetap: ini kolom tabel & kartu, BUKAN blok tanda tangan — di sana
`baris_identitas_ttd` yang berlaku (lihat docs/ATURAN-BLOK-TANDA-TANGAN.md).
"""
import asyncio
import pathlib
import re

import pytest
from mongomock_motor import AsyncMongoMockClient

from pegawai_utils import (
    baris_identitas_ttd, label_identitas_cetak, nomor_identitas_berlabel,
)
from report_utils import distribusi_pengguna

AKAR = pathlib.Path(__file__).resolve().parents[2]

NIP_PNS = "198501012010011001"
NI_PPPK = "199203152022212001"
NRP_POLRI = "87050123"
NIK = "6471010101850001"


class TestLabelJenisNomor:
    @pytest.mark.parametrize("nomor, label", [
        (NIP_PNS, "NIP"), (NI_PPPK, "NI PPPK"), (NRP_POLRI, "NRP"),
        (NIK, "NIK"), ("512345", "NRP"), ("PGW-0099", "No. Identitas"),
    ])
    def test_format_menentukan_label(self, nomor, label):
        assert label_identitas_cetak(nomor) == label

    def test_pemisah_diabaikan(self):
        assert label_identitas_cetak("6471 0101 0185 0001") == "NIK"
        assert label_identitas_cetak("19850101 201001 1 001") == "NIP"

    def test_status_hanya_mengisi_format_yang_TAK_pasti(self):
        # NIP lama 9 digit: formatnya tak memastikan, status yang memutuskan.
        assert label_identitas_cetak("130123456", "pns") == "NIP"
        assert label_identitas_cetak("ABC-12", "tni") == "NRP"
        assert label_identitas_cetak("ABC-12", "pppk") == "NI PPPK"
        # Format pasti MENANG atas status yang salah isi: NIK tetap NIK.
        assert label_identitas_cetak(NIK, "pns") == "NIK"
        assert label_identitas_cetak(NIP_PNS, "polri") == "NIP"
        # Non-ASN tak dipetakan: nomor tak dikenal tidak ditebak "NIK".
        assert label_identitas_cetak("KTR-77", "non_asn") == "No. Identitas"

    def test_kompatibel_mundur_tanpa_status(self):
        assert label_identitas_cetak("") == "No. Identitas"


class TestNomorBerlabel:
    def test_nomor_beserta_jenisnya(self):
        assert nomor_identitas_berlabel(NIP_PNS) == f"NIP {NIP_PNS}"
        assert nomor_identitas_berlabel(NI_PPPK) == f"NI PPPK {NI_PPPK}"
        assert nomor_identitas_berlabel(NRP_POLRI) == f"NRP {NRP_POLRI}"
        assert nomor_identitas_berlabel(NIK) == f"NIK {NIK}"

    @pytest.mark.parametrize("kosong", ["", None, "-", "—", "...", "  "])
    def test_kosong_tanpa_label(self, kosong):
        assert nomor_identitas_berlabel(kosong) == ""

    def test_blok_ttd_TIDAK_ikut_berubah(self):
        """Kolom tabel mencetak NIK berlabel; blok tanda tangan tetap tidak."""
        assert nomor_identitas_berlabel(NIK) == f"NIK {NIK}"
        assert baris_identitas_ttd(NIK) == []
        assert baris_identitas_ttd(NIP_PNS, "non_asn") == []


def test_distribusi_pengguna_membawa_jenis_identitas():
    aset = [{"pengguna_nip": NIP_PNS, "user": "A"},
            {"pengguna_nip": "130123456", "user": "B"},
            {"user": "Tanpa Nomor"}]
    master = {NIP_PNS: {"nama": "A"},
              "130123456": {"nama": "B", "status_kepegawaian": "pns"}}
    rows, _ = distribusi_pengguna(aset, master)
    jenis = {r["nama"]: r["jenis_identitas"] for r in rows}
    assert jenis == {"A": "NIP", "B": "NIP", "Tanpa Nomor": ""}


def _jalan(coro):
    loop = asyncio.new_event_loop()
    try:
        return loop.run_until_complete(coro)
    finally:
        loop.close()


def test_stempel_memakai_status_kepegawaian_dari_master(monkeypatch):
    import routes.reports as rp
    fake = AsyncMongoMockClient()["uji"]
    monkeypatch.setattr(rp, "db", fake, raising=False)
    _jalan(fake.pegawai.insert_one({"nip": "ABC-12", "status_kepegawaian": "tni"}))
    tim, pj = _jalan(rp._stempel_nomor_berlabel(
        [{"nama": "X", "nip": "ABC-12"}, {"nama": "Y", "nip": NIK},
         {"nama": "Z", "nip": ""}],
        [{"nip": NI_PPPK}]))
    assert [m["nip_berlabel"] for m in tim] == ["NRP ABC-12", f"NIK {NIK}", ""]
    assert pj[0]["nip_berlabel"] == f"NI PPPK {NI_PPPK}"


# ── Penjaga: label dipatok di kolom/kartu laporan tidak kembali ─────────

def test_templat_laporan_tak_lagi_mematok_label():
    for nama in ("executive_summary.html", "laporan_satker_v2.html"):
        teks = (AKAR / "templates" / nama).read_text(encoding="utf-8")
        assert "NIP. {{" not in teks, nama
        assert ">NIP/NIK<" not in teks and ">NIP<" not in teks, nama


def test_tabel_laporan_tak_lagi_berjudul_NIP_NIK():
    pola = re.compile(r"""['"]NIP/NIK['"]""")
    for f in ("routes/reports.py", "routes/bast.py"):
        teks = (AKAR / f).read_text(encoding="utf-8")
        assert not pola.search(teks), f


def test_kolom_nomor_tim_eksekutif_muat_label_terpanjang():
    """'NI PPPK' + 18 digit harus sebaris menurut taksiran tinggi baris —
    kalau tidak, setiap baris tim ditaksir dua baris dan halamannya boros."""
    import laporan_blok as lbk
    teks = f"NI PPPK {NI_PPPK}"
    assert lbk.baris_teks_anggota(("", "", "", teks, "")) == 1
    assert lbk.baris_teks_anggota(("", "", teks, ""),
                                  lbk.LEBAR_KOLOM_PENDUKUNG) == 1


def test_ba_penelitian_pdf_dan_word_mencetak_jenis_nomor(monkeypatch):
    """Tabel susunan tim BA Penelitian (PDF & Word): kolom netral, nomor
    berlabel jenisnya — tetapi blok tanda tangan TETAP tanpa NIK."""
    import test_klasifikasi_td_naskah as H

    async def skenario():
        import routes.reports as R
        fake = await H._siapkan(monkeypatch)
        await fake.inventory_activities.update_one({"id": "k1"}, {"$set": {
            "tim_inti": [
                {"nama": "Ketua Uji", "nip": NIP_PNS, "is_ketua": True},
                {"nama": "Anggota PPPK", "nip": NI_PPPK},
                {"nama": "Anggota NonASN", "nip": NIK}]}})
        pdf = H._teks(await H._isi(await H._telanjangi(
            R.generate_berita_acara_pdf)("k1", _user=H._USER)))
        docx = H._teks_docx(await H._isi(await H._telanjangi(
            R.generate_berita_acara_docx)("k1", _user=H._USER)))
        for t in (pdf, docx):
            rapat = t.replace(" ", "")  # pemenggalan baris dalam sel diabaikan
            assert "No.Identitas" in rapat
            assert f"NIPPPK{NI_PPPK}" in rapat
            assert f"NIK{NIK}" in rapat
            # Blok TTD: NIK tak pernah dicetak sebagai baris identitas.
            assert f"NIK.{NIK}" not in rapat and f"NIP.{NIK}" not in rapat
    _jalan(skenario())
