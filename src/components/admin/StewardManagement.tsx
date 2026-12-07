"use client";

import { useEffect, useState } from "react";

type User = {
  id: string;
  name: string;
  username: string | null;
  role: string;
  status: string;
  custodyLocation?: string | null;
};

export default function StewardManagement() {
  const [users, setUsers] = useState<User[]>([]);
  const [locations, setLocations] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [search, setSearch] = useState("");

  async function load() {
    const [regular, custodians] = await Promise.all([
      fetch("/api/admin/users?role=USER"),
      fetch("/api/admin/users?role=REVOK_STEWARD"),
    ]);
    const a = await regular.json();
    const b = await custodians.json();
    const combined: User[] = [...(a.users ?? []), ...(b.users ?? [])];
    setUsers(combined);
    setLocations((prev) => {
      const next = { ...prev };
      for (const user of combined) {
        if (next[user.id] === undefined) {
          next[user.id] = user.custodyLocation ?? "";
        }
      }
      return next;
    });
  }

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function saveCustodian(user: User, assign: boolean) {
    const location = (locations[user.id] ?? "").trim();
    if (assign && location.length < 2) {
      setMessage("Enter an assigned custody location (e.g. Central Library, CSE Department Office) before assigning.");
      return;
    }
    const actionLabel = !assign
      ? `Revoke Custodian role from ${user.name}?`
      : user.role === "REVOK_STEWARD"
        ? `Update custody location for ${user.name} to "${location}"?`
        : `Assign Custodian role to ${user.name} at "${location}"?`;
    if (!window.confirm(actionLabel)) return;

    setBusy(user.id);
    setMessage("");
    try {
      const response = await fetch("/api/admin/stewards", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: user.id,
          assign,
          ...(assign ? { custodyLocation: location } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message);
      await load();
      setMessage(
        !assign
          ? "Custodian access revoked."
          : user.role === "REVOK_STEWARD"
            ? "Custody location updated."
            : "Custodian access assigned.",
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update Custodian access.");
    } finally {
      setBusy("");
    }
  }

  const visible = users.filter((user) =>
    `${user.name} ${user.username ?? ""} ${user.custodyLocation ?? ""}`.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <section className="admin-steward-section">
      <div className="admin-section-heading">
        <div>
          <p className="eyebrow">Custody network</p>
          <h2>Custodian Management</h2>
          <p>Assign REVOK Custodian custody access and physical collection locations to active user accounts.</p>
        </div>
      </div>
      <label>
        Find a user
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name, username, or location" />
      </label>
      <div className="admin-steward-list">
        {visible.map((user) => {
          const isCustodian = user.role === "REVOK_STEWARD";
          return (
            <article key={user.id} style={{ flexWrap: "wrap", gap: "10px" }}>
              <div>
                <strong>{user.name}</strong>
                <span>
                  {user.username ? `@${user.username}` : "No username"} · {user.status.toLowerCase()}
                  {user.custodyLocation ? ` · ${user.custodyLocation}` : ""}
                </span>
              </div>
              <span className="status-chip">{isCustodian ? "Custodian" : "User"}</span>
              <input
                type="text"
                aria-label={`Custody location for ${user.name}`}
                placeholder="e.g. Central Library, Main Reception"
                value={locations[user.id] ?? ""}
                onChange={(event) => setLocations((prev) => ({ ...prev, [user.id]: event.target.value }))}
                maxLength={180}
                disabled={busy === user.id || user.status !== "ACTIVE"}
                style={{ minWidth: "220px", flex: "1 1 220px" }}
              />
              <div className="button-row">
                <button
                  className="button button-primary"
                  type="button"
                  disabled={busy === user.id || user.status !== "ACTIVE"}
                  onClick={() => void saveCustodian(user, true)}
                >
                  {isCustodian ? "Save location" : "Assign Custodian"}
                </button>
                {isCustodian && (
                  <button
                    className="button button-outline"
                    type="button"
                    disabled={busy === user.id || user.status !== "ACTIVE"}
                    onClick={() => void saveCustodian(user, false)}
                  >
                    Revoke Custodian
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
