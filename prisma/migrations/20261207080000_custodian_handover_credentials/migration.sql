-- AlterTable
ALTER TABLE "User" ADD COLUMN "custodyLocation" VARCHAR(180);

-- AlterTable
ALTER TABLE "FoundItem" ADD COLUMN "custodyLocation" VARCHAR(180),
ADD COLUMN "custodyReceivedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "HandoverRequest" ADD COLUMN "custodyLocationSnapshot" VARCHAR(180),
ADD COLUMN "qrTokenHash" TEXT,
ADD COLUMN "backupCodeHash" TEXT,
ADD COLUMN "credentialsExpiresAt" TIMESTAMP(3),
ADD COLUMN "credentialsUsedAt" TIMESTAMP(3),
ADD COLUMN "codeAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "codeLockedAt" TIMESTAMP(3),
ADD COLUMN "verifiedByCredential" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "HandoverRequest_qrTokenHash_key" ON "HandoverRequest"("qrTokenHash");
