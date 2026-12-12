# Complete Discord Bot Source Code

This file contains the bot and shared package source files bundled from `discord_bot_code.py`.

## apps/bot/package.json

```json
{
  "name": "@guardbot/bot",
  "version": "1.0.0",
  "private": true,
  "main": "dist/index.js",
  "scripts": {
    "dev": "tsx watch src/index.ts",
    "build": "tsc -p tsconfig.json",
    "start": "node dist/index.js",
    "deploy:commands": "tsx src/deploy-commands.ts",
    "deploy:commands:prod": "node dist/deploy-commands.js",
    "typecheck": "tsc -p tsconfig.json --noEmit"
  },
  "dependencies": {
    "@discordjs/voice": "^0.19.2",
    "@distube/ytdl-core": "^5.2.2",
    "@guardbot/shared": "*",
    "@prisma/client": "^6.1.0",
    "discord.js": "14.16.3",
    "dotenv": "^16.4.7",
    "ffmpeg-static": "^5.3.0",
    "libsodium-wrappers": "^0.8.4",
    "opusscript": "^0.0.8",
    "play-dl": "^1.9.7",
    "zod": "^3.24.1"
  },
  "devDependencies": {
    "@types/node": "^22.10.2",
    "tsx": "^4.19.2",
    "typescript": "^5.7.2"
  }
}

```

## apps/bot/src/commands/announcement.ts

```ts
import {
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import type { Command } from "../types";

export const announcementCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("announcement")
    .setDescription("Post a styled announcement")
    .addSubcommand((sub) =>
      sub
        .setName("send")
        .setDescription("Send an announcement to a channel")
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Where the announcement should be posted")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option
            .setName("message")
            .setDescription("Announcement text")
            .setRequired(true)
            .setMaxLength(1500),
        )
        .addBooleanOption((option) =>
          option
            .setName("ping-everyone")
            .setDescription("Mention @everyone in the announcement"),
        )
        .addBooleanOption((option) =>
          option
            .setName("ping-here")
            .setDescription("Mention @here in the announcement"),
        )
        .addAttachmentOption((option) =>
          option.setName("image").setDescription("Optional image or GIF attachment"),
        )
        .addStringOption((option) =>
          option.setName("image-url").setDescription("Optional public HTTPS image or GIF URL"),
        ),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageGuild],
  botPermissions: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks],
  guildOnly: true,
  defer: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const selectedChannel = interaction.options.getChannel("channel", true);
    const pingEveryone = interaction.options.getBoolean("ping-everyone") ?? false;
    const pingHere = interaction.options.getBoolean("ping-here") ?? false;
    const channel = await guild.channels.fetch(selectedChannel.id);
    if (!channel || !channel.isTextBased() || !("send" in channel)) {
      await interaction.editReply({ content: "Choose a text or announcement channel." });
      return;
    }

    if (
      (pingEveryone || pingHere) &&
      !guild.members.me?.permissionsIn(channel).has(PermissionFlagsBits.MentionEveryone)
    ) {
      await interaction.editReply({
        content: "The bot needs the Mention @everyone, @here, and All Roles permission in that channel.",
      });
      return;
    }

    const message = interaction.options.getString("message", true);
    const attachment = interaction.options.getAttachment("image");
    const imageUrl = interaction.options.getString("image-url");

    if (attachment && imageUrl) {
      await interaction.editReply({ content: "Choose an uploaded image or an image URL, not both." });
      return;
    }

    let image = imageUrl;
    if (attachment) {
      if (!attachment.contentType?.startsWith("image/") || attachment.size > 8 * 1024 * 1024) {
        await interaction.editReply({ content: "Attach a PNG, JPEG, WebP, or GIF smaller than 8 MB." });
        return;
      }
      image = attachment.url;
    }

    if (image) {
      try {
        if (new URL(image).protocol !== "https:") throw new Error("HTTPS required");
      } catch {
        await interaction.editReply({ content: "Image URL must be a valid HTTPS URL." });
        return;
      }
    }

    const safeMessage = message.replaceAll("``\`", "``\u200b`");
    const embed = new EmbedBuilder()
      .setColor(0xed4245)
      .setTitle("📢 ANNOUNCEMENT")
      .setDescription(`\`\`\`\n${safeMessage}\n\`\`\``)
      .setAuthor({
        name: interaction.user.globalName ?? interaction.user.username,
        iconURL: interaction.user.displayAvatarURL(),
      })
      .setTimestamp();
    if (image) embed.setImage(image);

    const content = [
      pingEveryone ? "@everyone" : "",
      pingHere ? "@here" : "",
    ].filter(Boolean).join(" ");

    await channel.send({
      content: content || undefined,
      embeds: [embed],
      allowedMentions: {
        parse: pingEveryone || pingHere ? ["everyone"] : [],
      },
    });
    await interaction.editReply({ content: `Announcement sent to ${channel}.` });
  },
};

export const announcementCommands: Command[] = [announcementCommand];

```

## apps/bot/src/commands/broadcast.ts

```ts
import {
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
  type NewsChannel,
  type TextChannel,
} from "discord.js";
import {
  BROADCAST_FOOTER,
  BROADCAST_MESSAGE_MAX,
  BROADCAST_TITLE_MAX,
  pickBroadcastChannel,
  toHttpsUrl,
} from "@guardbot/shared";
import { errorEmbed, successEmbed } from "../lib/embeds";
import { logger } from "../lib/logger";
import type { Command } from "../types";

type SendableChannel = TextChannel | NewsChannel;

interface BroadcastTarget {
  guild: Guild;
  channel: SendableChannel;
}

interface SkippedTarget {
  guild: Guild;
  reason: string;
}

interface BroadcastPayload {
  title: string;
  message: string;
  image: string | null;
}

const DEFAULT_TITLE = "Bot update";
const SEND_DELAY_MS = 400;
const PROGRESS_INTERVAL_MS = 2500;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mentionable(guildName: string): string {
  return guildName.replaceAll("`", "'");
}

/** Channels the bot is actually allowed to post embeds in. */
function sendableChannel(guild: Guild, channelId: string): SendableChannel | null {
  const channel = guild.channels.cache.get(channelId);
  if (!channel) return null;
  if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) {
    return null;
  }

  const me = guild.members.me;
  const permissions = me ? channel.permissionsFor(me) : null;
  if (
    !permissions?.has([
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ])
  ) {
    return null;
  }

  return channel as SendableChannel;
}

/** Applies the shared channel-selection rules to a live guild. */
function resolveGuildTarget(guild: Guild): {
  target: BroadcastTarget | null;
  reason: string;
} {
  const picked = pickBroadcastChannel({
    systemChannelId: guild.systemChannelId,
    channels: [...guild.channels.cache.values()].map((channel) => ({
      id: channel.id,
      name: channel.name,
      type: channel.type,
    })),
  });

  if (!picked) {
    return { target: null, reason: "No update/announcement channel" };
  }

  const channel = sendableChannel(guild, picked.id);
  if (!channel) {
    return { target: null, reason: `Missing permissions in #${picked.name}` };
  }

  return { target: { guild, channel }, reason: "" };
}

function resolveTargets(client: Client): {
  ready: BroadcastTarget[];
  skipped: SkippedTarget[];
} {
  const ready: BroadcastTarget[] = [];
  const skipped: SkippedTarget[] = [];

  for (const guild of client.guilds.cache.values()) {
    const { target, reason } = resolveGuildTarget(guild);
    if (target) {
      ready.push(target);
    } else {
      skipped.push({ guild, reason: reason || "Unavailable" });
    }
  }

  return { ready, skipped };
}

function readPayload(
  interaction: ChatInputCommandInteraction,
): { ok: true; payload: BroadcastPayload } | { ok: false; error: string } {
  const message = (interaction.options.getString("message", true) ?? "").trim();
  if (!message) {
    return { ok: false, error: "The message cannot be empty." };
  }
  if (message.length > BROADCAST_MESSAGE_MAX) {
    return { ok: false, error: `The message must be shorter than ${BROADCAST_MESSAGE_MAX} characters.` };
  }

  const title = (interaction.options.getString("title") ?? DEFAULT_TITLE).trim().slice(0, BROADCAST_TITLE_MAX);
  if (!title) {
    return { ok: false, error: "The title cannot be empty." };
  }

  const rawImage = interaction.options.getString("image-url");
  const image = rawImage ? toHttpsUrl(rawImage) : null;
  if (rawImage && !image) {
    return { ok: false, error: "The image URL must be a public HTTPS URL." };
  }

  return { ok: true, payload: { title, message, image } };
}

function buildEmbed(payload: BroadcastPayload): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(0x6366f1)
    .setTitle(payload.title)
    .setDescription(payload.message)
    .setFooter({ text: BROADCAST_FOOTER })
    .setTimestamp();

  if (payload.image) embed.setImage(payload.image);
  return embed;
}

function progressEmbed(done: number, total: number, payload: BroadcastPayload): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(0x6366f1)
    .setTitle("Broadcasting update…")
    .setDescription(`**${done} / ${total}** servers processed\n\n${payload.title}`)
    .setFooter({ text: BROADCAST_FOOTER });
}

function truncateList(lines: string[], max = 1000): string {
  const text = lines.join("\n");
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export const broadcastCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("broadcast")
    .setDescription("Send an update to every server the bot is in (bot owner only)")
    .addSubcommand((sub) =>
      sub
        .setName("send")
        .setDescription("Send the update to every server")
        .addStringOption((option) =>
          option
            .setName("message")
            .setDescription("The update text")
            .setRequired(true)
            .setMaxLength(BROADCAST_MESSAGE_MAX),
        )
        .addStringOption((option) =>
          option
            .setName("confirm")
            .setDescription('Type "send" to confirm the global broadcast')
            .setRequired(true)
            .setMaxLength(10),
        )
        .addStringOption((option) =>
          option.setName("title").setDescription(`Update title (default: ${DEFAULT_TITLE})`).setMaxLength(BROADCAST_TITLE_MAX),
        )
        .addStringOption((option) =>
          option.setName("image-url").setDescription("Optional public HTTPS image URL"),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("preview")
        .setDescription("Post the update only in this server")
        .addStringOption((option) =>
          option
            .setName("message")
            .setDescription("The update text")
            .setRequired(true)
            .setMaxLength(BROADCAST_MESSAGE_MAX),
        )
        .addStringOption((option) =>
          option.setName("title").setDescription(`Update title (default: ${DEFAULT_TITLE})`).setMaxLength(BROADCAST_TITLE_MAX),
        )
        .addStringOption((option) =>
          option.setName("image-url").setDescription("Optional public HTTPS image URL"),
        ),
    ),
  ownerOnly: true,
  defer: true,
  async execute({ interaction, client, guild }) {
    const sub = interaction.options.getSubcommand();
    const parsed = readPayload(interaction);
    if (!parsed.ok) {
      await interaction.editReply({ embeds: [errorEmbed("Invalid update", parsed.error)] });
      return;
    }

    const payload = parsed.payload;
    const embed = buildEmbed(payload);

    if (sub === "preview") {
      if (!guild) {
        await interaction.editReply({
          embeds: [errorEmbed("Run the preview inside a server.", "Use `/broadcast send` from a direct message to reach every server.")],
        });
        return;
      }

      const { target, reason } = resolveGuildTarget(guild);
      if (!target) {
        await interaction.editReply({
          embeds: [
            errorEmbed(
              "No update channel in this server",
              `${reason}. Set a system messages channel or create an #announcements channel.`,
            ),
          ],
        });
        return;
      }

      try {
        await target.channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
      } catch (error) {
        await interaction.editReply({
          embeds: [errorEmbed("Could not post the preview", (error as Error).message)],
        });
        return;
      }

      await interaction.editReply({
        embeds: [successEmbed("Preview sent", `Posted in ${target.channel} of **${mentionable(guild.name)}**.`)],
      });
      return;
    }

    const confirmation = (interaction.options.getString("confirm") ?? "").trim().toLowerCase();
    if (confirmation !== "send") {
      await interaction.editReply({
        embeds: [errorEmbed("Broadcast cancelled", 'You must type `send` in the confirm option.')],
      });
      return;
    }

    const { ready, skipped } = resolveTargets(client);
    if (ready.length === 0) {
      await interaction.editReply({
        embeds: [
          errorEmbed(
            "No servers to broadcast to",
            "The bot is not in any server with a usable update channel.",
          ),
        ],
      });
      return;
    }

    const failed: SkippedTarget[] = [];
    let sent = 0;
    let lastProgress = Date.now();

    for (const [index, target] of ready.entries()) {
      try {
        await target.channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
        sent += 1;
      } catch (error) {
        failed.push({
          guild: target.guild,
          reason: (error as Error).message.split("\n")[0]?.slice(0, 160) ?? "Unknown error",
        });
      }

      if (index < ready.length - 1) {
        await delay(SEND_DELAY_MS);
        if (Date.now() - lastProgress >= PROGRESS_INTERVAL_MS) {
          lastProgress = Date.now();
          await interaction
            .editReply({ embeds: [progressEmbed(index + 1, ready.length, payload)] })
            .catch(() => undefined);
        }
      }
    }

    logger.info(
      "broadcast",
      `Sent "${payload.title}" to ${sent}/${ready.length} servers (${skipped.length} skipped, ${failed.length} failed).`,
    );

    const summary = new EmbedBuilder()
      .setColor(failed.length > 0 ? 0xf59e0b : 0x22c55e)
      .setTitle("Broadcast complete")
      .setDescription(`**${payload.title}**`)
      .addFields(
        { name: "Delivered", value: String(sent), inline: true },
        { name: "Skipped", value: String(skipped.length), inline: true },
        { name: "Failed", value: String(failed.length), inline: true },
      )
      .setFooter({ text: BROADCAST_FOOTER })
      .setTimestamp();

    if (skipped.length > 0) {
      summary.addFields({
        name: "Skipped servers",
        value: truncateList(skipped.map((entry) => `• ${mentionable(entry.guild.name)} — ${entry.reason}`)),
        inline: false,
      });
    }

    if (failed.length > 0) {
      summary.addFields({
        name: "Failed servers",
        value: truncateList(failed.map((entry) => `• ${mentionable(entry.guild.name)} — ${entry.reason}`)),
        inline: false,
      });
    }

    await interaction.editReply({ embeds: [summary] });
  },
};

export const broadcastCommands: Command[] = [broadcastCommand];

```

## apps/bot/src/commands/community.ts

```ts
import {
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from "discord.js";
import { prisma } from "../lib/db";
import { errorEmbed, infoEmbed, successEmbed } from "../lib/embeds";
import type { Command } from "../types";

const TAG_NAME_PATTERN = /^[a-z0-9_-]{2,32}$/;
const MAX_REMINDER_MS = 30 * 24 * 60 * 60 * 1000;

function parseDuration(input: string): number | null {
  if (!input.trim()) return null;
  const match = /^\s*(?:(\d+)d)?\s*(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?\s*$/i.exec(input);
  if (!match) return null;

  const [, days, hours, minutes, seconds] = match;
  const total =
    Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3_600 + Number(minutes ?? 0) * 60 + Number(seconds ?? 0);
  if (!Number.isFinite(total) || total < 60 || total * 1000 > MAX_REMINDER_MS) return null;
  return total * 1000;
}

function timestamp(date: Date): string {
  return `<t:${Math.floor(date.getTime() / 1000)}:R>`;
}

function excerpt(value: string, max = 70): string {
  const cleaned = value.replace(/[\n`]/g, " ").trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned || "—";
}

function canManageTags(interaction: ChatInputCommandInteraction): boolean {
  return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages));
}

export const remindCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("remind")
    .setDescription("Set, list, or remove reminders")
    .addSubcommand((sub) =>
      sub
        .setName("set")
        .setDescription("Set a reminder")
        .addStringOption((option) =>
          option.setName("message").setDescription("What should I remind you about?").setRequired(true).setMaxLength(1000),
        )
        .addStringOption((option) =>
          option.setName("when").setDescription("Delay such as 10m, 2h, or 1d").setRequired(true).setMaxLength(20),
        )
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Where to send the reminder (defaults to this channel)")
            .addChannelTypes(ChannelType.GuildText),
        ),
    )
    .addSubcommand((sub) => sub.setName("list").setDescription("List your pending reminders"))
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove a pending reminder")
        .addStringOption((option) =>
          option.setName("id").setDescription("Reminder id from /remind list").setRequired(true).setMinLength(4).setMaxLength(30),
        ),
    )
    .setDMPermission(false),
  adminOnly: false,
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === "set") {
      const message = interaction.options.getString("message", true);
      const duration = parseDuration(interaction.options.getString("when", true));
      if (duration === null) {
        await interaction.reply({
          embeds: [errorEmbed("Invalid duration", "Use 1m to 30d, for example `10m`, `2h`, or `1d`.")],
          ephemeral: true,
        });
        return;
      }

      const selected = interaction.options.getChannel("channel");
      const channel = selected ? await guild.channels.fetch(selected.id).catch(() => null) : interaction.channel;
      if (!channel || !channel.isTextBased() || !("send" in channel)) {
        await interaction.reply({ embeds: [errorEmbed("Choose a text channel.")], ephemeral: true });
        return;
      }

      const reminder = await prisma.reminder.create({
        data: {
          guildId: guild.id,
          channelId: channel.id,
          userId: interaction.user.id,
          message,
          dueAt: new Date(Date.now() + duration),
        },
      });

      await interaction.reply({
        embeds: [
          successEmbed(
            "Reminder set",
            `I will remind you ${timestamp(reminder.dueAt)} in ${channel}.\nID: \`${reminder.id.slice(0, 8)}\``,
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (subcommand === "list") {
      const reminders = await prisma.reminder.findMany({
        where: { guildId: guild.id, userId: interaction.user.id, status: "PENDING" },
        orderBy: { dueAt: "asc" },
        take: 10,
      });

      if (reminders.length === 0) {
        await interaction.reply({ embeds: [infoEmbed("No reminders", "You do not have any pending reminders.")], ephemeral: true });
        return;
      }

      const lines = reminders.map(
        (reminder) => `\`${reminder.id.slice(0, 8)}\` — ${excerpt(reminder.message)} — ${timestamp(reminder.dueAt)}`,
      );
      await interaction.reply({ embeds: [infoEmbed("Your reminders", lines.join("\n"))], ephemeral: true });
      return;
    }

    const id = interaction.options.getString("id", true).trim();
    if (id.length < 4) {
      await interaction.reply({ embeds: [errorEmbed("Invalid reminder id.")], ephemeral: true });
      return;
    }

    const removed = await prisma.reminder.deleteMany({
      where: {
        id: { startsWith: id },
        guildId: guild.id,
        userId: interaction.user.id,
        status: "PENDING",
      },
    });
    await interaction.reply({
      embeds: [
        removed.count > 0
          ? successEmbed("Reminder removed", `${removed.count} reminder(s) were cancelled.`)
          : errorEmbed("No matching reminder", "Use `/remind list` to see your pending reminders."),
      ],
      ephemeral: true,
    });
  },
};

export const afkCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("afk")
    .setDescription("Set, clear, or list AFK statuses")
    .addSubcommand((sub) =>
      sub
        .setName("set")
        .setDescription("Set your AFK status")
        .addStringOption((option) =>
          option.setName("message").setDescription("Why you are away").setMaxLength(160),
        ),
    )
    .addSubcommand((sub) => sub.setName("remove").setDescription("Clear your AFK status"))
    .addSubcommand((sub) => sub.setName("list").setDescription("List members who are AFK"))
    .setDMPermission(false),
  adminOnly: false,
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const subcommand = interaction.options.getSubcommand();
    const key = { guildId_userId: { guildId: guild.id, userId: interaction.user.id } };

    if (subcommand === "set") {
      const message = interaction.options.getString("message")?.trim() || "Away right now";
      await prisma.afkStatus.upsert({
        where: key,
        update: { message, createdAt: new Date() },
        create: { guildId: guild.id, userId: interaction.user.id, message },
      });
      await interaction.reply({
        embeds: [successEmbed("AFK set", `You are now marked as AFK: \`${excerpt(message, 160)}\``)],
        ephemeral: true,
      });
      return;
    }

    if (subcommand === "remove") {
      const removed = await prisma.afkStatus.deleteMany({ where: { guildId: guild.id, userId: interaction.user.id } });
      await interaction.reply({
        embeds: [
          removed.count > 0
            ? successEmbed("AFK cleared", "Your AFK status has been removed.")
            : infoEmbed("Not AFK", "You do not have an AFK status in this server."),
        ],
        ephemeral: true,
      });
      return;
    }

    const statuses = await prisma.afkStatus.findMany({
      where: { guildId: guild.id },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    if (statuses.length === 0) {
      await interaction.reply({ embeds: [infoEmbed("No AFK members", "Nobody is marked as AFK right now.")], ephemeral: true });
      return;
    }

    const lines = statuses.map((status) => `<@${status.userId}> — \`${excerpt(status.message, 160)}\``);
    await interaction.reply({ embeds: [infoEmbed("AFK members", lines.join("\n"))], ephemeral: true });
  },
};

export const tagCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("tag")
    .setDescription("Use and manage reusable replies")
    .addSubcommand((sub) =>
      sub
        .setName("use")
        .setDescription("Send a saved tag")
        .addStringOption((option) =>
          option.setName("name").setDescription("Tag name").setRequired(true).setMaxLength(32),
        )
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Where to send it (defaults to this channel)")
            .addChannelTypes(ChannelType.GuildText),
        ),
    )
    .addSubcommand((sub) => sub.setName("list").setDescription("List saved tags"))
    .addSubcommand((sub) =>
      sub
        .setName("create")
        .setDescription("Create a tag (requires Manage Messages)")
        .addStringOption((option) =>
          option.setName("name").setDescription("Lowercase letters, numbers, _ or -").setRequired(true).setMaxLength(32),
        )
        .addStringOption((option) =>
          option.setName("content").setDescription("The reply to send").setRequired(true).setMaxLength(2000),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("edit")
        .setDescription("Edit a tag (requires Manage Messages)")
        .addStringOption((option) => option.setName("name").setDescription("Tag name").setRequired(true).setMaxLength(32))
        .addStringOption((option) =>
          option.setName("content").setDescription("The new reply").setRequired(true).setMaxLength(2000),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("delete")
        .setDescription("Delete a tag (requires Manage Messages)")
        .addStringOption((option) => option.setName("name").setDescription("Tag name").setRequired(true).setMaxLength(32)),
    )
    .setDMPermission(false),
  adminOnly: false,
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const subcommand = interaction.options.getSubcommand();

    if (["create", "edit", "delete"].includes(subcommand) && !canManageTags(interaction)) {
      await interaction.reply({
        embeds: [errorEmbed("Manage Messages required", "Only members with Manage Messages can manage tags.")],
        ephemeral: true,
      });
      return;
    }

    const name = interaction.options.getString("name", subcommand !== "list")?.toLowerCase().trim() ?? "";

    if (subcommand === "list") {
      const tags = await prisma.tag.findMany({
        where: { guildId: guild.id },
        orderBy: { name: "asc" },
        take: 25,
      });
      if (tags.length === 0) {
        await interaction.reply({ embeds: [infoEmbed("No tags", "This server has no saved tags.")], ephemeral: true });
        return;
      }
      const lines = tags.map((tag) => `\`${tag.name}\` — used ${tag.useCount} time(s)`);
      await interaction.reply({ embeds: [infoEmbed("Server tags", lines.join("\n"))], ephemeral: true });
      return;
    }

    if (subcommand === "use") {
      const tag = await prisma.tag.findUnique({ where: { guildId_name: { guildId: guild.id, name } } });
      if (!tag) {
        await interaction.reply({ embeds: [errorEmbed("Tag not found", `No tag named \`${name}\` exists here.`)], ephemeral: true });
        return;
      }

      const selected = interaction.options.getChannel("channel");
      const channel = selected ? await guild.channels.fetch(selected.id).catch(() => null) : interaction.channel;
      if (!channel || !channel.isTextBased() || !("send" in channel)) {
        await interaction.reply({ embeds: [errorEmbed("Choose a text channel.")], ephemeral: true });
        return;
      }

      await channel.send({ content: tag.content, allowedMentions: { parse: [] } });
      await prisma.tag.update({ where: { id: tag.id }, data: { useCount: { increment: 1 } } });
      await interaction.reply({
        embeds: [successEmbed("Tag sent", `Sent \`${name}\` in ${channel}.`)],
        ephemeral: true,
      });
      return;
    }

    if (!TAG_NAME_PATTERN.test(name)) {
      await interaction.reply({
        embeds: [errorEmbed("Invalid tag name", "Use 2-32 lowercase letters, numbers, `_`, or `-`.")],
        ephemeral: true,
      });
      return;
    }

    if (subcommand === "create") {
      const content = interaction.options.getString("content", true);
      await prisma.tag.upsert({
        where: { guildId_name: { guildId: guild.id, name } },
        update: { content, updatedBy: interaction.user.id },
        create: { guildId: guild.id, name, content, createdBy: interaction.user.id, updatedBy: interaction.user.id },
      });
      await interaction.reply({
        embeds: [successEmbed("Tag saved", `\`${name}\` can now be used with \`/tag use\`.`)],
        ephemeral: true,
      });
      return;
    }

    if (subcommand === "edit") {
      const content = interaction.options.getString("content", true);
      const updated = await prisma.tag.updateMany({
        where: { guildId: guild.id, name },
        data: { content, updatedBy: interaction.user.id },
      });
      await interaction.reply({
        embeds: [
          updated.count > 0
            ? successEmbed("Tag updated", `\`${name}\` has been updated.`)
            : errorEmbed("Tag not found", `No tag named \`${name}\` exists here.`),
        ],
        ephemeral: true,
      });
      return;
    }

    const deleted = await prisma.tag.deleteMany({ where: { guildId: guild.id, name } });
    await interaction.reply({
      embeds: [
        deleted.count > 0
          ? successEmbed("Tag deleted", `\`${name}\` has been deleted.`)
          : errorEmbed("Tag not found", `No tag named \`${name}\` exists here.`),
      ],
      ephemeral: true,
    });
  },
};

export const communityCommands: Command[] = [remindCommand, afkCommand, tagCommand];

```

## apps/bot/src/commands/config.ts

```ts
import {
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import {
  AUTOMOD_ACTIONS,
  AUTOMOD_ACTION_LABELS,
  type AutomodAction,
} from "@guardbot/shared";
import type { Prisma } from "@prisma/client";
import { config } from "../config";
import { prisma } from "../lib/db";
import { errorEmbed, successEmbed } from "../lib/embeds";
import { getAutomodConfig, getGuildSettings, invalidateConfigCache, parseJsonArray } from "../lib/settings";
import type { Command } from "../types";

const LOG_FIELDS = {
  mod: "modLogChannelId",
  ticket: "ticketLogChannelId",
  activity: "activityLogChannelId",
} as const;

type LogType = keyof typeof LOG_FIELDS;

const LOG_LABELS: Record<LogType, string> = {
  mod: "Moderation log",
  ticket: "Ticket log",
  activity: "Activity log",
};

const ACTION_FIELDS = {
  invites: "actionLink",
  links: "actionLink",
  spam: "actionSpam",
  words: "actionWord",
  caps: "actionCaps",
} as const;

type ActionTarget = keyof typeof ACTION_FIELDS;

const ACTION_TARGET_LABELS: Record<ActionTarget, string> = {
  invites: "Discord invites",
  links: "External links",
  spam: "Spam",
  words: "Banned words",
  caps: "Excessive caps",
};

export const logsCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("logs")
    .setDescription("Configure the server log channels")
    .addSubcommand((sub) =>
      sub
        .setName("set")
        .setDescription("Set a log channel")
        .addStringOption((option) =>
          option
            .setName("type")
            .setDescription("Which log to configure")
            .setRequired(true)
            .addChoices(
              { name: "Moderation", value: "mod" },
              { name: "Tickets", value: "ticket" },
              { name: "Activity", value: "activity" },
            ),
        )
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Where the log messages should be sent")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("clear")
        .setDescription("Stop sending a log")
        .addStringOption((option) =>
          option
            .setName("type")
            .setDescription("Which log to clear")
            .setRequired(true)
            .addChoices(
              { name: "Moderation", value: "mod" },
              { name: "Tickets", value: "ticket" },
              { name: "Activity", value: "activity" },
            ),
        ),
    )
    .addSubcommand((sub) => sub.setName("status").setDescription("Show the configured log channels"))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageGuild],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const sub = interaction.options.getSubcommand();
    const settings = await getGuildSettings(guild.id);

    if (sub === "set") {
      const type = interaction.options.getString("type", true) as LogType;
      const channel = interaction.options.getChannel("channel", true);
      const field = LOG_FIELDS[type];
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { [field]: channel.id } });
      invalidateConfigCache(guild.id);
      await interaction.reply({
        embeds: [successEmbed(`${LOG_LABELS[type]} updated`, `Log messages will be sent to ${channel}.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "clear") {
      const type = interaction.options.getString("type", true) as LogType;
      const field = LOG_FIELDS[type];
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { [field]: null } });
      invalidateConfigCache(guild.id);
      await interaction.reply({
        embeds: [successEmbed(`${LOG_LABELS[type]} cleared`, "That log is no longer mirrored to a channel.")],
        ephemeral: true,
      });
      return;
    }

    const embed = new EmbedBuilder()
      .setTitle("Log channels")
      .setColor(0x6366f1)
      .addFields(
        { name: LOG_LABELS.mod, value: settings.modLogChannelId ? `<#${settings.modLogChannelId}>` : "Not set", inline: true },
        { name: LOG_LABELS.ticket, value: settings.ticketLogChannelId ? `<#${settings.ticketLogChannelId}>` : "Not set", inline: true },
        { name: LOG_LABELS.activity, value: settings.activityLogChannelId ? `<#${settings.activityLogChannelId}>` : "Not set", inline: true },
      )
      .setFooter({ text: "GuardBot" });

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};

export const automodCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("automod")
    .setDescription("Configure the automatic moderation")
    .addSubcommand((sub) => sub.setName("status").setDescription("Show the current auto-mod configuration"))
    .addSubcommand((sub) => sub.setName("enable").setDescription("Enable auto-mod"))
    .addSubcommand((sub) => sub.setName("disable").setDescription("Disable auto-mod"))
    .addSubcommand((sub) =>
      sub
        .setName("invites")
        .setDescription("Block Discord invite links")
        .addBooleanOption((option) => option.setName("enabled").setDescription("Enable the filter").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("links")
        .setDescription("Block external links")
        .addBooleanOption((option) => option.setName("enabled").setDescription("Enable the filter").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("allow-domain")
        .setDescription("Allow a domain when external links are blocked")
        .addStringOption((option) => option.setName("domain").setDescription("Example: youtube.com").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove-domain")
        .setDescription("Remove an allowed domain")
        .addStringOption((option) => option.setName("domain").setDescription("Example: youtube.com").setRequired(true)),
    )
    .addSubcommand((sub) => sub.setName("domains").setDescription("List the allowed domains"))
    .addSubcommand((sub) =>
      sub
        .setName("word-add")
        .setDescription("Add a banned word")
        .addStringOption((option) => option.setName("word").setDescription("The word or phrase to block").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("word-remove")
        .setDescription("Remove a banned word")
        .addStringOption((option) => option.setName("word").setDescription("The word or phrase to remove").setRequired(true)),
    )
    .addSubcommand((sub) => sub.setName("word-list").setDescription("List the banned words"))
    .addSubcommand((sub) =>
      sub
        .setName("caps")
        .setDescription("Filter messages with excessive capital letters")
        .addBooleanOption((option) => option.setName("enabled").setDescription("Enable the filter").setRequired(true))
        .addIntegerOption((option) =>
          option
            .setName("percent")
            .setDescription("Maximum percentage of capital letters (default 50)")
            .setMinValue(10)
            .setMaxValue(100),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("spam")
        .setDescription("Filter message spam")
        .addIntegerOption((option) =>
          option.setName("max-messages").setDescription("Messages allowed inside the window").setMinValue(2).setMaxValue(30).setRequired(true),
        )
        .addIntegerOption((option) =>
          option.setName("seconds").setDescription("Length of the window in seconds").setMinValue(1).setMaxValue(120).setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("action")
        .setDescription("Choose what happens when a filter matches")
        .addStringOption((option) =>
          option
            .setName("filter")
            .setDescription("Which filter to configure")
            .setRequired(true)
            .addChoices(
              { name: "Discord invites", value: "invites" },
              { name: "External links", value: "links" },
              { name: "Spam", value: "spam" },
              { name: "Banned words", value: "words" },
              { name: "Excessive caps", value: "caps" },
            ),
        )
        .addStringOption((option) =>
          option
            .setName("action")
            .setDescription("What the bot should do")
            .setRequired(true)
            .addChoices(...AUTOMOD_ACTIONS.map((action) => ({ name: AUTOMOD_ACTION_LABELS[action], value: action }))),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("ignore-channel")
        .setDescription("Ignore a channel in auto-mod")
        .addChannelOption((option) => option.setName("channel").setDescription("The channel to ignore").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("unignore-channel")
        .setDescription("Stop ignoring a channel")
        .addChannelOption((option) => option.setName("channel").setDescription("The channel").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("ignore-role")
        .setDescription("Ignore members with a role")
        .addRoleOption((option) => option.setName("role").setDescription("The role to ignore").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("unignore-role")
        .setDescription("Stop ignoring a role")
        .addRoleOption((option) => option.setName("role").setDescription("The role").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("warn-limit")
        .setDescription("Warnings before an auto-mod timeout")
        .addIntegerOption((option) => option.setName("amount").setDescription("Warning count (1-20)").setMinValue(1).setMaxValue(20).setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("timeout")
        .setDescription("Length of auto-mod timeouts")
        .addIntegerOption((option) => option.setName("minutes").setDescription("Timeout duration in minutes (1-40320)").setMinValue(1).setMaxValue(40320).setRequired(true)),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageGuild],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const sub = interaction.options.getSubcommand();
    const config = await getAutomodConfig(guild.id);

    const update = async (data: Prisma.AutomodConfigUpdateInput) => {
      await prisma.automodConfig.update({ where: { guildId: guild.id }, data });
      invalidateConfigCache(guild.id);
    };

    if (sub === "enable" || sub === "disable") {
      await update({ enabled: sub === "enable" });
      await interaction.reply({ embeds: [successEmbed(`Auto-mod ${sub === "enable" ? "enabled" : "disabled"}`)], ephemeral: true });
      return;
    }

    if (sub === "invites" || sub === "links") {
      const enabled = interaction.options.getBoolean("enabled", true);
      await update(sub === "invites" ? { blockInvites: enabled } : { blockExternalLinks: enabled });
      await interaction.reply({
        embeds: [successEmbed(`${sub === "invites" ? "Invite" : "Link"} filter ${enabled ? "enabled" : "disabled"}`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "allow-domain" || sub === "remove-domain") {
      const input = interaction.options.getString("domain", true).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      if (!input || input.includes(" ")) {
        await interaction.reply({ embeds: [errorEmbed("Invalid domain.", "Use a domain such as `youtube.com`.")], ephemeral: true });
        return;
      }

      const domains = parseJsonArray(config.allowedDomains);
      if (sub === "allow-domain") {
        if (!domains.includes(input)) domains.push(input);
      } else {
        const index = domains.indexOf(input);
        if (index !== -1) domains.splice(index, 1);
      }

      await update({ allowedDomains: JSON.stringify(domains) });
      await interaction.reply({
        embeds: [successEmbed(sub === "allow-domain" ? "Domain allowed" : "Domain removed", `\`${input}\``)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "domains") {
      const domains = parseJsonArray(config.allowedDomains);
      await interaction.reply({
        embeds: [
          domains.length === 0
            ? successEmbed("No allowed domains", "Every external link is blocked while the link filter is enabled.")
            : infoListEmbed("Allowed domains", domains.map((domain) => `\`${domain}\``)),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === "word-add" || sub === "word-remove") {
      const word = interaction.options.getString("word", true).trim();
      if (!word) {
        await interaction.reply({ embeds: [errorEmbed("The word cannot be empty.")], ephemeral: true });
        return;
      }

      const words = parseJsonArray(config.bannedWords);
      if (sub === "word-add") {
        if (!words.some((entry) => entry.toLowerCase() === word.toLowerCase())) words.push(word);
      } else {
        const index = words.findIndex((entry) => entry.toLowerCase() === word.toLowerCase());
        if (index !== -1) words.splice(index, 1);
      }

      await update({ bannedWords: JSON.stringify(words) });
      await interaction.reply({
        embeds: [successEmbed(sub === "word-add" ? "Banned word added" : "Banned word removed", `\`${word}\``)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "word-list") {
      const words = parseJsonArray(config.bannedWords);
      await interaction.reply({
        embeds: [
          words.length === 0
            ? successEmbed("No banned words", "Add one with `/automod word-add`.")
            : infoListEmbed("Banned words", words.map((word) => `\`${word}\``)),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === "caps") {
      const enabled = interaction.options.getBoolean("enabled", true);
      const percent = interaction.options.getInteger("percent");
      await update({ blockCaps: enabled, ...(percent != null ? { maxCapsPercent: percent } : {}) });
      await interaction.reply({
        embeds: [
          successEmbed(
            `Caps filter ${enabled ? "enabled" : "disabled"}`,
            percent != null ? `Maximum caps: ${percent}%` : undefined,
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === "spam") {
      const maxMessages = interaction.options.getInteger("max-messages", true);
      const seconds = interaction.options.getInteger("seconds", true);
      await update({ spamMaxMessages: maxMessages, spamWindowSeconds: seconds });
      await interaction.reply({
        embeds: [successEmbed("Spam filter updated", `More than ${maxMessages} messages in ${seconds} second(s) is spam.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "action") {
      const filter = interaction.options.getString("filter", true) as ActionTarget;
      const action = interaction.options.getString("action", true) as AutomodAction;
      const field = ACTION_FIELDS[filter];
      const data: Prisma.AutomodConfigUpdateInput = {};
      data[field] = action;
      await update(data);
      await interaction.reply({
        embeds: [
          successEmbed(
            "Auto-mod action updated",
            `${ACTION_TARGET_LABELS[filter]}: **${AUTOMOD_ACTION_LABELS[action]}**`,
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === "ignore-channel" || sub === "unignore-channel") {
      const channel = interaction.options.getChannel("channel", true);
      const ids = parseJsonArray(config.ignoreChannels);
      const index = ids.indexOf(channel.id);
      if (sub === "ignore-channel" && index === -1) ids.push(channel.id);
      if (sub === "unignore-channel" && index !== -1) ids.splice(index, 1);
      await update({ ignoreChannels: JSON.stringify(ids) });
      await interaction.reply({
        embeds: [successEmbed(sub === "ignore-channel" ? "Channel ignored" : "Channel no longer ignored", `${channel}`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "ignore-role" || sub === "unignore-role") {
      const role = interaction.options.getRole("role", true);
      const ids = parseJsonArray(config.ignoreRoles);
      const index = ids.indexOf(role.id);
      if (sub === "ignore-role" && index === -1) ids.push(role.id);
      if (sub === "unignore-role" && index !== -1) ids.splice(index, 1);
      await update({ ignoreRoles: JSON.stringify(ids) });
      await interaction.reply({
        embeds: [successEmbed(sub === "ignore-role" ? "Role ignored" : "Role no longer ignored", `${role}`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "warn-limit") {
      const amount = interaction.options.getInteger("amount", true);
      await update({ warnLimit: amount });
      await interaction.reply({
        embeds: [successEmbed("Warning limit updated", `Members are timed out after ${amount} auto-mod warning(s).`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "timeout") {
      const minutes = interaction.options.getInteger("minutes", true);
      await update({ timeoutMinutes: minutes });
      await interaction.reply({
        embeds: [successEmbed("Auto-mod timeout updated", `Timeouts last ${minutes} minute(s).`)],
        ephemeral: true,
      });
      return;
    }

    const embed = new EmbedBuilder()
      .setTitle("Auto-mod status")
      .setColor(config.enabled ? 0x22c55e : 0xef4444)
      .addFields(
        { name: "Enabled", value: config.enabled ? "Yes" : "No", inline: true },
        { name: "Invite filter", value: config.blockInvites ? "On" : "Off", inline: true },
        { name: "Link filter", value: config.blockExternalLinks ? "On" : "Off", inline: true },
        { name: "Caps filter", value: config.blockCaps ? `On (${config.maxCapsPercent}%)` : "Off", inline: true },
        { name: "Spam filter", value: `${config.spamMaxMessages} msg / ${config.spamWindowSeconds}s`, inline: true },
        { name: "Banned words", value: String(parseJsonArray(config.bannedWords).length), inline: true },
        { name: "Allowed domains", value: String(parseJsonArray(config.allowedDomains).length), inline: true },
        { name: "Ignored channels", value: String(parseJsonArray(config.ignoreChannels).length), inline: true },
        { name: "Ignored roles", value: String(parseJsonArray(config.ignoreRoles).length), inline: true },
        { name: "Warning limit", value: String(config.warnLimit), inline: true },
        { name: "Timeout", value: `${config.timeoutMinutes} min`, inline: true },
        {
          name: "Actions",
          value: [
            `Invites/links: **${AUTOMOD_ACTION_LABELS[config.actionLink as AutomodAction] ?? config.actionLink}**`,
            `Spam: **${AUTOMOD_ACTION_LABELS[config.actionSpam as AutomodAction] ?? config.actionSpam}**`,
            `Words: **${AUTOMOD_ACTION_LABELS[config.actionWord as AutomodAction] ?? config.actionWord}**`,
            `Caps: **${AUTOMOD_ACTION_LABELS[config.actionCaps as AutomodAction] ?? config.actionCaps}**`,
          ].join("\n"),
          inline: false,
        },
      )
      .setFooter({ text: "GuardBot" });

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};

export const settingsCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("settings")
    .setDescription("Show an overview of the server configuration")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageGuild],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const [settings, automod, panels, openTickets, roleRequests] = await Promise.all([
      getGuildSettings(guild.id),
      getAutomodConfig(guild.id),
      prisma.ticketPanel.count({ where: { guildId: guild.id } }),
      prisma.ticket.count({ where: { guildId: guild.id, status: "OPEN" } }),
      prisma.roleRequest.count({ where: { guildId: guild.id, status: { in: ["PENDING_VOUCH", "PENDING_REVIEW"] } } }),
    ]);

    const dashboard = `${config.APP_URL}/dashboard/${guild.id}`;
    const autoRoles = parseJsonArray(settings.autoRoleIds);

    const embed = new EmbedBuilder()
      .setTitle(`${guild.name} settings`)
      .setColor(0x6366f1)
      .setThumbnail(guild.iconURL({ size: 128 }))
      .setDescription(`Open the [web dashboard](${dashboard}) to edit everything with a full interface.`)
      .addFields(
        { name: "Welcome", value: settings.welcomeEnabled ? "Enabled" : "Disabled", inline: true },
        { name: "Goodbye", value: settings.goodbyeEnabled ? "Enabled" : "Disabled", inline: true },
        { name: "Auto-roles", value: String(autoRoles.length), inline: true },
        { name: "Auto-mod", value: automod.enabled ? "Enabled" : "Disabled", inline: true },
        { name: "Live alerts", value: settings.liveEnabled ? "Enabled" : "Disabled", inline: true },
        { name: "Post alerts", value: settings.postEnabled ? "Enabled" : "Disabled", inline: true },
        { name: "Ticket panels", value: String(panels), inline: true },
        { name: "Open tickets", value: String(openTickets), inline: true },
        { name: "Pending role requests", value: String(roleRequests), inline: true },
        { name: "Mod log", value: settings.modLogChannelId ? `<#${settings.modLogChannelId}>` : "Not set", inline: true },
        { name: "Ticket log", value: settings.ticketLogChannelId ? `<#${settings.ticketLogChannelId}>` : "Not set", inline: true },
        { name: "Activity log", value: settings.activityLogChannelId ? `<#${settings.activityLogChannelId}>` : "Not set", inline: true },
      )
      .setFooter({ text: "GuardBot" });

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};

function infoListEmbed(title: string, entries: string[]): EmbedBuilder {
  const visible = entries.slice(0, 40);
  const description = visible.join(", ");
  return new EmbedBuilder()
    .setTitle(`${title} (${entries.length})`)
    .setColor(0x6366f1)
    .setDescription(description.length > 4000 ? `${description.slice(0, 3990)}…` : description)
    .setFooter({ text: "GuardBot" });
}

export const configCommands: Command[] = [logsCommand, automodCommand, settingsCommand];

```

## apps/bot/src/commands/index.ts

```ts
import type { Command } from "../types";
import { moderationCommands } from "./moderation";
import { welcomeCommands } from "./welcome";
import { ticketCommands } from "./tickets";
import { liveCommands } from "./live";
import { postCommands } from "./posts";
import { utilityCommands } from "./utility";
import { roleRequestCommands } from "./roleRequests";
import { announcementCommands } from "./announcement";
import { broadcastCommands } from "./broadcast";
import { configCommands } from "./config";
import { communityCommands } from "./community";

export const commands: Command[] = [
  ...moderationCommands,
  ...welcomeCommands,
  ...ticketCommands,
  ...liveCommands,
  ...postCommands,
  ...roleRequestCommands,
  ...announcementCommands,
  ...configCommands,
  ...communityCommands,
  ...broadcastCommands,
  ...utilityCommands,
];

export function loadCommands(): Map<string, Command> {
  const map = new Map<string, Command>();
  for (const command of commands) {
    map.set(command.data.name, command);
  }
  return map;
}

```

## apps/bot/src/commands/live.ts

```ts
import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { prisma } from "../lib/db";
import { errorEmbed, successEmbed } from "../lib/embeds";
import { invalidateConfigCache } from "../lib/settings";
import { announceLive, findLiveActivity } from "../services/live";
import type { Command } from "../types";

export const liveConfigCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("liveconfig")
    .setDescription("Configure Kick and TikTok live notifications")
    .addSubcommand((sub) =>
      sub
        .setName("channel")
        .setDescription("Set the announcement channel")
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Where announcements are sent")
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("role")
        .setDescription("Set the role that gets pinged")
        .addRoleOption((option) => option.setName("role").setDescription("The role to ping").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("everyone")
        .setDescription("Toggle @everyone on live announcements")
        .addBooleanOption((option) => option.setName("enabled").setDescription("Enable the ping").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("here")
        .setDescription("Toggle @here on live announcements")
        .addBooleanOption((option) => option.setName("enabled").setDescription("Enable the ping").setRequired(true)),
    )
    .addSubcommand((sub) => sub.setName("enable").setDescription("Enable the notifications"))
    .addSubcommand((sub) => sub.setName("disable").setDescription("Disable the notifications"))
    .addSubcommand((sub) => sub.setName("status").setDescription("Show the current configuration"))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageGuild],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const sub = interaction.options.getSubcommand();

    const settings = await prisma.guildSettings.upsert({
      where: { guildId: guild.id },
      update: {},
      create: { guildId: guild.id },
    });

    if (sub === "channel") {
      const channel = interaction.options.getChannel("channel", true);
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { liveChannelId: channel.id } });
      invalidateConfigCache(guild.id);
      await interaction.reply({ embeds: [successEmbed("Announcement channel updated", `Live announcements go to ${channel}.`)], ephemeral: true });
      return;
    }

    if (sub === "role") {
      const role = interaction.options.getRole("role", true);
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { liveRoleId: role.id } });
      invalidateConfigCache(guild.id);
      await interaction.reply({ embeds: [successEmbed("Ping role updated", `${role} will be pinged.`)], ephemeral: true });
      return;
    }

    if (sub === "everyone" || sub === "here") {
      const enabled = interaction.options.getBoolean("enabled", true);
      const field = sub === "everyone" ? "livePingEveryone" : "livePingHere";
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { [field]: enabled } });
      invalidateConfigCache(guild.id);
      await interaction.reply({
        embeds: [successEmbed(`${sub === "everyone" ? "@everyone" : "@here"} ping ${enabled ? "enabled" : "disabled"}`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "enable") {
      if (!settings.liveChannelId) {
        await interaction.reply({
          embeds: [errorEmbed("No announcement channel set.", "Use `/liveconfig channel` first.")],
          ephemeral: true,
        });
        return;
      }
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { liveEnabled: true } });
      invalidateConfigCache(guild.id);
      await interaction.reply({ embeds: [successEmbed("Live notifications enabled")], ephemeral: true });
      return;
    }

    if (sub === "disable") {
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { liveEnabled: false } });
      invalidateConfigCache(guild.id);
      await interaction.reply({ embeds: [successEmbed("Live notifications disabled")], ephemeral: true });
      return;
    }

    await interaction.reply({
      embeds: [
        {
          title: "Live notification status",
          color: 0x6366f1,
          fields: [
            { name: "Enabled", value: settings.liveEnabled ? "Yes" : "No", inline: true },
            { name: "Channel", value: settings.liveChannelId ? `<#${settings.liveChannelId}>` : "Not set", inline: true },
            { name: "Ping role", value: settings.liveRoleId ? `<@&${settings.liveRoleId}>` : "Not set", inline: true },
            { name: "@everyone", value: settings.livePingEveryone ? "Enabled" : "Disabled", inline: true },
            { name: "@here", value: settings.livePingHere ? "Enabled" : "Disabled", inline: true },
          ],
          footer: { text: "GuardBot" },
        },
      ],
      ephemeral: true,
    });
  },
};

export const liveCheckCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("livecheck")
    .setDescription("Scan for members with detected Kick or TikTok streams")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageGuild],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    await interaction.deferReply({ ephemeral: true });

    const settings = await prisma.guildSettings.upsert({
      where: { guildId: guild.id },
      update: {},
      create: { guildId: guild.id },
    });

    if (!settings.liveEnabled || !settings.liveChannelId) {
      await interaction.editReply({
        embeds: [errorEmbed("Live notifications are disabled.", "Enable them with `/liveconfig enable`.")],
      });
      return;
    }

    const members = await guild.members.fetch({ withPresences: true }).catch(() => null);

    if (!members) {
      await interaction.editReply({
        embeds: [
          errorEmbed(
            "Could not fetch the members.",
            "The Guild Members and Presence intents must be enabled in the Discord developer portal.",
          ),
        ],
      });
      return;
    }

    const accounts = await prisma.liveStreamAccount.findMany({
      where: { guildId: guild.id, platform: { in: ["Kick", "TikTok"] } },
      select: { platform: true, username: true },
    });

    let announced = 0;
    for (const member of members.values()) {
      const activity = findLiveActivity(member.presence?.activities ?? [], accounts);
      if (!activity) continue;
      const sent = await announceLive(guild, member, activity);
      if (sent) announced += 1;
    }

    await interaction.editReply({
      embeds: [
        successEmbed(
          "Live scan complete",
          `${announced} member(s) with a detected Kick or TikTok streaming activity were announced.`,
        ),
      ],
    });
  },
};

export const liveCommands: Command[] = [liveConfigCommand, liveCheckCommand];

```

## apps/bot/src/commands/moderation.ts

```ts
import { PermissionFlagsBits, SlashCommandBuilder, type Role, type TextChannel } from "discord.js";
import { CASE_COLORS, CASE_LABELS, type CaseType } from "@guardbot/shared";
import { prisma } from "../lib/db";
import { errorEmbed, infoEmbed, successEmbed, warnEmbed } from "../lib/embeds";
import { addWarning, formatMs, recordCase, tryDirectMessage } from "../services/moderation";
import type { Command } from "../types";

function durationOptions(maxMinutes = 60 * 24 * 28) {
  return new SlashCommandBuilder()
    .addIntegerOption((option) =>
      option
        .setName("duration")
        .setDescription("How long the timeout lasts (in minutes)")
        .setMinValue(1)
        .setMaxValue(maxMinutes)
        .setRequired(true),
    );
}

export const banCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("ban")
    .setDescription("Ban a member from the server")
    .addUserOption((option) => option.setName("user").setDescription("The member to ban").setRequired(true))
    .addStringOption((option) => option.setName("reason").setDescription("Why are you banning them?"))
    .addIntegerOption((option) =>
      option.setName("days").setDescription("How many days of messages to delete (0-7)").setMinValue(0).setMaxValue(7),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.BanMembers],
  botPermissions: [PermissionFlagsBits.BanMembers],
  guildOnly: true,
  async execute({ interaction, guild, client }) {
    if (!guild) return;
    const user = interaction.options.getUser("user", true);
    const reason = interaction.options.getString("reason") ?? "No reason provided";
    const days = interaction.options.getInteger("days") ?? 0;

    if (user.id === interaction.user.id) {
      await interaction.reply({ embeds: [errorEmbed("You cannot ban yourself.")], ephemeral: true });
      return;
    }

    const member = await guild.members.fetch(user.id).catch(() => null);
    if (member?.permissions.has(PermissionFlagsBits.Administrator)) {
      await interaction.reply({
        embeds: [errorEmbed("That member has the Administrator permission and cannot be banned.")],
        ephemeral: true,
      });
      return;
    }

    try {
      await guild.bans.create(user.id, { reason, deleteMessageSeconds: days * 86400 });
    } catch (error) {
      await interaction.reply({
        embeds: [errorEmbed("Could not ban that member.", (error as Error).message)],
        ephemeral: true,
      });
      return;
    }

    await tryDirectMessage(
      client,
      user.id,
      warnEmbed(`You have been banned from ${guild.name}`, `Reason: ${reason}`),
    );

    const caseNumber = await recordCase({
      guild,
      type: "BAN",
      targetId: user.id,
      targetTag: user.tag,
      moderatorId: interaction.user.id,
      reason,
      meta: { deletedDays: days },
    });

    await interaction.reply({
      embeds: [
        successEmbed(
          "Member banned",
          `<@${user.id}> has been banned. Case #${caseNumber} has been created.`,
        ),
      ],
      ephemeral: true,
    });
  },
};

export const unbanCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("unban")
    .setDescription("Unban a user by id")
    .addStringOption((option) => option.setName("user").setDescription("The user id to unban").setRequired(true))
    .addStringOption((option) => option.setName("reason").setDescription("Why are you unbanning them?"))
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.BanMembers],
  botPermissions: [PermissionFlagsBits.BanMembers],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const userId = interaction.options.getString("user", true).replace(/\D/g, "");
    const reason = interaction.options.getString("reason") ?? "No reason provided";

    const ban = await guild.bans.fetch(userId).catch(() => null);
    if (!ban) {
      await interaction.reply({ embeds: [errorEmbed("That user is not banned.")], ephemeral: true });
      return;
    }

    await guild.bans.remove(userId, reason);

    const caseNumber = await recordCase({
      guild,
      type: "UNBAN",
      targetId: userId,
      targetTag: ban.user.tag,
      moderatorId: interaction.user.id,
      reason,
    });

    await interaction.reply({
      embeds: [successEmbed("Member unbanned", `Case #${caseNumber} has been created.`)],
      ephemeral: true,
    });
  },
};

export const kickCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("kick")
    .setDescription("Kick a member from the server")
    .addUserOption((option) => option.setName("user").setDescription("The member to kick").setRequired(true))
    .addStringOption((option) => option.setName("reason").setDescription("Why are you kicking them?"))
    .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.KickMembers],
  botPermissions: [PermissionFlagsBits.KickMembers],
  guildOnly: true,
  async execute({ interaction, guild, client }) {
    if (!guild) return;
    const user = interaction.options.getUser("user", true);
    const reason = interaction.options.getString("reason") ?? "No reason provided";

    const member = await guild.members.fetch(user.id).catch(() => null);
    if (!member) {
      await interaction.reply({ embeds: [errorEmbed("That member is not in this server.")], ephemeral: true });
      return;
    }

    if (!member.kickable) {
      await interaction.reply({
        embeds: [errorEmbed("I cannot kick that member (they are above me in the role hierarchy).")],
        ephemeral: true,
      });
      return;
    }

    await member.kick(reason);
    await tryDirectMessage(client, user.id, warnEmbed(`You have been kicked from ${guild.name}`, `Reason: ${reason}`));

    const caseNumber = await recordCase({
      guild,
      type: "KICK",
      targetId: user.id,
      targetTag: user.tag,
      moderatorId: interaction.user.id,
      reason,
    });

    await interaction.reply({
      embeds: [successEmbed("Member kicked", `<@${user.id}> was kicked. Case #${caseNumber}.`)],
      ephemeral: true,
    });
  },
};

export const muteCommand: Command = {
  data: durationOptions()
    .setName("mute")
    .setDescription("Timeout a member for a given amount of time")
    .addUserOption((option) => option.setName("user").setDescription("The member to time out").setRequired(true))
    .addStringOption((option) => option.setName("reason").setDescription("Why are you timing them out?"))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ModerateMembers],
  botPermissions: [PermissionFlagsBits.ModerateMembers],
  guildOnly: true,
  async execute({ interaction, guild, client }) {
    if (!guild) return;
    const user = interaction.options.getUser("user", true);
    const minutes = interaction.options.getInteger("duration", true);
    const reason = interaction.options.getString("reason") ?? "No reason provided";

    const member = await guild.members.fetch(user.id).catch(() => null);
    if (!member) {
      await interaction.reply({ embeds: [errorEmbed("That member is not in this server.")], ephemeral: true });
      return;
    }

    if (!member.moderatable) {
      await interaction.reply({
        embeds: [errorEmbed("I cannot timeout that member (they are above me in the role hierarchy).")],
        ephemeral: true,
      });
      return;
    }

    const durationMs = minutes * 60_000;
    await member.timeout(durationMs, reason);
    await tryDirectMessage(
      client,
      user.id,
      warnEmbed(`You have been timed out in ${guild.name}`, `Reason: ${reason}\nDuration: ${minutes} minute(s).`),
    );

    const caseNumber = await recordCase({
      guild,
      type: "MUTE",
      targetId: user.id,
      targetTag: user.tag,
      moderatorId: interaction.user.id,
      reason,
      durationMs,
    });

    await interaction.reply({
      embeds: [
        successEmbed("Member timed out", `<@${user.id}> was timed out for ${minutes} minute(s). Case #${caseNumber}.`),
      ],
      ephemeral: true,
    });
  },
};

export const unmuteCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("unmute")
    .setDescription("Remove the timeout of a member")
    .addUserOption((option) => option.setName("user").setDescription("The member to unmute").setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ModerateMembers],
  botPermissions: [PermissionFlagsBits.ModerateMembers],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const user = interaction.options.getUser("user", true);
    const member = await guild.members.fetch(user.id).catch(() => null);
    if (!member) {
      await interaction.reply({ embeds: [errorEmbed("That member is not in this server.")], ephemeral: true });
      return;
    }

    await member.timeout(null);

    const caseNumber = await recordCase({
      guild,
      type: "UNMUTE",
      targetId: user.id,
      targetTag: user.tag,
      moderatorId: interaction.user.id,
      reason: "Timeout removed",
    });

    await interaction.reply({
      embeds: [successEmbed("Timeout removed", `<@${user.id}> can talk again. Case #${caseNumber}.`)],
      ephemeral: true,
    });
  },
};

export const warnCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("warn")
    .setDescription("Warn a member")
    .addUserOption((option) => option.setName("user").setDescription("The member to warn").setRequired(true))
    .addStringOption((option) => option.setName("reason").setDescription("Why are you warning them?").setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ModerateMembers],
  guildOnly: true,
  async execute({ interaction, guild, client }) {
    if (!guild) return;
    const user = interaction.options.getUser("user", true);
    const reason = interaction.options.getString("reason", true);

    const total = await addWarning(guild.id, user.id, interaction.user.id, reason);
    await tryDirectMessage(client, user.id, warnEmbed(`You have been warned in ${guild.name}`, `Reason: ${reason}`));

    const caseNumber = await recordCase({
      guild,
      type: "WARN",
      targetId: user.id,
      targetTag: user.tag,
      moderatorId: interaction.user.id,
      reason,
      meta: { warningCount: total },
    });

    await interaction.reply({
      embeds: [
        successEmbed(
          "Member warned",
          `<@${user.id}> now has ${total} warning(s). Case #${caseNumber}.`,
        ),
      ],
      ephemeral: true,
    });
  },
};

export const warningsCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("warnings")
    .setDescription("List the warnings of a member")
    .addUserOption((option) => option.setName("user").setDescription("The member to check").setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ModerateMembers],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const user = interaction.options.getUser("user", true);
    const warnings = await prisma.warning.findMany({
      where: { guildId: guild.id, userId: user.id },
      orderBy: { createdAt: "desc" },
      take: 25,
    });

    if (warnings.length === 0) {
      await interaction.reply({ embeds: [successEmbed("No warnings", `<@${user.id}> has no warnings.`)], ephemeral: true });
      return;
    }

    const lines = warnings.map(
      (warning, index) =>
        `**${index + 1}.** ${warning.reason} — <@${warning.moderatorId}> • <t:${Math.floor(warning.createdAt.getTime() / 1000)}:R>`,
    );

    await interaction.reply({
      embeds: [
        {
          title: `Warnings for ${user.username} (${warnings.length})`,
          color: 0xf59e0b,
          description: lines.join("\n"),
          footer: { text: "GuardBot" },
        },
      ],
      ephemeral: true,
    });
  },
};

export const removeWarnCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("removewarn")
    .setDescription("Remove every warning from a member")
    .addUserOption((option) => option.setName("user").setDescription("The member to clear").setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ModerateMembers],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const user = interaction.options.getUser("user", true);
    const { count } = await prisma.warning.deleteMany({ where: { guildId: guild.id, userId: user.id } });

    const caseNumber = await recordCase({
      guild,
      type: "UNWARN",
      targetId: user.id,
      targetTag: user.tag,
      moderatorId: interaction.user.id,
      reason: `${count} warning(s) removed`,
    });

    await interaction.reply({
      embeds: [successEmbed("Warnings cleared", `Removed ${count} warning(s). Case #${caseNumber}.`)],
      ephemeral: true,
    });
  },
};

export const purgeCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("purge")
    .setDescription("Delete a number of recent messages")
    .addIntegerOption((option) =>
      option.setName("amount").setDescription("How many messages to delete (1-100)").setMinValue(1).setMaxValue(100).setRequired(true),
    )
    .addStringOption((option) => option.setName("reason").setDescription("Why are you deleting these messages?"))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageMessages],
  botPermissions: [PermissionFlagsBits.ManageMessages],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const amount = interaction.options.getInteger("amount", true);
    const reason = interaction.options.getString("reason") ?? "No reason provided";

    const channel = interaction.channel;
    if (!channel || !channel.isTextBased() || channel.isDMBased()) {
      await interaction.reply({ embeds: [errorEmbed("This command cannot be used here.")], ephemeral: true });
      return;
    }

    const textChannel = channel as TextChannel;
    const deleted = await textChannel.bulkDelete(amount, true).catch(() => null);
    if (!deleted) {
      await interaction.reply({
        embeds: [errorEmbed("Could not delete the messages.", "Messages older than 14 days cannot be deleted.")],
        ephemeral: true,
      });
      return;
    }

    const caseNumber = await recordCase({
      guild,
      type: "PURGE",
      targetId: textChannel.id,
      targetTag: `#${textChannel.name}`,
      moderatorId: interaction.user.id,
      reason,
      meta: { deleted: deleted.size },
    });

    await interaction.reply({
      embeds: [successEmbed("Messages purged", `Deleted ${deleted.size} message(s). Case #${caseNumber}.`)],
      ephemeral: true,
    });
  },
};

export const slowmodeCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("slowmode")
    .setDescription("Set the slowmode delay of this channel")
    .addIntegerOption((option) =>
      option.setName("seconds").setDescription("Delay in seconds (0-21600)").setMinValue(0).setMaxValue(21600).setRequired(true),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageChannels],
  botPermissions: [PermissionFlagsBits.ManageChannels],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const seconds = interaction.options.getInteger("seconds", true);
    const channel = interaction.channel;

    if (!channel || !("setRateLimitPerUser" in channel)) {
      await interaction.reply({ embeds: [errorEmbed("Slowmode cannot be set in this channel.")], ephemeral: true });
      return;
    }

    const textChannel = channel as TextChannel;
    await textChannel.setRateLimitPerUser(seconds, `Slowmode set by ${interaction.user.tag}`);

    const caseNumber = await recordCase({
      guild,
      type: "SLOWMODE",
      targetId: textChannel.id,
      targetTag: `#${textChannel.name}`,
      moderatorId: interaction.user.id,
      reason: `Slowmode set to ${seconds} second(s)`,
      durationMs: seconds * 1000,
    });

    await interaction.reply({
      embeds: [successEmbed("Slowmode updated", `Slowmode is now ${seconds} second(s). Case #${caseNumber}.`)],
      ephemeral: true,
    });
  },
};

export const lockCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("lock")
    .setDescription("Lock the current channel")
    .addStringOption((option) => option.setName("reason").setDescription("Why is the channel locked?"))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageChannels],
  botPermissions: [PermissionFlagsBits.ManageChannels],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const reason = interaction.options.getString("reason") ?? "No reason provided";
    const channel = interaction.channel;

    if (!channel || !("permissionOverwrites" in channel)) {
      await interaction.reply({ embeds: [errorEmbed("This channel cannot be locked.")], ephemeral: true });
      return;
    }

    const textChannel = channel as TextChannel;
    const everyone = guild.roles.everyone;
    await textChannel.permissionOverwrites.edit(
      everyone,
      { SendMessages: false },
      { reason: `Locked by ${interaction.user.tag}: ${reason}` },
    );

    const caseNumber = await recordCase({
      guild,
      type: "LOCK",
      targetId: textChannel.id,
      targetTag: `#${textChannel.name}`,
      moderatorId: interaction.user.id,
      reason,
    });

    await interaction.reply({
      embeds: [successEmbed("Channel locked", `#${textChannel.name} is now locked. Case #${caseNumber}.`)],
      ephemeral: true,
    });
  },
};

export const unlockCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("unlock")
    .setDescription("Unlock the current channel")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageChannels],
  botPermissions: [PermissionFlagsBits.ManageChannels],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const channel = interaction.channel;

    if (!channel || !("permissionOverwrites" in channel)) {
      await interaction.reply({ embeds: [errorEmbed("This channel cannot be unlocked.")], ephemeral: true });
      return;
    }

    const textChannel = channel as TextChannel;
    const everyone = guild.roles.everyone;
    await textChannel.permissionOverwrites.edit(
      everyone,
      { SendMessages: null },
      { reason: `Unlocked by ${interaction.user.tag}` },
    );

    const caseNumber = await recordCase({
      guild,
      type: "UNLOCK",
      targetId: textChannel.id,
      targetTag: `#${textChannel.name}`,
      moderatorId: interaction.user.id,
      reason: "Channel unlocked",
    });

    await interaction.reply({
      embeds: [successEmbed("Channel unlocked", `#${textChannel.name} is open again. Case #${caseNumber}.`)],
      ephemeral: true,
    });
  },
};

export const modlogsCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("modlogs")
    .setDescription("Show the most recent moderation cases")
    .addIntegerOption((option) =>
      option.setName("amount").setDescription("How many cases to show (1-25)").setMinValue(1).setMaxValue(25),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ModerateMembers],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const amount = interaction.options.getInteger("amount") ?? 10;

    const cases = await prisma.case.findMany({
      where: { guildId: guild.id },
      orderBy: { createdAt: "desc" },
      take: amount,
    });

    if (cases.length === 0) {
      await interaction.reply({ embeds: [successEmbed("No cases yet", "This server has no moderation history yet.")], ephemeral: true });
      return;
    }

    const lines = cases.map(
      (entry) =>
        `#${entry.caseNumber} **${CASE_LABELS[entry.type as keyof typeof CASE_LABELS] ?? entry.type}** — ${
          entry.targetTag ? `<@${entry.targetId}>` : "server"
        } • <t:${Math.floor(entry.createdAt.getTime() / 1000)}:R>`,
    );

    await interaction.reply({
      embeds: [
        {
          title: `Recent cases (${cases.length})`,
          color: 0x6366f1,
          description: lines.join("\n"),
          footer: { text: "GuardBot" },
        },
      ],
      ephemeral: true,
    });
  },
};

export const caseCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("case")
    .setDescription("Show a moderation case")
    .addIntegerOption((option) =>
      option.setName("number").setDescription("The case number").setMinValue(1).setRequired(true),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ModerateMembers],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const caseNumber = interaction.options.getInteger("number", true);

    const entry = await prisma.case.findUnique({
      where: { guildId_caseNumber: { guildId: guild.id, caseNumber } },
    });
    if (!entry) {
      await interaction.reply({ embeds: [errorEmbed("Case not found", `No case #${caseNumber} exists in this server.`)], ephemeral: true });
      return;
    }

    const type = entry.type as keyof typeof CASE_LABELS;
    const embed = {
      title: `Case #${entry.caseNumber} • ${CASE_LABELS[type] ?? entry.type}`,
      color: CASE_COLORS[type] ?? 0x6366f1,
      fields: [
        { name: "Target", value: entry.targetTag ? `${entry.targetTag} (\`${entry.targetId}\`)` : `<@${entry.targetId}>`, inline: false },
        { name: "Moderator", value: `<@${entry.moderatorId}>`, inline: true },
        { name: "Created", value: `<t:${Math.floor(entry.createdAt.getTime() / 1000)}:F>`, inline: true },
        { name: "Reason", value: entry.reason, inline: false },
        ...(entry.durationMs ? [{ name: "Duration", value: formatMs(entry.durationMs), inline: true }] : []),
        ...(entry.meta ? [{ name: "Details", value: `\`\`\`json\n${entry.meta.slice(0, 900)}\n\`\`\``, inline: false }] : []),
      ],
      footer: { text: "GuardBot" },
      timestamp: new Date().toISOString(),
    };

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};

export const deleteCaseCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("delcase")
    .setDescription("Delete a moderation case from the history")
    .addIntegerOption((option) =>
      option.setName("number").setDescription("The case number").setMinValue(1).setRequired(true),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false),
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const caseNumber = interaction.options.getInteger("number", true);
    const { count } = await prisma.case.deleteMany({ where: { guildId: guild.id, caseNumber } });

    if (count === 0) {
      await interaction.reply({ embeds: [errorEmbed("Case not found", `No case #${caseNumber} exists in this server.`)], ephemeral: true });
      return;
    }

    await interaction.reply({ embeds: [successEmbed("Case deleted", `Case #${caseNumber} was removed from the history.`)], ephemeral: true });
  },
};

export const softbanCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("softban")
    .setDescription("Ban and immediately unban a member to delete their messages")
    .addUserOption((option) => option.setName("user").setDescription("The member to softban").setRequired(true))
    .addStringOption((option) => option.setName("reason").setDescription("Why are you softbanning them?"))
    .addIntegerOption((option) =>
      option.setName("days").setDescription("How many days of messages to delete (0-7)").setMinValue(0).setMaxValue(7),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.BanMembers],
  botPermissions: [PermissionFlagsBits.BanMembers],
  guildOnly: true,
  async execute({ interaction, guild, client }) {
    if (!guild) return;
    const user = interaction.options.getUser("user", true);
    const reason = interaction.options.getString("reason") ?? "No reason provided";
    const days = interaction.options.getInteger("days") ?? 1;

    if (user.id === interaction.user.id) {
      await interaction.reply({ embeds: [errorEmbed("You cannot softban yourself.")], ephemeral: true });
      return;
    }

    const member = await guild.members.fetch(user.id).catch(() => null);
    if (member?.permissions.has(PermissionFlagsBits.Administrator)) {
      await interaction.reply({
        embeds: [errorEmbed("That member has the Administrator permission and cannot be softbanned.")],
        ephemeral: true,
      });
      return;
    }

    try {
      await guild.bans.create(user.id, { reason: `Softban: ${reason}`, deleteMessageSeconds: days * 86400 });
      await guild.bans.remove(user.id, `Softban: ${reason}`);
    } catch (error) {
      await interaction.reply({
        embeds: [errorEmbed("Could not softban that member.", (error as Error).message)],
        ephemeral: true,
      });
      return;
    }

    await tryDirectMessage(
      client,
      user.id,
      warnEmbed(`You have been softbanned from ${guild.name}`, `Reason: ${reason}\nYou may rejoin with a new invite.`),
    );

    const caseNumber = await recordCase({
      guild,
      type: "SOFTBAN",
      targetId: user.id,
      targetTag: user.tag,
      moderatorId: interaction.user.id,
      reason,
      meta: { softban: true, deletedDays: days },
    });

    await interaction.reply({
      embeds: [
        successEmbed(
          "Member softbanned",
          `<@${user.id}> was removed and their recent messages were deleted. Case #${caseNumber}.`,
        ),
      ],
      ephemeral: true,
    });
  },
};

export const roleCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("role")
    .setDescription("Add or remove a role from a member")
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("Give a role to a member")
        .addUserOption((option) => option.setName("user").setDescription("The member").setRequired(true))
        .addRoleOption((option) => option.setName("role").setDescription("The role to give").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove a role from a member")
        .addUserOption((option) => option.setName("user").setDescription("The member").setRequired(true))
        .addRoleOption((option) => option.setName("role").setDescription("The role to remove").setRequired(true)),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageRoles],
  botPermissions: [PermissionFlagsBits.ManageRoles],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const sub = interaction.options.getSubcommand();
    const user = interaction.options.getUser("user", true);
    const role = interaction.options.getRole("role", true) as Role;

    if (role.id === guild.id) {
      await interaction.reply({ embeds: [errorEmbed("The @everyone role cannot be assigned.")], ephemeral: true });
      return;
    }
    if (role.managed) {
      await interaction.reply({ embeds: [errorEmbed("That role is managed by an integration and cannot be assigned.")], ephemeral: true });
      return;
    }

    const member = await guild.members.fetch(user.id).catch(() => null);
    if (!member) {
      await interaction.reply({ embeds: [errorEmbed("That member is not in this server.")], ephemeral: true });
      return;
    }

    const me = guild.members.me;
    if (!me || role.position >= me.roles.highest.position) {
      await interaction.reply({
        embeds: [errorEmbed("I cannot manage that role.", "Move my role above it in the server settings.")],
        ephemeral: true,
      });
      return;
    }

    try {
      if (sub === "add") {
        await member.roles.add(role, `Added by ${interaction.user.tag}`);
      } else {
        await member.roles.remove(role, `Removed by ${interaction.user.tag}`);
      }
    } catch (error) {
      await interaction.reply({ embeds: [errorEmbed("Could not update the roles.", (error as Error).message)], ephemeral: true });
      return;
    }

    await interaction.reply({
      embeds: [
        successEmbed(
          sub === "add" ? "Role added" : "Role removed",
          `${role} was ${sub === "add" ? "given to" : "removed from"} ${member}.`,
        ),
      ],
      ephemeral: true,
    });
  },
};

export const nicknameCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("nickname")
    .setDescription("Change or reset the nickname of a member")
    .addUserOption((option) => option.setName("user").setDescription("The member").setRequired(true))
    .addStringOption((option) =>
      option.setName("name").setDescription("The new nickname (leave empty to reset)").setMaxLength(32),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageNicknames)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageNicknames],
  botPermissions: [PermissionFlagsBits.ManageNicknames],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const user = interaction.options.getUser("user", true);
    const name = interaction.options.getString("name")?.trim() || null;

    const member = await guild.members.fetch(user.id).catch(() => null);
    if (!member) {
      await interaction.reply({ embeds: [errorEmbed("That member is not in this server.")], ephemeral: true });
      return;
    }

    if (member.id === guild.ownerId) {
      await interaction.reply({ embeds: [errorEmbed("The server owner's nickname cannot be changed.")], ephemeral: true });
      return;
    }

    try {
      await member.setNickname(name, `Changed by ${interaction.user.tag}`);
    } catch (error) {
      await interaction.reply({ embeds: [errorEmbed("Could not change the nickname.", (error as Error).message)], ephemeral: true });
      return;
    }

    await interaction.reply({
      embeds: [
        successEmbed(
          name ? "Nickname updated" : "Nickname reset",
          name ? `${member} is now called **${name}**.` : `${member} uses their original username again.`,
        ),
      ],
      ephemeral: true,
    });
  },
};

export const nukeCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("nuke")
    .setDescription("Recreate this channel and delete every message in it")
    .addStringOption((option) =>
      option.setName("confirm").setDescription('Type "confirm" to permanently delete the channel history').setRequired(true),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false),
  botPermissions: [PermissionFlagsBits.ManageChannels],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const confirmation = interaction.options.getString("confirm", true).trim().toLowerCase();
    if (confirmation !== "confirm") {
      await interaction.reply({
        embeds: [errorEmbed("Nuke cancelled.", 'You must type `confirm` in the confirm option.')],
        ephemeral: true,
      });
      return;
    }

    const channel = interaction.channel;
    if (!channel || !channel.isTextBased() || channel.isDMBased() || !("clone" in channel)) {
      await interaction.reply({ embeds: [errorEmbed("This channel cannot be recreated.")], ephemeral: true });
      return;
    }

    const textChannel = channel as TextChannel;
    const position = textChannel.position;
    const parentId = textChannel.parentId;

    await interaction.deferReply({ ephemeral: true });

    const cloned = await textChannel.clone({ reason: `Channel nuked by ${interaction.user.tag}` });
    await cloned.setPosition(position).catch(() => undefined);
    await textChannel.delete(`Channel nuked by ${interaction.user.tag}`);

    await cloned.send({
      embeds: [
        successEmbed(
          "Channel cleared",
          `This channel was recreated by ${interaction.user}. ${parentId ? `Previous category: <#${parentId}>.` : ""}`,
        ),
      ],
    });

    await interaction
      .editReply({ embeds: [successEmbed("Channel recreated", `Continue the conversation in ${cloned}.`)] })
      .catch(() => undefined);
  },
};

export const noteCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("note")
    .setDescription("Add or view private staff notes")
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("Add a private note to a member")
        .addUserOption((option) => option.setName("user").setDescription("The member").setRequired(true))
        .addStringOption((option) =>
          option.setName("note").setDescription("The note for other staff").setRequired(true).setMaxLength(1000),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("list")
        .setDescription("List private notes for a member")
        .addUserOption((option) => option.setName("user").setDescription("The member").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove a private note")
        .addStringOption((option) =>
          option.setName("id").setDescription("Note id from /note list").setRequired(true).setMinLength(4).setMaxLength(30),
        ),
    )
    .setDMPermission(false),
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const subcommand = interaction.options.getSubcommand();

    if (subcommand === "add") {
      const user = interaction.options.getUser("user", true);
      const content = interaction.options.getString("note", true);
      const note = await prisma.modNote.create({
        data: { guildId: guild.id, userId: user.id, moderatorId: interaction.user.id, content },
      });
      await interaction.reply({
        embeds: [successEmbed("Note added", `Saved for <@${user.id}>. ID: \`${note.id.slice(0, 8)}\``)],
        ephemeral: true,
      });
      return;
    }

    if (subcommand === "list") {
      const user = interaction.options.getUser("user", true);
      const notes = await prisma.modNote.findMany({
        where: { guildId: guild.id, userId: user.id },
        orderBy: { createdAt: "desc" },
        take: 10,
      });
      if (notes.length === 0) {
        await interaction.reply({ embeds: [infoEmbed("No notes", `<@${user.id}> has no staff notes.`)], ephemeral: true });
        return;
      }

      const lines = notes.map(
        (note) =>
          `\`${note.id.slice(0, 8)}\` — <@${note.moderatorId}> — <t:${Math.floor(note.createdAt.getTime() / 1000)}:R>\n${note.content.slice(0, 300)}`,
      );
      await interaction.reply({ embeds: [infoEmbed(`Notes for ${user.tag}`, lines.join("\n\n"))], ephemeral: true });
      return;
    }

    const id = interaction.options.getString("id", true).trim();
    if (id.length < 4) {
      await interaction.reply({ embeds: [errorEmbed("Invalid note id.")], ephemeral: true });
      return;
    }

    const removed = await prisma.modNote.deleteMany({
      where: { id: { startsWith: id }, guildId: guild.id },
    });
    await interaction.reply({
      embeds: [
        removed.count > 0
          ? successEmbed("Note removed", `${removed.count} note(s) were deleted.`)
          : errorEmbed("Note not found", "Use `/note list` to find the note id."),
      ],
      ephemeral: true,
    });
  },
};

export const modStatsCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("modstats")
    .setDescription("Show moderation activity for this server")
    .addIntegerOption((option) =>
      option.setName("days").setDescription("How many days to include (default 30)").setMinValue(1).setMaxValue(90),
    )
    .addUserOption((option) => option.setName("user").setDescription("Limit stats to one member"))
    .setDMPermission(false),
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const days = interaction.options.getInteger("days") ?? 30;
    const user = interaction.options.getUser("user");
    const since = new Date(Date.now() - days * 86_400_000);
    const timeFilter = { createdAt: { gte: since } };

    const [cases, warnings, notes, tickets, commands] = await Promise.all([
      prisma.case.findMany({
        where: { guildId: guild.id, ...timeFilter, ...(user ? { targetId: user.id } : {}) },
        select: { type: true },
      }),
      prisma.warning.count({
        where: { guildId: guild.id, ...timeFilter, ...(user ? { userId: user.id } : {}) },
      }),
      prisma.modNote.count({
        where: { guildId: guild.id, ...timeFilter, ...(user ? { userId: user.id } : {}) },
      }),
      prisma.ticket.count({
        where: { guildId: guild.id, ...timeFilter, ...(user ? { userId: user.id } : {}) },
      }),
      prisma.commandStat.aggregate({ where: { guildId: guild.id }, _sum: { count: true } }),
    ]);

    const counts = new Map<string, number>();
    for (const record of cases) counts.set(record.type, (counts.get(record.type) ?? 0) + 1);
    const breakdown = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([type, count]) => `${CASE_LABELS[type as CaseType] ?? type}: ${count}`)
      .join("\n");

    const scope = user ? ` for <@${user.id}>` : "";
    const embed = infoEmbed(
      `Moderation statistics${scope}`,
      `Last ${days} day(s), starting <t:${Math.floor(since.getTime() / 1000)}:D>`,
    ).addFields(
      { name: "Cases", value: String(cases.length), inline: true },
      { name: "Warnings", value: String(warnings), inline: true },
      { name: "Staff notes", value: String(notes), inline: true },
      { name: "Tickets opened", value: String(tickets), inline: true },
      { name: "Commands used", value: String(commands._sum.count ?? 0), inline: true },
      { name: "Case breakdown", value: breakdown || "None", inline: false },
    );

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};

export const moderationCommands: Command[] = [
  banCommand,
  unbanCommand,
  kickCommand,
  muteCommand,
  unmuteCommand,
  warnCommand,
  warningsCommand,
  removeWarnCommand,
  purgeCommand,
  slowmodeCommand,
  lockCommand,
  unlockCommand,
  modlogsCommand,
  caseCommand,
  deleteCaseCommand,
  softbanCommand,
  roleCommand,
  nicknameCommand,
  nukeCommand,
  noteCommand,
  modStatsCommand,
];

```

## apps/bot/src/commands/posts.ts

```ts
import { ChannelType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { prisma } from "../lib/db";
import { errorEmbed, successEmbed } from "../lib/embeds";
import { invalidateConfigCache } from "../lib/settings";
import { announcePost } from "../services/live";
import type { Command } from "../types";

export const postConfigCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("postconfig")
    .setDescription("Configure the new post notifications")
    .addSubcommand((sub) =>
      sub
        .setName("forum")
        .setDescription("Announce new posts of a forum channel")
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("The forum channel")
            .addChannelTypes(ChannelType.GuildForum)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("channel")
        .setDescription("Announce every new message of a channel")
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("The post channel")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("announce")
        .setDescription("Set the channel the announcements are posted in")
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("The announcement channel")
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("role")
        .setDescription("Set the role that gets pinged")
        .addRoleOption((option) => option.setName("role").setDescription("The role to ping").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("everyone")
        .setDescription("Toggle @everyone on post announcements")
        .addBooleanOption((option) => option.setName("enabled").setDescription("Enable the ping").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("here")
        .setDescription("Toggle @here on post announcements")
        .addBooleanOption((option) => option.setName("enabled").setDescription("Enable the ping").setRequired(true)),
    )
    .addSubcommand((sub) => sub.setName("enable").setDescription("Enable the notifications"))
    .addSubcommand((sub) => sub.setName("disable").setDescription("Disable the notifications"))
    .addSubcommand((sub) => sub.setName("status").setDescription("Show the current configuration"))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageGuild],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const sub = interaction.options.getSubcommand();

    const settings = await prisma.guildSettings.upsert({
      where: { guildId: guild.id },
      update: {},
      create: { guildId: guild.id },
    });

    if (sub === "forum") {
      const channel = interaction.options.getChannel("channel", true);
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { postForumChannelId: channel.id } });
      invalidateConfigCache(guild.id);
      await interaction.reply({
        embeds: [successEmbed("Forum tracked", `New posts in ${channel} will be announced.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "channel") {
      const channel = interaction.options.getChannel("channel", true);
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { postWatchChannelId: channel.id } });
      invalidateConfigCache(guild.id);
      await interaction.reply({
        embeds: [successEmbed("Post channel tracked", `New messages in ${channel} will be announced.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "announce") {
      const channel = interaction.options.getChannel("channel", true);
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { postChannelId: channel.id } });
      invalidateConfigCache(guild.id);
      await interaction.reply({
        embeds: [successEmbed("Announcement channel updated", `Announcements will be posted in ${channel}.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "role") {
      const role = interaction.options.getRole("role", true);
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { postRoleId: role.id } });
      invalidateConfigCache(guild.id);
      await interaction.reply({ embeds: [successEmbed("Ping role updated", `${role} will be pinged.`)], ephemeral: true });
      return;
    }

    if (sub === "everyone" || sub === "here") {
      const enabled = interaction.options.getBoolean("enabled", true);
      const field = sub === "everyone" ? "postPingEveryone" : "postPingHere";
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { [field]: enabled } });
      invalidateConfigCache(guild.id);
      await interaction.reply({
        embeds: [successEmbed(`${sub === "everyone" ? "@everyone" : "@here"} ping ${enabled ? "enabled" : "disabled"}`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "enable") {
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { postEnabled: true } });
      invalidateConfigCache(guild.id);
      await interaction.reply({ embeds: [successEmbed("Post notifications enabled")], ephemeral: true });
      return;
    }

    if (sub === "disable") {
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { postEnabled: false } });
      invalidateConfigCache(guild.id);
      await interaction.reply({ embeds: [successEmbed("Post notifications disabled")], ephemeral: true });
      return;
    }

    await interaction.reply({
      embeds: [
        {
          title: "Post notification status",
          color: 0x8b5cf6,
          fields: [
            { name: "Enabled", value: settings.postEnabled ? "Yes" : "No", inline: true },
            {
              name: "Forum",
              value: settings.postForumChannelId ? `<#${settings.postForumChannelId}>` : "Not set",
              inline: true,
            },
            {
              name: "Watched channel",
              value: settings.postWatchChannelId ? `<#${settings.postWatchChannelId}>` : "Not set",
              inline: true,
            },
            {
              name: "Announcement channel",
              value: settings.postChannelId ? `<#${settings.postChannelId}>` : "Not set",
              inline: true,
            },
            { name: "Ping role", value: settings.postRoleId ? `<@&${settings.postRoleId}>` : "Not set", inline: true },
            { name: "@everyone", value: settings.postPingEveryone ? "Enabled" : "Disabled", inline: true },
            { name: "@here", value: settings.postPingHere ? "Enabled" : "Disabled", inline: true },
          ],
          footer: { text: "GuardBot" },
        },
      ],
      ephemeral: true,
    });
  },
};

export const postTestCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("posttest")
    .setDescription("Send a test post announcement")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageGuild],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const settings = await prisma.guildSettings.upsert({
      where: { guildId: guild.id },
      update: {},
      create: { guildId: guild.id },
    });

    if (!settings.postEnabled || !settings.postChannelId) {
      await interaction.reply({
        embeds: [errorEmbed("Post notifications are disabled.", "Enable them with `/postconfig enable`.")],
        ephemeral: true,
      });
      return;
    }

    const sent = await announcePost(guild, {
      title: "Test post announcement",
      authorId: interaction.user.id,
      authorTag: interaction.user.tag,
      content: "This is what a new post announcement looks like.",
      url: `https://discord.com/channels/${guild.id}/${interaction.channelId}`,
      roleId: settings.postRoleId,
      pingEveryone: settings.postPingEveryone,
      pingHere: settings.postPingHere,
      pingAuthor: settings.postPingAuthor,
    });

    await interaction.reply({
      embeds: [sent ? successEmbed("Test sent") : errorEmbed("The announcement could not be sent.")],
      ephemeral: true,
    });
  },
};

export const postCommands: Command[] = [postConfigCommand, postTestCommand];

```

## apps/bot/src/commands/roleRequests.ts

```ts
import {
  ButtonStyle,
  ComponentType,
  EmbedBuilder,
  type ActionRowData,
  type MessageActionRowComponentData,
  SlashCommandBuilder,
} from "discord.js";
import { logger } from "../lib/logger";
import type { Command } from "../types";

export const roleRequestCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("rolerequest")
    .setDescription("Submit a whitelist application")
    .addSubcommand((sub) =>
      sub
        .setName("submit")
        .setDescription("Submit a role request application")
        .addStringOption((option) =>
          option.setName("in-game-name").setDescription("Your in-game name (used as your server nickname if approved)").setRequired(true).setMaxLength(32),
        )
        .addUserOption((option) =>
          option
            .setName("vouched-by")
            .setDescription("Vouched By — select the server member who will confirm your request")
            .setRequired(true),
        )
        .addAttachmentOption((option) =>
          option.setName("evidence").setDescription("Optional image or GIF evidence"),
        ),
    )
    .setDMPermission(false),
  adminOnly: false,
  guildOnly: true,
  defer: true,
  async execute({ interaction, guild, prisma }) {
    if (!guild) return;
    const applicant = interaction.user;
    const inGameName = interaction.options.getString("in-game-name", true);
    const voucher = interaction.options.getUser("vouched-by", true);
    const evidence = interaction.options.getAttachment("evidence");

    if (voucher.bot || voucher.id === applicant.id) {
      await interaction.editReply("Choose another server member to vouch for you.");
      return;
    }

    if (
      evidence &&
      (!evidence.contentType?.startsWith("image/") ||
        !/^https:\/\//i.test(evidence.url) ||
        evidence.size > 8 * 1024 * 1024)
    ) {
      await interaction.editReply("Evidence must be a PNG, JPEG, WebP, or GIF image smaller than 8 MB.");
      return;
    }

    const existing = await prisma.roleRequest.findFirst({
      where: {
        guildId: guild.id,
        applicantId: applicant.id,
        status: { in: ["PENDING_VOUCH", "PENDING_REVIEW", "APPROVING"] },
      },
    });
    if (existing) {
      await interaction.editReply("You already have a role request waiting for a vouch or administrator review.");
      return;
    }

    const totalApplies = (await prisma.roleRequest.count({
      where: { guildId: guild.id, applicantId: applicant.id },
    })) + 1;
    const request = await prisma.roleRequest.create({
      data: {
        guildId: guild.id,
        applicantId: applicant.id,
        applicantName: applicant.globalName ?? applicant.username,
        inGameName,
        voucherId: voucher.id,
        voucherName: voucher.globalName ?? voucher.username,
        evidenceUrl: evidence?.url ?? null,
        reviewChannelId: interaction.channelId,
      },
    });

    const applicantMember = await guild.members.fetch(applicant.id).catch(() => null);
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setAuthor({
        name: applicant.globalName ?? applicant.username,
        iconURL: applicant.displayAvatarURL(),
      })
      .setTitle("Whitelist Application")
      .addFields(
        { name: "Applicant", value: `<@${applicant.id}>`, inline: true },
        { name: "In-game Name", value: inGameName, inline: true },
        { name: "Vouched By", value: `<@${voucher.id}>`, inline: true },
        {
          name: "Joined Server",
          value:
            applicantMember?.joinedTimestamp != null
              ? `<t:${Math.floor(applicantMember.joinedTimestamp / 1000)}:R>`
              : "Unknown",
          inline: true,
        },
        { name: "Total Applies", value: String(totalApplies), inline: true },
        { name: "Status", value: `Waiting for <@${voucher.id}> to vouch`, inline: false },
        { name: "Progress", value: "● ○ Voucher confirmation\n○ Administrator approval", inline: false },
      )
      .setFooter({ text: guild.name, iconURL: guild.iconURL() ?? undefined })
      .setTimestamp(request.createdAt);

    if (evidence) {
      embed.setImage(evidence.url);
    }

    const voucherMember = await guild.members.fetch(voucher.id).catch(() => null);
    if (!voucherMember) {
      await prisma.roleRequest.delete({ where: { id: request.id } });
      await interaction.editReply("The selected voucher must be a member of this server.");
      return;
    }

    const row: ActionRowData<MessageActionRowComponentData> = {
      type: ComponentType.ActionRow,
      components: [
        {
          type: ComponentType.Button,
          customId: `role-vouch:approve:${request.id}`,
          label: "Accept Vouch",
          style: ButtonStyle.Success,
        },
        {
          type: ComponentType.Button,
          customId: `role-vouch:deny:${request.id}`,
          label: "Deny Vouch",
          style: ButtonStyle.Danger,
        },
      ],
    };

    const channel = interaction.channel;
    if (!channel?.isTextBased() || !("send" in channel)) {
      await prisma.roleRequest.delete({ where: { id: request.id } });
      await interaction.editReply("Role requests must be submitted in a text channel where the bot can post.");
      return;
    }

    let requestMessage;
    try {
      requestMessage = await channel.send({ embeds: [embed], components: [row] });
    } catch (error) {
      await prisma.roleRequest.delete({ where: { id: request.id } });
      logger.error("role-requests", `Could not post request ${request.id} in channel ${interaction.channelId}: ${(error as Error).message}`, error);
      await interaction.editReply("I couldn't post the role request in this channel. Check that I have permission to send messages and embeds.");
      return;
    }

    try {
      await prisma.roleRequest.update({
        where: { id: request.id },
        data: { reviewMessageId: requestMessage.id },
      });
    } catch (error) {
      await requestMessage.delete().catch((deleteError) =>
        logger.warn("role-requests", `Could not remove an untracked request message ${requestMessage.id}: ${(deleteError as Error).message}`),
      );
      await prisma.roleRequest.delete({ where: { id: request.id } });
      throw error;
    }

    await interaction.editReply(`Your role request is posted in <#${interaction.channelId}>. ${voucher} can confirm it there.`);
  },
};

export const roleRequestCommands: Command[] = [roleRequestCommand];

```

## apps/bot/src/commands/tickets.ts

```ts
import { ChannelType, PermissionFlagsBits, SlashCommandBuilder, type GuildMember, type TextChannel } from "discord.js";
import { prisma } from "../lib/db";
import { errorEmbed, successEmbed } from "../lib/embeds";
import { closeTicket, createTicketButton } from "../services/tickets";
import type { Command } from "../types";

export const ticketPanelCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("ticketpanel")
    .setDescription("Manage the support ticket panel")
    .addSubcommand((sub) =>
      sub
        .setName("create")
        .setDescription("Create a ticket panel")
        .addChannelOption((option) =>
          option
            .setName("channel")
            .setDescription("Where the panel should be posted")
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(true),
        )
        .addStringOption((option) =>
          option.setName("title").setDescription("Panel title").setRequired(true).setMaxLength(100),
        )
        .addChannelOption((option) =>
          option
            .setName("category")
            .setDescription("The category where ticket channels are created")
            .addChannelTypes(ChannelType.GuildCategory),
        )
        .addStringOption((option) =>
          option.setName("description").setDescription("Panel description").setMaxLength(1000),
        )
        .addRoleOption((option) => option.setName("support-role").setDescription("The role that can see tickets"))
        .addIntegerOption((option) =>
          option
            .setName("max-per-user")
            .setDescription("How many tickets a member may open (default 1)")
            .setMinValue(1)
            .setMaxValue(10),
        ),
    )
    .addSubcommand((sub) => sub.setName("list").setDescription("List the ticket panels"))
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove a ticket panel")
        .addStringOption((option) => option.setName("panel-id").setDescription("The panel id").setRequired(true)),
    )
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageChannels],
  botPermissions: [PermissionFlagsBits.ManageChannels, PermissionFlagsBits.EmbedLinks],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const sub = interaction.options.getSubcommand();

    if (sub === "create") {
      const channel = interaction.options.getChannel("channel", true);
      const category = interaction.options.getChannel("category", false);
      const title = interaction.options.getString("title", true);
      const description = interaction.options.getString("description");
      const supportRole = interaction.options.getRole("support-role", false);
      const maxPerUser = interaction.options.getInteger("max-per-user") ?? 1;

      const panel = await prisma.ticketPanel.create({
        data: {
          guildId: guild.id,
          channelId: channel.id,
          messageId: "",
          title,
          description: description ?? null,
          categoryId: category?.id ?? null,
          supportRoleId: supportRole?.id ?? null,
          maxOpenPerUser: maxPerUser,
        },
      });

      const embed = {
        title,
        color: 0x6366f1,
        description: description ?? "Click the button below to open a support ticket.",
        footer: { text: "GuardBot" },
        timestamp: new Date().toISOString(),
      };

      const message = await (channel as TextChannel).send({
        embeds: [embed],
        components: [createTicketButton(panel.id)],
      });

      await prisma.ticketPanel.update({ where: { id: panel.id }, data: { messageId: message.id } });

      await interaction.reply({
        embeds: [successEmbed("Ticket panel created", `Panel created in ${channel}. Panel id: \`${panel.id}\``)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "list") {
      const panels = await prisma.ticketPanel.findMany({ where: { guildId: guild.id } });
      if (panels.length === 0) {
        await interaction.reply({ embeds: [successEmbed("No panels", "No ticket panel has been created yet.")], ephemeral: true });
        return;
      }

      const lines = panels.map(
        (panel) => `\`${panel.id}\` — **${panel.title}** in <#${panel.channelId}> (${panel.maxOpenPerUser} ticket(s) per member)`,
      );

      await interaction.reply({
        embeds: [
          {
            title: `Ticket panels (${panels.length})`,
            color: 0x6366f1,
            description: lines.join("\n"),
            footer: { text: "GuardBot" },
          },
        ],
        ephemeral: true,
      });
      return;
    }

    const panelId = interaction.options.getString("panel-id", true);
    const panel = await prisma.ticketPanel.findUnique({ where: { id: panelId } });
    if (!panel || panel.guildId !== guild.id) {
      await interaction.reply({ embeds: [errorEmbed("Panel not found.")], ephemeral: true });
      return;
    }

    await prisma.ticketPanel.delete({ where: { id: panelId } });
    await interaction.reply({ embeds: [successEmbed("Panel removed", `Panel \`${panelId}\` was removed.`)], ephemeral: true });
  },
};

export const ticketCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("ticket")
    .setDescription("Manage the support tickets")
    .addSubcommand((sub) =>
      sub
        .setName("close")
        .setDescription("Close the current ticket")
        .addStringOption((option) => option.setName("reason").setDescription("Why are you closing it?")),
    )
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("Add a member to the current ticket")
        .addUserOption((option) => option.setName("user").setDescription("The member to add").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove a member from the current ticket")
        .addUserOption((option) => option.setName("user").setDescription("The member to remove").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("rename")
        .setDescription("Rename the current ticket channel")
        .addStringOption((option) => option.setName("name").setDescription("The new channel name").setRequired(true)),
    )
    .addSubcommand((sub) => sub.setName("info").setDescription("Show the details of the current ticket"))
    .addSubcommand((sub) => sub.setName("list").setDescription("List the open tickets"))
    .setDMPermission(false),
  adminOnly: false,
  botPermissions: [PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageRoles],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const sub = interaction.options.getSubcommand();
    const member = interaction.member as GuildMember | null;
    if (!member) return;

    const isManager =
      member.permissions.has(PermissionFlagsBits.ManageChannels) ||
      member.permissions.has(PermissionFlagsBits.Administrator);

    if (sub === "list") {
      let canList = isManager;
      if (!canList) {
        const panels = await prisma.ticketPanel.findMany({
          where: { guildId: guild.id },
          select: { supportRoleId: true },
        });
        canList = panels.some((panel) => panel.supportRoleId && member.roles.cache.has(panel.supportRoleId));
      }

      if (!canList) {
        await interaction.reply({
          embeds: [errorEmbed("Only the support team can list tickets.")],
          ephemeral: true,
        });
        return;
      }

      const tickets = await prisma.ticket.findMany({
        where: { guildId: guild.id, status: "OPEN" },
        orderBy: { createdAt: "desc" },
        take: 20,
      });

      if (tickets.length === 0) {
        await interaction.reply({ embeds: [successEmbed("No open tickets", "Every ticket in this server is closed.")], ephemeral: true });
        return;
      }

      const lines = tickets.map(
        (entry) =>
          `<#${entry.channelId}> — opened by <@${entry.userId}> <t:${Math.floor(entry.createdAt.getTime() / 1000)}:R>`,
      );

      await interaction.reply({
        embeds: [
          {
            title: `Open tickets (${tickets.length})`,
            color: 0x6366f1,
            description: lines.join("\n"),
            footer: { text: "GuardBot" },
          },
        ],
        ephemeral: true,
      });
      return;
    }

    const channel = interaction.channel;

    if (!channel || channel.isThread()) {
      await interaction.reply({ embeds: [errorEmbed("Run this command inside a ticket channel.")], ephemeral: true });
      return;
    }

    const ticket = await prisma.ticket.findFirst({ where: { guildId: guild.id, channelId: channel.id } });
    if (!ticket) {
      await interaction.reply({ embeds: [errorEmbed("This channel is not a ticket.")], ephemeral: true });
      return;
    }

    const panel = ticket.panelId
      ? await prisma.ticketPanel.findUnique({ where: { id: ticket.panelId } })
      : null;
    const isSupport =
      isManager ||
      Boolean(panel?.supportRoleId && member.roles.cache.has(panel.supportRoleId));

    if (sub === "info") {
      const transcripts = await prisma.ticketTranscript.count({ where: { ticketId: ticket.id } });
      await interaction.reply({
        embeds: [
          {
            title: `Ticket ${ticket.id.slice(0, 8)}`,
            color: ticket.status === "OPEN" ? 0x22c55e : 0x64748b,
            fields: [
              { name: "Subject", value: ticket.subject, inline: false },
              { name: "Status", value: ticket.status === "OPEN" ? "Open" : "Closed", inline: true },
              { name: "Opened by", value: `<@${ticket.userId}>`, inline: true },
              { name: "Opened", value: `<t:${Math.floor(ticket.createdAt.getTime() / 1000)}:R>`, inline: true },
              { name: "Transcript entries", value: String(transcripts), inline: true },
              ...(ticket.closedAt
                ? [{ name: "Closed", value: `<t:${Math.floor(ticket.closedAt.getTime() / 1000)}:R>`, inline: true }]
                : []),
              ...(ticket.closedBy
                ? [{ name: "Closed by", value: `<@${ticket.closedBy}>`, inline: true }]
                : []),
            ],
            footer: { text: "GuardBot" },
          },
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === "close") {
      if (!member.permissions.has(PermissionFlagsBits.Administrator)) {
        await interaction.reply({
          embeds: [errorEmbed("Only server Administrators can close tickets.")],
          ephemeral: true,
        });
        return;
      }

      try {
        await closeTicket(guild, ticket.id, interaction.user.id);
        await interaction.reply({ embeds: [successEmbed("Ticket closed", "The transcript has been saved.")], ephemeral: true });
      } catch (error) {
        await interaction.reply({ embeds: [errorEmbed("Could not close the ticket.", (error as Error).message)], ephemeral: true });
      }
      return;
    }

    if (!isSupport) {
      await interaction.reply({
        embeds: [errorEmbed("Only the support team can manage this ticket.")],
        ephemeral: true,
      });
      return;
    }

    if (sub === "add" || sub === "remove") {
      const user = interaction.options.getUser("user", true);
      const target = await guild.members.fetch(user.id).catch(() => null);
      if (!target) {
        await interaction.reply({ embeds: [errorEmbed("That member is not in this server.")], ephemeral: true });
        return;
      }

      const textChannel = channel as TextChannel;
      const permission = sub === "add" ? { ViewChannel: true, SendMessages: true } : { ViewChannel: false };
      await textChannel.permissionOverwrites.edit(target.id, permission, {
        reason: `${sub === "add" ? "Added" : "Removed"} by ${interaction.user.tag}`,
      });

      await interaction.reply({
        embeds: [successEmbed(sub === "add" ? "Member added" : "Member removed", `<@${user.id}>`)],
        ephemeral: true,
      });
      return;
    }

    const name = interaction.options.getString("name", true).toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 90);
    await (channel as TextChannel).setName(name, `Renamed by ${interaction.user.tag}`);
    await interaction.reply({ embeds: [successEmbed("Ticket renamed", `Channel renamed to \`${name}\`.`)], ephemeral: true });
  },
};

export const ticketCommands: Command[] = [ticketPanelCommand, ticketCommand];

```

## apps/bot/src/commands/utility.ts

```ts
import { ActivityType, ChannelType, EmbedBuilder, GuildMember, PermissionFlagsBits, SlashCommandBuilder, type GuildBasedChannel, type Role } from "discord.js";
import { APP_NAME } from "@guardbot/shared";
import { prisma } from "../lib/db";
import { errorEmbed, infoEmbed, INVITE_PERMISSIONS, successEmbed } from "../lib/embeds";
import { isBotOwner, resolveCreatorId } from "../lib/owners";
import { config } from "../config";
import type { Command } from "../types";
import { buildPlayerMessage, enqueue, getNowPlaying, pause, resolveTrack, resume, skip, stop } from "../services/music";
import { moderationCommands } from "./moderation";
import { welcomeCommands } from "./welcome";
import { ticketCommands } from "./tickets";
import { liveCommands } from "./live";
import { postCommands } from "./posts";
import { roleRequestCommands } from "./roleRequests";
import { announcementCommands } from "./announcement";
import { broadcastCommands } from "./broadcast";
import { configCommands } from "./config";
import { communityCommands } from "./community";

const POLL_EMOJIS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣"];

export const pingCommand: Command = {
  data: new SlashCommandBuilder().setName("ping").setDescription("Check if the bot is alive"),
  adminOnly: false,
  async execute({ interaction }) {
    await interaction.reply({ content: `🏓 Pong! \`${Math.round(interaction.client.ws.ping)}ms\``, ephemeral: true });
  },
};

export const helpCommand: Command = {
  data: new SlashCommandBuilder().setName("help").setDescription("Show every command"),
  adminOnly: false,
  async execute({ interaction }) {
    const groups = [
      { name: "Moderation", commands: moderationCommands },
      { name: "Welcome & roles", commands: welcomeCommands },
      { name: "Tickets", commands: ticketCommands },
      { name: "Live notifications", commands: liveCommands },
      { name: "Post notifications", commands: postCommands },
      { name: "Role requests", commands: roleRequestCommands },
      { name: "Announcements", commands: announcementCommands },
      { name: "Configuration", commands: configCommands },
      { name: "Community", commands: communityCommands },
      { name: "Utility", commands: utilityCommands },
    ];

    // The owner group is only visible to the bot owner.
    if (await isBotOwner(interaction.client, interaction.user.id)) {
      groups.push({ name: "Owner", commands: broadcastCommands });
    }

    const embed = new EmbedBuilder()
      .setTitle(`${APP_NAME} commands`)
      .setColor(0x6366f1)
      .setDescription("[Visit the KaiBots website](https://kaibots.netlify.app)");

    for (const group of groups) {
      const lines = group.commands.map((command) => `\`/${command.data.name}\` — ${command.data.description}`);
      embed.addFields({ name: group.name, value: lines.join("\n"), inline: false });
    }

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};

export const inviteCommand: Command = {
  data: new SlashCommandBuilder().setName("invite").setDescription("Get the invite link of the bot"),
  adminOnly: false,
  async execute({ interaction }) {
    const clientId = interaction.client.user?.id;
    if (!clientId) {
      await interaction.reply({ embeds: [errorEmbed("The invite link is not available right now.")], ephemeral: true });
      return;
    }

    const url = `https://discord.com/api/oauth2/authorize?client_id=${clientId}&permissions=${INVITE_PERMISSIONS}&scope=bot%20applications.commands`;
    await interaction.reply({ embeds: [infoEmbed("Add me to your server", url)], ephemeral: true });
  },
};

export const websiteCommand: Command = {
  data: new SlashCommandBuilder().setName("website").setDescription("Show the website and who created it"),
  adminOnly: false,
  async execute({ interaction }) {
    const creatorId = await resolveCreatorId(interaction.client);
    const creator = creatorId
      ? await interaction.client.users.fetch(creatorId).catch(() => null)
      : null;

    const embed = new EmbedBuilder()
      .setTitle("KaiBots website")
      .setURL(config.APP_URL)
      .setColor(0x6366f1)
      .setDescription(
        creator
          ? `This website was created by **${creator.username}** — [visit it here](${config.APP_URL}).`
          : `[Visit the KaiBots website](${config.APP_URL}).`,
      )
      .setFooter({ text: creator ? `Created by ${creator.username}` : "KaiBots" });

    await interaction.reply({ embeds: [embed] });
  },
};

export const statsCommand: Command = {
  data: new SlashCommandBuilder().setName("stats").setDescription("Show the bot statistics"),
  adminOnly: false,
  async execute({ interaction, guild }) {
    const guildCount = await prisma.guild.count();
    const caseCount = await prisma.case.count();
    const ticketCount = await prisma.ticket.count();
    const warningCount = await prisma.warning.count();

    const embed = new EmbedBuilder()
      .setTitle(`${APP_NAME} statistics`)
      .setColor(0x6366f1)
      .addFields(
        { name: "Servers", value: String(guildCount), inline: true },
        { name: "Moderation cases", value: String(caseCount), inline: true },
        { name: "Warnings", value: String(warningCount), inline: true },
        { name: "Tickets", value: String(ticketCount), inline: true },
        { name: "Websocket ping", value: `${Math.round(interaction.client.ws.ping)}ms`, inline: true },
        { name: "Uptime", value: formatUptime(interaction.client.uptime ?? 0), inline: true },
        { name: "Current server", value: guild ? `${guild.name} (${guild.memberCount} members)` : "DM", inline: true },
      )
      .setFooter({ text: "GuardBot" });

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};

export const userInfoCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("userinfo")
    .setDescription("Show information about a member")
    .addUserOption((option) => option.setName("user").setDescription("The member (defaults to you)")),
  adminOnly: false,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const user = interaction.options.getUser("user") ?? interaction.user;
    const member = await guild.members.fetch(user.id).catch(() => null);

    const embed = new EmbedBuilder()
      .setTitle(user.tag)
      .setColor(member?.displayColor || 0x6366f1)
      .setThumbnail(user.displayAvatarURL({ size: 256 }))
      .addFields(
        { name: "Id", value: `\`${user.id}\``, inline: true },
        { name: "Bot", value: user.bot ? "Yes" : "No", inline: true },
        { name: "Account created", value: `<t:${Math.floor(user.createdTimestamp / 1000)}:R>`, inline: true },
      );

    if (member) {
      const roles = member.roles.cache
        .filter((role) => role.id !== guild.id)
        .sort((a, b) => b.position - a.position)
        .map((role) => `<@&${role.id}>`)
        .slice(0, 20)
        .join(" ");

      embed.addFields(
        { name: "Nickname", value: member.nickname ?? "None", inline: true },
        { name: "Joined", value: `<t:${Math.floor((member.joinedTimestamp ?? 0) / 1000) || 0}:R>`, inline: true },
        {
          name: "Timed out until",
          value: member.communicationDisabledUntilTimestamp
            ? `<t:${Math.floor(member.communicationDisabledUntilTimestamp / 1000)}:R>`
            : "Not timed out",
          inline: true,
        },
        { name: `Roles (${member.roles.cache.size - 1})`, value: roles || "None", inline: false },
      );
    }

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};

export const serverInfoCommand: Command = {
  data: new SlashCommandBuilder().setName("serverinfo").setDescription("Show information about this server"),
  adminOnly: false,
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const owner = await guild.fetchOwner().catch(() => null);
    const members = await guild.members.fetch().catch(() => null);
    const bots = members?.filter((member) => member.user.bot).size;
    const humans = members ? members.size - (bots ?? 0) : undefined;

    const embed = new EmbedBuilder()
      .setTitle(guild.name)
      .setColor(0x6366f1)
      .setThumbnail(guild.iconURL({ size: 256 }))
      .addFields(
        { name: "Owner", value: owner ? `${owner}` : `<@${guild.ownerId}>`, inline: true },
        { name: "Server id", value: `\`${guild.id}\``, inline: true },
        { name: "Created", value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:D>`, inline: true },
        { name: "Members", value: String(guild.memberCount), inline: true },
        { name: "Humans", value: humans != null ? String(humans) : "—", inline: true },
        { name: "Bots", value: bots != null ? String(bots) : "—", inline: true },
        { name: "Channels", value: String(guild.channels.cache.size), inline: true },
        { name: "Roles", value: String(guild.roles.cache.size), inline: true },
        { name: "Boost tier", value: `Tier ${guild.premiumTier}`, inline: true },
        { name: "Boosts", value: String(guild.premiumSubscriptionCount ?? 0), inline: true },
        { name: "Verification", value: ["None", "Low", "Medium", "High", "Highest"][guild.verificationLevel] ?? String(guild.verificationLevel), inline: true },
        { name: "Locale", value: guild.preferredLocale, inline: true },
      )
      .setFooter({ text: "GuardBot" });

    if (guild.bannerURL()) embed.setImage(guild.bannerURL({ size: 1024 }));
    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};

export const avatarCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("avatar")
    .setDescription("Show the avatar of a member")
    .addUserOption((option) => option.setName("user").setDescription("The member (defaults to you)")),
  adminOnly: false,
  async execute({ interaction, guild }) {
    const user = interaction.options.getUser("user") ?? interaction.user;
    const member = guild ? await guild.members.fetch(user.id).catch(() => null) : null;

    const avatar = user.displayAvatarURL({ size: 1024 });
    const serverAvatar = member && member.displayAvatarURL({ size: 1024 }) !== avatar
      ? member.displayAvatarURL({ size: 1024 })
      : null;

    const embed = new EmbedBuilder()
      .setTitle(`${user.username}'s avatar`)
      .setColor(member?.displayColor || 0x6366f1)
      .setImage(serverAvatar ?? avatar)
      .addFields(
        { name: "User", value: `${user}`, inline: true },
        { name: "Global avatar", value: `[Open](${avatar})`, inline: true },
      );

    if (serverAvatar) embed.addFields({ name: "Server avatar", value: `[Open](${serverAvatar})`, inline: true });

    await interaction.reply({ embeds: [embed] });
  },
};

export const bannerCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("banner")
    .setDescription("Show the profile banner of a member")
    .addUserOption((option) => option.setName("user").setDescription("The member (defaults to you)")),
  adminOnly: false,
  async execute({ interaction }) {
    const selected = interaction.options.getUser("user") ?? interaction.user;
    const user = await interaction.client.users.fetch(selected.id, { force: true }).catch(() => selected);
    const banner = user.bannerURL({ size: 1024 });

    if (!banner) {
      await interaction.reply({ embeds: [errorEmbed("No banner", `${user.username} does not have a profile banner.`)], ephemeral: true });
      return;
    }

    const embed = new EmbedBuilder()
      .setTitle(`${user.username}'s banner`)
      .setColor(0x6366f1)
      .setImage(banner)
      .addFields({ name: "User", value: `${user}`, inline: true }, { name: "Download", value: `[Open](${banner})`, inline: true });

    await interaction.reply({ embeds: [embed] });
  },
};

export const memberCountCommand: Command = {
  data: new SlashCommandBuilder().setName("membercount").setDescription("Show how many members this server has"),
  adminOnly: false,
  guildOnly: true,
  defer: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const members = await guild.members.fetch({ withPresences: true }).catch(() => null);
    const bots = members?.filter((member) => member.user.bot).size ?? 0;
    const online = members?.filter((member) => member.presence?.status !== "offline").size ?? 0;

    const embed = new EmbedBuilder()
      .setTitle(`${guild.name} member count`)
      .setColor(0x6366f1)
      .addFields(
        { name: "Total", value: String(guild.memberCount), inline: true },
        { name: "Humans", value: members ? String(members.size - bots) : "—", inline: true },
        { name: "Bots", value: members ? String(bots) : "—", inline: true },
        { name: "Online", value: members ? String(online) : "—", inline: true },
      )
      .setFooter({ text: "GuardBot" });

    await interaction.editReply({ embeds: [embed] });
  },
};

export const botInfoCommand: Command = {
  data: new SlashCommandBuilder().setName("botinfo").setDescription("Show information about the bot"),
  adminOnly: false,
  async execute({ interaction }) {
    const client = interaction.client;
    const memory = process.memoryUsage().heapUsed / 1024 / 1024;

    const embed = new EmbedBuilder()
      .setTitle(`${APP_NAME} info`)
      .setColor(0x6366f1)
      .setThumbnail(client.user?.displayAvatarURL({ size: 256 }) ?? null)
      .addFields(
        { name: "Servers", value: String(client.guilds.cache.size), inline: true },
        { name: "Users", value: String(client.users.cache.size), inline: true },
        { name: "Commands", value: String(client.commands.size), inline: true },
        { name: "Uptime", value: formatUptime(client.uptime ?? 0), inline: true },
        { name: "Ping", value: `${Math.round(client.ws.ping)}ms`, inline: true },
        { name: "Memory", value: `${memory.toFixed(1)} MB`, inline: true },
        { name: "Node", value: process.version, inline: true },
        { name: "Library", value: "discord.js v14", inline: true },
      )
      .setFooter({ text: "GuardBot" });

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};

export const roleInfoCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("roleinfo")
    .setDescription("Show information about a role")
    .addRoleOption((option) => option.setName("role").setDescription("The role").setRequired(true)),
  adminOnly: false,
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const role = interaction.options.getRole("role", true) as Role;

    const permissions = role.permissions.toArray();
    const shown = permissions.slice(0, 15).map((permission) => permission.replaceAll("_", " ").toLowerCase());
    if (permissions.length > shown.length) shown.push(`+${permissions.length - shown.length} more`);

    const embed = new EmbedBuilder()
      .setTitle(role.name)
      .setColor(role.color || 0x6366f1)
      .addFields(
        { name: "Id", value: `\`${role.id}\``, inline: true },
        { name: "Color", value: role.hexColor, inline: true },
        { name: "Members", value: String(role.members.size), inline: true },
        { name: "Position", value: String(role.position), inline: true },
        { name: "Mentionable", value: role.mentionable ? "Yes" : "No", inline: true },
        { name: "Hoisted", value: role.hoist ? "Yes" : "No", inline: true },
        { name: "Created", value: `<t:${Math.floor(role.createdTimestamp / 1000)}:R>`, inline: true },
        { name: "Permissions", value: shown.length > 0 ? shown.join(", ") : "None", inline: false },
      )
      .setFooter({ text: "GuardBot" });

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};

export const channelInfoCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("channelinfo")
    .setDescription("Show information about a channel")
    .addChannelOption((option) => option.setName("channel").setDescription("The channel (defaults to this one)")),
  adminOnly: false,
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const selected = interaction.options.getChannel("channel") ?? interaction.channel;
    const channel = selected as GuildBasedChannel | null;
    if (!channel || !("guild" in channel) || !channel.guild) {
      await interaction.reply({ embeds: [errorEmbed("This is not a server channel.")], ephemeral: true });
      return;
    }

    const details: Array<{ name: string; value: string; inline: boolean }> = [
      { name: "Id", value: `\`${channel.id}\``, inline: true },
      { name: "Type", value: ChannelType[channel.type] ?? String(channel.type), inline: true },
      { name: "Created", value: channel.createdTimestamp ? `<t:${Math.floor(channel.createdTimestamp / 1000)}:R>` : "—", inline: true },
      { name: "Category", value: "parent" in channel ? channel.parent?.name ?? "None" : "None", inline: true },
      { name: "Position", value: "position" in channel ? String(channel.position) : "—", inline: true },
    ];

    if ("topic" in channel && channel.topic) {
      details.push({ name: "Topic", value: channel.topic.slice(0, 1000), inline: false });
    }
    if ("nsfw" in channel) {
      details.push({ name: "Age restricted", value: channel.nsfw ? "Yes" : "No", inline: true });
    }
    if ("rateLimitPerUser" in channel) {
      details.push({ name: "Slowmode", value: `${channel.rateLimitPerUser ?? 0}s`, inline: true });
    }

    const embed = new EmbedBuilder()
      .setTitle(`#${channel.name}`)
      .setColor(0x6366f1)
      .addFields(details)
      .setFooter({ text: "GuardBot" });

    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};

export const pollCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("poll")
    .setDescription("Create a poll with up to five options")
    .addStringOption((option) => option.setName("question").setDescription("The poll question").setRequired(true).setMaxLength(200))
    .addStringOption((option) => option.setName("option-1").setDescription("First option").setRequired(true).setMaxLength(80))
    .addStringOption((option) => option.setName("option-2").setDescription("Second option").setRequired(true).setMaxLength(80))
    .addStringOption((option) => option.setName("option-3").setDescription("Third option").setMaxLength(80))
    .addStringOption((option) => option.setName("option-4").setDescription("Fourth option").setMaxLength(80))
    .addStringOption((option) => option.setName("option-5").setDescription("Fifth option").setMaxLength(80)),
  adminOnly: false,
  guildOnly: true,
  async execute({ interaction }) {
    const question = interaction.options.getString("question", true);
    const options = [1, 2, 3, 4, 5]
      .map((index) => interaction.options.getString(`option-${index}`))
      .filter((value): value is string => Boolean(value && value.trim()));

    const embed = new EmbedBuilder()
      .setTitle("📊 " + question)
      .setColor(0x6366f1)
      .setDescription(options.map((option, index) => `${POLL_EMOJIS[index]} ${option}`).join("\n\n"))
      .setFooter({ text: `Poll by ${interaction.user.tag}` });

    await interaction.reply({ embeds: [embed] });
    const message = await interaction.fetchReply();
    for (const emoji of POLL_EMOJIS.slice(0, options.length)) {
      await message.react(emoji).catch(() => undefined);
    }
  },
};

export const sayCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("say")
    .setDescription("Send a plain message as the bot")
    .addStringOption((option) => option.setName("message").setDescription("The message to send").setRequired(true).setMaxLength(2000))
    .addChannelOption((option) => option.setName("channel").setDescription("Where to send it (defaults to this channel)"))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .setDMPermission(false),
  adminOnly: false,
  userPermissions: [PermissionFlagsBits.ManageMessages],
  botPermissions: [PermissionFlagsBits.SendMessages],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const message = interaction.options.getString("message", true);
    const selected = interaction.options.getChannel("channel");

    const channel = selected
      ? await guild.channels.fetch(selected.id).catch(() => null)
      : interaction.channel;

    if (!channel || !channel.isTextBased() || channel.isDMBased() || !("send" in channel)) {
      await interaction.reply({ embeds: [errorEmbed("Choose a text channel.")], ephemeral: true });
      return;
    }

    await channel.send({ content: message, allowedMentions: { parse: [] } });
    await interaction.reply({ embeds: [successEmbed("Message sent", `Sent in ${channel}.`)], ephemeral: true });
  },
};

export const listeningCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("listening")
    .setDescription("Play music in a voice channel (or control playback)")
    .addSubcommand((sub) =>
      sub
        .setName("play")
        .setDescription("Play a song by name or URL")
        .addStringOption((option) =>
          option
            .setName("query")
            .setDescription("Song name or link (YouTube, Spotify, SoundCloud, direct link)")
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) => sub.setName("stop").setDescription("Stop playback and leave the call"))
    .addSubcommand((sub) => sub.setName("skip").setDescription("Skip the current song"))
    .addSubcommand((sub) => sub.setName("pause").setDescription("Pause the current song"))
    .addSubcommand((sub) => sub.setName("resume").setDescription("Resume playback"))
    .addSubcommand((sub) => sub.setName("now").setDescription("Show what's playing now"))
    .setDMPermission(false),
  adminOnly: false,
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const sub = interaction.options.getSubcommand();

    if (sub === "play") {
      const query = interaction.options.getString("query", true);
      const member = interaction.member instanceof GuildMember
        ? interaction.member
        : await guild.members.fetch(interaction.user.id).catch(() => null);
      const voiceChannel = member && "voice" in member ? member.voice.channel : null;

      if (!voiceChannel) {
        await interaction.reply({
          embeds: [errorEmbed("Join a voice channel first", "You need to be in a voice/call channel so I know where to play.")],
          ephemeral: true,
        });
        return;
      }

      const me = guild.members.me ?? await guild.members.fetchMe().catch(() => null);
      const perms = me ? voiceChannel.permissionsFor(me) : null;
      if (!perms?.has(PermissionFlagsBits.Connect) || !perms?.has(PermissionFlagsBits.Speak)) {
        await interaction.reply({
          embeds: [errorEmbed("Missing permissions", "I need Connect and Speak permissions in that voice channel.")],
          ephemeral: true,
        });
        return;
      }

      await interaction.deferReply();
      try {
        const track = await resolveTrack(query, interaction.user.tag);
        const result = await enqueue(guild, voiceChannel, track);
        const player = result.nowPlaying ? buildPlayerMessage(guild.id) : null;
        if (player) {
          await interaction.editReply({ embeds: player.embeds, components: player.components as any });
        } else {
          const embed = new EmbedBuilder()
            .setColor(0x6366f1)
            .setTitle("Added to queue")
            .setDescription(`[${result.track.title}](${result.track.url})`)
            .addFields(
              { name: "Duration", value: result.track.duration, inline: true },
              { name: "Source", value: result.track.source, inline: true },
              { name: "Requested by", value: result.track.requestedBy, inline: true },
            )
            .setFooter({ text: `Position in queue: ${result.position}` });
          await interaction.editReply({ embeds: [embed] });
        }
      } catch (error) {
        await interaction.editReply({ embeds: [errorEmbed("Could not play that", (error as Error).message)] });
      }
      return;
    }

    if (sub === "stop") {
      const ok = stop(guild.id);
      await interaction.reply({
        embeds: [ok ? successEmbed("Stopped", "Playback stopped and I left the call.") : infoEmbed("Nothing playing", "I'm not playing anything right now.")],
        ephemeral: true,
      });
      return;
    }

    if (sub === "skip") {
      const skipped = skip(guild.id);
      await interaction.reply({
        embeds: [skipped ? successEmbed("Skipped", `Skipped **${skipped.title}**.`) : infoEmbed("Nothing playing", "There is nothing to skip.")],
        ephemeral: true,
      });
      return;
    }

    if (sub === "pause") {
      const ok = pause(guild.id);
      await interaction.reply({
        embeds: [ok ? successEmbed("Paused", "Playback paused.") : infoEmbed("Nothing to pause", "Nothing is playing right now.")],
        ephemeral: true,
      });
      return;
    }

    if (sub === "resume") {
      const ok = resume(guild.id);
      await interaction.reply({
        embeds: [ok ? successEmbed("Resumed", "Playback resumed.") : infoEmbed("Nothing to resume", "Nothing is paused right now.")],
        ephemeral: true,
      });
      return;
    }

    // now
    const { nowPlaying, queue } = getNowPlaying(guild.id);
    if (!nowPlaying) {
      await interaction.reply({ embeds: [infoEmbed("Nothing playing", "Use `/listening play` to play a song.")], ephemeral: true });
      return;
    }
    const embed = new EmbedBuilder()
      .setColor(0x6366f1)
      .setTitle("Now playing")
      .setDescription(`[${nowPlaying.title}](${nowPlaying.url})`)
      .addFields(
        { name: "Duration", value: nowPlaying.duration, inline: true },
        { name: "Source", value: nowPlaying.source, inline: true },
        { name: "Requested by", value: nowPlaying.requestedBy, inline: true },
      );
    if (queue.length > 0) {
      const next = queue.slice(0, 5).map((t, i) => `${i + 1}. ${t.title} (${t.duration})`).join("\n");
      embed.addFields({ name: `Up next (${queue.length})`, value: next, inline: false });
    }
    await interaction.reply({ embeds: [embed], ephemeral: true });
  },
};

export const embedCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("embed")
    .setDescription("Send a custom embed")
    .addStringOption((option) => option.setName("title").setDescription("Embed title").setRequired(true).setMaxLength(256))
    .addStringOption((option) => option.setName("description").setDescription("Embed body").setRequired(true).setMaxLength(4000))
    .addChannelOption((option) =>
      option.setName("channel").setDescription("Where to send it (defaults to this channel)").addChannelTypes(ChannelType.GuildText),
    )
    .addStringOption((option) => option.setName("color").setDescription("Hex color such as #6366f1"))
    .addStringOption((option) => option.setName("image-url").setDescription("Public HTTPS image URL"))
    .addStringOption((option) => option.setName("thumbnail-url").setDescription("Public HTTPS thumbnail URL"))
    .addStringOption((option) => option.setName("footer").setDescription("Footer text").setMaxLength(2048))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),
  adminOnly: false,
  userPermissions: [PermissionFlagsBits.ManageGuild],
  botPermissions: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const title = interaction.options.getString("title", true);
    const description = interaction.options.getString("description", true);
    const colorInput = interaction.options.getString("color");
    const image = interaction.options.getString("image-url");
    const thumbnail = interaction.options.getString("thumbnail-url");
    const footer = interaction.options.getString("footer");
    const selected = interaction.options.getChannel("channel");

    let color = 0x6366f1;
    if (colorInput) {
      if (!/^#?[0-9a-f]{6}$/i.test(colorInput.trim())) {
        await interaction.reply({ embeds: [errorEmbed("Invalid color", "Use a six digit hex color such as `#6366f1`.")], ephemeral: true });
        return;
      }
      color = Number.parseInt(colorInput.replace("#", ""), 16);
    }

    for (const [label, url] of [["image", image], ["thumbnail", thumbnail]] as const) {
      if (!url) continue;
      try {
        if (new URL(url).protocol !== "https:") throw new Error("HTTPS required");
      } catch {
        await interaction.reply({ embeds: [errorEmbed(`Invalid ${label} URL`, "Use a public HTTPS URL.")], ephemeral: true });
        return;
      }
    }

    const channel = selected ? await guild.channels.fetch(selected.id).catch(() => null) : interaction.channel;
    if (!channel || !channel.isTextBased() || channel.isDMBased() || !("send" in channel)) {
      await interaction.reply({ embeds: [errorEmbed("Choose a text channel.")], ephemeral: true });
      return;
    }

    const embed = new EmbedBuilder()
      .setTitle(title)
      .setDescription(description)
      .setColor(color)
      .setTimestamp()
      .setFooter({ text: footer ?? "GuardBot" });
    if (image) embed.setImage(image);
    if (thumbnail) embed.setThumbnail(thumbnail);

    await channel.send({ embeds: [embed] });
    await interaction.reply({ embeds: [successEmbed("Embed sent", `Sent in ${channel}.`)], ephemeral: true });
  },
};

function formatUptime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const parts: string[] = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  parts.push(`${seconds % 60}s`);
  return parts.join(" ");
}

export const utilityCommands: Command[] = [
  pingCommand,
  helpCommand,
  inviteCommand,
  websiteCommand,
  statsCommand,
  userInfoCommand,
  serverInfoCommand,
  avatarCommand,
  bannerCommand,
  memberCountCommand,
  botInfoCommand,
  roleInfoCommand,
  channelInfoCommand,
  pollCommand,
  sayCommand,
  listeningCommand,
  embedCommand,
];

```

## apps/bot/src/commands/welcome.ts

```ts
import { ChannelType, PermissionFlagsBits, SlashCommandBuilder, type GuildMember } from "discord.js";
import { prisma } from "../lib/db";
import { errorEmbed, successEmbed } from "../lib/embeds";
import { invalidateConfigCache } from "../lib/settings";
import { sendWelcome } from "../services/welcome";
import type { Command } from "../types";

export const welcomeCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("welcome")
    .setDescription("Configure the welcome message")
    .addSubcommand((sub) =>
      sub
        .setName("channel")
        .setDescription("Set the channel where welcome messages are sent")
        .addChannelOption((option) =>
          option.setName("channel").setDescription("The welcome channel").addChannelTypes(ChannelType.GuildText).setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("message")
        .setDescription("Set the welcome message template")
        .addStringOption((option) =>
          option
            .setName("message")
            .setDescription("Use {user}, {username}, {userid}, {server}, {membercount}")
            .setRequired(true)
            .setMaxLength(2000),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("image")
        .setDescription("Set or clear the welcome image or GIF")
        .addStringOption((option) =>
          option.setName("url").setDescription("Public HTTPS image or GIF URL (leave empty to clear)"),
        ),
    )
    .addSubcommand((sub) => sub.setName("enable").setDescription("Enable welcome messages"))
    .addSubcommand((sub) => sub.setName("disable").setDescription("Disable welcome messages"))
    .addSubcommand((sub) => sub.setName("test").setDescription("Send a test welcome message"))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageGuild],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const sub = interaction.options.getSubcommand();
    const settings = await prisma.guildSettings.upsert({
      where: { guildId: guild.id },
      update: {},
      create: { guildId: guild.id },
    });

    if (sub === "channel") {
      const channel = interaction.options.getChannel("channel", true);
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { welcomeChannelId: channel.id } });
      invalidateConfigCache(guild.id);
      await interaction.reply({
        embeds: [successEmbed("Welcome channel updated", `Welcome messages will be sent to ${channel}.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "message") {
      const message = interaction.options.getString("message", true);
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { welcomeMessage: message } });
      invalidateConfigCache(guild.id);
      await interaction.reply({
        embeds: [successEmbed("Welcome message updated", `Template: ${message}`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "image") {
      const imageUrl = interaction.options.getString("url");
      if (imageUrl) {
        let url: URL;
        try {
          url = new URL(imageUrl);
        } catch {
          await interaction.reply({
            embeds: [errorEmbed("Invalid image URL.", "Use a public HTTPS image or GIF URL.")],
            ephemeral: true,
          });
          return;
        }
        if (url.protocol !== "https:") {
          await interaction.reply({
            embeds: [errorEmbed("Invalid image URL.", "Use a public HTTPS image or GIF URL.")],
            ephemeral: true,
          });
          return;
        }
      }
      await prisma.guildSettings.update({
        where: { guildId: guild.id },
        data: { welcomeImageUrl: imageUrl ? new URL(imageUrl).toString() : null },
      });
      invalidateConfigCache(guild.id);
      await interaction.reply({
        embeds: [successEmbed(imageUrl ? "Welcome image updated" : "Welcome image cleared")],
        ephemeral: true,
      });
      return;
    }

    if (sub === "enable") {
      if (!settings.welcomeChannelId) {
        await interaction.reply({
          embeds: [errorEmbed("No welcome channel set.", "Use `/welcome channel` first.")],
          ephemeral: true,
        });
        return;
      }
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { welcomeEnabled: true } });
      invalidateConfigCache(guild.id);
      await interaction.reply({ embeds: [successEmbed("Welcome messages enabled")], ephemeral: true });
      return;
    }

    if (sub === "disable") {
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { welcomeEnabled: false } });
      invalidateConfigCache(guild.id);
      await interaction.reply({ embeds: [successEmbed("Welcome messages disabled")], ephemeral: true });
      return;
    }

    if (sub === "test") {
      const member = interaction.member as GuildMember | null;
      if (!member) return;
      await sendWelcome(guild, member);
      await interaction.reply({ embeds: [successEmbed("Test sent", "A test welcome message was sent.")], ephemeral: true });
    }
  },
};

export const goodbyeCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("goodbye")
    .setDescription("Configure the goodbye message")
    .addSubcommand((sub) =>
      sub
        .setName("channel")
        .setDescription("Set the channel where goodbye messages are sent")
        .addChannelOption((option) =>
          option.setName("channel").setDescription("The goodbye channel").addChannelTypes(ChannelType.GuildText).setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("message")
        .setDescription("Set the goodbye message template")
        .addStringOption((option) =>
          option
            .setName("message")
            .setDescription("Use {user}, {username}, {userid}, {server}")
            .setRequired(true)
            .setMaxLength(2000),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("image")
        .setDescription("Set or clear the farewell image or GIF")
        .addStringOption((option) =>
          option.setName("url").setDescription("Public HTTPS image or GIF URL (leave empty to clear)"),
        ),
    )
    .addSubcommand((sub) => sub.setName("enable").setDescription("Enable goodbye messages"))
    .addSubcommand((sub) => sub.setName("disable").setDescription("Disable goodbye messages"))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageGuild],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const sub = interaction.options.getSubcommand();
    const settings = await prisma.guildSettings.upsert({
      where: { guildId: guild.id },
      update: {},
      create: { guildId: guild.id },
    });

    if (sub === "channel") {
      const channel = interaction.options.getChannel("channel", true);
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { goodbyeChannelId: channel.id } });
      invalidateConfigCache(guild.id);
      await interaction.reply({ embeds: [successEmbed("Goodbye channel updated", `Goodbye messages go to ${channel}.`)], ephemeral: true });
      return;
    }

    if (sub === "message") {
      const message = interaction.options.getString("message", true);
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { goodbyeMessage: message } });
      invalidateConfigCache(guild.id);
      await interaction.reply({ embeds: [successEmbed("Goodbye message updated", `Template: ${message}`)], ephemeral: true });
      return;
    }

    if (sub === "image") {
      const imageUrl = interaction.options.getString("url");
      if (imageUrl) {
        let url: URL;
        try {
          url = new URL(imageUrl);
        } catch {
          await interaction.reply({
            embeds: [errorEmbed("Invalid image URL.", "Use a public HTTPS image or GIF URL.")],
            ephemeral: true,
          });
          return;
        }
        if (url.protocol !== "https:") {
          await interaction.reply({
            embeds: [errorEmbed("Invalid image URL.", "Use a public HTTPS image or GIF URL.")],
            ephemeral: true,
          });
          return;
        }
      }
      await prisma.guildSettings.update({
        where: { guildId: guild.id },
        data: { goodbyeImageUrl: imageUrl ? new URL(imageUrl).toString() : null },
      });
      invalidateConfigCache(guild.id);
      await interaction.reply({
        embeds: [successEmbed(imageUrl ? "Farewell image updated" : "Farewell image cleared")],
        ephemeral: true,
      });
      return;
    }

    if (sub === "enable") {
      if (!settings.goodbyeChannelId) {
        await interaction.reply({ embeds: [errorEmbed("No goodbye channel set.", "Use `/goodbye channel` first.")], ephemeral: true });
        return;
      }
      await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { goodbyeEnabled: true } });
      invalidateConfigCache(guild.id);
      await interaction.reply({ embeds: [successEmbed("Goodbye messages enabled")], ephemeral: true });
      return;
    }

    await prisma.guildSettings.update({ where: { guildId: guild.id }, data: { goodbyeEnabled: false } });
    invalidateConfigCache(guild.id);
    await interaction.reply({ embeds: [successEmbed("Goodbye messages disabled")], ephemeral: true });
  },
};

export const autoRoleCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("autorole")
    .setDescription("Automatically give a role to new members")
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("Add an auto-role")
        .addRoleOption((option) => option.setName("role").setDescription("The role to give").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove an auto-role")
        .addRoleOption((option) => option.setName("role").setDescription("The role to remove").setRequired(true)),
    )
    .addSubcommand((sub) => sub.setName("list").setDescription("List the auto-roles"))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageRoles],
  botPermissions: [PermissionFlagsBits.ManageRoles],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const sub = interaction.options.getSubcommand();

    if (sub === "add") {
      const role = interaction.options.getRole("role", true);
      const current = await getAutoRoles(guild.id);
      if (!current.includes(role.id)) current.push(role.id);
      await setAutoRoles(guild.id, current);
      invalidateConfigCache(guild.id);

      await interaction.reply({
        embeds: [successEmbed("Auto-role added", `${role} will be given to new members.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "remove") {
      const role = interaction.options.getRole("role", true);
      const current = (await getAutoRoles(guild.id)).filter((id) => id !== role.id);
      await setAutoRoles(guild.id, current);
      invalidateConfigCache(guild.id);
      await interaction.reply({ embeds: [successEmbed("Auto-role removed", `${role} is no longer given to new members.`)], ephemeral: true });
      return;
    }

    const current = await getAutoRoles(guild.id);
    if (current.length === 0) {
      await interaction.reply({ embeds: [successEmbed("No auto-roles", "No auto-role is configured.")], ephemeral: true });
      return;
    }

    const lines = current.map((id) => `<@&${id}>`).join(", ");
    await interaction.reply({ embeds: [successEmbed("Auto-roles", lines)], ephemeral: true });
  },
};

export const reactionRoleCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("reactionrole")
    .setDescription("Give roles when a member reacts with an emoji")
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("Add a reaction role")
        .addChannelOption((option) =>
          option.setName("channel").setDescription("The channel with the message").setRequired(true),
        )
        .addStringOption((option) => option.setName("emoji").setDescription("The emoji to react with").setRequired(true))
        .addRoleOption((option) => option.setName("role").setDescription("The role to give").setRequired(true))
        .addStringOption((option) => option.setName("message-id").setDescription("The message id (optional)").setRequired(false)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove a reaction role")
        .addStringOption((option) => option.setName("emoji").setDescription("The emoji of the rule").setRequired(true))
        .addRoleOption((option) => option.setName("role").setDescription("The role of the rule").setRequired(true)),
    )
    .addSubcommand((sub) => sub.setName("list").setDescription("List the reaction roles"))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .setDMPermission(false),
  userPermissions: [PermissionFlagsBits.ManageRoles],
  guildOnly: true,
  async execute({ interaction, guild }) {
    if (!guild) return;
    const sub = interaction.options.getSubcommand();

    if (sub === "add") {
      const channel = interaction.options.getChannel("channel", true);
      const emoji = interaction.options.getString("emoji", true);
      const role = interaction.options.getRole("role", true);
      const messageId = interaction.options.getString("message-id");

      await prisma.reactionRole.create({
        data: {
          guildId: guild.id,
          channelId: channel.id,
          emoji,
          roleId: role.id,
        },
      });

      if (messageId) {
        const resolved = await guild.channels.fetch(channel.id).catch(() => null);
        if (resolved?.isTextBased() && "messages" in resolved) {
          const message = await resolved.messages.fetch(messageId).catch(() => null);
          if (message) await message.react(emoji).catch(() => undefined);
        }
      }

      await interaction.reply({
        embeds: [
          successEmbed(
            "Reaction role added",
            `React with ${emoji} in ${channel} to get ${role}.${messageId ? ` Message: ${messageId}` : ""}`,
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === "remove") {
      const emoji = interaction.options.getString("emoji", true);
      const role = interaction.options.getRole("role", true);
      const { count } = await prisma.reactionRole.deleteMany({ where: { guildId: guild.id, emoji, roleId: role.id } });
      await interaction.reply({
        embeds: [successEmbed("Reaction role removed", `Removed ${count} rule(s).`)],
        ephemeral: true,
      });
      return;
    }

    const rules = await prisma.reactionRole.findMany({ where: { guildId: guild.id } });
    if (rules.length === 0) {
      await interaction.reply({ embeds: [successEmbed("No reaction roles", "Nothing configured yet.")], ephemeral: true });
      return;
    }

    const lines = rules.map((rule) => `${rule.emoji} → <@&${rule.roleId}> in <#${rule.channelId}>`);
    await interaction.reply({
      embeds: [
        {
          title: `Reaction roles (${rules.length})`,
          color: 0x6366f1,
          description: lines.join("\n"),
          footer: { text: "GuardBot" },
        },
      ],
      ephemeral: true,
    });
  },
};

// ---------------------------------------------------------------------------
// Auto-role helpers
// ---------------------------------------------------------------------------

async function getAutoRoles(guildId: string): Promise<string[]> {
  const row = await prisma.guildSettings.findUnique({ where: { guildId } });
  if (!row?.autoRoleIds) return [];
  try {
    const parsed = JSON.parse(row.autoRoleIds);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

async function setAutoRoles(guildId: string, roles: string[]): Promise<void> {
  await prisma.guildSettings.upsert({
    where: { guildId },
    update: { autoRoleIds: JSON.stringify(roles) },
    create: { guildId, autoRoleIds: JSON.stringify(roles) },
  });
}

export const welcomeCommands: Command[] = [welcomeCommand, goodbyeCommand, autoRoleCommand, reactionRoleCommand];

```

## apps/bot/src/config.ts

```ts
import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import dotenvExpand from "dotenv-expand";
import { z } from "zod";

/**
 * Finds the .env file. When running through `npm run dev -w @guardbot/bot`
 * the cwd is the bot package, so the repository root is checked as well.
 */
function loadEnv(): void {
  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(__dirname, "../../../.env"),
    path.resolve(__dirname, "../../../../.env"),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      dotenvExpand.expand(dotenv.config({ path: candidate }));
      return;
    }
  }
}

loadEnv();

const envSchema = z.object({
  DISCORD_TOKEN: z.string().min(1, "DISCORD_TOKEN is required"),
  DISCORD_CLIENT_ID: z.string().min(1, "DISCORD_CLIENT_ID is required"),
  DISCORD_CLIENT_SECRET: z.string().min(1, "DISCORD_CLIENT_SECRET is required"),
  DISCORD_APPLICATION_ID: z.string().min(1, "DISCORD_APPLICATION_ID is required"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required (Supabase connection string)"),
  DIRECT_URL: z.string().optional(),
  APP_URL: z.string().default("https://kaibots.netlify.app"),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues.map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`).join("\n");
  console.error(`\n[config] Invalid environment:\n${issues}\n\nCopy .env.example to .env and fill it in.\n`);
  process.exit(1);
}

export const config = parsed.data;

export const isProduction = config.NODE_ENV === "production";

```

## apps/bot/src/deploy-commands.ts

```ts
import { logger } from "./lib/logger";
import { registerCommands } from "./lib/registerCommands";

async function main(): Promise<void> {
  await registerCommands();
}

main().catch((error) => {
  logger.error("deploy", `Failed to register the commands: ${(error as Error).message}`);
  process.exit(1);
});

```

## apps/bot/src/events/index.ts

```ts
import {
  Events,
  type AnyThreadChannel,
  type Client,
  type GuildMember,
  type Message,
} from "discord.js";
import { logger } from "../lib/logger";
import { registerGuildCommands } from "../lib/registerCommands";
import { ensureGuild } from "../lib/settings";
import { handleInteraction } from "./interactionCreate";
import { onGuildMemberAdd, onGuildMemberRemove, onGuildMemberUpdate } from "./members";
import { onMessageCreate, onMessageUpdate, onReactionAdd } from "./messages";
import { onPresenceUpdate } from "./presenceUpdate";
import { onReady } from "./ready";
import { announceChannelPost, onThreadCreate } from "./threads";
import { setBotOnline } from "../services/botStatus";

export function registerEvents(client: Client): void {
  client.once(Events.ClientReady, () => {
    void onReady(client);
  });

  client.on(Events.ShardDisconnect, () => {
    void setBotOnline(false).catch((error) =>
      logger.error("status", `Could not mark the bot offline: ${(error as Error).message}`, error),
    );
  });

  client.on(Events.ShardResume, () => {
    void setBotOnline(true).catch((error) =>
      logger.error("status", `Could not mark the bot online: ${(error as Error).message}`, error),
    );
  });

  client.on(Events.InteractionCreate, (interaction) => {
    void handleInteraction(client, interaction);
  });

  client.on(Events.GuildMemberAdd, (member) => {
    void onGuildMemberAdd(member as GuildMember).catch((error) =>
      logger.error("members", `Could not process a member joining: ${(error as Error).message}`, error),
    );
  });

  client.on(Events.GuildMemberRemove, (member) => {
    void onGuildMemberRemove(member as GuildMember).catch((error) =>
      logger.error("members", `Could not process a member leaving: ${(error as Error).message}`, error),
    );
  });

  client.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
    void onGuildMemberUpdate(oldMember, newMember).catch((error) =>
      logger.error("members", `Could not process updated member roles: ${(error as Error).message}`, error),
    );
  });

  client.on(Events.PresenceUpdate, (oldPresence, newPresence) => {
    void onPresenceUpdate(client, oldPresence, newPresence);
  });

  client.on(Events.ThreadCreate, (thread) => {
    void onThreadCreate(thread as AnyThreadChannel);
  });

  client.on(Events.ChannelCreate, (channel) => {
    if (channel.isThread()) {
      void onThreadCreate(channel as AnyThreadChannel);
    }
  });

  client.on(Events.MessageCreate, (message) => {
    void onMessageCreate(message as Message);
    void announceChannelPost(message as Message);
  });

  client.on(Events.MessageUpdate, (oldMessage, newMessage) => {
    void onMessageUpdate(oldMessage as Message, newMessage as Message);
  });

  client.on(Events.MessageReactionAdd, (reaction, user) => {
    void onReactionAdd(reaction, user);
  });

  client.on(Events.GuildCreate, (guild) => {
    void registerGuildCommands(guild.id).catch((error) =>
      logger.error("deploy", `Could not register commands in new guild ${guild.id}: ${(error as Error).message}`, error),
    );
    void ensureGuild(guild.id, guild.name, guild.ownerId, guild.iconURL(), guild.memberCount).catch((error) =>
      logger.warn("bot", `Could not sync the new guild: ${(error as Error).message}`),
    );
  });

  client.on(Events.GuildDelete, (guild) => {
    void prismaGuildRemove(guild.id);
  });

  client.on(Events.Error, (error) => {
    logger.error("client", error.message, error);
  });
}

async function prismaGuildRemove(guildId: string): Promise<void> {
  const { prisma } = await import("../lib/db");
  await prisma.case.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.warning.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.modNote.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.logEntry.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.reminder.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.afkStatus.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.tag.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.commandStat.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.ticketTranscript.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.ticket.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.ticketPanel.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.scheduledMessage.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.messageAutomation.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.stickyMessage.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.reactionRole.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.automodConfig.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.guildSettings.deleteMany({ where: { guildId } }).catch(() => undefined);
  await prisma.guild.deleteMany({ where: { id: guildId } }).catch(() => undefined);
}

```

## apps/bot/src/events/interactionCreate.ts

```ts
import {
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  EmbedBuilder,
  PermissionFlagsBits,
  RoleSelectMenuBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type GuildMember,
  type Interaction,
  type InteractionReplyOptions,
  type RoleSelectMenuInteraction,
} from "discord.js";
import { prisma } from "../lib/db";
import { errorEmbed } from "../lib/embeds";
import { logger } from "../lib/logger";
import { isBotOwner } from "../lib/owners";
import { missingPermissions } from "../lib/permissions";
import { closeTicket, createTicket } from "../services/tickets";
import { buildPlayerMessage, skip, stop, togglePause } from "../services/music";

function replyOptions(interaction: Interaction): InteractionReplyOptions {
  return { embeds: [errorEmbed("Something went wrong.")], ephemeral: true };
}

export async function handleInteraction(client: Client, interaction: Interaction): Promise<void> {
  if (interaction.isChatInputCommand()) {
    await handleCommand(client, interaction);
    return;
  }

  if (interaction.isButton()) {
    try {
      await handleButton(client, interaction);
    } catch (error) {
      logger.error("interactions", `Button ${interaction.customId} failed: ${(error as Error).message}`, error);
      await replyInteractionError(interaction);
    }
    return;
  }

  if (interaction.isRoleSelectMenu()) {
    try {
      await handleRoleSelect(interaction);
    } catch (error) {
      logger.error("interactions", `Role selection ${interaction.customId} failed: ${(error as Error).message}`, error);
      await replyInteractionError(interaction);
    }
  }
}

async function handleMusicButton(interaction: ButtonInteraction, action: string | undefined, guildId: string | undefined): Promise<void> {
  if (!guildId || !interaction.guild || interaction.guild.id !== guildId) {
    await interaction.reply({ content: "This player is not for this server.", ephemeral: true }).catch(() => undefined);
    return;
  }

  if (action === "toggle") {
    const state = togglePause(guildId);
    if (state === "nothing") {
      await interaction.reply({ content: "Nothing is playing.", ephemeral: true }).catch(() => undefined);
      return;
    }
    const msg = buildPlayerMessage(guildId);
    if (msg) await interaction.update(msg);
    else await interaction.update({ content: "Nothing is playing.", embeds: [], components: [] });
    return;
  }

  if (action === "skip") {
    const skipped = skip(guildId);
    if (!skipped) {
      await interaction.reply({ content: "Nothing to skip.", ephemeral: true }).catch(() => undefined);
      return;
    }
    // give the next track a moment to start
    setTimeout(() => {
      const msg = buildPlayerMessage(guildId);
      if (msg) {
        void interaction.message.edit(msg).catch(() => undefined);
      }
    }, 800);
    await interaction.reply({ content: `Skipped: ${skipped.title}`, ephemeral: true }).catch(() => undefined);
    return;
  }

  if (action === "stop") {
    const ok = stop(guildId);
    if (ok) {
      await interaction.update({ content: "Playback stopped.", embeds: [], components: [] }).catch(() => undefined);
    } else {
      await interaction.reply({ content: "Nothing is playing.", ephemeral: true }).catch(() => undefined);
    }
    return;
  }

  await interaction.reply({ content: "Unknown music action.", ephemeral: true }).catch(() => undefined);
}

async function replyInteractionError(
  interaction: ButtonInteraction | RoleSelectMenuInteraction,
): Promise<void> {
  const reply = { content: "Could not process that action. Please try again.", ephemeral: true };
  try {
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(reply);
    } else {
      await interaction.reply(reply);
    }
  } catch (error) {
    logger.warn("interactions", `Could not send an interaction error response: ${(error as Error).message}`);
  }
}

async function handleCommand(client: Client, interaction: ChatInputCommandInteraction): Promise<void> {
  const command = client.commands.get(interaction.commandName);
  if (!command) {
    await interaction.reply(replyOptions(interaction));
    return;
  }

  try {
    const ownerOnly = command.ownerOnly === true;

    if (ownerOnly) {
      if (!(await isBotOwner(client, interaction.user.id))) {
        await interaction.reply({
          embeds: [errorEmbed("This command is restricted to the bot owner.")],
          ephemeral: true,
        });
        return;
      }
    } else {
      if (!interaction.inGuild()) {
        await interaction.reply({
          embeds: [errorEmbed("Slash commands are only available to server Administrators.")],
          ephemeral: true,
        });
        return;
      }

      if (
        command.adminOnly !== false &&
        !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
      ) {
        await interaction.reply({
          embeds: [errorEmbed("Only server Administrators can use this slash command.")],
          ephemeral: true,
        });
        return;
      }

      const permissions = interaction.memberPermissions;
      if (permissions && command.userPermissions?.length) {
        const hasAdmin = permissions.has(PermissionFlagsBits.Administrator);
        if (!hasAdmin) {
          const missing = command.userPermissions.filter((permission) => !permissions.has(permission));
          if (missing.length > 0) {
            await interaction.reply({
              embeds: [errorEmbed("You do not have the required permissions.", missing.join(", "))],
              ephemeral: true,
            });
            return;
          }
        }
      }
    }

    const guild = interaction.guild;
    if (guild && command.botPermissions?.length) {
      const me = guild.members.me;
      const missing = me ? missingPermissions(me, command.botPermissions) : ["bot"];
      if (missing.length > 0) {
        await interaction.reply({
          embeds: [errorEmbed("I am missing some permissions.", missing.join(", "))],
          ephemeral: true,
        });
        return;
      }
    }

    if (command.defer) {
      await interaction.deferReply({ ephemeral: true });
    }

    await command.execute({
      interaction,
      client,
      guild,
      prisma,
    });

    await prisma.commandStat
      .upsert({
        where: { guildId_name: { guildId: guild?.id ?? "dm", name: command.data.name } },
        update: { count: { increment: 1 } },
        create: { guildId: guild?.id ?? "dm", name: command.data.name, count: 1 },
      })
      .catch(() => undefined);
  } catch (error) {
    logger.error("commands", `/${interaction.commandName} failed: ${(error as Error).message}`, error);
    const content = error instanceof Error ? error.message : "Unknown error";
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({ embeds: [errorEmbed("The command failed.", content)], ephemeral: true });
      } else {
        await interaction.reply({ embeds: [errorEmbed("The command failed.", content)], ephemeral: true });
      }
    } catch {
      /* ignore */
    }
  }
}

async function handleRoleSelect(interaction: RoleSelectMenuInteraction): Promise<void> {
  const [, action, requestId] = interaction.customId.split(":");
  const guild = interaction.guild;
  if (
    action !== "assign" ||
    !requestId ||
    !guild ||
    !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
  ) {
    await interaction.reply({
      content: "Only server Administrators can assign a role to a request.",
      ephemeral: true,
    });
    return;
  }

  const roleId = interaction.values[0];
  const role = guild.roles.cache.get(roleId);
  if (!role || role.id === guild.id || role.managed) {
    await interaction.reply({ content: "Choose a valid, assignable role from this server.", ephemeral: true });
    return;
  }

  const claim = await prisma.roleRequest.updateMany({
    where: { id: requestId, guildId: guild.id, status: "PENDING_REVIEW" },
    data: { status: "APPROVING", roleId },
  });
  if (claim.count !== 1) {
    await interaction.reply({
      content: "This role request is no longer waiting for review.",
      ephemeral: true,
    });
    return;
  }

  const request = await prisma.roleRequest.findUnique({ where: { id: requestId } });
  if (!request) {
    throw new Error(`Role request ${requestId} disappeared while being approved.`);
  }

  let applicant: GuildMember;
  try {
    applicant = await guild.members.fetch(request.applicantId);
    await applicant.roles.add(roleId);
  } catch (error) {
    await prisma.roleRequest.updateMany({
      where: { id: requestId, guildId: guild.id, status: "APPROVING" },
      data: { status: "PENDING_REVIEW", roleId: null },
    });
    logger.error("role-requests", `Could not assign role for request ${requestId}: ${(error as Error).message}`, error);
    await interaction.reply({
      content: "Could not assign the role. Check that the bot has Manage Roles and its highest role is above the selected role.",
      ephemeral: true,
    });
    return;
  }

  let nicknameError: string | null = null;
  const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));

  if (guild.ownerId === request.applicantId) {
    nicknameError = "Discord does not allow changing the server owner's nickname";
  } else if (request.inGameName.length > 32) {
    nicknameError = "the requested in-game name exceeds Discord's 32-character nickname limit";
  } else if (!me) {
    nicknameError = "the bot is not a member of this server";
  } else if (
    !me.permissions.has(PermissionFlagsBits.ManageNicknames) &&
    !me.permissions.has(PermissionFlagsBits.Administrator)
  ) {
    nicknameError = "the bot needs the Manage Nicknames permission";
  } else if (applicant.roles.highest.position >= me.roles.highest.position) {
    nicknameError = `the applicant's highest role “${applicant.roles.highest.name}” (position ${applicant.roles.highest.position}) is not below the bot's highest role “${me.roles.highest.name}” (position ${me.roles.highest.position}), so Discord does not allow the bot to change their nickname. Give the bot an additional role above “${applicant.roles.highest.name}” in Server Settings → Roles to enable nickname changes`;
  } else {
    try {
      await applicant.setNickname(request.inGameName, `Role request ${requestId} approved`);
    } catch (error) {
      nicknameError = (error as Error).message;
      logger.warn(
        "role-requests",
        `Role ${roleId} was granted, but nickname could not be changed for request ${requestId}: ${nicknameError}`,
        error,
      );
    }
  }

  await prisma.roleRequest.update({
    where: { id: requestId },
    data: { status: "APPROVED", decidedBy: interaction.user.id, decidedAt: new Date() },
  });
  await interaction.reply({
    content: nicknameError
      ? `Granted <@&${roleId}> to <@${request.applicantId}>, but the nickname could not be changed: ${nicknameError}`
      : `Granted <@&${roleId}> to <@${request.applicantId}> and changed their server nickname to **${request.inGameName}**.`,
    ephemeral: true,
  });

  try {
    if (request.reviewChannelId && request.reviewMessageId) {
      const channel = await guild.channels.fetch(request.reviewChannelId);
      if (channel?.isTextBased() && "messages" in channel) {
        const reviewMessage = await channel.messages.fetch(request.reviewMessageId);
        const embed = reviewMessage.embeds[0]
          ? EmbedBuilder.from(reviewMessage.embeds[0].toJSON())
          : null;
        if (embed) {
          const status = nicknameError
            ? `Approved by <@${interaction.user.id}> — <@&${roleId}> granted; nickname not changed: ${nicknameError}`
            : `Approved by <@${interaction.user.id}> — <@&${roleId}> granted; nickname set to ${request.inGameName}`;
          setReviewStatus(embed, status);
          await reviewMessage.edit({ embeds: [embed], components: [] });
        }
      }
    }
  } catch (error) {
    logger.warn("role-requests", `Could not update review message for request ${requestId}: ${(error as Error).message}`, error);
  }
}

function setReviewStatus(embed: EmbedBuilder, status: string): void {
  const data = embed.toJSON();
  const fields = (data.fields ?? []).map((field) =>
    field.name === "Status" ? { ...field, value: status } : field,
  );
  embed.setFields(fields);
}

async function handleButton(client: Client, interaction: ButtonInteraction): Promise<void> {
  const [namespace, action, id] = interaction.customId.split(":");

  if (namespace === "music") {
    await handleMusicButton(interaction, action, id);
    return;
  }

  if (namespace === "role-review") {
    await handleRoleReview(interaction, action, id);
    return;
  }

  if (namespace === "role-vouch") {
    await handleRoleVouch(interaction, action, id);
    return;
  }

  async function handleRoleReview(
    interaction: ButtonInteraction,
    action: string | undefined,
    requestId: string | undefined,
  ): Promise<void> {
    const guild = interaction.guild;
    if (!guild || !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      await interaction.reply({
        content: "Only server Administrators can review role requests.",
        ephemeral: true,
      });
      return;
    }

    if (!requestId || (action !== "approve" && action !== "deny")) {
      await interaction.reply({ content: "This role review action is invalid.", ephemeral: true });
      return;
    }

    const request = await prisma.roleRequest.findFirst({
      where: { id: requestId, guildId: guild.id, status: "PENDING_REVIEW" },
    });
    if (!request) {
      await interaction.reply({
        content: "This role request is no longer waiting for review.",
        ephemeral: true,
      });
      return;
    }

    if (action === "deny") {
      const result = await prisma.roleRequest.updateMany({
        where: { id: requestId, guildId: guild.id, status: "PENDING_REVIEW" },
        data: { status: "DENIED", decidedBy: interaction.user.id, decidedAt: new Date() },
      });
      if (result.count !== 1) {
        await interaction.reply({ content: "This request has already been reviewed.", ephemeral: true });
        return;
      }

      const embed = interaction.message.embeds[0]
        ? EmbedBuilder.from(interaction.message.embeds[0].toJSON())
        : null;
      if (embed) {
        setReviewStatus(embed, `Denied by <@${interaction.user.id}>`);
        await interaction.update({ embeds: [embed], components: [] });
      } else {
        await interaction.update({ content: "Role request denied.", components: [] });
      }
      return;
    }

    const roleSelect = new RoleSelectMenuBuilder()
      .setCustomId(`role-review:assign:${requestId}`)
      .setPlaceholder("Choose the role to grant")
      .setMinValues(1)
      .setMaxValues(1);
    await interaction.reply({
      content: `Choose a role to grant to <@${request.applicantId}>:`,
      components: [{ type: ComponentType.ActionRow, components: [roleSelect] }],
      ephemeral: true,
    });
  }

  if (namespace !== "ticket") return;

  const guild = interaction.guild;
  if (!guild) {
    await interaction.reply({ embeds: [errorEmbed("This button only works in a server.")], ephemeral: true });
    return;
  }

  async function handleRoleVouch(
    interaction: ButtonInteraction,
    action: string | undefined,
    requestId: string | undefined,
  ): Promise<void> {
    if (!requestId || (action !== "approve" && action !== "deny")) {
      await interaction.reply({ content: "This vouch button is invalid.", ephemeral: true });
      return;
    }

    try {
      const request = await prisma.roleRequest.findUnique({ where: { id: requestId } });
      if (!request) {
        await interaction.reply({ content: "This role request no longer exists.", ephemeral: true });
        return;
      }

      if (interaction.user.id !== request.voucherId) {
        await interaction.reply({ content: "Only the person named as the voucher can respond.", ephemeral: true });
        return;
      }

      const status = action === "approve" ? "PENDING_REVIEW" : "DENIED";
      const result = await prisma.roleRequest.updateMany({
        where: { id: requestId, status: "PENDING_VOUCH" },
        data: {
          status,
          decidedBy: action === "deny" ? interaction.user.id : null,
          decidedAt: action === "deny" ? new Date() : null,
        },
      });

      if (result.count !== 1) {
        await interaction.reply({ content: "This request has already received a vouch response.", ephemeral: true });
        return;
      }

      const currentEmbed = interaction.message.embeds[0];
      if (!currentEmbed) {
        await interaction.update({ content: "Vouch response recorded.", components: [] });
        return;
      }

      const embed = EmbedBuilder.from(currentEmbed.toJSON());
      const updatedFields = currentEmbed.fields.map((field) => {
        if (field.name === "Status") {
          return {
            name: field.name,
            value:
              action === "approve"
                ? `Vouched by <@${request.voucherId}>`
                : `Vouch denied by <@${request.voucherId}>`,
            inline: field.inline,
          };
        }
        if (field.name === "Progress") {
          return {
            name: field.name,
            value:
              action === "approve"
                ? "● ● ○ Vouch accepted\n○ Waiting for Administrator approval"
                : "● ✗ Vouch denied\n○ Administrator approval not available",
            inline: field.inline,
          };
        }
        return { name: field.name, value: field.value, inline: field.inline };
      });
      embed.setFields(updatedFields);
      const reviewComponents = action === "approve"
        ? [{
            type: ComponentType.ActionRow as const,
            components: [
              new ButtonBuilder()
                .setCustomId(`role-review:approve:${request.id}`)
                .setLabel("Approve & assign role")
                .setStyle(ButtonStyle.Success),
              new ButtonBuilder()
                .setCustomId(`role-review:deny:${request.id}`)
                .setLabel("Deny")
                .setStyle(ButtonStyle.Danger),
            ],
          }]
        : [];
      await interaction.update({ embeds: [embed], components: reviewComponents });
    } catch (error) {
      logger.error("role-requests", `Vouch ${interaction.customId} failed: ${(error as Error).message}`, error);
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({ content: "Could not process this vouch. Please try again.", ephemeral: true });
      } else {
        await interaction.reply({ content: "Could not process this vouch. Please try again.", ephemeral: true });
      }
    }
  }

  try {
    if (action === "create") {
      await interaction.deferReply({ ephemeral: true });
      const member = interaction.member as GuildMember | null;
      if (!member) return;

      const result = await createTicket(guild, member, id);
      await interaction.editReply({
        embeds: [
          {
            title: "Ticket created",
            color: 0x22c55e,
            description: `Your ticket is ready: <#${result.channelId}>`,
            footer: { text: "GuardBot" },
          },
        ],
      });
      return;
    }

    if (action === "close") {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
        await interaction.reply({
          embeds: [errorEmbed("Only server Administrators can close tickets.")],
          ephemeral: true,
        });
        return;
      }

      await interaction.deferReply({ ephemeral: true });
      await closeTicket(guild, id, interaction.user.id);
      await interaction.editReply({
        embeds: [
          {
            title: "Ticket closed",
            color: 0x22c55e,
            description: "The transcript has been saved and the channel has been archived.",
            footer: { text: "GuardBot" },
          },
        ],
      });
    }
  } catch (error) {
    logger.error("tickets", `Button ${interaction.customId} failed: ${(error as Error).message}`);
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ embeds: [errorEmbed("The ticket action failed.", (error as Error).message)] });
      } else {
        await interaction.reply({ embeds: [errorEmbed("The ticket action failed.", (error as Error).message)], ephemeral: true });
      }
    } catch {
      /* ignore */
    }
  }
}

```

## apps/bot/src/events/members.ts

```ts
import type { Guild, GuildMember, PartialGuildMember } from "discord.js";
import { logger } from "../lib/logger";
import { getGuildSettings } from "../lib/settings";
import { sendGoodbye, sendWelcome } from "../services/welcome";
import { sendMemberAutomation } from "../services/templateMessages";

function parseAutoRoles(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export async function onGuildMemberAdd(member: GuildMember): Promise<void> {
  const guild: Guild = member.guild;
  const settings = await getGuildSettings(guild.id);

  for (const roleId of parseAutoRoles(settings.autoRoleIds)) {
    const role = guild.roles.cache.get(roleId);
    if (!role) continue;
    if (member.roles.cache.has(roleId)) continue;
    try {
      await member.roles.add(role, "Auto-role on join");
    } catch (error) {
      logger.warn("members", `Could not give the auto-role ${roleId}: ${(error as Error).message}`);
    }
  }

  try {
    await sendWelcome(guild, member);
  } catch (error) {
    logger.warn("members", `Could not send the welcome message: ${(error as Error).message}`);
  }

  await sendMemberAutomation(guild, member, "JOIN");
}

export async function onGuildMemberRemove(member: GuildMember): Promise<void> {
  try {
    await sendGoodbye(member.guild, member);
  } catch (error) {
    logger.warn("members", `Could not send the goodbye message: ${(error as Error).message}`);
  }

  await sendMemberAutomation(member.guild, member, "LEAVE");
}

export async function onGuildMemberUpdate(
  oldMember: GuildMember | PartialGuildMember,
  newMember: GuildMember,
): Promise<void> {
  const addedRole = newMember.roles.cache.some((role) => !oldMember.roles.cache.has(role.id));
  if (addedRole) {
    await sendMemberAutomation(newMember.guild, newMember, "ROLE_ADDED");
  }
}

```

## apps/bot/src/events/messages.ts

```ts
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
import { enqueue, getQueueInfo, pause, previous, resolveTrack, resume, skip, stop } from "../services/music";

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
        const track = await resolveTrack(arg, message.author.tag);
        const result = await enqueue(guild, vc, track);
        const embed = new EmbedBuilder()
          .setColor(0x6366f1)
          .setTitle(result.nowPlaying ? "Now playing" : "Added to queue")
          .setDescription(`[${result.track.title}](${result.track.url})`)
          .addFields(
            { name: "Duration", value: result.track.duration, inline: true },
            { name: "Source", value: result.track.source, inline: true },
            { name: "Requested by", value: result.track.requestedBy, inline: true },
          )
          .setFooter({ text: result.nowPlaying ? "Music" : `Position in queue: ${result.position}` });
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
      const skipped = skip(guild.id);
      await message.reply(skipped ? `Skipped **${skipped.title}**.` : "There is nothing to skip.").catch(() => undefined);
      return true;
    }

    if (cmd === "previous" || cmd === "prev") {
      const prev = await previous(guild.id);
      await message.reply(prev ? `Playing previous: **${prev.title}**.` : "No previous track to play.").catch(() => undefined);
      return true;
    }

    if (cmd === "queue" || cmd === "list") {
      const { nowPlaying, queue } = getQueueInfo(guild.id);
      if (!nowPlaying && queue.length === 0) {
        await message.reply("The queue is empty. Use `!play <song name or URL>` to play something.").catch(() => undefined);
        return true;
      }
      const lines: string[] = [];
      if (nowPlaying) lines.push(`**Now playing:** [${nowPlaying.title}](${nowPlaying.url}) (${nowPlaying.duration})`);
      if (queue.length > 0) {
        const nextUp = queue.slice(0, 10).map((t, i) => `${i + 1}. ${t.title} (${t.duration})`).join("\n");
        lines.push(`**Up next (${queue.length}):**\n${nextUp}`);
      }
      await message.reply({ embeds: [new EmbedBuilder().setColor(0x6366f1).setTitle("Music queue").setDescription(lines.join("\n\n"))] }).catch(() => undefined);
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

```

## apps/bot/src/events/presenceUpdate.ts

```ts
import type { Client, Presence } from "discord.js";
import { prisma } from "../lib/db";
import { logger } from "../lib/logger";
import { getGuildSettings } from "../lib/settings";
import { announceLive, announceLiveEnded, findLiveActivity } from "../services/live";

export async function onPresenceUpdate(
  client: Client,
  oldPresence: Presence | null,
  newPresence: Presence,
): Promise<void> {
  const guildId = newPresence.guild?.id ?? oldPresence?.guild?.id;
  if (!guildId) return;

  const guild = client.guilds.cache.get(guildId);
  if (!guild) return;

  const settings = await getGuildSettings(guildId);
  if (!settings.liveEnabled) return;

  const member = guild.members.cache.get(newPresence.userId);
  if (!member || member.user.bot) return;

  const accounts = await prisma.liveStreamAccount.findMany({
    where: { guildId, platform: { in: ["Kick", "TikTok"] } },
    select: { platform: true, username: true },
  });
  if (accounts.length === 0) return;

  const previousActivity = findLiveActivity(oldPresence?.activities ?? [], accounts);
  const currentActivity = findLiveActivity(newPresence.activities ?? [], accounts);

  const wasLive = Boolean(previousActivity);
  const isLive = Boolean(currentActivity);

  try {
    if (isLive && !wasLive && currentActivity) {
      await announceLive(guild, member, currentActivity);
    } else if (!isLive && wasLive && previousActivity) {
      await announceLiveEnded(guild, member, previousActivity);
    }
  } catch (error) {
    logger.warn("live", `Could not handle the presence update: ${(error as Error).message}`);
  }
}

```

## apps/bot/src/events/ready.ts

```ts
import { ActivityType, type Client } from "discord.js";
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
  client.user?.setActivity("with /help", { type: ActivityType.Watching });
  client.user?.setStatus("online");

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

```

## apps/bot/src/events/threads.ts

```ts
import { ChannelType, type AnyThreadChannel, type Message } from "discord.js";
import { truncate } from "@guardbot/shared";
import { logger } from "../lib/logger";
import { getGuildSettings } from "../lib/settings";
import { announcePost } from "../services/live";

/** Thread create events can fire twice (channelCreate + threadCreate). */
const handled = new Map<string, number>();

function alreadyHandled(id: string): boolean {
  const now = Date.now();
  for (const [key, timestamp] of handled) {
    if (now - timestamp > 60_000) handled.delete(key);
  }
  if (handled.has(id)) return true;
  handled.set(id, now);
  return false;
}

export async function onThreadCreate(thread: AnyThreadChannel): Promise<void> {
  const guild = thread.guild;
  if (!guild) return;

  const parent = thread.parent;
  if (!parent || parent.type !== ChannelType.GuildForum) return;

  if (alreadyHandled(thread.id)) return;

  const settings = await getGuildSettings(guild.id);
  if (!settings.postEnabled) return;
  if (settings.postForumChannelId !== parent.id) return;

  // Give the author a moment to finish the first message.
  await new Promise((resolve) => setTimeout(resolve, 1200));

  let authorId = thread.ownerId ?? "";
  let authorTag = "Unknown";
  let content: string | undefined;
  let avatarUrl: string | undefined;

  try {
    const messages = await thread.messages.fetch({ limit: 20 });
    const first = messages.filter((message) => !message.author.bot).first();
    if (first) {
      authorId = first.author.id;
      authorTag = first.author.tag;
      content = settings.postIncludeContent ? truncate(first.content, 800) : undefined;
      avatarUrl = first.author.displayAvatarURL({ size: 256 });
    }
  } catch (error) {
    logger.warn("posts", `Could not read the first post: ${(error as Error).message}`);
  }

  if (!authorId) {
    const owner = thread.ownerId ? await guild.members.fetch(thread.ownerId).catch(() => null) : null;
    authorId = owner?.id ?? guild.ownerId;
    authorTag = owner?.user.tag ?? "Unknown";
    avatarUrl = owner?.user.displayAvatarURL({ size: 256 });
  }

  try {
    await announcePost(guild, {
      title: thread.name,
      authorId,
      authorTag,
      content,
      url: `https://discord.com/channels/${guild.id}/${thread.id}`,
      avatarUrl,
      roleId: settings.postRoleId,
      pingAuthor: settings.postPingAuthor,
      pingEveryone: settings.postPingEveryone,
      pingHere: settings.postPingHere,
    });
  } catch (error) {
    logger.warn("posts", `Could not announce the forum post: ${(error as Error).message}`);
  }
}

export async function announceChannelPost(message: Message): Promise<void> {
  const guild = message.guild;
  if (!guild || message.author.bot) return;

  const settings = await getGuildSettings(guild.id);
  if (!settings.postEnabled) return;
  if (settings.postWatchChannelId !== message.channelId) return;
  if (message.channel.isThread()) return;

  const channelName = "name" in message.channel ? message.channel.name : "channel";

  await announcePost(guild, {
    title: `New post in #${channelName}`,
    authorId: message.author.id,
    authorTag: message.author.tag,
    content: settings.postIncludeContent ? truncate(message.content, 800) : undefined,
    url: message.url,
    avatarUrl: message.author.displayAvatarURL({ size: 256 }),
    roleId: settings.postRoleId,
    pingAuthor: settings.postPingAuthor,
    pingEveryone: settings.postPingEveryone,
    pingHere: settings.postPingHere,
  });
}

```

## apps/bot/src/index.ts

```ts
import { Client, GatewayIntentBits, Partials } from "discord.js";
import { loadCommands } from "./commands";
import { config } from "./config";
import { registerEvents } from "./events";
import { prisma } from "./lib/db";
import { logger } from "./lib/logger";
import { registerCommands } from "./lib/registerCommands";
import { setBotOnline } from "./services/botStatus";

async function main(): Promise<void> {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildModeration,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.GuildPresences,
      GatewayIntentBits.GuildVoiceStates,
    ],
    partials: [
      Partials.Channel,
      Partials.Message,
      Partials.GuildMember,
      Partials.Reaction,
      Partials.User,
    ],
  });

  client.commands = loadCommands();
  registerEvents(client);

  await prisma.$connect();
  logger.info("bot", "Database connected");

  await setBotOnline(false);
  await registerCommands();

  await client.login(config.DISCORD_TOKEN);
}

main().catch((error) => {
  logger.error("bot", `Fatal error: ${(error as Error).message}`, error);
  process.exit(1);
});

```

## apps/bot/src/lib/db.ts

```ts
import { PrismaClient } from "@prisma/client";
import { logger } from "./logger";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: [{ emit: "event", level: "warn" }, { emit: "event", level: "error" }],
  });

prisma.$on("warn" as never, (event: { message: string }) => logger.warn("prisma", event.message));
prisma.$on("error" as never, (event: { message: string }) => logger.error("prisma", event.message));

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

```

## apps/bot/src/lib/embeds.ts

```ts
import {
  APIEmbed,
  APIEmbedField,
  EmbedBuilder,
  PermissionFlagsBits,
  Colors,
} from "discord.js";

export function baseEmbed(title?: string): EmbedBuilder {
  const embed = new EmbedBuilder().setTimestamp().setFooter({ text: "GuardBot" });
  if (title) embed.setTitle(title);
  return embed;
}

export function successEmbed(title: string, description?: string): EmbedBuilder {
  const embed = baseEmbed(title).setColor(Colors.Green);
  if (description) embed.setDescription(description);
  return embed;
}

export function errorEmbed(title: string, description?: string): EmbedBuilder {
  const embed = baseEmbed(title).setColor(Colors.Red);
  if (description) embed.setDescription(description);
  return embed;
}

export function warnEmbed(title: string, description?: string): EmbedBuilder {
  const embed = baseEmbed(title).setColor(Colors.Yellow);
  if (description) embed.setDescription(description);
  return embed;
}

export function infoEmbed(title: string, description?: string): EmbedBuilder {
  const embed = baseEmbed(title).setColor(Colors.Blue);
  if (description) embed.setDescription(description);
  return embed;
}

export function field(name: string, value: string, inline = true): APIEmbedField {
  return { name, value: value || "—", inline };
}

export function toApiEmbed(embed: EmbedBuilder): APIEmbed {
  return embed.toJSON();
}

/** Permission bitfield used for the "Add to server" button on the website. */
export const INVITE_PERMISSIONS =
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.SendMessagesInThreads |
  PermissionFlagsBits.EmbedLinks |
  PermissionFlagsBits.AttachFiles |
  PermissionFlagsBits.ReadMessageHistory |
  PermissionFlagsBits.ManageMessages |
  PermissionFlagsBits.ManageChannels |
  PermissionFlagsBits.ManageRoles |
  PermissionFlagsBits.KickMembers |
  PermissionFlagsBits.BanMembers |
  PermissionFlagsBits.ModerateMembers |
  PermissionFlagsBits.CreateInstantInvite |
  PermissionFlagsBits.MoveMembers |
  PermissionFlagsBits.MuteMembers |
  PermissionFlagsBits.DeafenMembers |
  PermissionFlagsBits.Connect |
  PermissionFlagsBits.UseExternalEmojis |
  PermissionFlagsBits.AddReactions;

```

## apps/bot/src/lib/logger.ts

```ts
import { formatLogTimestamp } from "@guardbot/shared";

const COLORS = {
  reset: "\x1b[0m",
  gray: "\x1b[90m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
} as const;

type Level = "debug" | "info" | "warn" | "error";

const LEVEL_COLOR: Record<Level, string> = {
  debug: COLORS.gray,
  info: COLORS.blue,
  warn: COLORS.yellow,
  error: COLORS.red,
};

function write(level: Level, scope: string, message: string, extra?: unknown): void {
  const line = `${COLORS.gray}${formatLogTimestamp()}${COLORS.reset} ${LEVEL_COLOR[level]}${level.toUpperCase().padEnd(5)}${COLORS.reset} ${COLORS.magenta}${scope}${COLORS.reset} ${message}`;
  if (extra !== undefined) {
    console.log(line, extra);
  } else {
    console.log(line);
  }
}

export const logger = {
  debug: (scope: string, message: string, extra?: unknown) => write("debug", scope, message, extra),
  info: (scope: string, message: string, extra?: unknown) => write("info", scope, message, extra),
  warn: (scope: string, message: string, extra?: unknown) => write("warn", scope, message, extra),
  error: (scope: string, message: string, extra?: unknown) => write("error", scope, message, extra),
};

```

## apps/bot/src/lib/owners.ts

```ts
import { Team, type Client, type User } from "discord.js";
import { logger } from "./logger";

/**
 * The people who may run destructive, global commands such as `/broadcast`.
 *
 * `BOT_OWNER_IDS` is authoritative when it is set (comma separated Discord
 * user ids). The Discord application/team owner is used as a fallback so the
 * command still works without extra configuration.
 */

const APPLICATION_OWNER_TTL_MS = 10 * 60 * 1000;

interface CachedOwners {
  ids: Set<string>;
  expiresAt: number;
}

let applicationOwners: CachedOwners | null = null;

export function configuredOwnerIds(): string[] {
  return (process.env.BOT_OWNER_IDS ?? "")
    .split(/[\s,]+/)
    .map((id) => id.trim())
    .filter((id) => /^\d{5,25}$/.test(id));
}

function collectOwnerId(owner: User | Team | null, into: Set<string>): void {
  if (!owner) return;

  if (owner instanceof Team) {
    for (const member of owner.members.values()) {
      if (member.user?.id) into.add(member.user.id);
    }
    if (owner.ownerId) into.add(owner.ownerId);
    return;
  }

  if ("id" in owner && owner.id) into.add(owner.id);
}

async function applicationOwnerIds(client: Client): Promise<Set<string>> {
  if (applicationOwners && applicationOwners.expiresAt > Date.now()) {
    return applicationOwners.ids;
  }

  const ids = new Set<string>();
  try {
    const application = client.application;
    if (application) {
      // `.owner` is populated on ready; refresh it in case the team changed.
      const fresh = await application.fetch().catch(() => application);
      collectOwnerId(fresh.owner ?? null, ids);
    }
  } catch (error) {
    logger.warn("owners", `Could not resolve the Discord application owner: ${(error as Error).message}`);
  }

  applicationOwners = { ids, expiresAt: Date.now() + APPLICATION_OWNER_TTL_MS };
  return ids;
}

export async function isBotOwner(client: Client, userId: string): Promise<boolean> {
  if (!userId) return false;
  if (configuredOwnerIds().includes(userId)) return true;

  const owners = await applicationOwnerIds(client);
  return owners.has(userId);
}

/**
 * The Discord user id that should be credited as the website's creator.
 * `BOT_OWNER_IDS` wins when it is set, otherwise the Discord application owner.
 */
export async function resolveCreatorId(client: Client): Promise<string | null> {
  const configured = configuredOwnerIds();
  if (configured.length > 0) return configured[0] ?? null;

  const owners = await applicationOwnerIds(client);
  return owners.values().next().value ?? null;
}

/** Test hooks. */
export function resetOwnerCache(): void {
  applicationOwners = null;
}

```

## apps/bot/src/lib/permissions.ts

```ts
import {
  PermissionFlagsBits,
  type GuildMember,
  type PermissionResolvable,
  type PermissionsBitField,
} from "discord.js";

export const MODERATION_PERMISSIONS: PermissionResolvable[] = [
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.ModerateMembers,
];

export function hasPermissions(member: GuildMember | null, permissions: PermissionResolvable[]): boolean {
  if (!member) return false;
  if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  return permissions.every((permission) => member.permissions.has(permission));
}

/** Turns a permission bitfield into readable names, e.g. "BanMembers". */
export function missingPermissions(
  member: GuildMember | null,
  permissions: PermissionResolvable[],
): string[] {
  if (!member) return ["member"];
  if (member.permissions.has(PermissionFlagsBits.Administrator)) return [];

  return permissions
    .filter((permission) => !member.permissions.has(permission))
    .map((permission) => permissionName(permission));
}

export function permissionName(permission: PermissionResolvable): string {
  if (typeof permission === "string") return permission;

  if (typeof permission === "bigint") {
    const entry = Object.entries(PermissionFlagsBits).find(([, value]) => value === permission);
    return entry ? entry[0] : permission.toString();
  }

  return String(permission);
}

export function formatPermissions(bitfield: PermissionsBitField): string {
  return bitfield
    .toArray()
    .map((permission) => permissionName(permission))
    .join(", ");
}

```

## apps/bot/src/lib/registerCommands.ts

```ts
import { PermissionFlagsBits, REST, Routes } from "discord.js";
import { commands } from "../commands";
import { config } from "../config";
import { logger } from "./logger";

function getCommandDefinitions() {
  return commands.map((command) => {
    const data = command.data.toJSON();
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new Error(`/${command.data.name} did not produce a valid command definition.`);
    }

    return {
      ...data,
      // Owner commands are hidden from regular members and must work in DMs.
      default_member_permissions:
        command.ownerOnly || command.adminOnly === false
          ? null
          : PermissionFlagsBits.Administrator.toString(),
      dm_permission: command.ownerOnly === true,
    };
  });
}

export async function registerCommands(): Promise<void> {
  const body = getCommandDefinitions();
  const rest = new REST({ version: "10" }).setToken(config.DISCORD_TOKEN);

  logger.info("deploy", `Registering ${body.length} global commands...`);
  await rest.put(Routes.applicationCommands(config.DISCORD_APPLICATION_ID), { body });
  logger.info("deploy", "Global commands registered.");
}

export async function registerGuildCommands(guildId: string): Promise<void> {
  const body = getCommandDefinitions();
  const rest = new REST({ version: "10" }).setToken(config.DISCORD_TOKEN);

  logger.info("deploy", `Registering ${body.length} commands in guild ${guildId}...`);
  await rest.put(Routes.applicationGuildCommands(config.DISCORD_APPLICATION_ID, guildId), { body });
  logger.info("deploy", `Commands registered in guild ${guildId}.`);
}

```

## apps/bot/src/lib/settings.ts

```ts
import { Prisma, type AutomodConfig, type GuildSettings } from "@prisma/client";
import { prisma } from "./db";

/** Reads a JSON array column, tolerating malformed values. */
export function parseJsonArray(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export async function ensureGuild(guildId: string, name: string, ownerId: string, icon?: string | null, memberCount = 0): Promise<void> {
  await prisma.guild.upsert({
    where: { id: guildId },
    update: { name, ownerId, icon: icon ?? null, memberCount },
    create: { id: guildId, name, ownerId, icon: icon ?? null, memberCount },
  });
}

export async function getGuildSettings(guildId: string): Promise<GuildSettings> {
  const existing = await prisma.guildSettings.findUnique({ where: { guildId } });
  if (existing) return existing;

  try {
    return await prisma.guildSettings.create({ data: { guildId } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const createdByConcurrentRequest = await prisma.guildSettings.findUnique({ where: { guildId } });
      if (createdByConcurrentRequest) return createdByConcurrentRequest;
    }
    throw error;
  }
}

export async function getAutomodConfig(guildId: string): Promise<AutomodConfig> {
  const existing = await prisma.automodConfig.findUnique({ where: { guildId } });
  if (existing) return existing;

  try {
    return await prisma.automodConfig.create({ data: { guildId } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const createdByConcurrentRequest = await prisma.automodConfig.findUnique({ where: { guildId } });
      if (createdByConcurrentRequest) return createdByConcurrentRequest;
    }
    throw error;
  }
}

/** Small in-memory cache so hot paths do not hit the database every message. */
const settingsCache = new Map<string, { settings: GuildSettings; automod: AutomodConfig; expires: number }>();
const CACHE_TTL = 5_000;

export async function getCachedConfig(guildId: string) {
  const cached = settingsCache.get(guildId);
  if (cached && cached.expires > Date.now()) {
    return cached;
  }

  const [settings, automod] = await Promise.all([getGuildSettings(guildId), getAutomodConfig(guildId)]);
  const entry = { settings, automod, expires: Date.now() + CACHE_TTL };
  settingsCache.set(guildId, entry);
  return entry;
}

export function invalidateConfigCache(guildId: string): void {
  settingsCache.delete(guildId);
}

```

## apps/bot/src/services/afk.ts

```ts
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

```

## apps/bot/src/services/automod.ts

```ts
import type { Message } from "discord.js";
import { AUTOMOD_ACTIONS, type AutomodAction, type AutomodViolationKind } from "@guardbot/shared";
import { getCachedConfig, parseJsonArray } from "../lib/settings";

export interface AutomodViolation {
  kind: AutomodViolationKind;
  action: AutomodAction;
  reason: string;
  matched?: string;
}

const INVITE_PATTERN = /(?:discord(?:app)?\.com\/invite|discord\.gg|discord\.me|discordapp\.com\/invite|dsc\.gg)\/([\w-]{2,})/gi;
const LINK_PATTERN = /https?:\/\/[^\s<>"']+/gi;

/** Rolling message counter used for spam detection (per guild + member). */
const spamTracker = new Map<string, number[]>();

function resetTracker() {
  if (spamTracker.size > 5000) spamTracker.clear();
}

export function isAllowedDomain(url: string, allowedDomains: string[]): boolean {
  if (allowedDomains.length === 0) return false;
  return allowedDomains.some((domain) => {
    const normalized = domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!normalized) return false;
    try {
      const hostname = new URL(url).hostname.toLowerCase();
      return hostname === normalized || hostname.endsWith(`.${normalized}`);
    } catch {
      return false;
    }
  });
}

export async function checkMessage(message: Message): Promise<AutomodViolation | null> {
  if (message.author.bot || message.system || !message.guild) return null;

  const guildId = message.guild.id;
  const { automod } = await getCachedConfig(guildId);

  if (!automod.enabled) return null;

  const ignoreChannels = parseJsonArray(automod.ignoreChannels);
  if (ignoreChannels.includes(message.channelId)) return null;

  const ignoreRoles = parseJsonArray(automod.ignoreRoles);
  const memberRoleIds = message.member?.roles.cache.map((role) => role.id) ?? [];
  if (memberRoleIds.some((roleId) => ignoreRoles.includes(roleId))) return null;

  const content = message.content ?? "";

  if (automod.blockInvites) {
    INVITE_PATTERN.lastIndex = 0;
    const match = INVITE_PATTERN.exec(content);
    if (match) {
      return {
        kind: "INVITE",
        action: automod.actionLink as AutomodAction,
        reason: "Discord invite link detected",
        matched: match[0],
      };
    }
  }

  if (automod.blockExternalLinks) {
    const allowedDomains = parseJsonArray(automod.allowedDomains);
    LINK_PATTERN.lastIndex = 0;
    const links = content.match(LINK_PATTERN) ?? [];
    for (const link of links) {
      if (isAllowedDomain(link, allowedDomains)) continue;
      return {
        kind: "LINK",
        action: automod.actionLink as AutomodAction,
        reason: "External link blocked",
        matched: link,
      };
    }
  }

  const bannedWords = parseJsonArray(automod.bannedWords);
  const lowerContent = content.toLowerCase();
  for (const word of bannedWords) {
    const needle = word.trim().toLowerCase();
    if (!needle) continue;
    if (lowerContent.includes(needle)) {
      return {
        kind: "WORD",
        action: automod.actionWord as AutomodAction,
        reason: "Banned word used",
        matched: word,
      };
    }
  }

  if (automod.blockCaps) {
    const letters = content.replace(/[^a-zA-Z]/g, "");
    if (letters.length >= 20) {
      const upperRatio = ((letters.match(/[A-Z]/g) ?? []).length / letters.length) * 100;
      if (upperRatio > automod.maxCapsPercent) {
        return {
          kind: "CAPS",
          action: automod.actionCaps as AutomodAction,
          reason: `Too many capital letters (${Math.round(upperRatio)}%)`,
        };
      }
    }
  }

  const now = Date.now();
  const key = `${guildId}:${message.author.id}`;
  const windowMs = Math.max(1, automod.spamWindowSeconds) * 1000;
  const timestamps = (spamTracker.get(key) ?? []).filter((time) => now - time < windowMs);
  timestamps.push(now);
  spamTracker.set(key, timestamps);
  resetTracker();

  if (timestamps.length > automod.spamMaxMessages) {
    return {
      kind: "SPAM",
      action: automod.actionSpam as AutomodAction,
      reason: `Spam detected (${timestamps.length} messages in ${automod.spamWindowSeconds}s)`,
    };
  }

  return null;
}

export function isKnownAction(action: string): action is AutomodAction {
  return (AUTOMOD_ACTIONS as readonly string[]).includes(action);
}

```

## apps/bot/src/services/botStatus.ts

```ts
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

```

## apps/bot/src/services/live.ts

```ts
import {
  ActivityType,
  type Activity,
  type Guild,
  type GuildMember,
} from "discord.js";
import { applyTemplate } from "@guardbot/shared";
import { baseEmbed, errorEmbed } from "../lib/embeds";
import { logger } from "../lib/logger";
import { getGuildSettings } from "../lib/settings";

interface LiveStreamAccountProfile {
  platform: string;
  username: string;
}

function getLiveStreamPlatform(activity: Activity): "Kick" | "TikTok" | null {
  if (activity.type !== ActivityType.Streaming || !activity.url) return null;

  try {
    const hostname = new URL(activity.url).hostname.toLowerCase();
    if (hostname === "kick.com" || hostname.endsWith(".kick.com")) return "Kick";
    if (hostname === "tiktok.com" || hostname.endsWith(".tiktok.com")) return "TikTok";
    return null;
  } catch {
    return null;
  }
}

function getLiveStreamUsername(activity: Activity, platform: "Kick" | "TikTok"): string | null {
  if (!activity.url) return null;
  try {
    const pathname = new URL(activity.url).pathname;
    const match = platform === "TikTok" ? pathname.match(/^\/@([^/]+)/) : pathname.match(/^\/([^/]+)/);
    return match?.[1]?.replace(/^@/, "").toLowerCase() ?? null;
  } catch {
    return null;
  }
}

function matchesConfiguredAccount(activity: Activity, accounts: readonly LiveStreamAccountProfile[]): boolean {
  const platform = getLiveStreamPlatform(activity);
  if (!platform) return false;

  const username = getLiveStreamUsername(activity, platform);
  if (!username) return false;

  return accounts.some(
    (account) =>
      account.platform === platform &&
      account.username.replace(/^@+/, "").toLowerCase() === username,
  );
}

export function findLiveActivity(
  activities: readonly Activity[],
  accounts: readonly LiveStreamAccountProfile[],
): Activity | undefined {
  return activities.find((activity) => matchesConfiguredAccount(activity, accounts));
}

export function activityUrl(activity: Activity): string | null {
  const url = activity.url ?? null;
  if (!url) return null;
  return url.startsWith("http") ? url : null;
}

export async function announceLive(guild: Guild, member: GuildMember, activity: Activity): Promise<boolean> {
  const settings = await getGuildSettings(guild.id);
  if (!settings.liveEnabled || !settings.liveChannelId) return false;

  const channel = guild.channels.cache.get(settings.liveChannelId);
  if (!channel || !channel.isTextBased()) return false;

  const url = activityUrl(activity);
  const embed = baseEmbed(`${member.user.username} is now live!`)
    .setColor(0xef4444)
    .setDescription(
      applyTemplate("**{user}** just went live on **{server}**.", {
        user: `<@${member.id}>`,
        server: guild.name,
      }),
    )
    .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
    .setTimestamp();

  if (activity.name) embed.addFields({ name: "Platform", value: String(activity.name), inline: true });
  if (activity.details) embed.addFields({ name: "Title", value: String(activity.details), inline: false });
  if (activity.state) embed.addFields({ name: "Status", value: String(activity.state), inline: true });
  if (url && settings.liveIncludeUrl) embed.setURL(url);

  const broadcastMentions = [
    settings.livePingEveryone ? "@everyone" : "",
    settings.livePingHere ? "@here" : "",
  ].filter(Boolean);

  try {
    await channel.send({
      content: [
        settings.liveRoleId ? `<@&${settings.liveRoleId}>` : "",
        ...broadcastMentions,
      ].filter(Boolean).join(" ") || undefined,
      embeds: [embed],
      allowedMentions: {
        parse: broadcastMentions.length > 0 ? ["everyone"] : [],
        roles: settings.liveRoleId ? [settings.liveRoleId] : [],
        users: [],
      },
    });
    return true;
  } catch (error) {
    logger.warn("live", `Could not send the live announcement: ${(error as Error).message}`);
    return false;
  }
}

export async function announceLiveEnded(guild: Guild, member: GuildMember, activity: Activity | undefined): Promise<boolean> {
  const settings = await getGuildSettings(guild.id);
  if (!settings.liveEnabled || !settings.liveChannelId || !settings.liveAnnounceEnd) return false;

  const channel = guild.channels.cache.get(settings.liveChannelId);
  if (!channel || !channel.isTextBased()) return false;

  const embed = baseEmbed(`${member.user.username} is no longer live`)
    .setColor(0x64748b)
    .setDescription(`**${member.user.tag}** ended their stream.`)
    .setThumbnail(member.user.displayAvatarURL({ size: 256 }));

  if (activity?.name) embed.addFields({ name: "Platform", value: String(activity.name), inline: true });

  try {
    await channel.send({ embeds: [embed] });
    return true;
  } catch (error) {
    logger.warn("live", `Could not send the stream-ended announcement: ${(error as Error).message}`);
    return false;
  }
}

export async function announcePost(guild: Guild, options: {
  title: string;
  authorId: string;
  authorTag: string;
  content?: string;
  url: string;
  avatarUrl?: string;
  roleId?: string | null;
  pingAuthor?: boolean;
  pingEveryone?: boolean;
  pingHere?: boolean;
}): Promise<boolean> {
  const settings = await getGuildSettings(guild.id);
  if (!settings.postEnabled || !settings.postChannelId) return false;

  const channel = guild.channels.cache.get(settings.postChannelId);
  if (!channel || !channel.isTextBased()) return false;

  const embed = baseEmbed(options.title)
    .setColor(0x8b5cf6)
    .setTimestamp()
    .setURL(options.url);

  if (options.avatarUrl) embed.setThumbnail(options.avatarUrl);
  embed.addFields({ name: "Author", value: options.authorTag, inline: true });
  if (options.content) embed.setDescription(options.content);

  const broadcastMentions = [
    options.pingEveryone ? "@everyone" : "",
    options.pingHere ? "@here" : "",
  ].filter(Boolean);
  const mentions = [
    options.roleId ? `<@&${options.roleId}>` : "",
    ...broadcastMentions,
    options.pingAuthor ? `<@${options.authorId}>` : "",
  ]
    .filter(Boolean)
    .join(" ");

  try {
    await channel.send({
      content: mentions || undefined,
      embeds: [embed],
      allowedMentions: {
        parse: broadcastMentions.length > 0 ? ["everyone"] : [],
        roles: options.roleId ? [options.roleId] : [],
        users: options.pingAuthor ? [options.authorId] : [],
      },
    });
    return true;
  } catch (error) {
    logger.warn("posts", `Could not send the post announcement: ${(error as Error).message}`);
    return false;
  }
}

export { errorEmbed };

```

## apps/bot/src/services/moderation.ts

```ts
import { EmbedBuilder, type Client, type Guild } from "discord.js";
import { CASE_COLORS, CASE_LABELS, type CaseType } from "@guardbot/shared";
import { prisma } from "../lib/db";
import { baseEmbed, field } from "../lib/embeds";
import { logger } from "../lib/logger";
import { getGuildSettings } from "../lib/settings";

export interface CaseInput {
  guild: Guild;
  type: CaseType;
  targetId?: string | null;
  targetTag?: string | null;
  moderatorId: string;
  reason: string;
  durationMs?: number | null;
  meta?: Record<string, unknown> | null;
}

/** Sends a DM to a member, ignoring closed DMs. Returns true when delivered. */
export async function tryDirectMessage(client: Client, userId: string, embed: EmbedBuilder): Promise<boolean> {
  try {
    const user = await client.users.fetch(userId);
    await user.send({ embeds: [embed] });
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates a moderation case in the database and mirrors it to the mod-log channel.
 */
export async function recordCase(input: CaseInput): Promise<number> {
  const { guild } = input;
  const settings = await getGuildSettings(guild.id);

  const caseNumber = (await prisma.case.count({ where: { guildId: guild.id } })) + 1;

  await prisma.case.create({
    data: {
      caseNumber,
      guildId: guild.id,
      type: input.type,
      targetId: input.targetId ?? guild.id,
      targetTag: input.targetTag ?? null,
      moderatorId: input.moderatorId,
      reason: input.reason || "No reason provided",
      durationMs: input.durationMs ?? null,
      meta: input.meta ? JSON.stringify(input.meta) : null,
    },
  });

  await prisma.logEntry.create({
    data: {
      guildId: guild.id,
      type: input.type,
      message: `${CASE_LABELS[input.type]} - ${input.targetTag ?? "server"} - ${input.reason || "No reason provided"}`,
    },
  });

  const embed = buildCaseEmbed(caseNumber, input);

  if (settings.modLogChannelId) {
    const channel = guild.channels.cache.get(settings.modLogChannelId);
    if (channel && channel.isTextBased()) {
      try {
        await channel.send({ embeds: [embed] });
      } catch (error) {
        logger.warn("moderation", `Could not write to the mod-log channel: ${(error as Error).message}`);
      }
    }
  }

  return caseNumber;
}

export function buildCaseEmbed(caseNumber: number, input: CaseInput): EmbedBuilder {
  const embed = baseEmbed(`Case #${caseNumber} • ${CASE_LABELS[input.type]}`)
    .setColor(CASE_COLORS[input.type] ?? 0x5865f2)
    .addFields(
      field("Target", input.targetTag ? `${input.targetTag} (\`${input.targetId}\`)` : "—", false),
      field("Moderator", `<@${input.moderatorId}>`, false),
      field("Reason", input.reason || "No reason provided", false),
    );

  if (input.durationMs) {
    embed.addFields(field("Duration", formatMs(input.durationMs)));
  }

  return embed;
}

export function formatMs(ms: number): string {
  const minutes = Math.floor(ms / 60000);
  const hours = Math.floor(ms / 3600000);
  const days = Math.floor(ms / 86400000);
  if (days > 0) return `${days}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}

/** Adds a warning and returns the total amount of active warnings for that user. */
export async function addWarning(guildId: string, userId: string, moderatorId: string, reason: string): Promise<number> {
  await prisma.warning.create({ data: { guildId, userId, reason, moderatorId } });
  return prisma.warning.count({ where: { guildId, userId } });
}

```

## apps/bot/src/services/music.ts

```ts
import {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  VoiceConnectionStatus,
  StreamType,
  createAudioPlayer,
  createAudioResource,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  type AudioPlayer,
  type VoiceConnection,
} from "@discordjs/voice";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, type Guild, type VoiceBasedChannel } from "discord.js";
import play from "play-dl";
import ffmpegPath from "ffmpeg-static";
import { Ytdl } from "@distube/ytdl-core";
import { logger } from "../lib/logger";

export interface Track {
  title: string;
  url: string;
  duration: string;
  requestedBy: string;
  source: string;
}

interface GuildQueue {
  tracks: Track[];
  history: Track[];
  player: AudioPlayer;
  connection: VoiceConnection;
  channelId: string;
  playing: boolean;
  nowPlaying: Track | null;
  suppressHistoryOnce: boolean;
  manualStop: boolean;
  autoplay: boolean;
  recentAutoplay: string[];
  startedAt: number | null;
}

const queues = new Map<string, GuildQueue>();

// Ensure ffmpeg-static is discoverable by prism-media/@discordjs/voice when possible.
const ffmpeg = typeof ffmpegPath === "string" ? ffmpegPath : null;
if (ffmpeg && !process.env.FFMPEG_PATH) {
  process.env.FFMPEG_PATH = ffmpeg;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "live";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function getQueue(guildId: string): GuildQueue | undefined {
  return queues.get(guildId);
}

async function resolveSpotifyToSearch(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, {
      headers: { "user-agent": "Mozilla/5.0 (compatible; GuardBot/1.0)" },
    });
    if (!r.ok) return null;
    const html = await r.text();

    const pick = (prop: string): string | null => {
      const m =
        html.match(new RegExp(`property=["']${prop}["']\\s+content=["']([^"']+)["']`, "i")) ||
        html.match(new RegExp(`content=["']([^"']+)["']\\s+property=["']${prop}["']`, "i"));
      return m?.[1]?.trim() ?? null;
    };

    const ogTitle = pick("og:title");
    const ogDesc = pick("og:description"); // e.g. "Rick Astley · Whenever You Need Somebody · Song · 1987"
    const artist = ogDesc?.split("·")[0]?.trim();

    if (ogTitle && artist && !/spotify/i.test(artist)) return `${ogTitle} ${artist}`;
    if (ogTitle) return ogTitle;

    // Fallback: <title>Song - song and lyrics by Artist | Spotify</title>
    const titleMatch = html.match(/<title>([^<]+)<\/title>/i)?.[1]?.trim();
    if (titleMatch) {
      const by = titleMatch.match(/^(.+?)\s*-\s*(?:song|single|album)?\s*(?:and lyrics\s*)?by\s+(.+?)\s*\|\s*Spotify/i);
      if (by) return `${by[1]} ${by[2]}`.trim();
      return titleMatch.replace(/\s*[|·-]\s*Spotify$/i, "").trim();
    }
    return null;
  } catch {
    return null;
  }
}

export async function resolveTrack(query: string, requestedBy: string): Promise<Track> {
  const trimmed = query.trim();

  // Direct URL
  if (/^https?:\/\//i.test(trimmed)) {
    const type = await play.validate(trimmed);
    if (type === "yt_video") {
      const info = await play.video_info(trimmed);
      const d = info.video_details;
      return {
        title: d.title ?? "Unknown title",
        url: d.url,
        duration: formatDuration(d.durationInSec ?? 0),
        requestedBy,
        source: "YouTube",
      };
    }
    if (type === "yt_playlist") {
      // Play the first video of a playlist for simplicity.
      const pl = await play.playlist_info(trimmed, { incomplete: true });
      const videos = await pl.all_videos();
      const first = videos[0];
      if (!first) throw new Error("That playlist has no playable videos.");
      return {
        title: first.title ?? "Unknown title",
        url: first.url,
        duration: formatDuration(first.durationInSec ?? 0),
        requestedBy,
        source: "YouTube playlist",
      };
    }
    if (type === "sp_track" || type === "sp_album" || type === "sp_playlist") {
      // Resolve Spotify link to a YouTube search (no Spotify API key needed).
      const searchTerm = await resolveSpotifyToSearch(trimmed);
      if (searchTerm) {
        return resolveTrack(searchTerm, requestedBy);
      }
      throw new Error("Could not resolve that Spotify link. Try a YouTube link or a song name instead.");
    }
    if (type === "so_track") {
      const info = await play.soundcloud(trimmed);
      return {
        title: info.name ?? "Unknown title",
        url: info.url,
        duration: formatDuration((info.durationInMs ?? 0) / 1000),
        requestedBy,
        source: "SoundCloud",
      };
    }
    // Fallback: try as a YouTube link, otherwise treat as a direct audio URL.
    try {
      const info = await play.video_info(trimmed);
      const d = info.video_details;
      return {
        title: d.title ?? "Unknown title",
        url: d.url,
        duration: formatDuration(d.durationInSec ?? 0),
        requestedBy,
        source: "YouTube",
      };
    } catch {
      // Direct file/stream URL fallback (mp3, wav, ogg, etc.)
      const name = trimmed.split("/").pop()?.split("?")[0] || "Direct audio";
      return {
        title: decodeURIComponent(name),
        url: trimmed,
        duration: "unknown",
        requestedBy,
        source: "Direct link",
      };
    }
  }

  // Search term -> YouTube search
  const results = await play.search(trimmed, { limit: 1, source: { youtube: "video" } });
  const first = results[0];
  if (!first) throw new Error(`No results found for "${trimmed}".`);
  return {
    title: first.title ?? "Unknown title",
    url: first.url,
    duration: formatDuration(first.durationInSec ?? 0),
    requestedBy,
    source: "YouTube",
  };
}

function guessArtistFromTitle(title: string): string {
  const cleaned = title
    .replace(/\(official.*?\)/ig, "")
    .replace(/\[official.*?\]/ig, "")
    .replace(/\(lyrics?.*?\)/ig, "")
    .replace(/\[lyrics?.*?\]/ig, "")
    .replace(/\(audio.*?\)/ig, "")
    .replace(/\(music video.*?\)/ig, "")
    .replace(/\|.*$/g, "")
    .replace(/ft\..*$/ig, "")
    .replace(/feat\..*$/ig, "")
    .trim();
  const parts = cleaned.split(/\s[-–—:]\s/);
  if (parts.length >= 2 && parts[0].trim().length >= 2) return parts[0].trim();
  return cleaned.slice(0, 60).trim();
}

async function getRecommendation(track: Track): Promise<Track | null> {
  try {
    let category = "";
    let keywords: string[] = [];
    const isYouTube = /youtube|youtu\.be/i.test(track.url) || track.source.toLowerCase().includes("youtube");

    if (isYouTube) {
      try {
        const ytdl = new Ytdl();
        const info: any = await ytdl.getInfo(track.url);
        const vd = info?.videoDetails ?? {};
        category = String(vd.category ?? vd.categoryName ?? "").trim();
        keywords = Array.isArray(vd.keywords) ? vd.keywords.map((k: unknown) => String(k)).filter(Boolean) : [];
      } catch {
        // ignore metadata failure
      }
    }

    const artist = guessArtistFromTitle(track.title);
    const genreHint = category && !/^music$/i.test(category) ? category : "music";
    const keywordHint = keywords.find((k) => k.length > 2 && k.length < 30 && !/official|video|lyrics|audio|hd|4k/i.test(k)) ?? "";

    // Build a query biased toward same artist/genre vibe.
    const queries = [
      artist ? `${artist} ${genreHint} songs` : "",
      keywordHint && artist ? `${artist} ${keywordHint}` : "",
      artist ? `${artist} similar songs` : "",
      `${track.title} ${genreHint}`,
    ].filter((q, i, arr) => q && arr.indexOf(q) === i);

    for (const q of queries) {
      const results = await play.search(q, { limit: 8, source: { youtube: "video" } });
      const pick = results.find((r) => {
        const url = r.url ?? "";
        const title = (r.title ?? "").toLowerCase();
        if (!url) return false;
        if (url === track.url) return false;
        if (title === track.title.toLowerCase()) return false;
        return true;
      });
      if (pick?.url) {
        return {
          title: pick.title ?? "Unknown title",
          url: pick.url,
          duration: formatDuration(pick.durationInSec ?? 0),
          requestedBy: "Autoplay",
          source: "YouTube",
        };
      }
    }
    return null;
  } catch (error) {
    logger.warn("music", `Could not get recommendation for ${track.title}: ${(error as Error).message}`);
    return null;
  }
}

async function playNext(guildId: string, autoplayDepth = 0): Promise<void> {
  const queue = queues.get(guildId);
  if (!queue) return;

  // Finished/current track goes to history (unless we're doing a "previous" jump).
  if (queue.nowPlaying) {
    if (queue.suppressHistoryOnce) {
      queue.suppressHistoryOnce = false;
    } else {
      queue.history.push(queue.nowPlaying);
      // cap history
      if (queue.history.length > 50) queue.history.shift();
    }
  }

  let next = queue.tracks.shift();

  // Autoplay: when queue is empty, pick a related track based on the last played song.
  if (!next && queue.autoplay && autoplayDepth < 2) {
    const last = queue.history[queue.history.length - 1] ?? null;
    if (last) {
      const rec = await getRecommendation(last);
      if (rec) {
        const recent = new Set(queue.recentAutoplay.slice(-20));
        if (!recent.has(rec.url) && rec.url !== last.url) {
          queue.recentAutoplay.push(rec.url);
          if (queue.recentAutoplay.length > 30) queue.recentAutoplay.shift();
          next = rec;
          logger.info("music", `Autoplay queued: ${rec.title} (based on ${last.title})`);
        } else {
          // try once more by artist-only search
          const artist = guessArtistFromTitle(last.title);
          if (artist) {
            const results = await play.search(`${artist} songs mix`, { limit: 10, source: { youtube: "video" } }).catch(() => [] as any[]);
            const pick = results.find((r: any) => r.url && !recent.has(r.url) && r.url !== last.url);
            if (pick?.url) {
              next = {
                title: pick.title ?? "Unknown title",
                url: pick.url,
                duration: formatDuration(pick.durationInSec ?? 0),
                requestedBy: "Autoplay",
                source: "YouTube",
              };
              queue.recentAutoplay.push(next.url);
              if (queue.recentAutoplay.length > 30) queue.recentAutoplay.shift();
              logger.info("music", `Autoplay queued (fallback): ${next.title} (based on ${last.title})`);
            }
          }
        }
      }
    }
  }

  if (!next) {
    queue.nowPlaying = null;
    queue.playing = false;
    // leave after idle a bit later
    setTimeout(() => {
      const q = queues.get(guildId);
      if (q && !q.playing && q.tracks.length === 0) {
        try {
          q.connection.destroy();
        } catch {
          // ignore
        }
        queues.delete(guildId);
      }
    }, 60_000).unref?.();
    return;
  }

  try {
    await startTrack(queue, next);
  } catch (error) {
    logger.warn("music", `Failed to play ${next.url}: ${(error as Error).message}`);
    queue.nowPlaying = null;
    queue.playing = false;
    // Try the next track in queue; if none, stop.
    if (queue.tracks.length > 0) {
      await playNext(guildId, 0);
    } else if (queue.autoplay && autoplayDepth < 2) {
      // try another autoplay pick, but limit retries to avoid loops
      await playNext(guildId, autoplayDepth + 1);
    }
  }
}

async function playNextOrThrow(guildId: string): Promise<Track> {
  const queue = queues.get(guildId);
  if (!queue) throw new Error("Music queue not found.");
  const next = queue.tracks.shift();
  if (!next) throw new Error("No track to play.");
  try {
    await startTrack(queue, next);
    return next;
  } catch (error) {
    queue.nowPlaying = null;
    queue.playing = false;
    // clean up failed first track; try next if available
    if (queue.tracks.length > 0) {
      return playNextOrThrow(guildId);
    }
    // nothing left - disconnect
    try {
      queue.connection.destroy();
    } catch {
      // ignore
    }
    queues.delete(guildId);
    throw error;
  }
}

function chooseFormat(formats: any[]): any | undefined {
  const list = Array.isArray(formats) ? formats : [];
  const hasUrl = (f: any) => typeof f?.url === "string" && f.url.length > 0;
  // Prefer audio-only formats (smaller, more reliable for voice).
  const audioOnly = list.filter(
    (f) => hasUrl(f) && (f?.audioBitrate || f?.hasAudio === true || /audio/i.test(String(f?.mimeType ?? ""))) && !f?.qualityLabel && f?.hasVideo !== true,
  );
  const webmOpus = audioOnly.find((f) => /webm|opus/i.test(String(f?.mimeType ?? "")));
  if (webmOpus) return webmOpus;
  if (audioOnly.length > 0) {
    return audioOnly.sort((a, b) => (Number(b.audioBitrate) || 0) - (Number(a.audioBitrate) || 0))[0];
  }
  // Fallback: any format with a usable URL that contains audio.
  const withAudio = list.filter(
    (f) => hasUrl(f) && (f?.audioBitrate || f?.hasAudio || /audio|mp4a|opus/i.test(String(f?.mimeType ?? ""))),
  );
  if (withAudio.length > 0) {
    return withAudio.sort((a, b) => (Number(b.audioBitrate) || 0) - (Number(a.audioBitrate) || 0))[0];
  }
  // Last resort: any format with a URL.
  return list.find(hasUrl);
}

async function getYouTubeResource(url: string): Promise<ReturnType<typeof createAudioResource>> {
  // 1) Try play-dl (fast path)
  try {
    const info: any = await play.video_info(url);
    let infoAny: any = info;
    try {
      if (typeof (play as any).decipher_info === "function") {
        infoAny = await (play as any).decipher_info(info);
      }
    } catch {
      infoAny = info;
    }
    const formats = Array.isArray(infoAny?.format) ? infoAny.format : Array.isArray(info?.format) ? info.format : [];
    const fmt = chooseFormat(formats);
    if (fmt?.url) {
      return createAudioResource(fmt.url, { inputType: StreamType.Arbitrary });
    }
    logger.warn("music", `play-dl gave no playable URL for ${url} (formats=${formats.length})`);
  } catch (err) {
    logger.warn("music", `play-dl failed for ${url}: ${(err as Error).message}`);
  }

  // 2) Fallback: @distube/ytdl-core (handles more videos)
  try {
    const ytdl = new Ytdl();
    const info: any = await ytdl.getInfo(url);
    const formats = Array.isArray(info?.formats) ? info.formats : [];
    const fmt = chooseFormat(formats);
    if (fmt?.url) {
      logger.info("music", `Using ytdl-core fallback for ${url}`);
      return createAudioResource(fmt.url, { inputType: StreamType.Arbitrary });
    }
    logger.warn("music", `ytdl-core gave no playable URL for ${url} (formats=${formats.length})`);
  } catch (err) {
    logger.warn("music", `ytdl-core failed for ${url}: ${(err as Error).message}`);
  }

  throw new Error("No playable audio format found for this video. Try a different link or search term.");
}

async function startTrack(queue: GuildQueue, track: Track): Promise<void> {
  let resource;
  if (track.source === "Direct link") {
    resource = createAudioResource(track.url);
  } else if (track.source === "SoundCloud") {
    const so = await play.soundcloud(track.url);
    const stream = await (so as any).stream();
    resource = createAudioResource(stream, { inputType: StreamType.Arbitrary });
  } else {
    // YouTube / resolved Spotify->YouTube / playlist item.
    resource = await getYouTubeResource(track.url);
  }

  queue.nowPlaying = track;
  queue.playing = true;
  queue.startedAt = Date.now();
  queue.player.play(resource);

  try {
    await entersState(queue.player, AudioPlayerStatus.Playing, 10_000);
    logger.info("music", `Now playing: ${track.title} (${track.source})`);
  } catch (error) {
    logger.warn("music", `Player did not reach Playing state for ${track.title}: ${(error as Error).message}`);
    throw new Error("Audio failed to start. The link may be unsupported or blocked.");
  }
}

export async function enqueue(
  guild: Guild,
  voiceChannel: VoiceBasedChannel,
  track: Track,
): Promise<{ position: number; nowPlaying: boolean; track: Track }> {
  let queue = queues.get(guild.id);

  if (!queue || queue.connection.state.status === VoiceConnectionStatus.Destroyed) {
    const connection = joinVoiceChannel({
      channelId: voiceChannel.id,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      // Self-deaf is not required for playback; keep false to avoid confusion.
      selfDeaf: false,
      selfMute: false,
    });

    const player = createAudioPlayer({
      behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
    });

    queue = {
      tracks: [],
      history: [],
      player,
      connection,
      channelId: voiceChannel.id,
      playing: false,
      nowPlaying: null,
      suppressHistoryOnce: false,
      manualStop: false,
      autoplay: true,
      recentAutoplay: [],
      startedAt: null,
    };
    queues.set(guild.id, queue);

    connection.subscribe(player);

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
      } catch {
        try {
          connection.destroy();
        } catch {
          // ignore
        }
        queues.delete(guild.id);
      }
    });

    player.on(AudioPlayerStatus.Idle, () => {
      const q = queues.get(guild.id);
      if (q?.manualStop) {
        q.manualStop = false;
        return;
      }
      void playNext(guild.id);
    });

    player.on("error", (error) => {
      logger.warn("music", `Player error: ${error.message}`);
      const q = queues.get(guild.id);
      if (q?.manualStop) return;
      void playNext(guild.id);
    });

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    } catch {
      try {
        connection.destroy();
      } catch {
        // ignore
      }
      queues.delete(guild.id);
      throw new Error("Could not connect to the voice channel.");
    }
  }

  // If connected to a different channel, move.
  if (queue.channelId !== voiceChannel.id) {
    queue.connection.rejoin({ channelId: voiceChannel.id, selfDeaf: false, selfMute: false });
    queue.channelId = voiceChannel.id;
  }

  const q = queue;
  if (!q.playing && !q.nowPlaying) {
    q.tracks.push(track);
    const started = await playNextOrThrow(guild.id);
    return { position: 0, nowPlaying: true, track: started };
  }

  q.tracks.push(track);
  return { position: q.tracks.length, nowPlaying: false, track };
}

export function stop(guildId: string): boolean {
  const existing = getVoiceConnection(guildId);
  const queue = queues.get(guildId);
  if (!queue && !existing) return false;
  if (queue) {
    queue.manualStop = true;
    queue.tracks = [];
    queue.nowPlaying = null;
    queue.playing = false;
    try {
      queue.player.stop(true);
    } catch {
      // ignore
    }
    try {
      queue.connection.destroy();
    } catch {
      // ignore
    }
    queues.delete(guildId);
  } else if (existing) {
    try {
      existing.destroy();
    } catch {
      // ignore
    }
  }
  return true;
}

export function skip(guildId: string): Track | null {
  const queue = queues.get(guildId);
  if (!queue || !queue.nowPlaying) return null;
  const skipped = queue.nowPlaying;
  // normal idle handler will advance to next and push skipped to history
  queue.player.stop(true);
  return skipped;
}

export async function previous(guildId: string): Promise<Track | null> {
  const queue = queues.get(guildId);
  if (!queue) return null;
  const prev = queue.history.pop();
  if (!prev) return null;

  // Put current track back at front of queue so "previous" can be followed by "next" naturally.
  if (queue.nowPlaying) {
    queue.tracks.unshift(queue.nowPlaying);
  }

  // Prevent idle handler from advancing the queue when we stop.
  queue.manualStop = true;
  queue.suppressHistoryOnce = true;
  try {
    queue.player.stop(true);
  } catch {
    // ignore
  }
  // Give the idle event a tick to be ignored, then clear the manual stop flag.
  await new Promise((resolve) => setTimeout(resolve, 0));
  queue.manualStop = false;
  queue.suppressHistoryOnce = false;

  try {
    await startTrack(queue, prev);
    return prev;
  } catch (error) {
    logger.warn("music", `Failed to play previous track ${prev.url}: ${(error as Error).message}`);
    queue.nowPlaying = null;
    queue.playing = false;
    return null;
  }
}

export function getQueueInfo(guildId: string): { nowPlaying: Track | null; queue: Track[]; history: Track[] } {
  const q = queues.get(guildId);
  return { nowPlaying: q?.nowPlaying ?? null, queue: q?.tracks ?? [], history: q?.history ?? [] };
}

export function pause(guildId: string): boolean {
  const queue = queues.get(guildId);
  if (!queue || !queue.playing) return false;
  return queue.player.pause(true);
}

export function resume(guildId: string): boolean {
  const queue = queues.get(guildId);
  if (!queue) return false;
  return queue.player.unpause();
}

export function getNowPlaying(guildId: string): { nowPlaying: Track | null; queue: Track[] } {
  const q = queues.get(guildId);
  return { nowPlaying: q?.nowPlaying ?? null, queue: q?.tracks ?? [] };
}

export function isPaused(guildId: string): boolean {
  const q = queues.get(guildId);
  return q?.player.state.status === AudioPlayerStatus.Paused;
}

export function togglePause(guildId: string): "paused" | "resumed" | "nothing" {
  const q = queues.get(guildId);
  if (!q || !q.nowPlaying) return "nothing";
  if (q.player.state.status === AudioPlayerStatus.Paused) {
    q.player.unpause();
    return "resumed";
  }
  if (q.player.state.status === AudioPlayerStatus.Playing) {
    q.player.pause(true);
    return "paused";
  }
  return "nothing";
}

export function buildPlayerMessage(guildId: string): { embeds: EmbedBuilder[]; components: any[] } | null {
  const q = queues.get(guildId);
  const track = q?.nowPlaying;
  if (!q || !track) return null;

  const paused = q.player.state.status === AudioPlayerStatus.Paused;
  const status = paused ? "Paused" : "Now playing";
  const embed = new EmbedBuilder()
    .setColor(paused ? 0xf59e0b : 0x6366f1)
    .setTitle(`🎵 ${status}`)
    .setDescription(`**[${track.title}](${track.url})**`)
    .addFields(
      { name: "Duration", value: track.duration || "unknown", inline: true },
      { name: "Source", value: track.source, inline: true },
      { name: "Requested by", value: track.requestedBy, inline: true },
    )
    .setFooter({ text: q.autoplay ? "Autoplay is on" : "Autoplay is off" });

  if (q.tracks.length > 0) {
    const next = q.tracks[0];
    embed.addFields({ name: "Up next", value: `${next.title} (${next.duration})`, inline: false });
  }

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`music:toggle:${guildId}`)
      .setLabel(paused ? "Play" : "Pause")
      .setStyle(paused ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`music:skip:${guildId}`)
      .setLabel("Skip")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`music:stop:${guildId}`)
      .setLabel("Stop")
      .setStyle(ButtonStyle.Danger),
  );

  return { embeds: [embed], components: [row] };
}

```

## apps/bot/src/services/reminders.ts

```ts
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

```

## apps/bot/src/services/templateMessages.ts

```ts
import {
  DiscordAPIError,
  EmbedBuilder,
  type Client,
  type Guild,
  type GuildMember,
  type Message,
  type User,
} from "discord.js";
import { applyTemplate } from "@guardbot/shared";
import { prisma } from "../lib/db";
import { logger } from "../lib/logger";

type TemplateMessage = {
  templateName: string;
  content: string;
  embedTitle: string | null;
  embedDescription: string | null;
};

type AutomationTrigger = "JOIN" | "LEAVE" | "ROLE_ADDED";

const STICKY_MESSAGE_LOCKS = new Map<string, Promise<void>>();
let scheduledMessageTimer: NodeJS.Timeout | undefined;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function messagePayload(
  template: TemplateMessage,
  guild: Guild,
  user?: User,
) {
  const values = {
    ...(user
      ? {
          user: `<@${user.id}>`,
          username: user.username,
          userid: user.id,
        }
      : {}),
    server: guild.name,
    membercount: guild.memberCount,
  };
  const content = applyTemplate(template.content, values);
  const embedTitle = template.embedTitle ? applyTemplate(template.embedTitle, values) : null;
  const embedDescription = template.embedDescription
    ? applyTemplate(template.embedDescription, values)
    : null;
  const embeds = embedTitle || embedDescription
    ? [
        (() => {
          const embed = new EmbedBuilder()
            .setColor(0x6366f1)
            .setFooter({ text: template.templateName });
          if (embedTitle) embed.setTitle(embedTitle);
          if (embedDescription) embed.setDescription(embedDescription);
          return embed;
        })(),
      ]
    : undefined;

  return {
    ...(content ? { content } : {}),
    ...(embeds ? { embeds } : {}),
    allowedMentions: { parse: [] },
  };
}

export async function sendMemberAutomation(
  guild: Guild,
  member: GuildMember,
  trigger: AutomationTrigger,
): Promise<void> {
  const automations = await prisma.messageAutomation.findMany({
    where: { guildId: guild.id, trigger, enabled: true },
  });

  for (const automation of automations) {
    try {
      const payload = messagePayload(automation, guild, member.user);
      if (!automation.channelId) {
        await member.user.send(payload);
        continue;
      }

      const channel = await guild.channels.fetch(automation.channelId);
      if (!channel || !channel.isTextBased()) {
        throw new Error(`Automation channel ${automation.channelId} is unavailable or not text-based.`);
      }
      await channel.send(payload);
    } catch (error) {
      logger.warn(
        "templates",
        `Could not run ${trigger} automation ${automation.id} in guild ${guild.id}: ${errorMessage(error)}`,
      );
    }
  }
}

export async function updateStickyMessage(message: Message): Promise<void> {
  const guild = message.guild;
  if (!guild || message.author.bot) return;

  const sticky = await prisma.stickyMessage.findUnique({
    where: { channelId: message.channelId },
  });
  if (!sticky || !sticky.autoUpdate || sticky.guildId !== guild.id) return;

  const previous = STICKY_MESSAGE_LOCKS.get(message.channelId) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(async () => {
    const latest = await prisma.stickyMessage.findUnique({
      where: { channelId: message.channelId },
    });
    if (!latest || !latest.autoUpdate || latest.guildId !== guild.id) return;

    const channel = await guild.channels.fetch(message.channelId);
    if (!channel || !channel.isTextBased()) {
      throw new Error(`Sticky channel ${message.channelId} is unavailable or not text-based.`);
    }

    const posted = await channel.send(messagePayload(latest, guild, message.author));
    const previousMessageId = latest.messageId;
    await prisma.stickyMessage.update({
      where: { id: latest.id },
      data: { messageId: posted.id },
    });

    if (previousMessageId && previousMessageId !== posted.id) {
      try {
        const previousMessage = await channel.messages.fetch(previousMessageId);
        await previousMessage.delete();
      } catch (error) {
        if (!(error instanceof DiscordAPIError) || error.code !== 10008) {
          logger.warn(
            "templates",
            `Could not remove the previous sticky message ${previousMessageId}: ${errorMessage(error)}`,
          );
        }
      }
    }
  });
  STICKY_MESSAGE_LOCKS.set(message.channelId, current);

  try {
    await current;
  } catch (error) {
    logger.warn(
      "templates",
      `Could not update the sticky message in channel ${message.channelId}: ${errorMessage(error)}`,
    );
  } finally {
    if (STICKY_MESSAGE_LOCKS.get(message.channelId) === current) {
      STICKY_MESSAGE_LOCKS.delete(message.channelId);
    }
  }
}

export function startScheduledMessageWorker(client: Client): void {
  if (scheduledMessageTimer) return;

  const processDueMessages = async () => {
    if (!client.isReady()) return;

    const dueMessages = await prisma.scheduledMessage.findMany({
      where: { status: "PENDING", scheduledAt: { lte: new Date() } },
      orderBy: { scheduledAt: "asc" },
      take: 25,
    });

    for (const scheduled of dueMessages) {
      const claimed = await prisma.scheduledMessage.updateMany({
        where: { id: scheduled.id, status: "PENDING" },
        data: { status: "SENDING", error: null },
      });
      if (claimed.count !== 1) continue;

      try {
        const guild = client.guilds.cache.get(scheduled.guildId) ??
          await client.guilds.fetch(scheduled.guildId);
        const channel = await guild.channels.fetch(scheduled.channelId);
        if (!channel || !channel.isTextBased()) {
          throw new Error(`Scheduled channel ${scheduled.channelId} is unavailable or not text-based.`);
        }
        await channel.send(messagePayload(scheduled, guild));
        await prisma.scheduledMessage.update({
          where: { id: scheduled.id },
          data: { status: "SENT", sentAt: new Date(), error: null },
        });
      } catch (error) {
        const message = errorMessage(error);
        await prisma.scheduledMessage.update({
          where: { id: scheduled.id },
          data: { status: "FAILED", error: message.slice(0, 2000) },
        });
        logger.error(
          "templates",
          `Could not send scheduled message ${scheduled.id}: ${message}`,
          error,
        );
      }
    }
  };

  const run = () => {
    void processDueMessages().catch((error) =>
      logger.error("templates", `Scheduled message worker failed: ${errorMessage(error)}`, error),
    );
  };
  void prisma.scheduledMessage.updateMany({
    where: { status: "SENDING" },
    data: { status: "PENDING" },
  }).then(run).catch((error) =>
    logger.error("templates", `Could not recover scheduled messages: ${errorMessage(error)}`, error),
  );
  scheduledMessageTimer = setInterval(run, 15_000);
  scheduledMessageTimer.unref();
}

```

## apps/bot/src/services/tickets.ts

```ts
import { formatLogTimestamp } from "@guardbot/shared";
import {
  ButtonStyle,
  ChannelType,
  ComponentType,
  EmbedBuilder,
  PermissionFlagsBits,
  type ActionRowData,
  type Guild,
  type GuildMember,
  type MessageActionRowComponentData,
  type TextChannel,
} from "discord.js";
import { prisma } from "../lib/db";
import { baseEmbed, errorEmbed, successEmbed } from "../lib/embeds";
import { logger } from "../lib/logger";
import { getGuildSettings } from "../lib/settings";

const TICKET_NAME_PREFIX = "ticket-";
const TICKET_NAME_CLOSED = "closed-";

export function createTicketButton(ticketId: string, label = "Create ticket"): ActionRowData<MessageActionRowComponentData> {
  return {
    type: ComponentType.ActionRow,
    components: [
      {
        type: ComponentType.Button,
        style: ButtonStyle.Primary,
        customId: `ticket:create:${ticketId}`,
        label,
        emoji: { name: "🎫" },
      },
    ],
  };
}

export function closeTicketButton(ticketId: string): ActionRowData<MessageActionRowComponentData> {
  return {
    type: ComponentType.ActionRow,
    components: [
      {
        type: ComponentType.Button,
        style: ButtonStyle.Danger,
        customId: `ticket:close:${ticketId}`,
        label: "Admin: close ticket",
        emoji: { name: "🔒" },
      },
    ],
  };
}

export async function createTicket(guild: Guild, member: GuildMember, panelId: string): Promise<{ channelId: string; ticketId: string }> {
  const panel = await prisma.ticketPanel.findUnique({ where: { id: panelId } });
  if (!panel) throw new Error("Ticket panel not found");

  const openTickets = await prisma.ticket.count({
    where: { guildId: guild.id, userId: member.id, status: "OPEN" },
  });

  if (openTickets >= (panel.maxOpenPerUser || 1)) {
    throw new Error("You already have an open ticket. Please close it before opening a new one.");
  }

  const settings = await getGuildSettings(guild.id);
  const category = panel.categoryId ? guild.channels.cache.get(panel.categoryId) : undefined;

  const channelName = `${TICKET_NAME_PREFIX}${member.user.username.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`.slice(0, 90);

  const channel = (await guild.channels.create({
    name: channelName,
    type: ChannelType.GuildText,
    parent: category && category.type === ChannelType.GuildCategory ? category.id : undefined,
    topic: `Support ticket opened by ${member.user.tag}`,
    permissionOverwrites: [
      {
        id: guild.id,
        deny: [PermissionFlagsBits.ViewChannel],
      },
      {
        id: member.id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks],
      },
      {
        id: guild.client.user!.id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageRoles],
      },
      ...(panel.supportRoleId
        ? [
            {
              id: panel.supportRoleId,
              allow: [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.ManageMessages,
                PermissionFlagsBits.AttachFiles,
              ],
            },
          ]
        : []),
    ],
  })) as TextChannel;

  const ticket = await prisma.ticket.create({
    data: {
      guildId: guild.id,
      panelId: panel.id,
      channelId: channel.id,
      userId: member.id,
      subject: panel.title,
      status: "OPEN",
    },
  });

  const embed = baseEmbed(`Ticket opened by ${member.user.username}`)
    .setColor(0x6366f1)
    .setDescription(
      `Welcome ${member.user}! A member of the support team will be with you shortly.\nA server Administrator can close this ticket when it is resolved.`,
    )
    .addFields({ name: "Ticket ID", value: ticket.id, inline: true });

  await channel.send({ embeds: [embed], components: [closeTicketButton(ticket.id)] });

  if (settings.ticketLogChannelId) {
    const logChannel = guild.channels.cache.get(settings.ticketLogChannelId);
    if (logChannel && logChannel.isTextBased()) {
      await logChannel.send({
        embeds: [
          baseEmbed("New ticket")
            .setColor(0x6366f1)
            .setDescription(`<@${member.id}> opened a ticket in <#${channel.id}>.`)
            .addFields({ name: "Panel", value: panel.title, inline: true }),
        ],
      });
    }
  }

  return { channelId: channel.id, ticketId: ticket.id };
}

export async function buildTranscript(channel: TextChannel): Promise<string> {
  const messages = await channel.messages.fetch({ limit: 100 });
  const lines: string[] = [];

  for (const message of messages.values()) {
    const stamp = formatLogTimestamp(message.createdAt);
    const content = message.content || "(no text content)";
    lines.push(`[${stamp}] ${message.author.tag}: ${content}`);
  }

  return lines.reverse().join("\n") || "This ticket had no messages.";
}

export async function closeTicket(guild: Guild, ticketId: string, closedBy: string): Promise<string> {
  const member = await guild.members.fetch(closedBy);
  if (!member.permissions.has(PermissionFlagsBits.Administrator)) {
    throw new Error("Only server Administrators can close tickets.");
  }

  const ticket = await prisma.ticket.findUnique({ where: { id: ticketId } });
  if (!ticket) throw new Error("Ticket not found.");
  if (ticket.status === "CLOSED") throw new Error("This ticket is already closed.");

  const channel = guild.channels.cache.get(ticket.channelId);
  let transcript = "This ticket had no messages.";

  if (channel && channel.isTextBased()) {
    try {
      transcript = await buildTranscript(channel as TextChannel);
    } catch (error) {
      logger.warn("tickets", `Could not read transcript: ${(error as Error).message}`);
    }
  }

  await prisma.ticketTranscript.create({
    data: { ticketId: ticket.id, guildId: guild.id, content: transcript },
  });

  await prisma.ticket.update({
    where: { id: ticket.id },
    data: { status: "CLOSED", closedAt: new Date(), closedBy },
  });

  if (channel && channel.isTextBased()) {
    try {
      await (channel as TextChannel).send({
        embeds: [
          successEmbed("Ticket closed", `Closed by <@${closedBy}>. This channel will be archived shortly.`),
        ],
      });
      await (channel as TextChannel).setName(`${TICKET_NAME_CLOSED}${channel.name.replace(/^(closed-|ticket-)/, "")}`.slice(0, 90));
      const archivable = channel as unknown as { setArchived?: (value: boolean) => Promise<unknown> };
      if (typeof archivable.setArchived === "function") {
        await archivable.setArchived(true).catch(() => undefined);
      }
    } catch (error) {
      logger.warn("tickets", `Could not archive channel: ${(error as Error).message}`);
    }
  }

  const settings = await getGuildSettings(guild.id);
  if (settings.ticketLogChannelId) {
    const logChannel = guild.channels.cache.get(settings.ticketLogChannelId);
    if (logChannel && logChannel.isTextBased()) {
      await logChannel.send({
        embeds: [
          baseEmbed("Ticket closed")
            .setColor(0x22c55e)
            .setDescription(`<@${closedBy}> closed <#${ticket.channelId}>.`)
            .addFields(
              { name: "Opened by", value: `<@${ticket.userId}>`, inline: true },
              { name: "Duration", value: formatDuration(Date.now() - ticket.createdAt.getTime()), inline: true },
            ),
        ],
      });
    }
  }

  return ticket.id;
}

function formatDuration(ms: number): string {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

export async function ensurePanelMessage(guild: Guild, panelId: string): Promise<void> {
  const panel = await prisma.ticketPanel.findUnique({ where: { id: panelId } });
  if (!panel || !panel.messageId) return;

  const channel = guild.channels.cache.get(panel.channelId);
  if (!channel || !channel.isTextBased()) return;

  try {
    const message = await (channel as TextChannel).messages.fetch(panel.messageId);
    const embed = new EmbedBuilder()
      .setTitle(panel.title)
      .setColor(0x6366f1)
      .setDescription(panel.description ?? "Click the button below to open a support ticket.");
    await message.edit({ embeds: [embed], components: [createTicketButton(panel.id)] });
  } catch (error) {
    logger.warn("tickets", `Could not refresh panel message: ${(error as Error).message}`);
  }
}

export { errorEmbed };

```

## apps/bot/src/services/welcome.ts

```ts
import type { Guild, GuildMember } from "discord.js";
import { applyTemplate } from "@guardbot/shared";
import { baseEmbed } from "../lib/embeds";
import { logger } from "../lib/logger";
import { getGuildSettings } from "../lib/settings";

export async function sendWelcome(guild: Guild, member: GuildMember): Promise<void> {
  const settings = await getGuildSettings(guild.id);
  if (!settings.welcomeEnabled) return;

  const values = {
    user: `<@${member.id}>`,
    username: member.user.username,
    userid: member.id,
    server: guild.name,
    membercount: guild.memberCount,
  };

  const content = applyTemplate(settings.welcomeMessage, values);

  if (settings.dmOnJoin && settings.welcomeDmMessage) {
    try {
      await member.user.send({ content: applyTemplate(settings.welcomeDmMessage, values) });
    } catch {
      /* the member has DMs closed - ignore */
    }
  }

  const channel = settings.welcomeChannelId ? guild.channels.cache.get(settings.welcomeChannelId) : null;
  if (!channel || !channel.isTextBased()) return;

  const embed = baseEmbed(`Welcome to ${guild.name}!`)
    .setColor(0x6366f1)
    .setDescription(content)
    .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
    .addFields({ name: "Member count", value: String(guild.memberCount), inline: true });
  if (settings.welcomeImageUrl) embed.setImage(settings.welcomeImageUrl);

  try {
    await channel.send({ embeds: [embed] });
  } catch (error) {
    logger.warn("welcome", `Could not send the welcome message: ${(error as Error).message}`);
  }
}

export async function sendGoodbye(guild: Guild, member: GuildMember | { id: string; user: { username: string; tag: string } }): Promise<void> {
  const settings = await getGuildSettings(guild.id);
  if (!settings.goodbyeEnabled || !settings.goodbyeChannelId) return;

  const channel = guild.channels.cache.get(settings.goodbyeChannelId);
  if (!channel || !channel.isTextBased()) return;

  const userId = member.id;
  const username = member.user.username;
  const tag = "user" in member.user ? member.user.tag : member.user.username;

  const content = applyTemplate(settings.goodbyeMessage, {
    user: `<@${userId}>`,
    username,
    userid: userId,
    server: guild.name,
    membercount: guild.memberCount,
  });

  const embed = baseEmbed(`${username} left the server`)
    .setColor(0x64748b)
    .setDescription(content);
  if (settings.goodbyeImageUrl) embed.setImage(settings.goodbyeImageUrl);

  try {
    await channel.send({ embeds: [embed] });
  } catch (error) {
    logger.warn("welcome", `Could not send the goodbye message: ${(error as Error).message}`);
  }
}

```

## apps/bot/src/types.ts

```ts
import type {
  ChatInputCommandInteraction,
  Client,
  Guild,
  PermissionResolvable,
  SlashCommandBuilder,
} from "discord.js";
import type { PrismaClient } from "@prisma/client";

/**
 * The command builders return different classes depending on the options that
 * were used (plain, options only, subcommands...). This structural type keeps
 * every variant assignable.
 */
export interface CommandData {
  readonly name: string;
  readonly description: string;
  toJSON(): unknown;
}

export interface CommandContext {
  interaction: ChatInputCommandInteraction;
  client: Client;
  guild: Guild | null;
  prisma: PrismaClient;
}

export interface Command {
  data: CommandData;
  /** Whether only server Administrators may use this command. Defaults to true. */
  adminOnly?: boolean;
  /** Whether only the bot owner may use this command. Also allows use in DMs. */
  ownerOnly?: boolean;
  /** Permissions the *user* needs to run the command. */
  userPermissions?: PermissionResolvable[];
  /** Permissions the *bot* needs in the guild to run the command. */
  botPermissions?: PermissionResolvable[];
  /** Only usable inside a server. */
  guildOnly?: boolean;
  /** Deferred reply is used for slow commands. */
  defer?: boolean;
  execute(context: CommandContext): Promise<void>;
}

export type { SlashCommandBuilder };

declare module "discord.js" {
  interface Client {
    commands: Map<string, Command>;
  }
}

```

## apps/bot/tsconfig.json

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "module": "commonjs",
    "moduleResolution": "node",
    "outDir": "dist",
    "rootDir": "src",
    "sourceMap": true,
    "types": ["node"]
  },
  "include": ["src/**/*.ts"]
}

```

## packages/shared/package.json

```json
{
  "name": "@guardbot/shared",
  "version": "1.0.0",
  "private": true,
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "files": [
    "dist"
  ],
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit"
  },
  "devDependencies": {
    "typescript": "^5.7.2"
  }
}

```

## packages/shared/src/index.ts

```ts
/**
 * Shared contracts between the Discord bot and the web dashboard.
 * Everything here must stay dependency free so both runtimes can consume it.
 */

export const APP_NAME = "GuardBot";
export const APP_TAGLINE = "Moderation, tickets and live announcements for your Discord server.";
export const APP_DESCRIPTION =
  "GuardBot keeps your server safe with moderation, auto-mod, welcome roles, a ticket system, and instant notifications when a member goes live or publishes a new post.";

export const DISCORD_API = "https://discord.com/api/v10";

// ---------------------------------------------------------------------------
// Case types
// ---------------------------------------------------------------------------

export const CASE_TYPES = [
  "BAN",
  "UNBAN",
  "KICK",
  "SOFTBAN",
  "MUTE",
  "UNMUTE",
  "WARN",
  "UNWARN",
  "PURGE",
  "SLOWMODE",
  "LOCK",
  "UNLOCK",
  "TICKET",
  "AUTOMOD",
] as const;

export type CaseType = (typeof CASE_TYPES)[number];

export const CASE_LABELS: Record<CaseType, string> = {
  BAN: "Ban",
  UNBAN: "Unban",
  KICK: "Kick",
  SOFTBAN: "Softban",
  MUTE: "Timeout",
  UNMUTE: "Unmute",
  WARN: "Warning",
  UNWARN: "Warning removed",
  PURGE: "Purge",
  SLOWMODE: "Slowmode",
  LOCK: "Channel lock",
  UNLOCK: "Channel unlock",
  TICKET: "Ticket",
  AUTOMOD: "Auto-mod",
};

export const CASE_COLORS: Record<CaseType, number> = {
  BAN: 0xef4444,
  UNBAN: 0x22c55e,
  KICK: 0xf97316,
  SOFTBAN: 0xef4444,
  MUTE: 0xf59e0b,
  UNMUTE: 0x22c55e,
  WARN: 0xf59e0b,
  UNWARN: 0x22c55e,
  PURGE: 0x64748b,
  SLOWMODE: 0x3b82f6,
  LOCK: 0xef4444,
  UNLOCK: 0x22c55e,
  TICKET: 0x6366f1,
  AUTOMOD: 0xa855f7,
};

export function isCaseType(value: string): value is CaseType {
  return (CASE_TYPES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// Auto-mod
// ---------------------------------------------------------------------------

export const AUTOMOD_ACTIONS = ["DELETE", "WARN", "TIMEOUT", "KICK"] as const;
export type AutomodAction = (typeof AUTOMOD_ACTIONS)[number];

export const AUTOMOD_ACTION_LABELS: Record<AutomodAction, string> = {
  DELETE: "Delete message",
  WARN: "Warn member",
  TIMEOUT: "Timeout member",
  KICK: "Kick member",
};

export const AUTOMOD_VIOLATIONS = ["INVITE", "LINK", "SPAM", "CAPS", "WORD"] as const;
export type AutomodViolationKind = (typeof AUTOMOD_VIOLATIONS)[number];

export function isAutomodAction(value: string): value is AutomodAction {
  return (AUTOMOD_ACTIONS as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------

export const TICKET_STATUS = ["OPEN", "CLOSED"] as const;
export type TicketStatus = (typeof TICKET_STATUS)[number];

export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  OPEN: "Open",
  CLOSED: "Closed",
};

// ---------------------------------------------------------------------------
// Role request streaming profiles
// ---------------------------------------------------------------------------

export const STREAM_PLATFORMS = [
  "Kick",
  "TikTok",
] as const;

export type StreamPlatform = (typeof STREAM_PLATFORMS)[number];

// ---------------------------------------------------------------------------
// Template helpers
// ---------------------------------------------------------------------------

export const TEMPLATE_TOKENS = [
  { token: "{user}", description: "Mention of the member" },
  { token: "{username}", description: "Username of the member" },
  { token: "{userid}", description: "User id of the member" },
  { token: "{server}", description: "Name of the server" },
  { token: "{membercount}", description: "Current member count" },
  { token: "{usercount}", description: "Number of members" },
] as const;

export function applyTemplate(
  template: string,
  values: {
    user?: string;
    username?: string;
    userid?: string;
    server?: string;
    membercount?: number;
  },
): string {
  return template
    .replaceAll("{user}", values.user ?? "there")
    .replaceAll("{username}", values.username ?? "member")
    .replaceAll("{userid}", values.userid ?? "")
    .replaceAll("{server}", values.server ?? "this server")
    .replaceAll("{membercount}", String(values.membercount ?? 0))
    .replaceAll("{usercount}", String(values.membercount ?? 0));
}

// ---------------------------------------------------------------------------
// Owner broadcasts
// ---------------------------------------------------------------------------

export const BROADCAST_TITLE_MAX = 200;
export const BROADCAST_MESSAGE_MAX = 1800;
export const BROADCAST_FOOTER = "GuardBot update";

/** Discord channel types that can receive an announcement embed. */
export const BROADCAST_TEXT_CHANNEL_TYPES = [0, 5] as const;

export interface BroadcastChannelInfo {
  id: string;
  name: string;
  type: number;
}

export interface BroadcastGuildInfo {
  systemChannelId?: string | null;
  channels: BroadcastChannelInfo[];
}

const BROADCAST_NAME_HINTS = [
  "announcement",
  "announce",
  "news",
  "updates",
  "update",
  "changelog",
  "patch",
  "bot-update",
];

function broadcastNameScore(name: string): number {
  const normalized = name.toLowerCase();
  let score = 0;
  for (const hint of BROADCAST_NAME_HINTS) {
    if (normalized.includes(hint)) score = Math.max(score, hint.length);
  }
  return score;
}

/**
 * Picks the channel a bot update should be posted in for a guild.
 *
 * Priority:
 *  1. the Discord "system messages" channel, when it is a text channel
 *  2. any announcement (news) channel, preferring a descriptive name
 *  3. a text channel whose name looks like an update channel
 *
 * Returns `null` when the guild has no obvious update destination, so the
 * caller can skip it instead of posting in a random channel.
 */
export function pickBroadcastChannel(guild: BroadcastGuildInfo): BroadcastChannelInfo | null {
  const usable = guild.channels.filter((channel) =>
    (BROADCAST_TEXT_CHANNEL_TYPES as readonly number[]).includes(channel.type),
  );
  if (usable.length === 0) return null;

  if (guild.systemChannelId) {
    const systemChannel = usable.find((channel) => channel.id === guild.systemChannelId);
    if (systemChannel) return systemChannel;
  }

  const byName = (channels: BroadcastChannelInfo[]): BroadcastChannelInfo[] =>
    [...channels].sort((a, b) => {
      const difference = broadcastNameScore(b.name) - broadcastNameScore(a.name);
      return difference !== 0 ? difference : a.name.localeCompare(b.name);
    });

  const announcements = usable.filter((channel) => channel.type === 5);
  if (announcements.length > 0) return byName(announcements)[0] ?? null;

  const named = byName(usable.filter((channel) => broadcastNameScore(channel.name) > 0));
  return named[0] ?? null;
}

/** Returns a normalised URL when the value is a public HTTPS URL, otherwise null. */
export function toHttpsUrl(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;

  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (seconds || parts.length === 0) parts.push(`${seconds}s`);
  return parts.join(" ");
}

export function truncate(text: string, max = 200): string {
  if (!text) return "";
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** All user-facing timestamps are displayed in Philippine Time (UTC+8). */
export const APP_TIME_ZONE = "Asia/Manila";

const dateTimeFormatter = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: APP_TIME_ZONE,
});

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: APP_TIME_ZONE,
});

const logFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: APP_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

type DateInput = Date | string | number;

function asDate(value: DateInput): Date {
  return value instanceof Date ? value : new Date(value);
}

/** e.g. `Nov 26, 2026, 8:06 PM` in Philippine Time. */
export function formatDateTime(value: DateInput): string {
  return dateTimeFormatter.format(asDate(value));
}

/** e.g. `Nov 26, 2026` in Philippine Time. */
export function formatDate(value: DateInput): string {
  return dateFormatter.format(asDate(value));
}

/** `YYYY-MM-DD HH:mm:ss` in Philippine Time, for logs and transcripts. */
export function formatLogTimestamp(value: DateInput = new Date()): string {
  const parts = Object.fromEntries(
    logFormatter.formatToParts(asDate(value)).map(({ type, value: part }) => [type, part]),
  );
  // Some Intl implementations use hour "24" for midnight with hour12: false.
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return `${parts.year}-${parts.month}-${parts.day} ${hour}:${parts.minute}:${parts.second}`;
}

export function relativeTime(date: Date | string): string {
  const value = typeof date === "string" ? new Date(date) : date;
  const diff = value.getTime() - Date.now();
  const abs = Math.abs(diff);
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ["year", 31536000000],
    ["month", 2592000000],
    ["day", 86400000],
    ["hour", 3600000],
    ["minute", 60000],
    ["second", 1000],
  ];
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  for (const [unit, ms] of units) {
    if (abs >= ms) return rtf.format(Math.round(diff / ms), unit);
  }
  return "just now";
}

/** Discord ids are snowflakes - they are safe to use as integers inside BigInt. */
export function toSnowflakeInt(id: string): bigint {
  try {
    return BigInt(id);
  } catch {
    return 0n;
  }
}

```

## packages/shared/tsconfig.json

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "module": "commonjs",
    "moduleResolution": "node",
    "outDir": "dist",
    "rootDir": "src",
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true
  },
  "include": ["src/**/*.ts"]
}

```
