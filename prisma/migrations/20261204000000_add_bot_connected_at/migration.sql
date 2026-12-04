-- Track when the current bot session connected so the website can show real uptime.
ALTER TABLE "BotStatus" ADD COLUMN "connectedAt" TIMESTAMP(3);
