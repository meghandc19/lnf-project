-- CreateEnum
CREATE TYPE "AiTargetType" AS ENUM ('LOST_ITEM', 'FOUND_ITEM', 'REPORT_MESSAGE', 'CLAIM_MESSAGE', 'PROFILE_IMAGE');

-- CreateEnum
CREATE TYPE "AiRiskLevel" AS ENUM ('LOOKS_OK', 'NEEDS_REVIEW', 'SUSPICIOUS');

-- CreateTable
CREATE TABLE "AiObservation" (
    "id" TEXT NOT NULL,
    "targetType" "AiTargetType" NOT NULL,
    "targetId" TEXT NOT NULL,
    "userId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "riskLevel" "AiRiskLevel" NOT NULL DEFAULT 'NEEDS_REVIEW',
    "recommendation" TEXT NOT NULL DEFAULT 'NEEDS_HUMAN_REVIEW',
    "summary" TEXT NOT NULL,
    "textAnalysis" TEXT,
    "imageAnalysis" TEXT,
    "descriptionMatch" BOOLEAN,
    "aiGeneratedSuspected" BOOLEAN NOT NULL DEFAULT false,
    "inappropriateSuspected" BOOLEAN NOT NULL DEFAULT false,
    "identityDocSuspected" BOOLEAN NOT NULL DEFAULT false,
    "indicators" JSONB,
    "duplicateMatches" JSONB,
    "modelUsed" VARCHAR(80),
    "errorMessage" TEXT,
    "reviewedByAdmin" BOOLEAN NOT NULL DEFAULT false,
    "analyzedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiObservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiObservation_reviewedByAdmin_riskLevel_analyzedAt_idx" ON "AiObservation"("reviewedByAdmin", "riskLevel", "analyzedAt");

-- CreateIndex
CREATE INDEX "AiObservation_targetType_analyzedAt_idx" ON "AiObservation"("targetType", "analyzedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AiObservation_targetType_targetId_key" ON "AiObservation"("targetType", "targetId");

-- AddForeignKey
ALTER TABLE "AiObservation" ADD CONSTRAINT "AiObservation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
