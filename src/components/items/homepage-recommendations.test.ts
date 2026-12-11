import assert from "node:assert/strict";
import test from "node:test";
import { selectHomepageRecommendations } from "./homepage-recommendations.ts";

test("prioritizes reported Lost/Found matches over inventory, sorts highest score first, and caps at 3", () => {
  const input = [
    { id: "inv-1", type: "FOUND" as const, score: 88, matchedAgainst: "Saved item “Mobile phone”" },
    { id: "rep-1", type: "FOUND" as const, score: 58, matchedAgainst: "Your lost “Maths notes”" },
    { id: "rep-2", type: "FOUND" as const, score: 76, matchedAgainst: "Your lost “Black BagPAck”" },
    { id: "rep-3", type: "LOST" as const, score: 62, matchedAgainst: "Your found “Black bagpack”" },
    { id: "rep-4", type: "FOUND" as const, score: 91, matchedAgainst: "Your lost “Water bottle”" },
  ];

  const selected = selectHomepageRecommendations(input);
  assert.equal(selected.length, 3);
  assert.deepEqual(
    selected.map((item) => item.id),
    ["rep-4", "rep-2", "rep-3"],
  );
  assert.deepEqual(
    selected.map((item) => item.score),
    [91, 76, 62],
  );
});

test("falls back to saved inventory matches when user has no report-based matches", () => {
  const input = [
    { id: "inv-1", type: "FOUND" as const, score: 61, matchedAgainst: "Saved item “Wallet”" },
    { id: "inv-2", type: "FOUND" as const, score: 84, matchedAgainst: "Saved item “Galaxy S23”" },
    { id: "inv-3", type: "FOUND" as const, score: 70, matchedAgainst: "Saved item “Headphones”" },
    { id: "inv-4", type: "FOUND" as const, score: 56, matchedAgainst: "Saved item “Bottle”" },
  ];

  const selected = selectHomepageRecommendations(input);
  assert.equal(selected.length, 3);
  assert.deepEqual(
    selected.map((item) => item.id),
    ["inv-2", "inv-3", "inv-1"],
  );
});

test("returns empty array when no suitable matches exist without padding weak items", () => {
  assert.deepEqual(selectHomepageRecommendations([]), []);
  const single = selectHomepageRecommendations([
    { id: "rep-only", type: "FOUND" as const, score: 64, matchedAgainst: "Your lost “Keys”" },
  ]);
  assert.equal(single.length, 1);
  assert.equal(single[0].id, "rep-only");
});
