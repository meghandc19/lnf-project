-- AlterTable
ALTER TABLE "Claim"
ADD COLUMN "collectionLocation" VARCHAR(180),
ADD COLUMN "collectionInstructions" VARCHAR(500),
ADD COLUMN "collectionSharedAt" TIMESTAMP(3),
ADD COLUMN "approvedAt" TIMESTAMP(3),
ADD COLUMN "handedOverAt" TIMESTAMP(3),
ADD COLUMN "handedOverById" TEXT,
ADD COLUMN "receivedAt" TIMESTAMP(3),
ADD COLUMN "receivedById" TEXT;

-- CreateIndex
CREATE INDEX "Claim_lostItemId_status_idx" ON "Claim"("lostItemId", "status");

-- AlterTable
ALTER TABLE "AiObservation"
ADD COLUMN "confidenceScore" INTEGER,
ADD COLUMN "autoApproved" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "decisionReason" TEXT;

-- AlterTable
ALTER TABLE "UserReport"
ALTER COLUMN "foundItemId" DROP NOT NULL,
ADD COLUMN "lostItemId" TEXT;

-- AddForeignKey
ALTER TABLE "UserReport" ADD CONSTRAINT "UserReport_lostItemId_fkey" FOREIGN KEY ("lostItemId") REFERENCES "LostItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "SystemSetting" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SystemSetting_pkey" PRIMARY KEY ("key")
);
