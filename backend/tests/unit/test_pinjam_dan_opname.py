"""Review pemilik (1 Des 2026): barang dipinjamkan lewat BAST penggunaan
sementara, dan inventarisasi (opname) persediaan.

Temuan yang diuji di sini:
  Peminjaman
  1. Meminjamkan barang yang masih DIPEGANG pegawai A kepada B menimpa
     pemegang dan mencabut amanah A; BAST pengembalian lalu mengosongkan
     pemegang — A hilang permanen. Kini ditolak: kembalikan dulu.
  2. Barang yang sedang dipinjam bisa diusulkan hapus/pindah tangan/musnah/
     dihentikan atau diserahkan ke orang lain. Kini ditolak sampai kembali.
  3. Kartu Wasdal "BAST sementara lewat tenggat" menghitung juga pinjaman
     yang sudah dikembalikan. Kini hanya yang barangnya masih dipinjam.
  Opname persediaan
  4. Hasil hitung yang SESUAI buku ditolak (400) → tak ada bukti barang
     sudah dihitung. Kini dicatat di register hasil (tanpa jurnal P01).
  5. Satu barang diopname memadamkan pengingat semester untuk seluruh
     gudang. Kini status berdasarkan cakupan seluruh barang.
  6. Persetujuan opname yang tertunda menghitung ulang selisih terhadap
     saldo buku SAAT DISETUJUI. Kini ditolak bila saldo buku berubah.
"""
import asyncio

import pytest
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient

import portal_bast as pb
import shared_utils
from routes.bast import _gerbang_pinjaman
from shared_utils import info_pinjaman_aktif
from tests.unit.test_portal_bast import bast, database, sah, seed  # noqa: F401


def run(coro):
    return asyncio.run(coro)


def _aset(**kw):
    a = {"id": "a1", "asset_code": "3050104001", "NUP": "1", "user": "", "pengguna_nip": ""}
    a.update(kw)
    return a


PINJAM = {"bast_terakhir": {"id": "b9", "jenis": "penggunaan_sementara",
                            "nomor": "BAST/9", "penerima": "Pemegang Dua"},
          "amanah_bast": {"bast_id": "b9", "aksi": "serah"},
          "user": "Pemegang Dua", "pengguna_nip": "456"}


# ── Aturan penggunaan sementara (murni) ──────────────────────────────────

def test_info_pinjaman_aktif():
    assert info_pinjaman_aktif(_aset(**PINJAM))["nomor"] == "BAST/9"
    assert info_pinjaman_aktif(_aset()) == {}
    # Sudah dikembalikan: amanah terakhir "kembali".
    kembali = {**PINJAM, "amanah_bast": {"bast_id": "b10", "aksi": "kembali"},
               "bast_terakhir": {"id": "b10", "jenis": "pengembalian"}}
    assert info_pinjaman_aktif(_aset(**kembali)) == {}
    # Penyerahan tetap (melekat) bukan pinjaman.
    melekat = {**PINJAM, "bast_terakhir": {**PINJAM["bast_terakhir"], "jenis": "penggunaan_melekat"}}
    assert info_pinjaman_aktif(_aset(**melekat)) == {}


def test_tidak_boleh_meminjamkan_barang_yang_masih_dipegang():
    dipegang = _aset(user="Pemegang Satu", pengguna_nip="123",
                     amanah_bast={"bast_id": "b1", "aksi": "serah"},
                     bast_terakhir={"id": "b1", "jenis": "penggunaan_melekat"})
    with pytest.raises(HTTPException) as e:
        _gerbang_pinjaman("penggunaan_sementara", [dipegang])
    assert e.value.status_code == 409 and "masih dipegang Pemegang Satu" in e.value.detail
    # Barang tanpa pemegang (stok satker) boleh dipinjamkan.
    _gerbang_pinjaman("penggunaan_sementara", [_aset()])
    # Label pemakai tanpa NIP (mis. nama ruangan hasil impor) tidak memblok.
    _gerbang_pinjaman("penggunaan_sementara", [_aset(user="Ruang Rapat")])


def test_barang_dipinjam_hanya_menerima_pengembalian_atau_revisinya():
    a = _aset(**PINJAM)
    for jenis in ("penggunaan_melekat", "mutasi_pengguna", "penggunaan_sementara"):
        with pytest.raises(HTTPException) as e:
            _gerbang_pinjaman(jenis, [a])
        assert "sedang dipinjam" in e.value.detail
    _gerbang_pinjaman("pengembalian", [a])
    _gerbang_pinjaman("pengembalian_almarhum", [a])
    # Perpanjangan = revisi BAST pinjaman itu sendiri.
    _gerbang_pinjaman("penggunaan_sementara", [a], sumber_revisi={"id": "b9"})


# ── Alur nyata lewat finalisasi BAST ─────────────────────────────────────

def test_pinjam_lalu_kembali_dan_penjaga_modul_lain(database, monkeypatch):  # noqa: F811
    monkeypatch.setattr(shared_utils, "db", database)

    async def skenario():
        await seed(database)
        await bast(database, "b2", "p2", "penggunaan_sementara",
                   jangka_dari="2026-11-01", jangka_sampai="2026-11-20")
        assert (await sah(database, "b2"))["status"] == "selesai"
        a = await database.assets.find_one({"id": "a1"})
        assert info_pinjaman_aktif(a)["peminjam"] == "Pemegang Dua"
        for tindakan in ("diusulkan penghapusan", "diusulkan pemindahtanganan"):
            with pytest.raises(HTTPException) as e:
                await shared_utils.pastikan_tidak_dipinjam(["a1"], tindakan)
            assert e.value.status_code == 409 and tindakan in e.value.detail
        await shared_utils.pastikan_tidak_dipinjam(["a2"], "dihapus")   # a2 tidak dipinjam

        import routes.wasdal as rw
        monkeypatch.setattr(rw, "db", database)
        semua = lambda q: q  # noqa: E731 — tanpa scope satker
        assert await rw._hitung_pinjaman_lewat_tenggat(semua) == 1

        await bast(database, "b3", "p2", "pengembalian")
        assert (await sah(database, "b3"))["status"] == "selesai"
        a = await database.assets.find_one({"id": "a1"})
        assert info_pinjaman_aktif(a) == {} and a["user"] == ""
        await shared_utils.pastikan_tidak_dipinjam(["a1"], "diusulkan penghapusan")
        # Sudah kembali → tidak lagi dihitung lewat tenggat.
        assert await rw._hitung_pinjaman_lewat_tenggat(semua) == 0
    run(skenario())


# ── Opname persediaan ────────────────────────────────────────────────────

@pytest.fixture
def psd(monkeypatch):
    import routes.persediaan as rps
    from tests.unit.test_siklus_bmn_e2e import _tambal_find_and_modify
    _tambal_find_and_modify(monkeypatch)   # cacat mongomock, bukan aplikasi
    db = AsyncMongoMockClient()["opname"]
    monkeypatch.setattr(rps, "db", db)
    monkeypatch.setattr(shared_utils, "db", db)
    return db, rps


async def _barang(db, iid, stok, harga=1000):
    await db.persediaan.insert_one({
        "id": iid, "kode_satker": "", "kode_barang": "1010301001", "nup": iid,
        "nama_barang": f"Kertas {iid}", "satuan": "rim", "stok": stok, "version": 1,
        "batches": [{"id": f"L-{iid}", "tanggal": "2026-07-01", "qty": stok,
                     "harga": harga, "sisa": stok}] if stok else []})


ADMIN = {"username": "petugas", "role": "admin", "kode_satker": ""}


def test_opname_sesuai_buku_dicatat_tanpa_jurnal(psd):
    db, rps = psd

    async def skenario():
        await _barang(db, "i1", 10)
        r = await rps.opname_persediaan("i1", rps.OpnameIn(stok_fisik=10, stok_buku=10), user=ADMIN)
        assert "sesuai buku" in r["message"] and r["transaksi"] is None
        assert await db.transaksi_persediaan.count_documents({}) == 0
        h = await db.opname_persediaan_hasil.find_one({"persediaan_id": "i1"})
        assert h["selisih"] == 0 and h["stok_fisik"] == 10
    run(skenario())


def test_opname_selisih_wajib_alasan_dan_tercatat_di_keduanya(psd):
    db, rps = psd

    async def skenario():
        await _barang(db, "i1", 10)
        with pytest.raises(HTTPException) as e:
            await rps.opname_persediaan("i1", rps.OpnameIn(stok_fisik=8), user=ADMIN)
        assert e.value.status_code == 400 and "Alasan" in e.value.detail
        r = await rps.opname_persediaan(
            "i1", rps.OpnameIn(stok_fisik=8, alasan="Susut pemakaian", stok_buku=10), user=ADMIN)
        assert r["stok"] == 8
        h = await db.opname_persediaan_hasil.find_one({"persediaan_id": "i1"})
        assert h["selisih"] == -2 and h["jurnal_id"] == r["transaksi"]["id"]
    run(skenario())


def test_opname_ditolak_bila_saldo_buku_berubah_sejak_dihitung(psd):
    db, rps = psd

    async def skenario():
        await _barang(db, "i1", 12)   # dihitung saat buku 10, lalu ada masuk 2
        with pytest.raises(HTTPException) as e:
            await rps.opname_persediaan(
                "i1", rps.OpnameIn(stok_fisik=10, alasan="hitung", stok_buku=10), user=ADMIN)
        assert e.value.status_code == 409 and "Saldo buku berubah" in e.value.detail
        assert (await db.persediaan.find_one({"id": "i1"}))["stok"] == 12
    run(skenario())


def test_status_opname_berdasarkan_cakupan_seluruh_barang(psd, monkeypatch):
    db, rps = psd
    import persediaan_utils
    monkeypatch.setattr(rps, "today_wib", lambda: "2026-12-01")

    async def skenario():
        for iid in ("i1", "i2", "i3"):
            await _barang(db, iid, 5)
        await db.opname_persediaan_hasil.insert_one(
            {"persediaan_id": "i1", "tanggal": "2026-11-30", "selisih": 0})
        s = await rps.opname_status(_user=ADMIN)
        assert (s["sudah"], s["diopname"], s["total"]) == (False, 1, 3)
        assert "1 dari 3" in s["pesan"]
        await db.opname_persediaan_hasil.insert_many([
            {"persediaan_id": "i2", "tanggal": "2026-11-30", "selisih": 0},
            {"persediaan_id": "i3", "tanggal": "2026-07-02", "selisih": 0}])
        s = await rps.opname_status(_user=ADMIN)
        assert s["sudah"] is True and s["pesan"] == ""
        # Hitungan semester lalu tidak terhitung untuk semester berjalan.
        assert persediaan_utils.status_cakupan_opname("2026-06-30", "2026-12-01", 0, 3)["sudah"] is False
    run(skenario())
