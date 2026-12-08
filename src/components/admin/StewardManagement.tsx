"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";

type CustodyHeldItem = {
  id: string;
  title: string;
  status: string;
  custodyStatus: string | null;
  custodyLocation: string | null;
  custodyReceivedAt: string | null;
  location: string;
  images: { url: string }[];
  user: { id: string; name: string; username: string | null; phoneNumber: string | null } | null;
};

type SafeKeeper = {
  id: string;
  name: string;
  username: string | null;
  email: string | null;
  phoneNumber: string | null;
  image: string | null;
  safeKeeperName: string | null;
  custodyLocation: string | null;
  createdAt: string;
  custodyItems: CustodyHeldItem[];
};

export default function StewardManagement() {
  const [safeKeepers, setSafeKeepers] = useState<SafeKeeper[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [locations, setLocations] = useState<Record<string, string>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");

  async function load() {
    setLoading(true);
    try {
      const response = await fetch("/api/admin/stewards", { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? "Could not load Safe-Keepers.");
      const list: SafeKeeper[] = result.stewards ?? [];
      setSafeKeepers(list);
      setNames((prev) => {
        const next = { ...prev };
        for (const keeper of list) {
          next[keeper.id] = keeper.safeKeeperName ?? keeper.name;
        }
        return next;
      });
      setLocations((prev) => {
        const next = { ...prev };
        for (const keeper of list) {
          next[keeper.id] = keeper.custodyLocation ?? "";
        }
        return next;
      });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not load Safe-Keepers.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function saveSafeKeeper(keeper: SafeKeeper, assign: boolean) {
    const safeKeeperName = (names[keeper.id] ?? "").trim();
    const custodyLocation = (locations[keeper.id] ?? "").trim();
    if (assign && (safeKeeperName.length < 2 || custodyLocation.length < 2)) {
      setMessage("Enter both a Safe-Keeper display name and a collection location (at least 2 characters each).");
      return;
    }
    const actionLabel = !assign
      ? `Remove Safe-Keeper role from ${keeper.name}?`
      : `Update Safe-Keeper "${safeKeeperName}" at "${custodyLocation}"?`;
    if (!window.confirm(actionLabel)) return;

    setBusy(keeper.id);
    setMessage("");
    try {
      const response = await fetch("/api/admin/stewards", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: keeper.id,
          assign,
          ...(assign ? { safeKeeperName, custodyLocation } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? "Could not update Safe-Keeper.");
      await load();
      setMessage(assign ? "Safe-Keeper details updated." : "Safe-Keeper access removed.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update Safe-Keeper.");
    } finally {
      setBusy("");
    }
  }

  const visible = safeKeepers.filter((keeper) =>
    `${keeper.name} ${keeper.username ?? ""} ${keeper.safeKeeperName ?? ""} ${keeper.custodyLocation ?? ""}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );

  return (
    <section className="admin-steward-section">
      <div className="admin-section-heading">
        <div>
          <p className="eyebrow">Safe-Keeper network</p>
          <h2>Safe-Keeper Management ({safeKeepers.length})</h2>
          <p>
            Active Safe-Keepers are shown below. Click any Safe-Keeper&apos;s photo to inspect their personal details, held items, and finder contacts. To promote a new user, use{" "}
            <Link className="text-link" href="/admin?view=users">Registered Users → Make Safe-Keeper</Link>.
          </p>
        </div>
      </div>

      {safeKeepers.length > 0 && (
        <label>
          Filter Safe-Keepers
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, Safe-Keeper label, or location" />
        </label>
      )}

      {message && <p className="admin-action-message" role="status">{message}</p>}

      {loading ? (
        <p role="status">Loading active Safe-Keepers…</p>
      ) : visible.length === 0 ? (
        <div className="notice-card">
          <strong>No active Safe-Keepers assigned yet.</strong>
          <p>
            Go to <Link className="text-link" href="/admin?view=users">Registered Users</Link> and click <strong>Make Safe-Keeper</strong> on an active user to assign a Safe-Keeper name and collection location.
          </p>
        </div>
      ) : (
        <div className="admin-steward-list">
          {visible.map((keeper) => {
            const isExpanded = expandedId === keeper.id;
            const initials = keeper.name.trim().split(/\s+/).slice(0, 2).map((p) => p[0]?.toUpperCase()).join("") || "S";
            return (
              <article key={keeper.id} style={{ display: "grid", gap: "12px" }}>
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "12px", justifyContent: "space-between" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                    <button
                      type="button"
                      className="admin-report-submitter-avatar"
                      aria-label={`Inspect ${keeper.name}'s Safe-Keeper profile and held items`}
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedId(isExpanded ? null : keeper.id)}
                      title="Click to view personal details & held items"
                    >
                      {keeper.image ? (
                        <Image src={keeper.image} width={48} height={48} alt="" unoptimized referrerPolicy="no-referrer" />
                      ) : (
                        <span>{initials}</span>
                      )}
                    </button>
                    <div>
                      <strong>{keeper.safeKeeperName || keeper.name}</strong>
                      <span style={{ display: "block", fontSize: "13px", color: "var(--muted)" }}>
                        Account: {keeper.name}{keeper.username ? ` (@${keeper.username})` : ""} · {keeper.custodyLocation || "Location not set"}
                      </span>
                      <small style={{ color: "var(--muted)" }}>
                        Holding {keeper.custodyItems.length} item{keeper.custodyItems.length === 1 ? "" : "s"} · Click photo for details
                      </small>
                    </div>
                  </div>
                  <span className="status-chip">Safe-Keeper</span>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "flex-end" }}>
                  <label style={{ flex: "1 1 180px", display: "grid", gap: "4px", fontSize: "13px" }}>
                    Safe-Keeper display name
                    <input
                      type="text"
                      aria-label={`Safe-Keeper display name for ${keeper.name}`}
                      placeholder="e.g. Adarsh"
                      value={names[keeper.id] ?? ""}
                      onChange={(event) => setNames((prev) => ({ ...prev, [keeper.id]: event.target.value }))}
                      maxLength={120}
                      disabled={busy === keeper.id}
                    />
                  </label>
                  <label style={{ flex: "1 1 220px", display: "grid", gap: "4px", fontSize: "13px" }}>
                    Collection location
                    <input
                      type="text"
                      aria-label={`Collection location for ${keeper.name}`}
                      placeholder="e.g. Central Library, CSE Department Office"
                      value={locations[keeper.id] ?? ""}
                      onChange={(event) => setLocations((prev) => ({ ...prev, [keeper.id]: event.target.value }))}
                      maxLength={180}
                      disabled={busy === keeper.id}
                    />
                  </label>
                  <div className="button-row">
                    <button
                      className="button button-primary"
                      type="button"
                      disabled={busy === keeper.id}
                      onClick={() => void saveSafeKeeper(keeper, true)}
                    >
                      Save changes
                    </button>
                    <button
                      className="button button-outline"
                      type="button"
                      disabled={busy === keeper.id}
                      onClick={() => void saveSafeKeeper(keeper, false)}
                    >
                      Remove Safe-Keeper
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="admin-account-details" aria-label={`Admin details for ${keeper.name}`}>
                    <p>
                      <strong>Account name:</strong> {keeper.name} {keeper.username ? `(@${keeper.username})` : ""} ·{" "}
                      <strong>Email:</strong> {keeper.email ?? "Not set"} ·{" "}
                      <strong>Phone:</strong> {keeper.phoneNumber ?? "Not set"}
                    </p>
                    <p>
                      <strong>Joined:</strong> {new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date(keeper.createdAt))} ·{" "}
                      <strong>Displayed as:</strong> {keeper.custodyLocation || "Location"} — Safe-Keeper: {keeper.safeKeeperName || keeper.name}
                    </p>
                    <h4 style={{ margin: "10px 0 6px" }}>Items in Safe-Keeper Custody ({keeper.custodyItems.length})</h4>
                    {keeper.custodyItems.length === 0 ? (
                      <p>No items currently held by this Safe-Keeper.</p>
                    ) : (
                      <div style={{ display: "grid", gap: "8px" }}>
                        {keeper.custodyItems.map((item) => (
                          <div key={item.id} className="notice-card" style={{ padding: "10px 12px" }}>
                            <strong>{item.title}</strong> ({item.custodyStatus === "HANDED_OVER" || item.status === "RECOVERED" ? "Returned" : "In custody"})
                            <div style={{ fontSize: "13px", color: "var(--muted)", marginTop: "2px" }}>
                              Found at {item.location}
                              {item.custodyReceivedAt ? ` · Received ${new Date(item.custodyReceivedAt).toLocaleString()}` : ""}
                            </div>
                            {item.user && (
                              <div style={{ fontSize: "13px", marginTop: "4px" }}>
                                <strong>Shared by:</strong> {item.user.name}
                                {item.user.username ? ` (@${item.user.username})` : ""}
                                {item.user.phoneNumber ? ` · Phone: ${item.user.phoneNumber}` : " · No phone"}
                              </div>
                            )}
                            <div style={{ marginTop: "6px" }}>
                              <Link className="text-link" href={`/items/found/${encodeURIComponent(item.id)}`}>Open item page →</Link>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
