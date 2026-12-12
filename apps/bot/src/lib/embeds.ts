import {
  APIEmbed,
  APIEmbedField,
  EmbedBuilder,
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

/** Administrator invite link used by the website and the /invite command. */
export const BOT_INVITE_URL =
  "https://discord.com/oauth2/authorize?client_id=1562821627325194340&permissions=8&integration_type=0&scope=bot";
