"""Exercise the real Pillow installation in fresh processes, like production."""
from pathlib import Path
import subprocess
import sys

import pytest


BACKEND = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize("entry", ["server", "export_worker", "citra_raster", "migrate_thumbnails", "verify_thumbnail"])
def test_entry_blocks_image_math_but_allows_image_conversion(entry):
    subprocess.run([sys.executable, "-c", """
import importlib
import io
import sys

importlib.import_module(sys.argv[1])
from PIL import Image
for child in ("ImageMath", "_imagingmath"):
    name = f"PIL.{child}"
    assert name in sys.modules and sys.modules[name] is None
    try:
        importlib.import_module(name)
    except ModuleNotFoundError as exc:
        assert exc.name == name
    else:
        raise AssertionError(name)
try:
    from PIL import ImageMath
except ImportError:
    pass
else:
    raise AssertionError("from PIL import ImageMath")
image = Image.new("RGB", (16, 16), "orange")
for fmt in ("TIFF", "WEBP"):
    data = io.BytesIO()
    image.save(data, format=fmt)
    data.seek(0)
    with Image.open(data) as result:
        result.load()
        assert result.size == (16, 16)
""", entry], cwd=BACKEND, check=True, timeout=45)


@pytest.mark.parametrize("child", ["ImageMath", "_imagingmath"])
def test_startup_refuses_preloaded_module(monkeypatch, child):
    import PIL
    from pillow_guard import block_image_math

    for module in ("PIL.ImageMath", "PIL._imagingmath"):
        monkeypatch.setitem(sys.modules, module, None)
    monkeypatch.setitem(sys.modules, f"PIL.{child}", object())
    with pytest.raises(RuntimeError, match=child):
        block_image_math()
    monkeypatch.setitem(sys.modules, f"PIL.{child}", None)
    monkeypatch.setattr(PIL, child, object(), raising=False)
    with pytest.raises(RuntimeError, match=child):
        block_image_math()
