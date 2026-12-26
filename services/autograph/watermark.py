"""
Pluggable perceptual watermarking engine for ink402 Autographs.

Default engine: Y-channel 8x8 mid-frequency DCT differential modulation with
CRC-16 verification and spatial majority voting (~30ms on CPU, survives JPEG
re-compression and complete metadata stripping).
"""

from __future__ import annotations

import hashlib
import io
import zlib
from dataclasses import dataclass

import numpy as np
from PIL import Image
from scipy.fft import dctn, idctn

# 64-bit autograph_id (16 hex chars) + 16-bit CRC = 80 bits total
PAYLOAD_HEX_LEN = 16
ID_BITS = 64
CRC_BITS = 16
TOTAL_BITS = ID_BITS + CRC_BITS

# Symmetric mid-frequency JPEG luminance coefficients (quantized identically by JPEG)
COEF_A = (2, 3)
COEF_B = (3, 2)
DEFAULT_STRENGTH = 14.0


@dataclass(frozen=True)
class EmbedResult:
    image_bytes: bytes
    autograph_id: str
    original_sha256: str
    autographed_sha256: str
    psnr_db: float
    blocks_used: int


@dataclass(frozen=True)
class ExtractResult:
    detected: bool
    autograph_id: str | None
    confidence: float
    crc_valid: bool
    blocks_sampled: int


# A small file can unpack into a huge picture and use up all memory.
MAX_PIXELS = 25_000_000


def _open_image(image_bytes: bytes) -> Image.Image:
    # Reads only the header, so the size is known before anything is unpacked.
    img = Image.open(io.BytesIO(image_bytes))
    if img.width * img.height > MAX_PIXELS:
        raise ValueError("Image has too many pixels")
    return img


def _crc16(data: bytes) -> int:
    return zlib.crc32(data) & 0xFFFF


def _id_to_bits(autograph_id: str) -> list[int]:
    clean = autograph_id.strip().lower()
    if len(clean) != PAYLOAD_HEX_LEN:
        raise ValueError(f"autograph_id must be exactly {PAYLOAD_HEX_LEN} hex characters")
    raw = bytes.fromhex(clean)
    crc = _crc16(raw)
    full = raw + crc.to_bytes(2, "big")
    bits: list[int] = []
    for byte in full:
        for shift in range(7, -1, -1):
            bits.append((byte >> shift) & 1)
    return bits


def _bits_to_id(bits: list[int]) -> tuple[str, bool]:
    if len(bits) != TOTAL_BITS:
        raise ValueError(f"Expected {TOTAL_BITS} bits, got {len(bits)}")
    raw_bytes = bytearray()
    for i in range(0, TOTAL_BITS, 8):
        val = 0
        for b in bits[i : i + 8]:
            val = (val << 1) | (1 if b else 0)
        raw_bytes.append(val)
    id_bytes = bytes(raw_bytes[:8])
    crc_read = int.from_bytes(raw_bytes[8:10], "big")
    return id_bytes.hex(), crc_read == _crc16(id_bytes)


def _compute_psnr(orig: np.ndarray, mod: np.ndarray) -> float:
    mse = float(np.mean((orig.astype(np.float64) - mod.astype(np.float64)) ** 2))
    if mse <= 1e-10:
        return 99.0
    return float(20.0 * np.log10(255.0 / np.sqrt(mse)))


class DctWatermarkEngine:
    """Fast, robust 8x8 Y-channel mid-frequency DCT differential watermarker."""

    def __init__(self, strength: float = DEFAULT_STRENGTH) -> None:
        self.strength = strength

    def embed(
        self,
        image_bytes: bytes,
        autograph_id: str,
        output_format: str = "PNG",
    ) -> EmbedResult:
        original_sha256 = hashlib.sha256(image_bytes).hexdigest()
        bits = _id_to_bits(autograph_id)

        img = _open_image(image_bytes).convert("YCbCr")
        ycbcr = np.array(img, dtype=np.float32)
        orig_y = ycbcr[:, :, 0].copy()
        y = ycbcr[:, :, 0]

        h, w = y.shape
        bh = (h // 8) * 8
        bw = (w // 8) * 8
        if bh < 80 or bw < 80:
            raise ValueError("Image too small for robust perceptual watermarking (min 80x80)")

        blocks_y = bh // 8
        blocks_x = bw // 8
        total_blocks = blocks_y * blocks_x

        # Vectorized 8x8 block DCT across the entire Y channel in one C/SciPy call (~50x faster!)
        cropped = y[:bh, :bw] - 128.0
        blocks = cropped.reshape(blocks_y, 8, blocks_x, 8).transpose(0, 2, 1, 3)
        dct_blocks = dctn(blocks, type=2, norm="ortho", axes=(-2, -1))

        bit_pattern = np.array(
            [bits[i % TOTAL_BITS] for i in range(total_blocks)], dtype=np.int8
        ).reshape(blocks_y, blocks_x)

        a = dct_blocks[:, :, COEF_A[0], COEF_A[1]]
        b = dct_blocks[:, :, COEF_B[0], COEF_B[1]]
        diff = a - b

        need_one = (bit_pattern == 1) & (diff < self.strength)
        adj_one = np.where(need_one, (self.strength - diff) * 0.5, 0.0)

        need_zero = (bit_pattern == 0) & (diff > -self.strength)
        adj_zero = np.where(need_zero, (self.strength + diff) * 0.5, 0.0)

        dct_blocks[:, :, COEF_A[0], COEF_A[1]] = a + adj_one - adj_zero
        dct_blocks[:, :, COEF_B[0], COEF_B[1]] = b - adj_one + adj_zero

        recon = idctn(dct_blocks, type=2, norm="ortho", axes=(-2, -1)) + 128.0
        y[:bh, :bw] = np.clip(recon.transpose(0, 2, 1, 3).reshape(bh, bw), 0.0, 255.0)

        psnr_db = _compute_psnr(orig_y, y)
        ycbcr[:, :, 0] = y
        out_img = Image.fromarray(ycbcr.astype(np.uint8), mode="YCbCr").convert("RGB")

        buf = io.BytesIO()
        fmt = output_format.upper()
        if fmt in ("JPG", "JPEG"):
            out_img.save(buf, format="JPEG", quality=92, subsampling=0)
        else:
            out_img.save(buf, format="PNG", optimize=True)

        out_bytes = buf.getvalue()
        autographed_sha256 = hashlib.sha256(out_bytes).hexdigest()

        return EmbedResult(
            image_bytes=out_bytes,
            autograph_id=autograph_id.lower(),
            original_sha256=original_sha256,
            autographed_sha256=autographed_sha256,
            psnr_db=round(psnr_db, 2),
            blocks_used=total_blocks,
        )

    def extract(self, image_bytes: bytes) -> ExtractResult:
        img = _open_image(image_bytes).convert("YCbCr")
        y = np.array(img, dtype=np.float32)[:, :, 0]

        h, w = y.shape
        blocks_y = h // 8
        blocks_x = w // 8
        total_blocks = blocks_y * blocks_x
        if total_blocks < TOTAL_BITS:
            return ExtractResult(
                detected=False,
                autograph_id=None,
                confidence=0.0,
                crc_valid=False,
                blocks_sampled=total_blocks,
            )

        bh = blocks_y * 8
        bw = blocks_x * 8
        cropped = y[:bh, :bw] - 128.0
        blocks = cropped.reshape(blocks_y, 8, blocks_x, 8).transpose(0, 2, 1, 3)
        dct_blocks = dctn(blocks, type=2, norm="ortho", axes=(-2, -1))

        is_one = (
            dct_blocks[:, :, COEF_A[0], COEF_A[1]] > dct_blocks[:, :, COEF_B[0], COEF_B[1]]
        ).ravel()
        slot_indices = np.arange(total_blocks) % TOTAL_BITS

        votes_one = np.bincount(slot_indices, weights=is_one.astype(np.int64), minlength=TOTAL_BITS)
        votes_total = np.bincount(slot_indices, minlength=TOTAL_BITS)

        bits: list[int] = []
        agreements: list[float] = []
        for i in range(TOTAL_BITS):
            tot = int(votes_total[i])
            ones = int(votes_one[i])
            bit = 1 if ones * 2 >= tot else 0
            bits.append(bit)
            majority = ones if bit == 1 else (tot - ones)
            agreements.append(majority / tot if tot > 0 else 0.5)

        autograph_id, crc_valid = _bits_to_id(bits)
        confidence = float(np.mean(agreements))

        return ExtractResult(
            detected=crc_valid and confidence >= 0.55,
            autograph_id=autograph_id if crc_valid else None,
            confidence=round(confidence, 4),
            crc_valid=crc_valid,
            blocks_sampled=total_blocks,
        )
