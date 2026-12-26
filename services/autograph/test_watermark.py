"""Tests verifying imperceptible watermarking + survival across JPEG compression & metadata stripping."""

from __future__ import annotations

import io
import numpy as np
from PIL import Image

from watermark import DctWatermarkEngine


def _make_sample_photo(width: int = 640, height: int = 400) -> bytes:
    """Create a realistic gradient + mountain silhouette PNG photo."""
    y = np.linspace(0, 1, height)[:, None]
    x = np.linspace(0, 1, width)[None, :]
    r = np.clip((30 + 210 * y + 25 * np.sin(x * 8)), 0, 255).astype(np.uint8)
    g = np.clip((45 + 140 * y + 20 * np.cos((y + x * 0.2) * 10)), 0, 255).astype(np.uint8)
    b = np.clip((110 + 90 * (1 - y) + 15 * np.sin((x + y) * 12)), 0, 255).astype(np.uint8)
    rgb = np.stack([r, g, b], axis=-1)
    buf = io.BytesIO()
    Image.fromarray(rgb, mode="RGB").save(buf, format="PNG")
    return buf.getvalue()


def test_embed_and_extract_lossless_png() -> None:
    engine = DctWatermarkEngine()
    master = _make_sample_photo()
    aid = "a1b2c3d4e5f60718"

    embedded = engine.embed(master, aid, output_format="PNG")
    assert embedded.original_sha256 != embedded.autographed_sha256
    assert embedded.psnr_db > 36.0

    extracted = engine.extract(embedded.image_bytes)
    assert extracted.detected is True
    assert extracted.crc_valid is True
    assert extracted.autograph_id == aid
    assert extracted.confidence > 0.90


def test_watermark_survives_jpeg_recompression_and_metadata_strip() -> None:
    engine = DctWatermarkEngine()
    master = _make_sample_photo()
    aid = "deadbeef12345678"

    embedded = engine.embed(master, aid, output_format="PNG")

    # Simulate a leaker stripping all metadata & re-saving as compressed JPEG quality 75!
    recompressed_buf = io.BytesIO()
    img = Image.open(io.BytesIO(embedded.image_bytes)).convert("RGB")
    img.save(recompressed_buf, format="JPEG", quality=75)
    leaked_bytes = recompressed_buf.getvalue()

    extracted = engine.extract(leaked_bytes)
    assert extracted.detected is True
    assert extracted.crc_valid is True
    assert extracted.autograph_id == aid


def test_unwatermarked_image_is_not_false_positive() -> None:
    engine = DctWatermarkEngine()
    master = _make_sample_photo()

    extracted = engine.extract(master)
    assert extracted.detected is False
    assert extracted.autograph_id is None


def test_fastapi_endpoints_roundtrip() -> None:
    import base64
    from fastapi.testclient import TestClient
    from main import app

    client = TestClient(app)
    assert client.get("/health").status_code == 200

    master = _make_sample_photo()
    stamp_res = client.post(
        "/autograph/image",
        files={"file": ("master.png", master, "image/png")},
        data={"autograph_id": "0123456789abcdef", "output_format": "PNG"},
    )
    assert stamp_res.status_code == 200
    stamped_json = stamp_res.json()
    assert stamped_json["autographId"] == "0123456789abcdef"

    stamped_bytes = base64.b64decode(stamped_json["imageBase64"])
    verify_res = client.post(
        "/verify/image",
        files={"file": ("leaked.png", stamped_bytes, "image/png")},
    )
    assert verify_res.status_code == 200
    verified = verify_res.json()
    assert verified["detected"] is True
    assert verified["autographId"] == "0123456789abcdef"
    assert verified["crcValid"] is True


def test_refuses_images_that_unpack_too_large() -> None:
    from fastapi.testclient import TestClient
    from main import MAX_UPLOAD_BYTES, app

    client = TestClient(app)
    buf = io.BytesIO()
    Image.new("L", (6000, 6000)).save(buf, format="PNG")
    assert len(buf.getvalue()) < 100_000
    res = client.post("/verify/image", files={"file": ("bomb.png", buf.getvalue(), "image/png")})
    assert res.status_code == 400
    big = b"0" * (MAX_UPLOAD_BYTES + 1)
    assert client.post("/verify/image", files={"file": ("big.png", big, "image/png")}).status_code == 413
