"use client";

import { Fragment, useEffect, useState, type FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";

type UserRow = {
  id: string;
  name: string;
  username: string | null;
  role: "USER" | "ADMIN" | "SUPER_ADMIN" | "REVOK_STEWARD";
  status: "ACTIVE" | "RESTRICTED" | "BANNED" | "DELETED";
  safeKeeperName?: string | null;
  custodyLocation?: string | null;
  createdAt: Date | string;
};

type UserDetail = {
  image: string | null;
  email: string | null;
  phoneNumber: string | null;
  role: string;
  status: string;
  safeKeeperName?: string | null;
  custodyLocation?: string | null;
  createdAt: string;
  _count: { claims: number; lostItems: number; foundItems: number; sentReportMessages: number; ownedReportMessages: number };
  custodyItems?: Array<{
    id: string;
    title: string;
    status: string;
    custodyStatus: string | null;
    custodyLocation: string | null;
    custodyReceivedAt: string | null;
    user: { name: string; username: string | null; phoneNumber: string | null } | null;
  }>;
};

function formatRoleLabel(role: string) {
  if (role === "REVOK_STEWARD") return "Safe-Keeper";
  if (role === "ADMIN") return "Admin";
  return "User";
}

export default function AdminUserManagement({
  users,
  isSuperAdmin,
  actorEmail,
  initialStatus = "ALL",
}: {
  users: UserRow[];
  isSuperAdmin: boolean;
  actorEmail?: string;
  initialStatus?: string;
}) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState(initialStatus);
  const [roleFilter, setRoleFilter] = useState("ALL");
  const [sortBy, setSortBy] = useState("joined-newest");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalUsers, setTotalUsers] = useState(users.length);
  const [visibleUsers, setVisibleUsers] = useState(users);
  const [reloadKey, setReloadKey] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [expandedUserId, setExpandedUserId] = useState<string | null>(null);
  const [detailsByUserId, setDetailsByUserId] = useState<Record<string, UserDetail>>({});
  const [loadingDetailsId, setLoadingDetailsId] = useState<string | null>(null);
  const [assignModalUser, setAssignModalUser] = useState<UserRow | null>(null);
  const [safeKeeperDisplayName, setSafeKeeperDisplayName] = useState("");
  const [collectionLocation, setCollectionLocation] = useState("");
  const [assignError, setAssignError] = useState("");
  const router = useRouter();

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const params = new URLSearchParams();
      if (query.trim()) params.set("search", query.trim());
      if (statusFilter !== "ALL") params.set("status", statusFilter);
      if (roleFilter !== "ALL") params.set("role", roleFilter);
      params.set("page", String(page));
      params.set("sort", sortBy);
      try {
        const response = await fetch(`/api/admin/users?${params.toString()}`, { signal: controller.signal });
        if (!response.ok) throw new Error("Could not load matching accounts.");
        const result = await response.json();
        setVisibleUsers(result.users);
        setTotalPages(result.totalPages ?? 1);
        setTotalUsers(result.total ?? result.users.length);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setMessage(error instanceof Error ? error.message : "Could not load matching accounts.");
        }
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, statusFilter, roleFilter, reloadKey, page, sortBy]);

  const filtered = visibleUsers;

  async function toggleDetails(user: UserRow) {
    if (expandedUserId === user.id) {
      setExpandedUserId(null);
      return;
    }
    setExpandedUserId(user.id);
    if (detailsByUserId[user.id]) return;
    setLoadingDetailsId(user.id);
    setMessage("");
    try {
      const response = await fetch(`/api/admin/users/${user.id}`);
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? result.error ?? "Could not load account details.");
      setDetailsByUserId((details) => ({ ...details, [user.id]: result.user }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not load account details.");
      setExpandedUserId(null);
    } finally {
      setLoadingDetailsId(null);
    }
  }

  function openSafeKeeperModal(user: UserRow) {
    setAssignModalUser(user);
    setSafeKeeperDisplayName(user.safeKeeperName ?? user.name);
    setCollectionLocation(user.custodyLocation ?? "");
    setAssignError("");
    setMessage("");
  }

  async function submitSafeKeeperAssignment(event: FormEvent) {
    event.preventDefault();
    if (!assignModalUser) return;
    const trimmedName = safeKeeperDisplayName.trim();
    const trimmedLocation = collectionLocation.trim();
    if (trimmedName.length < 2 || trimmedLocation.length < 2) {
      setAssignError("Enter both a Safe-Keeper display name (e.g. Adarsh) and a collection location (e.g. Central Library).");
      return;
    }
    setBusyId(assignModalUser.id);
    setAssignError("");
    setMessage("");
    try {
      const response = await fetch("/api/admin/stewards", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: assignModalUser.id,
          assign: true,
          safeKeeperName: trimmedName,
          custodyLocation: trimmedLocation,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? result.error ?? "Could not assign Safe-Keeper.");
      const wasSafeKeeper = assignModalUser.role === "REVOK_STEWARD";
      setMessage(
        wasSafeKeeper
          ? `Safe-Keeper updated: ${trimmedLocation} — Safe-Keeper: ${trimmedName}.`
          : `${assignModalUser.name} is now an active Safe-Keeper (${trimmedLocation} — Safe-Keeper: ${trimmedName}).`,
      );
      setAssignModalUser(null);
      setDetailsByUserId((prev) => {
        const next = { ...prev };
        delete next[assignModalUser.id];
        return next;
      });
      setReloadKey((key) => key + 1);
      router.refresh();
    } catch (error) {
      setAssignError(error instanceof Error ? error.message : "Could not assign Safe-Keeper.");
    } finally {
      setBusyId(null);
    }
  }

  async function updateUser(user: UserRow, action: string) {
    const transfer = action === "TRANSFER_SUPER_ADMIN";
    const permanentDelete = action === "DELETE";
    const removeSafeKeeper = action === "USER_STEWARD";
    const label =
      action === "ADMIN"
        ? "promote this account to Admin"
        : action === "USER"
          ? "remove this Admin role"
          : removeSafeKeeper
            ? "remove Safe-Keeper access"
            : action.toLowerCase();
    if (transfer) {
      if (window.prompt(`To transfer Super Admin ownership to ${user.name}, type TRANSFER SUPER ADMIN.`) !== "TRANSFER SUPER ADMIN") return;
      if (window.prompt("Enter your signed-in email to confirm this transfer.")?.trim().toLowerCase() !== actorEmail?.trim().toLowerCase()) return;
    } else if (permanentDelete) {
      if (!window.confirm(`Permanently remove ${user.name}? Existing item reports and related account data will also be removed according to REVOK's deletion rules.`)) return;
      if (window.prompt("Type DELETE ACCOUNT to confirm permanent removal.") !== "DELETE ACCOUNT") return;
    } else if (!window.confirm(`Are you sure you want to ${label} for ${user.name}?`)) return;
    setBusyId(user.id);
    setMessage("");
    try {
      const isTransfer = transfer;
      const isSteward = removeSafeKeeper;
      const isRole = action === "ADMIN" || action === "USER";
      const response = await fetch(
        isTransfer
          ? "/api/admin/super-admin/transfer"
          : isSteward
            ? "/api/admin/stewards"
            : isRole
              ? `/api/admin/users/${user.id}/role`
              : `/api/admin/users/${user.id}`,
        {
          method: isTransfer ? "POST" : "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            isTransfer
              ? { targetUserId: user.id, confirmEmail: actorEmail, confirmPhrase: "TRANSFER SUPER ADMIN" }
              : isSteward
                ? { userId: user.id, assign: false }
                : isRole
                  ? { role: action }
                  : { action },
          ),
        },
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? result.error ?? "The request failed.");
      setMessage(removeSafeKeeper ? `Safe-Keeper access removed for ${user.name}.` : "Account updated.");
      setReloadKey((key) => key + 1);
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The request failed.");
    } finally {
      setBusyId(null);
    }
  }

  function renderUserActions(user: UserRow) {
    return (
      <div className="admin-user-actions">
        <button
          className="button button-outline"
          type="button"
          aria-expanded={expandedUserId === user.id}
          onClick={() => void toggleDetails(user)}
        >
          {expandedUserId === user.id ? "Hide details" : "View details"}
        </button>
        {user.role !== "SUPER_ADMIN" && user.status !== "DELETED" && (user.role === "USER" || user.role === "REVOK_STEWARD" || isSuperAdmin) && (
          <>
            {user.status === "ACTIVE" ? (
              <button className="button button-outline" disabled={busyId === user.id} onClick={() => void updateUser(user, "RESTRICT")}>
                Restrict
              </button>
            ) : (
              <button className="button button-outline" disabled={busyId === user.id} onClick={() => void updateUser(user, "RESTORE")}>
                {user.status === "BANNED" ? "Unban" : user.status === "RESTRICTED" ? "Unrestrict" : "Restore"}
              </button>
            )}
            {user.status !== "BANNED" && (
              <button className="button button-outline" disabled={busyId === user.id} onClick={() => void updateUser(user, "BAN")}>
                Ban
              </button>
            )}
            <button className="button button-outline" disabled={busyId === user.id} onClick={() => void updateUser(user, "DELETE")}>
              Delete
            </button>
            {isSuperAdmin && user.status === "ACTIVE" && user.role === "USER" && (
              <button className="button button-outline" disabled={busyId === user.id} onClick={() => void updateUser(user, "ADMIN")}>
                Make admin
              </button>
            )}
            {user.status === "ACTIVE" && user.role === "USER" && (
              <button className="button button-outline" disabled={busyId === user.id} onClick={() => openSafeKeeperModal(user)}>
                Make Safe-Keeper
              </button>
            )}
            {user.status === "ACTIVE" && user.role === "REVOK_STEWARD" && (
              <>
                <button className="button button-outline" disabled={busyId === user.id} onClick={() => openSafeKeeperModal(user)}>
                  Edit Safe-Keeper
                </button>
                <button className="button button-outline" disabled={busyId === user.id} onClick={() => void updateUser(user, "USER_STEWARD")}>
                  Remove Safe-Keeper
                </button>
              </>
            )}
            {isSuperAdmin && user.role === "ADMIN" && (
              <button className="button button-outline" disabled={busyId === user.id} onClick={() => void updateUser(user, "USER")}>
                Remove admin
              </button>
            )}
            {isSuperAdmin && user.status === "ACTIVE" && user.role === "ADMIN" && (
              <button className="button button-outline" disabled={busyId === user.id} onClick={() => void updateUser(user, "TRANSFER_SUPER_ADMIN")}>
                Transfer ownership
              </button>
            )}
          </>
        )}
        {isSuperAdmin && user.role === "ADMIN" && user.status === "DELETED" && (
          <button className="button button-outline" disabled={busyId === user.id} onClick={() => void updateUser(user, "USER")}>
            Remove admin
          </button>
        )}
      </div>
    );
  }

  function renderDetailsPanel(user: UserRow) {
    if (loadingDetailsId === user.id) return <p>Loading account details…</p>;
    const details = detailsByUserId[user.id];
    if (!details) return null;
    const moderationNotice =
      details.status === "RESTRICTED"
        ? "Restricted account (browsing only)"
        : details.status === "BANNED"
          ? "Banned account"
          : details.status === "DELETED"
            ? "Deleted account"
            : "Active (no restrictions)";

    return (
      <div className="admin-account-details">
        <div className="admin-user-detail-heading">
          {details.image && <Image src={details.image} width={52} height={52} alt="" unoptimized referrerPolicy="no-referrer" />}
          <div>
            <strong>{user.name}</strong>
            <span>
              {user.username ? `@${user.username}` : "No username"} · {formatRoleLabel(details.role)}
              {details.custodyLocation ? ` (${details.custodyLocation})` : ""} · {details.status}
            </span>
            <small>Joined {new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date(details.createdAt))}</small>
          </div>
        </div>
        <p><strong>Moderation status:</strong> {moderationNotice}</p>
        <p><strong>Email:</strong> {details.email ?? "Not provided"} · <strong>Phone number:</strong> {details.phoneNumber ?? "Not provided"}</p>
        {details.role === "REVOK_STEWARD" && (
          <p>
            <strong>Safe-Keeper display:</strong>{" "}
            {details.custodyLocation || "Location not set"} — Safe-Keeper: {details.safeKeeperName || user.name}
          </p>
        )}
        <div className="admin-detail-links" aria-label="User activity counts">
          <Link className="button button-outline" href={`/admin/reports?type=LOST&mode=all&userId=${encodeURIComponent(user.id)}`}>
            Lost reports ({details._count.lostItems})
          </Link>
          <Link className="button button-outline" href={`/admin/reports?type=FOUND&mode=all&userId=${encodeURIComponent(user.id)}`}>
            Found reports ({details._count.foundItems})
          </Link>
          <Link className="button button-outline" href={`/admin?view=claims&userId=${encodeURIComponent(user.id)}`}>
            Claims ({details._count.claims})
          </Link>
          <Link className="button button-outline" href={`/admin?view=messages&userId=${encodeURIComponent(user.id)}`}>
            Messages ({details._count.sentReportMessages} sent · {details._count.ownedReportMessages} received)
          </Link>
        </div>
        {details.custodyItems && details.custodyItems.length > 0 && (
          <div style={{ marginTop: "10px", display: "grid", gap: "6px" }}>
            <strong>Items held as Safe-Keeper ({details.custodyItems.length})</strong>
            {details.custodyItems.map((item) => (
              <div key={item.id} className="notice-card" style={{ padding: "8px 10px", fontSize: "13px" }}>
                <strong>{item.title}</strong> ({item.custodyStatus === "HANDED_OVER" || item.status === "RECOVERED" ? "Returned" : "In custody"})
                {item.user && (
                  <span>
                    {" "}· Shared by {item.user.name}
                    {item.user.username ? ` (@${item.user.username})` : ""}
                    {item.user.phoneNumber ? ` · Phone: ${item.user.phoneNumber}` : ""}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="admin-user-filters">
        <label>
          Search accounts
          <input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="Name or username" />
        </label>
        <label>
          Account status
          <select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setPage(1); }}>
            <option value="ALL">All statuses</option>
            <option>ACTIVE</option>
            <option>RESTRICTED</option>
            <option>BANNED</option>
            <option>DELETED</option>
          </select>
        </label>
        <label>
          Role
          <select value={roleFilter} onChange={(event) => { setRoleFilter(event.target.value); setPage(1); }}>
            <option value="ALL">All roles</option>
            <option value="USER">User</option>
            <option value="ADMIN">Admin</option>
            <option value="REVOK_STEWARD">Safe-Keeper</option>
          </select>
        </label>
        <label>
          Sort by
          <select value={sortBy} onChange={(event) => { setSortBy(event.target.value); setPage(1); }}>
            <option value="joined-newest">Date joined · newest</option>
            <option value="joined-oldest">Date joined · oldest</option>
            <option value="name">Name</option>
            <option value="username">Username</option>
          </select>
        </label>
      </div>

      {assignModalUser && (
        <div className="admin-inline-modal" role="dialog" aria-modal="true" aria-labelledby="assign-safekeeper-heading">
          <form className="admin-inline-modal-card" onSubmit={(event) => void submitSafeKeeperAssignment(event)}>
            <h3 id="assign-safekeeper-heading">
              {assignModalUser.role === "REVOK_STEWARD" ? "Edit Safe-Keeper Assignment" : "Assign Safe-Keeper"}
            </h3>
            <p className="admin-inline-modal-user">
              <strong>{assignModalUser.name}</strong>
              <span>{assignModalUser.username ? ` · @${assignModalUser.username}` : " · No username"}</span>
            </p>
            <label className="auth-field">
              Safe-Keeper display name (required)
              <input
                type="text"
                value={safeKeeperDisplayName}
                onChange={(event) => setSafeKeeperDisplayName(event.target.value)}
                placeholder="e.g. Adarsh, Library Desk Staff"
                minLength={2}
                maxLength={120}
                required
                autoFocus
              />
              <small style={{ color: "var(--muted)" }}>
                Shown under Report Found (the account&apos;s username is hidden from finders).
              </small>
            </label>
            <label className="auth-field">
              Collection location (required)
              <input
                type="text"
                value={collectionLocation}
                onChange={(event) => setCollectionLocation(event.target.value)}
                placeholder="e.g. Central Library, CSE Department Office, Main Office, AI & ML Department"
                minLength={2}
                maxLength={180}
                required
              />
            </label>
            {assignError && <p className="auth-message" role="alert">{assignError}</p>}
            <div className="button-row">
              <button className="button button-primary" type="submit" disabled={busyId === assignModalUser.id}>
                {busyId === assignModalUser.id ? "Saving..." : "Confirm Assignment"}
              </button>
              <button
                className="button button-outline"
                type="button"
                disabled={busyId === assignModalUser.id}
                onClick={() => setAssignModalUser(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      <p className="admin-list-summary">{totalUsers.toLocaleString()} accounts · page {page} of {totalPages}</p>
      <p role="status" aria-live="polite" className="admin-action-message">{message}</p>

      <div className="admin-table-wrap admin-users-desktop">
        {filtered.length === 0 ? (
          <p className="admin-empty">No accounts match those filters.</p>
        ) : (
          <table className="admin-table">
            <caption className="visually-hidden">REVOK user accounts and available account actions</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Username</th>
                <th scope="col">Role</th>
                <th scope="col">Status</th>
                <th scope="col">Joined</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((user) => (
                <Fragment key={user.id}>
                  <tr>
                    <td>{user.name}</td>
                    <td>{user.username ? `@${user.username}` : "—"}</td>
                    <td>
                      {formatRoleLabel(user.role)}
                      {user.role === "REVOK_STEWARD" && (user.custodyLocation || user.safeKeeperName) ? (
                        <small style={{ display: "block", color: "var(--muted)" }}>
                          {user.safeKeeperName ? `${user.safeKeeperName} · ` : ""}
                          {user.custodyLocation ?? ""}
                        </small>
                      ) : null}
                    </td>
                    <td>
                      <span className={`table-status status-${user.status.toLowerCase()}`}>{user.status}</span>
                    </td>
                    <td>{new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date(user.createdAt))}</td>
                    <td>{renderUserActions(user)}</td>
                  </tr>
                  {expandedUserId === user.id && (
                    <tr key={`${user.id}-details`}>
                      <td colSpan={6}>{renderDetailsPanel(user)}</td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="admin-users-mobile" aria-label="Registered users">
        {filtered.length === 0 ? (
          <p className="admin-empty">No accounts match those filters.</p>
        ) : (
          filtered.map((user) => (
            <article className="admin-user-mobile-card" key={`mobile-${user.id}`}>
              <div className="admin-user-mobile-top">
                <div>
                  <strong>{user.name}</strong>
                  <span>{user.username ? `@${user.username}` : "No username"}</span>
                </div>
                <span className={`table-status status-${user.status.toLowerCase()}`}>{user.status}</span>
              </div>
              <div className="admin-user-mobile-meta">
                <span>{formatRoleLabel(user.role)}{user.custodyLocation ? ` · ${user.custodyLocation}` : ""}</span>
                <span>Joined {new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date(user.createdAt))}</span>
              </div>
              {renderUserActions(user)}
              {expandedUserId === user.id && renderDetailsPanel(user)}
            </article>
          ))
        )}
      </div>

      {totalPages > 1 && (
        <nav className="admin-pagination" aria-label="Account pages">
          <button className="button button-outline" type="button" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>
            Previous
          </button>
          <span>Page {page} of {totalPages}</span>
          <button className="button button-outline" type="button" disabled={page >= totalPages} onClick={() => setPage((current) => current + 1)}>
            Next
          </button>
        </nav>
      )}
    </>
  );
}
