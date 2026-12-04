import assert from "node:assert/strict";
import test from "node:test";
import { acquirePasswordResetAdvisoryLock } from "./password-reset-advisory-lock.ts";

test("password reset lock preserves blocking key and returns a PrismaPg-supported integer", async () => {
  let sql = "";
  let parameters: unknown[] = [];

  await acquirePasswordResetAdvisoryLock(
    {
      async $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]) {
        sql = query.join("?");
        parameters = values;
        return [{ acquired: 1 }] as T;
      },
    },
    "pwd-reset-limit:9876543210",
  );

  assert.match(sql, /WITH lock AS MATERIALIZED/);
  assert.match(sql, /pg_advisory_xact_lock\(hashtext\(\?\)\)/);
  assert.match(sql, /SELECT 1::integer AS acquired FROM lock/);
  assert.deepEqual(parameters, ["pwd-reset-limit:9876543210"]);
});
