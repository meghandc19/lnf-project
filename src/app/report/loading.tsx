import SiteHeader from "@/components/site/SiteHeader";
import styles from "./[type]/ReportPage.module.css";

export default function Loading() {
  return (
    <div className="site-page">
      <SiteHeader />
      <main className={`subpage-main page-width ${styles.reportPage}`} aria-busy="true" aria-label="Loading report form">
        <div className="loading-line" style={{ width: "130px", height: "10px", margin: "0 0 8px" }} />
        <div className="loading-line loading-title" style={{ width: "240px", margin: "0 0 14px" }} />
        <div className="found-form-section">
          <div className="loading-line" style={{ width: "45%", height: "16px", margin: "0 0 8px" }} />
          <div className="loading-line" style={{ width: "100%", height: "44px", margin: "0 0 8px" }} />
          <div className="loading-line" style={{ width: "100%", height: "44px", margin: 0 }} />
        </div>
      </main>
    </div>
  );
}
