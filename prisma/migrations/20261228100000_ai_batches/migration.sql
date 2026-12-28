-- Batch API for the regular model-only checks
CREATE TABLE "AiBatch" (
    "id" TEXT NOT NULL,
    "engine" TEXT NOT NULL,
    "providerBatchId" TEXT,
    "status" TEXT NOT NULL,
    "itemCount" INTEGER NOT NULL,
    "error" TEXT,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "AiBatch_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AiBatch_status_idx" ON "AiBatch"("status");

CREATE TABLE "AiBatchItem" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "promptId" TEXT NOT NULL,
    "engine" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "batchId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiBatchItem_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AiBatchItem_key_key" ON "AiBatchItem"("key");
CREATE INDEX "AiBatchItem_engine_status_createdAt_idx" ON "AiBatchItem"("engine", "status", "createdAt");
CREATE INDEX "AiBatchItem_batchId_idx" ON "AiBatchItem"("batchId");
CREATE INDEX "AiBatchItem_shop_idx" ON "AiBatchItem"("shop");
