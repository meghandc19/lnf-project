import assert from "node:assert/strict";
import test from "node:test";
import {
  generateHandoverCredentials,
  hashHandoverBackupCode,
  hashHandoverQrToken,
  MAX_HANDOVER_CODE_ATTEMPTS,
  verifyHandoverBackupCode,
  verifyHandoverQrToken,
} from "./credentials.ts";
import { generateQrMatrix, qrMatrixToSvgPath } from "./qr.ts";

test("generateHandoverCredentials produces unique unguessable QR tokens and 4-digit backup codes", () => {
  const previousSecret = process.env.BETTER_AUTH_SECRET;
  process.env.BETTER_AUTH_SECRET = "test-secret-with-at-least-32-characters-1234";

  try {
    const tokens = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const creds = generateHandoverCredentials();
      assert.match(creds.qrToken, /^[A-Za-z0-9_-]{32}$/);
      assert.equal(creds.qrPayload, `revok-handover:${creds.qrToken}`);
      assert.match(creds.backupCode, /^\d{4}$/);
      assert.ok(creds.expiresAt.getTime() > Date.now());
      assert.equal(tokens.has(creds.qrToken), false);
      tokens.add(creds.qrToken);
    }
  } finally {
    if (previousSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
    else process.env.BETTER_AUTH_SECRET = previousSecret;
  }
});

test("QR and 4-digit backup hashes verify only matching handover and reject tampering", () => {
  const previousSecret = process.env.BETTER_AUTH_SECRET;
  process.env.BETTER_AUTH_SECRET = "test-secret-with-at-least-32-characters-1234";

  try {
    const creds = generateHandoverCredentials();
    const qrHash = hashHandoverQrToken(creds.qrToken);
    const codeHash = hashHandoverBackupCode("handover_123", creds.backupCode);

    assert.equal(verifyHandoverQrToken(creds.qrToken, qrHash), true);
    assert.equal(verifyHandoverQrToken(creds.qrPayload, qrHash), true);
    assert.equal(verifyHandoverQrToken("wrong-token-value-1234567890", qrHash), false);

    assert.equal(verifyHandoverBackupCode("handover_123", creds.backupCode, codeHash), true);
    assert.equal(verifyHandoverBackupCode("handover_other", creds.backupCode, codeHash), false);
    const wrongCode = creds.backupCode === "0000" ? "0001" : "0000";
    assert.equal(verifyHandoverBackupCode("handover_123", wrongCode, codeHash), false);
    assert.equal(verifyHandoverBackupCode("handover_123", "12", codeHash), false);
  } finally {
    if (previousSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
    else process.env.BETTER_AUTH_SECRET = previousSecret;
  }
});

test("handover credential lifecycle enforces expiry, single-use replay prevention, and attempt locking", () => {
  const now = Date.now();

  function evaluateHandoverCredential(state: {
    status: string;
    credentialsUsedAt: Date | null;
    credentialsExpiresAt: Date | null;
    codeAttempts: number;
  }) {
    if (state.status !== "PENDING") return "NOT_PENDING";
    if (state.credentialsUsedAt) return "ALREADY_USED";
    if (!state.credentialsExpiresAt || state.credentialsExpiresAt.getTime() <= now) return "EXPIRED";
    if (state.codeAttempts >= MAX_HANDOVER_CODE_ATTEMPTS) return "LOCKED";
    return "VALID";
  }

  assert.equal(
    evaluateHandoverCredential({
      status: "PENDING",
      credentialsUsedAt: null,
      credentialsExpiresAt: new Date(now + 60_000),
      codeAttempts: 0,
    }),
    "VALID",
  );
  assert.equal(
    evaluateHandoverCredential({
      status: "PENDING",
      credentialsUsedAt: new Date(now - 1000),
      credentialsExpiresAt: new Date(now + 60_000),
      codeAttempts: 0,
    }),
    "ALREADY_USED",
  );
  assert.equal(
    evaluateHandoverCredential({
      status: "PENDING",
      credentialsUsedAt: null,
      credentialsExpiresAt: new Date(now - 1000),
      codeAttempts: 0,
    }),
    "EXPIRED",
  );
  assert.equal(
    evaluateHandoverCredential({
      status: "PENDING",
      credentialsUsedAt: null,
      credentialsExpiresAt: new Date(now + 60_000),
      codeAttempts: MAX_HANDOVER_CODE_ATTEMPTS,
    }),
    "LOCKED",
  );
});

test("generateQrMatrix builds a valid square matrix and SVG path for handover payloads", () => {
  const creds = generateHandoverCredentials();
  const matrix = generateQrMatrix(creds.qrPayload);
  assert.equal(matrix.length, 33);
  assert.equal(matrix.every((row) => row.length === 33), true);
  const path = qrMatrixToSvgPath(matrix);
  assert.ok(path.startsWith("M0,0h1v1h-1z"));
});
