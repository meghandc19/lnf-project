import { getReturnStatusSummary } from "@/lib/claims/return-workflow";

export default function ClaimStatusBadge({
  status,
  custodyStatus,
  collectionSharedAt,
  collectionLocation,
  handedOverAt,
  receivedAt,
}: {
  status: string;
  custodyStatus?: string | null;
  collectionSharedAt?: string | null;
  collectionLocation?: string | null;
  handedOverAt?: string | null;
  receivedAt?: string | null;
}) {
  if (custodyStatus === "WITH_STEWARD" && status === "PENDING") {
    return <span className="claim-status-badge claim-status-steward">With Safe-Keeper</span>;
  }
  const normalized = status.toUpperCase();
  const tone =
    normalized === "RECOVERED"
      ? "recovered"
      : normalized === "CANCELLED" || normalized === "REJECTED"
        ? "cancelled"
        : normalized === "EXPIRED"
          ? "expired"
          : normalized === "APPROVED"
            ? "approved"
            : "pending";
  const label = getReturnStatusSummary({
    status: normalized,
    collectionSharedAt,
    collectionLocation,
    handedOverAt,
    receivedAt,
  });
  return <span className={`claim-status-badge claim-status-${tone}`}>{label}</span>;
}
