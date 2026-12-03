import assert from "node:assert/strict";
import test from "node:test";
import { matchesOtpIntent } from "./otp-intent.ts";

test("OTP intents are bound to their purpose and exact phone number", () => {
  const signupIntent = JSON.stringify({
    purpose: "signup",
    phoneNumber: "9876543210",
    challengeToken: "a".repeat(64),
  });

  assert.equal(
    matchesOtpIntent(signupIntent, {
      purpose: "signup",
      phoneNumber: "9876543210",
      challengeToken: "a".repeat(64),
    }),
    true,
  );
  assert.equal(
    matchesOtpIntent(signupIntent, {
      purpose: "password-reset",
      phoneNumber: "9876543210",
      challengeToken: "a".repeat(64),
    }),
    false,
  );
  assert.equal(
    matchesOtpIntent(signupIntent, {
      purpose: "signup",
      phoneNumber: "9876543211",
      challengeToken: "a".repeat(64),
    }),
    false,
  );
  assert.equal(matchesOtpIntent("not-json", { purpose: "signup", phoneNumber: "9876543210" }), false);
});
