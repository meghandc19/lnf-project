import { redirect } from "next/navigation";
import Link from "next/link";
import SiteHeader from "@/components/site/SiteHeader";
import SiteFooter from "@/components/site/SiteFooter";
import ConversationList, { type ConversationEntry } from "@/components/claims/ConversationList";
import { requireCanBrowse } from "@/lib/auth/guards";
import { prisma } from "@/lib/prisma";
import styles from "../AccountPages.module.css";

export const dynamic = "force-dynamic";

type View = "sent" | "received";

export default async function DashboardClaimsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  let user;
  try {
    user = await requireCanBrowse();
  } catch {
    redirect("/login");
  }

  const activeParticipation = { is: { participants: { some: { userId: user.id, deletedAt: null } } } };
  const sentWhere = {
    userId: user.id,
    conversation: activeParticipation,
    OR: [
      { foundItem: { is: { userId: { not: user.id } } } },
      { lostItem: { is: { userId: { not: user.id } } } },
    ],
  };
  const receivedWhere = {
    userId: { not: user.id },
    conversation: activeParticipation,
    OR: [
      { foundItem: { is: { OR: [{ userId: user.id }, { custodianId: user.id }] } } },
      { lostItem: { is: { userId: user.id } } },
    ],
  };

  const [sentCount, receivedCount] = await Promise.all([
    prisma.claim.count({ where: sentWhere }),
    prisma.claim.count({ where: receivedWhere }),
  ]);

  const requestedView = (await searchParams).view;
  const view: View =
    requestedView === "received"
      ? "received"
      : requestedView === "sent"
        ? "sent"
        : receivedCount > 0 && sentCount === 0
          ? "received"
          : "sent";

  const rows = await prisma.claim.findMany({
    where: view === "sent" ? sentWhere : receivedWhere,
    orderBy: { updatedAt: "desc" },
    take: 100,
    select: {
      id: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      collectionSharedAt: true,
      collectionLocation: true,
      handedOverAt: true,
      receivedAt: true,
      user: { select: { name: true, username: true, image: true } },
      foundItem: {
        select: {
          id: true,
          title: true,
          location: true,
          custodyStatus: true,
          images: { take: 1, select: { url: true } },
          user: { select: { name: true, username: true, image: true } },
        },
      },
      lostItem: {
        select: {
          id: true,
          title: true,
          location: true,
          images: { take: 1, select: { url: true } },
          user: { select: { name: true, username: true, image: true } },
        },
      },
      conversation: {
        select: {
          messages: {
            where: { deletedAt: null },
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { content: true, createdAt: true, senderId: true },
          },
          participants: {
            where: { userId: user.id, deletedAt: null },
            select: { lastReadAt: true },
          },
        },
      },
    },
  });

  const conversations: ConversationEntry[] = rows.flatMap((claim) => {
    const targetItem = claim.foundItem ?? claim.lostItem;
    const itemType = claim.foundItem ? ("FOUND" as const) : ("LOST" as const);
    if (!targetItem || !claim.conversation) return [];
    const other = view === "sent" ? targetItem.user : claim.user;
    if (!other) return [];
    const lastMessage = claim.conversation.messages[0];
    const lastReadAt = claim.conversation.participants[0]?.lastReadAt ?? null;
    return [
      {
        id: claim.id,
        status: claim.status,
        createdAt: claim.createdAt.toISOString(),
        updatedAt: claim.updatedAt.toISOString(),
        collectionSharedAt: claim.collectionSharedAt?.toISOString() ?? null,
        collectionLocation: claim.collectionLocation ?? null,
        handedOverAt: claim.handedOverAt?.toISOString() ?? null,
        receivedAt: claim.receivedAt?.toISOString() ?? null,
        itemType,
        item: {
          id: targetItem.id,
          title: targetItem.title,
          location: targetItem.location,
          custodyStatus: claim.foundItem?.custodyStatus ?? null,
          image: targetItem.images[0]?.url ?? null,
        },
        other,
        lastMessage: lastMessage
          ? {
              content: lastMessage.content,
              createdAt: lastMessage.createdAt.toISOString(),
              senderId: lastMessage.senderId,
            }
          : null,
        lastReadAt: lastReadAt?.toISOString() ?? null,
        viewerId: user.id,
      },
    ];
  });

  return (
    <div className="site-page">
      <SiteHeader />
      <main className={`dashboard-main page-width claims-hub-page ${styles.claimsPage}`}>
        <Link className="button button-outline" href="/dashboard">
          ← Dashboard
        </Link>
        <p className="eyebrow">Return requests &amp; conversations</p>
        <h1 className="page-title">
          {view === "received" ? "Requests Received" : "Requests Sent"}
        </h1>
        <p className="page-intro">
          {view === "received"
            ? "Requests from people claiming or coordinating return for items you reported."
            : "Return requests you have submitted for items reported by others."}
        </p>

        <nav className="claim-list-switch" aria-label="Return request lists">
          <Link
            className={view === "received" ? "is-current" : ""}
            href="/dashboard/claims?view=received"
          >
            Requests Received ({receivedCount})
          </Link>
          <Link
            className={view === "sent" ? "is-current" : ""}
            href="/dashboard/claims?view=sent"
          >
            Requests Sent ({sentCount})
          </Link>
        </nav>

        <ConversationList
          initialItems={conversations}
          emptyText={
            view === "received"
              ? "No return requests have been received for your reports yet."
              : "Return requests you send for others' items will appear here."
          }
        />
      </main>
      <SiteFooter />
    </div>
  );
}
