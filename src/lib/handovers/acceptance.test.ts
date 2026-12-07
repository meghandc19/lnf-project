import assert from "node:assert/strict";
import test from "node:test";

process.env.BETTER_AUTH_SECRET ??= "test-secret-key-for-handover-acceptance-tests-only";
import {
  acceptHandoverReceipt,
  resolveHandoverCredential,
  type AcceptHandoverStore,
  type ResolveHandoverStore,
} from "./acceptance.ts";
import {
  generateHandoverCredentials,
  hashHandoverBackupCode,
  hashHandoverQrToken,
  MAX_HANDOVER_CODE_ATTEMPTS,
} from "./credentials.ts";

type MockState = {
  handover: {
    id: string;
    finderId: string;
    stewardId: string;
    status: "PENDING" | "ACCEPTED" | "DECLINED" | "CANCELLED";
    custodyLocationSnapshot: string | null;
    qrTokenHash: string | null;
    backupCodeHash: string | null;
    credentialsExpiresAt: Date | null;
    credentialsUsedAt: Date | null;
    codeAttempts: number;
    codeLockedAt: Date | null;
    respondedAt: Date | null;
    verifiedByCredential: boolean;
  };
  foundItem: {
    id: string;
    title: string;
    description: string;
    location: string;
    foundAt: Date;
    createdAt: Date;
    userId: string;
    custodianId: string | null;
    custodyStatus: string;
    custodyLocation: string | null;
    custodyReceivedAt: Date | null;
    status: string;
    deletedAt: Date | null;
    category: { name: string };
    images: Array<{ url: string }>;
  };
  finder: {
    name: string;
    username: string | null;
    phoneNumber: string | null;
  };
  notifications: Array<{ userId: string; foundItemId: string; itemTitle: string }>;
  auditLogs: Array<{ custodianId: string; handoverId: string; foundItemId: string; verifiedByCredential: boolean }>;
};

function createMockHarness(overrides?: { expiresAt?: Date; stewardId?: string }) {
  const handoverId = "handover_123";
  const creds = generateHandoverCredentials();
  const now = new Date("2026-12-07T10:00:00Z");

  const state: MockState = {
    handover: {
      id: handoverId,
      finderId: "finder_1",
      stewardId: overrides?.stewardId ?? "custodian_1",
      status: "PENDING",
      custodyLocationSnapshot: "Central Library Desk",
      qrTokenHash: hashHandoverQrToken(creds.qrToken),
      backupCodeHash: hashHandoverBackupCode(handoverId, creds.backupCode),
      credentialsExpiresAt: overrides?.expiresAt ?? new Date(now.getTime() + 60 * 60 * 1000),
      credentialsUsedAt: null,
      codeAttempts: 0,
      codeLockedAt: null,
      respondedAt: null,
      verifiedByCredential: false,
    },
    foundItem: {
      id: "item_1",
      title: "Black Wallet",
      description: "Leather wallet near reading hall",
      location: "Central Library",
      foundAt: new Date("2026-12-07T08:00:00Z"),
      createdAt: new Date("2026-12-07T08:15:00Z"),
      userId: "finder_1",
      custodianId: null,
      custodyStatus: "HANDOVER_PENDING",
      custodyLocation: null,
      custodyReceivedAt: null,
      status: "ACTIVE",
      deletedAt: null,
      category: { name: "Wallets" },
      images: [{ url: "/uploads/wallet.jpg" }],
    },
    finder: {
      name: "Aarav Sharma",
      username: "aarav",
      phoneNumber: "+919876543210",
    },
    notifications: [],
    auditLogs: [],
  };

  const resolveStore: ResolveHandoverStore = {
    async findByQrHashForSteward(qrTokenHash, stewardId) {
      if (state.handover.qrTokenHash !== qrTokenHash || state.handover.stewardId !== stewardId) {
        return null;
      }
      return {
        ...state.handover,
        foundItem: state.foundItem,
        finder: state.finder,
      };
    },
    async findByIdForSteward(id, stewardId) {
      if (state.handover.id !== id || state.handover.stewardId !== stewardId) {
        return null;
      }
      return {
        ...state.handover,
        foundItem: state.foundItem,
        finder: state.finder,
      };
    },
    async recordFailedCodeAttempt(_id, nextAttempts, lockedAt) {
      state.handover.codeAttempts = nextAttempts;
      state.handover.codeLockedAt = lockedAt;
    },
  };

  const acceptStore: AcceptHandoverStore = {
    async findPendingForSteward(id, stewardId) {
      if (state.handover.id !== id || state.handover.stewardId !== stewardId || state.handover.status !== "PENDING") {
        return null;
      }
      return {
        ...state.handover,
        foundItem: {
          id: state.foundItem.id,
          title: state.foundItem.title,
          userId: state.foundItem.userId,
          custodianId: state.foundItem.custodianId,
          status: state.foundItem.status,
        },
      };
    },
    async recordFailedCodeAttempt(_id, nextAttempts, lockedAt) {
      state.handover.codeAttempts = nextAttempts;
      state.handover.codeLockedAt = lockedAt;
    },
    async transferItemCustody({ foundItemId, custodianId, custodyLocation, receivedAt }) {
      if (
        state.foundItem.id !== foundItemId ||
        state.foundItem.custodianId !== null ||
        state.foundItem.custodyStatus !== "HANDOVER_PENDING"
      ) {
        return false;
      }
      state.foundItem.custodianId = custodianId;
      state.foundItem.custodyStatus = "WITH_STEWARD";
      state.foundItem.custodyLocation = custodyLocation;
      state.foundItem.custodyReceivedAt = receivedAt;
      return true;
    },
    async consumeHandoverRequest({ handoverId: id, respondedAt, usedCredential }) {
      if (state.handover.id !== id || state.handover.status !== "PENDING" || state.handover.credentialsUsedAt !== null) {
        return false;
      }
      state.handover.status = "ACCEPTED";
      state.handover.respondedAt = respondedAt;
      state.handover.credentialsUsedAt = respondedAt;
      state.handover.verifiedByCredential = usedCredential;
      return true;
    },
    async notifyFinder(notification) {
      state.notifications.push({
        userId: notification.finderId,
        foundItemId: notification.foundItemId,
        itemTitle: notification.itemTitle,
      });
    },
    async logConfirmation(log) {
      state.auditLogs.push(log);
    },
  };

  return { state, creds, now, resolveStore, acceptStore };
}

test("valid QR verification shows details without transferring custody, and confirmation transfers custody & notifies finder", async () => {
  const { state, creds, now, resolveStore, acceptStore } = createMockHarness();

  const resolved = await resolveHandoverCredential(resolveStore, {
    custodianId: "custodian_1",
    qrToken: creds.qrToken,
    now,
  });
  assert.equal(resolved.ok, true);
  if (resolved.ok) {
    assert.equal(resolved.handover.foundItem.title, "Black Wallet");
    assert.equal(resolved.handover.finder.phoneNumber, "+919876543210");
    assert.equal(resolved.handover.custodyLocation, "Central Library Desk");
  }
  assert.equal(state.foundItem.custodianId, null, "verify step must not transfer custody");
  assert.equal(state.foundItem.custodyStatus, "HANDOVER_PENDING");

  const outcome = await acceptHandoverReceipt(acceptStore, {
    handoverId: state.handover.id,
    custodianId: "custodian_1",
    qrToken: creds.qrToken,
    now,
  });
  assert.equal(outcome, "accepted");
  assert.equal(state.handover.status, "ACCEPTED");
  assert.equal(state.handover.verifiedByCredential, true);
  assert.equal(state.foundItem.custodianId, "custodian_1");
  assert.equal(state.foundItem.custodyStatus, "WITH_STEWARD");
  assert.equal(state.foundItem.userId, "finder_1", "original finder userId must be preserved");
  assert.equal(state.notifications.length, 1);
  assert.equal(state.notifications[0].userId, "finder_1");
  assert.equal(state.auditLogs.length, 1);
});

test("valid 4-digit backup code verification and acceptance transfers custody", async () => {
  const { state, creds, now, resolveStore, acceptStore } = createMockHarness();

  const resolved = await resolveHandoverCredential(resolveStore, {
    custodianId: "custodian_1",
    handoverId: state.handover.id,
    backupCode: creds.backupCode,
    now,
  });
  assert.equal(resolved.ok, true);

  const outcome = await acceptHandoverReceipt(acceptStore, {
    handoverId: state.handover.id,
    custodianId: "custodian_1",
    backupCode: creds.backupCode,
    now,
  });
  assert.equal(outcome, "accepted");
  assert.equal(state.foundItem.custodianId, "custodian_1");
  assert.equal(state.foundItem.custodyStatus, "WITH_STEWARD");
  assert.equal(state.notifications.length, 1);
});

test("wrong custodian cannot verify or accept handover", async () => {
  const { state, creds, now, resolveStore, acceptStore } = createMockHarness();

  const resolvedQr = await resolveHandoverCredential(resolveStore, {
    custodianId: "other_custodian",
    qrToken: creds.qrToken,
    now,
  });
  assert.equal(resolvedQr.ok, false);
  if (!resolvedQr.ok) assert.equal(resolvedQr.status, 404);

  const outcome = await acceptHandoverReceipt(acceptStore, {
    handoverId: state.handover.id,
    custodianId: "other_custodian",
    qrToken: creds.qrToken,
    now,
  });
  assert.equal(outcome, "missing");
  assert.equal(state.foundItem.custodianId, null);
});

test("expired credentials are rejected", async () => {
  const expiredAt = new Date("2026-12-07T09:59:00Z");
  const { state, creds, now, resolveStore, acceptStore } = createMockHarness({ expiresAt: expiredAt });

  const resolved = await resolveHandoverCredential(resolveStore, {
    custodianId: "custodian_1",
    qrToken: creds.qrToken,
    now,
  });
  assert.equal(resolved.ok, false);
  if (!resolved.ok) assert.equal(resolved.status, 400);

  const outcome = await acceptHandoverReceipt(acceptStore, {
    handoverId: state.handover.id,
    custodianId: "custodian_1",
    backupCode: creds.backupCode,
    now,
  });
  assert.equal(outcome, "expired");
  assert.equal(state.foundItem.custodianId, null);
});

test("reused credentials and double acceptance are rejected", async () => {
  const { state, creds, now, resolveStore, acceptStore } = createMockHarness();

  const first = await acceptHandoverReceipt(acceptStore, {
    handoverId: state.handover.id,
    custodianId: "custodian_1",
    qrToken: creds.qrToken,
    now,
  });
  assert.equal(first, "accepted");

  const secondAccept = await acceptHandoverReceipt(acceptStore, {
    handoverId: state.handover.id,
    custodianId: "custodian_1",
    qrToken: creds.qrToken,
    now,
  });
  assert.equal(secondAccept, "missing");

  const resolvedAfterUse = await resolveHandoverCredential(resolveStore, {
    custodianId: "custodian_1",
    qrToken: creds.qrToken,
    now,
  });
  assert.equal(resolvedAfterUse.ok, false);

  // Even if status were somehow still PENDING while credentialsUsedAt was set, reuse is blocked
  state.handover.status = "PENDING";
  const reuseBlocked = await acceptHandoverReceipt(acceptStore, {
    handoverId: state.handover.id,
    custodianId: "custodian_1",
    qrToken: creds.qrToken,
    now,
  });
  assert.equal(reuseBlocked, "already_used");
});

test("excessive 4-digit code attempts lock the handover request", async () => {
  const { state, creds, now, resolveStore, acceptStore } = createMockHarness();
  const wrongCode = creds.backupCode === "0000" ? "9999" : "0000";

  for (let attempt = 1; attempt < MAX_HANDOVER_CODE_ATTEMPTS; attempt += 1) {
    const res = await resolveHandoverCredential(resolveStore, {
      custodianId: "custodian_1",
      handoverId: state.handover.id,
      backupCode: wrongCode,
      now,
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 400);
  }

  const lockingAttempt = await resolveHandoverCredential(resolveStore, {
    custodianId: "custodian_1",
    handoverId: state.handover.id,
    backupCode: wrongCode,
    now,
  });
  assert.equal(lockingAttempt.ok, false);
  if (!lockingAttempt.ok) assert.equal(lockingAttempt.status, 429);
  assert.equal(state.handover.codeAttempts, MAX_HANDOVER_CODE_ATTEMPTS);

  // Even the valid code is now rejected while locked
  const afterLock = await acceptHandoverReceipt(acceptStore, {
    handoverId: state.handover.id,
    custodianId: "custodian_1",
    backupCode: creds.backupCode,
    now,
  });
  assert.equal(afterLock, "locked");
  assert.equal(state.foundItem.custodianId, null);
});
