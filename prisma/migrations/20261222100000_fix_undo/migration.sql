-- Undo for AI product fixes
ALTER TABLE "ProductFix" ADD COLUMN "previousValue" TEXT,
ADD COLUMN "batchId" TEXT,
ADD COLUMN "undoneAt" TIMESTAMP(3);
CREATE INDEX "ProductFix_shop_batchId_idx" ON "ProductFix"("shop", "batchId");
