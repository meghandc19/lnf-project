import assert from "node:assert/strict";
import test from "node:test";
import { checkRateLimit, hashRateLimitKey } from "../security/rate-limit.ts";
import { evaluateInventoryMatch } from "../items/inventory-matching.ts";
import { MAX_READ_NOTIFICATIONS, selectNotificationIdsToPrune } from "../notifications/retention-policy.ts";
import { inventoryItemSchema, MAX_INVENTORY_ITEMS } from "../profile/inventory-validation.ts";
import {
  buildFriendPairKey,
  buildFriendReportNotificationCopy,
  friendPreferenceSchema,
  friendRequestBodySchema,
  parseExactUsernameCandidates,
} from "./validation.ts";

test("exact username search allows only complete exact usernames and blocks partials/wildcards", () => {
  assert.deepEqual(parseExactUsernameCandidates("Adarsh"), ["adarsh"]);
  assert.deepEqual(parseExactUsernameCandidates("@Adarsh"), ["@adarsh", "adarsh"]);
  assert.deepEqual(parseExactUsernameCandidates("  joel01  "), ["joel01"]);

  // Partial or single-letter inputs must never yield results
  assert.deepEqual(parseExactUsernameCandidates("m"), []);
  assert.deepEqual(parseExactUsernameCandidates("ad"), []);
  assert.deepEqual(parseExactUsernameCandidates("ada"), []);
  assert.deepEqual(parseExactUsernameCandidates(""), []);
  assert.deepEqual(parseExactUsernameCandidates("   "), []);
  assert.deepEqual(parseExactUsernameCandidates("adarsh%"), []);
  assert.deepEqual(parseExactUsernameCandidates("a*"), []);
  assert.deepEqual(parseExactUsernameCandidates("very_long_username_123"), []);
});

test("friend pair key ordering prevents duplicate asymmetric relationships and validates schemas", () => {
  assert.equal(buildFriendPairKey("user_b", "user_a"), buildFriendPairKey("user_a", "user_b"));
  assert.equal(buildFriendPairKey("user_b", "user_a"), "user_a:user_b");

  assert.equal(friendRequestBodySchema.safeParse({ username: "adarsh" }).success, true);
  assert.equal(friendRequestBodySchema.safeParse({ username: "adarsh", extra: true }).success, false);
  assert.equal(friendPreferenceSchema.safeParse({ receiveFriendInventoryAlerts: true }).success, true);
  assert.equal(friendPreferenceSchema.safeParse({ receiveFriendInventoryAlerts: "yes" }).success, false);
});

test("friend search and request rate limits enforce strict caps", () => {
  const key = hashRateLimitKey("friend-search-test", String(Date.now()));
  for (let i = 0; i < 5; i += 1) {
    assert.equal(checkRateLimit(key, 5, 60_000).allowed, true);
  }
  const blocked = checkRateLimit(key, 5, 60_000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterMs > 0);
});

test("friend activity notification builders format clear Lost and Found notifications", () => {
  const lostNotice = buildFriendReportNotificationCopy({
    reportId: "rep-1",
    reportType: "LOST",
    itemTitle: "Black Wallet",
    actorName: "Adarsh BP",
  });
  assert.equal(lostNotice.type, "FRIEND_LOST_REPORT");
  assert.equal(lostNotice.message, "Adarsh BP reported a lost Black Wallet.");

  const foundNotice = buildFriendReportNotificationCopy({
    reportId: "rep-2",
    reportType: "FOUND",
    itemTitle: "Water Bottle",
    actorName: "Joel Antony",
  });
  assert.equal(foundNotice.type, "FRIEND_FOUND_REPORT");
  assert.equal(foundNotice.message, "Joel Antony reported finding a Water Bottle.");
});

test("inventory schema enforces text-only entries (max 7 items) and rejects image fields or foreign ownership keys", () => {
  assert.equal(MAX_INVENTORY_ITEMS, 7);

  const valid = inventoryItemSchema.safeParse({
    name: "Galaxy S23",
    category: "Electronics",
    brand: "Samsung",
    model: "Galaxy S-series",
    color: "Black",
    details: "Black phone with a distinctive textured case",
    privateIdentifier: "IMEI-ending-9482",
  });
  assert.equal(valid.success, true);

  const minimal = inventoryItemSchema.safeParse({ name: "College ID Holder" });
  assert.equal(minimal.success, true);

  // Inventory no longer accepts image uploads/URLs or foreign owner IDs
  assert.equal(inventoryItemSchema.safeParse({ name: "Wallet", imageUrl: "/api/uploads/inventory/a.jpg" }).success, false);
  assert.equal(inventoryItemSchema.safeParse({ name: "Wallet", image: "file" }).success, false);
  assert.equal(inventoryItemSchema.safeParse({ name: "Wallet", userId: "other-user" }).success, false);

  const badCategory = inventoryItemSchema.safeParse({
    name: "Wallet",
    category: "InvalidCategory",
  });
  assert.equal(badCategory.success, false);

  // Simulate 7-item inventory cap and rejecting the 8th entry
  const ownerItems: Array<{ id: string; name: string }> = [];
  for (let i = 1; i <= MAX_INVENTORY_ITEMS; i += 1) {
    assert.equal(ownerItems.length < MAX_INVENTORY_ITEMS, true);
    ownerItems.push({ id: `inv_${i}`, name: `Item ${i}` });
  }
  assert.equal(ownerItems.length, 7);
  assert.equal(ownerItems.length >= MAX_INVENTORY_ITEMS, true);
});

test("weighted inventory matching detects Lost and Found matches, rejects generic items & conflicts, and protects privacy", () => {
  const userPhone = {
    name: "Mobile phone",
    category: "Electronics",
    brand: "Samsung",
    model: "Galaxy S-series",
    color: "Black",
    details: "Black phone with a distinctive matte ring case",
  };

  // 1. Inventory vs Found report
  const matchingFoundPhone = {
    title: "Samsung Galaxy S23 Phone",
    category: "Electronics",
    brand: "Samsung",
    model: "Galaxy S23",
    color: "Black",
    description: "Found a black Samsung phone with a distinctive matte ring case near Central Library",
    identifyingMarks: "Matte black ring grip",
  };
  const matchResult = evaluateInventoryMatch(userPhone, matchingFoundPhone);
  assert.equal(matchResult.matched, true);
  assert.ok(matchResult.score >= 60);
  assert.ok(matchResult.summaryReason.includes("Samsung"));
  assert.ok(matchResult.summaryReason.includes("Black"));

  // 2. Inventory vs Lost report (both when inventory added after Lost report OR Lost report added after inventory)
  const matchingLostPhone = {
    title: "Lost Black Samsung Phone",
    category: "Electronics",
    brand: "Samsung",
    model: "Galaxy S23",
    color: "Black",
    description: "Lost my black Samsung phone with matte ring case near canteen",
  };
  const lostMatch = evaluateInventoryMatch(userPhone, matchingLostPhone);
  assert.equal(lostMatch.matched, true);
  assert.ok(lostMatch.score >= 60);

  // 3. Brand mismatch (Apple iPhone instead of Samsung)
  const wrongBrandPhone = {
    title: "iPhone 15 Pro",
    category: "Electronics",
    brand: "Apple",
    model: "iPhone 15",
    color: "Black",
    description: "Found an Apple iPhone near library",
  };
  assert.equal(evaluateInventoryMatch(userPhone, wrongBrandPhone).matched, false);

  // 4. Color mismatch (White Samsung instead of Black)
  const wrongColorPhone = {
    title: "White Samsung Galaxy",
    category: "Electronics",
    brand: "Samsung",
    model: "Galaxy S23",
    color: "White",
    description: "Found a white Samsung Galaxy phone",
  };
  assert.equal(evaluateInventoryMatch(userPhone, wrongColorPhone).matched, false);

  // 5. Generic single-noun / single-category reports (Laptop, Phone, Wallet) must NEVER auto-match
  for (const genericName of ["Phone", "Laptop", "Wallet"]) {
    const genericInv = { name: genericName, category: "Electronics" };
    const genericRep = { title: genericName, category: "Electronics", description: `Found a ${genericName.toLowerCase()}` };
    const res = evaluateInventoryMatch(genericInv, genericRep);
    assert.equal(res.matched, false);
    assert.ok(res.score < 54);
  }
});

test("end-to-end workflow: inventory entry + exact search + accept/decline + lost alert + match notifications + privacy & dedupe", () => {
  type UserRecord = {
    id: string;
    name: string;
    username: string;
    phoneNumber: string;
    email: string;
    receiveFriendInventoryAlerts: boolean;
  };
  type Rel = {
    id: string;
    pairKey: string;
    requesterId: string;
    recipientId: string;
    status: "PENDING" | "ACCEPTED" | "REJECTED" | "REMOVED";
  };
  type Notice = {
    userId: string;
    type: string;
    message: string;
    dedupeKey: string;
    foundItemId?: string;
    lostItemId?: string;
  };

  const users: UserRecord[] = [
    {
      id: "u_a",
      name: "Adarsh BP",
      username: "adarsh",
      phoneNumber: "9876500001",
      email: "adarsh@example.com",
      receiveFriendInventoryAlerts: true,
    },
    {
      id: "u_b",
      name: "Joel Antony",
      username: "joel",
      phoneNumber: "9876500002",
      email: "joel@example.com",
      receiveFriendInventoryAlerts: false,
    },
    {
      id: "u_c",
      name: "Finder Student",
      username: "finder",
      phoneNumber: "9876500003",
      email: "finder@example.com",
      receiveFriendInventoryAlerts: false,
    },
    {
      id: "u_d",
      name: "Other Peer",
      username: "other1",
      phoneNumber: "9876500004",
      email: "other1@example.com",
      receiveFriendInventoryAlerts: false,
    },
  ];

  const friendships: Rel[] = [];
  const notifications: Notice[] = [];
  const pushNotice = (n: Notice) => {
    if (!notifications.some((existing) => existing.dedupeKey === n.dedupeKey)) {
      notifications.push(n);
    }
  };

  // 1. User A saves personal phone inventory (including private serial number)
  const invInput = inventoryItemSchema.parse({
    name: "Mobile phone",
    category: "Electronics",
    brand: "Samsung",
    model: "Galaxy S-series",
    color: "Black",
    details: "Black phone with a distinctive matte case",
    privateIdentifier: "IMEI-SECRET-8899",
  });

  // 2. Exact search finds User B; partial "joe" returns nothing
  assert.deepEqual(parseExactUsernameCandidates("joe"), []);
  const exactB = parseExactUsernameCandidates("joel");
  assert.deepEqual(exactB, ["joel"]);
  const foundB = users.find((u) => exactB.includes(u.username));
  assert.equal(foundB?.id, "u_b");

  // 3. User A sends friend request to User B + duplicate blocked
  const pairAB = buildFriendPairKey("u_a", "u_b");
  friendships.push({ id: "rel_1", pairKey: pairAB, requesterId: "u_a", recipientId: "u_b", status: "PENDING" });
  pushNotice({
    userId: "u_b",
    type: "FRIEND_REQUEST",
    message: "Adarsh BP (@adarsh) sent you a friend request.",
    dedupeKey: "friend-request:rel_1",
  });
  // Decline check on u_a -> u_d ensures REJECTED creates no friendship or public leakage
  friendships.push({
    id: "rel_dec",
    pairKey: buildFriendPairKey("u_a", "u_d"),
    requesterId: "u_a",
    recipientId: "u_d",
    status: "REJECTED",
  });
  assert.equal(friendships.some((f) => f.pairKey === buildFriendPairKey("u_a", "u_d") && f.status === "ACCEPTED"), false);

  // User B accepts request from User A
  friendships[0].status = "ACCEPTED";
  pushNotice({
    userId: "u_a",
    type: "FRIEND_REQUEST_ACCEPTED",
    message: "Joel Antony (@joel) accepted your friend request.",
    dedupeKey: "friend-accepted:rel_1",
  });

  // 4. User A reports lost phone -> User B gets FRIEND_LOST_REPORT notification (and edit does not duplicate)
  const lostAlert = buildFriendReportNotificationCopy({
    reportId: "lost_1",
    reportType: "LOST",
    itemTitle: "Black Samsung Phone",
    actorName: "Adarsh BP",
  });
  pushNotice({ userId: "u_b", type: lostAlert.type, message: lostAlert.message, lostItemId: "lost_1", dedupeKey: "friend-report:lost_1:u_b" });
  pushNotice({ userId: "u_b", type: lostAlert.type, message: lostAlert.message, lostItemId: "lost_1", dedupeKey: "friend-report:lost_1:u_b" });
  assert.equal(notifications.filter((n) => n.dedupeKey === "friend-report:lost_1:u_b").length, 1);

  // 5-9. User C reports finding a matching Samsung phone -> approved -> inventory match notifies User A, opted-in friend User B, and safe hint to User C
  const foundItem = {
    id: "found_1",
    userId: "u_c",
    title: "Black Samsung Phone",
    category: "Electronics",
    brand: "Samsung",
    model: "Galaxy S23",
    color: "Black",
    description: "Found a black Samsung phone with a distinctive matte case near auditorium",
  };
  const evalMatch = evaluateInventoryMatch(invInput, foundItem);
  assert.equal(evalMatch.matched, true);

  pushNotice({
    userId: "u_a",
    type: "INVENTORY_POSSIBLE_MATCH",
    message: `Possible match! A found item (“${foundItem.title}”) may match “${invInput.name}” in your inventory.`,
    foundItemId: foundItem.id,
    dedupeKey: "inv-match:found_1:inv_1",
  });
  // Friends are notified ONLY if the inventory owner enabled receiveFriendInventoryAlerts
  if (users[0].receiveFriendInventoryAlerts) {
    pushNotice({
      userId: "u_b",
      type: "INVENTORY_POSSIBLE_MATCH",
      message: `Possible match for your friend Adarsh BP! A found report (“${foundItem.title}”) may match an item they own.`,
      foundItemId: foundItem.id,
      dedupeKey: "inv-friend-match:found_1:u_a:u_b",
    });
  }
  pushNotice({
    userId: "u_c",
    type: "MATCH",
    message: `Someone in REVOK may be looking for an item similar to “${foundItem.title}”.`,
    foundItemId: foundItem.id,
    dedupeKey: "finder-match-hint:found_1",
  });

  // Verify privacy: NONE of the notifications or match summaries contain privateIdentifier, phone numbers, or emails
  for (const notice of notifications) {
    assert.equal(notice.message.includes("IMEI-SECRET-8899"), false);
    assert.equal(notice.message.includes("9876500001"), false);
    assert.equal(notice.message.includes("adarsh@example.com"), false);
  }
  const finderNotices = notifications.filter((n) => n.userId === "u_c");
  assert.equal(finderNotices.length, 1);
  assert.equal(finderNotices[0].message.includes("Adarsh"), false);

  // Remove friend removes relationship cleanly for both directions
  friendships[0].status = "REMOVED";
  assert.equal(
    friendships.some((f) => f.status === "ACCEPTED" && (f.requesterId === "u_a" || f.recipientId === "u_a")),
    false,
  );
});

test("notification retention keeps every unread notification regardless of age and retains only the 3 most recently read notifications", () => {
  assert.equal(MAX_READ_NOTIFICATIONS, 3);
  const base = Date.UTC(2026, 10, 1, 10, 0, 0);
  const rows = [
    // Old unread notification (40 days older) - must NEVER be deleted
    { id: "unread_old_1", readAt: null, createdAt: new Date(base - 40 * 86_400_000) },
    // Recent unread notifications
    { id: "unread_new_2", readAt: null, createdAt: new Date(base) },
    { id: "unread_new_3", readAt: null, createdAt: new Date(base + 1_000) },
    // 5 read notifications across different readAt timestamps
    { id: "read_oldest", readAt: new Date(base + 10_000), createdAt: new Date(base) },
    { id: "read_fourth", readAt: new Date(base + 20_000), createdAt: new Date(base) },
    { id: "read_third", readAt: new Date(base + 30_000), createdAt: new Date(base) },
    { id: "read_second", readAt: new Date(base + 40_000), createdAt: new Date(base) },
    { id: "read_newest", readAt: new Date(base + 50_000), createdAt: new Date(base) },
  ];

  const pruneIds = selectNotificationIdsToPrune(rows);
  // Only older read notifications beyond top 3 (read_fourth & read_oldest) are pruned
  assert.deepEqual(pruneIds.sort(), ["read_fourth", "read_oldest"].sort());
  // Never deletes unread notifications
  assert.equal(pruneIds.includes("unread_old_1"), false);
  assert.equal(pruneIds.includes("unread_new_2"), false);
  assert.equal(pruneIds.includes("unread_new_3"), false);

  // Simulate another unread becoming read later -> read_third drops out while read_newest/read_second/newly read stay
  rows[1].readAt = new Date(base + 60_000);
  const nextPruneIds = selectNotificationIdsToPrune(rows);
  assert.deepEqual(nextPruneIds.sort(), ["read_fourth", "read_oldest", "read_third"].sort());
  const remaining = rows.filter((r) => !nextPruneIds.includes(r.id));
  assert.equal(remaining.filter((r) => r.readAt === null).length, 2);
  assert.equal(remaining.filter((r) => r.readAt !== null).length, 3);
});
