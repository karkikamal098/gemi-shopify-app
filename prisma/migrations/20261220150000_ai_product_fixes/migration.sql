-- AI product fixes
CREATE TABLE "ProductFix" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "productGid" TEXT NOT NULL,
    "productTitle" TEXT NOT NULL,
    "checkKey" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "mediaGid" TEXT,
    "imageUrl" TEXT,
    "currentValue" TEXT,
    "suggestion" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "model" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "appliedAt" TIMESTAMP(3),
    CONSTRAINT "ProductFix_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ProductFix_shop_status_checkKey_idx" ON "ProductFix"("shop", "status", "checkKey");
CREATE INDEX "ProductFix_shop_productGid_idx" ON "ProductFix"("shop", "productGid");

CREATE TABLE "FixDraftUsage" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "productGid" TEXT NOT NULL,
    "checkKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FixDraftUsage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "FixDraftUsage_shop_createdAt_idx" ON "FixDraftUsage"("shop", "createdAt");
