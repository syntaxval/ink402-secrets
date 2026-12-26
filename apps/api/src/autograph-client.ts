const AUTOGRAPH_URL = process.env.AUTOGRAPH_URL ?? "http://127.0.0.1:4121";

export interface ImageStampResponse {
  autographId: string;
  originalSha256: string;
  autographedSha256: string;
  psnrDb: number;
  blocksUsed: number;
  mimeType: string;
  imageBase64: string;
}

export interface ImageVerifyResponse {
  detected: boolean;
  autographId: string | null;
  confidence: number;
  crcValid: boolean;
  blocksSampled: number;
}

export async function stampImageWithSidecar(
  imageBytes: Uint8Array,
  autographId: string,
): Promise<ImageStampResponse> {
  const form = new FormData();
  const copy = new Uint8Array(imageBytes.byteLength);
  copy.set(imageBytes);
  form.append("file", new Blob([copy], { type: "image/png" }), "master.png");
  form.append("autograph_id", autographId);
  form.append("output_format", "PNG");

  const res = await fetch(`${AUTOGRAPH_URL}/autograph/image`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Autograph sidecar failed (${res.status}): ${text}`);
  }
  return (await res.json()) as ImageStampResponse;
}

export interface ImagePreviewResponse {
  previewDataUri: string;
  width: number;
  height: number;
}

export async function generateImagePreviewWithSidecar(
  imageBytes: Uint8Array,
  filename: string,
  priceUsdc: string,
): Promise<ImagePreviewResponse> {
  const form = new FormData();
  const copy = new Uint8Array(imageBytes.byteLength);
  copy.set(imageBytes);
  form.append("file", new Blob([copy]), filename || "upload.png");
  form.append("price_usdc", priceUsdc);

  const res = await fetch(`${AUTOGRAPH_URL}/preview/image`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Preview generator failed (${res.status}): ${text}`);
  }
  return (await res.json()) as ImagePreviewResponse;
}

export async function verifyImageWithSidecar(
  imageBytes: Uint8Array,
  filename: string,
): Promise<ImageVerifyResponse> {
  const form = new FormData();
  const copy = new Uint8Array(imageBytes.byteLength);
  copy.set(imageBytes);
  form.append("file", new Blob([copy]), filename || "upload.png");

  const res = await fetch(`${AUTOGRAPH_URL}/verify/image`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Autograph verify failed (${res.status}): ${text}`);
  }
  return (await res.json()) as ImageVerifyResponse;
}

export interface AudioStampResponse {
  autographId: string;
  originalSha256: string;
  autographedSha256: string;
  snrDb: number;
  framesUsed: number;
  durationSec: number;
  mimeType: string;
  audioBase64: string;
}

export interface AudioVerifyResponse {
  detected: boolean;
  autographId: string | null;
  confidence: number;
  crcValid: boolean;
  framesSampled: number;
}

export interface VideoIngestResponse {
  slug: string;
  segments: number;
  width: number;
  height: number;
  durationSec: number;
  originalSha256: string;
  previewDataUri: string;
}

export interface VideoStitchResponse {
  autographId: string;
  autographedSha256: string;
  stitchMs: number;
  variantSequence: string;
  mimeType: string;
  videoBase64: string;
}

export interface VideoVerifyResponse {
  detected: boolean;
  autographId: string | null;
  confidence: number;
  segmentsSampled: number;
  variantSequence: string;
}

export async function stampAudioWithSidecar(
  audioBytes: Uint8Array,
  filename: string,
  autographId: string,
): Promise<AudioStampResponse> {
  const form = new FormData();
  const copy = new Uint8Array(audioBytes.byteLength);
  copy.set(audioBytes);
  form.append("file", new Blob([copy]), filename || "master.wav");
  form.append("autograph_id", autographId);

  const res = await fetch(`${AUTOGRAPH_URL}/autograph/audio`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`Audio autograph failed (${res.status}): ${await res.text()}`);
  }
  return (await res.json()) as AudioStampResponse;
}

export async function verifyAudioWithSidecar(
  audioBytes: Uint8Array,
  filename: string,
): Promise<AudioVerifyResponse> {
  const form = new FormData();
  const copy = new Uint8Array(audioBytes.byteLength);
  copy.set(audioBytes);
  form.append("file", new Blob([copy]), filename || "leaked.wav");

  const res = await fetch(`${AUTOGRAPH_URL}/verify/audio`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`Audio verify failed (${res.status}): ${await res.text()}`);
  }
  return (await res.json()) as AudioVerifyResponse;
}

export async function ingestVideoAbWithSidecar(
  videoBytes: Uint8Array,
  filename: string,
  slug: string,
  priceUsdc: string,
): Promise<VideoIngestResponse> {
  const form = new FormData();
  const copy = new Uint8Array(videoBytes.byteLength);
  copy.set(videoBytes);
  form.append("file", new Blob([copy]), filename || "master.mp4");
  form.append("slug", slug);
  form.append("price_usdc", priceUsdc);

  const res = await fetch(`${AUTOGRAPH_URL}/video/ingest`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    throw new Error(`Video A/B ingest failed (${res.status}): ${await res.text()}`);
  }
  return (await res.json()) as VideoIngestResponse;
}

export async function stitchVideoAbWithSidecar(
  slug: string,
  autographId: string,
): Promise<VideoStitchResponse> {
  const form = new FormData();
  form.append("slug", slug);
  form.append("autograph_id", autographId);

  const res = await fetch(`${AUTOGRAPH_URL}/autograph/video`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`Video A/B stitch failed (${res.status}): ${await res.text()}`);
  }
  return (await res.json()) as VideoStitchResponse;
}

export async function verifyVideoAbWithSidecar(
  videoBytes: Uint8Array,
  filename: string,
): Promise<VideoVerifyResponse> {
  const form = new FormData();
  const copy = new Uint8Array(videoBytes.byteLength);
  copy.set(videoBytes);
  form.append("file", new Blob([copy]), filename || "leaked.mp4");

  const res = await fetch(`${AUTOGRAPH_URL}/verify/video`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    throw new Error(`Video verify failed (${res.status}): ${await res.text()}`);
  }
  return (await res.json()) as VideoVerifyResponse;
}
