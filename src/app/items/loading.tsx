import SiteHeader from "@/components/site/SiteHeader";
import styles from "./ItemsPage.module.css";

export default function ItemsLoading() {
  return (
    <div className="site-page">
      <SiteHeader />
      <main className={`subpage-main page-width search-items-page ${styles.itemsPage}`} aria-busy="true" aria-label="Loading item reports">
        <div className="loading-line" style={{ width: "120px", margin: "0 0 8px" }} />
        <div className="loading-line loading-title" style={{ width: "200px", margin: "0 0 12px" }} />
        <div className="loading-line loading-search" style={{ height: "46px", margin: "0 0 14px" }} />
        <div className="search-items-grid">
          {Array.from({ length: 6 }, (_, index) => (
            <article className="search-item-card report-skeleton" key={index}>
              <div className="search-item-image-wrap is-placeholder" />
              <div className="search-item-card-copy">
                <div className="loading-line" style={{ width: "86%", height: "14px", margin: "2px 0" }} />
                <div className="loading-line" style={{ width: "56%", height: "11px", margin: "2px 0" }} />
              </div>
            </article>
          ))}
        </div>
      </main>
    </div>
  );
}
