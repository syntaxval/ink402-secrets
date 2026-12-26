"""FastAPI sidecar for ink402 Two-Layer Autograph stamping & forensic extraction."""

from __future__ import annotations

import base64
import secrets

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from watermark import DctWatermarkEngine

app = FastAPI(title="ink402-autograph", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

engine = DctWatermarkEngine()

MAX_UPLOAD_BYTES = 10 * 1024 * 1024


async def read_image(file: UploadFile) -> bytes:
    raw = await file.read(MAX_UPLOAD_BYTES + 1)
    if not raw:
        raise HTTPException(status_code=400, detail="Empty file upload")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Image is too large")
    return raw


class EmbedJsonResponse(BaseModel):
    autographId: str
    originalSha256: str
    autographedSha256: str
    psnrDb: float
    blocksUsed: int
    mimeType: str
    imageBase64: str


class ExtractResponse(BaseModel):
    detected: bool
    autographId: str | None
    confidence: float
    crcValid: bool
    blocksSampled: int


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "ink402-autograph", "engine": "dct-ycbcr-64bit-crc16"}


@app.post("/autograph/image", response_model=EmbedJsonResponse)
async def autograph_image(
    file: UploadFile = File(...),
    autograph_id: str | None = Form(default=None),
    output_format: str = Form(default="PNG"),
) -> EmbedJsonResponse:
    raw = await read_image(file)

    aid = (autograph_id or secrets.token_hex(8)).strip().lower()
    try:
        res = engine.embed(raw, aid, output_format=output_format)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    mime = "image/jpeg" if output_format.upper() in ("JPG", "JPEG") else "image/png"
    return EmbedJsonResponse(
        autographId=res.autograph_id,
        originalSha256=res.original_sha256,
        autographedSha256=res.autographed_sha256,
        psnrDb=res.psnr_db,
        blocksUsed=res.blocks_used,
        mimeType=mime,
        imageBase64=base64.b64encode(res.image_bytes).decode("ascii"),
    )


@app.post("/verify/image", response_model=ExtractResponse)
async def verify_image(file: UploadFile = File(...)) -> ExtractResponse:
    raw = await read_image(file)

    try:
        res = engine.extract(raw)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Could not decode image: {exc}") from exc

    return ExtractResponse(
        detected=res.detected,
        autographId=res.autograph_id,
        confidence=res.confidence,
        crcValid=res.crc_valid,
        blocksSampled=res.blocks_sampled,
    )
