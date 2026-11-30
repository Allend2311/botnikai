import type { Message } from "discord.js";
import { prisma } from "../lib/db";

function cleanNote(value: string): string {
  return value.replace(/[\n`]/g, " ").slice(0, 160) || "Away right now";
}

export async function handleAfkActivity(message: Message): Promise<void> {
  const guild = message.guild;
  if (!guild || message.author.bot) return;

  const ownKey = { guildId_userId: { guildId: guild.id, userId: message.author.id } };
  const ownStatus = await prisma.afkStatus.findUnique({ where: ownKey });
  if (ownStatus) {
    await prisma.afkStatus.delete({ where: ownKey });
    await message
      .reply({
        content: `Welcome back <@${message.author.id}> — I removed your AFK status.`,
        allowedMentions: { parse: [] },
      })
      .catch(() => undefined);
    return;
  }

  const mentioned = [...message.mentions.users.keys()].filter(
    (userId) => userId !== message.author.id && userId !== message.client.user?.id,
  );
  if (mentioned.length === 0) return;

  const where = { guildId: guild.id, userId: { in: mentioned } };
  const statuses = await prisma.afkStatus.findMany({ where, take: 5 });
  if (statuses.length === 0) return;

  const lines = statuses.map((status) => `<@${status.userId}> is AFK: \`${cleanNote(status.message)}\``);
  const hidden = (await prisma.afkStatus.count({ where })) - statuses.length;
  if (hidden > 0) lines.push(`and ${hidden} more mentioned member(s) are AFK.`);

  await message.reply({ content: lines.join("\n"), allowedMentions: { parse: [] } }).catch(() => undefined);
}
