-- Monthly model-only and live check budgets
ALTER TABLE "Shop" ADD COLUMN "starterPromptsAdded" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "VisibilityResult" ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'live';

CREATE TABLE "CheckUsage" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "promptId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CheckUsage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CheckUsage_key_key" ON "CheckUsage"("key");
CREATE INDEX "CheckUsage_shop_mode_createdAt_idx" ON "CheckUsage"("shop", "mode", "createdAt");
