import { registrationPasswordSchema, usernameSchema } from "../validation/common.ts";

export type OtpDigits = [string, string, string, string];

export const EMPTY_OTP_DIGITS: OtpDigits = ["", "", "", ""];

export function joinOtpDigits(digits: readonly string[]): string {
  return digits.join("");
}

export function isCompleteOtp(digits: readonly string[]): boolean {
  return /^\d{4}$/.test(joinOtpDigits(digits));
}

/**
 * Normalizes a single digit edit or multi-digit autofill inside the 4 OTP boxes.
 * If 4+ digits arrive via SMS autofill or Android paste, distributes from index 0.
 * Otherwise replaces the active box with the newly entered digit and advances focus.
 */
export function applyOtpDigitInput(
  current: readonly string[],
  index: number,
  rawInput: string,
): { digits: OtpDigits; nextFocusIndex: number } {
  const digitsOnly = rawInput.replace(/\D/g, "");
  const next: OtpDigits = [
    current[0] ?? "",
    current[1] ?? "",
    current[2] ?? "",
    current[3] ?? "",
  ];

  if (!digitsOnly) {
    next[index] = "";
    return { digits: next, nextFocusIndex: Math.max(0, index - 1) };
  }

  if (digitsOnly.length >= 4) {
    const filled: OtpDigits = [
      digitsOnly[0] ?? "",
      digitsOnly[1] ?? "",
      digitsOnly[2] ?? "",
      digitsOnly[3] ?? "",
    ];
    return { digits: filled, nextFocusIndex: 3 };
  }

  if (digitsOnly.length > 1 && next[index]) {
    const newDigit =
      digitsOnly.startsWith(next[index])
        ? digitsOnly.slice(next[index].length)
        : digitsOnly.endsWith(next[index])
          ? digitsOnly.slice(0, digitsOnly.length - next[index].length)
          : digitsOnly.slice(-1);
    const char = newDigit.slice(-1);
    next[index] = char;
    return { digits: next, nextFocusIndex: char ? Math.min(3, index + 1) : index };
  }

  if (digitsOnly.length > 1) {
    let cursor = index;
    for (const ch of digitsOnly) {
      if (cursor > 3) break;
      next[cursor] = ch;
      cursor += 1;
    }
    return { digits: next, nextFocusIndex: Math.min(3, cursor) };
  }

  next[index] = digitsOnly;
  return { digits: next, nextFocusIndex: Math.min(3, index + 1) };
}

/**
 * Handles pasting into any OTP box (`index` 0..3).
 * When a complete 4-digit OTP is pasted into ANY box, distributes all 4 digits cleanly across boxes 0..3.
 */
export function applyOtpPaste(
  current: readonly string[],
  index: number,
  pastedText: string,
): { digits: OtpDigits; nextFocusIndex: number } {
  const digitsOnly = pastedText.replace(/\D/g, "");
  const next: OtpDigits = [
    current[0] ?? "",
    current[1] ?? "",
    current[2] ?? "",
    current[3] ?? "",
  ];

  if (!digitsOnly) {
    return { digits: next, nextFocusIndex: index };
  }

  if (digitsOnly.length >= 4) {
    return {
      digits: [digitsOnly[0], digitsOnly[1], digitsOnly[2], digitsOnly[3]],
      nextFocusIndex: 3,
    };
  }

  let cursor = index;
  for (const ch of digitsOnly) {
    if (cursor > 3) break;
    next[cursor] = ch;
    cursor += 1;
  }
  return { digits: next, nextFocusIndex: Math.min(3, cursor) };
}

/**
 * Handles Backspace inside an OTP box:
 * - Deletes the digit in the current box and moves focus back when deleting backwards.
 * - If the current box is already empty, clears the previous box and moves focus there.
 */
export function applyOtpBackspace(
  current: readonly string[],
  index: number,
): { digits: OtpDigits; nextFocusIndex: number } {
  const next: OtpDigits = [
    current[0] ?? "",
    current[1] ?? "",
    current[2] ?? "",
    current[3] ?? "",
  ];

  if (next[index]) {
    next[index] = "";
    return { digits: next, nextFocusIndex: Math.max(0, index - 1) };
  }

  if (index > 0) {
    next[index - 1] = "";
    return { digits: next, nextFocusIndex: index - 1 };
  }

  return { digits: next, nextFocusIndex: 0 };
}

/**
 * Normalizes typed/pasted registration username to lowercase.
 */
export function normalizeRegistrationUsernameInput(rawValue: string): string {
  return rawValue.toLowerCase();
}

/**
 * Produces a concise, specific validation message for Step 3 username input,
 * or null when the trimmed username is valid.
 */
export function validateRegistrationUsernameInput(rawValue: string): string | null {
  const candidate = rawValue.trim();
  if (!candidate) return null;

  if (/\p{Extended_Pictographic}/u.test(candidate)) {
    return "Emojis are not allowed. Use 4–8 lowercase letters, numbers, _ or @.";
  }
  if (/[A-Z]/.test(candidate)) {
    return "Use lowercase letters only (a–z), numbers, _ or @.";
  }
  if (!/^[a-z0-9_@]+$/.test(candidate)) {
    return "Unsupported characters found. Use only lowercase letters, numbers, _ and @.";
  }
  if (candidate.length < 4) {
    return "Username must be at least 4 characters.";
  }
  if (candidate.length > 8) {
    return "Username must be 8 characters or fewer.";
  }
  if (!usernameSchema.safeParse(candidate).success) {
    return "Use 4–8 lowercase letters, numbers, _ or @.";
  }
  return null;
}

export function validateRegistrationPassword(
  password: string,
  confirmPassword: string,
): string | null {
  if (!password) return null;
  if (!registrationPasswordSchema.safeParse(password).success) {
    return "Password must be 4 to 8 characters.";
  }
  if (confirmPassword && password !== confirmPassword) {
    return "Passwords do not match.";
  }
  return null;
}
