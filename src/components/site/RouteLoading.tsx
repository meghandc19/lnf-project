export default function RouteLoading({
  label,
  as = "main",
  className = "",
}: {
  label: string;
  as?: "main" | "div";
  className?: string;
}) {
  const Wrapper = as;
  return (
    <Wrapper className={`route-loading ${className}`.trim()} aria-busy="true">
      <div className="route-loading-content">
        <p className="eyebrow">REVOK</p>
        <span className="route-loading-indicator" aria-hidden="true" />
        <p role="status">Loading {label}...</p>
      </div>
    </Wrapper>
  );
}
