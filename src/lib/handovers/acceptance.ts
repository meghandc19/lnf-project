import {
  hashHandoverQrToken,
  MAX_HANDOVER_CODE_ATTEMPTS,
  verifyHandoverBackupCode,
  verifyHandoverQrToken,
} from "./credentials.ts";

export type HandoverResolveDetails = {
  id: string;
  custodyLocation: string | null;
  expiresAt: Date;
  foundItem: {
    id: string;
    title: string;
    description: string;
    location: string;
    foundAt: Date;
    createdAt: Date;
    category: { name: string };
    images: Array<{ url: string }>;
  };
  finder: {
    name: string;
    username: string | null;
    phoneNumber: string | null;
  };
};

export type HandoverResolveRecord = {
  id: string;
  stewardId: string;
  status: string;
  custodyLocationSnapshot: string | null;
  backupCodeHash: string | null;
  credentialsExpiresAt: Date | null;
  credentialsUsedAt: Date | null;
  codeAttempts: number;
  foundItem: HandoverResolveDetails["foundItem"];
  finder: HandoverResolveDetails["finder"];
};

export type ResolveHandoverStore = {
  findByQrHashForSteward(qrTokenHash: string, stewardId: string): Promise<HandoverResolveRecord | null>;
  findByIdForSteward(handoverId: string, stewardId: string): Promise<HandoverResolveRecord | null>;
  recordFailedCodeAttempt(handoverId: string, nextAttempts: number, lockedAt: Date | null): Promise<void>;
};

export type ResolveHandoverResult =
  | { ok: true; handover: HandoverResolveDetails }
  | { ok: false; status: number; message: string };

export async function resolveHandoverCredential(
  store: ResolveHandoverStore,
  input:
    | { custodianId: string; qrToken: string; now?: Date }
    | { custodianId: string; handoverId: string; backupCode: string; now?: Date },
): Promise<ResolveHandoverResult> {
  const now = input.now ?? new Date();

  if ("qrToken" in input) {
    let tokenHash: string;
    try {
      tokenHash = hashHandoverQrToken(input.qrToken);
    } catch {
      return { ok: false, status: 400, message: "Invalid QR handover credential." };
    }

    const handover = await store.findByQrHashForSteward(tokenHash, input.custodianId);
    if (!handover || handover.status !== "PENDING") {
      return {
        ok: false,
        status: 404,
        message: "No matching pending handover request was found for this QR code.",
      };
    }
    if (handover.credentialsUsedAt) {
      return { ok: false, status: 409, message: "This handover QR credential has already been used." };
    }
    if (!handover.credentialsExpiresAt || handover.credentialsExpiresAt <= now) {
      return { ok: false, status: 400, message: "This handover QR credential has expired." };
    }

    return {
      ok: true,
      handover: {
        id: handover.id,
        custodyLocation: handover.custodyLocationSnapshot,
        expiresAt: handover.credentialsExpiresAt,
        foundItem: handover.foundItem,
        finder: handover.finder,
      },
    };
  }

  const handover = await store.findByIdForSteward(input.handoverId, input.custodianId);
  if (!handover || handover.status !== "PENDING") {
    return { ok: false, status: 404, message: "Pending handover request not found." };
  }
  if (handover.credentialsUsedAt) {
    return { ok: false, status: 409, message: "This handover credential has already been used." };
  }
  if (!handover.credentialsExpiresAt || handover.credentialsExpiresAt <= now) {
    return { ok: false, status: 400, message: "This handover code has expired." };
  }
  if (handover.codeAttempts >= MAX_HANDOVER_CODE_ATTEMPTS) {
    return {
      ok: false,
      status: 429,
      message: "Too many incorrect handover code attempts. Ask the finder to send a new request.",
    };
  }

  if (!handover.backupCodeHash || !verifyHandoverBackupCode(handover.id, input.backupCode, handover.backupCodeHash)) {
    const nextAttempts = handover.codeAttempts + 1;
    const locked = nextAttempts >= MAX_HANDOVER_CODE_ATTEMPTS;
    await store.recordFailedCodeAttempt(handover.id, nextAttempts, locked ? now : null);
    return {
      ok: false,
      status: locked ? 429 : 400,
      message: locked
        ? "Too many incorrect handover code attempts. This handover request is now locked."
        : "Incorrect 4-digit handover code.",
    };
  }

  return {
    ok: true,
    handover: {
      id: handover.id,
      custodyLocation: handover.custodyLocationSnapshot,
      expiresAt: handover.credentialsExpiresAt,
      foundItem: handover.foundItem,
      finder: handover.finder,
    },
  };
}

export type HandoverAcceptRecord = {
  id: string;
  finderId: string;
  stewardId: string;
  status: string;
  custodyLocationSnapshot: string | null;
  qrTokenHash: string | null;
  backupCodeHash: string | null;
  credentialsExpiresAt: Date | null;
  credentialsUsedAt: Date | null;
  codeAttempts: number;
  foundItem: {
    id: string;
    title: string;
    userId: string;
    custodianId: string | null;
    status: string;
  };
};

export type AcceptHandoverStore = {
  findPendingForSteward(handoverId: string, stewardId: string): Promise<HandoverAcceptRecord | null>;
  recordFailedCodeAttempt(handoverId: string, nextAttempts: number, lockedAt: Date | null): Promise<void>;
  transferItemCustody(input: {
    foundItemId: string;
    custodianId: string;
    custodyLocation: string | null;
    receivedAt: Date;
  }): Promise<boolean>;
  consumeHandoverRequest(input: {
    handoverId: string;
    respondedAt: Date;
    usedCredential: boolean;
  }): Promise<boolean>;
  notifyFinder(input: {
    finderId: string;
    foundItemId: string;
    itemTitle: string;
  }): Promise<void>;
  logConfirmation(input: {
    custodianId: string;
    handoverId: string;
    foundItemId: string;
    custodyLocation: string | null;
    verifiedByCredential: boolean;
  }): Promise<void>;
};

export type AcceptHandoverOutcome =
  | "missing"
  | "credential_required"
  | "already_used"
  | "expired"
  | "locked"
  | "invalid_credential"
  | "conflict"
  | "accepted";

export async function acceptHandoverReceipt(
  store: AcceptHandoverStore,
  input: {
    handoverId: string;
    custodianId: string;
    custodianLocation?: string | null;
    qrToken?: string;
    backupCode?: string;
    now?: Date;
  },
): Promise<AcceptHandoverOutcome> {
  const now = input.now ?? new Date();
  const handover = await store.findPendingForSteward(input.handoverId, input.custodianId);
  if (!handover) return "missing";

  const hasCredentials = Boolean(handover.qrTokenHash || handover.backupCodeHash);
  let usedCredential = false;

  if (hasCredentials) {
    if (!input.qrToken && !input.backupCode) {
      return "credential_required";
    }
    if (handover.credentialsUsedAt) {
      return "already_used";
    }
    if (!handover.credentialsExpiresAt || handover.credentialsExpiresAt <= now) {
      return "expired";
    }
    if (handover.codeAttempts >= MAX_HANDOVER_CODE_ATTEMPTS) {
      return "locked";
    }

    if (input.qrToken) {
      if (!handover.qrTokenHash || !verifyHandoverQrToken(input.qrToken, handover.qrTokenHash)) {
        return "invalid_credential";
      }
      usedCredential = true;
    } else if (input.backupCode) {
      if (!handover.backupCodeHash || !verifyHandoverBackupCode(handover.id, input.backupCode, handover.backupCodeHash)) {
        const nextAttempts = handover.codeAttempts + 1;
        await store.recordFailedCodeAttempt(
          handover.id,
          nextAttempts,
          nextAttempts >= MAX_HANDOVER_CODE_ATTEMPTS ? now : null,
        );
        return nextAttempts >= MAX_HANDOVER_CODE_ATTEMPTS ? "locked" : "invalid_credential";
      }
      usedCredential = true;
    }
  }

  const custodyLocation = handover.custodyLocationSnapshot ?? input.custodianLocation ?? null;
  const transferred = await store.transferItemCustody({
    foundItemId: handover.foundItem.id,
    custodianId: input.custodianId,
    custodyLocation,
    receivedAt: now,
  });
  if (!transferred) return "conflict";

  const consumed = await store.consumeHandoverRequest({
    handoverId: handover.id,
    respondedAt: now,
    usedCredential,
  });
  if (!consumed) return "already_used";

  await store.notifyFinder({
    finderId: handover.finderId,
    foundItemId: handover.foundItem.id,
    itemTitle: handover.foundItem.title,
  });

  await store.logConfirmation({
    custodianId: input.custodianId,
    handoverId: handover.id,
    foundItemId: handover.foundItem.id,
    custodyLocation,
    verifiedByCredential: usedCredential,
  });

  return "accepted";
}
