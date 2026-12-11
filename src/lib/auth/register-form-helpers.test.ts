import assert from "node:assert/strict";
import test from "node:test";
import {
  applyOtpBackspace,
  applyOtpDigitInput,
  applyOtpPaste,
  EMPTY_OTP_DIGITS,
  isCompleteOtp,
  joinOtpDigits,
  normalizeRegistrationUsernameInput,
  validateRegistrationPassword,
  validateRegistrationUsernameInput,
} from "./register-form-helpers.ts";

test("OTP boxes accept digits one by one and advance focus automatically", () => {
  const r1 = applyOtpDigitInput(EMPTY_OTP_DIGITS, 0, "4");
  assert.deepEqual(r1.digits, ["4", "", "", ""]);
  assert.equal(r1.nextFocusIndex, 1);
  assert.equal(isCompleteOtp(r1.digits), false);

  const r2 = applyOtpDigitInput(r1.digits, 1, "8");
  assert.deepEqual(r2.digits, ["4", "8", "", ""]);
  assert.equal(r2.nextFocusIndex, 2);

  const r3 = applyOtpDigitInput(r2.digits, 2, "2");
  assert.deepEqual(r3.digits, ["4", "8", "2", ""]);
  assert.equal(r3.nextFocusIndex, 3);

  const r4 = applyOtpDigitInput(r3.digits, 3, "9");
  assert.deepEqual(r4.digits, ["4", "8", "2", "9"]);
  assert.equal(r4.nextFocusIndex, 3);
  assert.equal(isCompleteOtp(r4.digits), true);
  assert.equal(joinOtpDigits(r4.digits), "4829");
});

test("pasting a full 4-digit OTP distributes across all four boxes regardless of focused box", () => {
  for (const focusedBox of [0, 1, 2, 3]) {
    const pasted = applyOtpPaste(EMPTY_OTP_DIGITS, focusedBox, "7391");
    assert.deepEqual(pasted.digits, ["7", "3", "9", "1"]);
    assert.equal(pasted.nextFocusIndex, 3);
    assert.equal(isCompleteOtp(pasted.digits), true);
  }

  // Ignores non-numeric noise when pasting
  const noisyPaste = applyOtpPaste(EMPTY_OTP_DIGITS, 2, "Code: 5 0 2 8.");
  assert.deepEqual(noisyPaste.digits, ["5", "0", "2", "8"]);
  assert.equal(isCompleteOtp(noisyPaste.digits), true);

  // Autofill / multi-digit change also distributes cleanly
  const autoFill = applyOtpDigitInput(EMPTY_OTP_DIGITS, 0, "6142");
  assert.deepEqual(autoFill.digits, ["6", "1", "4", "2"]);
  assert.equal(isCompleteOtp(autoFill.digits), true);
});

test("deleting and correcting OTP digits moves focus backward and replaces cleanly", () => {
  const initial = ["4", "8", "2", "9"];

  // Backspace on filled box clears it and steps back cleanly
  const back1 = applyOtpBackspace(initial, 3);
  assert.deepEqual(back1.digits, ["4", "8", "2", ""]);
  assert.equal(back1.nextFocusIndex, 2);

  // Backspace on empty box clears previous box and focuses it
  const back2 = applyOtpBackspace(back1.digits, 3);
  assert.deepEqual(back2.digits, ["4", "8", "", ""]);
  assert.equal(back2.nextFocusIndex, 2);

  // Replacing single digit inside focused box works without spillover
  const replaced = applyOtpDigitInput(["4", "8", "2", "9"], 1, "85");
  assert.deepEqual(replaced.digits, ["4", "5", "2", "9"]);
  assert.equal(replaced.nextFocusIndex, 2);
});

test("registration username normalizes lowercase and provides clear validation errors", () => {
  assert.equal(normalizeRegistrationUsernameInput("AdArSh_1"), "adarsh_1");
  assert.equal(validateRegistrationUsernameInput("adarsh_1"), null);
  assert.equal(validateRegistrationUsernameInput("@rev"), null);

  assert.equal(validateRegistrationUsernameInput("abc")?.includes("at least 4"), true);
  assert.equal(validateRegistrationUsernameInput("abcdefghi")?.includes("8 characters or fewer"), true);
  assert.equal(validateRegistrationUsernameInput("UPPER")?.includes("lowercase"), true);
  assert.equal(validateRegistrationUsernameInput("hi😀")?.includes("Emojis"), true);
  assert.equal(validateRegistrationUsernameInput("bad-name")?.includes("Unsupported"), true);
});

test("registration password enforces 4 to 8 characters and matching confirmation", () => {
  assert.equal(validateRegistrationPassword("abcd", "abcd"), null);
  assert.equal(validateRegistrationPassword("12345678", "12345678"), null);

  assert.equal(validateRegistrationPassword("abc", ""), "Password must be 4 to 8 characters.");
  assert.equal(validateRegistrationPassword("123456789", "123456789"), "Password must be 4 to 8 characters.");
  assert.equal(validateRegistrationPassword("abcd", "abce"), "Passwords do not match.");
});
