"""Failure paths must retain diagnostics and clean only owned local fixtures."""
import importlib.util
import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace

import pytest

from fixture_target import mongo_loopback

ROOT = Path(__file__).resolve().parents[3]


def script(name):
    spec = importlib.util.spec_from_file_location("review_" + name.replace("/", "_"), ROOT / "scripts" / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("uri", ["mongodb+srv://localhost/", "mongodb://remote.example/",
    "mongodb://127.0.0.1:27017,remote.example:27017/", "mongodb://user:private@127.0.0.1/",
    "mongodb://127.0.0.1/?replicaSet=prod", "mongodb://127.0.0.1/?directConnection=false",
    "mongodb://127.0.0.1/?loadBalanced=true", "mongodb://127.0.0.1/application",
    "mongodb://127.0.0.1:99999/", "mongodb://127.0.0.1/#fragment"])
def test_disposable_tools_reject_nonlocal_or_discovering_uri_before_connection(uri):
    with pytest.raises(ValueError):
        mongo_loopback(uri)
    with pytest.raises(ValueError):
        script("uji_browser_ci").isolated_mongo(uri)


def test_direct_single_loopback_is_explicit_and_idempotent():
    for target in ("mongodb://localhost", "mongodb://127.0.0.1:27017/", "mongodb://[::1]:27017/"):
        result = mongo_loopback(target)
        assert result.endswith("/?directConnection=true") and mongo_loopback(result) == result


@pytest.mark.parametrize("uri", ["mongodb://127.0.0.1:27017,remote.example:27017/", "mongodb+srv://localhost/",
    "mongodb://user:private@localhost/", "mongodb://127.0.0.1/?directConnection=false"])
def test_real_tool_entrypoints_reject_before_constructing_client(uri, tmp_path, monkeypatch):
    import pymongo
    monkeypatch.setattr(pymongo, "MongoClient", lambda *a, **k: pytest.fail("unsafe target reached a Mongo client"))
    monkeypatch.syspath_prepend(str(ROOT / "scripts"))
    database = "aman_ci_guard123"
    manifest = tmp_path / "manifest.json"
    manifest.write_text(json.dumps({"database": database, "run_id": "12345678", "asset_count": 10}))
    with pytest.raises(ValueError):
        script("loadtest/seed").seed(SimpleNamespace(mongo_url=uri, database=database))
    with pytest.raises(ValueError):
        script("profile_asset_reads").profile(SimpleNamespace(mongo_url=uri, database=database, manifest=manifest))
    with pytest.raises(ValueError):
        script("profile_asset_index").benchmark(SimpleNamespace(mongo_url=uri, database=database, manifest=manifest, allow_local_index_change=True))
    with pytest.raises(ValueError):
        asyncio.run(script("smoke_runtime").smoke(SimpleNamespace(mongo_url=uri)))
    with pytest.raises(ValueError):
        asyncio.run(script("spike_pymongo_async").probe(SimpleNamespace(mongo_url=uri)))


def test_failed_constructor_cleans_profile_and_process_even_if_cdp_close_fails(monkeypatch):
    browser = script("uji_browser")
    events, profile = [], []
    class PrimaryFailure(RuntimeError):
        pass
    class Process:
        pid = 987654
        def poll(self): return None
        def wait(self, **kwargs): events.append("wait")
    class Socket:
        def close(self): raise OSError("private payload must not escape")
    def fail(self, _chromium):
        profile.append(Path(self.profile.name))
        self.ws, self.process = Socket(), Process()
        raise PrimaryFailure("original startup failure")
    monkeypatch.setattr(browser.Browser, "_start", fail)
    monkeypatch.setattr(browser.os, "killpg", lambda pid, sig: events.append((pid, sig)))
    with pytest.raises(PrimaryFailure):
        browser.Browser("unused")
    assert events and "wait" in events and not profile[0].exists()


def test_nonfixture_backend_rejected_before_chromium_or_any_write(tmp_path, monkeypatch):
    browser = script("uji_browser")
    run_id = "a" * 32
    accounts = tmp_path / "accounts.json"
    accounts.write_text(json.dumps({"run_id": run_id, "accounts": [{
        "username": "loadtest-" + run_id + "-user", "password": "private-password",
        "access_token": "private-token", "activity_id": "loadtest-" + run_id + "-activity-0"}]}))
    accounts.chmod(0o600)
    monkeypatch.setattr(browser.HTTP, "get", lambda *a, **k: SimpleNamespace(status_code=404))
    monkeypatch.setattr(browser.HTTP, "post", lambda *a, **k: pytest.fail("must never write to nonfixture backend"))
    monkeypatch.setattr(browser.Browser, "_start", lambda *a: pytest.fail("must reject before launching Chromium"))
    output = tmp_path / "public"
    with pytest.raises(AssertionError, match="fixture"):
        browser.run(SimpleNamespace(frontend="http://127.0.0.1:1", backend="http://127.0.0.1:2",
                                    accounts=accounts, output=output, chromium="unused"))
    report = json.loads((output / "hasil.json").read_text())
    assert not report["ok"] and report["stage"] == "fixture_identity" and report["error_class"] == "AssertionError"
    assert "private-password" not in (output / "hasil.json").read_text()


@pytest.mark.parametrize("drop_fails", [False, True])
def test_partial_seed_without_manifest_drops_only_reserved_database_and_keeps_primary(tmp_path, monkeypatch, drop_fails):
    ci = script("uji_browser_ci")
    databases = {"ordinary_database": {"assets"}}
    class Database:
        def __init__(self, name): self.name = name
        def create_collection(self, name): databases.setdefault(self.name, set()).add(name)
        def list_collection_names(self): return list(databases.get(self.name, []))
    class Client:
        def __init__(self, *args, **kwargs): pass
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def list_database_names(self): return list(databases)
        def __getitem__(self, name): return Database(name)
        def drop_database(self, name):
            if drop_fails:
                raise OSError("private cleanup failure")
            databases.pop(name)
    class SeedFailed(RuntimeError): pass
    def seed(*args, **kwargs):
        owned = next(name for name in databases if name.startswith("aman_ci_browser_"))
        databases[owned].add("partial_assets")
        raise SeedFailed("private seed failure")
    import pymongo
    monkeypatch.setattr(pymongo, "MongoClient", Client)
    monkeypatch.setattr(ci.subprocess, "run", seed)
    output = tmp_path / "public"
    private_paths = []
    make_temporary = ci.tempfile.mkdtemp
    def temporary(**kwargs):
        result = make_temporary(**kwargs)
        private_paths.append(Path(result))
        return result
    monkeypatch.setattr(ci.tempfile, "mkdtemp", temporary)
    with pytest.raises(SeedFailed):
        ci.run(SimpleNamespace(mongo="mongodb://127.0.0.1/", output=output, api_port=18127,
                               frontend_port=18827, skip_build=True, chromium="unused"))
    assert databases["ordinary_database"] == {"assets"}
    assert len(databases) == (2 if drop_fails else 1)
    assert private_paths and all(not path.exists() for path in private_paths)
    report = json.loads((output / "runner.json").read_text())
    assert report["stage"] == "seed" and report["error_class"] == "SeedFailed"
    assert report["cleanup_errors"] == ([{"action": "database", "error_class": "OSError"}] if drop_fails else [])


def test_parent_cleans_still_live_owned_browser_after_child_timeout(tmp_path):
    ci = script("uji_browser_ci")
    profile = tmp_path / "profile"
    profile.mkdir()
    process = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"], start_new_session=True)
    state = tmp_path / "browser.json"
    try:
        identity = Path(f"/proc/{process.pid}/stat").read_text().rsplit(")", 1)[1].split()[19]
        state.write_text(json.dumps({"pid": process.pid, "process_start": "wrong-process", "profile": str(profile)}))
        with pytest.raises(ValueError, match="Identitas"):
            ci.cleanup_browser(state, tmp_path)
        assert process.poll() is None
        state.write_text(json.dumps({"pid": process.pid, "process_start": identity, "profile": str(profile)}))
        ci.cleanup_browser(state, tmp_path)
        assert process.wait(timeout=3) < 0 and not profile.exists()
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=3)


def test_public_failure_log_is_bounded_and_redacts_exact_seed_credentials(tmp_path):
    ci = script("uji_browser_ci")
    private, output = tmp_path / "private", tmp_path / "public"
    private.mkdir(); output.mkdir()
    secret = "exact-unique-seed-secret"
    (private / "backend.log").write_text("old noise" * 10000 + "\n" + secret + "\nAuthorization: Bearer abc.def.ghi\npassword=private-value\n")
    ci.public_diagnostics(private, output, [secret])
    text = (output / "backend.log").read_text()
    assert len(text) <= 65536 and secret not in text and "abc.def.ghi" not in text and "private-value" not in text


# ── Ketahanan penyalaan Chromium & diagnosa kegagalan ───────────────────────
#
# Tiga dari enam run CI pada sebuah PR yang hanya berisi dokumen merah di uji
# browser. Satu berhenti di tenggat penyalaan Chromium; dua lainnya berhenti
# di tahap yang sama, tetapi barisnya tak bisa diketahui tanpa mengunduh
# artefak. Uji di bawah menjaga dua hal: penyalaan dicoba ulang HANYA untuk
# "belum siap", dan tempat berhentinya uji kini tercatat sebagai angka.

def test_chromium_belum_siap_dicoba_sekali_lagi_dengan_profil_baru(monkeypatch):
    browser = script("uji_browser")
    profil = []
    def mulai(self, _chromium):
        profil.append(Path(self.profile.name))
        if len(profil) == 1:
            raise browser.ChromiumBelumSiap("Chromium tidak siap")
        self.sequence = 0
    monkeypatch.setattr(browser.Browser, "_start", mulai)
    hasil = browser.Browser("unused")
    try:
        assert len(profil) == 2 and profil[0] != profil[1]
        assert not profil[0].exists(), "profil percobaan pertama harus dibersihkan"
        assert profil[1].exists()
    finally:
        hasil.close()
    assert not profil[1].exists()


def test_chromium_belum_siap_dua_kali_tetap_gagal(monkeypatch):
    browser = script("uji_browser")
    profil = []
    def mulai(self, _chromium):
        profil.append(Path(self.profile.name))
        raise browser.ChromiumBelumSiap("Chromium tidak siap")
    monkeypatch.setattr(browser.Browser, "_start", mulai)
    with pytest.raises(browser.ChromiumBelumSiap):
        browser.Browser("unused")
    assert len(profil) == browser.PERCOBAAN_CHROMIUM == 2
    assert all(not p.exists() for p in profil)


def test_galat_lain_saat_penyalaan_tidak_dicoba_ulang(monkeypatch):
    """Mencoba ulang galat sembarang akan menyembunyikan cacat yang nyata."""
    browser = script("uji_browser")
    panggilan = []
    def mulai(self, _chromium):
        panggilan.append(1)
        raise OSError("biner tidak ada")
    monkeypatch.setattr(browser.Browser, "_start", mulai)
    with pytest.raises(OSError):
        browser.Browser("unused")
    assert len(panggilan) == 1


def test_baris_galat_menunjuk_baris_di_skrip_bukan_di_pustaka():
    browser = script("uji_browser")
    try:
        browser.local_target("https://contoh.invalid/")
    except ValueError as exc:
        baris = browser.baris_galat(exc)
    sumber = (ROOT / "scripts" / "uji_browser.py").read_text().splitlines()
    assert baris > 0 and "raise ValueError" in sumber[baris - 1]
    try:
        json.loads("{")
    except ValueError as exc:
        assert browser.baris_galat(exc) == 0, "galat dari luar skrip tak punya baris di skrip"


def test_kegagalan_mencatat_baris_tanpa_membocorkan_kredensial(tmp_path, monkeypatch):
    browser = script("uji_browser")
    run_id = "b" * 32
    accounts = tmp_path / "accounts.json"
    accounts.write_text(json.dumps({"run_id": run_id, "accounts": [{
        "username": "loadtest-" + run_id + "-user", "password": "private-password",
        "access_token": "private-token", "activity_id": "loadtest-" + run_id + "-activity-0"}]}))
    accounts.chmod(0o600)
    monkeypatch.setattr(browser.HTTP, "get", lambda *a, **k: SimpleNamespace(status_code=404))
    output = tmp_path / "public"
    with pytest.raises(AssertionError):
        browser.run(SimpleNamespace(frontend="http://127.0.0.1:1", backend="http://127.0.0.1:2",
                                    accounts=accounts, output=output, chromium="unused"))
    teks = (output / "hasil.json").read_text()
    report = json.loads(teks)
    sumber = (ROOT / "scripts" / "uji_browser.py").read_text().splitlines()
    assert type(report["error_line"]) is int and "assert" in sumber[report["error_line"] - 1]
    assert "private-password" not in teks and "private-token" not in teks


def test_diagnosa_browser_hanya_meneruskan_nilai_berbentuk_tetap():
    ci = script("ci_verification")
    hasil = ci.diagnosa_browser({
        "stage": "batch_edit", "error_class": "AssertionError", "error_line": 376,
        "checks": ["login_ui", "batch_preflight_before_mutation"],
        "password": "private-password"})
    assert hasil == {"stage": "batch_edit", "error_class": "AssertionError", "error_line": 376,
                     "checks": 2, "last_check": "batch_preflight_before_mutation"}
    kotor = ci.diagnosa_browser({
        "stage": "token=abc.def.ghi", "error_class": "Bearer private-token",
        "error_line": "private-value", "checks": ["private password"]})
    assert kotor == {"stage": "", "error_class": "", "error_line": 0, "checks": 1, "last_check": ""}


def test_ringkasan_browser_gagal_mencetak_diagnosa_lalu_tetap_gagal(tmp_path, capsys):
    ci = script("ci_verification")
    berkas = tmp_path / "hasil.json"
    berkas.write_text(json.dumps({"ok": False, "stage": "batch_edit", "error_class": "AssertionError",
                                  "error_line": 376, "checks": ["login_ui"], "cleanup_errors": []}))
    with pytest.raises(ValueError):
        ci.summary("browser", berkas)
    keluaran = capsys.readouterr().out
    assert 'browser-gagal={"stage":"batch_edit"' in keluaran and '"error_line":376' in keluaran


def test_langkah_ringkasan_browser_tetap_jalan_saat_uji_gagal():
    """Tanpa `if`, langkah ini dilewati justru ketika diagnosanya dibutuhkan."""
    alur = (ROOT / ".github" / "workflows" / "ci.yml").read_text()
    langkah = alur.split("- name: Ringkasan browser tanpa fixture", 1)[1].split("- name:", 1)[0]
    assert "if: ${{ !cancelled() }}" in langkah


# CI PR #1136 (18 Nov 2026): berkas DevToolsActivePort sudah ada, tetapi
# `GET /json/list` Chromium belum menjawab dalam 5 detik di runner yang sibuk.
# `requests.ReadTimeout` itu lolos dari logika coba-ulang (yang hanya
# menangkap ChromiumBelumSiap) sehingga uji berhenti di `browser_startup`
# dengan nol pemeriksaan — padahal itu jenis "belum siap" yang sama.

def _chromium_palsu(tmp_path):
    """Biner 'Chromium' yang langsung menulis DevToolsActivePort lalu diam."""
    palsu = tmp_path / "chromium-palsu"
    palsu.write_text(
        "#!/bin/sh\n"
        "for a in \"$@\"; do case \"$a\" in --user-data-dir=*) d=\"${a#--user-data-dir=}\";; esac; done\n"
        "printf '9\\n/devtools/browser/palsu\\n' > \"$d/DevToolsActivePort\"\n"
        "exec sleep 60\n")
    palsu.chmod(0o755)
    return str(palsu)


def test_devtools_lambat_menjawab_dianggap_belum_siap_lalu_dicoba_ulang(tmp_path, monkeypatch):
    browser = script("uji_browser")
    import requests
    monkeypatch.setattr(browser, "TENGGAT_CHROMIUM_SIAP", 1)
    panggilan = []
    def lambat(*_a, **_k):
        panggilan.append(1)
        raise requests.ReadTimeout("DevTools belum menjawab")
    monkeypatch.setattr(browser.HTTP, "get", lambat)
    with pytest.raises(browser.ChromiumBelumSiap):
        browser.Browser(_chromium_palsu(tmp_path))
    # Dicoba berulang sampai tenggat, pada KEDUA percobaan penyalaan.
    assert len(panggilan) >= 2 * browser.PERCOBAAN_CHROMIUM


def test_devtools_menjawab_setelah_sempat_lambat(tmp_path, monkeypatch):
    browser = script("uji_browser")
    import requests
    jawaban = iter([requests.ReadTimeout("lambat"), [], [{"type": "page", "webSocketDebuggerUrl": "ws://palsu"}]])
    def get(*_a, **_k):
        hasil = next(jawaban)
        if isinstance(hasil, Exception):
            raise hasil
        return SimpleNamespace(json=lambda: hasil)
    monkeypatch.setattr(browser.HTTP, "get", get)
    monkeypatch.setattr(browser, "connect", lambda url, **_k: SimpleNamespace(url=url, close=lambda: None))
    monkeypatch.setattr(browser.Browser, "call", lambda self, *_a, **_k: {})
    b = browser.Browser(_chromium_palsu(tmp_path))
    try:
        assert b.ws.url == "ws://palsu"
    finally:
        b.close()



def _peramban_tiruan(buat_jawaban):
    """Instans klien CDP tanpa Chromium. `buat_jawaban(modul)` menghasilkan
    jawaban `call` berurutan — dari modul YANG SAMA, karena tiap `script()`
    memuat salinan modul baru dengan kelas galat yang berbeda identitasnya."""
    ub = script("uji_browser")
    obj = object.__new__(ub.Browser)
    antrean = list(buat_jawaban(ub))

    def call(method, params=None):
        item = antrean.pop(0)
        if isinstance(item, Exception):
            raise item
        return item
    obj.call = call
    return ub, obj


def test_wait_menganggap_galat_cdp_saat_muat_ulang_sebagai_belum_siap(monkeypatch):
    """Run CI 30 Nov 2026: `wait()` tepat sesudah `Page.reload` luring gagal
    fatal karena `Runtime.evaluate` dijawab galat CDP (konteks hilang)."""
    ub, peramban = _peramban_tiruan(lambda m: [
        m.CdpGagal("Runtime.evaluate"), m.CdpGagal("Runtime.evaluate"),
        {"result": {"value": False}}, {"result": {"value": True}}])
    monkeypatch.setattr(ub.time, "sleep", lambda s: None)
    peramban.wait("ready")  # tak melempar


def test_wait_tetap_fatal_untuk_pengecualian_javascript():
    _, peramban = _peramban_tiruan(lambda m: [{"exceptionDetails": {"text": "x"}}])
    with pytest.raises(RuntimeError, match="Eksekusi browser gagal"):
        peramban.wait("document.querySelector(null).x")


def test_wait_tetap_bertenggat_bila_galat_cdp_berlanjut(monkeypatch):
    ub, peramban = _peramban_tiruan(lambda m: [m.CdpGagal("Runtime.evaluate")] * 50)
    detik = iter(range(0, 1000, 10))
    monkeypatch.setattr(ub.time, "monotonic", lambda: next(detik))
    monkeypatch.setattr(ub.time, "sleep", lambda s: None)
    with pytest.raises(RuntimeError, match="Tenggat"):
        peramban.wait("ready", timeout=30)


def test_galat_cdp_di_luar_evaluate_tetap_fatal(monkeypatch):
    ub, peramban = _peramban_tiruan(lambda m: [m.CdpGagal("Page.reload")])
    monkeypatch.setattr(ub.time, "sleep", lambda s: None)
    with pytest.raises(ub.CdpGagal):
        peramban.wait("ready")
