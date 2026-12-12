import { ActivityType, type Client } from "discord.js";
import { config } from "../config";
import { logger } from "../lib/logger";
import { registerGuildCommands } from "../lib/registerCommands";
import { ensureGuild } from "../lib/settings";
import { startBotHeartbeat } from "../services/botStatus";
import { startReminderWorker } from "../services/reminders";
import { startScheduledMessageWorker } from "../services/templateMessages";

export async function onReady(client: Client): Promise<void> {
  logger.info("bot", `Logged in as ${client.user?.tag ?? "unknown"}`);

  startBotHeartbeat(client);
  startScheduledMessageWorker(client);
  startReminderWorker(client);
  await applyPresence(client);

  for (const guild of client.guilds.cache.values()) {
    try {
      await registerGuildCommands(guild.id);
    } catch (error) {
      logger.error("deploy", `Could not register commands in guild ${guild.id}: ${(error as Error).message}`, error);
    }

    try {
      await ensureGuild(guild.id, guild.name, guild.ownerId, guild.iconURL(), guild.memberCount);
    } catch (error) {
      logger.warn("bot", `Could not sync guild ${guild.id}: ${(error as Error).message}`, error);
    }
  }

  logger.info("bot", `Ready - ${client.guilds.cache.size} server(s), ${client.commands.size} command(s) loaded`);
}

async function applyPresence(client: Client): Promise<void> {
  const user = client.user;
  if (!user) return;

  if (config.BOT_ACTIVITY_TYPE === "Streaming") {
    user.setActivity({
      name: config.BOT_ACTIVITY_NAME,
      state: config.BOT_ACTIVITY_STATE,
      type: ActivityType.Streaming,
      url: config.BOT_ACTIVITY_URL ?? "https://www.twitch.tv/fivem",
    });
  } else {
    user.setActivity(config.BOT_ACTIVITY_NAME, {
      state: config.BOT_ACTIVITY_STATE,
      type: ActivityType[config.BOT_ACTIVITY_TYPE] as ActivityType,
    });
  }
  user.setStatus(config.BOT_PRESENCE_STATUS);

  if (config.BOT_USERNAME && user.username !== config.BOT_USERNAME) {
    try {
      await user.setUsername(config.BOT_USERNAME);
      logger.info("bot", `Bot username changed to ${config.BOT_USERNAME}.`);
    } catch (error) {
      logger.warn("bot", `Could not change the bot username: ${(error as Error).message}`);
    }
  }

  logger.info(
    "bot",
    `Presence set to ${config.BOT_PRESENCE_STATUS} - ${config.BOT_ACTIVITY_TYPE} ${config.BOT_ACTIVITY_NAME}`,
  );
}
