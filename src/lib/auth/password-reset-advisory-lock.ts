type AdvisoryLockTransaction = {
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
};

export async function acquirePasswordResetAdvisoryLock(
  tx: AdvisoryLockTransaction,
  rateLimitKey: string,
) {
  await tx.$queryRaw`
    WITH lock AS MATERIALIZED (
      SELECT pg_advisory_xact_lock(hashtext(${rateLimitKey}))
    )
    SELECT 1::integer AS acquired FROM lock
  `;
}
