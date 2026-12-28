-- Feed issue report and Brand Perception
ALTER TABLE "ProductFeed" ADD COLUMN "issues" JSONB;

CREATE TABLE "BrandPerception" (
    "shop" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "summary" TEXT,
    "tone" TEXT,
    "praises" TEXT[],
    "concerns" TEXT[],
    "basedOn" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "generatedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BrandPerception_pkey" PRIMARY KEY ("shop")
);
