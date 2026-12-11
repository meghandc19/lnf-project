"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

type FriendUser = { id: string; name: string; username: string | null; image: string | null };
type FriendActivityReport = {
  id: string;
  type: "LOST" | "FOUND";
  title: string;
  category: string;
  location: string;
  occurredAt: string;
};
type FriendshipState = {
  friendshipId: string;
  acceptedAt: string | null;
  user: FriendUser;
  activity: {
    lostCount: number;
    foundCount: number;
    pendingCount: number;
    reports: FriendActivityReport[];
  };
};
type SearchUser = {
  id: string;
  name: string;
  username: string | null;
  image: string | null;
  relationship: "NONE" | "PENDING_SENT" | "PENDING_RECEIVED" | "ACCEPTED";
  friendshipId: string | null;
};
type FriendRequest = { id: string; user: FriendUser; createdAt: string };

function Person({ user }: { user: FriendUser }) {
  return (
    <span className="friend-person-wrap">
      {user.image ? (
        <Image
          className="friend-avatar"
          src={user.image}
          width={44}
          height={44}
          alt=""
          unoptimized
          referrerPolicy="no-referrer"
        />
      ) : (
        <span className="friend-avatar friend-avatar-placeholder" aria-hidden="true">
          {(user.name || user.username || "R").slice(0, 1).toUpperCase()}
        </span>
      )}
      <span className="friend-person-copy">
        <strong>{user.name || (user.username ? `@${user.username}` : "REVOK member")}</strong>
        <small>{user.username ? `@${user.username}` : "REVOK member"}</small>
      </span>
    </span>
  );
}

export default function FriendManager({
  canEdit,
  defaultSearchOpen = false,
}: {
  canEdit: boolean;
  defaultSearchOpen?: boolean;
}) {
  const [friends, setFriends] = useState<FriendshipState[]>([]);
  const [incoming, setIncoming] = useState<FriendRequest[]>([]);
  const [outgoing, setOutgoing] = useState<FriendRequest[]>([]);
  const [receiveFriendInventoryAlerts, setReceiveFriendInventoryAlerts] = useState(false);

  const [openSearch, setOpenSearch] = useState(defaultSearchOpen);
  const [query, setQuery] = useState("");
  const [searchResult, setSearchResult] = useState<SearchUser | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchMessage, setSearchMessage] = useState("");
  const [searching, setSearching] = useState(false);

  const [expandedFriendId, setExpandedFriendId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState("");
  const [message, setMessage] = useState("");

  const fetchFriendsSnapshot = useCallback(async () => {
    const response = await fetch("/api/account/friends", { cache: "no-store" });
    const data = await response.json();
    return { ok: response.ok, data };
  }, []);

  const loadFriends = useCallback(async () => {
    try {
      const { ok, data } = await fetchFriendsSnapshot();
      if (!ok) {
        setMessage(data.message ?? "Your Friends section could not be loaded.");
        return;
      }
      setFriends(data.friends ?? []);
      setIncoming(data.incoming ?? []);
      setOutgoing(data.outgoing ?? []);
      setReceiveFriendInventoryAlerts(Boolean(data.receiveFriendInventoryAlerts));
    } catch {
      setMessage("Your Friends section could not be loaded.");
    }
  }, [fetchFriendsSnapshot]);

  useEffect(() => {
    let active = true;
    fetchFriendsSnapshot()
      .then(({ ok, data }) => {
        if (!active) return;
        if (!ok) {
          setMessage(data.message ?? "Your Friends section could not be loaded.");
          return;
        }
        setFriends(data.friends ?? []);
        setIncoming(data.incoming ?? []);
        setOutgoing(data.outgoing ?? []);
        setReceiveFriendInventoryAlerts(Boolean(data.receiveFriendInventoryAlerts));
      })
      .catch(() => {
        if (active) setMessage("Your Friends section could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [fetchFriendsSnapshot]);

  async function submitExactSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = query.trim();
    setMessage("");
    setSearchMessage("");
    setSearchResult(null);
    if (!trimmed) {
      setHasSearched(false);
      return;
    }

    setSearching(true);
    setHasSearched(true);
    try {
      const response = await fetch(`/api/account/friends/search?q=${encodeURIComponent(trimmed)}`, {
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) {
        setSearchMessage(data.message ?? "Could not search this username.");
        return;
      }
      if (data.exactMatchRequired) {
        setSearchMessage("Enter a complete exact username (4–8 letters, numbers, underscores, or @).");
        return;
      }
      if (data.selfMatch) {
        setSearchMessage(data.message ?? "You cannot add yourself as a friend.");
        return;
      }
      if (!data.user) {
        setSearchMessage("No user found with this username.");
        return;
      }
      setSearchResult(data.user as SearchUser);
    } catch {
      setSearchMessage("Could not reach REVOK. Please try again.");
    } finally {
      setSearching(false);
    }
  }

  async function sendRequest(person: SearchUser) {
    if (!person.username) return;
    setBusyId(person.id);
    setMessage("");
    try {
      const response = await fetch("/api/account/friends", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: person.username }),
      });
      const data = await response.json();
      if (!response.ok) {
        setMessage(data.message ?? "Could not send the friend request.");
        return;
      }
      setSearchResult((prev) => (prev && prev.id === person.id ? { ...prev, relationship: "PENDING_SENT" } : prev));
      setMessage(data.message ?? "Friend request sent.");
      await loadFriends();
    } catch {
      setMessage("Could not reach REVOK. Please try again.");
    } finally {
      setBusyId("");
    }
  }

  async function decide(id: string, action: "accept" | "reject" | "cancel") {
    setBusyId(id);
    setMessage("");
    try {
      const response = await fetch(`/api/account/friends/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await response.json();
      if (!response.ok) {
        setMessage(data.message ?? "Could not update the friend request.");
        return;
      }
      if (action === "accept") setMessage("Friend request accepted.");
      await loadFriends();
    } catch {
      setMessage("Could not reach REVOK. Please try again.");
    } finally {
      setBusyId("");
    }
  }

  async function removeFriend(friend: FriendshipState) {
    if (
      !window.confirm(
        `Remove ${friend.user.name || `@${friend.user.username ?? "this user"}`} from your Friend Circle?`,
      )
    ) {
      return;
    }
    setBusyId(friend.friendshipId);
    setMessage("");
    try {
      const response = await fetch(`/api/account/friends/${encodeURIComponent(friend.friendshipId)}`, {
        method: "DELETE",
      });
      const data = await response.json();
      if (!response.ok) {
        setMessage(data.message ?? "Could not remove this friend.");
        return;
      }
      setMessage("Removed from your Friend Circle.");
      await loadFriends();
    } catch {
      setMessage("Could not reach REVOK. Please try again.");
    } finally {
      setBusyId("");
    }
  }

  async function toggleInventoryAlerts(nextValue: boolean) {
    setBusyId("pref-alerts");
    setMessage("");
    try {
      const response = await fetch("/api/account/friends", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ receiveFriendInventoryAlerts: nextValue }),
      });
      const data = await response.json();
      if (!response.ok) {
        setMessage(data.message ?? "Could not update notification preference.");
        return;
      }
      setReceiveFriendInventoryAlerts(Boolean(data.receiveFriendInventoryAlerts));
      setMessage(
        data.receiveFriendInventoryAlerts
          ? "Friend inventory-match alerts enabled."
          : "Friend inventory-match alerts turned off.",
      );
    } catch {
      setMessage("Could not reach REVOK. Please try again.");
    } finally {
      setBusyId("");
    }
  }

  return (
    <section className="profile-card friend-manager" aria-labelledby="friends-heading">
      <div className="friend-manager-heading">
        <div>
          <p className="eyebrow">Trusted community</p>
          <h2 id="friends-heading">
            Friend Circle <span>{friends.length}</span>
          </h2>
          <p>
            Connect using exact usernames only. Accepted friends get alerts when you report lost or found belongings.
            Phone numbers and emails are never shared.
          </p>
        </div>
        {canEdit && (
          <button
            className="button button-outline"
            type="button"
            aria-expanded={openSearch}
            onClick={() => {
              setOpenSearch((val) => !val);
              setSearchMessage("");
              setMessage("");
            }}
          >
            {openSearch ? "Close search" : "Add Friend"}
          </button>
        )}
      </div>

      {canEdit && (
        <label className="friend-alert-pref">
          <input
            type="checkbox"
            checked={receiveFriendInventoryAlerts}
            disabled={busyId === "pref-alerts"}
            onChange={(e) => void toggleInventoryAlerts(e.target.checked)}
          />
          <span>
            <strong>Allow friends to receive my inventory-match alerts</strong>
            <small>
              When enabled, your accepted friends receive a minimal alert if an approved found item may match something in
              your inventory so they can notify you right away. Serial numbers stay private.
            </small>
          </span>
        </label>
      )}

      {openSearch && canEdit && (
        <form className="friend-search-panel" onSubmit={(e) => void submitExactSearch(e)}>
          <label className="auth-field">
            Exact username lookup
            <div className="friend-search-row">
              <input
                value={query}
                maxLength={12}
                autoComplete="off"
                placeholder="Enter exact username (e.g. adarsh)"
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSearchResult(null);
                  setSearchMessage("");
                  setHasSearched(false);
                }}
              />
              <button className="button button-primary" type="submit" disabled={searching || !query.trim()}>
                {searching ? "Searching…" : "Find"}
              </button>
            </div>
          </label>
          <p className="field-hint">
            Only complete, exact usernames return a match. Partial usernames and autocomplete lists are disabled for privacy.
          </p>

          {searchMessage && (
            <p className="friend-feedback" role="status">
              {searchMessage}
            </p>
          )}

          {hasSearched && !searching && searchResult && (
            <div className="friend-search-card friend-row">
              <Person user={searchResult} />
              <span className="friend-row-action">
                {searchResult.relationship === "NONE" ? (
                  <button
                    className="button button-primary"
                    type="button"
                    disabled={busyId === searchResult.id}
                    onClick={() => void sendRequest(searchResult)}
                  >
                    {busyId === searchResult.id ? "Sending…" : "Add Friend"}
                  </button>
                ) : searchResult.relationship === "PENDING_SENT" ? (
                  <span className="status-chip">Request Sent</span>
                ) : searchResult.relationship === "PENDING_RECEIVED" ? (
                  <span className="status-chip">Pending — Accept below</span>
                ) : (
                  <span className="verified-chip">Friends</span>
                )}
              </span>
            </div>
          )}
        </form>
      )}

      {incoming.length > 0 && (
        <div className="friend-request-group">
          <h3>
            Incoming Requests <span>{incoming.length}</span>
          </h3>
          <ul className="friend-list">
            {incoming.map((request) => (
              <li className="friend-row" key={request.id}>
                <Person user={request.user} />
                <span className="friend-row-action">
                  <button
                    className="button button-primary"
                    type="button"
                    disabled={busyId === request.id}
                    onClick={() => void decide(request.id, "accept")}
                  >
                    Accept
                  </button>
                  <button
                    className="button button-outline"
                    type="button"
                    disabled={busyId === request.id}
                    onClick={() => void decide(request.id, "reject")}
                  >
                    Decline
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {outgoing.length > 0 && (
        <div className="friend-request-group">
          <h3>
            Sent Requests <span>{outgoing.length}</span>
          </h3>
          <ul className="friend-list">
            {outgoing.map((request) => (
              <li className="friend-row" key={request.id}>
                <Person user={request.user} />
                <span className="friend-row-action">
                  <span className="status-chip">Request Sent</span>
                  <button
                    className="button button-outline"
                    type="button"
                    disabled={busyId === request.id}
                    onClick={() => void decide(request.id, "cancel")}
                  >
                    Cancel
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="friend-request-group">
        <h3>
          Connected Friends <span>{friends.length}</span>
        </h3>
        {friends.length > 0 ? (
          <ul className="friend-list accepted-friends">
            {friends.map((friend) => {
              const isExpanded = expandedFriendId === friend.friendshipId;
              const { lostCount, foundCount, pendingCount, reports } = friend.activity;
              return (
                <li className="friend-circle-item" key={friend.friendshipId}>
                  <div className="friend-row">
                    <Person user={friend.user} />
                    <div className="friend-activity-badges">
                      {lostCount > 0 && (
                        <span
                          className="friend-activity-badge is-lost"
                          aria-label={`${friend.user.name} has ${lostCount} active lost report${lostCount === 1 ? "" : "s"}`}
                        >
                          <span aria-hidden="true">⚠</span> {lostCount} Lost
                        </span>
                      )}
                      {foundCount > 0 && (
                        <span
                          className="friend-activity-badge is-found"
                          aria-label={`${friend.user.name} has ${foundCount} active found report${foundCount === 1 ? "" : "s"}`}
                        >
                          <span aria-hidden="true">📦</span> {foundCount} Found
                        </span>
                      )}
                      {lostCount === 0 && foundCount === 0 && (
                        <span className="friend-activity-badge is-idle">
                          No public active reports{pendingCount > 0 ? " · Pending review" : ""}
                        </span>
                      )}
                    </div>
                    <span className="friend-row-action">
                      {reports.length > 0 && (
                        <button
                          type="button"
                          className="button button-outline"
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedFriendId((cur) => (cur === friend.friendshipId ? null : friend.friendshipId))
                          }
                        >
                          {isExpanded ? "Hide activity" : `View activity (${reports.length})`}
                        </button>
                      )}
                      {canEdit && (
                        <button
                          className="button button-outline friend-remove"
                          type="button"
                          disabled={busyId === friend.friendshipId}
                          onClick={() => void removeFriend(friend)}
                        >
                          {busyId === friend.friendshipId ? "Removing…" : "Remove Friend"}
                        </button>
                      )}
                    </span>
                  </div>

                  {isExpanded && reports.length > 0 && (
                    <div className="friend-activity-drawer" aria-label={`Public reports by ${friend.user.name}`}>
                      {reports.map((report) => (
                        <Link
                          key={`${report.type}-${report.id}`}
                          href={`/items/${report.type.toLowerCase()}/${encodeURIComponent(report.id)}`}
                          className="friend-activity-link"
                        >
                          <span className={`report-kind report-kind-${report.type.toLowerCase()}`}>
                            {report.type === "LOST" ? "Lost" : "Found"}
                          </span>
                          <strong>{report.title}</strong>
                          <small>
                            {report.category} · {report.location} · {new Date(report.occurredAt).toLocaleDateString()}
                          </small>
                        </Link>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="friend-empty">No friends connected yet. Use Add Friend above with an exact username.</p>
        )}
      </div>

      {message && (
        <p className="auth-message friend-feedback" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
