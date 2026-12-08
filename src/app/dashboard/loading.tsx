import SiteHeader from "@/components/site/SiteHeader";
import styles from "./AccountPages.module.css";

export default function Loading() {
  return (
    <div className="site-page">
      <SiteHeader />
      <main className={`dashboard-main page-width ${styles.dashboardPage}`} aria-busy="true" aria-label="Loading dashboard">
        <section className="dashboard-user-header">
          <div className="dashboard-user-avatar" style={{ background: "#edf2ed" }} />
          <div className="dashboard-user-copy">
            <div className="loading-line" style={{ width: "110px", height: "10px", margin: "2px 0" }} />
            <div className="loading-line" style={{ width: "170px", height: "20px", margin: "4px 0" }} />
            <div className="loading-line" style={{ width: "130px", height: "12px", margin: "2px 0" }} />
          </div>
        </section>
        <section className="dashboard-stats">
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} style={{ padding: "14px 10px", border: "1px solid var(--line)", borderRadius: "12px", background: "#fff" }}>
              <div className="loading-line" style={{ width: "70%", height: "11px", margin: "0 0 8px" }} />
              <div className="loading-line" style={{ width: "40%", height: "26px", margin: 0 }} />
            </div>
          ))}
        </section>
        <div className="dashboard-sent-hint">
          <div className="loading-line" style={{ width: "55%", height: "16px", margin: "0 0 8px" }} />
          <div className="loading-line" style={{ width: "90%", height: "13px", margin: 0 }} />
        </div>
      </main>
    </div>
  );
}
