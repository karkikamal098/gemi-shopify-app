-- Accuracy Guard: policy facts on the store check, and issues found in AI answers
ALTER TABLE "StoreCheck" ADD COLUMN "returnsAccepted" BOOLEAN,
ADD COLUMN "returnDays" INTEGER,
ADD COLUMN "freeReturns" BOOLEAN,
ADD COLUMN "freeShipping" TEXT,
ADD COLUMN "freeShippingMin" DECIMAL(14,2),
ADD COLUMN "hasRefundPolicy" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "hasShippingPolicy" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "AccuracyIssue" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "promptId" TEXT NOT NULL,
    "engine" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "productGid" TEXT,
    "productTitle" TEXT,
    "claim" TEXT NOT NULL,
    "expected" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "seenCount" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    CONSTRAINT "AccuracyIssue_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AccuracyIssue_shop_fingerprint_key" ON "AccuracyIssue"("shop", "fingerprint");
CREATE INDEX "AccuracyIssue_shop_status_idx" ON "AccuracyIssue"("shop", "status");
