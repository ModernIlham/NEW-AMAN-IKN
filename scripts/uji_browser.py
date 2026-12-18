#!/usr/bin/env python3
"""Actual Chromium smoke; explicitly local synthetic accounts, no production.

Run the isolated backend and a frontend production build first. Credentials are
read from a private seed output and never included in the result or screenshots.
"""
import argparse
import base64
import contextlib
from io import BytesIO
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
import time
from urllib.parse import urlparse

import requests
from PIL import Image
from websockets.sync.client import connect

HTTP = requests.Session()
HTTP.trust_env = False


def baris_galat(exc):
    """Nomor baris TERDALAM di berkas ini tempat galat itu lahir, atau 0.

    Hanya angka. Pesan galat dan nilai variabel sengaja tidak ikut: ekspresi
    yang dievaluasi di browser bisa memuat kredensial akun sintetis. Tanpa
    angka ini, `stage` saja tidak cukup — satu tahap memuat belasan
    pemeriksaan, dan menebak yang mana berarti mengunduh artefak tiap kali.
    """
    baris, jejak = 0, exc.__traceback__
    while jejak is not None:
        if jejak.tb_frame.f_code.co_filename == __file__:
            baris = jejak.tb_lineno
        jejak = jejak.tb_next
    return baris


def local_target(value):
    parsed = urlparse(value)
    if (parsed.scheme != "http" or parsed.hostname not in {"127.0.0.1", "localhost", "::1"}
            or parsed.username or parsed.password or parsed.path not in {"", "/"} or parsed.query or parsed.fragment):
        raise ValueError("Browser smoke hanya HTTP loopback dengan data sintetis")
    _ = parsed.port
    return value.rstrip("/")


class CdpGagal(RuntimeError):
    """Galat tingkat protokol DevTools (bukan pengecualian JavaScript halaman).

    `Runtime.evaluate` yang tiba saat halaman sedang dimuat ulang dijawab
    galat CDP ("execution context destroyed") — artinya "belum siap", bukan
    kegagalan aplikasi. Dua run CI 30 Nov 2026 gagal karena `wait()` tepat
    sesudah `Page.reload` luring memperlakukannya sebagai fatal.
    """

    def __init__(self, method):
        super().__init__(f"CDP {method} gagal")
        self.method = method


class ChromiumBelumSiap(RuntimeError):
    """Chromium tidak membuka port DevTools dalam tenggatnya."""


# Runner CI bersama kadang butuh lebih dari 20 detik hanya untuk menyalakan
# Chromium: tiga dari enam run PR #1112 (yang hanya berisi dokumen) merah, dan
# salah satunya berhenti tepat di tenggat ini sebelum satu pun fixture dibuat.
# Tenggat diperpanjang dan penyalaan dicoba SEKALI lagi dengan profil baru —
# hanya untuk kegagalan "belum siap", bukan untuk galat lain.
TENGGAT_CHROMIUM_SIAP = 45
PERCOBAAN_CHROMIUM = 2


class Browser:
    def __init__(self, chromium, state_file=None):
        self.state_file = Path(state_file) if state_file else None
        for percobaan in range(1, PERCOBAAN_CHROMIUM + 1):
            self.state = None
            self.ws = self.process = self.chromium_log = None
            self.profile = tempfile.TemporaryDirectory(prefix="aman-browser-")
            try:
                self._start(chromium)
                return
            except ChromiumBelumSiap:
                self.close()
                if percobaan == PERCOBAAN_CHROMIUM:
                    raise
            except BaseException:
                self.close()
                raise

    def _start(self, chromium):
        self.chromium_log = (self.state_file.parent / "chromium.log").open("w") if self.state_file else None
        self.process = subprocess.Popen([chromium, "--headless=new", "--no-sandbox",
            "--disable-dev-shm-usage", "--remote-debugging-port=0",
            "--proxy-server=http://127.0.0.1:9",
            "--proxy-bypass-list=localhost;127.0.0.1;[::1]",
            "--remote-allow-origins=http://localhost", "--no-first-run",
            "--user-data-dir=" + self.profile.name, "about:blank"],
            stdout=subprocess.DEVNULL, stderr=self.chromium_log or subprocess.DEVNULL,
            start_new_session=True)
        self.state = {"pid": self.process.pid, "profile": self.profile.name,
            "process_start": Path(f"/proc/{self.process.pid}/stat").read_text().rsplit(")", 1)[1].split()[19], "closed": False}
        self._save_state()
        active = Path(self.profile.name) / "DevToolsActivePort"
        deadline = time.monotonic() + TENGGAT_CHROMIUM_SIAP
        while not active.exists():
            if self.process.poll() is not None or time.monotonic() > deadline:
                self.close()
                raise ChromiumBelumSiap("Chromium tidak siap")
            time.sleep(.1)
        port = active.read_text().splitlines()[0]
        # DevToolsActivePort ada BUKAN berarti DevTools sudah menjawab: di
        # runner sibuk `GET /json/list` pernah melewati 5 detik (CI PR #1136,
        # stage browser_startup, nol pemeriksaan). ReadTimeout itu dulu lolos
        # dari coba-ulang. Kini sama dengan "belum siap": ditanya ulang sampai
        # tenggat yang sama, lalu ChromiumBelumSiap → penyalaan diulang dengan
        # profil baru. Galat lain (biner hilang dsb.) tetap tidak dicoba ulang.
        page = None
        while page is None:
            try:
                pages = HTTP.get(f"http://127.0.0.1:{port}/json/list", timeout=5,
                                 allow_redirects=False).json()
                page = next((p for p in pages if p.get("type") == "page"), None)
            except (requests.RequestException, ValueError):
                page = None
            if page is None:
                if self.process.poll() is not None or time.monotonic() > deadline:
                    self.close()
                    raise ChromiumBelumSiap("DevTools Chromium belum menjawab")
                time.sleep(.2)
        self.ws = connect(page["webSocketDebuggerUrl"], origin="http://localhost",
                          open_timeout=10, max_size=30 * 1024 * 1024)
        self.sequence = 0
        self.call("Page.enable")
        self.call("Runtime.enable")

    def _save_state(self):
        if self.state_file and self.state:
            descriptor = os.open(self.state_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(descriptor, "w") as stream:
                json.dump(self.state, stream)

    def call(self, method, params=None):
        self.sequence += 1
        number = self.sequence
        self.ws.send(json.dumps({"id": number, "method": method, "params": params or {}}))
        while True:
            message = json.loads(self.ws.recv(timeout=45))
            if message.get("id") == number:
                if "error" in message:
                    raise CdpGagal(method)
                return message.get("result", {})

    def js(self, expression):
        result = self.call("Runtime.evaluate", {"expression": expression,
            "returnByValue": True, "awaitPromise": True})
        if result.get("exceptionDetails"):
            # Expressions can contain credentials. Never echo them on failure.
            raise RuntimeError("Eksekusi browser gagal")
        return result.get("result", {}).get("value")

    def wait(self, expression, timeout=30):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                siap = self.js(expression)
            except CdpGagal as exc:
                # Konteks halaman sedang berganti (muat ulang/navigasi): sama
                # dengan "belum siap". Tenggat tetap berlaku; pengecualian
                # JavaScript halaman ("Eksekusi browser gagal") tetap fatal.
                if exc.method != "Runtime.evaluate":
                    raise
                siap = False
            if siap:
                return
            time.sleep(.15)
        raise RuntimeError("Tenggat kondisi browser terlampaui")

    def click(self, selector):
        self.wait("(() => {const el=document.querySelector(" + json.dumps(selector)
            + ");return Boolean(el&&!el.disabled&&el.getClientRects().length);})()")
        self.js(f"document.querySelector({json.dumps(selector)}).click()")

    def visible(self, selector):
        return self.js("(() => {const el=document.querySelector(" + json.dumps(selector)
            + ");return Boolean(el&&el.getClientRects().length);})()")

    def press(self, selector, key, code, number, *, focus=True):
        if focus:
            self.js(f"document.querySelector({json.dumps(selector)}).focus()")
        for kind in ("keyDown", "keyUp"):
            event = {"type": kind, "key": key,
                "code": code, "windowsVirtualKeyCode": number, "nativeVirtualKeyCode": number}
            if kind == "keyDown" and (len(key) == 1 or key == "Enter"):
                event["text"] = "\r" if key == "Enter" else key
            self.call("Input.dispatchKeyEvent", event)

    def tap(self, selector):
        target = self.js(f"""(() => {{
            const el=document.querySelector({json.dumps(selector)});
            const r=el.getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2;
            return {{x,y,hit:el.contains(document.elementFromPoint(x,y))}};
        }})()""")
        assert target.pop("hit"), f"Target ketukan tidak dapat dijangkau: {selector}, {target}"
        self.call("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [target]})
        self.call("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})

    def input(self, selector, value):
        self.wait(f"Boolean(document.querySelector({json.dumps(selector)}))")
        self.js("(() => {const el=document.querySelector(" + json.dumps(selector) + ");"
            "Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,"
            + json.dumps(value) + ");el.dispatchEvent(new Event('input',{bubbles:true}));})()")

    def screenshot(self, path):
        result = self.call("Page.captureScreenshot", {"captureBeyondViewport": False})
        path.write_bytes(base64.b64decode(result["data"]))

    def wait_images(self, selector):
        self.wait("(() => {const images=Array.from(document.querySelectorAll(" + json.dumps(selector) + "))"
            ".filter(el=>{const r=el.getBoundingClientRect();return el.getClientRects().length&&r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth;});"
            "return images.length>0&&images.every(el=>el.complete&&el.naturalWidth>0);})()")

    def close(self):
        errors = []
        def cleanup(action, callback):
            try:
                callback()
            except Exception as exc:
                errors.append({"action": action, "error_class": type(exc).__name__})
        if getattr(self, "ws", None):
            cleanup("cdp_connection", self.ws.close)
        if getattr(self, "process", None) and self.process.poll() is None:
            def stop():
                os.killpg(self.process.pid, signal.SIGTERM)
                try:
                    self.process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    os.killpg(self.process.pid, signal.SIGKILL)
                    self.process.wait(timeout=5)
            cleanup("chromium_process", stop)
        if getattr(self, "profile", None):
            # Render children can finish writing after the browser exits.
            for attempt in range(10):
                try:
                    self.profile.cleanup()
                    break
                except OSError:
                    if attempt == 9:
                        errors.append({"action": "chromium_profile", "error_class": "OSError"})
                    time.sleep(.1)
        if self.state:
            self.state["closed"] = not errors
            cleanup("browser_state", self._save_state)
        if getattr(self, "chromium_log", None):
            cleanup("chromium_log", self.chromium_log.close)
        return errors


def testid(value):
    return f'[data-testid="{value}"]'


def run(args):
    frontend, backend = local_target(args.frontend), local_target(args.backend)
    accounts_path = Path(args.accounts)
    if os.name != "nt" and accounts_path.stat().st_mode & 0o077:
        raise ValueError("Berkas akun wajib privat")
    raw = json.loads(accounts_path.read_text())
    assert re.fullmatch(r"[a-f0-9]{8,32}", raw.get("run_id", "")) and raw["accounts"], "Wajib akun seed sintetis"
    account = raw["accounts"][0]
    assert account["username"].startswith("loadtest-" + raw["run_id"] + "-"), "Akun non-sintetis ditolak"
    assert account["activity_id"].startswith("loadtest-" + raw["run_id"] + "-activity-")
    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    if accounts_path.resolve().is_relative_to(output.resolve()):
        raise ValueError("Akun privat tidak boleh berada dalam direktori artifact")
    browser = None
    report = {"checks": [], "viewports": [], "synthetic": True, "run_id": raw["run_id"],
              "stage": "fixture_identity", "ok": False, "cleanup_errors": []}
    started = time.monotonic()
    headers = {"Authorization": "Bearer " + account["access_token"]}
    originals = {}
    created_ids = []
    created_categories = []
    failure = None
    fixture_name = "Browser smoke fixture " + raw["run_id"][:8]
    def asset(aid):
        response = HTTP.get(backend + "/api/assets/" + aid, headers=headers, timeout=15, allow_redirects=False)
        assert response.status_code == 200, "Baca aset sintetis gagal"
        return response.json()
    try:
        identity = HTTP.get(backend + "/__browser_fixture__", timeout=5, allow_redirects=False)
        assert identity.status_code == 200, "Backend bukan fixture browser terisolasi"
        identity = identity.json()
        assert identity.get("synthetic") is True and identity.get("run_id") == raw["run_id"]
        assert re.fullmatch(r"aman_ci_browser_[a-f0-9]{32}", identity.get("database", ""))
        assert identity.get("rate_limit_storage") == "memory" and identity.get("private_filesystem") is True
        report["stage"] = "browser_startup"
        browser = Browser(args.chromium, getattr(args, "browser_state", None))
        report["stage"] = "create_fixtures"
        # Normal fixtures are separate from the load dataset's adversarial
        # legacy records. They still go through real auth and the create API.
        image_bytes = BytesIO()
        Image.new("RGB", (16, 16), (20, 140, 120)).save(image_bytes, "PNG")
        photo = "data:image/png;base64," + base64.b64encode(image_bytes.getvalue()).decode()
        category = "Browser fixture " + raw["run_id"][:8]
        response = HTTP.post(backend + "/api/categories", headers=headers,
            json={"label": category, "kode_aset": ""}, timeout=15)
        assert response.status_code == 200, "Pembuatan kategori fixture gagal"
        created_categories.append(response.json()["id"])
        category_batch = "Kategori batch " + raw["run_id"][:8]
        kode_batch = "3888" + str(int(raw["run_id"][:6], 16) % 1000000).zfill(6)
        response = HTTP.post(backend + "/api/categories", headers=headers,
            json={"label": category_batch, "kode_aset": kode_batch}, timeout=15)
        assert response.status_code == 200, "Pembuatan kategori ubah massal gagal"
        created_categories.append(response.json()["id"])
        for index in range(2):
            response = HTTP.post(backend + "/api/assets", headers=headers, json={
                "asset_code": "3999" + str((int(raw["run_id"][:6], 16) + index) % 1000000).zfill(6),
                "asset_name": fixture_name + " " + str(index), "NUP": str(index + 1),
                "activity_id": account["activity_id"], "category": category,
                "condition": "Baik", "status": "Aktif", "purchase_price": "1000",
                "eselon1": "Unit Organisasi untuk Pengujian Daftar Aset",
                "location": "Gedung Uji Lantai 2", "stiker_ukuran": "S",
                "garansi_jenis": "Pabrikan" if index == 0 else "Toko",
                "inventory_status": "Belum Diinventarisasi", "brand": "Sintetis",
                "photos": [photo], "document_checklist": [{"name": "STNK", "checked": True,
                    "notes": "", "photos": [photo], "documents": []}],
            }, timeout=30)
            assert response.status_code == 200, "Pembuatan fixture browser gagal"
            created_ids.append(response.json()["id"])
        browser.call("Emulation.setDeviceMetricsOverride", {"width": 1440,
            "height": 1000, "deviceScaleFactor": 1, "mobile": False})
        browser.call("Page.navigate", {"url": frontend})
        report["stage"] = "login"
        browser.wait("Boolean(document.querySelector('[data-testid=login-form]'))")
        browser.wait("""(() => {
            const air = document.querySelector('[data-testid=login-air]');
            return air?.querySelector('canvas') && ['webgl', '2d'].includes(air.dataset.mode);
        })()""")
        report["checks"].append("login_permukaan_air_local")
        browser.wait("Boolean(document.querySelector('[data-testid=login-branding] h1 span[aria-hidden=false]')?.textContent.includes('Terlacak'))")
        report["checks"].append("login_judul_bergantian")
        browser.input(testid("username-input"), account["username"])
        browser.input(testid("password-input"), account["password"])
        browser.click(testid("submit-button"))
        browser.wait("!document.querySelector('[data-testid=login-form]')", 45)
        report["checks"].append("login_ui")
        report["stage"] = "budget_draft_back"
        browser.call("Emulation.setDeviceMetricsOverride", {"width": 390,
            "height": 860, "deviceScaleFactor": 1, "mobile": True})
        browser.click(testid("module-card-penganggaran"))
        browser.click(testid("penganggaran-tambah"))
        browser.input(testid("penganggaran-uraian"), "Draf uji browser")
        browser.js("history.back()")
        browser.wait("Boolean(document.querySelector('[role=alertdialog]'))")
        browser.press(testid("confirm-dialog-cancel"), "Enter", "Enter", 13)
        browser.wait("!document.querySelector('[role=alertdialog]')")
        assert browser.js("document.querySelector('[data-testid=penganggaran-uraian]')?.value") == "Draf uji browser"
        browser.js("history.back()")
        browser.click(testid("confirm-dialog-confirm"))
        browser.wait("!document.querySelector('[role=dialog]') && Boolean(document.querySelector('[data-testid=penganggaran-page]'))")
        browser.click(testid("penganggaran-back"))
        report["checks"].append("budget_draft_back_enter_cancel_and_discard")
        browser.call("Emulation.setDeviceMetricsOverride", {"width": 1440,
            "height": 1000, "deviceScaleFactor": 1, "mobile": False})
        # Login screenshots are intentionally never captured.
        browser.click(testid("module-card-inventarisasi-aset"))
        browser.click(testid("activity-card-" + account["activity_id"]))
        browser.wait("Boolean(document.querySelector('[data-testid=asset-main-content]'))")
        browser.wait("Boolean(document.querySelector('[data-scroll-asset-id]'))", 45)
        browser.input(testid("search-input"), fixture_name)
        browser.wait("document.querySelectorAll('[data-scroll-asset-id]').length===2", 45)
        report["checks"].append("module_activity_list")
        report["stage"] = "opsi_ekspor_aset"
        browser.press('button[title="Export data"]', "Enter", "Enter", 13)
        browser.click(testid("export-xlsx-btn"))
        browser.wait("!!document.querySelector('[data-testid=opsi-ekspor-aset]')")
        browser.click('[data-testid=opsi-ekspor-aset] input[name=posisi-gambar-ekspor]:nth-of-type(1):not(:checked)')
        assert browser.js("""(() => {
            const form = document.querySelector('[data-testid=opsi-ekspor-aset]');
            return form.textContent.includes('Marker Foto Sampul') && form.textContent.includes('Marker khusus') &&
                form.querySelectorAll('input[name=posisi-gambar-ekspor]').length===2 &&
                form.querySelector('input[type=checkbox]') !== null;
        })()""")
        browser.press(testid("konfirmasi-ekspor-aset"), "Escape", "Escape", 27)
        browser.wait("!document.querySelector('[data-testid=opsi-ekspor-aset]')")
        report["checks"].append("excel_dialog_placement_and_marker_columns")

        report["stage"] = "advanced_filter_auto_refresh"
        browser.click(testid("advanced-filter-btn"))
        browser.input(testid("filter-jenis-garansi"), "Pabrikan")
        browser.wait("document.querySelector('[data-testid=advanced-filter-panel]') && "
            "document.querySelectorAll('[data-scroll-asset-id]').length === 1 && "
            f"document.querySelector('[data-scroll-asset-id]').dataset.scrollAssetId === {json.dumps(created_ids[0])}")
        browser.click(testid("filter-done-btn"))
        browser.click(testid("badge-remove-jenis-garansi"))
        browser.wait("document.querySelectorAll('[data-scroll-asset-id]').length === 2")
        report["checks"].append("advanced_filter_auto_refresh_and_clear")
        report["stage"] = "dashboard_viewports"
        for width in (320, 360, 768, 1440):
            browser.call("Emulation.setDeviceMetricsOverride", {"width": width,
                "height": 1000, "deviceScaleFactor": 1, "mobile": width < 768})
            time.sleep(.3)
            for theme in ("light", "dark"):
                browser.js(f"document.documentElement.classList.toggle('dark',{str(theme == 'dark').lower()});document.documentElement.style.colorScheme='{theme}'")
                time.sleep(.3)
                browser.js("document.fonts.ready")
                geometry = browser.js("({viewport:innerWidth,width:document.documentElement.scrollWidth,height:innerHeight})")
                assert geometry["width"] <= geometry["viewport"] + 1, f"Overflow pada {width}/{theme}"
                if width < 768:
                    browser.wait("document.querySelectorAll('[data-testid=mobile-cards-scroll] [data-scroll-asset-id]').length === 2")
                    assert browser.js("""(() => {
                        const scroll = document.querySelector('[data-testid=mobile-cards-scroll]');
                        const rows = [...scroll.querySelectorAll('[data-scroll-asset-id]')];
                        return rows.every((row, index) => {
                            const badge = row.querySelector('[data-testid=badge-stiker]');
                            const next = rows[index + 1] ?? row.nextElementSibling;
                            return badge?.offsetHeight > 0 && next &&
                                badge.getBoundingClientRect().bottom <= row.getBoundingClientRect().bottom &&
                                row.getBoundingClientRect().bottom <= next.getBoundingClientRect().top + 1;
                        });
                    })()"""), f"Kartu aset bertumpuk pada {width}/{theme}"
                report["viewports"].append({"width": width, "theme": theme,
                    "horizontal_overflow": False})
                browser.wait_images('[data-scroll-asset-id] img')
                browser.screenshot(output / f"dashboard-{width}-{theme}.png")
        report["checks"].append("mobile_asset_cards_stack_after_resize")
        report["stage"] = "dashboard_phone_landscape"
        browser.call("Emulation.setDeviceMetricsOverride", {"width": 844,
            "height": 390, "deviceScaleFactor": 1, "mobile": True,
            "screenOrientation": {"type": "landscapePrimary", "angle": 90}})
        kartu = testid("mobile-cards-scroll")
        browser.wait(f"document.querySelector({json.dumps(kartu)})?.clientHeight >= innerHeight - 100")
        assert browser.js(f"""(() => {{
            const main = document.querySelector('[data-testid=asset-main-content]');
            const cards = document.querySelector({json.dumps(kartu)});
            for (const pane of [main, cards]) pane.scrollTo({{top: pane.scrollHeight, behavior: 'instant'}});
            const end = pane => Math.max(0, pane.scrollHeight - pane.clientHeight - pane.scrollTop);
            const last = cards.querySelectorAll('[data-scroll-asset-id]')[1].getBoundingClientRect();
            return end(main) <= 2 && end(cards) <= 2 && last.bottom <= innerHeight + 2;
        }})()"""), "Baris terakhir tidak terjangkau pada layar HP lanskap"
        browser.js("document.querySelector('[data-testid=asset-main-content]').scrollTop = 0")
        report["checks"].append("landscape_mobile_rows_scroll_to_end")
        browser.call("Emulation.setDeviceMetricsOverride", {"width": 1440,
            "height": 1000, "deviceScaleFactor": 1, "mobile": False})
        browser.js("document.documentElement.classList.remove('dark')")
        browser.click(testid("view-mode-list"))
        report["stage"] = "keyboard"
        browser.wait("document.querySelectorAll('[data-testid^=select-asset-]').length>=2")
        ids = browser.js("Array.from(document.querySelectorAll('[data-testid^=select-asset-]')).slice(0,2).map(e=>e.dataset.testid.slice('select-asset-'.length))")
        for aid in ids:
            assert aid in created_ids
            originals[aid] = asset(aid)
        browser.press(testid("select-asset-" + ids[0]), " ", "Space", 32)
        browser.wait("document.querySelector(" + json.dumps(testid("select-asset-" + ids[0])) + ").checked")
        assert not browser.js("document.querySelector('[data-testid=asset-form-submit]')?.textContent.includes('Update')")
        browser.press(testid("select-asset-" + ids[0]), " ", "Space", 32)
        browser.wait("!document.querySelector(" + json.dumps(testid("select-asset-" + ids[0])) + ").checked")
        browser.press(testid("row-photo-" + ids[0]), "Enter", "Enter", 13)
        browser.wait("Boolean(document.querySelector('[data-testid=gallery-lightbox]'))")
        browser.wait_images('[data-testid=gallery-lightbox] img')
        browser.click(testid("lightbox-close"))
        assert not browser.js("document.querySelector('[data-testid=asset-form-submit]')?.textContent.includes('Update')")
        report["checks"].append("nested_checkbox_and_photo_keyboard_do_not_edit_row")
        # Actual edit/save through the form, then authoritative HTTP readback.
        report["stage"] = "form_save"
        browser.press('[data-scroll-asset-id="' + ids[0] + '"]', "Enter", "Enter", 13)
        browser.wait("document.querySelector('[data-testid=asset-form-submit]')?.textContent.includes('Update')")
        browser.wait("document.querySelector('input[name=brand]')?.value==='Sintetis'")
        for width in (390, 768):
            browser.call("Emulation.setDeviceMetricsOverride", {"width": width,
                "height": 1000, "deviceScaleFactor": 1, "mobile": True})
            browser.click(testid("asset-category-picker"))
            picker = 'input[placeholder="Cari kode/deskripsi..."]'
            browser.wait(f"document.activeElement.matches({json.dumps(picker)})")
            browser.input(picker, "")
            browser.press(picker, "B", "KeyB", 66, focus=False)
            browser.press(picker, "r", "KeyR", 82, focus=False)
            assert browser.js(f"document.activeElement.matches({json.dumps(picker)}) && document.activeElement.value==='Br'")
            browser.press(picker, "Escape", "Escape", 27, focus=False)
            browser.wait(f"!document.querySelector({json.dumps(picker)})")
        browser.call("Emulation.setDeviceMetricsOverride", {"width": 1440,
            "height": 1000, "deviceScaleFactor": 1, "mobile": False})
        report["checks"].append("mobile_and_tablet_category_typing_keeps_focus")
        browser.input('input[name="brand"]', "Browser smoke")
        browser.click(testid("asset-form-submit"))
        deadline = time.monotonic() + 30
        while asset(ids[0]).get("brand") != "Browser smoke":
            assert time.monotonic() < deadline, "Form save tidak terkonfirmasi"
            time.sleep(.2)
        report["checks"].append("form_edit_save_readback")
        baris_disimpan = '[data-scroll-asset-id="' + ids[0] + '"]'
        browser.wait("document.querySelector(" + json.dumps(baris_disimpan)
                     + ")?.textContent.includes('Browser smoke')")
        browser.click(baris_disimpan)
        report["stage"] = "document_edit"
        browser.wait("document.querySelector('input[name=brand]')?.value==='Browser smoke'")
        browser.js("Array.from(document.querySelectorAll('aside button')).find(el=>el.textContent.trim()==='Dokumen').click()")
        browser.wait("Boolean(document.querySelector('[aria-label=\"Kelengkapan STNK\"]'))")
        browser.click('[aria-label="Kelengkapan STNK"]')
        browser.wait("document.querySelector('[aria-label=\"Kelengkapan STNK\"]').getAttribute('aria-pressed')==='false'")
        browser.wait("Boolean(document.querySelector('[aria-label=\"Lihat foto 1 STNK\"]'))")
        browser.wait_images('[aria-label="Lihat foto 1 STNK"] img')
        browser.click('[aria-label="Lihat foto 1 STNK"]')
        browser.wait_images('img[alt="Preview"]')
        browser.click('[aria-label="Tutup pratinjau foto"]')
        report["checks"].append("checklist_thumbnail_and_full_photo_decoded")
        report["checks"].append("unchecked_checklist_retains_visible_media")
        browser.input('[aria-label="Nama item kelengkapan baru"]', "Uji dokumen")
        browser.click('[aria-label="Tambah item kelengkapan"]')
        browser.wait("Boolean(document.querySelector('[aria-label=\"Kelengkapan Uji dokumen\"]'))")
        for width in (320, 360, 768, 1440):
            browser.call("Emulation.setDeviceMetricsOverride", {"width": width,
                "height": 1000, "deviceScaleFactor": 1, "mobile": width < 768})
            time.sleep(.35)
            for theme in ("light", "dark"):
                browser.js(f"document.documentElement.classList.toggle('dark',{str(theme == 'dark').lower()});document.documentElement.style.colorScheme='{theme}'")
                time.sleep(.3)
                geometry = browser.js("(() => {const p=Array.from(document.querySelectorAll('[data-testid=document-checklist]')).find(el=>el.getClientRects().length);if(!p)return {width:0};const i=p.querySelector('[aria-label=\"Nama item kelengkapan baru\"]');const b=p.querySelector('[aria-label=\"Tambah item kelengkapan\"]');return {width:p.clientWidth,scroll:p.scrollWidth,inputHeight:i.getBoundingClientRect().height,buttonHeight:b.getBoundingClientRect().height};})()")
                assert geometry["width"] > 0, "Tab/draf dokumen hilang setelah resize"
                assert geometry["scroll"] <= geometry["width"] + 1, "Checklist overflow"
                assert abs(geometry["inputHeight"] - geometry["buttonHeight"]) <= 1, "Tombol tambah tidak sejajar"
                browser.wait_images('[aria-label="Lihat foto 1 STNK"] img')
                browser.screenshot(output / f"documents-{width}-{theme}.png")
        browser.call("Emulation.setDeviceMetricsOverride", {"width": 1440,
            "height": 1000, "deviceScaleFactor": 1, "mobile": False})
        browser.js("document.documentElement.classList.remove('dark')")
        browser.js("document.documentElement.style.colorScheme='light'")
        browser.click(testid("asset-form-submit"))
        deadline = time.monotonic() + 30
        def stnk(value):
            return next(item for item in value["document_checklist"] if item["name"] == "STNK")
        while stnk(asset(ids[0]))["checked"]:
            assert time.monotonic() < deadline, "Checklist save tidak terkonfirmasi"
            time.sleep(.2)
        current = asset(ids[0])
        assert any(item.get("name") == "Uji dokumen" for item in current["document_checklist"]), "Item kelengkapan baru tidak tersimpan"
        assert stnk(current)["photos"] == stnk(originals[ids[0]])["photos"]
        originals[ids[0]] = current
        report["checks"].append("compact_documents_four_viewports_save_preserves_photo")
        report["stage"] = "batch_edit"
        for aid in ids:
            browser.click(testid("select-asset-" + aid))
        browser.wait("Boolean(document.querySelector('[data-testid=batch-edit-panel]'))")
        location = "Browser smoke " + raw["run_id"][:8]
        browser.input('[data-testid=batch-edit-panel] input[placeholder="—"]', location)
        browser.click(testid("toggle-batch-panel-btn"))
        browser.wait("!document.querySelector('[data-testid=batch-edit-panel]')?.getClientRects().length")
        browser.click(testid("toggle-batch-panel-btn"))
        browser.wait("Boolean(document.querySelector('[data-testid=batch-edit-panel]')?.getClientRects().length)")
        assert browser.js("document.querySelector('[data-testid=batch-edit-panel] input[placeholder=\"—\"]').value") == location
        report["checks"].append("hide_preserves_batch_draft")
        picker = 'input[aria-label="Cari kategori"]'
        for width in (320, 768, 1440):
            browser.call("Emulation.setDeviceMetricsOverride", {"width": width,
                "height": 1000, "deviceScaleFactor": 1, "mobile": width < 1024})
            browser.click(testid("batch-category-select"))
            browser.wait(f"document.activeElement.matches({json.dumps(picker)})")
            browser.input(picker, "")
            for digit in kode_batch:
                browser.press(picker, digit, "Digit" + digit, ord(digit), focus=False)
            browser.wait(f"document.activeElement.value==={json.dumps(kode_batch)}")
            browser.wait(f"""(() => {{
                const input=document.querySelector({json.dumps(picker)});
                const panel=input?.closest('[role=dialog]')?.getBoundingClientRect();
                if (!panel) return false;
                return panel.width >= Math.min(320,innerWidth-24)-1 && panel.left >= 0 && panel.right <= innerWidth+1;
            }})()""", 5)
            if width != 1440:
                browser.press(picker, "Escape", "Escape", 27, focus=False)
                browser.wait(f"!document.querySelector({json.dumps(picker)})")
        browser.js(f"Array.from(document.querySelectorAll('[role=dialog] button')).find(b=>b.textContent.includes({json.dumps(category_batch)})).click()")
        browser.click(testid("batch-apply-btn"))
        browser.wait("Boolean(document.querySelector('[data-testid=confirm-dialog-confirm]'))")
        assert all(asset(aid).get("location") == originals[aid].get("location") for aid in ids), "Mutasi terjadi sebelum konfirmasi"
        report["checks"].append("batch_preflight_before_mutation")
        browser.click(testid("confirm-dialog-confirm"))
        deadline = time.monotonic() + 30
        while not all(asset(aid).get("location") == location for aid in ids):
            assert time.monotonic() < deadline, "Batch tidak terkonfirmasi"
            time.sleep(.2)
        assert all(asset(aid).get("document_checklist") == originals[aid].get("document_checklist") for aid in ids)
        assert all(asset(aid).get("photos") == originals[aid].get("photos") for aid in ids)
        assert all((asset(aid).get("category"), asset(aid).get("asset_code")) == (category_batch, kode_batch) for aid in ids)
        report["checks"].append("batch_category_responsive_and_updates_authoritative_asset_code")
        report["checks"].append("batch_apply_readback_preserves_media")
        browser.wait("Boolean(document.querySelector('[data-testid=clear-selection-btn]'))")
        browser.click(testid("clear-selection-btn"))
        browser.wait("!document.querySelector('[data-testid=batch-edit-panel]')?.getClientRects().length")
        browser.wait("Array.from(document.querySelectorAll('[data-testid^=select-asset-]')).every(el=>!el.checked)")
        # Ditunggu, bukan diperiksa seketika: toolbar seleksi dilepas pada
        # render sesudah kotak centang kosong, jadi pemeriksaan langsung
        # berbalapan dengan render itu. Toolbar yang benar-benar tak pernah
        # hilang tetap gagal — hanya lewat tenggat, bukan lewat kebetulan.
        browser.wait("!document.querySelector('[data-testid=clear-selection-btn]')?.getClientRects().length", 10)
        report["checks"].append("clear_selection_distinct")
        browser.call("Page.reload", {"ignoreCache": False})
        report["stage"] = "reload"
        browser.wait("Boolean(document.querySelector('[data-scroll-asset-id]'))", 45)
        report["checks"].append("reload_authenticated_activity")
        # Warm the real application's read cache through its public inventory
        # switch, then exercise a cold offline navigation and its durable save
        # queue. Do not manufacture localStorage/IndexedDB application state.
        report["stage"] = "offline_snapshot_prepare"
        browser.click(testid("inventory-mode-toggle"))
        expected_snapshot = account["expected_count"] + len(created_ids)
        browser.wait("(() => {const el=Array.from(document.querySelectorAll('[data-testid^=snapshot-ready]')).find(el=>el.getClientRects().length);"
            "return Boolean(el&&Number(el.textContent.replace(/\\D/g,''))===" + str(expected_snapshot) + ");})()", 60)
        browser.click(testid("inventory-mode-toggle-dashboard"))
        browser.wait("Boolean(navigator.serviceWorker?.controller)", 45)
        report["checks"].append("offline_snapshot_ready_via_ui")
        baseline = asset(ids[0])
        offline_brand = "Offline smoke " + raw["run_id"][:8]
        browser.call("Network.enable")
        browser.call("Network.emulateNetworkConditions", {"offline": True,
            "latency": 0, "downloadThroughput": 0, "uploadThroughput": 0})
        report["stage"] = "offline_reload_snapshot"
        browser.wait("navigator.onLine===false")
        browser.call("Page.reload", {"ignoreCache": False})
        browser.wait("Boolean(document.querySelector('[data-testid=offline-banner]'))", 45)
        browser.input(testid("search-input"), fixture_name)
        browser.wait("document.querySelectorAll('[data-scroll-asset-id]').length===2", 45)
        assert set(browser.js("Array.from(document.querySelectorAll('[data-scroll-asset-id]')).map(el=>el.dataset.scrollAssetId)")) == set(ids)
        report["checks"].append("offline_reload_uses_warmed_snapshot")
        report["stage"] = "offline_scalar_save"
        browser.click('[data-scroll-asset-id="' + ids[0] + '"]')
        browser.wait("Boolean(document.querySelector('[data-testid=offline-form-notice]'))")
        browser.wait("document.querySelector('input[name=brand]')?.value===" + json.dumps(baseline["brand"]))
        browser.input('input[name="brand"]', offline_brand)
        browser.click(testid("asset-form-submit"))
        browser.wait("document.querySelector('[data-testid=offline-banner]')?.lastElementChild?.textContent.trim()==='1'")
        browser.wait("document.querySelector(" + json.dumps('[data-scroll-asset-id="' + ids[0] + '"]')
            + ")?.textContent.includes(" + json.dumps(offline_brand) + ")")
        unchanged = asset(ids[0])  # Python HTTP remains online independently.
        assert unchanged["brand"] == baseline["brand"] and unchanged["version"] == baseline["version"], "Simpanan offline sudah mengubah backend"
        report["checks"].append("offline_scalar_pending_backend_unchanged")
        browser.screenshot(output / "offline-pending.png")
        report["stage"] = "offline_pending_reload"
        browser.call("Page.reload", {"ignoreCache": False})
        browser.wait("document.querySelector('[data-testid=offline-banner]')?.lastElementChild?.textContent.trim()==='1'", 45)
        browser.input(testid("search-input"), fixture_name)
        browser.wait("document.querySelector(" + json.dumps('[data-scroll-asset-id="' + ids[0] + '"]')
            + ")?.textContent.includes(" + json.dumps(offline_brand) + ")")
        report["checks"].append("offline_pending_save_survives_reload")
        report["stage"] = "offline_reconnect_flush"
        # Keep writes reachable while blocking the health probe. This proves
        # the client waits for the API even when the browser reports online.
        browser.call("Network.setBlockedURLs", {"urls": [backend + "/api/health*"]})
        browser.call("Network.emulateNetworkConditions", {"offline": False,
            "latency": 0, "downloadThroughput": -1, "uploadThroughput": -1})
        browser.wait("navigator.onLine===true")
        browser.wait("document.querySelector('[data-testid=offline-banner]')?.lastElementChild?.textContent.trim()==='1'")
        time.sleep(1)
        assert asset(ids[0])["version"] == baseline["version"], "Antrean dikirim sebelum probe API pulih"
        report["checks"].append("online_interface_without_health_does_not_send")
        browser.call("Network.setBlockedURLs", {"urls": []})
        deadline = time.monotonic() + 45
        while asset(ids[0]).get("brand") != offline_brand:
            assert time.monotonic() < deadline, "Antrean offline tidak tersinkron setelah koneksi kembali"
            time.sleep(.2)
        browser.wait("!document.querySelector('[data-testid=sync-pending-btn]')&&!document.querySelector('[data-testid=sync-action-badge]')", 45)
        synced = asset(ids[0])
        assert synced["id"] == baseline["id"] and synced["version"] == baseline["version"] + 1, "Antrean menerapkan lebih dari satu perubahan logis"
        for field in ("photos", "photo_gridfs_ids", "document_checklist"):
            assert synced.get(field) == baseline.get(field), "Media berubah saat sinkron scalar offline"
        # A second actual reconnect must not replay the acknowledged item.
        browser.call("Network.emulateNetworkConditions", {"offline": True,
            "latency": 0, "downloadThroughput": 0, "uploadThroughput": 0})
        browser.wait("navigator.onLine===false")
        browser.call("Network.emulateNetworkConditions", {"offline": False,
            "latency": 0, "downloadThroughput": -1, "uploadThroughput": -1})
        browser.wait("navigator.onLine===true")
        time.sleep(1)
        assert asset(ids[0])["version"] == synced["version"], "Antrean diputar ulang setelah sudah terkonfirmasi"
        report["offline"] = {"snapshot_count": expected_snapshot, "pending_ui_observed": True,
            "backend_unchanged_while_offline": True, "version_before": baseline["version"],
            "version_after": synced["version"], "same_asset_id": True, "media_retained": True,
            "second_reconnect_did_not_replay": True}
        report["checks"].append("reconnect_flush_once_preserves_media")
        # Foto sintetis besar membedakan pratinjau asli dari thumbnail 100px.
        report["stage"] = "photo_preview_delete"
        current = asset(ids[1])
        hd = BytesIO()
        Image.new("RGB", (1280, 960), (30, 120, 180)).save(hd, "PNG")
        response = HTTP.patch(backend + "/api/assets/" + ids[1],
            headers={**headers, "If-Match": str(current["version"])}, json={"photo_ops": {
                "keep": [], "add": ["data:image/png;base64," + base64.b64encode(hd.getvalue()).decode()],
                "thumbnail_index": 0, "base_version": current["version"]}}, timeout=30)
        assert response.status_code == 200, "Foto HD fixture gagal disiapkan"
        current = asset(ids[1])
        # Mulai dari halaman daring segar: form yang sengaja dibuka luring
        # sebelumnya mempertahankan draf tanpa memuat ulang medianya.
        browser.call("Page.reload", {"ignoreCache": False})
        browser.wait("Boolean(document.querySelector('[data-testid=asset-main-content]'))", 45)
        browser.input(testid("search-input"), fixture_name)
        browser.wait("document.querySelectorAll('[data-scroll-asset-id]').length===2", 45)
        browser.js("Array.from(document.querySelectorAll('[data-testid=inventory-mode-toggle]')).find(el=>el.getClientRects().length).click()")
        browser.click(testid("camera-choice-form"))
        browser.click('[data-scroll-asset-id="' + ids[1] + '"]')
        browser.wait("Boolean(document.querySelector('[data-testid=sheet-photo-thumb-0]'))")
        browser.call("Emulation.setDeviceMetricsOverride", {"width": 360,
            "height": 800, "deviceScaleFactor": 1, "mobile": True})
        browser.wait_images('[data-testid=sheet-photo-strip] img')
        browser.screenshot(output / "quick-edit-photo-tiles.png")
        assert browser.js("document.documentElement.scrollWidth<=innerWidth+1"), "Foto edit cepat meluap"
        for control in ("sheet-full-camera-btn", "sheet-camera-btn", "sheet-gallery-btn"):
            assert browser.visible(testid(control)), "Pemicu foto tidak terlihat"
        browser.click('[data-testid=sheet-photo-strip] [aria-label="Lihat foto 1"]')
        browser.wait_images('[data-testid=lightbox-fullscreen-view] img')
        assert browser.js("document.querySelector('[data-testid=lightbox-fullscreen-view] img').naturalWidth===1280"), "Pratinjau masih memakai thumbnail"
        browser.screenshot(output / "quick-edit-photo-full.png")
        browser.click(testid("photo-preview-delete"))
        browser.wait_images('[role=alertdialog] img')
        assert browser.js("document.querySelector('[role=alertdialog] img').naturalWidth===1280")
        browser.js("Array.from(document.querySelectorAll('[role=alertdialog] button')).find(el=>el.textContent==='Batal').click()")
        browser.wait("!document.querySelector('[role=alertdialog]')")
        assert browser.visible(testid("lightbox-fullscreen-view")), "Batal ikut menutup pratinjau"
        assert asset(ids[1])["version"] == current["version"], "Batal mengubah foto server"
        browser.click(testid("lightbox-fullscreen-close"))
        report["checks"].append("quick_photo_original_preview_cancel_no_write")
        browser.call("Emulation.setDeviceMetricsOverride", {"width": 1440,
            "height": 1000, "deviceScaleFactor": 1, "mobile": False})
        browser.js("Array.from(document.querySelectorAll('[data-testid=inventory-mode-toggle-dashboard]')).find(el=>el.getClientRects().length).click()")
        browser.click(testid("row-photo-" + ids[1]))
        browser.wait_images('[data-testid=gallery-lightbox] img')
        browser.click(testid("lightbox-delete"))
        browser.wait_images('[role=alertdialog] img')
        browser.screenshot(output / "photo-delete-confirm.png")
        browser.click(testid("photo-delete-confirm"))
        deadline = time.monotonic() + 30
        # GET penuh menghidrasi photos; photo_count hanya di respons ringan.
        while asset(ids[1]).get("photos"):
            assert time.monotonic() < deadline, "Hapus foto tidak terkonfirmasi di server"
            time.sleep(.2)
        deleted = asset(ids[1])
        assert deleted["version"] == current["version"] + 1
        assert deleted["document_checklist"] == current["document_checklist"], "Hapus foto utama mengubah checklist"
        browser.wait("!document.querySelector('[data-testid=lightbox-delete]')")
        browser.click(testid("lightbox-close"))
        report["checks"].append("lightbox_delete_last_photo_real_api_readback")

        report["stage"] = "offline_conflict_keeps_both_changes"
        browser.call("Network.emulateNetworkConditions", {"offline": True,
            "latency": 0, "downloadThroughput": 0, "uploadThroughput": 0})
        browser.wait("Boolean(document.querySelector('[data-testid=offline-banner]'))")
        browser.click('[data-scroll-asset-id="' + ids[0] + '"]')
        browser.wait("Boolean(document.querySelector('[data-testid=offline-form-notice]'))")
        browser.wait("document.querySelector('input[name=brand]')?.value===" + json.dumps(offline_brand))
        browser.input('input[name="brand"]', offline_brand + " konflik")
        browser.click(testid("asset-form-submit"))
        browser.wait("document.querySelector('[data-testid=offline-banner]')?.lastElementChild?.textContent.trim()==='1'")
        remote_brand = "Edit dari sesi lain"
        remote = HTTP.patch(backend + "/api/assets/" + ids[0], json={"brand": remote_brand},
            headers={**headers, "If-Match": str(synced["version"])}, timeout=15)
        assert remote.status_code == 200, "Perubahan pembanding gagal"
        browser.call("Network.emulateNetworkConditions", {"offline": False,
            "latency": 0, "downloadThroughput": -1, "uploadThroughput": -1})
        draf = testid("badge-draf-" + ids[0])
        browser.wait(f"Boolean(document.querySelector({json.dumps(draf)})) && "
                     "!document.querySelector('[data-testid=sync-action-badge]')", 45)
        current_conflict = asset(ids[0])
        assert current_conflict["brand"] == remote_brand and current_conflict["version"] == synced["version"] + 1
        assert current_conflict["photo_gridfs_ids"] == synced["photo_gridfs_ids"]
        browser.click('[data-scroll-asset-id="' + ids[0] + '"]')
        browser.wait("document.querySelector('input[name=brand]')?.value===" + json.dumps(offline_brand + " konflik"))
        browser.wait("Boolean(document.querySelector('[data-testid=draf-banner]'))")
        assert not browser.visible(testid("draft-download"))
        browser.click(testid("asset-form-submit"))
        deadline = time.monotonic() + 45
        while asset(ids[0])["brand"] != offline_brand + " konflik":
            assert time.monotonic() < deadline, "Draf bentrok gagal dikirim kembali"
            time.sleep(.2)
        assert asset(ids[0])["version"] == current_conflict["version"] + 1
        report["checks"].append("offline_conflict_restored_as_draft_then_saved_explicitly")
        report["stage"] = "non_luminous_road_signs"
        nama_rambu = fixture_name + " rambu"
        def buat_rambu(index, tiang, daun, susunan="standar"):
            desain_rambu = {"v": 1, "mode": "rambu", "tiang": tiang, "susunan": susunan, "daun": daun}
            response = HTTP.post(backend + "/api/assets", headers=headers, json={
                "asset_code": "3180102" + str(index + 1).zfill(3),
                "asset_name": f"{nama_rambu} {index}", "NUP": str(index + 1),
                "category": category, "activity_id": account["activity_id"],
                "location": "Ruas uji", "koordinat_latitude": "-1.235", "koordinat_longitude": "116.8",
                "marker_pin": json.dumps(desain_rambu), "photos": [photo] if index == 0 else [],
            }, timeout=30)
            assert response.status_code == 200, "Pembuatan fixture rambu gagal"
            created_ids.append(response.json()["id"])
            return created_ids[-1]

        buffer_rambu = BytesIO()
        Image.new("RGBA", (64, 64), (30, 91, 170, 255)).save(buffer_rambu, "PNG")
        photo64 = "data:image/png;base64," + base64.b64encode(buffer_rambu.getvalue()).decode()
        rambu_pertama = buat_rambu(0, "f", [
            {"bentuk": "kotak", "gambar": photo64, "papan": "horizontal", "gambarPapan": photo64,
             "teksPapan": "Khusus bus", "hurufPapan": "tebal"},
            {"jenis": "jurusan"},
        ], "kupu")
        browser.input(testid("search-input"), nama_rambu)
        browser.wait("document.querySelectorAll('[data-scroll-asset-id]').length===1")
        browser.click(testid("map-open-btn"))
        browser.click(testid("asset-map-marker-style"))
        marker_dua = '[data-rambu-tiang="f"][data-rambu-jumlah="2"]'
        browser.wait("document.querySelectorAll(" + json.dumps(marker_dua) + ").length===1", 45)
        assert browser.js("document.querySelector(" + json.dumps(marker_dua)
                          + ").querySelectorAll('[data-rambu-daun]').length") == 2
        assert browser.js("!document.querySelector('[data-rambu-tiang] [data-marker-badge=photo]')")
        browser.click(marker_dua)
        browser.wait("document.querySelector('.leaflet-popup-content')?.textContent.includes('Khusus bus')")
        info_arah = '.leaflet-popup .peta-rambu-info'
        petunjuk_arah = info_arah + ' .peta-rambu-info-teks'
        assert not browser.visible(petunjuk_arah)
        browser.click(info_arah + ' summary')
        assert browser.visible(petunjuk_arah)
        assert browser.js(f"document.querySelector({json.dumps(petunjuk_arah)}).textContent") == "Panah mengarah ke sisi pembaca rambu."
        browser.click(info_arah + ' summary')
        assert not browser.visible(petunjuk_arah)
        report["checks"].append("road_sign_direction_help_opens_by_info_icon")
        report["stage"] = "bidik_arah_muka_rambu"
        sebelum = asset(rambu_pertama)
        browser.click('[aria-label="Bidik arah muka daun 2"]')
        bidang = "document.querySelector('[data-peta-panel=arah-rambu] [role=slider]')"
        browser.wait(f"Boolean({bidang})")
        target = browser.js(f"""(() => {{
          const r = {bidang}.getBoundingClientRect();
          return {{x: r.left + r.width/2 + 100, y: r.top + r.height/2}};
        }})()""")
        browser.call("Input.dispatchMouseEvent", {"type": "mouseMoved", **target})
        browser.wait(f"{bidang}?.getAttribute('aria-valuetext') === '90° Timur'")
        browser.screenshot(output / "bidik-arah-rambu.png")
        assert asset(rambu_pertama)["version"] == sebelum["version"]
        for jenis in ("mousePressed", "mouseReleased"):
            browser.call("Input.dispatchMouseEvent", {"type": jenis, "button": "left", "clickCount": 1, **target})
        simbol = marker_dua + ' [data-rambu-arah-muka]'
        tampil_simbol = f"Boolean(document.querySelector({json.dumps(simbol)})?.getClientRects().length)"
        browser.wait(tampil_simbol)
        kanvas = '[data-testid=asset-map-canvas]'
        skala = f"document.querySelector({json.dumps(kanvas + ' .leaflet-bottom.leaflet-left')})"
        browser.wait(f"{skala}?.textContent.includes(' · zoom 19')")
        for tombol, tingkat in (("in", 20), ("in", 21), ("in", 22), ("out", 21),
                                ("out", 20), ("out", 19), ("out", 18), ("in", 19)):
            browser.click(f"{kanvas} .leaflet-control-zoom-{tombol}")
            browser.wait(f"{skala}?.textContent.includes(' · zoom {tingkat}')")
            browser.wait(tampil_simbol if tingkat >= 19 else f"!{tampil_simbol}")
        report["checks"].append("road_sign_direction_symbol_visible_from_zoom_19_to_maximum")
        deadline = time.monotonic() + 25
        sesudah = asset(rambu_pertama)
        while sesudah["version"] == sebelum["version"]:
            assert time.monotonic() < deadline, "Arah rambu belum tersimpan di server"
            time.sleep(.2)
            sesudah = asset(rambu_pertama)
        assert sesudah["version"] == sebelum["version"] + 1
        for kunci in ("koordinat_latitude", "koordinat_longitude"):
            assert sebelum[kunci] == sesudah[kunci]
        daun = json.loads(sesudah["marker_pin"])["daun"]
        assert daun[1]["arahMuka"] == 90 and "arahMuka" not in daun[0]
        assert daun[0]["teksPapan"] == "Khusus bus"
        browser.click(marker_dua)
        browser.wait("document.querySelector('.peta-popup-rambu')?.textContent.includes('90° Timur')")
        report["checks"].append("road_sign_pointer_updates_only_selected_face")
        report["stage"] = "tukar_daun_di_popup_peta"
        tukar = testid("map-rambu-tukar-daun")
        for papan, arah in ((1, 0), (0, 1)):
            assert browser.js("document.querySelector(" + json.dumps(tukar) + ").dataset.sumbu") == "horizontal"
            assert not browser.js("document.querySelector('.peta-popup-rambu').textContent.includes('Tiang huruf F')")
            browser.click(tukar)
            deadline = time.monotonic() + 25
            while True:
                daun = json.loads(asset(rambu_pertama)["marker_pin"])["daun"]
                if daun[papan].get("teksPapan") == "Khusus bus" and daun[arah].get("arahMuka") == 90:
                    break
                assert time.monotonic() < deadline, "Tukar daun melalui popup belum tersimpan"
                time.sleep(.2)
            browser.wait("document.querySelector('.leaflet-popup .peta-rambu-catatan')?.textContent.includes("
                         + json.dumps(f"Daun {arah + 1} · 90° Timur") + ")")
        report["checks"].append("map_popup_swaps_two_road_sign_faces_and_persists")
        browser.js("window.markerRambuUji = document.querySelector(" + json.dumps(marker_dua) + ").closest('.leaflet-marker-icon')")
        aset_kedua = buat_rambu(1, "f", [{"jenis": "stop"}])
        # Dua aset berdaun tunggal pada satu tiang seperti saat input di lapangan.
        report["stage"] = "kontrol_rambu_bersama"
        pilih_rambu = testid("map-rambu-anggota")
        desain_asli = json.loads(asset(rambu_pertama)["marker_pin"])
        def atur_daun(desain):
            response = HTTP.patch(backend + "/api/assets/" + rambu_pertama,
                json={"marker_pin": json.dumps(desain)},
                headers={**headers, "If-Match": str(asset(rambu_pertama)["version"])}, timeout=15)
            assert response.status_code == 200, "Gagal mengubah fixture susunan rambu"
            browser.click(testid("asset-map-refresh"))
        atur_daun({**desain_asli, "daun": desain_asli["daun"][:1], "susunan": "standar"})
        browser.wait("document.querySelector('.peta-rambu-kontrol .peta-rambu-tukar')?.dataset.sumbu==='vertikal'", 45)
        assert browser.js("""(() => {
            const pilih = document.querySelector('[data-testid=map-rambu-anggota]');
            const tukar = document.querySelector('[data-testid=map-rambu-tukar-daun]');
            const a = pilih.getBoundingClientRect(), b = tukar.getBoundingClientRect();
            return pilih.selectedOptions[0].text.startsWith('NUP 1') && a.right <= b.left &&
                Math.abs(a.y - b.y) < 1 && a.height === b.height && b.width >= 44 &&
                b.right <= pilih.parentElement.getBoundingClientRect().right + 1;
        })()""")
        # Tunggu Leaflet selesai menggeser peta untuk memuat bagian atas popup.
        browser.wait("""document.querySelector('.peta-rambu-kontrol').getBoundingClientRect().top >=
            document.querySelector('.peta-rambu-kontrol').closest('.leaflet-container').getBoundingClientRect().top""")
        browser.screenshot(output / "rambu-kontrol-sebaris.png")
        report["checks"].append("shared_road_sign_picker_and_swap_fit_one_row")
        atur_daun(desain_asli)
        marker_tiga = '[data-rambu-tiang="f"][data-rambu-jumlah="3"]'
        browser.wait("!!document.querySelector(" + json.dumps(marker_tiga) + ")", 45)
        browser.wait("document.querySelector(" + json.dumps(pilih_rambu) + ")?.options.length===2", 45)
        assert browser.js("document.querySelector(" + json.dumps(marker_tiga)
                          + ").closest('.leaflet-marker-icon') === window.markerRambuUji")
        browser.js("(() => {const el=document.querySelector(" + json.dumps(pilih_rambu) + ");"
                   "el.value=" + json.dumps(aset_kedua) + ";"
                   "el.dispatchEvent(new Event('change',{bubbles:true}));})()")
        browser.wait("document.querySelector('[data-testid=map-rambu-detail]')?.textContent.includes("
                     + json.dumps(nama_rambu + " 1") + ")")
        browser.click(testid("asset-map-drag-lock"))
        browser.click(marker_tiga)
        browser.wait("document.querySelector(" + json.dumps(pilih_rambu) + ")?.options.length===2")
        browser.screenshot(output / "rambu-tiga-daun.png")
        report["checks"].append("third_road_sign_keeps_marker_popup_and_distinct_assets")

        buat_rambu(2, "tunggal", [{"bentuk": "segi-enam"}])
        browser.click(testid("asset-map-cluster-toggle"))
        browser.click(testid("asset-map-refresh"))
        marker_tunggal = '[data-rambu-tiang="tunggal"][data-rambu-jumlah="1"]'
        browser.wait("!!document.querySelector(" + json.dumps(marker_tiga)
                     + ") && !!document.querySelector(" + json.dumps(marker_tunggal) + ")", 45)
        assert browser.js("(() => {const f=document.querySelector(" + json.dumps(marker_tiga)
                          + ").getBoundingClientRect();const t=document.querySelector(" + json.dumps(marker_tunggal)
                          + ").getBoundingClientRect();return f.right<=t.left||t.right<=f.left;})()")
        browser.click(marker_tunggal)
        browser.wait("document.querySelector('[data-testid=map-rambu-detail]')?.textContent.includes("
                     + json.dumps(nama_rambu + " 2") + ")")
        report["checks"].append("different_pole_types_at_same_coordinate_remain_separate")
        report["stage"] = "max_zoom_cluster_touch"
        browser.click(".leaflet-popup-close-button")
        browser.click(testid("asset-map-cluster-toggle"))
        browser.call("Emulation.setDeviceMetricsOverride", {"width": 390,
            "height": 860, "deviceScaleFactor": 1, "mobile": True})
        browser.call("Emulation.setTouchEmulationEnabled", {"enabled": True})
        aktif_sidebar = "document.querySelector('[data-testid=asset-form-sidebar]:not([inert])')"
        if browser.js(f"Boolean({aktif_sidebar})"):
            browser.click(testid("asset-form-close"))
            browser.wait(f"!{aktif_sidebar} || !!document.querySelector('[data-testid=konfirmasi-keluar-draf]')")
            if browser.visible(testid("konfirmasi-keluar-draf")):
                browser.click(testid("konfirmasi-keluar-draf"))
            browser.wait(f"!{aktif_sidebar}")
        browser.js("document.querySelector('.leaflet-container').scrollIntoView({block:'center'})")
        browser.press(testid("asset-map-mobile-menu"), "Enter", "Enter", 13)
        browser.click(testid("map-menu-refresh"))
        cluster = ".aman-cluster.leaflet-marker-icon"
        browser.wait("!document.querySelector('[data-testid=asset-map-mobile-menu] .animate-spin') && "
                     "!!document.querySelector('.aman-cluster.leaflet-marker-icon')")
        def pusatkan_cluster():
            pan_keys = (("ArrowLeft", 37), ("ArrowUp", 38), ("ArrowRight", 39), ("ArrowDown", 40))
            for _ in range(14):
                dx, dy = browser.js("""(() => {
                    const m=document.querySelector('.aman-cluster.leaflet-marker-icon').getBoundingClientRect();
                    const p=document.querySelector('.leaflet-container').getBoundingClientRect();
                    return [m.left+m.width/2-(p.left+p.width/2), m.top+m.height/2-(p.top+p.height/2)];
                })()""")
                if abs(dx) <= 45 and abs(dy) <= 45:
                    return
                indeks = (0 if dx < 0 else 2) if abs(dx) >= abs(dy) else (1 if dy < 0 else 3)
                key, code = pan_keys[indeks]
                browser.press(".leaflet-container", key, key, code)
                time.sleep(.35)
            raise AssertionError("Cluster belum berada di tengah viewport sebelum ketukan")

        zoom_in = ".leaflet-control-zoom-in"
        zoom_maks = f"document.querySelector({json.dumps(zoom_in)}).classList.contains('leaflet-disabled')"
        for _ in range(8):
            pusatkan_cluster()
            if browser.js(zoom_maks):
                break
            browser.click(zoom_in)
            time.sleep(.5)
        browser.wait(zoom_maks)
        browser.tap(cluster)
        browser.wait("!!document.querySelector(" + json.dumps(marker_tiga) + ") && !!document.querySelector(" + json.dumps(marker_tunggal) + ")")
        time.sleep(.3)
        browser.tap(marker_tunggal + " svg[data-rambu-gambar]")
        browser.wait("document.querySelector('[data-testid=map-rambu-detail]')?.textContent.includes("
                     + json.dumps(nama_rambu + " 2") + ")")
        assert browser.js("!!document.querySelector(" + json.dumps(marker_tiga) + ") && !!document.querySelector(" + json.dumps(marker_tunggal) + ")")
        assert browser.js("!document.querySelector('.leaflet-popup-scrolled')")
        report["checks"].append("max_zoom_same_coordinates_touch_keeps_markers_and_popup")
        aset_tunggal_id = next(aid for aid in created_ids if asset(aid)["asset_name"] == nama_rambu + " 2")
        browser.js("""window.popupRambuSebelum=document.querySelector('.leaflet-popup');
            const aksi=document.querySelector('[data-testid=map-rambu-toggle-style]');
            if (aksi.getAttribute('aria-checked') !== 'true' || aksi.querySelectorAll('svg').length !== 2)
                throw new Error('Sakelar tidak menunjukkan kedua pilihan marker');
            if (aksi.nextElementSibling.textContent !== 'Edit Aset') throw new Error('Tombol gaya bukan di kiri Edit');""")
        browser.click(testid("map-rambu-toggle-style"))
        browser.wait("""document.querySelector('.leaflet-popup')===window.popupRambuSebelum &&
            document.querySelector('[data-testid=map-rambu-toggle-style]')?.title.includes('khusus rambu')""")
        assert browser.js("document.querySelector('[data-testid=map-rambu-toggle-style]').getAttribute('aria-checked')") == "false"
        report["checks"].append("rambu_popup_keeps_dialog_open_when_switching_style")

        deadline = time.monotonic() + 25
        while json.loads(asset(aset_tunggal_id)["marker_pin"]).get("gayaFoto") != "standar":
            assert time.monotonic() < deadline, "Gaya foto dari popup belum tersimpan di server"
            time.sleep(.2)
        report["checks"].append("rambu_popup_updates_photo_style_on_server")
        report["stage"] = "marker_report_real_api"
        from zipfile import ZipFile
        from openpyxl import load_workbook
        lingkup = {"activity_id": account["activity_id"], "search": fixture_name, "tata_letak": "marker_khusus"}
        response = HTTP.get(backend + "/api/export/xlsx", params={
            **lingkup, "posisi_gambar": "di_dalam", "gambar_marker": "true",
        }, headers=headers, timeout=45)
        assert response.status_code == 200, "Ekspor Excel marker gagal"
        with ZipFile(BytesIO(response.content)) as arsip:
            assert any("richData/" in path for path in arsip.namelist())
        buku = load_workbook(BytesIO(response.content), read_only=True)
        try:
            jumlah_daun = sorted(row[7] for row in buku["Ringkasan Tiang"].iter_rows(min_row=2, values_only=True))
            assert jumlah_daun == [1, 3], "Jumlah daun per tiang pada Excel tidak tepat"
            assert buku["Rincian Daun"].max_row == 5
            assert buku["Data Aset"]["BG1"].value == "Marker Khusus"
            rows = list(buku["Data Aset"].iter_rows(min_row=2, values_only=True))
            assert any(row[4] == fixture_name + " 0" and not row[59] for row in rows)
        finally:
            buku.close()
        response = HTTP.get(backend + "/api/export/pdf", params=lingkup, headers=headers, timeout=45)
        assert response.status_code == 200 and response.content.startswith(b"%PDF-"), "Ekspor PDF marker gagal"
        from pypdf import PdfReader
        teks_pdf = "\n".join(page.extract_text() for page in PdfReader(BytesIO(response.content)).pages)
        for bagian in ("Ringkasan Tiang", "Detail per Aset", "Rincian Daun dan Papan Tambahan",
                       "Harga Beli", "NUP", asset(created_ids[0])["asset_code"]):
            assert bagian in teks_pdf, "Bagian laporan PDF marker tidak lengkap"
        report["checks"].append("marker_report_excel_and_pdf_readback")

        rekap_url = backend + f"/api/inventory-activities/{account['activity_id']}/executive-data-pdf"
        response = HTTP.get(rekap_url, headers=headers, timeout=45, params={
            "search": fixture_name, "tata_letak": "marker_khusus", "page": 1,
        })
        assert response.status_code == 200, "Ekspor marker khusus Rekapitulasi gagal"
        pdf = PdfReader(BytesIO(response.content))
        teks_rekap = " ".join(" ".join(page.extract_text().split()) for page in pdf.pages)
        assert "DETAIL PER MARKER KHUSUS" in teks_rekap and "&" in teks_rekap
        assert asset(created_ids[0])["asset_code"] in teks_rekap
        assert "SKEMA" not in teks_rekap and "JUMLAH ASET" not in teks_rekap
        # Rambu F dan tunggal pada koordinat yang sama tetap berbeda.
        assert "-1.235, 116.8" in teks_rekap
        (output / "rekap-marker-khusus.pdf").write_bytes(response.content)
        report["checks"].append("rekap_marker_report_uses_asset_layout")

        report["stage"] = "drag_grouped_road_sign_offline"
        browser.call("Emulation.setDeviceMetricsOverride", {"width": 1440,
            "height": 1000, "deviceScaleFactor": 1, "mobile": False})
        browser.call("Emulation.setTouchEmulationEnabled", {"enabled": False})
        if browser.visible(".leaflet-popup-close-button"):
            browser.click(".leaflet-popup-close-button")
        browser.wait("!document.querySelector('.leaflet-popup')")
        browser.click(testid("asset-map-cluster-toggle"))
        selector = marker_tiga + " svg[data-rambu-gambar]"
        target_drag = f"""(() => {{
            const el = document.querySelector({json.dumps(selector)})?.closest('.leaflet-marker-draggable');
            if (!el) return null;
            const rect = el.getBoundingClientRect();
            const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
            return el.contains(document.elementFromPoint(x, y)) ? {{ x, y }} : null;
        }})()"""
        aset_f = [aid for aid in created_ids if asset(aid)["asset_name"] in (nama_rambu + " 0", nama_rambu + " 1")]
        def koordinat(aset_id):
            row = asset(aset_id)
            return float(row["koordinat_latitude"]), float(row["koordinat_longitude"])
        awal = koordinat(aset_f[0])
        assert len(aset_f) == 2 and awal == koordinat(aset_f[1]) == koordinat(aset_tunggal_id)
        browser.call("Network.emulateNetworkConditions", {"offline": True,
            "latency": 0, "downloadThroughput": 0, "uploadThroughput": 0})
        # Banner offline mengubah tinggi toolbar dan peta; ukur posisi
        # marker setelah layout baru tampil agar drag mengenai pin.
        browser.wait("!navigator.onLine && document.body.textContent.includes('Mode offline aktif')")
        browser.js("document.querySelector('.leaflet-container').scrollIntoView({block:'center'})")
        time.sleep(.35)
        browser.wait(f"Boolean({target_drag})")
        posisi = browser.js(target_drag)
        browser.call("Input.dispatchMouseEvent", {"type": "mousePressed", "button": "left",
            "buttons": 1, "clickCount": 1, **posisi})
        for delta in (12, 28, 55):
            browser.call("Input.dispatchMouseEvent", {"type": "mouseMoved", "button": "left",
                "buttons": 1, "x": posisi["x"] + delta, "y": posisi["y"] + delta})
        browser.call("Input.dispatchMouseEvent", {"type": "mouseReleased", "button": "left",
            "buttons": 0, "clickCount": 1, "x": posisi["x"] + 55, "y": posisi["y"] + 55})
        browser.wait("document.body.textContent.includes('Koordinat 2 aset pada tiang ini masuk antrean sinkronisasi')")
        assert all(koordinat(aid) == awal for aid in aset_f)
        browser.call("Network.emulateNetworkConditions", {"offline": False,
            "latency": 0, "downloadThroughput": -1, "uploadThroughput": -1})
        deadline = time.monotonic() + 40
        while True:
            satu, dua = (koordinat(aid) for aid in aset_f)
            if satu == dua and satu != awal:
                break
            assert time.monotonic() < deadline, "Kedua aset rambu harus tersinkron ke titik baru yang sama"
            time.sleep(.25)
        assert koordinat(aset_tunggal_id) == awal, "Tiang lain pada titik lama harus tetap di tempat"
        browser.wait("Boolean(document.querySelector(" + json.dumps(selector) + "))")
        report["checks"].append("grouped_road_sign_drag_offline_syncs_all_its_assets")

        report["seconds"] = round(time.monotonic() - started, 2)
        report["ok"] = True
        report["stage"] = "completed"
    except BaseException as exc:
        failure = exc
        report["error_class"] = type(exc).__name__
        report["error_line"] = baris_galat(exc)
        # Save only the post-login UI; body state and storage may contain tokens.
        with contextlib.suppress(Exception):
            if browser and browser.js("!document.querySelector('[data-testid=login-form]')"):
                browser.screenshot(output / "failure.png")
    finally:
        if browser:
            report["cleanup_errors"].extend(browser.close())
        # Delete only the fixtures created by this exact invocation.
        for aid in created_ids:
            try:
                current = asset(aid)
                assert current["asset_name"].startswith(fixture_name)
                response = HTTP.delete(backend + "/api/assets/" + aid,
                    headers={**headers, "If-Match": str(current["version"])}, timeout=15, allow_redirects=False)
                assert response.status_code == 200, "Cleanup aset sintetis gagal"
            except Exception as exc:
                report["cleanup_errors"].append({"action": "asset", "error_class": type(exc).__name__})
        for created_category in created_categories:
            try:
                response = HTTP.delete(backend + "/api/categories/" + created_category, headers=headers, timeout=15, allow_redirects=False)
                assert response.status_code == 200, "Cleanup kategori sintetis gagal"
            except Exception as exc:
                report["cleanup_errors"].append({"action": "category", "error_class": type(exc).__name__})
        report["ok"] = failure is None and not report["cleanup_errors"]
        report["seconds"] = round(time.monotonic() - started, 2)
        try:
            (output / "hasil.json").write_text(json.dumps(report, indent=2) + "\n")
        except Exception:
            if failure is None:
                raise
    if failure:
        raise failure.with_traceback(failure.__traceback__)
    if report["cleanup_errors"]:
        raise RuntimeError("Cleanup browser gagal; lihat hasil.json")
    print(json.dumps(report))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend", required=True)
    parser.add_argument("--backend", required=True)
    parser.add_argument("--accounts", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--chromium", default="/usr/bin/chromium")
    parser.add_argument("--browser-state", default="", help="State cleanup privat untuk parent timeout")
    run(parser.parse_args())
