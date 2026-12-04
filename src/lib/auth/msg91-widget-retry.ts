export const MSG91_SMS_RETRY_CHANNEL = "11";

type RetryOtp = (
  channel: string | null,
  onSuccess?: (data: unknown) => void,
  onFailure?: (error: unknown) => void,
) => void;

export function retryMsg91Sms(
  retryOtp: RetryOtp,
  onSuccess: (data: unknown) => void,
  onFailure: (error: unknown) => void,
) {
  retryOtp(MSG91_SMS_RETRY_CHANNEL, onSuccess, onFailure);
}
