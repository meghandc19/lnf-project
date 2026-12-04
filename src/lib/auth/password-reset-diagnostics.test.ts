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
