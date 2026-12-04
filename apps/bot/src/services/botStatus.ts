import type { Client } from "discord.js";
import { prisma } from "../lib/db";
import { logger } from "../lib/logger";

const BOT_STATUS_ID = "primary";
const HEARTBEAT_INTERVAL_MS = 30_000;
const STALE_AFTER_MS = 90_000;
let heartbeatTimer: NodeJS.Timeout | undefined;

export async function setBotOnline(online: boolean): Promise<void> {
  const now = new Date();

  if (!online) {
    await prisma.botStatus.upsert({
      where: { id: BOT_STATUS_ID },
      create: { id: BOT_STATUS_ID, online: false, lastHeartbeatAt: null, connectedAt: null },
      update: { online: false, connectedAt: null },
    });
    return;
  }

  // Keep the original connect time while the bot stays online; start a new
  // session when the previous heartbeat is stale (for example after a crash).
  const existing = await prisma.botStatus.findUnique({ where: { id: BOT_STATUS_ID } });
  const stillConnected =
    Boolean(existing?.online && existing.connectedAt && existing.lastHeartbeatAt) &&
    now.getTime() - (existing?.lastHeartbeatAt?.getTime() ?? 0) <= STALE_AFTER_MS;
  const connectedAt = stillConnected ? existing!.connectedAt! : now;

  await prisma.botStatus.upsert({
    where: { id: BOT_STATUS_ID },
    create: { id: BOT_STATUS_ID, online: true, lastHeartbeatAt: now, connectedAt },
    update: { online: true, lastHeartbeatAt: now, connectedAt },
  });
}

export function startBotHeartbeat(client: Client): void {
  if (heartbeatTimer) return;

  const heartbeat = () => {
    void setBotOnline(client.isReady()).catch((error) =>
      logger.error("status", `Could not update the bot heartbeat: ${(error as Error).message}`, error),
    );
  };
  heartbeat();
  heartbeatTimer = setInterval(heartbeat, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref();
}
