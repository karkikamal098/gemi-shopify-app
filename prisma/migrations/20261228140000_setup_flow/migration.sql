-- Setup flow: main market on every plan, and the store profile
ALTER TABLE "Shop" ADD COLUMN "language" TEXT,
ADD COLUMN "country" TEXT,
ADD COLUMN "setupDoneAt" TIMESTAMP(3),
ADD COLUMN "setupSkippedAt" TIMESTAMP(3);

CREATE TABLE "StoreProfile" (
    "shop" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "scan" JSONB NOT NULL,
    "sections" JSONB,
    "questions" TEXT[],
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "generatedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreProfile_pkey" PRIMARY KEY ("shop")
);
