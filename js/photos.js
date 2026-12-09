// Photo helpers: compress images in the browser (canvas) so they fit in a
// Firestore document (1 MiB limit), and hash the ORIGINAL file bytes for
// ID-photo lookup (the hash must match the bytes the user sends later).

// Compress an image File to a JPEG data URL (max dimension + quality).
// Returns { dataUrl, width, height } or null if the file is not an image.
export async function compressImage(file, maxDim = 900, quality = 0.72) {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return null;
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  return { dataUrl, width: w, height: h };
}

// SHA-256 hex of a File/Blob's original bytes (WebCrypto).
export async function sha256HexOfFile(file) {
  const buf = await file.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Firestore document limit is 1 MiB — keep photos well below it.
export function dataUrlTooBig(dataUrl, maxBytes = 700 * 1024) {
  return dataUrl && dataUrl.length > maxBytes;
}
