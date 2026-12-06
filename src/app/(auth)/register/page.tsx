"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { useMsg91OtpWidget } from "@/lib/auth/use-msg91-widget";
import { PasswordInput } from "@/components/auth/PasswordInput";
import { indianPhoneSchema, normalizeIndianPhone, usernameSchema } from "@/lib/validation/common";
import styles from "../AuthPages.module.css";

type RegistrationStep = "phone" | "otp" | "details";

export default function RegisterPage() {
  const router = useRouter();
  const [step, setStep] = useState<RegistrationStep>("phone");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [otp, setOtp] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [challengeToken, setChallengeToken] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [phoneAlreadyRegistered, setPhoneAlreadyRegistered] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendCount, setResendCount] = useState(0);
  const [usernameAvailability, setUsernameAvailability] = useState("");
  const [usernameAvailabilityState, setUsernameAvailabilityState] = useState<
    "idle" | "checking" | "available" | "taken" | "invalid" | "error"
  >("idle");
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const googleAttemptRef = useRef(false);
  const { isConfigured, widgetReady, sendWidgetOtp, verifyWidgetOtp, retryWidgetOtp } =
    useMsg91OtpWidget({ onInitError: setMessage });

  useEffect(() => () => {
    if (timerRef.current) clearInterval(timerRef.current);
  }, []);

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
    if (!usernameSchema.safeParse(candidate).success) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setUsernameAvailability("Checking availability...");
      setUsernameAvailabilityState("checking");
      try {
        const response = await fetch(
          `/api/account/username?username=${encodeURIComponent(candidate)}`,
          { signal: controller.signal }
        );
        const result = await response.json();
        if (controller.signal.aborted) return;
        setUsernameAvailability(
          result.message ?? (result.available ? "Username available." : "That username is already taken.")
        );
        setUsernameAvailabilityState(result.available ? "available" : "taken");
      } catch {
        if (!controller.signal.aborted) {
          setUsernameAvailability("Could not check right now. The server will check when you save.");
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
    setGoogleLoading(true);
    try {
      const result = await authClient.signIn.social({ provider: "google", callbackURL: "/", fetchOptions: { timeout: 20000 } });
      if (result.error || !result.data?.url || !result.data.redirect) {
        setMessage("Google sign-up is temporarily unavailable. Please try again.");
        setGoogleLoading(false);
        googleAttemptRef.current = false;
      }
    } catch {
      setMessage("Google sign-up is temporarily unavailable. Please try again.");
      setGoogleLoading(false);
      googleAttemptRef.current = false;
    }
  }

  async function sendOtp(event?: FormEvent) {
    if (event) event.preventDefault();
    setLoading(true);
    setMessage("");
    setPhoneAlreadyRegistered(false);
    const validation = indianPhoneSchema.safeParse(phoneNumber);
    if (!validation.success) {
      setMessage("Enter a valid 10-digit Indian mobile number.");
      setLoading(false);
      return;
    }

    const normalizedPhone = normalizeIndianPhone(phoneNumber);
    if (!isConfigured) {
      setMessage("Phone sign-up is unavailable because the MSG91 browser configuration is missing. Please contact support.");
      setLoading(false);
      return;
    }
    if (!widgetReady) {
      setMessage("MSG91 phone verification is still loading or unavailable. Refresh the page and try again.");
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
        setLoading(false);
        return;
      }
      setPhoneNumber(normalizedPhone);
      const sendResult = await sendWidgetOtp(normalizedPhone);
      if (!sendResult.ok) {
        setMessage(sendResult.error);
        setLoading(false);
        return;
      }
      setChallengeToken(result.challengeToken);
      setOtp("");
      setStep("otp");
      setMessage("4-digit verification code sent by SMS.");
      startCooldown(30);
    } catch {
      setMessage("Could not prepare a verification code. Please try again.");
      setLoading(false);
    }
    setLoading(false);
  }

  async function verifyOtp(event?: FormEvent) {
    if (event) event.preventDefault();
    if (otp.length !== 4) {
      setMessage("Enter the 4-digit verification code.");
      return;
    }
    setLoading(true);
    setMessage("");

    if (!widgetReady) {
      setMessage("MSG91 phone verification is unavailable. Refresh the page and try again.");
      setLoading(false);
      return;
    }

    try {
      const result = await verifyWidgetOtp(otp);
      if (!result.ok) {
        setMessage(result.error);
        return;
      }
      setAccessToken(result.accessToken);
      setStep("details");
      setMessage("Phone verified. Complete your account details.");
    } catch {
      setMessage("Could not verify the code. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function resendOtp() {
    if (resendCooldown > 0 || resendCount >= 2) return;
    setLoading(true);
    setMessage("");

    if (!widgetReady) {
      setMessage("MSG91 phone verification is unavailable. Refresh the page and try again.");
      setLoading(false);
      return;
    }
    try {
      const result = await retryWidgetOtp();
      if (!result.ok) {
        setMessage(result.error);
        return;
      }
      setResendCount((prev) => prev + 1);
      setOtp("");
      setMessage("A new 4-digit code was sent.");
      startCooldown(30);
    } catch {
      setMessage("Could not resend the code. Please try again later.");
    } finally {
      setLoading(false);
    }
  }

  async function finishSignup(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setMessage("");

    const parsedUsername = usernameSchema.safeParse(username.trim());
    if (!parsedUsername.success) {
      setMessage("Use 4–8 letters, numbers, underscores, or @.");
      setLoading(false);
      return;
    }

    if (password.length < 8 || password.length > 128) {
      setMessage("Password must be between 8 and 128 characters.");
      setLoading(false);
      return;
    }
    if (password !== confirmPassword) {
      setMessage("Passwords do not match.");
      setLoading(false);
      return;
    }

    try {
      const response = await fetch("/api/auth/register/phone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phoneNumber,
          accessToken,
          challengeToken,
          name: parsedUsername.data,
          username: parsedUsername.data,
          password,
        }),
      });

      const result = await response.json();
      if (!response.ok) {
        setMessage(result.message || "Could not create the account. Check details and try again.");
        setLoading(false);
        return;
      }

      // Automatically sign in the user with credentials
      await authClient.signIn.username(
        {
          username: parsedUsername.data,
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
        }
      );
    } catch {
      setMessage("Could not create the account. Please try again.");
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
        <div className="auth-card">
          <p className="eyebrow">Create your account</p>
          <h2 id="register-heading">Join REVOK</h2>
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
            <form className="auth-form" onSubmit={verifyOtp}>
              <p className="auth-help">Enter the 4-digit code sent to {phoneNumber}.</p>
              <label className="auth-field" htmlFor="register-otp">
                Verification code
                <input
                  id="register-otp"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={otp}
                  onChange={(event) =>
                    setOtp(event.target.value.replace(/\D/g, "").slice(0, 4))
                  }
                  placeholder="0000"
                  maxLength={4}
                  required
                />
              </label>
              <button
                className="auth-submit"
                type="submit"
                disabled={loading || otp.length !== 4}
              >
                {loading ? "Verifying…" : "Verify phone"}
              </button>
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
                <p className="auth-help" style={{ color: "#8a4b4b" }}>
                  Maximum resends reached. Please try again later.
                </p>
              )}
              <button
                className="button button-outline"
                type="button"
                onClick={() => {
                  setStep("phone");
                  setMessage("");
                  setOtp("");
                }}
              >
                Change phone number
              </button>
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
                  minLength={4}
                  maxLength={8}
                  value={username}
                  onChange={(event) => {
                    const value = event.target.value;
                    const candidate = value.trim();
                    setUsername(value);
                    if (!candidate) {
                      setUsernameAvailability("");
                      setUsernameAvailabilityState("idle");
                    } else if (!usernameSchema.safeParse(candidate).success) {
                      setUsernameAvailability("Use 4–8 letters, numbers, underscores, or @.");
                      setUsernameAvailabilityState("invalid");
                    } else {
                      setUsernameAvailability("Checking availability...");
                      setUsernameAvailabilityState("checking");
                    }
                  }}
                  placeholder="4-8 characters"
                  required
                />
              </label>
              <p className="auth-help username-lock-note">
                Your username is permanent and cannot be changed after account creation.
              </p>
              {usernameAvailability && (
                <p
                  className={`username-availability username-${usernameAvailabilityState}`}
                  role="status"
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
                  placeholder="8 to 128 characters"
                  minLength={8}
                  maxLength={128}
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
                  minLength={8}
                  maxLength={128}
                  required
                />
              </label>
              <p className="auth-help username-lock-note">Your username cannot be changed later. Choose carefully.</p>
              <button
                className="auth-submit"
                type="submit"
                disabled={
                  loading ||
                  !usernameSchema.safeParse(username.trim()).success ||
                  password.length < 8 ||
                  password.length > 128 ||
                  password !== confirmPassword ||
                  usernameAvailabilityState === "checking" ||
                  usernameAvailabilityState === "taken"
                }
              >
                {loading ? "Creating account…" : "Create account"}
              </button>
            </form>
          )}

          {message && (
            <p className="auth-message" role="status" aria-live="polite">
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

          <p className="auth-switch">
            Already registered? <Link href="/login">Log in</Link>
          </p>
        </div>
      </section>
    </main>
  );
}
