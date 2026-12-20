-- CreateTable
CREATE TABLE "AiTraffic" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "source" TEXT NOT NULL,
    "visits" INTEGER NOT NULL DEFAULT 0,
    "orders" INTEGER NOT NULL DEFAULT 0,
    "revenue" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "currency" TEXT,

    CONSTRAINT "AiTraffic_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AiTraffic_shop_day_source_key" ON "AiTraffic"("shop", "day", "source");

-- CreateIndex
CREATE INDEX "AiTraffic_shop_day_idx" ON "AiTraffic"("shop", "day");
