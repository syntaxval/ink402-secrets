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
