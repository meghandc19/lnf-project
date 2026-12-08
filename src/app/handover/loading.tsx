import SiteHeader from "@/components/site/SiteHeader";
import styles from "../dashboard/AccountPages.module.css";

export default function Loading() {
  return (
    <div className="site-page">
      <SiteHeader />
      <main className={`dashboard-main page-width ${styles.dashboardPage}`} aria-busy="true" aria-label="Loading Safe-Keeper desk">
        <div className="loading-line" style={{ width: "120px", height: "10px", margin: "0 0 8px" }} />
        <div className="loading-line loading-title" style={{ width: "220px", margin: "0 0 14px" }} />
        <div className="dashboard-sent-hint">
          <div className="loading-line" style={{ width: "60%", height: "18px", margin: "0 0 10px" }} />
          <div className="loading-line" style={{ width: "100%", height: "180px", margin: 0, borderRadius: "12px" }} />
        </div>
      </main>
    </div>
  );
}
