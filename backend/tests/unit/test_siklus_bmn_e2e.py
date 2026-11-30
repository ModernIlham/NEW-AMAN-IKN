"""Satu aset melewati SELURUH siklus BMN — pengadaan sampai penghapusan.

Permintaan pemilik (30 Nov 2026): *"review testing aplikasi mulai dari
pengadaan hingga sampai paling akhirnya dan penatausahaannya, agar alurnya
jelas"*. Sebelum berkas ini, setiap modul hanya diuji di dalam batasnya
sendiri — bahkan uji pengadaan MEMATIKAN `catat_mutasi_bmn`. Padahal yang
menyambung tahap-tahap siklus justru jurnal Buku Barang (`mutasi_bmn`): bila
satu sambungan putus, semua modul tetap hijau sementara laporan penatausahaan
(Buku Barang, LBKP, CaLBMN) salah.

Di sini handler HTTP sungguhan dipanggil berurutan atas SATU basis data
tiruan bersama, jurnal dibiarkan hidup, lalu penatausahaan diperiksa:

  Pengadaan (101) → Penggunaan (PSP) → Pemeliharaan (202) → Penilaian
  (204/205) → Penghapusan (301) → Buku Barang: saldo kembali NOL.

Invarian yang diuji di setiap jalur keluar: setelah aset keluar pembukuan,
saldo nilai jurnal aset itu = 0 dan aset tak lagi tampil di DBKP. Uji ini
menemukan tiga sambungan putus (diperbaiki bersama berkas ini):
  A. kapitalisasi SETELAH revaluasi tak menaikkan nilai buku (nilai wajar);
  B. jurnal 204/205 memakai `nilai_lama` ketikan operator, bukan nilai buku;
  C. jurnal keluar (pemindahtanganan, serah idle, alih status, henti guna)
     memakai harga perolehan, bukan nilai buku setelah revaluasi.
"""
import asyncio
import sys

import pytest
from mongomock_motor import AsyncMongoMockClient

import routes.pengadaan as r_pengadaan
import routes.penggunaan as r_penggunaan
import routes.pemeliharaan as r_pemeliharaan
import routes.penilaian as r_penilaian
import routes.penghapusan as r_penghapusan
import routes.mutasi_bmn as r_mutasi
import routes.pemindahtanganan as r_pt
import routes.pemusnahan as r_pemusnahan
import routes.penggunaan as r_guna
import routes.assets  # noqa: F401 — jalur create aset dipakai pengadaan
import shared_utils  # noqa: F401 — db dibagi semua modul
from pembukuan_utils import nilai_buku_aset, parse_harga

ADMIN = {"username": "admin.satker", "role": "admin", "name": "Admin",
         "kode_satker": ""}
KEGIATAN = "keg-siklus"


def _unwrap(fn):
    while hasattr(fn, "__wrapped__"):
        fn = fn.__wrapped__
    return fn


def _jalan(coro):
    return asyncio.get_event_loop_policy().new_event_loop().run_until_complete(coro)


async def _diam(*a, **k):
    return None


def _tambal_find_and_modify(monkeypatch):
    """Cacat mongomock, bukan aplikasi: dengan `projection={"_id": 0}` ia
    kehilangan `_id` lalu mencari ulang dokumen AFTER memakai filter asli —
    filter berisi status lama (pola CAS transisi) tak lagi cocok → None, dan
    handler menjawab 409. MongoDB sungguhan mengembalikan dokumen per `_id`."""
    import mongomock.collection as mc
    asli = mc.Collection._find_and_modify

    def tambal(self, query, projection=None, update=None, upsert=False, sort=None,
               *args, **kwargs):
        doc = self.find_one(query, projection={"_id": 1}, sort=sort)
        if doc and "_id" in doc:
            query = {"_id": doc["_id"]}
        return asli(self, query, projection, update, upsert, sort, *args, **kwargs)
    monkeypatch.setattr(mc.Collection, "_find_and_modify", tambal)


@pytest.fixture()
def dbx(monkeypatch):
    """SATU Mongo tiruan untuk SEMUA modul backend yang memegang `db`."""
    from db import db as db_asli
    _tambal_find_and_modify(monkeypatch)
    fake = AsyncMongoMockClient()["siklus"]
    for nama, mod in list(sys.modules.items()):
        if mod is None or getattr(mod, "db", None) is not db_asli:
            continue
        monkeypatch.setattr(mod, "db", fake, raising=False)
    # Efek samping di luar siklus (siaran realtime, indeks cari) dimatikan —
    # kegagalannya tak boleh menyamar jadi kegagalan alur.
    for mod in list(sys.modules.values()):
        if mod is None or not getattr(mod, "__file__", "") or "backend" not in mod.__file__:
            continue
        for nama in ("notify_asset_change", "broadcast_event", "invalidate_asset_caches"):
            if callable(getattr(mod, nama, None)):
                monkeypatch.setattr(mod, nama, _diam, raising=False)
        for nama in ("jadwalkan_sync", "jadwalkan_hapus"):
            if callable(getattr(mod, nama, None)):
                monkeypatch.setattr(mod, nama, lambda *a, **k: None, raising=False)
    return fake


async def _seed(dbx):
    await dbx.inventory_activities.insert_one(
        {"id": KEGIATAN, "nama_kegiatan": "Inventarisasi 2026", "kode_satker": "",
         "status": "berjalan", "tanggal_mulai": "2026-01-02",
         # Sudah lewat: data kegiatan boleh mengalir ke DBKP (W9), tetapi
         # BELUM disahkan — kegiatan disahkan mengunci mutasi nilai (423).
         "tanggal_selesai": "2026-02-28"})
    await dbx.categories.insert_one({"kode_aset": "3050102001", "label": "Peralatan Kantor"})


async def _jurnal(dbx, asset_id):
    return [j async for j in dbx.mutasi_bmn.find({"asset_id": asset_id}, {"_id": 0})
            .sort([("tanggal_buku", 1), ("created_at", 1)])]


def _saldo(jurnal):
    """Saldo nilai ASET TETAP di Buku Barang menurut ARAH RESMI tiap kode
    (registry SIMAK yang juga dipakai CaLBMN). Mutasi di dalam kelompok BMN
    dihentikan (192/39x) bukan mutasi Aset Tetap — sama dengan CaLBMN."""
    from lbp_utils import KODE_MUTASI_BMN_DIHENTIKAN
    from mutasi_bmn_utils import arah_transaksi
    tanda = {"tambah": 1, "kurang": -1}
    return sum(tanda.get(arah_transaksi(j.get("kode_transaksi")), 0)
               * float(j.get("nilai") or 0) for j in jurnal
               if j.get("kode_transaksi") not in KODE_MUTASI_BMN_DIHENTIKAN)


def _saldo_dihentikan(jurnal):
    """Saldo kelompok BMN dihentikan (Aset Lain-lain): 401 masuk, 402 dan
    39x keluar, 192 masuk."""
    from lbp_utils import KODE_MUTASI_BMN_DIHENTIKAN
    total = 0.0
    for j in jurnal:
        k, n = j.get("kode_transaksi"), float(j.get("nilai") or 0)
        if k in ("401", "192"):
            total += n
        elif k == "402" or k in KODE_MUTASI_BMN_DIHENTIKAN:
            total -= n
    return total


def _kode(jurnal):
    return [(j["kode_transaksi"], int(j["nilai"])) for j in jurnal]


async def _pengadaan(dbx, harga=10_000_000):
    rec = await _unwrap(r_pengadaan.buat_perolehan)(r_pengadaan.PerolehanIn(
        jenis="pembelian", pihak="PT Sumber Rejeki", nomor_kontrak="KTR-01/2026",
        nomor_bast="BAST-01/2026", tanggal_bast="2026-03-10",
        barang=[r_pengadaan.BarangIn(uraian="Laptop Kerja", kode="3050102001",
                                     jumlah=1, harga_satuan=harga)]), user=ADMIN)
    await _unwrap(r_pengadaan.buat_draft_aset_dari_perolehan)(
        rec["id"], r_pengadaan.BuatDraftAsetIn(activity_id=KEGIATAN), user=ADMIN)
    p = await dbx.pengadaan.find_one({"id": rec["id"]})
    asset_id = p["barang"][0]["asset_id"]
    assert asset_id, "barang perolehan tak tertaut ke aset"
    return rec, asset_id


async def _psp(asset_id):
    sk = await _unwrap(r_penggunaan.catat_psp)(r_penggunaan.PspIn(
        jenis="psp", nomor_sk="KEP-01/PSP/2026", tanggal_sk="2026-04-01",
        penetap="Pengguna Barang", asset_ids=[asset_id]), user=ADMIN)
    return sk


async def _kapitalisasi(asset_id, biaya, tanggal="2026-05-10"):
    rec = await _unwrap(r_pemeliharaan.create_pemeliharaan)(r_pemeliharaan.PemeliharaanIn(
        asset_id=asset_id, tanggal=tanggal, jenis="berat",
        uraian="Penggantian motherboard", biaya=biaya, pelaksana="CV Servis"),
        user=ADMIN)
    assert rec.get("indikasi_kapitalisasi"), "biaya tak melewati ambang kapitalisasi"
    return await _unwrap(r_pemeliharaan.posting_kapitalisasi)(
        rec["id"], r_pemeliharaan.KapitalisasiIn(), admin=ADMIN)


async def _revaluasi(asset_id, lama, baru, tanggal="2026-06-15"):
    k = await _unwrap(r_penilaian.catat_koreksi_nilai)(r_penilaian.KoreksiNilaiIn(
        asset_id=asset_id, jenis="revaluasi", jenis_dokumen="laporan_penilaian",
        nomor_dokumen="LP-07/2026", tanggal_dokumen=tanggal,
        nilai_lama=lama, nilai_baru=baru), user=ADMIN)
    return await _unwrap(r_penilaian.tandai_tercatat_sakti)(k["id"], user=ADMIN)


async def _rusak_berat(asset_id, tanggal="2026-10-01"):
    """Pemeriksaan menyatakan aset Rusak Berat — lewat jalur aplikasi sungguhan
    (catatan pemeliharaan `kondisi_setelah`), syarat kandidat penghapusan."""
    await _unwrap(r_pemeliharaan.create_pemeliharaan)(r_pemeliharaan.PemeliharaanIn(
        asset_id=asset_id, tanggal=tanggal, jenis="ringan",
        uraian="Pemeriksaan: tidak dapat diperbaiki", biaya=0,
        kondisi_setelah="Rusak Berat"), user=ADMIN)


async def _penghapusan(asset_id):
    u = await _unwrap(r_penghapusan.buat_usulan)(
        r_penghapusan.UsulanIn(asset_id=asset_id, keterangan="Rusak berat"), user=ADMIN)
    await _unwrap(r_penghapusan.transisi_usulan)(
        u["id"], r_penghapusan.TransisiIn(status="diproses"), admin=ADMIN)
    return await _unwrap(r_penghapusan.transisi_usulan)(
        u["id"], r_penghapusan.TransisiIn(status="sk_terbit", nomor_sk="KEP-09/HPS/2026",
                                          tanggal_sk="2026-11-20"), admin=ADMIN)


async def _pemindahtanganan(asset_id, bentuk="hibah"):
    u = await _unwrap(r_pt.buat_usulan_pt)(r_pt.UsulanPtIn(
        bentuk=bentuk, pihak="Pemda Penajam", asset_ids=[asset_id]), user=ADMIN)
    T = r_pt.TransisiPtIn
    await _unwrap(r_pt.transisi_pt)(u["id"], T(status="disetujui",
                                               nomor_persetujuan="S-11/MK/2026",
                                               tanggal_persetujuan="2026-10-01"), admin=ADMIN)
    await _unwrap(r_pt.transisi_pt)(u["id"], T(status="dilaksanakan",
                                               nomor_dokumen="NH-02/2026"), admin=ADMIN)
    return await _unwrap(r_pt.transisi_pt)(u["id"], T(
        status="selesai", nomor_sk_penghapusan="KEP-12/HPS/2026",
        tanggal_sk_penghapusan="2026-10-20"), admin=ADMIN)


def _regex_mongomock(q):
    """mongomock tak mengenal `{"$not": {"$regex", "$options"}}` (MongoDB
    mengenalnya) — terjemahkan ke `{"$not": re.compile(...)}` yang setara."""
    import re
    if isinstance(q, list):
        return [_regex_mongomock(x) for x in q]
    if not isinstance(q, dict):
        return q
    if set(q) == {"$not"} and isinstance(q["$not"], dict) and "$regex" in q["$not"]:
        flags = re.I if "i" in str(q["$not"].get("$options") or "") else 0
        return {"$not": re.compile(q["$not"]["$regex"], flags)}
    return {k: _regex_mongomock(v) for k, v in q.items()}


async def _dbkp_memuat(asset_id, dbx):
    """Filter yang SAMA dengan /pembukuan/dbkp (filter_aset_pembukuan +
    active_asset_filter) — aset yang keluar buku tak boleh ikut."""
    from report_filters import active_asset_filter
    from shared_utils import filter_aset_pembukuan
    q = _regex_mongomock(await filter_aset_pembukuan(ADMIN, active_asset_filter()))
    return bool(await dbx.assets.find_one({"$and": [q, {"id": asset_id}]}))


# ── Alur lazim ────────────────────────────────────────────────────────────

def test_siklus_penuh_pengadaan_sampai_penghapusan(dbx):
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        assert _kode(await _jurnal(dbx, aid)) == [("101", 10_000_000)]
        assert await _dbkp_memuat(aid, dbx)

        sk = await _psp(aid)
        assert sk["nomor_sk"] == "KEP-01/PSP/2026"

        await _kapitalisasi(aid, 3_000_000)
        a = await dbx.assets.find_one({"id": aid})
        assert parse_harga(a["purchase_price"]) == 13_000_000

        await _revaluasi(aid, 13_000_000, 15_000_000)
        a = await dbx.assets.find_one({"id": aid})
        assert nilai_buku_aset(a) == 15_000_000

        await _rusak_berat(aid)
        await _penghapusan(aid)
        a = await dbx.assets.find_one({"id": aid})
        assert a["dihapus"] is True
        jurnal = await _jurnal(dbx, aid)
        assert _kode(jurnal) == [("101", 10_000_000), ("202", 3_000_000),
                                 ("204", 2_000_000), ("301", 15_000_000)]
        assert _saldo(jurnal) == 0
        assert not await _dbkp_memuat(aid, dbx)

        # Buku Barang (layar Pembukuan) menampilkan keempat jurnal yang sama.
        buku = await _unwrap(r_mutasi.daftar_mutasi)(asset_id=aid, _user=ADMIN)
        baris = buku.get("items") or buku.get("data") or []
        assert sorted(b["kode_transaksi"] for b in baris) == ["101", "202", "204", "301"]
    _jalan(skenario())


# ── Bug A: kapitalisasi setelah revaluasi ─────────────────────────────────

def test_kapitalisasi_setelah_revaluasi_ikut_menaikkan_nilai_buku(dbx):
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        await _revaluasi(aid, 10_000_000, 15_000_000, tanggal="2026-04-15")
        await _kapitalisasi(aid, 3_000_000, tanggal="2026-05-10")
        a = await dbx.assets.find_one({"id": aid})
        assert parse_harga(a["purchase_price"]) == 13_000_000   # historis tetap
        assert nilai_buku_aset(a) == 18_000_000                  # dulu 15 jt
        await _rusak_berat(aid)
        await _penghapusan(aid)
        jurnal = await _jurnal(dbx, aid)
        assert jurnal[-1]["kode_transaksi"] == "301"
        assert int(jurnal[-1]["nilai"]) == 18_000_000
        assert _saldo(jurnal) == 0                               # dulu 3 jt
    _jalan(skenario())


# ── Bug B: nilai_lama salah ketik ─────────────────────────────────────────

def test_jurnal_revaluasi_dari_nilai_buku_bukan_ketikan_nilai_lama(dbx):
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        await _kapitalisasi(aid, 3_000_000)              # nilai buku 13 jt
        res = await _revaluasi(aid, 12_000_000, 15_000_000)  # salah ketik 12 jt
        # Selisih terlihat di register, tidak disembunyikan.
        assert res["nilai_buku_sistem"] == 13_000_000 and res["selisih_buku"] == 2_000_000
        reg = await dbx.penilaian_koreksi.find_one({"id": res["id"]})
        assert reg["selisih_buku"] == 2_000_000 and reg["nilai_lama"] == 12_000_000
        j204 = [j for j in await _jurnal(dbx, aid) if j["kode_transaksi"] == "204"]
        assert [int(j["nilai"]) for j in j204] == [2_000_000]   # dulu 3 jt
        assert "nilai lama di dokumen" in j204[0]["keterangan"]
        await _rusak_berat(aid)
        await _penghapusan(aid)
        assert _saldo(await _jurnal(dbx, aid)) == 0              # dulu 1 jt
    _jalan(skenario())


def test_revaluasi_turun_menjurnal_205(dbx):
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        await _revaluasi(aid, 10_000_000, 6_000_000)
        await _rusak_berat(aid)
        await _penghapusan(aid)
        jurnal = await _jurnal(dbx, aid)
        assert _kode(jurnal) == [("101", 10_000_000), ("205", 4_000_000),
                                 ("301", 6_000_000)]
        assert _saldo(jurnal) == 0
    _jalan(skenario())


def test_nilai_lama_benar_tidak_menambah_catatan_selisih(dbx):
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        res = await _revaluasi(aid, 10_000_000, 15_000_000)
        assert "selisih_buku" not in res
        reg = await dbx.penilaian_koreksi.find_one({"id": res["id"]})
        assert "selisih_buku" not in reg
    _jalan(skenario())


# ── Bug C: jalur keluar lain memakai nilai buku ───────────────────────────

@pytest.mark.parametrize("bentuk,kode", [("hibah", "303"), ("tukar_menukar", "301")])
def test_pemindahtanganan_setelah_revaluasi_saldo_nol(dbx, bentuk, kode):
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        await _revaluasi(aid, 10_000_000, 15_000_000)
        await _pemindahtanganan(aid, bentuk)
        a = await dbx.assets.find_one({"id": aid})
        assert a["dihapus"] is True
        jurnal = await _jurnal(dbx, aid)
        assert jurnal[-1]["kode_transaksi"] == kode
        # Tanggal buku = tanggal SK (dulu tanggal transisi diklik).
        assert jurnal[-1]["tanggal_buku"] == "2026-10-20"
        assert a["penghapusan"]["tanggal_sk"] == "2026-10-20"
        assert int(jurnal[-1]["nilai"]) == 15_000_000            # dulu 10 jt
        assert _saldo(jurnal) == 0                               # dulu 5 jt
        assert not await _dbkp_memuat(aid, dbx)
    _jalan(skenario())


def test_pemusnahan_berujung_usulan_penghapusan(dbx):
    """Pemusnahan (BA) → usulkan penghapusan → SK: jalur ke 301 yang sama."""
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        await _rusak_berat(aid)
        ba = await _unwrap(r_pemusnahan.buat_pemusnahan)(r_pemusnahan.PemusnahanIn(
            nomor_ba="BA-03/MSN/2026", tanggal_ba="2026-11-01", cara="dihancurkan",
            nomor_persetujuan="S-20/MK/2026", asset_ids=[aid]), user=ADMIN)
        await _unwrap(r_pemusnahan.usulkan_penghapusan_dari_ba)(ba["id"], user=ADMIN)
        u = await dbx.usulan_penghapusan.find_one({"asset_id": aid})
        assert u, "BA pemusnahan tak menghasilkan usulan penghapusan"
        T = r_penghapusan.TransisiIn
        await _unwrap(r_penghapusan.transisi_usulan)(u["id"], T(status="diproses"), admin=ADMIN)
        await _unwrap(r_penghapusan.transisi_usulan)(u["id"], T(
            status="sk_terbit", nomor_sk="KEP-15/HPS/2026", tanggal_sk="2026-11-25"),
            admin=ADMIN)
        jurnal = await _jurnal(dbx, aid)
        assert _kode(jurnal) == [("101", 10_000_000), ("301", 10_000_000)]
        assert _saldo(jurnal) == 0
    _jalan(skenario())


def test_penghapusan_tidak_menjurnal_dua_kali(dbx):
    """SK penghapusan lalu PT selesai dengan aset yang sama: aset sudah keluar
    buku → PT tak boleh lagi menjurnal 301/303 (saldo jadi negatif)."""
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        await _rusak_berat(aid)
        await _penghapusan(aid)
        with pytest.raises(Exception):
            await _pemindahtanganan(aid)          # ditolak: sudah dihapus
        assert _saldo(await _jurnal(dbx, aid)) == 0
    _jalan(skenario())




# ── BMN dihentikan dari penggunaan: keluar lewat 39x, bukan 30x ───────────

async def _jadikan_idle(dbx, aid):
    await dbx.assets.update_one({"id": aid}, {"$set": {"status": "Nonaktif", "user": ""}})


def test_bmn_idle_diserahkan_tidak_dikurangkan_dua_kali(dbx):
    """Usul serah = 401 (keluar Aset Tetap); diserahkan = 392 (keluar kelompok
    BMN dihentikan). Dulu 302 → Aset Tetap berkurang dua kali (saldo −10 jt)."""
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        await _jadikan_idle(dbx, aid)
        t = await _unwrap(r_guna.buat_tiket_idle)(r_guna.TiketIdleIn(asset_id=aid), user=ADMIN)
        T = r_guna.TransisiIdleIn
        await _unwrap(r_guna.transisi_idle)(t["id"], T(status="usul_serah", nomor_usulan="S-1/2026"), admin=ADMIN)
        await _unwrap(r_guna.transisi_idle)(t["id"], T(status="diserahkan", nomor_bast_serah="BAST-9/2026"), admin=ADMIN)
        jurnal = await _jurnal(dbx, aid)
        assert _kode(jurnal) == [("101", 10_000_000), ("401", 10_000_000), ("392", 10_000_000)]
        assert _saldo(jurnal) == 0 and _saldo_dihentikan(jurnal) == 0
        assert not await _dbkp_memuat(aid, dbx)
    _jalan(skenario())


def test_henti_guna_lalu_dihapus_memakai_391(dbx):
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        await _unwrap(r_guna.catat_henti_guna)(r_guna.HentiGunaIn(
            asset_id=aid, nomor_dokumen="BA-HG/01/2026", tanggal_dokumen="2026-08-01",
            alasan="Tidak dipakai untuk tusi"), user=ADMIN)
        await _rusak_berat(aid)
        await _penghapusan(aid)
        jurnal = await _jurnal(dbx, aid)
        assert [k for k, _ in _kode(jurnal)] == ["101", "401", "391"]
        assert _saldo(jurnal) == 0 and _saldo_dihentikan(jurnal) == 0
    _jalan(skenario())


def test_digunakan_kembali_lalu_dihapus_kembali_ke_301(dbx):
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        h = await _unwrap(r_guna.catat_henti_guna)(r_guna.HentiGunaIn(
            asset_id=aid, nomor_dokumen="BA-HG/02/2026", tanggal_dokumen="2026-08-01",
            alasan="Tidak dipakai untuk tusi"), user=ADMIN)
        await _unwrap(r_guna.gunakan_kembali_henti)(h["id"], r_guna.GunakanKembaliIn(
            nomor_dokumen="BA-GK/01/2026", tanggal_dokumen="2026-09-01"), admin=ADMIN)
        await _rusak_berat(aid)
        await _penghapusan(aid)
        jurnal = await _jurnal(dbx, aid)
        assert [k for k, _ in _kode(jurnal)] == ["101", "401", "402", "301"]
        assert _saldo(jurnal) == 0 and _saldo_dihentikan(jurnal) == 0
    _jalan(skenario())


def test_calbmn_tabel_aset_tetap_tidak_menghitung_39x():
    from lbp_utils import susun_mutasi_per_transaksi
    jurnal = [{"kode_transaksi": "401", "jumlah": 1, "nilai": 10},
              {"kode_transaksi": "392", "jumlah": 1, "nilai": 10}]
    hasil = susun_mutasi_per_transaksi(jurnal, saldo_awal_qty=1, saldo_awal_nilai=10)
    assert [b[0] for b in hasil["baris"]] == ["000", "401"]
    assert hasil["total"] == (0, 0)


# ── Tutup buku: kunci PERIODE, bukan segel kegiatan ───────────────────────

async def _sahkan_kegiatan(dbx):
    await dbx.inventory_activities.update_one(
        {"id": KEGIATAN}, {"$set": {"status_pengesahan": "disahkan"}})


def test_kegiatan_disahkan_tetap_menerima_kapitalisasi_dan_revaluasi(dbx):
    """Segel kegiatan melindungi hasil sensus; transaksi nilai berdokumen
    sesudahnya tetap dibukukan (dulu 423)."""
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        await _sahkan_kegiatan(dbx)
        await _kapitalisasi(aid, 3_000_000)
        await _revaluasi(aid, 13_000_000, 15_000_000)
        assert _kode(await _jurnal(dbx, aid)) == [
            ("101", 10_000_000), ("202", 3_000_000), ("204", 2_000_000)]
    _jalan(skenario())


def test_periode_terkunci_menolak_lalu_bisa_diulang_setelah_dibuka(dbx):
    from fastapi import HTTPException
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        await dbx.periode_pelaporan.insert_one(
            {"id": "p1", "kode_satker": "", "tahun": 2026, "semester": 1,
             "label": "Semester I 2026", "status": "terkunci"})
        rec = await _unwrap(r_pemeliharaan.create_pemeliharaan)(r_pemeliharaan.PemeliharaanIn(
            asset_id=aid, tanggal="2026-05-10", jenis="berat",
            uraian="Penggantian motherboard", biaya=3_000_000, pelaksana="CV Servis"),
            user=ADMIN)
        with pytest.raises(HTTPException) as e:
            await _unwrap(r_pemeliharaan.posting_kapitalisasi)(
                rec["id"], r_pemeliharaan.KapitalisasiIn(), admin=ADMIN)
        assert e.value.status_code == 423 and "Semester I 2026" in e.value.detail
        # Penolakan terjadi SEBELUM penanda CAS — catatan tidak macet "diposting".
        assert not (await dbx.pemeliharaan.find_one({"id": rec["id"]})).get("kapitalisasi_diposting")
        # Revaluasi bertanggal Semester II (terbuka) tetap jalan.
        await _revaluasi(aid, 10_000_000, 12_000_000, tanggal="2026-08-01")
        # Revaluasi bertanggal semester terkunci ditolak, register bisa diulang.
        with pytest.raises(HTTPException) as e2:
            await _revaluasi(aid, 12_000_000, 14_000_000, tanggal="2026-03-01")
        assert e2.value.status_code == 423
        reg = await dbx.penilaian_koreksi.find_one({"tanggal_dokumen": "2026-03-01"})
        assert reg["status_sakti"] == "belum_dicatat"
        await dbx.periode_pelaporan.update_one({"id": "p1"}, {"$set": {"status": "terbuka"}})
        await _unwrap(r_pemeliharaan.posting_kapitalisasi)(
            rec["id"], r_pemeliharaan.KapitalisasiIn(), admin=ADMIN)
        assert ("202", 3_000_000) in _kode(await _jurnal(dbx, aid))
    _jalan(skenario())


# ── Penyajian: BMN dihentikan = Aset Lain-lain di DBKP/LBKP/CaLBMN ────────

async def _baris_dbkp(dbx):
    from pembukuan_utils import build_dbkp_rows
    aset = [a async for a in dbx.assets.find({"dihapus": {"$ne": True}}, {"_id": 0})]
    rows, total = build_dbkp_rows(aset)
    return {r["golongan"]: r["jumlah_total"] for r in rows}, total


def test_henti_guna_pindah_ke_aset_lain_lain_lalu_kembali(dbx):
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        assert (await _baris_dbkp(dbx))[0] == {"3": 1}
        h = await _unwrap(r_guna.catat_henti_guna)(r_guna.HentiGunaIn(
            asset_id=aid, nomor_dokumen="BA-HG/03/2026", tanggal_dokumen="2026-08-01",
            alasan="Tidak dipakai untuk tusi"), user=ADMIN)
        a = await dbx.assets.find_one({"id": aid})
        assert a["penghentian"]["aktif"] is True and a["penghentian"]["tanggal"] == "2026-08-01"
        baris, total = await _baris_dbkp(dbx)
        assert baris == {"AL": 1} and total["jumlah_total"] == 1   # tetap BMN
        await _unwrap(r_guna.gunakan_kembali_henti)(h["id"], r_guna.GunakanKembaliIn(
            nomor_dokumen="BA-GK/02/2026", tanggal_dokumen="2026-09-01"), admin=ADMIN)
        assert (await _baris_dbkp(dbx))[0] == {"3": 1}
    _jalan(skenario())


def test_usul_serah_idle_memasang_penanda_dihentikan(dbx):
    async def skenario():
        await _seed(dbx)
        _, aid = await _pengadaan(dbx, 10_000_000)
        await _jadikan_idle(dbx, aid)
        t = await _unwrap(r_guna.buat_tiket_idle)(r_guna.TiketIdleIn(asset_id=aid), user=ADMIN)
        T = r_guna.TransisiIdleIn
        await _unwrap(r_guna.transisi_idle)(t["id"], T(status="usul_serah", nomor_usulan="S-2/2026"), admin=ADMIN)
        assert (await _baris_dbkp(dbx))[0] == {"AL": 1}
        await _unwrap(r_guna.transisi_idle)(t["id"], T(status="digunakan_kembali"), admin=ADMIN)
        assert (await _baris_dbkp(dbx))[0] == {"3": 1}
    _jalan(skenario())


def test_backfill_penghentian_dari_jurnal_lama(dbx):
    import shared_utils as su
    async def skenario():
        await dbx.assets.insert_many([{"id": "a1"}, {"id": "a2"}, {"id": "a3"}])
        await dbx.mutasi_bmn.insert_many([
            {"asset_id": "a1", "kode_transaksi": "401", "tanggal_buku": "2026-03-01", "created_at": "1"},
            {"asset_id": "a2", "kode_transaksi": "401", "tanggal_buku": "2026-03-01", "created_at": "1"},
            {"asset_id": "a2", "kode_transaksi": "402", "tanggal_buku": "2026-04-01", "created_at": "2"},
        ])
        assert await su.backfill_penghentian_dari_jurnal() == 1
        assert (await dbx.assets.find_one({"id": "a1"}))["penghentian"]["tanggal"] == "2026-03-01"
        assert "penghentian" not in await dbx.assets.find_one({"id": "a2"})
        assert await su.backfill_penghentian_dari_jurnal() == 0          # idempoten
    _jalan(skenario())


def test_lbkp_memindahkan_aset_dihentikan_ke_aset_lain_lain():
    from pembukuan_utils import build_lbkp_rows, tombstones_penghapusan
    def aset(tgl_henti, **kw):
        a = {"asset_code": "3050102001", "purchase_price": "10000000",
             "purchase_date": "2025-01-10",
             "penghentian": {"aktif": True, "tanggal": tgl_henti}}
        a.update(kw)
        return a
    def baris(assets, tomb=()):
        per_kelas, _ = build_lbkp_rows(assets, list(tomb), "2026-01-01", "2026-06-30")
        rows, _ = per_kelas["gabungan"]
        return {r["golongan"]: (r["jumlah_awal"], r["jumlah_tambah"],
                                r["jumlah_kurang"], r["jumlah_akhir"]) for r in rows}
    # Dihentikan di dalam periode: keluar dari golongan 3, masuk AL.
    assert baris([aset("2026-03-01")]) == {"3": (1, 0, 1, 0), "AL": (0, 1, 0, 1)}
    # Dihentikan sebelum periode: seluruhnya di AL.
    assert baris([aset("2025-11-01")]) == {"AL": (1, 0, 0, 1)}
    # Dihentikan sesudah periode: masih di golongan 3.
    assert baris([aset("2026-09-01")]) == {"3": (1, 0, 0, 1)}
    # Dihentikan lalu dihapus (39x) di periode: keluar dari AL, bukan dari golongan 3.
    hapus = aset("2025-11-01", dihapus=True, penghapusan={"tanggal_sk": "2026-05-01"})
    assert baris([hapus], tombstones_penghapusan([hapus])) == {"AL": (1, 0, 1, 0)}


def test_calbmn_aset_lain_lain_masuk_kelompok_aset_lainnya():
    from lbp_utils import baris_posisi_per_akun
    hasil = baris_posisi_per_akun([
        {"golongan": "3", "uraian": "Peralatan dan Mesin", "nilai_intra": 5.0},
        {"golongan": "AL", "uraian": "Aset Lain-lain (BMN dihentikan dari penggunaan)",
         "nilai_intra": 7.0}])
    assert hasil["subtotal"] == {"aset_lancar": 0, "aset_tetap": 5.0, "aset_lainnya": 7.0}


def test_cari_koreksi_kode_dihentikan():
    from mutasi_bmn_utils import cari_koreksi_kode_dihentikan
    j = [{"id": "x1", "kode_transaksi": "101", "tanggal_buku": "2025-01-01"},
         {"id": "x2", "kode_transaksi": "401", "tanggal_buku": "2026-02-01"},
         {"id": "x3", "kode_transaksi": "302", "tanggal_buku": "2026-03-01"}]
    assert cari_koreksi_kode_dihentikan(j) == [
        {"id": "x3", "kode_lama": "302", "kode_baru": "392", "tanggal_buku": "2026-03-01"}]
    # Sudah digunakan kembali (402) sebelum keluar → tak perlu dikoreksi.
    j2 = j[:2] + [{"id": "x4", "kode_transaksi": "402", "tanggal_buku": "2026-02-15"}] + j[2:]
    assert cari_koreksi_kode_dihentikan(j2) == []
    # Sudah benar (392) → tak ada koreksi.
    assert cari_koreksi_kode_dihentikan(j[:2] + [{**j[2], "kode_transaksi": "392"}]) == []
