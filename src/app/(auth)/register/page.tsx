"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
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
  type OtpDigits,
} from "@/lib/auth/register-form-helpers";
import { useMsg91OtpWidget } from "@/lib/auth/use-msg91-widget";
import { PasswordInput } from "@/components/auth/PasswordInput";
import {
  indianPhoneSchema,
  normalizeIndianPhone,
  registrationPasswordSchema,
  usernameSchema,
} from "@/lib/validation/common";
import styles from "../AuthPages.module.css";

type RegistrationStep = "phone" | "otp" | "details";

export default function RegisterPage() {
  const router = useRouter();
  const [step, setStep] = useState<RegistrationStep>("phone");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [otpDigits, setOtpDigits] = useState<OtpDigits>(EMPTY_OTP_DIGITS);
  const [accessToken, setAccessToken] = useState("");
  const [challengeToken, setChallengeToken] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"info" | "error">("info");
  const [phoneAlreadyRegistered, setPhoneAlreadyRegistered] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendCount, setResendCount] = useState(0);
  const [usernameAvailability, setUsernameAvailability] = useState("");
  const [usernameAvailabilityState, setUsernameAvailabilityState] = useState<
    "idle" | "checking" | "available" | "taken" | "invalid" | "error"
  >("idle");

  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const googleAttemptRef = useRef(false);
  const otpInputRefs = useRef<Array<HTMLInputElement | null>>([null, null, null, null]);
  const lastAutoSubmittedOtpRef = useRef("");
  const verifyingOtpRef = useRef(false);

  const handleWidgetInitError = useCallback((errorText: string) => {
    setMessage(errorText);
    setMessageTone("error");
  }, []);

  const { isConfigured, widgetReady, sendWidgetOtp, verifyWidgetOtp, retryWidgetOtp } =
    useMsg91OtpWidget({ onInitError: handleWidgetInitError });

  const otpCode = joinOtpDigits(otpDigits);

  useEffect(() => () => {
    if (timerRef.current) clearInterval(timerRef.current);
  }, []);

  useEffect(() => {
    if (step !== "otp") return;
    const frame = window.requestAnimationFrame(() => {
      otpInputRefs.current[0]?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [step]);

  function focusOtpBox(index: number) {
    const clamped = Math.max(0, Math.min(3, index));
    window.requestAnimationFrame(() => {
      const el = otpInputRefs.current[clamped];
      el?.focus();
      el?.select();
    });
  }

  function startCooldown(seconds = 30) {
    setResendCooldown(seconds);
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      setResendCooldown((prev) => {
        if (prev <= 1) {
          if (timerRef.current) clearInterval(timerRef.current);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  }

  useEffect(() => {
    if (step !== "details") return;
    const candidate = username.trim();
    if (!candidate || validateRegistrationUsernameInput(candidate) !== null) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setUsernameAvailability("Checking availability...");
      setUsernameAvailabilityState("checking");
      try {
        const response = await fetch(
          `/api/account/username?username=${encodeURIComponent(candidate)}`,
          { signal: controller.signal },
        );
        const result = await response.json();
        if (controller.signal.aborted) return;
        setUsernameAvailability(
          result.message ?? (result.available ? "Username available." : "That username is already taken."),
        );
        setUsernameAvailabilityState(result.available ? "available" : "taken");
      } catch {
        if (!controller.signal.aborted) {
          setUsernameAvailability("Could not check right now. It will be verified when you create your account.");
          setUsernameAvailabilityState("error");
        }
      }
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [step, username]);

  async function signUpWithGoogle() {
    if (googleAttemptRef.current) return;
    googleAttemptRef.current = true;
    setMessage("");
    setMessageTone("info");
    setGoogleLoading(true);
    try {
      const result = await authClient.signIn.social({
        provider: "google",
        callbackURL: "/",
        fetchOptions: { timeout: 20000 },
      });
      if (result.error || !result.data?.url || !result.data.redirect) {
        setMessage("Google sign-up is temporarily unavailable. Please try again.");
        setMessageTone("error");
        setGoogleLoading(false);
        googleAttemptRef.current = false;
      }
    } catch {
      setMessage("Google sign-up is temporarily unavailable. Please try again.");
      setMessageTone("error");
      setGoogleLoading(false);
      googleAttemptRef.current = false;
    }
  }

  async function sendOtp(event?: FormEvent) {
    if (event) event.preventDefault();
    setLoading(true);
    setMessage("");
    setMessageTone("info");
    setPhoneAlreadyRegistered(false);
    const validation = indianPhoneSchema.safeParse(phoneNumber);
    if (!validation.success) {
      setMessage("Enter a valid 10-digit Indian mobile number.");
      setMessageTone("error");
      setLoading(false);
      return;
    }

    const normalizedPhone = normalizeIndianPhone(phoneNumber);
    if (!isConfigured) {
      setMessage("Phone sign-up is unavailable because the MSG91 browser configuration is missing. Please contact support.");
      setMessageTone("error");
      setLoading(false);
      return;
    }
    if (!widgetReady) {
      setMessage("MSG91 phone verification is still loading or unavailable. Refresh the page and try again.");
      setMessageTone("error");
      setLoading(false);
      return;
    }
    try {
      const response = await fetch("/api/auth/phone/send-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phoneNumber: normalizedPhone }),
      });
      const result = (await response.json().catch(() => null)) as {
        message?: string;
        error?: string;
        challengeToken?: string;
      } | null;
      if (!response.ok || typeof result?.challengeToken !== "string") {
        setPhoneAlreadyRegistered(result?.error === "PHONE_ALREADY_REGISTERED");
        setMessage(result?.message ?? result?.error ?? "Could not prepare a verification code. Please try again.");
        setMessageTone("error");
        setLoading(false);
        return;
      }
      setPhoneNumber(normalizedPhone);
      const sendResult = await sendWidgetOtp(normalizedPhone);
      if (!sendResult.ok) {
        setMessage(sendResult.error);
        setMessageTone("error");
        setLoading(false);
        return;
      }
      setChallengeToken(result.challengeToken);
      setOtpDigits(EMPTY_OTP_DIGITS);
      lastAutoSubmittedOtpRef.current = "";
      setStep("otp");
      setMessage("");
      startCooldown(30);
    } catch {
      setMessage("Could not prepare a verification code. Please try again.");
      setMessageTone("error");
      setLoading(false);
      return;
    }
    setLoading(false);
  }

  async function verifyOtp(event?: FormEvent, explicitCode?: string) {
    if (event) event.preventDefault();
    const codeToVerify = explicitCode ?? otpCode;
    if (!/^\d{4}$/.test(codeToVerify)) {
      setMessage("Enter all 4 digits of the verification code.");
      setMessageTone("error");
      return;
    }
    if (verifyingOtpRef.current) return;
    verifyingOtpRef.current = true;
    lastAutoSubmittedOtpRef.current = codeToVerify;
    setLoading(true);
    setMessage("");
    setMessageTone("info");

    if (!widgetReady) {
      setMessage("MSG91 phone verification is unavailable. Refresh the page and try again.");
      setMessageTone("error");
      setLoading(false);
      verifyingOtpRef.current = false;
      return;
    }

    try {
      const result = await verifyWidgetOtp(codeToVerify);
      if (!result.ok) {
        setMessage(result.error);
        setMessageTone("error");
        return;
      }
      setAccessToken(result.accessToken);
      setStep("details");
      setMessage("Phone verified. Complete your account details.");
      setMessageTone("info");
    } catch {
      setMessage("Could not verify the code. Please try again.");
      setMessageTone("error");
    } finally {
      setLoading(false);
      verifyingOtpRef.current = false;
    }
  }

  function handleOtpChange(index: number, rawValue: string) {
    if (loading) return;
    const prevFilledCount = otpDigits.filter(Boolean).length;
    const { digits: nextDigits, nextFocusIndex } = applyOtpDigitInput(otpDigits, index, rawValue);
    setOtpDigits(nextDigits);
    setMessage("");
    lastAutoSubmittedOtpRef.current = "";
    focusOtpBox(nextFocusIndex);

    const nextCode = joinOtpDigits(nextDigits);
    if (
      isCompleteOtp(nextDigits) &&
      (prevFilledCount < 4 || index === 3 || rawValue.replace(/\D/g, "").length >= 4) &&
      nextCode !== lastAutoSubmittedOtpRef.current
    ) {
      void verifyOtp(undefined, nextCode);
    }
  }

  function handleOtpPaste(index: number, event: ClipboardEvent<HTMLInputElement>) {
    event.preventDefault();
    if (loading) return;
    const pasted = event.clipboardData.getData("text");
    const { digits: nextDigits, nextFocusIndex } = applyOtpPaste(otpDigits, index, pasted);
    setOtpDigits(nextDigits);
    setMessage("");
    lastAutoSubmittedOtpRef.current = "";
    focusOtpBox(nextFocusIndex);

    const nextCode = joinOtpDigits(nextDigits);
    if (isCompleteOtp(nextDigits) && nextCode !== lastAutoSubmittedOtpRef.current) {
      void verifyOtp(undefined, nextCode);
    }
  }

  function handleOtpKeyDown(index: number, event: KeyboardEvent<HTMLInputElement>) {
    if (loading) return;
    if (event.key === "Backspace") {
      event.preventDefault();
      const { digits: nextDigits, nextFocusIndex } = applyOtpBackspace(otpDigits, index);
      setOtpDigits(nextDigits);
      setMessage("");
      lastAutoSubmittedOtpRef.current = "";
      focusOtpBox(nextFocusIndex);
      return;
    }
    if (event.key === "ArrowLeft" && index > 0) {
      event.preventDefault();
      focusOtpBox(index - 1);
      return;
    }
    if (event.key === "ArrowRight" && index < 3) {
      event.preventDefault();
      focusOtpBox(index + 1);
    }
  }

  async function resendOtp() {
    if (resendCooldown > 0 || resendCount >= 2 || loading) return;
    setLoading(true);
    setMessage("");
    setMessageTone("info");

    if (!widgetReady) {
      setMessage("MSG91 phone verification is unavailable. Refresh the page and try again.");
      setMessageTone("error");
      setLoading(false);
      return;
    }
    try {
      const result = await retryWidgetOtp();
      if (!result.ok) {
        setMessage(result.error);
        setMessageTone("error");
        return;
      }
      setResendCount((prev) => prev + 1);
      setOtpDigits(EMPTY_OTP_DIGITS);
      lastAutoSubmittedOtpRef.current = "";
      setMessage("A new 4-digit code was sent.");
      setMessageTone("info");
      startCooldown(30);
      focusOtpBox(0);
    } catch {
      setMessage("Could not resend the code. Please try again later.");
      setMessageTone("error");
    } finally {
      setLoading(false);
    }
  }

  const inlineUsernameError = validateRegistrationUsernameInput(username);
  const inlinePasswordError = validateRegistrationPassword(password, confirmPassword);
  const isUsernameValid =
    Boolean(username.trim()) &&
    inlineUsernameError === null &&
    usernameSchema.safeParse(username.trim()).success;
  const isPasswordValid =
    registrationPasswordSchema.safeParse(password).success && password === confirmPassword;

  async function finishSignup(event: FormEvent) {
    event.preventDefault();
    setMessage("");
    setMessageTone("info");

    const normalizedUsername = normalizeRegistrationUsernameInput(username).trim();
    const usernameErr = validateRegistrationUsernameInput(normalizedUsername);
    if (usernameErr || !usernameSchema.safeParse(normalizedUsername).success) {
      setMessage(usernameErr ?? "Use 4–8 lowercase letters, numbers, underscores, or @.");
      setMessageTone("error");
      return;
    }

    if (!registrationPasswordSchema.safeParse(password).success) {
      setMessage("Password must be 4 to 8 characters.");
      setMessageTone("error");
      return;
    }
    if (password !== confirmPassword) {
      setMessage("Passwords do not match.");
      setMessageTone("error");
      return;
    }

    setLoading(true);
    try {
      const response = await fetch("/api/auth/register/phone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phoneNumber,
          accessToken,
          challengeToken,
          name: normalizedUsername,
          username: normalizedUsername,
          password,
        }),
      });

      const result = await response.json();
      if (!response.ok) {
        setMessage(result.message || "Could not create the account. Check details and try again.");
        setMessageTone("error");
        setLoading(false);
        return;
      }

      await authClient.signIn.username(
        {
          username: normalizedUsername,
          password,
          rememberMe: true,
        },
        {
          onSuccess: () => {
            router.push("/");
          },
          onError: () => {
            router.push("/login");
          },
        },
      );
    } catch {
      setMessage("Could not create the account. Please try again.");
      setMessageTone("error");
      setLoading(false);
    }
  }

  return (
    <main className={`auth-page ${styles.authPage}`}>
      <aside className="auth-aside">
        <Link href="/" className="brand">
          <Image src="/img/revok-logo.png" width={52} height={52} alt="" className="brand-logo" />
          <span>REVOK</span>
        </Link>
        <div className="auth-aside-copy">
          <p className="eyebrow">A community lost and found</p>
          <h1>Start with a little trust.</h1>
          <p>
            Phone verification helps protect your account for community reporting and secure returns.
          </p>
        </div>
        <p className="auth-aside-note">
          <Link href="/">← Back to REVOK</Link>
        </p>
      </aside>

      <section className="auth-main" aria-labelledby="register-heading">
        <div className={`auth-card ${styles.registerCard}`}>
          <p className="eyebrow">Create your account</p>
          <h2 id="register-heading">Join REVOK</h2>

          {step === "phone" && (
            <>
              <p className="auth-card-intro">Choose how you’d like to get started.</p>
              <button
                className="auth-google-button"
                type="button"
                onClick={signUpWithGoogle}
                disabled={loading || googleLoading}
              >
                <span className="google-g" aria-hidden="true">
                  G
                </span>
                {googleLoading ? "Opening Google…" : "Continue with Google"}
              </button>

              <div className="auth-divider">or sign up with phone</div>
            </>
          )}

          <p className="auth-step" aria-live="polite">
            <strong>{step === "phone" ? "1" : step === "otp" ? "2" : "3"} of 3</strong> ·{" "}
            {step === "phone"
              ? "Verify your phone"
              : step === "otp"
                ? "Enter your code"
                : "Account details"}
          </p>

          {step === "phone" && (
            <form className="auth-form" onSubmit={sendOtp}>
              <label className="auth-field" htmlFor="register-phone">
                Phone number
                <input
                  id="register-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  value={phoneNumber}
                  onChange={(event) => {
                    setPhoneNumber(event.target.value);
                    if (phoneAlreadyRegistered) setPhoneAlreadyRegistered(false);
                    if (message) setMessage("");
                  }}
                  placeholder="98765 43210"
                  required
                />
              </label>
              <p className="auth-help">We’ll send a 4-digit verification code to this number.</p>
              <button
                className="auth-submit"
                type="submit"
                disabled={loading || !phoneNumber}
              >
                {loading ? "Sending code…" : "Send verification code"}
              </button>
            </form>
          )}

          {step === "otp" && (
            <form className={`auth-form ${styles.otpForm}`} onSubmit={(e) => void verifyOtp(e)}>
              <div className={styles.otpPhoneCard}>
                <span className={styles.otpPhoneLabel}>Verification code sent to</span>
                <strong className={styles.otpPhoneValue}>+91 {phoneNumber}</strong>
              </div>

              <div className="auth-field">
                <span id="register-otp-label">Enter 4-digit code</span>
                <div
                  className={styles.otpBoxGrid}
                  role="group"
                  aria-labelledby="register-otp-label"
                >
                  {otpDigits.map((digit, index) => (
                    <input
                      key={index}
                      ref={(el) => {
                        otpInputRefs.current[index] = el;
                      }}
                      id={index === 0 ? "register-otp" : `register-otp-${index + 1}`}
                      className={styles.otpBoxInput}
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoComplete={index === 0 ? "one-time-code" : "off"}
                      maxLength={4}
                      aria-label={`Digit ${index + 1} of 4`}
                      value={digit}
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) => handleOtpChange(index, event.target.value)}
                      onPaste={(event) => handleOtpPaste(index, event)}
                      onKeyDown={(event) => handleOtpKeyDown(index, event)}
                      disabled={loading}
                    />
                  ))}
                </div>
              </div>

              <button
                className="auth-submit"
                type="submit"
                disabled={loading || !isCompleteOtp(otpDigits)}
              >
                {loading ? "Verifying…" : "Verify phone"}
              </button>

              <div className={styles.otpSecondaryActions}>
                {resendCount < 2 ? (
                  <button
                    className="button button-outline"
                    type="button"
                    onClick={resendOtp}
                    disabled={loading || resendCooldown > 0}
                  >
                    {resendCooldown > 0 ? `Resend code (${resendCooldown}s)` : "Resend code"}
                  </button>
                ) : (
                  <p className="auth-help" style={{ color: "#8a382e" }}>
                    Maximum resends reached. Try again later.
                  </p>
                )}
                <button
                  className="button button-outline"
                  type="button"
                  disabled={loading}
                  onClick={() => {
                    setStep("phone");
                    setMessage("");
                    setOtpDigits(EMPTY_OTP_DIGITS);
                    lastAutoSubmittedOtpRef.current = "";
                  }}
                >
                  Change phone number
                </button>
              </div>
            </form>
          )}

          {step === "details" && (
            <form className="auth-form" onSubmit={finishSignup}>
              <label className="auth-field" htmlFor="register-username">
                Username
                <input
                  id="register-username"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  minLength={4}
                  maxLength={8}
                  value={username}
                  onChange={(event) => {
                    const normalized = normalizeRegistrationUsernameInput(event.target.value);
                    const candidate = normalized.trim();
                    setUsername(normalized);
                    if (!candidate) {
                      setUsernameAvailability("");
                      setUsernameAvailabilityState("idle");
                      return;
                    }
                    const errorText = validateRegistrationUsernameInput(candidate);
                    if (errorText) {
                      setUsernameAvailability(errorText);
                      setUsernameAvailabilityState("invalid");
                    } else {
                      setUsernameAvailability("Checking availability...");
                      setUsernameAvailabilityState("checking");
                    }
                  }}
                  placeholder="4–8 lowercase characters"
                  aria-invalid={usernameAvailabilityState === "invalid" || usernameAvailabilityState === "taken"}
                  required
                />
              </label>
              {usernameAvailability && (
                <p
                  className={`username-availability username-${usernameAvailabilityState}`}
                  role={usernameAvailabilityState === "invalid" || usernameAvailabilityState === "taken" ? "alert" : "status"}
                >
                  {usernameAvailability}
                </p>
              )}

              <label className="auth-field" htmlFor="register-password">
                Password
                <PasswordInput
                  id="register-password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="4 to 8 characters"
                  minLength={4}
                  maxLength={8}
                  required
                />
              </label>

              <label className="auth-field" htmlFor="register-confirm-password">
                Confirm password
                <PasswordInput
                  id="register-confirm-password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  placeholder="Enter your password again"
                  minLength={4}
                  maxLength={8}
                  required
                />
              </label>
              {inlinePasswordError && (
                <p className={styles.inlineFieldError} role="alert">
                  {inlinePasswordError}
                </p>
              )}

              <button
                className="auth-submit"
                type="submit"
                disabled={
                  loading ||
                  !isUsernameValid ||
                  !isPasswordValid ||
                  usernameAvailabilityState === "checking" ||
                  usernameAvailabilityState === "taken"
                }
              >
                {loading ? "Creating account…" : "Create account"}
              </button>
            </form>
          )}

          {message && (
            <p
              className="auth-message"
              role={messageTone === "error" ? "alert" : "status"}
              aria-live="polite"
            >
              {message}
              {phoneAlreadyRegistered && (
                <>
                  {" "}
                  <Link href="/login" className="text-link">
                    Go to Log in
                  </Link>
                </>
              )}
            </p>
          )}

          {step === "phone" && (
            <p className="auth-switch">
              Already registered? <Link href="/login">Log in</Link>
            </p>
          )}
        </div>
      </section>
    </main>
  );
}
