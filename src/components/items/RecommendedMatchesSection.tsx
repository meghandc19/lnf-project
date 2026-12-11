import Image from "next/image";
import Link from "next/link";
import type { RecommendedMatchItem } from "@/lib/ai/recommendations";
import { selectHomepageRecommendations } from "./homepage-recommendations";

export default function RecommendedMatchesSection({
  matches,
  variant = "home",
  signedIn = true,
}: {
  matches: RecommendedMatchItem[];
  variant?: "home" | "dashboard";
  signedIn?: boolean;
}) {
  if (variant === "dashboard") {
    if (matches.length === 0) return null;
    return (
      <section
        className="zoro-rec-section zoro-rec-dashboard"
        aria-labelledby="recommended-matches-heading"
      >
        <div className="zoro-rec-header">
          <div>
            <p className="eyebrow">Smart item intelligence</p>
            <h2 id="recommended-matches-heading">Recommended Matches for You</h2>
            <p className="zoro-rec-sub">
              Candidate REVOK listings that look similar to your reported or saved items. Always verify item details before claiming.
            </p>
          </div>
          <Link className="button button-outline" href="/items">
            Browse all items
          </Link>
        </div>

        <div className="zoro-rec-grid">
          {matches.map((item) => (
            <article className="zoro-rec-card" key={`${item.type}-${item.id}`}>
              <Link className="zoro-rec-link" href={item.href}>
                <div className="zoro-rec-media">
                  {item.imageUrl ? (
                    <Image
                      src={item.imageUrl}
                      alt={item.title}
                      width={160}
                      height={120}
                      loading="lazy"
                      decoding="async"
                      unoptimized
                    />
                  ) : (
                    <span className="zoro-rec-placeholder" aria-hidden="true">
                      {item.type === "FOUND" ? "📦" : "🔎"}
                    </span>
                  )}
                </div>
                <div className="zoro-rec-body">
                  <div className="zoro-rec-badges">
                    <span className={`report-kind report-kind-${item.type.toLowerCase()}`}>
                      {item.type === "FOUND" ? "Found" : "Lost"}
                    </span>
                    <span className="zoro-rec-score">{item.score}% match</span>
                  </div>
                  <h3>{item.title}</h3>
                  <p className="zoro-rec-meta">
                    {item.location} · {new Date(item.occurredAt).toLocaleDateString()}
                  </p>
                  <p className="zoro-rec-reason">{item.reason}</p>
                  <small className="zoro-rec-source">Matched via {item.matchedAgainst}</small>
                </div>
              </Link>
            </article>
          ))}
        </div>
      </section>
    );
  }

  if (!signedIn) return null;

  const homepageMatches = selectHomepageRecommendations(matches);

  return (
    <section
      className="zoro-rec-section zoro-rec-home page-width"
      aria-labelledby="recommended-matches-heading"
    >
      <div className="zoro-rec-header">
        <div>
          <p className="eyebrow">SMART ITEM INTELLIGENCE</p>
          <h2 id="recommended-matches-heading">Recommended Matches for You</h2>
        </div>
      </div>

      {homepageMatches.length > 0 ? (
        <div className="zoro-rec-grid">
          {homepageMatches.map((item) => (
            <article className="zoro-rec-card" key={`${item.type}-${item.id}`}>
              <Link className="zoro-rec-link" href={item.href}>
                <div className="zoro-rec-media">
                  {item.imageUrl ? (
                    <Image
                      src={item.imageUrl}
                      alt={item.title}
                      width={144}
                      height={144}
                      loading="lazy"
                      decoding="async"
                      unoptimized
                    />
                  ) : (
                    <span className="zoro-rec-placeholder" aria-hidden="true">
                      {item.type === "FOUND" ? "📦" : "🔎"}
                    </span>
                  )}
                </div>
                <div className="zoro-rec-body">
                  <div className="zoro-rec-badges">
                    <span className={`report-kind report-kind-${item.type.toLowerCase()}`}>
                      {item.type === "FOUND" ? "Found" : "Lost"}
                    </span>
                    <span className="zoro-rec-score">{item.score}% match</span>
                  </div>
                  <h3>{item.title}</h3>
                  <p className="zoro-rec-meta">
                    {item.location} · {new Date(item.occurredAt).toLocaleDateString()}
                  </p>
                  <p className="zoro-rec-reason">{item.reason}</p>
                  <small className="zoro-rec-source">Matched via {item.matchedAgainst}</small>
                </div>
              </Link>
            </article>
          ))}
        </div>
      ) : (
        <div className="zoro-rec-empty" role="status">
          <p>
            No matching Lost or Found items yet. Report an item or add belongings to your inventory to see matches here.
          </p>
          <Link className="button button-outline button-small" href="/items">
            Search items
          </Link>
        </div>
      )}
    </section>
  );
}
