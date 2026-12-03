export type OtpIntentPurpose = "signup" | "password-reset" | "change-phone";

export function matchesOtpIntent(
  value: string,
  expected: { purpose: OtpIntentPurpose; phoneNumber: string; challengeToken?: string },
): boolean {
  try {
    const intent = JSON.parse(value) as {
      purpose?: unknown;
      phoneNumber?: unknown;
      challengeToken?: unknown;
    };
    return (
      intent.purpose === expected.purpose &&
      intent.phoneNumber === expected.phoneNumber &&
      (expected.challengeToken === undefined || intent.challengeToken === expected.challengeToken)
    );
  } catch {
    return false;
  }
}
