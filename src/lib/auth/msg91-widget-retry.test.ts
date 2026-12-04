import assert from "node:assert/strict";
import test from "node:test";
import { MSG91_SMS_RETRY_CHANNEL, retryMsg91Sms } from "./msg91-widget-retry.ts";

test("MSG91 resend explicitly selects the configured SMS channel", () => {
  let receivedChannel: string | null | undefined;
  let receivedSuccess: ((data: unknown) => void) | undefined;
  let receivedFailure: ((error: unknown) => void) | undefined;
  const onSuccess = () => {};
  const onFailure = () => {};

  retryMsg91Sms(
    (channel, success, failure) => {
      receivedChannel = channel;
      receivedSuccess = success;
      receivedFailure = failure;
    },
    onSuccess,
    onFailure,
  );

  assert.equal(MSG91_SMS_RETRY_CHANNEL, "11");
  assert.equal(receivedChannel, "11");
  assert.equal(receivedSuccess, onSuccess);
  assert.equal(receivedFailure, onFailure);
});
