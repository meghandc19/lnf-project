import assert from "node:assert/strict";
import test from "node:test";
import { passwordResetFailureDiagnostic } from "./password-reset-diagnostics.ts";

test("password reset diagnostics include operation/type only, never error messages or request values", () => {
  const secretLikeValue = "+919876543210 token abcdef0123456789";
  const error = Object.assign(new Error(secretLikeValue), { code: "P2021" });
  const diagnostic = passwordResetFailureDiagnostic("transaction.intent-create", error);
  const serialized = JSON.stringify(diagnostic);

  assert.deepEqual(diagnostic, {
    operation: "transaction.intent-create",
    errorName: "Error",
    errorCode: "P2021",
  });
  assert.equal(serialized.includes(secretLikeValue), false);
  assert.equal(serialized.includes("9876543210"), false);
  assert.equal(serialized.includes("abcdef0123456789"), false);
});

test("password reset diagnostics omit unrecognized error codes and names", () => {
  const error = Object.assign(new Error("sensitive detail"), {
    name: "secret-phone-number",
    code: "secret-token",
  });

  assert.deepEqual(passwordResetFailureDiagnostic("transaction.user-read", error), {
    operation: "transaction.user-read",
    errorName: "OtherError",
  });
});

test("P2028 diagnostics classify meta.error without exposing its raw content", () => {
  const underlyingDetail =
    "Transaction already closed: expired transaction for +919876543210; reset token abcdef0123456789; password=private";
  const error = Object.assign(new Error("opaque wrapper"), {
    code: "P2028",
    meta: { error: underlyingDetail },
  });

  const diagnostic = passwordResetFailureDiagnostic("request.pre-database", error);
  const serialized = JSON.stringify(diagnostic);

  assert.deepEqual(diagnostic, {
    operation: "request.pre-database",
    errorName: "Error",
    errorCode: "P2028",
    transactionErrorDetail: "transaction_closed_or_expired",
  });
  assert.equal(serialized.includes(underlyingDetail), false);
  assert.equal(serialized.includes("9876543210"), false);
  assert.equal(serialized.includes("abcdef0123456789"), false);
  assert.equal(serialized.includes("private"), false);
});

test("P2028 diagnostics identify connection-pool acquisition failures safely", () => {
  const error = Object.assign(new Error("wrapper"), {
    code: "P2028",
    meta: { error: "Timed out fetching a new connection from the connection pool" },
  });

  assert.equal(
    passwordResetFailureDiagnostic("request.pre-database", error).transactionErrorDetail,
    "connection_pool_acquisition",
  );
});
