import assert from "node:assert/strict";
import test from "node:test";
import {
  createReturnRequestSchema,
  getReturnProgressStage,
  getReturnStatusSummary,
  resolveReturnTarget,
  returnActionSchema,
  RETURN_PROGRESS_STEPS,
} from "./return-workflow.ts";

test("return request schema requires explanation and supports both Lost and Found items", () => {
  const tooShort = createReturnRequestSchema.safeParse({
    itemType: "FOUND",
    itemId: "item-1",
    message: "mine",
  });
  assert.equal(tooShort.success, false);

  const missingItem = createReturnRequestSchema.safeParse({
    message: "My notebook has a blue boat sticker on the back cover.",
  });
  assert.equal(missingItem.success, false);

  const foundParsed = createReturnRequestSchema.safeParse({
    foundItemId: "found-123",
    message: "My notebook has a blue boat sticker on the back cover.",
  });
  assert.equal(foundParsed.success, true);
  if (foundParsed.success) {
    assert.deepEqual(resolveReturnTarget(foundParsed.data), { type: "FOUND", id: "found-123" });
  }

  const lostParsed = createReturnRequestSchema.safeParse({
    itemType: "LOST",
    itemId: "lost-456",
    message: "I found this black wallet near the library entrance yesterday.",
  });
  assert.equal(lostParsed.success, true);
  if (lostParsed.success) {
    assert.deepEqual(resolveReturnTarget(lostParsed.data), { type: "LOST", id: "lost-456" });
  }
});

test("return workflow actions validate approve, collection details, handover, and receipt", () => {
  assert.equal(returnActionSchema.safeParse({ action: "approve" }).success, true);
  assert.equal(
    returnActionSchema.safeParse({
      action: "share_collection",
      collectionLocation: "Main Library desk",
      collectionInstructions: "Ask for security desk register.",
    }).success,
    true,
  );
  assert.equal(
    returnActionSchema.safeParse({ action: "share_collection", collectionLocation: "ab" }).success,
    false,
  );
  assert.equal(returnActionSchema.safeParse({ action: "confirm_handover" }).success, true);
  assert.equal(returnActionSchema.safeParse({ action: "confirm_receipt" }).success, true);
});

test("return progress stepper advances cleanly through all 5 stages", () => {
  assert.equal(RETURN_PROGRESS_STEPS.length, 5);
  assert.equal(getReturnProgressStage({ status: "PENDING" }), 1);
  assert.equal(getReturnProgressStage({ status: "APPROVED" }), 2);
  assert.equal(
    getReturnProgressStage({
      status: "APPROVED",
      collectionLocation: "Central Library desk",
    }),
    3,
  );
  assert.equal(
    getReturnProgressStage({
      status: "APPROVED",
      collectionLocation: "Central Library desk",
      handedOverAt: "2026-12-12T10:00:00.000Z",
    }),
    4,
  );
  assert.equal(
    getReturnProgressStage({
      status: "RECOVERED",
      handedOverAt: "2026-12-12T10:00:00.000Z",
      receivedAt: "2026-12-12T10:05:00.000Z",
    }),
    5,
  );

  assert.equal(
    getReturnStatusSummary({
      status: "APPROVED",
      handedOverAt: "2026-12-12T10:00:00.000Z",
      receivedAt: null,
    }),
    "Handed over · awaiting receipt",
  );
  assert.equal(getReturnStatusSummary({ status: "RECOVERED" }), "Return completed");
});
