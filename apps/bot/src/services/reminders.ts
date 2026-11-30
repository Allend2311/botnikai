import type { Client } from "discord.js";
import { prisma } from "../lib/db";
import { logger } from "../lib/logger";

let reminderTimer: ReturnType<typeof setInterval> | undefined;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function startReminderWorker(client: Client): void {
  if (reminderTimer) return;

  const processDueReminders = async () => {
    if (!client.isReady()) return;

    const due = await prisma.reminder.findMany({
      where: { status: "PENDING", dueAt: { lte: new Date() } },
      orderBy: { dueAt: "asc" },
      take: 25,
    });

    for (const reminder of due) {
      const claimed = await prisma.reminder.updateMany({
        where: { id: reminder.id, status: "PENDING" },
        data: { status: "SENDING", error: null },
      });
      if (claimed.count !== 1) continue;

      try {
        const embed = {
          title: "Reminder",
          color: 0x6366f1,
          description: reminder.message,
          footer: { text: "GuardBot" },
          timestamp: new Date().toISOString(),
        };

        const guild = await client.guilds.fetch(reminder.guildId).catch(() => null);
        const channel = await guild?.channels.fetch(reminder.channelId).catch(() => null);
        if (channel && channel.isTextBased() && "send" in channel) {
          await channel.send({
            content: `<@${reminder.userId}>`,
            embeds: [embed],
            allowedMentions: { users: [reminder.userId] },
          });
        } else {
          const user = await client.users.fetch(reminder.userId);
          await user.send({ embeds: [embed] });
        }

        await prisma.reminder.update({
          where: { id: reminder.id },
          data: { status: "SENT", sentAt: new Date(), error: null },
        });
      } catch (error) {
        const message = errorMessage(error);
        await prisma.reminder.update({
          where: { id: reminder.id },
          data: { status: "FAILED", error: message.slice(0, 2000) },
        });
        logger.error("reminders", `Could not send reminder ${reminder.id}: ${message}`, error);
      }
    }
  };

  const run = () => {
    void processDueReminders().catch((error) =>
      logger.error("reminders", `Reminder worker failed: ${errorMessage(error)}`, error),
    );
  };

  void prisma.reminder
    .updateMany({ where: { status: "SENDING" }, data: { status: "PENDING" } })
    .then(run)
    .catch((error) => logger.error("reminders", `Could not recover reminders: ${errorMessage(error)}`, error));

  reminderTimer = setInterval(run, 15_000);
  reminderTimer.unref();
}
