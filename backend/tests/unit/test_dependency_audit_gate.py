"""The advisory gate cannot turn partial/unavailable coverage into success."""
import json
import importlib.util
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("aman_audit_gate", Path(__file__).resolve().parents[3] / "scripts/audit_dependencies.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)
lock_pins, validate_report = gate.lock_pins, gate.validate_report


@pytest.fixture
def audit_files(tmp_path):
    lock, report = tmp_path / "runtime.lock", tmp_path / "audit.json"
    lock.write_text("some-package==1.2.3 \\\n    --hash=sha256:" + "a" * 64 + "\n")
    report.write_text(json.dumps({"dependencies": [{"name": "some_package", "version": "1.2.3", "vulns": []}]}))
    return lock, report


def test_complete_hashlock_and_audit_report_pass(audit_files):
    lock, report = audit_files
    assert validate_report(lock, report) == 1


@pytest.mark.parametrize("rows", [[],
    [{"name": "some-package", "skip_reason": "PyPI unavailable"}],
    [{"name": "some-package", "version": "1.2.4", "vulns": []}],
    [{"name": "some-package", "version": "1.2.3", "vulns": [{"id": "CVE-test"}]}],
    [{"name": "some-package", "version": "1.2.3"}],
    [{"name": "other-package", "version": "1.2.3", "vulns": []}],
    [{"name": "some-package", "version": "1.2.3", "vulns": []}] * 2])
def test_incomplete_skipped_vulnerable_or_wrong_reports_fail(audit_files, rows):
    lock, report = audit_files
    report.write_text(json.dumps({"dependencies": rows}))
    with pytest.raises(ValueError):
        validate_report(lock, report)


@pytest.mark.parametrize("content", ["", "some-package>=1.2.3\n", "some-package==1.2.3\n",
    "some-package==1.2.3 \\\n    --hash=md5:aaaaaaaa\n"])
def test_incomplete_or_unhashed_inputs_fail(tmp_path, content):
    lock = tmp_path / "invalid.lock"
    lock.write_text(content)
    with pytest.raises(ValueError):
        lock_pins(lock)


@pytest.fixture
def pillow_audit(tmp_path, monkeypatch):
    from datetime import datetime, timezone

    lock, report = tmp_path / "runtime.lock", tmp_path / "audit.json"
    lock.write_text("pillow==13.0.0 --hash=sha256:" + "b" * 64 + "\n")
    finding = {"id": "GHSA-rr9w-vmjp-9cg9", "aliases": ["CVE-2026-137940"], "fix_versions": []}
    row = {"name": "pillow", "version": "13.0.0", "vulns": [finding]}
    monkeypatch.setattr(gate, "PILLOW_DEADLINE", datetime.max.replace(tzinfo=timezone.utc))
    monkeypatch.setattr(gate.importlib.metadata, "version", lambda _: "2.9.0")

    def run(code=1, rows=None):
        def audit(command, **kwargs):
            assert "--ignore-vuln" not in command
            if rows is not None:
                report.write_text(json.dumps({"dependencies": rows}))
            return gate.subprocess.CompletedProcess(command, code)

        monkeypatch.setattr(gate.subprocess, "run", audit)
        gate.run_audit(lock, report)

    return run, row, lock, report


def test_pillow_exception_warns_and_preserves_raw_finding(pillow_audit, capsys):
    run, row, lock, report = pillow_audit
    run(rows=[row])
    out = capsys.readouterr().out
    assert "::warning::" in out and "GHSA-rr9w-vmjp-9cg9" in out and "1 advisory" in out
    assert json.loads(report.read_text())["dependencies"] == [row]
    with pytest.raises(ValueError):
        validate_report(lock, report)  # strict by default


@pytest.mark.parametrize("change", ["id", "aliases", "fix", "missing_fix", "other", "duplicate",
                                    "package", "version", "skip", "partial", "clean", "wrong_exit"])
def test_pillow_exception_is_narrow(pillow_audit, change):
    run, row, lock, _ = pillow_audit
    finding = row["vulns"][0]
    if change == "id":
        finding["id"] = "GHSA-other"
    elif change == "aliases":
        finding["aliases"] = []
    elif change == "fix":
        finding["fix_versions"] = ["13.0.1"]
    elif change == "missing_fix":
        del finding["fix_versions"]
    elif change == "other":
        row["vulns"].append({"id": "GHSA-other"})
    elif change == "duplicate":
        row["vulns"].append(finding)
    elif change == "package":
        row["name"] = "other"
        lock.write_text(lock.read_text().replace("pillow", "other"))
    elif change == "version":
        row["version"] = "12.0.0"
        lock.write_text(lock.read_text().replace("13.0.0", "12.0.0"))
    elif change == "skip":
        row["skip_reason"] = "unavailable"
    elif change == "partial":
        lock.write_text(lock.read_text() + "other==1 --hash=sha256:" + "a" * 64 + "\n")
    elif change == "clean":
        row["vulns"] = []
    with pytest.raises(ValueError):
        run(0 if change == "wrong_exit" else 1, [row])


def test_pillow_audit_errors_cannot_reuse_old_report(pillow_audit):
    run, row, _, report = pillow_audit
    with pytest.raises(RuntimeError):
        run(2, [row])
    assert report.exists()
    with pytest.raises(RuntimeError):
        run(1)
    assert not report.exists()


def test_pillow_exception_expires_at_fixed_utc_deadline():
    from datetime import datetime, timedelta, timezone

    deadline = datetime(2027, 1, 6, tzinfo=timezone.utc)
    row = {"name": "Pillow", "version": "13.0.0"}
    finding = {"id": "GHSA-rr9w-vmjp-9cg9", "aliases": ["CVE-2026-137940"], "fix_versions": []}
    assert gate._temporary_pillow_exception(row, finding, deadline - timedelta(seconds=1))
    assert not gate._temporary_pillow_exception(row, finding, deadline)
    assert not gate._temporary_pillow_exception(row, finding, deadline + timedelta(days=1))
