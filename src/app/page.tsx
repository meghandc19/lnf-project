import SiteFooter from "@/components/site/SiteFooter";
import SiteHeader from "@/components/site/SiteHeader";
import HomeHeroSection from "@/components/site/HomeHeroSection";
import HomeIntro from "@/components/site/HomeIntro";
import styles from "./HomePage.module.css";
import { requireCanBrowse } from "@/lib/auth/guards";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export default async function Home() {
  let user = null;
  let pendingHandoverCount = 0;
  try {
    user = await requireCanBrowse();
    if (user?.role === "REVOK_STEWARD") {
      pendingHandoverCount = await prisma.handoverRequest.count({
        where: { stewardId: user.id, status: "PENDING" },
      });
    }
  } catch {
    // Public navigation remains available when there is no active session.
  }

  return (
    <>
      <HomeIntro />
      <div className={`site-page ${styles.homePage}`}>
        <SiteHeader home />
        <main>
          <HomeHeroSection
            signedIn={Boolean(user)}
            role={user?.role ?? null}
            pendingHandoverCount={pendingHandoverCount}
          />
        </main>
        <SiteFooter />
      </div>
    </>
  );
}
