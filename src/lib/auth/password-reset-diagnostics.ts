const REQUEST_OPERATIONS = [
  "request.pre-database",
  "transaction.begin",
  "transaction.advisory-lock",
  "transaction.rate-limit-read",
  "transaction.user-read",
  "transaction.intent-delete",
  "transaction.intent-create",
  "transaction.commit",
] as const;

export type PasswordResetDatabaseOperation = (typeof REQUEST_OPERATIONS)[number];

const SAFE_ERROR_NAMES = new Set([
  "Error",
  "TypeError",
  "PrismaClientKnownRequestError",
  "PrismaClientUnknownRequestError",
  "PrismaClientInitializationError",
  "PrismaClientValidationError",
]);

export function passwordResetFailureDiagnostic(
  operation: PasswordResetDatabaseOperation,
  error: unknown,
) {
  const rawName = error instanceof Error ? error.name : "UnknownError";
  const diagnostic: { operation: PasswordResetDatabaseOperation; errorName: string; errorCode?: string } = {
    operation,
    errorName: SAFE_ERROR_NAMES.has(rawName) ? rawName : "OtherError",
  };

  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^P\d{4}$/.test(code)) diagnostic.errorCode = code;
  }

  return diagnostic;
}
