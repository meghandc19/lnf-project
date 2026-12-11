import SiteFooter from "@/components/site/SiteFooter";
import SiteHeader from "@/components/site/SiteHeader";
import HomeHeroSection from "@/components/site/HomeHeroSection";
import RecommendedMatchesSection from "@/components/items/RecommendedMatchesSection";
import styles from "./HomePage.module.css";
import { getRecommendedMatchesForUser, type RecommendedMatchItem } from "@/lib/ai/recommendations";
import { requireCanBrowse } from "@/lib/auth/guards";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export default async function Home() {
  let user = null;
  let pendingHandoverCount = 0;
  let recommendedMatches: RecommendedMatchItem[] = [];
  try {
    user = await requireCanBrowse();
    if (user?.role === "REVOK_STEWARD") {
      pendingHandoverCount = await prisma.handoverRequest.count({
        where: { stewardId: user.id, status: "PENDING" },
      });
    }
    if (user) {
      recommendedMatches = await getRecommendedMatchesForUser(user.id).catch(() => []);
    }
  } catch {
    // Public navigation remains available when there is no active session.
  }

  return (
    <div className={`site-page ${styles.homePage}`}>
      <SiteHeader home />
      <main>
        <HomeHeroSection
          signedIn={Boolean(user)}
          role={user?.role ?? null}
          pendingHandoverCount={pendingHandoverCount}
        />
        <RecommendedMatchesSection
          matches={recommendedMatches}
          variant="home"
          signedIn={Boolean(user)}
        />
      </main>
      <SiteFooter />
    </div>
  );
}
