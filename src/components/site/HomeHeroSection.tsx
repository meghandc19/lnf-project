import Link from "next/link";

function ActionIcon({ name }: { name: string }) {
  if (name === "lost") return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5M10.8 7.8v6M7.8 10.8h6"/></svg>;
  if (name === "found") return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11V5.5a1.5 1.5 0 0 1 3 0V10 4.5a1.5 1.5 0 0 1 3 0V10 5.5a1.5 1.5 0 0 1 3 0v6l.7-1.2a1.7 1.7 0 0 1 3 1.7l-2.1 4.7A6 6 0 0 1 13.1 21h-1.4a6 6 0 0 1-4.8-2.4L3.4 14a1.8 1.8 0 0 1 2.8-2.2L9 15"/></svg>;
  if (name === "handover") return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z"/></svg>;
  if (name === "admin") return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4 7v5c0 5 3.5 9.2 8 10 4.5-.8 8-5 8-10V7l-8-4Z"/><path d="m9.5 12 1.8 1.8 3.7-3.8"/></svg>;
  return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/></svg>;
}

export default function HomeHeroSection({
  signedIn,
  role = null,
  pendingHandoverCount = 0,
}: {
  signedIn: boolean;
  role?: string | null;
  pendingHandoverCount?: number;
}) {
  const isCustodian = role === "REVOK_STEWARD";
  const isAdmin = role === "ADMIN" || role === "SUPER_ADMIN";
  const hasFourthAction = isCustodian || isAdmin;
  return <section className="home-hero-section">
    <div className="home-hero-grid">
      <div className="home-hero-copy">
        <h1><span>Lost something?</span><span>Let’s find its way home.</span></h1>
        <p className="home-hero-description">A little kindness can turn a lost moment into a found connection.</p>
        <div className={`home-hero-actions${hasFourthAction ? " home-hero-actions-custodian" : ""}`}>
          <Link href="/report/lost" className="button button-primary button-large home-hero-action"><ActionIcon name="lost" /><span>Report lost</span></Link>
          <Link href="/report/found" className="button button-primary button-large home-hero-action"><ActionIcon name="found" /><span>Report found</span></Link>
          <Link href="/items" className="button button-primary button-large home-hero-action"><ActionIcon name="search" /><span>Search Items</span></Link>
          {isCustodian && (
            <Link href="/handover" className="button button-primary button-large home-hero-action">
              <ActionIcon name="handover" />
              <span>Accept Handover{pendingHandoverCount > 0 ? ` (${pendingHandoverCount})` : ""}</span>
            </Link>
          )}
          {isAdmin && (
            <Link href="/admin" className="button button-primary button-large home-hero-action">
              <ActionIcon name="admin" />
              <span>Admin Dashboard</span>
            </Link>
          )}
        </div>
        {!signedIn && <div className="home-hero-auth-boxes"><Link href="/login" className="home-hero-auth-box">Log in</Link><Link href="/register" className="home-hero-auth-box">Create Account</Link></div>}
        <p className="home-hero-note">Every lost thing deserves a way back.</p>
      </div>
    </div>
    <svg className="home-hero-wave" viewBox="0 0 1600 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 42C180 82 290 82 465 45S760 7 928 46s278 56 422 9 190-52 250-45v90H0Z" fill="currentColor"/><path d="M0 63c200-38 314 52 500 24s272-88 460-49 260 52 403 12 188-34 237-23v73H0Z" fill="currentColor" opacity=".55"/></svg>
  </section>;
}
