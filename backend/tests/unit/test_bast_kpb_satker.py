"""Uji BAST × KPB per-satker + alamat multi-baris (mandat SURAT-2).

Dua mode gagal yang dilindungi di sini pernah/berpotensi terjadi senyap:

1. Blok "Mengetahui, Kuasa Pengguna Barang" pada PDF BAST dulu me-resolve KPB
   dari satker PEMINTA (`kode_satker_user`) — unduhan super-admin lintas-satker
   mencetak KPB satker lain (atau "-" padahal Referensi Pejabat satker dokumen
   punya KPB). Kini resolve mengikuti `kode_satker` DOKUMEN.
2. Identitas default PIHAK KESATU saat membuat BAST dulu membaca setelan
   kasatker mentah (bisa kosong/kedaluwarsa) dan mem-fallback PER FIELD —
   nama ketikan bisa tercampur NIP KPB. Kini: kosong = KPB aktif dari
   Referensi Pejabat satker aset; nama ketikan dipakai apa adanya.

Alamat kantor multi-baris ("2 alamat atau lebih") tidak boleh terpotong ke
baris pertama pada identitas pihak — digabung "; ".
"""
import asyncio

import pytest
from mongomock_motor import AsyncMongoMockClient

import routes.bast as rb

SATKER = "527010"
USER = {"username": "arsiparis", "role": "admin", "kode_satker": SATKER}
SUPER = {"username": "pusat", "role": "super_admin", "kode_satker": ""}


def _unwrap(fn):
    while hasattr(fn, "__wrapped__"):
        fn = fn.__wrapped__
    return fn


def _jalan(coro):
    return asyncio.get_event_loop_policy().new_event_loop().run_until_complete(coro)


async def _diam(*a, **k):
    return None


@pytest.fixture()
def dbx(monkeypatch):
    fake = AsyncMongoMockClient()["uji"]
    import shared_utils as su
    import routes.persuratan as rsu
    import routes.reports as rrep
    for mod in (rb, su, rsu, rrep):
        monkeypatch.setattr(mod, "db", fake, raising=False)
        if hasattr(mod, "log_audit"):
            monkeypatch.setattr(mod, "log_audit", _diam, raising=False)
    monkeypatch.setattr(su, "log_audit", _diam, raising=False)
    return fake


async def _seed_dasar(dbx):
    await dbx.report_settings.insert_one({
        "type": "global", "nama_instansi": "OTORITA IBU KOTA NUSANTARA",
        "nama_unit_organisasi": "KUASA PENGGUNA BARANG",
        "alamat_instansi": "Gedung Kantor Otorita IKN, Nusantara\n"
                           "Perwakilan I: Menara Mandiri II Lt. 5, Jakarta",
        "kasatker_nama": "", "kasatker_nip": "",
    })
    await dbx.assets.insert_one({
        "id": "aset-1", "asset_code": "3100102001", "NUP": "1",
        "asset_name": "Laptop Kerja", "brand": "Thinkpad", "model": "X1",
        "serial_number": "SN-1", "condition": "Baik",
        "purchase_date": "2025-03-01", "purchase_price": 15_000_000,
    })
    # KPB satker dokumen (RANGKAP jabatan struktural Direktur — kasus nyata
    # pemilik) + KPB satker LAIN yang lebih baru — resolver tanpa scope
    # dokumen akan salah memilih yang lebih baru (satker lain).
    await dbx.pejabat.insert_many([
        {"id": "pj-1", "kode_satker": SATKER, "nama": "Ratna Pemilik Dokumen",
         "nip": "197001011990032001",
         "jabatan": "Direktur Pengembangan Ekosistem Digital",
         "peran": ["kuasa_pengguna_barang"], "berlaku_mulai": "2026-01-01"},
        {"id": "pj-2", "kode_satker": "999999", "nama": "Bambang Satker Lain",
         "nip": "196501011989031001", "jabatan": "Kepala Satker Lain",
         "peran": ["kuasa_pengguna_barang"], "berlaku_mulai": "2026-06-01"},
    ])


def _payload(**ganti):
    dasar = dict(jenis="penggunaan_melekat", asset_ids=["aset-1"],
                 pihak_kedua=rb.PihakIn(nama="Andi Penerima", nip="",
                                        jabatan="Staf", alamat="Gedung B Lt. 2"),
                 pihak_pertama=None, nomor="BAST-01", tanggal="2026-08-01",
                 booking_otomatis=False, terapkan_ke_aset=False)
    dasar.update(ganti)
    return rb.BastIn(**dasar)


def test_pihak_kesatu_default_kpb_registry_dan_alamat_gabung(dbx):
    """Kosong = KPB aktif dari Referensi Pejabat satker dokumen; jabatan yang
    tercatat = KAPASITAS "Kuasa Pengguna Barang" (dokumen ber-kop KPB), bukan
    jabatan struktural "Direktur ..."; alamat default menggabung SEMUA baris
    alamat kantor (bukan baris pertama saja)."""
    async def skenario():
        await _seed_dasar(dbx)
        await _unwrap(rb.buat_bast)(_payload(), request=None, user=USER)
        return await dbx.bast_serah_terima.find_one({})
    b = _jalan(skenario())
    p1 = b["pihak_pertama"]
    assert p1["nama"] == "Ratna Pemilik Dokumen"
    assert p1["nip"] == "197001011990032001"
    assert p1["jabatan"] == "Kuasa Pengguna Barang"
    assert p1["alamat"] == ("Gedung Kantor Otorita IKN, Nusantara; "
                            "Perwakilan I: Menara Mandiri II Lt. 5, Jakarta")
    assert b["kode_satker"] == SATKER


def test_pihak_kesatu_default_kpb_plh_berawalan(dbx):
    """KPB dijabat pelaksana harian → kapasitas "Plh. Kuasa Pengguna Barang"."""
    async def skenario():
        await _seed_dasar(dbx)
        await dbx.pejabat.update_one({"id": "pj-1"},
                                     {"$set": {"jenis_pelaksana": "plh"}})
        await _unwrap(rb.buat_bast)(_payload(), request=None, user=USER)
        return await dbx.bast_serah_terima.find_one({})
    p1 = _jalan(skenario())["pihak_pertama"]
    assert p1["jabatan"] == "Plh. Kuasa Pengguna Barang"


def test_pihak_kesatu_ketikan_tidak_dicampur_kpb(dbx):
    """Nama diketik di form → NIP/jabatan kosong TIDAK diisi silang dengan
    data KPB (identitas campur-aduk pada dokumen resmi); alamat manual menang."""
    async def skenario():
        await _seed_dasar(dbx)
        await _unwrap(rb.buat_bast)(_payload(
            jenis="mutasi_pengguna",
            pihak_pertama=rb.PihakIn(nama="Pak Pemegang Lama", nip="",
                                     jabatan="", alamat="Pos Jaga Timur"),
        ), request=None, user=USER)
        return await dbx.bast_serah_terima.find_one({})
    p1 = _jalan(skenario())["pihak_pertama"]
    assert p1["nama"] == "Pak Pemegang Lama"
    assert p1["nip"] == ""          # bukan NIP KPB
    assert p1["jabatan"] == ""      # bukan jabatan KPB
    assert p1["alamat"] == "Pos Jaga Timur"


def test_tanpa_kpb_registry_dan_setelan_kosong_tetap_titik(dbx):
    """Registry kosong + setelan kasatker kosong → identitas tetap "" (PDF
    mencetak garis titik), BUKAN literal "-" dari placeholder resolver."""
    async def skenario():
        await _seed_dasar(dbx)
        await dbx.pejabat.delete_many({})
        await _unwrap(rb.buat_bast)(_payload(), request=None, user=USER)
        return await dbx.bast_serah_terima.find_one({})
    p1 = _jalan(skenario())["pihak_pertama"]
    assert p1["nama"] == ""
    assert p1["nip"] == ""
    assert p1["jabatan"] == "Kuasa Pengguna Barang"


def _teks_pdf(resp):
    import io
    import pypdfium2 as pdfium
    body = resp.body if hasattr(resp, "body") else None
    if body is None:
        buf = io.BytesIO()

        async def kumpul():
            async for potong in resp.body_iterator:
                buf.write(potong if isinstance(potong, bytes)
                          else potong.encode())
        _jalan(kumpul())
        body = buf.getvalue()
    pdf = pdfium.PdfDocument(body)
    try:
        return "\n".join(h.get_textpage().get_text_range() for h in pdf)
    finally:
        pdf.close()


def test_pdf_mengetahui_kpb_ikut_satker_dokumen(dbx):
    """PDF BAST mutasi diunduh SUPER-ADMIN lintas-satker: "Mengetahui, KPB"
    harus KPB satker DOKUMEN — bukan KPB satker lain yang SK-nya lebih baru
    (pilihan resolver tanpa scope) dan bukan "-"."""
    async def skenario():
        await _seed_dasar(dbx)
        await dbx.bast_serah_terima.insert_one({
            "id": "bast-1", "kode_satker": SATKER, "jenis": "mutasi_pengguna",
            "nomor": "BAST-01/2026", "tanggal": "2026-08-01",
            "pihak_pertama": {"nama": "Pak Lama", "nip": "", "jabatan": "Staf",
                              "alamat": "Pos Jaga Timur"},
            "pihak_kedua": {"nama": "Andi Penerima", "nip": "",
                            "jabatan": "Staf", "alamat": "Gedung B Lt. 2"},
            "asset_ids": ["aset-1"],
            "aset": [{"id": "aset-1", "asset_code": "3100102001", "NUP": "1",
                      "asset_name": "Laptop Kerja", "brand": "Thinkpad",
                      "model": "X1", "serial_number": "SN-1",
                      "condition": "Baik", "purchase_date": "2025-03-01",
                      "purchase_price": 15_000_000}],
            "saksi": [], "keterangan": "", "sertakan_foto": False,
        })
        return await _unwrap(rb.bast_pdf)("bast-1", _user=SUPER)
    teks = _teks_pdf(_jalan(skenario()))
    assert "Mengetahui" in teks
    assert "Ratna Pemilik Dokumen" in teks
    assert "Bambang Satker Lain" not in teks
    # Kapasitas mengikuti kop: pada BAST ber-kop KPB ia "Mengetahui" sebagai
    # Kuasa Pengguna Barang — jabatan strukturalnya TIDAK dicetak.
    assert "Kuasa Pengguna Barang" in teks
    assert "Direktur Pengembangan Ekosistem Digital" not in teks


@pytest.mark.parametrize("params,disposisi", [({}, "attachment"), ({"pratinjau": "false"}, "attachment"), ({"pratinjau": "true"}, "inline")])
def test_pdf_pratinjau_inline_unduhan_tetap_attachment(dbx, params, disposisi):
    """HTTP nyata: pemilihan disposisi tidak mengubah naskah atau register."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    import pypdfium2 as pdfium

    bast = {"id": "bast-preview", "kode_satker": SATKER, "jenis": "penggunaan_melekat",
            "nomor": "BAST-UJI-PRATINJAU", "tanggal": "2026-10-03",
            "pihak_pertama": {"nama": "Penyerah Uji"},
            "pihak_kedua": {"nama": "Penerima Uji"},
            "aset": [], "asset_ids": [], "sertakan_foto": False}
    async def seed():
        await _seed_dasar(dbx)
        await dbx.bast_serah_terima.insert_one(dict(bast))
    _jalan(seed())
    app = FastAPI()
    app.include_router(rb.bast_router)
    app.dependency_overrides[rb.require_user_or_query_token] = lambda: USER
    with TestClient(app) as client:
        response = client.get("/bast/bast-preview/pdf", params=params)
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/pdf"
    assert response.headers["content-disposition"] == f'{disposisi}; filename="BAST_bast-pre.pdf"'
    assert response.content.startswith(b"%PDF-")
    with pdfium.PdfDocument(response.content) as pdf:
        teks = "\n".join(page.get_textpage().get_text_range() for page in pdf)
    assert "BAST-UJI-PRATINJAU" in teks and "Penerima Uji" in teks
    assert _jalan(dbx.bast_serah_terima.find_one({"id": bast["id"]}, {"_id": 0})) == bast


def test_pdf_pratinjau_tetap_memerlukan_login_dan_akses_satker(dbx):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    _jalan(dbx.bast_serah_terima.insert_one({"id": "bast-private", "kode_satker": SATKER}))
    app = FastAPI()
    app.include_router(rb.bast_router)
    with TestClient(app) as client:
        assert client.get("/bast/bast-private/pdf?pratinjau=true").status_code == 401
    app.dependency_overrides[rb.require_user_or_query_token] = lambda: {**USER, "kode_satker": "SATKER-LAIN"}
    with TestClient(app) as client:
        assert client.get("/bast/bast-private/pdf?pratinjau=true").status_code == 403


def _y_teks_terbawah(body, potongan):
    """Koordinat-y kemunculan TERAKHIR `potongan` (halaman terakhir yang
    memuatnya, posisi paling bawah) — nama pihak juga tampil di tabel
    identitas di atas dokumen; yang diuji adalah baris NAMA pada blok tanda
    tangan di bagian bawah. Origin PDF di kiri-bawah → y kecil = lebih bawah."""
    import pypdfium2 as pdfium
    pdf = pdfium.PdfDocument(body)
    try:
        hasil = None  # (indeks_halaman, y_bawah)
        for no, hal in enumerate(pdf):
            tp = hal.get_textpage()
            teks = tp.get_text_range()
            i = teks.find(potongan)
            while i >= 0:
                _l, bawah, _r, _t = tp.get_charbox(i)
                if (hasil is None or no > hasil[0]
                        or (no == hasil[0] and bawah < hasil[1])):
                    hasil = (no, bawah)
                i = teks.find(potongan, i + 1)
        if hasil is None:
            raise AssertionError(f"teks tidak ditemukan di PDF: {potongan!r}")
        return hasil
    finally:
        pdf.close()


def test_pdf_nama_penandatangan_sejajar_meski_kepala_beda_tinggi(dbx):
    """Kolom PIHAK KESATU berkepala 4 baris (tempat-tanggal + header + role
    panjang "Yang Menyerahkan a.n. Kuasa Pengguna Barang," yang wrap) sementara
    PIHAK KEDUA hanya 2 — baris NAMA kedua kolom tetap harus SEJAJAR (dulu
    nama kolom kanan melorot sendirian; tangkapan layar pemilik)."""
    async def skenario():
        await _seed_dasar(dbx)
        await dbx.bast_serah_terima.insert_one({
            "id": "bast-2", "kode_satker": SATKER, "jenis": "penggunaan_melekat",
            "nomor": "BAST-02/2026", "tanggal": "2026-08-04",
            "penyerah_atas_nama_kpb": True,
            "pihak_pertama": {"nama": "Karlinus Ignasius Manek",
                              "nip": "198206022001121003",
                              "jabatan": "Petugas Penatausahaan",
                              "alamat": "Gedung A"},
            "pihak_kedua": {"nama": "Karina Lia Meirita Ulo",
                            "nip": "199005242025062002",
                            "jabatan": "Staf", "alamat": "Gedung B Lt. 2"},
            "asset_ids": ["aset-1"],
            "aset": [{"id": "aset-1", "asset_code": "3100102001", "NUP": "1",
                      "asset_name": "Laptop Kerja", "brand": "Thinkpad",
                      "model": "X1", "serial_number": "SN-1",
                      "condition": "Baik", "purchase_date": "2025-03-01",
                      "purchase_price": 15_000_000}],
            "saksi": [], "keterangan": "", "sertakan_foto": False,
        })
        resp = await _unwrap(rb.bast_pdf)("bast-2", _user=SUPER)
        import io
        buf = io.BytesIO()
        async for potong in resp.body_iterator:
            buf.write(potong if isinstance(potong, bytes) else potong.encode())
        return buf.getvalue()
    body = _jalan(skenario())
    hal_kiri, y_kiri = _y_teks_terbawah(body, "Karina Lia Meirita Ulo")
    hal_kanan, y_kanan = _y_teks_terbawah(body, "Karlinus Ignasius Manek")
    assert hal_kiri == hal_kanan, "kedua nama harus di halaman yang sama"
    assert abs(y_kiri - y_kanan) < 2, (
        f"nama tidak sejajar: kiri y={y_kiri:.1f} vs kanan y={y_kanan:.1f}")


# ── Kebijakan penyajian NILAI PEROLEHAN (mandat pemilik) ────────────────────

def _payload_nilai(**ganti):
    return _payload(**ganti)


def test_bast_membekukan_pilihan_nilai_dari_kebijakan_satker(dbx):
    """Satker berkebijakan "sembunyikan" → BAST baru tersimpan dengan pilihan
    tampilkan_nilai=False (dibekukan bersama dokumen), tanpa user memilih apa
    pun di form."""
    async def skenario():
        await _seed_dasar(dbx)
        await dbx.satker.insert_one({"kode_satker": SATKER,
                                     "nama_satker": "Satker Uji",
                                     "nilai_dokumen": "sembunyikan"})
        await _unwrap(rb.buat_bast)(_payload_nilai(), request=None, user=USER)
        return await dbx.bast_serah_terima.find_one({})
    assert _jalan(skenario())["tampilkan_nilai"] is False


def test_pdf_bast_tanpa_kolom_nilai_saat_disembunyikan(dbx):
    """PDF BAST milik satker ber-kebijakan sembunyikan: kolom "Nilai
    Perolehan" DAN angka nilainya benar-benar absen dari halaman (bukan
    sekadar dikosongkan), plus ada catatan jujur mengapa."""
    async def skenario(sembunyi):
        await dbx.bast_serah_terima.delete_many({})
        await dbx.satker.delete_many({})
        await _seed_dasar(dbx)
        if sembunyi:
            await dbx.satker.insert_one({"kode_satker": SATKER,
                                         "nama_satker": "Satker Uji",
                                         "nilai_dokumen": "sembunyikan"})
        await dbx.bast_serah_terima.insert_one({
            "id": "bast-n", "kode_satker": SATKER,
            "jenis": "penggunaan_melekat", "nomor": "BAST-09/2026",
            "tanggal": "2026-08-04",
            "pihak_pertama": {"nama": "Penyerah", "nip": "", "jabatan": "",
                              "alamat": ""},
            "pihak_kedua": {"nama": "Andi Penerima", "nip": "",
                            "jabatan": "Staf", "alamat": ""},
            "asset_ids": ["aset-1"],
            "aset": [{"id": "aset-1", "asset_code": "3100102001", "NUP": "1",
                      "asset_name": "Laptop Kerja", "brand": "Thinkpad",
                      "model": "X1", "serial_number": "SN-1",
                      "condition": "Baik", "purchase_date": "2025-03-01",
                      "purchase_price": 15_000_000}],
            "saksi": [], "keterangan": "", "sertakan_foto": False,
        })
        return await _unwrap(rb.bast_pdf)("bast-n", _user=USER)

    teks_sembunyi = _teks_pdf(_jalan(skenario(True)))
    assert "Nilai Perolehan" not in teks_sembunyi
    assert "15.000.000" not in teks_sembunyi
    assert "tidak ditampilkan" in teks_sembunyi

    # Kontrol: kebijakan bawaan tetap mencetak nilai seperti sebelumnya.
    teks_tampil = _teks_pdf(_jalan(skenario(False)))
    assert "Nilai Perolehan" in teks_tampil
    assert "15.000.000" in teks_tampil


def test_pdf_bast_param_unduhan_menimpa_pilihan_dokumen(dbx):
    """Satu BAST, dua salinan: `?nilai=0` mencetak versi tanpa nilai walau
    dokumen dibekukan dengan pilihan tampilkan (arsip tetap utuh)."""
    async def skenario(param):
        await dbx.bast_serah_terima.delete_many({})
        await _seed_dasar(dbx)
        await dbx.bast_serah_terima.insert_one({
            "id": "bast-p", "kode_satker": SATKER,
            "jenis": "penggunaan_melekat", "nomor": "BAST-10/2026",
            "tanggal": "2026-08-04", "tampilkan_nilai": True,
            "pihak_pertama": {"nama": "Penyerah", "nip": "", "jabatan": "",
                              "alamat": ""},
            "pihak_kedua": {"nama": "Andi Penerima", "nip": "",
                            "jabatan": "Staf", "alamat": ""},
            "asset_ids": ["aset-1"],
            "aset": [{"id": "aset-1", "asset_code": "3100102001", "NUP": "1",
                      "asset_name": "Laptop Kerja", "brand": "Thinkpad",
                      "model": "X1", "serial_number": "SN-1",
                      "condition": "Baik", "purchase_date": "2025-03-01",
                      "purchase_price": 15_000_000}],
            "saksi": [], "keterangan": "", "sertakan_foto": False,
        })
        return await _unwrap(rb.bast_pdf)("bast-p", nilai=param, _user=USER)

    assert "15.000.000" not in _teks_pdf(_jalan(skenario("0")))
    assert "15.000.000" in _teks_pdf(_jalan(skenario("")))


# ── Pasal khusus per BIDANG kode barang pada PDF nyata (mandat pemilik) ─────

def _bast_dgn_aset(dbx, bast_id, kode, nama, jenis="penggunaan_melekat"):
    return dbx.bast_serah_terima.insert_one({
        "id": bast_id, "kode_satker": SATKER, "jenis": jenis,
        "nomor": f"BAST-{bast_id}/2026", "tanggal": "2026-08-04",
        "pihak_pertama": {"nama": "Penyerah", "nip": "", "jabatan": "",
                          "alamat": ""},
        "pihak_kedua": {"nama": "Andi Penerima", "nip": "", "jabatan": "Staf",
                        "alamat": ""},
        "asset_ids": ["aset-x"],
        "aset": [{"id": "aset-x", "asset_code": kode, "NUP": "1",
                  "asset_name": nama, "brand": "-", "model": "-",
                  "serial_number": "-", "condition": "Baik",
                  "purchase_date": "2025-03-01", "purchase_price": 200_000_000}],
        "saksi": [], "keterangan": "", "sertakan_foto": False,
    })


def test_pdf_pasal_kendaraan_muncul_hanya_untuk_kendaraan(dbx):
    """BAST mobil memuat pasal kendaraan (SIM, pajak, larangan pemakaian
    pribadi di luar jam kerja); BAST laptop TIDAK — justru memuat pasal
    perangkat kerja. Ini inti "sistem membedakan berdasarkan kode barang"."""
    async def skenario(kode, nama, bast_id):
        await dbx.bast_serah_terima.delete_many({})
        await _seed_dasar(dbx)
        await _bast_dgn_aset(dbx, bast_id, kode, nama)
        return await _unwrap(rb.bast_pdf)(bast_id, _user=USER)

    teks_mobil = _teks_pdf(_jalan(skenario("3020104001", "Minibus", "bp-1")))
    assert "KETENTUAN KHUSUS SESUAI JENIS BARANG" in teks_mobil
    assert "Kendaraan Dinas" in teks_mobil
    assert "Surat Izin Mengemudi" in teks_mobil
    assert "Komputer dan Perangkat Kerja" not in teks_mobil

    teks_laptop = _teks_pdf(_jalan(skenario("3100102003", "Laptop", "bp-2")))
    assert "Komputer dan Perangkat Kerja" in teks_laptop
    assert "Kendaraan Dinas" not in teks_laptop
    assert "Surat Izin Mengemudi" not in teks_laptop


def test_pdf_pasal_waktu_dan_risiko_tercetak(dbx):
    """Pasal konteks waktu (luar jam kerja / hari libur / perjalanan dinas)
    dan pasal risiko (lapor 1x24 jam, TGR, kahar) hadir pada BAST penguasaan."""
    async def skenario():
        await dbx.bast_serah_terima.delete_many({})
        await _seed_dasar(dbx)
        await _bast_dgn_aset(dbx, "bp-3", "3100102003", "Laptop")
        return await _unwrap(rb.bast_pdf)("bp-3", _user=USER)
    teks = _teks_pdf(_jalan(skenario()))
    assert "TANGGUNG JAWAB DAN PENGGUNAAN" in teks
    assert "hari libur" in teks
    assert "perjalanan dinas" in teks
    assert "KEHILANGAN, KERUSAKAN, DAN GANTI RUGI" in teks
    assert "1x24 jam" in teks


def test_pdf_pengembalian_tanpa_pasal_kewajiban_penggunaan(dbx):
    """BAST pengembalian: barang kembali ke satker, sehingga pasal kewajiban
    penggunaan & risiko pemegang TIDAK dibebankan lagi."""
    async def skenario():
        await dbx.bast_serah_terima.delete_many({})
        await _seed_dasar(dbx)
        await _bast_dgn_aset(dbx, "bp-4", "3100102003", "Laptop",
                             jenis="pengembalian")
        return await _unwrap(rb.bast_pdf)("bp-4", _user=USER)
    teks = _teks_pdf(_jalan(skenario()))
    assert "KEHILANGAN, KERUSAKAN, DAN GANTI RUGI" not in teks
    assert "perjalanan dinas" not in teks           # butir waktu tak dibebankan
    assert "telah mengembalikan seluruh BMN" in teks  # inti pengembalian tetap


# ── Batas 2 lembar (mandat pemilik) ─────────────────────────────────────────

_MIN_ASET_DUA_HALAMAN = 12  # jumlah aset yang WAJIB muat pada tiap jenis BAST

_KODE_UJI = ["3020104001", "3100102003", "3050101001", "3060101001",
             "3080101001"]                       # lima BIDANG berbeda
_URAIAN_UJI = {"3020104001": "Mini Bus (Penumpang 14 Orang Kebawah)",
               "3100102003": "Lap Top",
               "3050101001": "Mesin Ketik Manual Portable",
               "3060101001": "Camera Digital",
               "3080101001": "Alat Kesehatan Umum Lainnya"}


def _jumlah_halaman(resp):
    import io
    import pypdfium2 as pdfium
    buf = io.BytesIO()

    async def kumpul():
        async for potong in resp.body_iterator:
            buf.write(potong if isinstance(potong, bytes) else potong.encode())
    _jalan(kumpul())
    pdf = pdfium.PdfDocument(buf.getvalue())
    try:
        return len(pdf)
    finally:
        pdf.close()


def _aset_uji(n):
    return [{"id": f"a{i}", "asset_code": _KODE_UJI[i % len(_KODE_UJI)],
             "NUP": str(i + 1),
             "asset_name": f"Barang Contoh Nama Agak Panjang {i + 1}",
             "brand": "Merk Contoh", "model": "Tipe-XYZ-2000",
             "serial_number": f"SN-{i:05d}", "condition": "Baik",
             "purchase_date": "2025-03-01", "purchase_price": 15_000_000 + i}
            for i in range(n)]


@pytest.mark.parametrize("jenis", list(rb.JENIS_BAST))
def test_semua_jenis_bast_maksimal_dua_halaman(dbx, jenis):
    """Mandat: SELURUH jenis BAST tersaji maksimal 2 lembar TERMASUK tanda
    tangan, pada muatan wajar (12 aset lintas 5 bidang → 5 sekat + 4 butir
    ketentuan khusus, kondisi TERBERAT tiap jenis).

    Dijaga di sini karena regresinya senyap: menambah satu pasal atau satu
    butir panjang mendorong blok tanda tangan ke halaman ketiga, dan tidak ada
    yang mengeluh sampai dokumen sudah dicetak. Skenario memakai kondisi
    TERBERAT tiap jenis (jangka waktu, penanggung jawab tambahan, ahli waris)
    dan MENGISI `db.kodefikasi` supaya baris tabel setinggi keadaan nyata.
    """
    async def skenario():
        await _seed_dasar(dbx)
        await dbx.kodefikasi.insert_many(
            [{"kode": k, "uraian": u} for k, u in _URAIAN_UJI.items()])
        aset = _aset_uji(_MIN_ASET_DUA_HALAMAN)
        doc = {
            "id": "b-2h", "kode_satker": SATKER, "jenis": jenis,
            "nomor": "BAST-001/PPTHD/VIII/2026", "tanggal": "2026-08-04",
            "pihak_pertama": {"nama": "Karlinus Ignasius Manek",
                              "nip": "198206022001121003",
                              "jabatan": "Petugas Penatausahaan",
                              "alamat": "Gedung Kantor Otorita IKN, Nusantara"},
            "pihak_kedua": {"nama": "Karina Lia Meirita Ulo",
                            "nip": "199005242025062002", "jabatan": "Analis",
                            "alamat": "Gedung B Lantai 2"},
            "asset_ids": [a["id"] for a in aset], "aset": aset,
            "saksi": [], "keterangan": "", "sertakan_foto": False,
            "penyerah_atas_nama_kpb": jenis != "mutasi_pengguna",
            "jangka_dari": "2026-08-05", "jangka_sampai": "2026-12-31",
        }
        if jenis == "pengembalian_almarhum":
            doc["almarhum"] = {"nama": "Almarhum Contoh",
                               "nip": "196001011985031001",
                               "tanggal_meninggal": "2026-07-01",
                               "nomor_akta_kematian": "AK/123/2026"}
            doc["saksi"] = [{"nama": "Saksi Satu", "jabatan": "Ahli Waris",
                             "nip": ""},
                            {"nama": "Saksi Dua", "jabatan": "Atasan",
                             "nip": ""}]
        if jenis == "operasional_unit":
            doc["penanggung_jawab_tambahan"] = [
                {"nama": "Petugas A", "unit_tempat_tugas": "Ruang Server"},
                {"nama": "Petugas B", "unit_tempat_tugas": "Ruang Rapat"}]
        await dbx.bast_serah_terima.insert_one(doc)
        return await _unwrap(rb.bast_pdf)("b-2h", _user=USER)

    n = _jumlah_halaman(_jalan(skenario()))
    assert n <= 2, (f"BAST {jenis} memakan {n} halaman pada "
                    f"{_MIN_ASET_DUA_HALAMAN} aset — batas mandat 2 lembar")


def test_pdf_lampiran_foto_urut_dan_berlanjut_dengan_judul(dbx, monkeypatch):
    import base64
    from io import BytesIO
    from unittest.mock import AsyncMock
    import pypdfium2 as pdfium
    from PIL import Image
    import shared_utils

    def foto(ukuran):
        image = BytesIO()
        Image.new("RGB", ukuran, "steelblue").save(image, "PNG")
        return image.getvalue()

    bukti = foto((80, 180))
    monkeypatch.setattr(shared_utils, "get_document_from_gridfs", AsyncMock(return_value=bukti))
    sampul = "data:image/png;base64," + base64.b64encode(foto((180, 80))).decode()

    async def skenario():
        aset = [
            {"id": "akhir", "asset_code": "3070101001", "NUP": "1", "asset_name": "Barang akhir"},
            {"id": "nup10", "asset_code": "3050101001", "NUP": "10", "asset_name": "Barang NUP 10"},
            {"id": "tengah", "asset_code": "3060101001", "NUP": "1", "asset_name": "Barang tengah"},
            {"id": "nup2", "asset_code": "3050101001", "NUP": "2", "asset_name": "Barang NUP 2 & rak"},
        ]
        await dbx.assets.insert_many([
            {**a, "asset_code": "3999999999", "photos": [sampul]} for a in aset if a["id"] != "akhir"
        ])
        await dbx.bast_serah_terima.insert_one({
            "id": "bast-foto", "kode_satker": SATKER, "jenis": "penggunaan_melekat",
            "nomor": "BAST-foto", "tanggal": "2026-08-04",
            "pihak_pertama": {"nama": "Penyerah"}, "pihak_kedua": {"nama": "Penerima"},
            "asset_ids": [a["id"] for a in aset], "aset": aset, "sertakan_foto": True,
            "foto_serah_terima": {"akhir": "serah-akhir", "nup10": "serah-10", "tengah": "serah-tengah"},
            "foto_serah_terima_bersama": "serah-bersama",
            "bukti": {"file_id": "scan", "content_type": "application/pdf", "filename": "bukti.pdf"},
        })
        resp = await _unwrap(rb.bast_pdf)("bast-foto", _user=USER)
        return b"".join([chunk async for chunk in resp.body_iterator])

    pdf = pdfium.PdfDocument(_jalan(skenario()))
    pertama, kedua = [pdf[i].get_textpage().get_text_range() for i in range(len(pdf) - 2, len(pdf))]
    assert "Halaman lampiran 1 dari 2" in pertama and "Halaman lampiran 2 dari 2" in kedua
    assert "FOTO BUKTI SERAH TERIMA BARANG" in pertama and "FOTO BUKTI SERAH TERIMA BARANG" in kedua
    assert pertama.index("3050101001 · NUP 2") < pertama.index("3050101001 · NUP 10") < pertama.index("3060101001 · NUP 1")
    assert pertama.count("3050101001 · NUP 10") == pertama.count("3060101001 · NUP 1") == 2
    assert "bukti.pdf" in pertama and "3999999999" not in pertama
    assert kedua.index("3070101001 · NUP 1") < kedua.index("Foto perwakilan")


def test_pdf_banyak_aset_mempertahankan_bingkai_di_setiap_halaman(dbx, monkeypatch):
    from ctypes import byref, c_float, c_int
    from io import BytesIO
    from unittest.mock import AsyncMock
    import pypdfium2 as pdfium
    import pypdfium2.raw as pdfraw
    from PIL import Image
    import shared_utils

    gambar = BytesIO()
    Image.effect_noise((1280, 1920), 45).save(gambar, "JPEG", quality=94)
    raw = gambar.getvalue()
    monkeypatch.setattr(shared_utils, "get_photo_from_gridfs", AsyncMock(return_value=raw))
    monkeypatch.setattr(shared_utils, "get_document_from_gridfs", AsyncMock(
        side_effect=lambda fid: b"foto-rusak" if fid == "serah-25" else raw))

    async def render():
        aset = [{"id": f"a-{n}", "asset_code": "3050101001", "NUP": str(n),
                 "asset_name": "Perangkat elektronik untuk operasional dan inventarisasi " * 3}
                for n in range(25, 0, -1)]
        await dbx.assets.insert_many([{**a, "photo_gridfs_ids": ["foto-" + a["id"]]} for a in aset])
        await dbx.bast_serah_terima.insert_one({
            "id": "bast-banyak", "kode_satker": SATKER, "jenis": "penggunaan_melekat",
            "nomor": "BAST-banyak", "tanggal": "2026-08-04",
            "pihak_pertama": {"nama": "Penyerah"}, "pihak_kedua": {"nama": "Penerima"},
            "asset_ids": [a["id"] for a in aset], "aset": aset, "sertakan_foto": True,
            "foto_serah_terima": {a["id"]: "serah-" + a["NUP"] for a in aset},
        })
        resp = await _unwrap(rb.bast_pdf)("bast-banyak", _user=USER)
        return b"".join([chunk async for chunk in resp.body_iterator])

    with pdfium.PdfDocument(_jalan(render())) as pdf:
        lampiran = []
        for page in pdf:
            teks = page.get_textpage().get_text_range()
            if "FOTO BUKTI SERAH TERIMA BARANG" not in teks:
                continue
            # BOX ReportLab menghasilkan empat garis per foto. Ukur stroke
            # dari PDF akhir agar layout test juga menangkap garis yang hilang.
            jumlah_garis = 0
            for path in page.get_objects(filter=[pdfraw.FPDF_PAGEOBJ_PATH]):
                lebar = c_float()
                fill, stroke = c_int(), c_int()
                pdfraw.FPDFPath_GetDrawMode(path, byref(fill), byref(stroke))
                if stroke.value and pdfraw.FPDFPageObj_GetStrokeWidth(path, byref(lebar)) and lebar.value == 1:
                    jumlah_garis += 1
            foto = list(page.get_objects(filter=[pdfraw.FPDF_PAGEOBJ_IMAGE]))
            assert all(max(gambar.get_px_size()) == 960 for gambar in foto)
            lampiran.append((teks, jumlah_garis, len(foto)))

        assert len(lampiran) == 9
        for nomor, (teks, garis, jumlah_foto) in enumerate(lampiran, 1):
            assert f"Halaman lampiran {nomor} dari 9" in teks
            assert garis == (24 if nomor < 9 else 8)
            assert jumlah_foto == (6 if nomor < 9 else 1)
            awal = (nomor - 1) * 3 + 1
            for nup in range(awal, min(awal + 3, 26)):
                assert teks.splitlines().count(f"3050101001 · NUP {nup}") == 2
        assert "Foto tidak terbaca." in lampiran[-1][0]


# ── Sekat pembagi per BIDANG pada tabel objek serah terima (mandat pemilik) ──

def test_pdf_sekat_bidang_dengan_jumlah_unit_dan_urutan_nup(dbx):
    """Tabel Objek Serah Terima dibagi per BIDANG kode barang, tiap sekat
    menyebut jumlah unitnya, dan barang berderet menurut kode lalu NUP
    TERKECIL — sekalipun pengguna memilihnya dengan urutan acak (tangkapan
    layar pemilik: Camera NUP 1, VR, Camera NUP 2)."""
    async def skenario():
        await _seed_dasar(dbx)
        await dbx.kodefikasi.insert_many([
            {"kode": "305", "uraian": "Alat Kantor dan Rumah Tangga"},
            {"kode": "306", "uraian": "Alat Studio, Komunikasi dan Pemancar"},
        ])
        acak = [
            {"id": "k1", "asset_code": "3060102128", "NUP": "1",
             "asset_name": "Camera Digital", "brand": "Insta360",
             "model": "X5", "serial_number": "-", "condition": "Baik",
             "purchase_date": "2026-01-01", "purchase_price": 20_490_000},
            {"id": "v1", "asset_code": "3050105097", "NUP": "1",
             "asset_name": "Realitas Virtual Head set", "brand": "Meta",
             "model": "Quest 3", "serial_number": "-", "condition": "Baik",
             "purchase_date": "2026-01-01", "purchase_price": 15_990_000},
            {"id": "k2", "asset_code": "3060102128", "NUP": "2",
             "asset_name": "Camera Digital", "brand": "Insta360",
             "model": "X5", "serial_number": "-", "condition": "Baik",
             "purchase_date": "2026-01-01", "purchase_price": 20_490_000},
        ]
        await dbx.bast_serah_terima.insert_one({
            "id": "bast-sekat", "kode_satker": SATKER,
            "jenis": "penggunaan_melekat", "nomor": "BAST-11/2026",
            "tanggal": "2026-08-04",
            "pihak_pertama": {"nama": "Penyerah", "nip": "", "jabatan": "",
                              "alamat": ""},
            "pihak_kedua": {"nama": "Karina Lia Meirita Ulo", "nip": "",
                            "jabatan": "Perekayasa", "alamat": ""},
            "asset_ids": [a["id"] for a in acak], "aset": acak,
            "saksi": [], "keterangan": "", "sertakan_foto": False,
        })
        return await _unwrap(rb.bast_pdf)("bast-sekat", _user=USER)

    teks = _teks_pdf(_jalan(skenario()))
    # Sekat menyebut kode bidang, uraiannya, dan JUMLAH unit kelompok itu
    assert "BIDANG 305" in teks and "BIDANG 306" in teks
    assert "Alat Studio, Komunikasi dan Pemancar" in teks
    assert "1 unit" in teks and "2 unit" in teks
    # Bidang 305 (VR) mendahului 306 (kamera); dua kamera berdampingan
    assert teks.index("BIDANG 305") < teks.index("BIDANG 306")
    i_vr = teks.index("Realitas Virtual")
    i_kam = teks.index("Camera Digital", teks.index("BIDANG 306"))
    assert i_vr < i_kam, "kelompok bidang tidak boleh saling menyisip"
    # Nomor urut tetap menerus 1..3 melintasi sekat (bukan mulai ulang)
    assert "JUMLAH" in teks and "56.970.000" in teks


# ── Manajemen REVISI BAST (mandat SURAT-3C) ─────────────────────────────────

def _payload_revisi(dari_id, mode="mengubah", alasan="salah ketik NIP",
                    **ganti):
    dasar = dict(jenis="penggunaan_melekat", asset_ids=["aset-1"],
                 pihak_kedua=rb.PihakIn(nama="Andi Penerima", nip="",
                                        jabatan="Staf", alamat=""),
                 pihak_pertama=None, nomor="BAST-REV", tanggal="2026-08-04",
                 booking_otomatis=False, terapkan_ke_aset=False,
                 revisi_dari=dari_id, revisi_mode=mode, revisi_alasan=alasan)
    dasar.update(ganti)
    return rb.BastIn(**dasar)


def test_revisi_draf_belum_menandai_sumber_dan_arsip_final_tetap_terkunci(dbx):
    """Draf revisi belum menggantikan sumber; tanda final milik layanan
    finalisasi tetap melarang merevisi arsip yang sudah tergantikan."""
    async def skenario():
        await _seed_dasar(dbx)
        asli = await _unwrap(rb.buat_bast)(_payload(nomor="BAST-ASLI"),
                                           request=None, user=USER)
        rev1 = await _unwrap(rb.buat_bast)(
            _payload_revisi(asli["id"]), request=None, user=USER)
        sumber = await dbx.bast_serah_terima.find_one({"id": asli["id"]})
        rev2 = await _unwrap(rb.buat_bast)(
            _payload_revisi(rev1["id"], alasan="masih keliru"),
            request=None, user=USER)
        await dbx.bast_serah_terima.update_one({"id": asli["id"]}, {
            "$set": {"direvisi_oleh": rev1["id"], "direvisi_mode": "mengubah"}})
        with pytest.raises(Exception) as ex:
            await _unwrap(rb.buat_bast)(_payload_revisi(asli["id"]),
                                        request=None, user=USER)
        return asli, rev1, sumber, rev2, ex.value
    asli, rev1, sumber, rev2, galat = _jalan(skenario())
    assert rev1["revisi_ke"] == 1 and rev1["revisi_dari"] == asli["id"]
    assert rev1["revisi_dari_nomor"] == "BAST-ASLI"
    assert "direvisi_oleh" not in sumber
    assert "direvisi_mode" not in sumber
    assert rev2["revisi_ke"] == 2, "hitung revisi mengikuti rantai"
    assert getattr(galat, "status_code", None) == 409

def test_revisi_wajib_beralasan(dbx):
    async def skenario():
        await _seed_dasar(dbx)
        asli = await _unwrap(rb.buat_bast)(_payload(), request=None, user=USER)
        with pytest.raises(Exception) as ex:
            await _unwrap(rb.buat_bast)(
                _payload_revisi(asli["id"], alasan="  "),
                request=None, user=USER)
        return ex.value
    assert getattr(_jalan(skenario()), "status_code", None) == 400


def test_revisi_lintas_satker_ditolak(dbx):
    async def skenario():
        await _seed_dasar(dbx)
        asli = await _unwrap(rb.buat_bast)(_payload(), request=None, user=USER)
        with pytest.raises(Exception) as ex:
            await _unwrap(rb.buat_bast)(
                _payload_revisi(asli["id"]), request=None,
                user={"username": "x", "role": "admin", "kode_satker": "999999"})
        return ex.value
    assert getattr(_jalan(skenario()), "status_code", None) == 403


def test_revisi_draf_tidak_menautkan_nomor_agenda_sebelum_final(dbx):
    """Booking revisi belum mengubah keberlakuan nomor sumber."""
    async def skenario():
        await _seed_dasar(dbx)
        import routes.persuratan as rp
        asli = await _unwrap(rb.buat_bast)(
            _payload(nomor="", booking_otomatis=True), request=None, user=USER)
        await _unwrap(rb.buat_bast)(
            _payload_revisi(asli["id"], nomor="", booking_otomatis=True),
            request=None, user=USER)
        daftar = await rp.daftar_surat(jenis="keluar", _user=USER)
        return asli, daftar["items"]
    asli, surat = _jalan(skenario())
    peta = {s["id"]: s for s in surat}
    lama = peta[asli["surat_id"]]
    assert lama["keberlakuan"] == "draf"
    assert _jalan(dbx.surat_relasi.count_documents({})) == 0


def test_pdf_bast_tergantikan_dan_pengganti_bercerita_jujur(dbx):
    async def skenario():
        await _seed_dasar(dbx)
        asli = await _unwrap(rb.buat_bast)(_payload(nomor="BAST-ASLI"),
                                           request=None, user=USER)
        await _unwrap(rb.buat_bast)(
            _payload_revisi(asli["id"], mode="mencabut",
                            alasan="serah terima batal", nomor="BAST-GANTI"),
            request=None, user=USER)
        rev = await dbx.bast_serah_terima.find_one({"revisi_dari": asli["id"]})
        # Proyeksi yang hanya boleh dilakukan layanan setelah revisi final.
        await dbx.bast_serah_terima.update_one({"id": asli["id"]}, {"$set": {
            "direvisi_oleh": rev["id"], "direvisi_oleh_nomor": "BAST-GANTI",
            "direvisi_mode": "mencabut", "direvisi_pada": rev["created_at"]}})
        return (await _unwrap(rb.bast_pdf)(asli["id"], _user=USER),
                await _unwrap(rb.bast_pdf)(rev["id"], _user=USER))
    pdf_lama, pdf_baru = _jalan(skenario())
    teks_lama = _teks_pdf(pdf_lama)
    teks_baru = _teks_pdf(pdf_baru)
    assert "TELAH DICABUT" in teks_lama and "BAST-GANTI" in teks_lama
    assert "Revisi ke-1" in teks_baru and "BAST-ASLI" in teks_baru
    assert "serah terima batal" in teks_baru


# ── Sinkron tautan e-sign dengan kolom TTD dokumen (laporan pemilik) ─────────
#
# Dialog "Tautan Tanda Tangan Elektronik" dulu hanya menerbitkan 2 tautan
# (Pihak Pertama & Kedua) padahal BAST yang digenerate memuat kolom TTD lain
# (Mengetahui KPB pada mutasi / penyerah a.n. KPB, dan saksi-saksi) — dokumen
# tak pernah bisa lengkap diteken elektronik.

def _bast_dok(**ganti):
    dasar = {
        "id": "b-ttd", "kode_satker": SATKER, "jenis": "penggunaan_melekat",
        "nomor": "BAST-77", "tanggal": "2026-08-01",
        "pihak_pertama": {"nama": "Karlinus Ignasius Manek",
                          "nip": "198206022001121003",
                          "jabatan": "Petugas Penatausahaan"},
        "pihak_kedua": {"nama": "Karina Lia Meirita Ulo",
                        "nip": "199005242025062002", "jabatan": "Analis"},
        "saksi": [], "penyerah_atas_nama_kpb": False,
    }
    dasar.update(ganti)
    return dasar


def test_tautan_ttd_ikut_mengetahui_kpb_saat_an_kpb(dbx):
    """Penyerah a.n. KPB → dokumen mencetak blok "Mengetahui, KPB" → daftar
    tautan e-sign WAJIB memuat KPB (3 tautan, bukan 2)."""
    async def skenario():
        await _seed_dasar(dbx)
        return await rb._penanda_tangan_bast(
            _bast_dok(penyerah_atas_nama_kpb=True), USER)
    s = _jalan(skenario())
    assert [x["nama"] for x in s] == [
        "Karlinus Ignasius Manek", "Karina Lia Meirita Ulo",
        "Ratna Pemilik Dokumen"]
    assert s[2]["jabatan"] == "Mengetahui — Kuasa Pengguna Barang"


def test_tautan_ttd_ikut_kpb_pada_mutasi_pengguna(dbx):
    async def skenario():
        await _seed_dasar(dbx)
        return await rb._penanda_tangan_bast(
            _bast_dok(jenis="mutasi_pengguna"), USER)
    s = _jalan(skenario())
    assert "Ratna Pemilik Dokumen" in [x["nama"] for x in s]


def test_tautan_ttd_ikut_seluruh_saksi(dbx):
    """Saksi tercetak di blok SAKSI-SAKSI → masing-masing dapat tautan;
    jabatan kosong diberi label "Saksi N" agar tautannya bisa dibedakan."""
    async def skenario():
        await _seed_dasar(dbx)
        return await rb._penanda_tangan_bast(_bast_dok(
            jenis="pengembalian_almarhum",
            saksi=[{"nama": "Saksi Satu", "jabatan": "Ahli Waris", "nip": ""},
                   {"nama": "Saksi Dua", "jabatan": "", "nip": ""}]), USER)
    s = _jalan(skenario())
    assert [x["nama"] for x in s][-2:] == ["Saksi Satu", "Saksi Dua"]
    assert s[-1]["jabatan"] == "Saksi 2"


def test_tautan_ttd_kpb_tak_ganda_bila_kpb_pihak_kesatu(dbx):
    """PIHAK KESATU default = KPB sendiri (a.n. KPB) → satu orang satu
    tautan; KPB tidak muncul dua kali."""
    async def skenario():
        await _seed_dasar(dbx)
        return await rb._penanda_tangan_bast(_bast_dok(
            penyerah_atas_nama_kpb=True,
            pihak_pertama={"nama": "Ratna Pemilik Dokumen",
                           "nip": "197001011990032001",
                           "jabatan": "Kuasa Pengguna Barang"}), USER)
    s = _jalan(skenario())
    assert [x["nama"] for x in s].count("Ratna Pemilik Dokumen") == 1


def test_tautan_ttd_dua_pihak_saja_tanpa_kpb_saksi(dbx):
    """Regresi arah sebaliknya: BAST biasa (tanpa a.n. KPB, tanpa saksi)
    tetap 2 tautan — tidak ada penanda tangan yang dikarang."""
    async def skenario():
        await _seed_dasar(dbx)
        return await rb._penanda_tangan_bast(_bast_dok(), USER)
    s = _jalan(skenario())
    assert len(s) == 2


async def _penunjukan(dbx, **opsi):
    await _seed_dasar(dbx)
    await dbx.pegawai.insert_many([
        {"id": "p1", "kode_satker": SATKER, "nama": "Rina Utama", "nip": "198001011999012001"},
        {"id": "p2", "kode_satker": SATKER, "nama": "Budi Unit", "nip": "198001011999011001"},
    ])
    await dbx.pejabat.update_one({"id": "pj-1"}, {"$set": {"jenis_pelaksana": "plt", "sk_nomor": "SK-123"}})
    data = dict(sertakan_sppbmn=True, nomor_sppbmn="SP-10", tujuan_sppbmn="Pelayanan & pengawasan",
                dasar_sppbmn="Nota 123", tampilkan_nilai=False, surat_pernyataan=True,
                pihak_kedua=rb.PihakIn(nama="Rina Utama", nip="198001011999012001"))
    data.update(opsi)
    return await _unwrap(rb.buat_bast)(_payload(**data), request=None, user=USER)


@pytest.mark.parametrize("operasional", [True, False])
def test_sppbmn_pejabat_beku_lampiran_dan_pembagian(dbx, operasional):
    from bast_pasal import daftar_penyata
    from sppbmn import peserta
    from ttd_lembar_pernyataan import terapkan_lembar_pernyataan

    async def skenario():
        opsi = {}
        if operasional:
            await dbx.pejabat.insert_one({"id": "d", "nama": "Penyerah", "nip": "123",
                "peran": ["pengelola_bmn_satker"], "kode_satker": SATKER})
            opsi = dict(jenis="operasional_unit", penyerah_atas_nama_kpb=True,
                        pihak_pertama=rb.PihakIn(nama="Penyerah", nip="123"),
                        penanggung_jawab_tambahan=[rb.PjTambahanIn(nama="Budi Unit",
                            nip="198001011999011001", unit_tempat_tugas="Pos A", asset_ids=["aset-1"])])
        b = await _penunjukan(dbx, **opsi)
        await dbx.pejabat.update_one({"id": "pj-1"}, {"$set": {"nama": "Pengganti Baru"}})
        dasar = await rb._penanda_tangan_bast(b, USER)
        penyata = daftar_penyata(b["jenis"], b["pihak_kedua"], b["pihak_pertama"],
                                 b["penanggung_jawab_tambahan"], b["aset"])
        daftar = peserta(b, terapkan_lembar_pernyataan(dasar, penyata), penyata)
        return await rb.bast_pdf(b["id"], _user=SUPER), {s["nama"]: s["jumlah_ttd"] for s in daftar}

    resp, wajib = _jalan(skenario())
    assert 1 <= resp.halaman_kpb < resp.awal_sppbmn
    assert resp.awal_sppbmn >= 3
    teks = " ".join(_teks_pdf(resp).split())
    surat = teks.split("SURAT PENUNJUKAN PENGGUNAAN BARANG MILIK NEGARA")[-1]
    assert surat != teks and "SPPBMN" in surat and "SP-10" in surat and "BAST-01" in surat
    assert "SK-123" in surat and "Nota 123" in surat and "Pelayanan & pengawasan" in surat
    assert "Rina Utama" in surat and "Laptop Kerja" in surat and "15.000.000" not in surat
    assert "Plt. Kuasa Pengguna Barang" in surat and "Ratna Pemilik Dokumen" in surat
    assert "Pengganti Baru" not in teks and "Bambang Satker Lain" not in surat
    assert "Yang Menerima" not in surat and "Yang Menyatakan" not in surat
    assert wajib["Ratna Pemilik Dokumen"] == 2
    if operasional:
        assert "Budi Unit" in surat and "BMN nomor 1" in surat and "Pos A" in surat
        assert wajib["Penyerah"] == wajib["Rina Utama"] == wajib["Budi Unit"] == 1
    else:
        assert wajib["Rina Utama"] == 2


@pytest.mark.parametrize("opsi", [
    {"jenis": "pengembalian"}, {"jenis": "lainnya"}, {"tanggal": "2025-12-31"},
    {"pihak_kedua": rb.PihakIn(nama="Nama Berbeda", nip="198001011999012001")},
    {"pihak_kedua": rb.PihakIn(nama="Ratna Pemilik Dokumen", nip="197001011990032001")},
    {"pihak_pertama": rb.PihakIn(nama="Bambang Satker Lain", nip="196501011989031001")},
    {"penyerah_atas_nama_kpb": True},
])
def test_sppbmn_tolak_sebelum_booking(dbx, opsi):
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as e:
        _jalan(_penunjukan(dbx, booking_otomatis=True, nomor="", **opsi))
    assert e.value.status_code == 400
    assert not _jalan(dbx.bast_serah_terima.find_one({}))
    assert not _jalan(dbx.surat.find_one({}))


def test_sppbmn_batas_halaman_dan_sidik():
    from fastapi import HTTPException
    from portal_bast_validitas import sidik_isi_bast
    from sppbmn import aturan_ttd, cek_posisi
    kpb = {"nama": "KPB", "nip": "123", "signer_id": "A", "jumlah_ttd": 2}
    pengguna = {"nama": "Pengguna", "nip": "456", "signer_id": "B", "jumlah_ttd": 1}
    surat = {"kpb": kpb}
    aturan = aturan_ttd(surat, [kpb, pengguna], 3, 5, 2)
    cek_posisi(aturan, kpb, {"halaman": 2}, [{"halaman": 5}])
    cek_posisi(aturan, pengguna, {"halaman": 1}, [])
    for orang, h1, h2 in [(kpb, 1, 5), (kpb, 2, 2), (kpb, 3, 5), (kpb, 5, 5), (pengguna, 2, 4)]:
        with pytest.raises(HTTPException):
            cek_posisi(aturan, orang, {"halaman": h1}, [{"halaman": h2}])
    assert sidik_isi_bast({}) == sidik_isi_bast({"sppbmn": None})
    assert sidik_isi_bast({"sppbmn": surat}) != sidik_isi_bast({})


@pytest.mark.parametrize("unit", [False, True])
def test_sppbmn_ttd_paket_banyak_halaman(dbx, monkeypatch, unit):
    import io
    import gerbang_media
    import routes.ttd as rt
    import shared_utils as su
    import tautan_pendek_utils as tp
    import ttd_penautan as tpn
    from pypdf import PdfReader
    for mod in (rt, tp, tpn):
        monkeypatch.setattr(mod, "db", dbx, raising=False)
        monkeypatch.setattr(mod, "log_audit", _diam, raising=False)
    berkas = {}

    async def tulis(data, **kwargs):
        berkas["dok"] = data
        return "dok", {}

    async def baca(fid):
        return berkas[fid]

    monkeypatch.setattr(gerbang_media, "tulis_media", tulis)
    monkeypatch.setattr(su, "get_document_from_gridfs", baca)
    monkeypatch.setattr(rt, "_link_ttd_pendek", _diam)

    async def skenario():
        tambahan = [{"id": f"aset-{i}", "asset_name": f"Komputer nomor {i}",
                     "asset_code": "3100102001", "NUP": str(i)} for i in range(3 if unit else 2, 61)]
        await dbx.assets.insert_many(tambahan)
        ids = [f"aset-{i}" for i in range(1, 61)]
        if unit:
            b = await _kolektif(dbx, asset_ids=ids)
        else:
            b = await _penunjukan(dbx, asset_ids=ids, surat_pernyataan=False, nomor_sppbmn="")
        hasil = await _unwrap(rb.kirim_bast_ke_ttd)(b["id"], user=USER)
        return await dbx.signature_requests.find_one({"id": hasil["id"]})

    sr = _jalan(skenario())
    pdf = PdfReader(io.BytesIO(berkas["dok"]))
    aturan = sr["sppbmn"]
    assert aturan == sr["bast_otomasi_manifest"]["sppbmn"]
    if unit:
        peta = sr["halaman_sptj"]
        assert peta == sr["bast_otomasi_manifest"]["halaman_sptj"]
        assert aturan["bast"] == sr["halaman_bast_unit"] == sr["bast_otomasi_manifest"]["halaman_bast_unit"]
        assert len(peta) == 3
        assert min(peta.values()) > aturan["bast"] + 1
        for signer in sr["signers"][2:]:
            hal = peta[signer["signer_id"]]
            assert signer["nama"] in pdf.pages[hal - 1].extract_text()
            assert "Yang Menyatakan" in pdf.pages[hal - 1].extract_text()
    assert 1 < aturan["bast"] < aturan["awal"] < aturan["akhir"] == len(pdf.pages)
    assert "Ratna Pemilik Dokumen" in pdf.pages[aturan["bast"] - 1].extract_text()
    assert "SPPBMN" in pdf.pages[aturan["awal"] - 1].extract_text()
    assert "Ratna Pemilik Dokumen" in pdf.pages[-1].extract_text()
    assert [s["nip"] for s in sr["signers"] if s["signer_id"] == aturan["kpb_id"]] == ["197001011990032001"]


@pytest.mark.parametrize("kasus", ["satker_lain", "pegawai_nonaktif", "kpb_ganda", "pj_sama", "pegawai_id_salah"])
def test_sppbmn_otoritas_dan_identitas_tidak_ambigu(dbx, kasus):
    from fastapi import HTTPException

    async def skenario():
        opsi = {}
        if kasus == "satker_lain":
            await dbx.assets.insert_one({"id": "asing", "kode_satker": "999999"})
            opsi["asset_ids"] = ["aset-1", "asing"]
        if kasus == "pegawai_nonaktif":
            await dbx.pegawai.insert_one({"id": "x", "kode_satker": SATKER, "nama": "Mantan",
                                          "nip": "1234", "status": "pensiun"})
            opsi["pihak_kedua"] = rb.PihakIn(nama="Mantan", nip="1234")
        if kasus == "kpb_ganda":
            await dbx.pejabat.insert_one({"id": "lain", "kode_satker": SATKER, "nama": "Lain",
                "nip": "451", "peran": ["kuasa_pengguna_barang"], "berlaku_mulai": "2026-01-01"})
        if kasus == "pj_sama":
            opsi.update(jenis="operasional_unit", penanggung_jawab_tambahan=[
                rb.PjTambahanIn(nama="Rina Utama", nip="198001011999012001", asset_ids=["aset-1"])])
        if kasus == "pegawai_id_salah":
            opsi["pihak_kedua"] = rb.PihakIn(nama="Rina Utama", nip="198001011999012001", pegawai_id="p2")
        await _penunjukan(dbx, booking_otomatis=True, nomor="", **opsi)

    with pytest.raises(HTTPException) as e:
        _jalan(skenario())
    assert e.value.status_code == 400
    assert not _jalan(dbx.surat.find_one({}))
    assert not _jalan(dbx.bast_serah_terima.find_one({}))


def test_sppbmn_identitas_dengan_gelar_dan_nip_berpemisah(dbx):
    from identitas_bast import pegawai_satker
    async def skenario():
        await dbx.pegawai.insert_one({"id": "p3", "kode_satker": SATKER, "nama": "Dewi Utama",
            "nip": "198001011999012003", "gelar_depan": "Dr.", "gelar_belakang": "S.T.", "status": "Aktif"})
        b = await _penunjukan(dbx, pihak_kedua=rb.PihakIn(
            nama="Dr. Dewi Utama, S.T.", nip="19800101 199901 2 003"))
        assert b["pihak_kedua"]["nama"] == "Dewi Utama"
        assert b["pihak_kedua"]["nip"] == "198001011999012003"
        assert b["pihak_kedua"]["pegawai_id"] == "p3"
        assert b["portal_otomasi"]["items"][0]["penerima"]["pegawai_id"] == "p3"
        await dbx.pegawai.update_one({"id": "p3"}, {"$set": {"kode_satker": "asing"}})
        [(peg, alasan)] = await pegawai_satker(dbx, SATKER, [b["pihak_kedua"]])
        assert peg is None and "satker" in alasan
    _jalan(skenario())


def test_sppbmn_pegawai_lama_harus_terbukti_satu_satker(dbx):
    from identitas_bast import pegawai_satker
    async def skenario():
        kode = "123456789012345678AB"
        await dbx.satker.insert_one({"kode_satker": SATKER, "kode_satker_lengkap": kode})
        pihak = {"nama": "Dewi", "nip": "112233445566"}
        await dbx.pegawai.insert_one({**pihak, "nip": "1122 3344 5566", "id": "lama", "status": "aktif"})
        [(peg, alasan)] = await pegawai_satker(dbx, SATKER, [pihak])
        assert not peg and "Kode satker" in alasan
        await dbx.pegawai.update_one({"id": "lama"}, {"$set": {"kode_satker_lengkap": kode}})
        [(peg, alasan)] = await pegawai_satker(dbx, SATKER, [pihak])
        assert peg["id"] == "lama" and alasan == ""
    _jalan(skenario())


def test_sppbmn_duplikat_berbeda_format_dan_nama_tidak_ditebak(dbx):
    from identitas_bast import pegawai_satker
    async def skenario():
        a = {"nama": "Dewi", "nip": "112233445566", "id": "aa", "kode_satker": SATKER, "status": "aktif"}
        await dbx.pegawai.insert_one(a.copy())
        [(pegawai, pesan)] = await pegawai_satker(dbx, SATKER, [{"nama": "Dewi Lain", "nip": a["nip"]}])
        assert not pegawai and "Nama pada aset" in pesan
        await dbx.pegawai.insert_one({**a, "id": "bb", "nip": "1122 3344 5566"})
        [(pegawai, pesan)] = await pegawai_satker(dbx, SATKER, [a])
        assert not pegawai and "duplikat" in pesan
    _jalan(skenario())


def test_pilihan_salinan_pdf_tidak_mengubah_bast_dan_paket_ttd(dbx):
    import base64
    import io
    from PIL import Image

    async def skenario():
        bast = await _penunjukan(dbx)
        img = io.BytesIO()
        Image.new("RGB", (64, 64), "green").save(img, format="PNG")
        foto = "data:image/png;base64," + base64.b64encode(img.getvalue()).decode()
        await dbx.assets.update_one({"id": "aset-1"}, {"$set": {"photos": [foto]}})
        bid = bast["id"]
        await dbx.bast_serah_terima.update_one({"id": bid}, {"$set": {"signature_request_id": "ttd-1"}})
        awal = await dbx.bast_serah_terima.find_one({"id": bid})
        opsi = await rb.opsi_pdf_bast(bid, USER)
        assert opsi["sertakan_sppbmn"] and opsi["surat_pernyataan"]
        assert not opsi["sertakan_foto"] and not opsi["tampilkan_nilai"]
        assert opsi["jumlah"] == 1 and opsi["penerima"] == "Rina Utama"
        assert "sppbmn" not in opsi and "aset" not in opsi
        cetak = await rb.bast_pdf(bid, nilai="1", _user=USER, pratinjau=True, sertakan_foto=True,
                                  surat_pernyataan=False, sertakan_sppbmn=False)
        kosong = await rb.bast_pdf(bid, _user=USER, sertakan_sppbmn=False,
                                   surat_pernyataan=False, sertakan_foto=False)
        asli = await rb.bast_pdf(bid, _user=USER)
        assert await dbx.bast_serah_terima.find_one({"id": bid}) == awal
        assert await dbx.bast_serah_terima.count_documents({}) == 1
        return cetak, kosong, asli

    cetak, kosong, asli = _jalan(skenario())
    assert cetak.headers["content-disposition"].startswith('inline; filename="Salinan_BAST_')
    assert cetak.awal_sppbmn is None and asli.awal_sppbmn
    teks, inti, awal = (" ".join(_teks_pdf(resp).split()) for resp in (cetak, kosong, asli))
    for salinan in (teks, inti):
        assert "SALINAN CETAK BAST" in salinan and "BAST-01" in salinan
        assert "SP-10" not in salinan and "SURAT PERNYATAAN TANGGUNG JAWAB" not in salinan
    assert "FOTO BUKTI SERAH TERIMA BARANG" in teks and "15.000.000" in teks
    for naskah in (inti, awal):
        assert "FOTO BUKTI SERAH TERIMA BARANG" not in naskah and "15.000.000" not in naskah
    assert "SP-10" in awal and "SURAT PERNYATAAN TANGGUNG JAWAB" in awal
    assert "DRAF" not in awal
    assert "SALINAN CETAK BAST" not in awal


def test_opsi_pdf_bast_lama_mengikuti_satker_dan_menolak_surat_baru(dbx):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    async def seed():
        await dbx.report_settings.insert_one({"type": "global", "nilai_dokumen": "sembunyikan"})
        await dbx.bast_serah_terima.insert_one({
            "id": "lama", "kode_satker": SATKER, "nomor": "BA-1", "jenis": "penggunaan_melekat",
            "pihak_pertama": {"nama": "Pemberi"}, "pihak_kedua": {"nama": "Pegawai"},
            "asset_ids": [], "aset": [], "direvisi_oleh": "baru",
        })

    _jalan(seed())
    app = FastAPI()
    app.include_router(rb.bast_router)
    with TestClient(app) as client:
        url = "/bast/lama/opsi-pdf"
        assert client.get(url).status_code == 401
        app.dependency_overrides[rb.require_user] = lambda: {**USER, "kode_satker": "lain"}
        assert client.get(url).status_code == 403
        app.dependency_overrides[rb.require_user] = lambda: USER
        app.dependency_overrides[rb.require_user_or_query_token] = lambda: USER
        assert client.get("/bast/hilang/opsi-pdf").status_code == 404
        opsi = client.get(url).json()
        assert not opsi["tampilkan_nilai"] and not opsi["sertakan_sppbmn"] and opsi["peringatan"] == "BAST sudah diganti"
        assert client.get("/bast/lama/pdf?sertakan_sppbmn=1").status_code == 422
        assert client.get("/bast/lama/pdf?sertakan_foto=salah").status_code == 422
        resp = client.get("/bast/lama/pdf?sertakan_sppbmn=0&sertakan_foto=0&surat_pernyataan=1")
        assert resp.status_code == 200
        from pypdf import PdfReader
        import io
        teks = " ".join(page.extract_text() for page in PdfReader(io.BytesIO(resp.content)).pages)
        assert "BAST SUDAH DIGANTI" in teks and "SURAT PERNYATAAN TANGGUNG JAWAB" in teks


def test_salinan_membedakan_pencabutan_ttd_dan_dokumen():
    assert rb._status_salinan_bast({"tt_dicabut": True}) == "TTD elektronik dibatalkan"
    assert not rb._status_salinan_bast({"tt_dicabut": True, "bukti": {"file_id": "manual"}})
    assert rb._status_salinan_bast({"direvisi_oleh": "b", "direvisi_mode": "mencabut"}) == "BAST dicabut"


@pytest.mark.parametrize("jenis", ["penggunaan_melekat", "operasional_unit"])
def test_salinan_dapat_membuat_dua_draf_tanpa_menerbitkan_surat(dbx, jenis):
    async def skenario():
        tambahan = []
        if jenis == "operasional_unit":
            tambahan.append(rb.PjTambahanIn(nama="Budi Unit", nip="198001011999011001",
                                            unit_tempat_tugas="Pos A", asset_ids=["aset-1"]))
        bast = await _penunjukan(dbx, jenis=jenis, sertakan_sppbmn=False, surat_pernyataan=False,
                                 penanggung_jawab_tambahan=tambahan)
        bid = bast["id"]
        await dbx.bast_serah_terima.update_one({"id": bid}, {"$set": {"signature_request_id": "tetap"}})
        awal = await dbx.bast_serah_terima.find_one({"id": bid})
        opsi = await rb.opsi_pdf_bast(bid, USER)
        assert not opsi["sertakan_sppbmn"] and not opsi["surat_pernyataan"] and not opsi["alasan_sppbmn"]
        salinan = await rb.bast_pdf(bid, _user=SUPER, sertakan_sppbmn=True, surat_pernyataan=True)
        pratinjau = await rb.bast_pdf(bid, _user=USER, pratinjau=True, sertakan_sppbmn=True,
                                      surat_pernyataan=False)
        asli = await rb.bast_pdf(bid, _user=USER)
        assert await dbx.bast_serah_terima.find_one({"id": bid}) == awal
        assert await dbx.bast_serah_terima.count_documents({}) == 1
        assert await dbx.surat.count_documents({}) == 0
        assert await rb.opsi_pdf_bast(bid, USER) == opsi
        return salinan, pratinjau, asli

    salinan, pratinjau, asli = _jalan(skenario())
    assert pratinjau.awal_sppbmn < salinan.awal_sppbmn and not asli.awal_sppbmn
    teks, lihat, arsip = (" ".join(_teks_pdf(r).split()) for r in (salinan, pratinjau, asli))
    for cetak in (teks, lihat):
        assert "DRAF SPPBMN" in cetak and "Belum disahkan oleh KPB" in cetak
        surat = cetak.split("SURAT PENUNJUKAN PENGGUNAAN BARANG MILIK NEGARA")[-1]
        assert "SK-123" in surat and "Ratna Pemilik Dokumen" in surat and "Bambang" not in surat
        assert "belum terverifikasi" not in surat
        assert "Rina Utama" in surat and "Laptop Kerja" in surat and "BAST-01" in surat
        assert "SP-10" not in surat and "15.000.000" not in surat
        if jenis == "operasional_unit":
            assert "Budi Unit" in surat and "Pos A" in surat
    assert "SURAT PERNYATAAN TANGGUNG JAWAB" in teks and "Belum ditandatangani" in teks
    assert "SURAT PERNYATAAN TANGGUNG JAWAB" not in lihat
    assert "DRAF" not in arsip and "SPPBMN" not in arsip and "SURAT PERNYATAAN TANGGUNG JAWAB" not in arsip


def test_salinan_bast_lama_tidak_menebak_kpb(dbx):
    async def skenario():
        await _seed_dasar(dbx)
        bast = await _unwrap(rb.buat_bast)(_payload(), request=None, user=USER)
        await dbx.pejabat.delete_many({"kode_satker": SATKER})
        return await rb.bast_pdf(bast["id"], _user=SUPER, sertakan_sppbmn=True)

    teks = " ".join(_teks_pdf(_jalan(skenario())).split())
    assert "SURAT PENUNJUKAN PENGGUNAAN BARANG MILIK NEGARA" in teks
    surat = teks.split("SURAT PENUNJUKAN PENGGUNAAN BARANG MILIK NEGARA")[-1]
    assert "DRAF" in surat and "Andi Penerima" in surat and "belum terverifikasi" in surat
    assert "Bambang" not in surat and "Ratna" not in surat


@pytest.mark.parametrize("perubahan", [{"jenis": "pengembalian"}, {"jenis": "mutasi_pengguna"},
                                      {"revisi_mode": "mencabut"}, {"direvisi_oleh": "baru"}])
def test_alasan_tidak_bisa_membuat_sppbmn_sama_dengan_pdf(dbx, perubahan):
    from fastapi import HTTPException

    async def skenario():
        await _seed_dasar(dbx)
        bast = await _unwrap(rb.buat_bast)(_payload(), request=None, user=USER)
        await dbx.bast_serah_terima.update_one({"id": bast["id"]}, {"$set": perubahan})
        opsi = await rb.opsi_pdf_bast(bast["id"], USER)
        with pytest.raises(HTTPException) as exc:
            await rb.bast_pdf(bast["id"], _user=USER, sertakan_sppbmn=True)
        assert exc.value.status_code == 422
        assert opsi["alasan_sppbmn"] and opsi["alasan_sppbmn"] == exc.value.detail

    _jalan(skenario())


async def _unit(dbx, **ubah):
    await _seed_dasar(dbx)
    await dbx.pejabat.insert_one({"id": "pt", "nama": "Petugas BMN", "nip": "12345",
        "peran": ["penatausahaan_bmn"], "kode_satker": SATKER, "jabatan": "Petugas"})
    data = dict(jenis="operasional_unit", kapasitas_penerima="unit_kerja",
                unit_kerja_penerima="Direktorat Pengembangan Ekosistem Digital",
                pihak_pertama=rb.PihakIn(nama="Petugas BMN", nip="12345"),
                pihak_kedua=rb.PihakIn(nama="Ratna Pemilik Dokumen", nip="197001011990032001",
                                       jabatan="Direktur Pengembangan Ekosistem Digital"))
    data.update(ubah)
    await _unwrap(rb.buat_bast)(_payload(**data), user=USER)
    return await dbx.bast_serah_terima.find_one({})


def test_direktur_kpb_mewakili_unit_sekali_di_pdf_dan_ttd(dbx):
    b = _jalan(_unit(dbx))
    assert b["penerima_merangkap_kpb"] and b["penyerah_atas_nama_kpb"]
    signers = _jalan(rb._penanda_tangan_bast(b, SUPER))
    assert [s["nip"] for s in signers] == ["12345", "197001011990032001"]
    teks = " ".join(_teks_pdf(_jalan(_unwrap(rb.bast_pdf)(b["id"], _user=SUPER))).split())
    assert "Mengetahui" not in teks
    assert "untuk dan atas nama Direktorat Pengembangan Ekosistem Digital" in teks
    assert "Yang Menerima untuk Direktorat" in teks
    assert "pemegang fisik perorangan" in teks
    assert "ahli waris" not in teks


def test_wakil_lain_tetap_mengetahui_kpb(dbx):
    _jalan(dbx.pegawai.insert_one({"id": "p9", "nama": "Sari", "nip": "222", "kode_satker": SATKER}))
    b = _jalan(_unit(dbx, pihak_kedua=rb.PihakIn(nama="Sari", nip="222", jabatan="Kepala Unit")))
    assert not b["penerima_merangkap_kpb"]
    assert len(_jalan(rb._penanda_tangan_bast(b, USER))) == 3
    assert "Mengetahui" in _teks_pdf(_jalan(_unwrap(rb.bast_pdf)(b["id"], _user=USER)))


@pytest.mark.parametrize("ubah,galat", [
    ({"kapasitas_penerima": "perorangan"}, "perorangan"),
    ({"unit_kerja_penerima": "  "}, "Lengkapi unit"),
    ({"pihak_pertama": None}, "harus berbeda"),
    ({"jenis": "penggunaan_melekat"}, "Operasional Unit"),
    ({"surat_pernyataan": True}, "Surat pernyataan"),
])
def test_batas_wakil_unit(dbx, ubah, galat):
    with pytest.raises(rb.HTTPException) as exc:
        _jalan(_unit(dbx, **ubah))
    assert galat in exc.value.detail
    assert _jalan(dbx.bast_serah_terima.count_documents({})) == 0


def test_wakil_unit_tidak_bisa_memilih_penyerah_lintas_satker(dbx):
    with pytest.raises(rb.HTTPException) as exc:
        _jalan(_unit(dbx, pihak_pertama=rb.PihakIn(nama="Bambang Satker Lain", nip="196501011989031001")))
    assert "pejabat penyerah" in exc.value.detail


def test_wakil_unit_kpb_tetap_satu_ttd_setelah_pergantian(dbx):
    from portal_bast_validitas import sidik_isi_bast
    b = _jalan(_unit(dbx))
    _jalan(dbx.pejabat.update_one({"id": "pj-1"}, {"$set": {"nip": "999", "nama": "KPB Baru"}}))
    assert len(_jalan(rb._penanda_tangan_bast(b, USER))) == 2
    for ubah in ({"kapasitas_penerima": "perorangan"}, {"unit_kerja_penerima": "Unit Lain"},
                 {"penerima_merangkap_kpb": False}):
        assert sidik_isi_bast({**b, **ubah}) != sidik_isi_bast(b)


def test_salinan_unit_tanpa_lampiran_penunjukan_pribadi(dbx):
    b = _jalan(_unit(dbx))
    _jalan(dbx.bast_serah_terima.update_one({"id": b["id"]}, {"$unset": {"versi_penugasan_unit": ""}}))
    opsi = _jalan(rb.opsi_pdf_bast(b["id"], _user=USER))
    assert opsi["kapasitas_penerima"] == "unit_kerja"
    assert opsi["alasan_sppbmn"]
    for param in ("sertakan_sppbmn", "surat_pernyataan"):
        with pytest.raises(rb.HTTPException) as exc:
            _jalan(_unwrap(rb.bast_pdf)(b["id"], _user=USER, **{param: True}))
        assert exc.value.status_code == 422


async def _kolektif(dbx, **ubah):
    await dbx.assets.insert_one({"id": "aset-2", "asset_code": "3100102001", "NUP": "2",
                                 "asset_name": "Laptop Kedua", "condition": "Baik"})
    await dbx.pegawai.insert_many([
        {"id": nama, "nama": nama, "nip": nip, "kode_satker": SATKER, "status": "aktif"}
        for nama, nip in [("Candra", "101"), ("Dedi", "102"), ("Eka", "103")]])
    data = dict(asset_ids=["aset-1", "aset-2"], sertakan_sppbmn=True, nomor_sppbmn="SP-UNIT-01",
                surat_pernyataan=True, penyerah_atas_nama_kpb=True, penanggung_jawab_tambahan=[
                    rb.PjTambahanIn(nama="Candra", nip="101", peran_unit="koordinator", cakupan_semua=True),
                    rb.PjTambahanIn(nama="Dedi", nip="102", asset_ids=["aset-1"]),
                    rb.PjTambahanIn(nama="Eka", nip="103", asset_ids=["aset-2"])])
    return await _unit(dbx, **{**data, **ubah})


@pytest.mark.parametrize("surat", [True, False])
def test_paket_unit_per_nup_dan_halaman_ttd(dbx, surat):
    import penugasan_unit as pu
    import sppbmn
    from ttd_lembar_pernyataan import terapkan_lembar_pernyataan
    b = _jalan(_kolektif(dbx, sertakan_sppbmn=surat))
    assert _jalan(rb.opsi_pdf_bast(b["id"], _user=USER))["sptj_unit_tersedia"]
    tugas = pu.penyata(b)
    assert [sorted(x["NUP"] for x in p["aset"]) for p in tugas] == [["1", "2"], ["1"], ["2"]]
    assert {i["asset_id"]: i["penerima"]["nama"] for i in b["portal_otomasi"]["items"]} == {
        "aset-1": "Dedi", "aset-2": "Eka"}
    daftar = sppbmn.peserta(b, terapkan_lembar_pernyataan(_jalan(rb._penanda_tangan_bast(b, USER)), tugas), tugas)
    assert [s["jumlah_ttd"] for s in daftar] == [1, 2 if surat else 1, 1, 1, 1]
    for i, s in enumerate(daftar):
        s["signer_id"] = str(i)
    resp = _jalan(rb.bast_pdf(b["id"], _user=SUPER))
    teks = " ".join(_teks_pdf(resp).split())
    assert "Mengetahui" not in teks
    assert teks.count("SURAT PERNYATAAN TANGGUNG JAWAB") == 3
    assert "KOORDINASI PENGGUNAAN BMN" in teks
    assert teks.count("PENGGUNAAN OPERASIONAL BMN") == 2
    assert len(resp.halaman_sptj) == 3
    peta = pu.peta_ttd(b, daftar, resp.halaman_sptj, resp.awal_sppbmn or 99)
    pu.cek_posisi(peta, daftar[2], {"halaman": peta["2"]}, [], resp.halaman_kpb)
    pu.cek_posisi(peta, daftar[0], {"halaman": resp.halaman_kpb}, [], resp.halaman_kpb)
    with pytest.raises(rb.HTTPException):
        pu.cek_posisi(peta, daftar[0], {"halaman": resp.halaman_kpb + 1}, [], resp.halaman_kpb)
    with pytest.raises(rb.HTTPException):
        pu.cek_posisi(peta, daftar[3], {"halaman": peta["2"]}, [])
    if surat:
        assert "menunjuk Direktorat Pengembangan Ekosistem Digital" in teks
        assert "SP-UNIT-01" in teks
        assert resp.halaman_kpb < peta["2"] < peta["4"] < resp.awal_sppbmn
        assert sppbmn.aturan_ttd(b["sppbmn"], daftar, resp.awal_sppbmn,
                                 resp.awal_sppbmn, resp.halaman_kpb)["kpb_id"] == "1"


@pytest.mark.parametrize("tugas, galat", [
    ([("Dedi", "102", [])], "cakupan NUP"),
    ([("Dedi", "102", ["aset-1"]), ("Dedi", "102", ["aset-2"])], "Gabungkan cakupan"),
    ([("Orang lain", "999999", ["aset-1"])], "satker"),
    ([("Dedi", "102", ["aset-3"])], "tidak termasuk"),
    ([("Dedi", "102", ["aset-1"]), ("Eka", "103", ["aset-1"])], "dua penanggung jawab"),
])
def test_tolak_pembagian_unit(dbx, tugas, galat):
    with pytest.raises(rb.HTTPException) as exc:
        _jalan(_kolektif(dbx, penanggung_jawab_tambahan=[
            rb.PjTambahanIn(nama=nama, nip=nip, asset_ids=ids) for nama, nip, ids in tugas]))
    assert galat in exc.value.detail


def test_koordinasi_saja_tidak_memberi_penguasaan(dbx):
    b = _jalan(_kolektif(dbx, penanggung_jawab_tambahan=[
        rb.PjTambahanIn(nama="Candra", nip="101", peran_unit="koordinator", asset_ids=["aset-2"])]))
    assert all(i["aksi"] == "unit" for i in b["portal_otomasi"]["items"])


def test_salinan_unit_dengan_lampiran_draf_tidak_mengubah_asli(dbx):
    b = _jalan(_kolektif(dbx, sertakan_sppbmn=False, surat_pernyataan=False))
    salinan = _jalan(rb.bast_pdf(b["id"], sertakan_sppbmn=True, surat_pernyataan=True, _user=USER))
    teks = " ".join(_teks_pdf(salinan).split())
    assert "menunjuk Direktorat" in teks and "DRAF" in teks
    assert len(salinan.halaman_sptj) == 3
    asli = _jalan(rb.bast_pdf(b["id"], _user=USER))
    assert not asli.halaman_sptj and not asli.awal_sppbmn


def test_wakil_bukan_kpb_dan_koordinator_terpisah(dbx):
    _jalan(dbx.pegawai.insert_one({"id": "p9", "nama": "Sari", "nip": "222", "kode_satker": SATKER}))
    b = _jalan(_kolektif(dbx, pihak_kedua=rb.PihakIn(nama="Sari", nip="222", jabatan="Direktur")))
    resp = _jalan(rb.bast_pdf(b["id"], _user=USER))
    assert "Mengetahui" in _teks_pdf(resp)
    assert resp.halaman_kpb < min(resp.halaman_sptj)
    assert len(_jalan(rb._penanda_tangan_bast(b, USER))) == 3


def test_pratinjau_sebelum_booking_tidak_menulis(dbx, monkeypatch):
    from unittest.mock import AsyncMock
    from routes import persuratan

    _jalan(_seed_dasar(dbx))
    booking = AsyncMock(return_value=1)
    monkeypatch.setattr(persuratan, "_no_agenda_berikut", booking)
    payload = _payload(nomor="", booking_otomatis=True, surat_pernyataan=True,
                       keterangan="Periksa kelengkapan sebelum digunakan")
    resp = _jalan(rb.pratinjau_bast(payload, user=USER))
    assert resp.media_type == "application/pdf"
    assert "no-store" in resp.headers["Cache-Control"]
    assert resp.headers["Content-Disposition"].startswith("inline")
    teks = " ".join(_teks_pdf(resp).split())
    for bagian in ("PRATINJAU BAST", "Andi Penerima", "Ratna Pemilik Dokumen",
                   "Periksa kelengkapan", "SURAT PERNYATAAN", "3100102001"):
        assert bagian in teks
    booking.assert_not_awaited()
    assert _jalan(dbx.bast_serah_terima.count_documents({})) == 0
    assert _jalan(dbx.surat.count_documents({})) == 0
    assert "bast_terakhir" not in _jalan(dbx.assets.find_one({"id": "aset-1"}))

    hasil = _jalan(rb.buat_bast(payload, user=USER))
    booking.assert_awaited_once()
    assert hasil["nomor"]
    assert _jalan(dbx.bast_serah_terima.count_documents({})) == 1
    assert _jalan(dbx.surat.count_documents({})) == 1
    assert "PRATINJAU BAST" not in _teks_pdf(_jalan(rb.bast_pdf(hasil["id"], _user=USER)))


def test_pratinjau_memeriksa_akses_aset_sebelum_cetak(dbx, monkeypatch):
    from unittest.mock import AsyncMock

    _jalan(_seed_dasar(dbx))
    periksa = AsyncMock(side_effect=rb.HTTPException(403, "Di luar satker"))
    monkeypatch.setattr(rb, "pastikan_akses_aset", periksa)
    with pytest.raises(rb.HTTPException) as galat:
        _jalan(rb.pratinjau_bast(_payload(), user=USER))
    assert galat.value.status_code == 403
    periksa.assert_awaited_once()
    assert _jalan(dbx.bast_serah_terima.count_documents({})) == 0
