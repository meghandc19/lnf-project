import Link from "next/link";
import { redirect } from "next/navigation";
import FriendManager from "@/components/profile/FriendManager";
import SiteFooter from "@/components/site/SiteFooter";
import SiteHeader from "@/components/site/SiteHeader";
import { requireCanBrowse } from "@/lib/auth/guards";
import { prisma } from "@/lib/prisma";
import styles from "../dashboard/AccountPages.module.css";

export const dynamic = "force-dynamic";

export default async function FriendsPage() {
  let user;
  try {
    user = await requireCanBrowse();
  } catch {
    redirect("/login?callbackURL=/friends");
  }

  const recentAlerts = await prisma.notification.findMany({
    where: {
      userId: user.id,
      type: {
        in: [
          "FRIEND_LOST_REPORT",
          "FRIEND_FOUND_REPORT",
          "FRIEND_REPORT",
          "INVENTORY_POSSIBLE_MATCH",
        ],
      },
      AND: [
        {
          OR: [
            { type: { not: "INVENTORY_POSSIBLE_MATCH" } },
            { foundItem: { is: { deletedAt: null, status: "ACTIVE", moderation: "APPROVED" } } },
            { lostItem: { is: { userId: user.id, deletedAt: null, status: "ACTIVE" } } },
          ],
        },
        {
          OR: [
            { type: "INVENTORY_POSSIBLE_MATCH" },
            { lostItem: { is: { deletedAt: null, status: "ACTIVE", moderation: { not: "BLOCKED" } } } },
            { foundItem: { is: { deletedAt: null, status: "ACTIVE", moderation: { not: "BLOCKED" } } } },
          ],
        },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 15,
    select: {
      id: true,
      type: true,
      title: true,
      message: true,
      createdAt: true,
      readAt: true,
      lostItemId: true,
      foundItemId: true,
      lostItem: { select: { moderation: true, status: true, deletedAt: true } },
      foundItem: { select: { moderation: true, status: true, deletedAt: true } },
    },
  });

  return (
    <div className="site-page">
      <SiteHeader />
      <main className={`profile-main page-width ${styles.profilePage}`}>
        <div className="button-row" style={{ marginBottom: "10px" }}>
          <Link className="button button-outline" href="/dashboard">
            ← Back to Dashboard
          </Link>
          <Link className="button button-outline" href="/profile#inventory-title">
            My Personal Inventory
          </Link>
        </div>

        <p className="eyebrow">Trusted college community</p>
        <h1 className="page-title">Friends &amp; Belonging Alerts</h1>
        <p className="page-intro">
          Connect with people you trust using their exact username. Stay notified if friends report lost or found items,
          or if a found report matches personal belongings.
        </p>

        {user.status === "RESTRICTED" && (
          <div className="notice-card" role="status">
            <strong>Browsing access</strong>
            <p>Your account is restricted. You can view connections, but friend requests and edits are disabled.</p>
          </div>
        )}

        <FriendManager canEdit={user.status === "ACTIVE"} defaultSearchOpen />

        <section className="profile-card friend-alerts-card" aria-labelledby="friend-alerts-heading">
          <div className="friend-manager-heading">
            <div>
              <p className="eyebrow">Community &amp; Inventory feed</p>
              <h2 id="friend-alerts-heading">Recent Friend &amp; Match Alerts</h2>
            </div>
            <span className="status-chip">{recentAlerts.length}</span>
          </div>

          {recentAlerts.length ? (
            <ul className="friend-list">
              {recentAlerts.map((alert) => {
                const target = alert.lostItem ?? alert.foundItem;
                const canOpen = Boolean(
                  target && target.deletedAt === null && target.status === "ACTIVE" && target.moderation === "APPROVED",
                );
                const href = alert.foundItemId
                  ? `/items/found/${encodeURIComponent(alert.foundItemId)}`
                  : alert.lostItemId
                    ? `/items/lost/${encodeURIComponent(alert.lostItemId)}`
                    : "/items";
                return (
                  <li className={`friend-row${alert.readAt ? "" : " is-unread-alert"}`} key={alert.id}>
                    <div className="friend-person-copy">
                      <strong>
                        {alert.type === "FRIEND_LOST_REPORT"
                          ? "⚠ "
                          : alert.type === "FRIEND_FOUND_REPORT"
                            ? "📦 "
                            : alert.type === "INVENTORY_POSSIBLE_MATCH"
                              ? "✳ "
                              : "• "}
                        {alert.title}
                      </strong>
                      <span>{alert.message}</span>
                      <small>{alert.createdAt.toLocaleString()}</small>
                    </div>
                    <span className="friend-row-action">
                      {canOpen ? (
                        <Link className="button button-outline" href={href}>
                          Open report →
                        </Link>
                      ) : (
                        <span className="status-chip">Awaiting admin review</span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="friend-empty">No recent friend activity or inventory-match alerts yet.</p>
          )}
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
