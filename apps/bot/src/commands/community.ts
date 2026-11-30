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
