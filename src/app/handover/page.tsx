import { redirect } from "next/navigation";
import Link from "next/link";
import SiteFooter from "@/components/site/SiteFooter";
import SiteHeader from "@/components/site/SiteHeader";
import StewardDashboard from "@/components/claims/HandoverControls";
import { requireActiveUser } from "@/lib/auth/guards";
import styles from "../dashboard/AccountPages.module.css";

export const dynamic = "force-dynamic";

export default async function HandoverPage() {
  let user;
  try {
    user = await requireActiveUser();
  } catch {
    redirect("/login?callbackURL=/handover");
  }

  if (user.role !== "REVOK_STEWARD") {
    redirect("/dashboard");
  }

  return (
    <div className="site-page">
      <SiteHeader />
      <main className={`dashboard-main page-width ${styles.dashboardPage}`}>
        <div className="dashboard-section-heading" style={{ marginBottom: "18px" }}>
          <div>
            <p className="eyebrow">Safe-Keeper desk</p>
            <h1 className="page-title">Accept Handover</h1>
            <p>
              Verify the finder&apos;s QR code or 4-digit backup code and inspect the item before confirming physical receipt.
              {user.custodyLocation ? ` Assigned location: ${user.custodyLocation}.` : ""}
            </p>
          </div>
          <Link className="button button-outline" href="/dashboard">
            ← Back to Dashboard
          </Link>
        </div>
        <StewardDashboard autoOpenScanner />
      </main>
      <SiteFooter />
    </div>
  );
}
