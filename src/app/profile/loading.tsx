import SiteHeader from "@/components/site/SiteHeader";
import styles from "../dashboard/AccountPages.module.css";

export default function Loading() {
  return (
    <div className="site-page">
      <SiteHeader />
      <main className={`profile-main page-width ${styles.profilePage}`} aria-busy="true" aria-label="Loading profile settings">
        <div className="loading-line" style={{ width: "120px", height: "10px", margin: "0 0 8px" }} />
        <div className="loading-line loading-title" style={{ width: "220px", margin: "0 0 14px" }} />
        <div className="profile-card">
          <div className="loading-line" style={{ width: "60%", height: "18px", margin: "0 0 10px" }} />
          <div className="loading-line" style={{ width: "100%", height: "42px", margin: "0 0 10px" }} />
          <div className="loading-line" style={{ width: "100%", height: "42px", margin: 0 }} />
        </div>
      </main>
    </div>
  );
}
