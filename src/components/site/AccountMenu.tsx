"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { authClient } from "@/lib/auth-client";

type AccountMenuProps = {
  name: string;
  username: string | null;
  phoneNumber: string | null;
  image: string | null;
};

export default function AccountMenu({ name, username, phoneNumber, image }: AccountMenuProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    setLogoutError("");
    try {
      await authClient.signOut();
      setOpen(false);
      router.replace("/login");
      router.refresh();
    } catch {
      setLogoutError("Could not log out right now. Please try again.");
      setLoggingOut(false);
    }
  }

  return (
    <div className="account-menu" ref={rootRef}>
      <button
        className="header-profile"
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Open account menu"
        onClick={() => {
          setLogoutError("");
          setOpen((current) => !current);
        }}
      >
        {image ? (
          <Image src={image} width={42} height={42} alt="" unoptimized referrerPolicy="no-referrer" />
        ) : (
          <span aria-hidden="true">{name.slice(0, 1).toUpperCase() || "R"}</span>
        )}
        <span className="header-profile-name">{name}</span>
      </button>

      {open && (
        <section className="account-popover" role="dialog" aria-label="Account menu">
          <div className="account-popover-heading">
            {image ? (
              <Image src={image} width={50} height={50} alt="" unoptimized referrerPolicy="no-referrer" />
            ) : (
              <span className="account-popover-avatar" aria-hidden="true">
                {name.slice(0, 1).toUpperCase() || "R"}
              </span>
            )}
            <div className="account-popover-identity">
              <strong>{name}</strong>
              <span className="account-popover-username">
                {username ? `@${username}` : "Username not set"}
              </span>
              {phoneNumber && <span className="account-popover-phone">{phoneNumber}</span>}
            </div>
            <button
              type="button"
              className="popover-close-btn"
              aria-label="Close account menu"
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>

          <nav className="account-popover-actions" aria-label="Account options">
            <Link
              className="account-popover-item"
              href="/profile"
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z" />
              </svg>
              <span>Profile</span>
              <small>Edit profile, phone &amp; inventory</small>
            </Link>

            <button
              type="button"
              className="account-popover-item is-logout"
              onClick={() => void handleLogout()}
              disabled={loggingOut}
              aria-busy={loggingOut}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
              </svg>
              <span>{loggingOut ? "Logging out…" : "Logout"}</span>
            </button>
          </nav>

          {logoutError && (
            <p className="account-popover-error" role="alert">
              {logoutError}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
