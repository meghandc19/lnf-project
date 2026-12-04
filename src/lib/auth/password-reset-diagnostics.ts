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

type SafeTransactionErrorDetail =
  | "connection_pool_acquisition"
  | "transaction_acquisition_timeout"
  | "transaction_closed_or_expired"
  | "transaction_timeout"
  | "database_connection_failure"
  | "other_transaction_error";

function classifyTransactionErrorDetail(error: unknown): SafeTransactionErrorDetail | undefined {
  if (!error || typeof error !== "object" || !("meta" in error)) return undefined;
  const meta = (error as { meta?: unknown }).meta;
  if (!meta || typeof meta !== "object" || !("error" in meta)) return undefined;

  const detail = (meta as { error?: unknown }).error;
  if (typeof detail !== "string") return undefined;

  const normalized = detail.toLowerCase();
  if (/connection pool|pool acquisition|fetching a new connection/.test(normalized)) {
    return "connection_pool_acquisition";
  }
  if (/unable to start a transaction|maximum wait|maxwait/.test(normalized)) {
    return "transaction_acquisition_timeout";
  }
  if (/transaction (already )?closed|transaction not found|expired transaction/.test(normalized)) {
    return "transaction_closed_or_expired";
  }
  if (/timed? out|timeout/.test(normalized)) return "transaction_timeout";
  if (/connection refused|could not connect|connection unavailable/.test(normalized)) {
    return "database_connection_failure";
  }
  return "other_transaction_error";
}

export function passwordResetFailureDiagnostic(
  operation: PasswordResetDatabaseOperation,
  error: unknown,
) {
  const rawName = error instanceof Error ? error.name : "UnknownError";
  const diagnostic: {
    operation: PasswordResetDatabaseOperation;
    errorName: string;
    errorCode?: string;
    transactionErrorDetail?: SafeTransactionErrorDetail;
  } = {
    operation,
    errorName: SAFE_ERROR_NAMES.has(rawName) ? rawName : "OtherError",
  };

  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^P\d{4}$/.test(code)) {
      diagnostic.errorCode = code;
      if (code === "P2028") {
        diagnostic.transactionErrorDetail = classifyTransactionErrorDetail(error);
      }
    }
  }

  return diagnostic;
}
