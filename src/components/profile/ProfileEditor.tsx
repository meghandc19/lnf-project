"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { authClient } from "@/lib/auth-client";
import { useMsg91OtpWidget } from "@/lib/auth/use-msg91-widget";
import { PasswordInput } from "@/components/auth/PasswordInput";
import LogoutButton from "@/components/auth/LogoutButton";
import { indianPhoneSchema, normalizeIndianPhone } from "@/lib/validation/common";
import InventoryManager, { type InventoryEntry } from "@/components/profile/InventoryManager";
import FriendManager from "@/components/profile/FriendManager";
import ProfilePhotoCropper from "@/components/profile/ProfilePhotoCropper";

type ProfileData = { name: string; username: string | null; about: string | null; image: string | null; phoneNumber: string | null; phoneNumberVerified: boolean };

export default function ProfileEditor({ user, inventory, canEdit, hasGoogleAuth = false, hasPassword = false }: { user: ProfileData; inventory: InventoryEntry[]; canEdit: boolean; hasGoogleAuth?: boolean; hasPassword?: boolean }) {
  const router = useRouter();
  const [name, setName] = useState(user.name);
  const [about, setAbout] = useState(user.about ?? "");
  const [image, setImage] = useState(user.image ?? "");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [removingPhoto, setRemovingPhoto] = useState(false);
  const [photoActionsOpen, setPhotoActionsOpen] = useState(false);
  const [pendingCropFile, setPendingCropFile] = useState<File | null>(null);
  const [phoneNumber, setPhoneNumber] = useState(user.phoneNumber ?? "");
  const [phoneVerified, setPhoneVerified] = useState(user.phoneNumberVerified);
  const [newPhone, setNewPhone] = useState("");
  const [phoneCode, setPhoneCode] = useState("");
  const [changingPhone, setChangingPhone] = useState(false);
  const [phoneStep, setPhoneStep] = useState<"phone" | "otp">("phone");
  const [phoneMessage, setPhoneMessage] = useState("");
  const [phoneLoading, setPhoneLoading] = useState(false);
  const [phoneResendCooldown, setPhoneResendCooldown] = useState(0);
  const [phoneResendCount, setPhoneResendCount] = useState(0);
  const phoneTimerRef = useRef<NodeJS.Timeout | null>(null);

  const {
    isConfigured: otpConfigured,
    widgetReady: otpWidgetReady,
    sendWidgetOtp,
    verifyWidgetOtp,
    retryWidgetOtp,
  } = useMsg91OtpWidget({ onInitError: setPhoneMessage });
  const [linkingGoogle, setLinkingGoogle] = useState(false);
  const [googleMessage, setGoogleMessage] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordMessage, setPasswordMessage] = useState("");
  const [passwordLoading, setPasswordLoading] = useState(false);

  useEffect(() => () => {
    if (phoneTimerRef.current) clearInterval(phoneTimerRef.current);
  }, []);

  function startPhoneResendCooldown(seconds = 30) {
    setPhoneResendCooldown(seconds);
    if (phoneTimerRef.current) clearInterval(phoneTimerRef.current);
    phoneTimerRef.current = setInterval(() => {
      setPhoneResendCooldown((previous) => {
        if (previous <= 1) {
          if (phoneTimerRef.current) clearInterval(phoneTimerRef.current);
          return 0;
        }
        return previous - 1;
      });
    }, 1000);
  }

  async function handleLinkGoogle() {
    setLinkingGoogle(true);
    setGoogleMessage("");
    try {
      const result = await authClient.linkSocial({
        provider: "google",
        callbackURL: "/profile?linked=google",
      });
      if (result && typeof result === "object" && "error" in result && result.error) {
        setGoogleMessage((result.error as { message?: string })?.message || "Failed to link Google account. Please try again.");
        setLinkingGoogle(false);
      }
    } catch {
      setGoogleMessage("Could not connect to Google. Please try again.");
      setLinkingGoogle(false);
    }
  }

  function selectPhotoForCrop(file?: File) {
    if (!file || !canEdit) return;
    const extension = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    const recognizedImage = file.type.startsWith("image/") || [".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp", ".heic", ".heif"].includes(extension);
    if (!recognizedImage || file.size > 12 * 1024 * 1024 || file.size === 0) {
      setMessage("Choose a valid image (up to 12 MB) to crop and upload.");
      return;
    }
    setMessage("");
    setPendingCropFile(file);
  }

  async function uploadPhoto(file?: File) {
    if (!file || !canEdit) return;
    const extension = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    const recognizedImage = file.type.startsWith("image/") || [".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp", ".heic", ".heif"].includes(extension);
    if (!recognizedImage || file.size > 3 * 1024 * 1024 || file.size === 0) {
      setMessage("Choose a valid image that is 3 MB or smaller. Small photos are welcome.");
      return;
    }
    setUploading(true);
    setMessage("");
    try {
      const form = new FormData();
      form.set("image", file);
      const response = await fetch("/api/account/profile/photo", { method: "POST", body: form });
      const result = await response.json();
      if (!response.ok) {
        setMessage(result.message ?? "Could not upload your photo. Please try again.");
        return;
      }
      setImage(result.image ?? "");
      setPendingCropFile(null);
      setMessage("Photo uploaded. Save your profile to keep your other changes.");
      router.refresh();
    } catch {
      setMessage("Could not upload your photo. Please try again.");
    } finally {
      setUploading(false);
    }
  }

  async function removePhoto() {
    if (!image || !canEdit || uploading || removingPhoto) return;
    setRemovingPhoto(true);
    setMessage("");
    try {
      const response = await fetch("/api/account/profile/photo", { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) {
        setMessage(result.message ?? "Could not remove your photo. Please try again.");
        return;
      }
      setImage("");
      setPhotoActionsOpen(false);
      setMessage("Your profile photo was removed.");
      router.refresh();
    } catch {
      setMessage("Could not remove your photo. Please try again.");
    } finally {
      setRemovingPhoto(false);
    }
  }

  async function sendPhoneCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPhoneMessage("");
    const parsed = indianPhoneSchema.safeParse(newPhone);
    if (!parsed.success) {
      setPhoneMessage("Enter a valid 10-digit Indian mobile number.");
      return;
    }
    if (!otpConfigured) {
      setPhoneMessage("Phone verification is unavailable because the MSG91 browser configuration is missing. Please contact support.");
      return;
    }
    if (!otpWidgetReady) {
      setPhoneMessage("MSG91 phone verification is still loading or unavailable. Refresh the page and try again.");
      return;
    }

    setPhoneLoading(true);
    const normalizedPhone = normalizeIndianPhone(newPhone);
    try {
      const response = await fetch("/api/account/phone/send-otp", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phoneNumber: normalizedPhone }),
      });
      const result = (await response.json().catch(() => null)) as {
        message?: string;
        error?: string;
      } | null;
      if (!response.ok) {
        setPhoneMessage(result?.message ?? result?.error ?? "Could not send a verification code.");
        return;
      }

      const sendResult = await sendWidgetOtp(normalizedPhone);
      if (!sendResult.ok) {
        setPhoneMessage(sendResult.error);
        return;
      }

      setNewPhone(normalizedPhone);
      setPhoneCode("");
      setPhoneStep("otp");
      setPhoneMessage("4-digit verification code sent by SMS.");
      setPhoneResendCount(0);
      startPhoneResendCooldown(30);
    } catch {
      setPhoneMessage("Could not send a verification code. Please try again.");
    } finally {
      setPhoneLoading(false);
    }
  }

  async function verifyNewPhone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (phoneCode.length !== 4) {
      setPhoneMessage("Enter the 4-digit verification code.");
      return;
    }
    setPhoneLoading(true);
    setPhoneMessage("");
    try {
      const widgetResult = await verifyWidgetOtp(phoneCode);
      if (!widgetResult.ok) {
        setPhoneMessage(widgetResult.error);
        return;
      }

      const response = await fetch("/api/account/phone/verify", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phoneNumber: newPhone, accessToken: widgetResult.accessToken }),
      });
      const result = (await response.json().catch(() => null)) as {
        message?: string;
        error?: string;
      } | null;
      if (!response.ok) {
        setPhoneMessage(result?.message ?? result?.error ?? "The code is invalid or expired.");
        return;
      }
      setPhoneNumber(newPhone);
      setPhoneVerified(true);
      setChangingPhone(false);
      setPhoneStep("phone");
      setPhoneCode("");
      setNewPhone("");
      setPhoneMessage("Your new phone number is verified. The previous number has been removed from this account.");
      router.refresh();
    } catch {
      setPhoneMessage("Could not verify this number. Please try again.");
    } finally {
      setPhoneLoading(false);
    }
  }

  async function resendPhoneCode() {
    if (phoneResendCooldown > 0 || phoneResendCount >= 2) return;
    setPhoneLoading(true);
    setPhoneMessage("");
    try {
      const retryResult = await retryWidgetOtp();
      if (!retryResult.ok) {
        setPhoneMessage(retryResult.error);
        return;
      }
      setPhoneCode("");
      setPhoneMessage("A new 4-digit verification code was sent.");
      setPhoneResendCount((count) => count + 1);
      startPhoneResendCooldown(30);
    } catch {
      setPhoneMessage("Could not resend the code. Please try again later.");
    } finally { setPhoneLoading(false); }
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/account/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, about, image }),
      });
      const result = await response.json();
      if (!response.ok) {
        setMessage(result.message ?? "Could not save your profile. Please try again.");
        return;
      }
      setMessage("Your profile has been saved.");
      router.refresh();
    } catch {
      setMessage("Could not save your profile. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  async function savePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPasswordMessage("");
    if (newPassword.length < 8 || newPassword.length > 128) {
      setPasswordMessage("Use a password between 8 and 128 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordMessage("Passwords do not match.");
      return;
    }
    setPasswordLoading(true);
    try {
      if (hasPassword) {
        const result = await authClient.changePassword({ currentPassword, newPassword, revokeOtherSessions: true });
        if (result.error) {
          setPasswordMessage(result.error.message ?? "Could not change your password. Check your current password and try again.");
          return;
        }
      } else {
        const response = await fetch("/api/account/password/set", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ newPassword }),
        });
        const result = await response.json();
        if (!response.ok) {
          setPasswordMessage(result.message ?? "Could not add a password to your account.");
          return;
        }
      }
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordMessage(hasPassword ? "Your password has been changed." : "A password has been added to your account.");
      router.refresh();
    } catch {
      setPasswordMessage("Could not save your password. Please try again.");
    } finally {
      setPasswordLoading(false);
    }
  }

  return (
    <div className="profile-layout">
      <div className="profile-editor-stack">
        {!hasGoogleAuth ? (
          <section className="profile-card profile-google-link-card" aria-labelledby="google-link-heading">
            <div className="google-link-banner-inner">
              <div className="google-link-icon-wrap" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="26" height="26">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                </svg>
              </div>
              <div className="google-link-copy">
                <p className="eyebrow" style={{ color: "var(--green-deep)", marginBottom: "4px" }}>Fast 1-click login</p>
                <h2 id="google-link-heading" style={{ fontSize: "19px", margin: "0 0 6px", fontWeight: 700 }}>
                  Link Google Account
                </h2>
                <p style={{ margin: 0, color: "var(--muted)", fontSize: "13px", lineHeight: 1.55 }}>
                  Link your Google account for faster login. Next time, simply click &quot;Continue with Google&quot; to sign in instantly without typing your username or password — your phone number and account details remain fully connected.
                </p>
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap", marginTop: "4px" }}>
              <button
                type="button"
                className="button button-primary"
                onClick={handleLinkGoogle}
                disabled={linkingGoogle || !canEdit}
                style={{ display: "inline-flex", alignItems: "center", gap: "9px" }}
              >
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                  <path fill="#fff" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#fff" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#fff" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                  <path fill="#fff" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                </svg>
                <span>{linkingGoogle ? "Connecting to Google…" : "Link Google Account"}</span>
              </button>
            </div>
            {googleMessage && <p className="auth-message" role="status">{googleMessage}</p>}
          </section>
        ) : (
          <section className="profile-card profile-google-linked-card" style={{ background: "#f5fbf7", borderColor: "#cce8d4", padding: "16px 20px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
              <div style={{ display: "grid", placeItems: "center", width: "36px", height: "36px", borderRadius: "50%", background: "#d9f2e0", color: "var(--green-deep)" }}>
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              </div>
              <div>
                <strong style={{ fontSize: "14px", color: "var(--green-deep)", display: "block" }}>Google Account Connected</strong>
                <span style={{ fontSize: "12px", color: "var(--muted)" }}>Fast 1-click Google sign-in is active for your account.</span>
              </div>
            </div>
          </section>
        )}
        <form className="profile-card" onSubmit={saveProfile}>
        <div className="profile-preview">
          <button className="profile-avatar-edit" type="button" disabled={!canEdit} onClick={() => setPhotoActionsOpen((open) => !open)} aria-expanded={photoActionsOpen} aria-label="Edit profile photo">
            {image ? <Image src={image} width={84} height={84} alt="Profile photo" unoptimized referrerPolicy="no-referrer" /> : <span aria-hidden="true">{name.slice(0, 1).toUpperCase() || "R"}</span>}
            <span className="profile-avatar-pencil" aria-hidden="true">✎</span>
          </button>
          <div className="profile-preview-copy">
            <strong>{name || user.name}</strong>
            <div className="profile-preview-meta">
              <span>{user.username ? `@${user.username}` : "No username yet"}</span>
              <span>{phoneNumber ? `${phoneNumber}${phoneVerified ? " · Verified" : ""}` : "Phone not verified"}</span>
            </div>
            <p>Profile photos are public. Remove location metadata before uploading.</p>
          </div>
          {canEdit && (
            <button
              type="button"
              className="button button-outline button-small profile-edit-toggle"
              aria-expanded={photoActionsOpen}
              onClick={() => setPhotoActionsOpen((open) => !open)}
            >
              {photoActionsOpen ? "Done" : "Edit photo"}
            </button>
          )}
        </div>
        {canEdit && photoActionsOpen && <div className="profile-photo-actions">
          <label className="button button-outline profile-photo-change">{uploading ? "Uploading photo…" : "Change photo"}<input type="file" accept="image/*" className="visually-hidden" disabled={uploading} onChange={(event) => { selectPhotoForCrop(event.target.files?.[0]); event.currentTarget.value = ""; }} /></label>
          {image && <button className="button button-outline profile-photo-remove" type="button" disabled={uploading || removingPhoto} onClick={() => void removePhoto()}>Remove photo</button>}
          <span>Common image formats · crop before upload</span>
        </div>}
        {canEdit && pendingCropFile && (
          <ProfilePhotoCropper
            key={`${pendingCropFile.name}-${pendingCropFile.size}-${pendingCropFile.lastModified}`}
            file={pendingCropFile}
            busy={uploading}
            onCancel={() => setPendingCropFile(null)}
            onReplaceFile={(nextFile) => selectPhotoForCrop(nextFile)}
            onConfirm={(croppedFile) => uploadPhoto(croppedFile)}
          />
        )}
        <label className="auth-field">Display name
          <input type="text" autoComplete="name" minLength={2} maxLength={80} value={name} onChange={(event) => setName(event.target.value)} disabled={!canEdit} required />
        </label>
        <label className="auth-field">About you
          <textarea maxLength={280} rows={4} value={about} onChange={(event) => setAbout(event.target.value)} placeholder="A short introduction (optional)" disabled={!canEdit} />
          <span className="field-hint">{about.length}/280 characters</span>
        </label>
        {user.username && <p className="profile-username">Username <strong>@{user.username}</strong><span>Your username is permanent and cannot be changed.</span></p>}
        {message && <p className="auth-message" role="status">{message}</p>}
        {canEdit && <button className="auth-submit" type="submit" disabled={saving}>{saving ? "Saving…" : "Save profile"}</button>}
      </form>
      <section className="profile-card phone-settings" aria-labelledby="phone-settings-heading">
        <div className="phone-settings-heading"><h2 id="phone-settings-heading">Phone number</h2><span className={phoneVerified ? "verified-chip" : "status-chip"}>{phoneVerified ? "Verified" : "Not verified"}</span></div>
        <p className="profile-phone-current">{phoneNumber || "No phone number added"}</p>
        {canEdit && !changingPhone && <button className="button button-outline" type="button" onClick={() => { setChangingPhone(true); setPhoneStep("phone"); setPhoneMessage(""); }}>{phoneNumber ? "Change phone number" : "Add phone number"}</button>}
        {canEdit && changingPhone && (phoneStep === "phone" ? <form className="phone-change-form" onSubmit={sendPhoneCode}>
          <label className="auth-field">New phone number<input type="tel" inputMode="tel" autoComplete="tel" value={newPhone} onChange={(event) => setNewPhone(event.target.value)} placeholder="98765 43210" required /></label>
          <p className="auth-help">Your current number stays on the account until you verify the new one.</p>
          <div className="button-row"><button className="button button-primary" type="submit" disabled={phoneLoading}>{phoneLoading ? "Sending…" : "Send verification code"}</button><button className="button button-outline" type="button" onClick={() => setChangingPhone(false)}>Cancel</button></div>
        </form> : <form className="phone-change-form" onSubmit={verifyNewPhone}>
          <p className="auth-help">Enter the 4-digit code sent to {newPhone}.</p>
          <label className="auth-field">Verification code<input type="text" inputMode="numeric" autoComplete="one-time-code" value={phoneCode} onChange={(event) => setPhoneCode(event.target.value.replace(/\D/g, "").slice(0, 4))} maxLength={4} required /></label>
          {phoneResendCount < 2 ? <button className="button button-outline" type="button" onClick={resendPhoneCode} disabled={phoneLoading || phoneResendCooldown > 0}>{phoneLoading ? "Sending…" : phoneResendCooldown > 0 ? `Resend code (${phoneResendCooldown}s)` : "Resend code"}</button> : <p className="auth-help">Maximum resends reached. Request a new code later.</p>}
          <div className="button-row"><button className="button button-primary" type="submit" disabled={phoneLoading || phoneCode.length !== 4}>{phoneLoading ? "Verifying…" : "Verify new number"}</button><button className="button button-outline" type="button" onClick={() => { setPhoneStep("phone"); setPhoneCode(""); setPhoneMessage(""); }}>Change number</button></div>
        </form>)}
        {phoneMessage && <p className="auth-message" role="status">{phoneMessage}</p>}
      </section>
      {canEdit && <form className="profile-card phone-settings" onSubmit={savePassword}>
        <div className="phone-settings-heading"><h2>{hasPassword ? "Change password" : "Add a password"}</h2></div>
        {!phoneVerified && !hasPassword ? <p className="auth-help">Verify a phone number before adding a password to this Google account.</p> : <>
          {hasPassword && <label className="auth-field">Current password<PasswordInput autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required /></label>}
          <label className="auth-field">{hasPassword ? "New password" : "Password"}<PasswordInput autoComplete="new-password" minLength={8} maxLength={128} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required /></label>
          <label className="auth-field">Confirm password<PasswordInput autoComplete="new-password" minLength={8} maxLength={128} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} required /></label>
          {passwordMessage && <p className="auth-message" role="status">{passwordMessage}</p>}
          <button className="button button-primary" type="submit" disabled={passwordLoading || !newPassword || newPassword !== confirmPassword}>{passwordLoading ? "Saving password…" : hasPassword ? "Change password" : "Add password"}</button>
        </>}
      </form>}
      <InventoryManager initialItems={inventory} canEdit={canEdit} />
      <FriendManager canEdit={canEdit} />
      <section className="profile-card profile-signout-card">
        <div><strong>Sign out</strong><p>Log out of REVOK on this device.</p></div>
        <LogoutButton />
      </section>
      </div>
    </div>
  );
}
