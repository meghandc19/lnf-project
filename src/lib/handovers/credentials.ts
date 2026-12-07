import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

export const HANDOVER_CREDENTIAL_TTL_MS = 48 * 60 * 60 * 1000;
export const MAX_HANDOVER_CODE_ATTEMPTS = 5;
export const HANDOVER_QR_PREFIX = "revok-handover:";

function hmacKey(): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET must be configured to protect handover credentials.");
  }
  return createHash("sha256").update(`handover-credential:${secret}`).digest();
}

export function normalizeHandoverQrToken(input: string): string {
  const trimmed = input.trim();
  return trimmed.startsWith(HANDOVER_QR_PREFIX)
    ? trimmed.slice(HANDOVER_QR_PREFIX.length).trim()
    : trimmed;
}

export function generateHandoverCredentials() {
  const qrToken = randomBytes(24).toString("base64url");
  const backupCode = String(randomInt(0, 10_000)).padStart(4, "0");
  const expiresAt = new Date(Date.now() + HANDOVER_CREDENTIAL_TTL_MS);
  return {
    qrToken,
    qrPayload: `${HANDOVER_QR_PREFIX}${qrToken}`,
    backupCode,
    expiresAt,
  };
}

export function hashHandoverQrToken(qrToken: string): string {
  const normalized = normalizeHandoverQrToken(qrToken);
  if (!normalized || normalized.length < 16) {
    throw new Error("Invalid QR handover credential.");
  }
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

export function hashHandoverBackupCode(handoverId: string, backupCode: string): string {
  const trimmed = backupCode.trim();
  if (!/^\d{4}$/.test(trimmed)) {
    throw new Error("Backup handover code must be exactly 4 digits.");
  }
  return createHmac("sha256", hmacKey())
    .update(`${handoverId}:${trimmed}`, "utf8")
    .digest("hex");
}

function safeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

export function verifyHandoverQrToken(submittedQrToken: string, storedHash: string): boolean {
  const normalized = normalizeHandoverQrToken(submittedQrToken);
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(normalized)) return false;
  const candidateHash = createHash("sha256").update(normalized, "utf8").digest("hex");
  return safeHexEqual(candidateHash, storedHash);
}

export function verifyHandoverBackupCode(
  handoverId: string,
  submittedCode: string,
  storedHash: string,
): boolean {
  const trimmed = submittedCode.trim();
  if (!/^\d{4}$/.test(trimmed)) return false;
  const candidateHash = hashHandoverBackupCode(handoverId, trimmed);
  return safeHexEqual(candidateHash, storedHash);
}
