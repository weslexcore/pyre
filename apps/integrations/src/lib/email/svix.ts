import { createHmac, timingSafeEqual } from 'node:crypto';

// Svix signature verification for Resend webhooks (HMAC-SHA256, no svix
// dependency needed). Shared by /api/webhooks/resend (delivery events) and
// /api/webhooks/resend-inbound (email received at Pyre Agent's address),
// each with its own endpoint secret.
//
// Signed content is `${svix-id}.${svix-timestamp}.${rawBody}`; the secret is
// `whsec_<base64>`; the signature header holds space-separated `v1,<base64>`.

const TIMESTAMP_TOLERANCE_SECONDS = 5 * 60;

export function verifySvixSignature(
  rawBody: string,
  headers: Headers,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): boolean {
  const id = headers.get('svix-id');
  const timestamp = headers.get('svix-timestamp');
  const signatureHeader = headers.get('svix-signature');
  if (!id || !timestamp || !signatureHeader) return false;

  const ts = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > TIMESTAMP_TOLERANCE_SECONDS) return false;

  const secretBytes = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', secretBytes)
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest('base64');
  const expectedBuf = Buffer.from(expected);

  for (const part of signatureHeader.split(' ')) {
    const [version, signature] = part.split(',');
    if (version !== 'v1' || !signature) continue;
    const candidate = Buffer.from(signature);
    if (candidate.length === expectedBuf.length && timingSafeEqual(candidate, expectedBuf)) {
      return true;
    }
  }
  return false;
}
