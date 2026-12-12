import {
  EmbedBuilder,
  GuildMember,
  PermissionFlagsBits,
  type Message,
  type MessageReaction,
  type PartialMessageReaction,
  type PartialUser,
  type User,
} from "discord.js";
import { logger } from "../lib/logger";
import { prisma } from "../lib/db";
import { checkMessage } from "../services/automod";
import { addWarning, recordCase } from "../services/moderation";
import { getCachedConfig } from "../lib/settings";
import { handleAfkActivity } from "../services/afk";
import { updateStickyMessage } from "../services/templateMessages";
import { enqueueTracks, getQueueInfo, pause, previous, resolveTracks, resume, skip, stop } from "../services/music";

async function handleViolation(message: Message, violation: NonNullable<Awaited<ReturnType<typeof checkMessage>>>): Promise<void> {
  const guild = message.guild;
  if (!guild) return;

  const { automod } = await getCachedConfig(guild.id);
  const member = message.member;

  // The message is always removed for the filtered categories.
  try {
    await message.delete();
  } catch {
    /* the message may have been deleted already */
  }

  // Keep the removed text as a labelled training sample for the owner's
  // moderation classifier. Empty messages (e.g. mention-only spam) are skipped.
  const sampleText = (message.content ?? "").trim();
  if (sampleText) {
    await prisma.moderationSample
      .create({
        data: {
          guildId: guild.id,
          label: violation.kind,
          content: sampleText.slice(0, 2000),
          source: "AUTOMOD",
        },
      })
      .catch((error) => logger.warn("automod", `Could not store a training sample: ${(error as Error).message}`));
  }

  let escalation = "";
  let memberId = message.author.id;

  if (violation.action === "WARN") {
    const count = await addWarning(guild.id, message.author.id, guild.client.user!.id, violation.reason);
    escalation = `Warning #${count}`;

    if (count >= automod.warnLimit) {
      try {
        await member?.timeout(automod.timeoutMinutes * 60_000, `Auto-mod escalation: ${violation.reason}`);
        escalation += ` - timed out for ${automod.timeoutMinutes} minute(s)`;
      } catch {
        /* ignore */
      }
    }
  } else if (violation.action === "TIMEOUT") {
    try {
      await member?.timeout(automod.timeoutMinutes * 60_000, `Auto-mod: ${violation.reason}`);
      escalation = `Timed out for ${automod.timeoutMinutes} minute(s)`;
    } catch {
      escalation = "Timeout failed (role hierarchy)";
    }
  } else if (violation.action === "KICK") {
    try {
      await member?.kick(`Auto-mod: ${violation.reason}`);
      escalation = "Kicked";
    } catch {
      escalation = "Kick failed (role hierarchy)";
    }
  }

  await recordCase({
    guild,
    type: "AUTOMOD",
    targetId: memberId,
    targetTag: message.author.tag,
    moderatorId: guild.client.user!.id,
    reason: violation.reason,
    meta: { kind: violation.kind, action: violation.action, matched: violation.matched, escalation },
  });

  try {
    await message.author.send({
      content: `Your message in **${guild.name}** was removed by the auto-mod.\nReason: ${violation.reason}`,
    });
  } catch {
    /* DMs are closed */
  }
}

async function handleMusicPrefixCommand(message: Message): Promise<boolean> {
  return (async () => {
    if (!message.guild || message.author.bot) return false;
    const content = message.content.trim();
    if (!content.startsWith("!")) return false;

    const parts = content.slice(1).trim().split(/\s+/);
    const cmd = (parts.shift() ?? "").toLowerCase();
    const arg = parts.join(" ").trim();
    const supported = new Set(["play", "stop", "skip", "next", "previous", "prev", "queue", "list"]);
    if (!supported.has(cmd)) return false;

    const guild = message.guild;
    const member =
      message.member instanceof GuildMember
        ? message.member
        : await guild.members.fetch(message.author.id).catch(() => null);

    const voiceChannel = member && "voice" in member ? member.voice.channel : null;

    const requireVoice = async (): Promise<typeof voiceChannel> => {
      if (!voiceChannel) {
        await message.reply("Join a voice channel first so I know where to play.").catch(() => undefined);
        return null;
      }
      const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
      const perms = me ? voiceChannel.permissionsFor(me) : null;
      if (!perms?.has(PermissionFlagsBits.Connect) || !perms?.has(PermissionFlagsBits.Speak)) {
        await message.reply("I need Connect and Speak permissions in that voice channel.").catch(() => undefined);
        return null;
      }
      return voiceChannel;
    };

    if (cmd === "play") {
      if (!arg) {
        await message.reply("Usage: `!play <song name or URL>`").catch(() => undefined);
        return true;
      }
      const vc = await requireVoice();
      if (!vc) return true;
      try {
        const tracks = await resolveTracks(arg, message.author.tag);
        const result = await enqueueTracks(guild, vc, tracks);
        const embed = new EmbedBuilder()
          .setColor(0x6366f1)
          .setTitle(result.nowPlaying ? "Now playing" : result.added > 1 ? "Playlist added to queue" : "Added to queue")
          .setDescription(`[${result.track.title}](${result.track.url})`)
          .addFields(
            { name: "Duration", value: result.track.duration, inline: true },
            { name: "Source", value: result.track.source, inline: true },
            { name: "Requested by", value: result.track.requestedBy, inline: true },
          )
          .setFooter({ text: result.nowPlaying ? "Music" : `Position in queue: ${result.position}` });
        if (result.added > 1) {
          embed.addFields({ name: "Tracks added", value: String(result.added), inline: true });
        }
        await message.reply({ embeds: [embed] }).catch(() => undefined);
      } catch (error) {
        await message.reply(`Could not play that: ${(error as Error).message}`).catch(() => undefined);
      }
      return true;
    }

    if (cmd === "stop") {
      const ok = stop(guild.id);
      await message.reply(ok ? "Stopped playback and left the call." : "I'm not playing anything right now.").catch(() => undefined);
      return true;
    }

    if (cmd === "skip" || cmd === "next") {
      const skipped = await skip(guild.id);
      await message.reply(skipped ? `Skipped **${skipped.title}**.` : "There is nothing to skip.").catch(() => undefined);
      return true;
    }

    if (cmd === "previous" || cmd === "prev") {
      const prev = await previous(guild.id);
      await message.reply(prev ? `Playing previous: **${prev.title}**.` : "No previous track to play.").catch(() => undefined);
      return true;
    }

    if (cmd === "queue" || cmd === "list") {
      const { nowPlaying, queue, history } = getQueueInfo(guild.id);
      if (!nowPlaying && queue.length === 0 && history.length === 0) {
        await message.reply("The queue is empty. Use `!play <song name or URL>` to play something.").catch(() => undefined);
        return true;
      }
      const embed = new EmbedBuilder().setColor(0x6366f1).setTitle("Music queue");
      const lines: string[] = [];
      if (nowPlaying) lines.push(`**Now playing:** [${nowPlaying.title}](${nowPlaying.url}) (${nowPlaying.duration})`);
      if (queue.length > 0) {
        const nextUp = queue.slice(0, 10).map((t, i) => `${i + 1}. ${t.title} (${t.duration})`).join("\n");
        lines.push(`**Up next (${queue.length}):**\n${nextUp}`);
      } else {
        lines.push("**Up next:**\nNo songs queued.");
      }
      if (history.length > 0) {
        const played = history
          .slice(-10)
          .reverse()
          .map((t, i) => `${i + 1}. ${t.title} (${t.duration})`)
          .join("\n");
        lines.push(`**Recently played (${Math.min(history.length, 10)}):**\n${played}`);
      }
      embed.setDescription(lines.join("\n\n").slice(0, 4096));
      await message.reply({ embeds: [embed] }).catch(() => undefined);
      return true;
    }

    // pause/resume not requested but useful? no, keep to requested.
    return false;
  })();
}

export async function onMessageCreate(message: Message): Promise<void> {
  try {
    const handledMusic = await handleMusicPrefixCommand(message);
    if (handledMusic) return;
  } catch (error) {
    logger.error("music", `Music command failed: ${(error as Error).message}`, error);
  }

  try {
    const violation = await checkMessage(message);
    if (violation) {
      await handleViolation(message, violation);
      return;
    }
  } catch (error) {
    logger.error("automod", `Could not check the message: ${(error as Error).message}`);
    return;
  }

  try {
    await updateStickyMessage(message);
  } catch (error) {
    logger.error("templates", `Could not update a sticky message: ${(error as Error).message}`, error);
  }

  try {
    await handleAfkActivity(message);
  } catch (error) {
    logger.error("afk", `Could not handle AFK activity: ${(error as Error).message}`, error);
  }
}

export async function onMessageUpdate(
  _oldMessage: Message,
  newMessage: Message,
): Promise<void> {
  if (!newMessage.guild || newMessage.author.bot) return;
  if (!newMessage.content) return;

  try {
    const violation = await checkMessage(newMessage);
    if (violation) {
      await handleViolation(newMessage, violation);
    }
  } catch (error) {
    logger.error("automod", `Could not check the edited message: ${(error as Error).message}`);
  }
}

export async function onReactionAdd(
  reaction: MessageReaction | PartialMessageReaction,
  user: User | PartialUser,
): Promise<void> {
  const message = reaction.message as Message | undefined;
  if (!message || !message.guild) return;

  const emojiKey = reaction.emoji.id ?? reaction.emoji.name;
  if (!emojiKey) return;

  const rule = await prisma.reactionRole.findFirst({
    where: {
      guildId: message.guild.id,
      channelId: message.channel.id,
      emoji: emojiKey,
    },
  });

  if (!rule) {
    const byName = await prisma.reactionRole.findFirst({
      where: { guildId: message.guild.id, channelId: message.channel.id, emoji: reaction.emoji.name ?? "" },
    });
    if (!byName) return;
    await applyRole(message, byName.roleId, user.id);
    return;
  }

  await applyRole(message, rule.roleId, user.id);
}

async function applyRole(message: Message, roleId: string, userId: string): Promise<void> {
  const guild = message.guild;
  if (!guild) return;

  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return;
  if (!member.permissions.has(PermissionFlagsBits.ManageRoles) && member.id !== guild.ownerId) {
    // Still allowed, but the role must be below the member.
  }

  const role = guild.roles.cache.get(roleId);
  if (!role) return;
  if (role.position >= (member.roles.highest?.position ?? 0) && member.id !== guild.ownerId) {
    try {
      await member.send(`I could not give you the ${role.name} role because it is above your highest role.`);
    } catch {
      /* ignore */
    }
    return;
  }

  try {
    await member.roles.add(role, "Reaction role");
  } catch (error) {
    logger.warn("roles", `Could not give the reaction role: ${(error as Error).message}`);
  }
}
