-- Markets and languages for tracked prompts (Pro)
ALTER TABLE "TrackedPrompt" ADD COLUMN "country" TEXT,
ADD COLUMN "language" TEXT;
