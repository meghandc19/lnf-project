import assert from "node:assert/strict";
import test from "node:test";
import {
  isSupportedReportImageFile,
  MAX_FOUND_PHOTOS,
  MAX_LOST_IMAGE_BYTES,
  MAX_LOST_PHOTOS,
  planReportPhotoAdditions,
  removeReportPhotoById,
} from "./lost-photo-helpers.ts";

test("lost and found reports cap uploads cleanly at 2 photos", () => {
  assert.equal(MAX_LOST_PHOTOS, 2);
  assert.equal(MAX_FOUND_PHOTOS, 2);

  const validJpg = { name: "bag.jpg", type: "image/jpeg", size: 500_000 };
  const validPng = { name: "tag.png", type: "image/png", size: 700_000 };
  const validWebp = { name: "case.webp", type: "image/webp", size: 600_000 };

  // Selecting 1 photo
  const one = planReportPhotoAdditions(0, [validJpg], "LOST");
  assert.equal(one.accepted.length, 1);
  assert.equal(one.warning, "");

  // Selecting 3 photos at once caps to 2 and surfaces warning
  const three = planReportPhotoAdditions(0, [validJpg, validPng, validWebp], "LOST");
  assert.equal(three.accepted.length, 2);
  assert.equal(three.warning, "You can upload up to 2 photos for a lost report.");

  // Selecting a 3rd photo when 2 already exist returns 0 accepted + warning
  const extra = planReportPhotoAdditions(2, [validWebp], "LOST");
  assert.equal(extra.accepted.length, 0);
  assert.equal(extra.warning, "You can upload up to 2 photos for a lost report.");

  // Found reports also cap at 2 photos consistently
  const foundThree = planReportPhotoAdditions(0, [validJpg, validPng, validWebp], "FOUND");
  assert.equal(foundThree.accepted.length, 2);
  assert.equal(foundThree.warning, "You can upload up to 2 photos for a found report.");

  const foundExtra = planReportPhotoAdditions(2, [validWebp], "FOUND");
  assert.equal(foundExtra.accepted.length, 0);
  assert.equal(foundExtra.warning, "You can upload up to 2 photos for a found report.");
});

test("lost photo validator enforces 3 MB limit and accepted formats", () => {
  assert.equal(isSupportedReportImageFile({ name: "empty.jpg", type: "image/jpeg", size: 0 }, "LOST"), false);
  assert.equal(
    isSupportedReportImageFile({ name: "huge.jpg", type: "image/jpeg", size: MAX_LOST_IMAGE_BYTES + 1 }, "LOST"),
    false,
  );
  assert.equal(
    isSupportedReportImageFile({ name: "exact.jpg", type: "image/jpeg", size: MAX_LOST_IMAGE_BYTES }, "LOST"),
    true,
  );
  assert.equal(
    isSupportedReportImageFile({ name: "doc.pdf", type: "application/pdf", size: 20_000 }, "LOST"),
    false,
  );
  assert.equal(
    isSupportedReportImageFile({ name: "photo.heic", type: "", size: 120_000 }, "LOST"),
    true,
  );
  assert.equal(
    isSupportedReportImageFile({ name: "found.jpg", type: "image/jpeg", size: 3_500_000 }, "FOUND"),
    true,
  );
  assert.equal(
    isSupportedReportImageFile({ name: "found-too-big.jpg", type: "image/jpeg", size: 4 * 1024 * 1024 }, "FOUND"),
    false,
  );

  const mixed = planReportPhotoAdditions(
    0,
    [
      { name: "ok.jpg", type: "image/jpeg", size: 400_000 },
      { name: "bad.pdf", type: "application/pdf", size: 100_000 },
    ],
    "LOST",
  );
  assert.equal(mixed.accepted.length, 1);
  assert.equal(mixed.accepted[0].name, "ok.jpg");
  assert.ok(mixed.warning.includes("3 MB or smaller"));
});

test("removing a lost photo by stable ID preserves the remaining photo cleanly", () => {
  const photos = [
    { id: "id-1", fileName: "first.jpg" },
    { id: "id-2", fileName: "second.jpg" },
  ];
  const remaining = removeReportPhotoById(photos, "id-1");
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, "id-2");
  assert.equal(remaining[0].fileName, "second.jpg");
});
