"""Disable the unused Pillow ImageMath API and native extension (GHSA-rr9w-vmjp-9cg9)."""
import sys


def block_image_math():
    """Run before application imports in each process, including standalone workers."""
    pillow = sys.modules.get("PIL")
    for child in ("ImageMath", "_imagingmath"):
        name = f"PIL.{child}"
        if sys.modules.get(name) is not None or (pillow and child in vars(pillow)):
            raise RuntimeError(f"{name} sudah dimuat sebelum pengaman Pillow")
        # Python treats a None entry as an explicit import denial, including
        # 'from PIL import ...'. Keep this in effect for the process lifetime.
        sys.modules[name] = None
