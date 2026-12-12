import os
import random
import re
import sys
from datetime import datetime, timedelta, timezone

import discord
from discord import app_commands
from discord.ext import commands, tasks

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    pass


def env_int_list(name: str) -> list[int]:
    value = os.getenv(name, "")
    return [int(item.strip()) for item in value.split(",") if item.strip().isdigit()]


BOT_OWNER_IDS = set(env_int_list("BOT_OWNER_IDS"))
TOKEN = os.getenv("DISCORD_TOKEN")
COMMAND_PREFIX = os.getenv("BOT_COMMAND_PREFIX", "!")

intents = discord.Intents.default()
intents.message_content = True
intents.members = True
intents.guilds = True
intents.presences = True
intents.voice_states = True

bot = commands.Bot(
    command_prefix=commands.when_mentioned_or(COMMAND_PREFIX),
    intents=intents,
    help_command=None,
)

reminders: dict[int, tuple[datetime, discord.TextChannel, str]] = {}


def owner_only(interaction: discord.Interaction) -> bool:
    if interaction.user.id in BOT_OWNER_IDS:
        return True
    permissions = getattr(interaction.user, "guild_permissions", None)
    return bool(permissions and permissions.administrator)


@bot.event
async def on_ready() -> None:
    await bot.change_presence(
        activity=discord.Activity(
            type=discord.ActivityType.watching,
            name="slash commands",
        )
    )
    reminder_loop.start()
    try:
        synced = await bot.tree.sync()
        print(f"Logged in as {bot.user} - synced {len(synced)} commands")
    except Exception as error:
        print(f"Could not sync slash commands: {error}", file=sys.stderr)


@bot.event
async def on_member_join(member: discord.Member) -> None:
    if not member.guild.system_channel:
        return

    embed = discord.Embed(
        title="Welcome!",
        description=f"Welcome to **{member.guild.name}**, {member.mention}!",
        color=discord.Color.green(),
    )
    embed.set_thumbnail(url=member.display_avatar.url)
    await member.guild.system_channel.send(embed=embed)


@bot.event
async def on_message(message: discord.Message) -> None:
    if message.author.bot or not message.guild:
        return

    if len(message.mentions) >= 5:
        await message.delete()
        await message.channel.send(
            f"{message.author.mention}, mass mentions are not allowed.",
            delete_after=5,
        )
        return

    await bot.process_commands(message)


@tasks.loop(seconds=10)
async def reminder_loop() -> None:
    now = datetime.now(timezone.utc)
    expired = [key for key, value in reminders.items() if value[0] <= now]

    for key in expired:
        reminder_time, channel, text = reminders.pop(key)
        try:
            await channel.send(
                f"<@{key}> Reminder: {text}",
                allowed_mentions=discord.AllowedMentions(users=True),
            )
        except discord.HTTPException:
            pass


@bot.tree.command(name="ping", description="Check whether the bot is online")
async def ping(interaction: discord.Interaction) -> None:
    await interaction.response.send_message(
        f"Pong! Latency: {round(bot.latency * 1000)} ms",
        ephemeral=True,
    )


@bot.tree.command(name="help", description="List the bot commands")
async def help_command(interaction: discord.Interaction) -> None:
    commands_list = sorted(command.name for command in bot.tree.walk_commands())
    embed = discord.Embed(
        title="Bot Commands",
        description="\n".join(f"`/{name}`" for name in commands_list),
        color=discord.Color.blurple(),
    )
    await interaction.response.send_message(embed=embed, ephemeral=True)


@bot.tree.command(name="say", description="Make the bot send a message")
@app_commands.describe(message="The message to send")
async def say(interaction: discord.Interaction, message: str) -> None:
    if not owner_only(interaction):
        await interaction.response.send_message(
            "You need administrator permissions to use this command.",
            ephemeral=True,
        )
        return

    await interaction.response.send_message("Message sent.", ephemeral=True)
    await interaction.channel.send(
        message,
        allowed_mentions=discord.AllowedMentions.none(),
    )


@bot.tree.command(name="announcement", description="Send a styled server announcement")
@app_commands.describe(
    title="Announcement title",
    message="Announcement text",
    channel="Optional announcement channel",
)
async def announcement(
    interaction: discord.Interaction,
    title: str,
    message: str,
    channel: discord.TextChannel | None = None,
) -> None:
    if not owner_only(interaction):
        await interaction.response.send_message(
            "You need administrator permissions to use this command.",
            ephemeral=True,
        )
        return

    target = channel or interaction.channel
    if not isinstance(target, discord.TextChannel):
        await interaction.response.send_message(
            "Please choose a text channel.",
            ephemeral=True,
        )
        return

    embed = discord.Embed(
        title=title,
        description=message,
        color=discord.Color.red(),
        timestamp=datetime.now(timezone.utc),
    )
    embed.set_author(
        name=interaction.user.display_name,
        icon_url=interaction.user.display_avatar.url,
    )
    await target.send(embed=embed)
    await interaction.response.send_message(
        f"Announcement sent to {target.mention}.",
        ephemeral=True,
    )


@bot.tree.command(name="broadcast", description="Send an update to every accessible server")
@app_commands.describe(message="The update to broadcast")
async def broadcast(interaction: discord.Interaction, message: str) -> None:
    if interaction.user.id not in BOT_OWNER_IDS:
        await interaction.response.send_message(
            "Only the configured bot owners can broadcast.",
            ephemeral=True,
        )
        return

    await interaction.response.defer(ephemeral=True)
    sent = 0
    failed = 0

    for guild in bot.guilds:
        channel = guild.system_channel
        if channel is None:
            channel = next(
                (
                    candidate
                    for candidate in guild.text_channels
                    if candidate.permissions_for(guild.me).send_messages
                ),
                None,
            )
        if channel is None:
            failed += 1
            continue
        try:
            await channel.send(
                embed=discord.Embed(
                    title="Bot Update",
                    description=message,
                    color=discord.Color.blurple(),
                )
            )
            sent += 1
        except discord.HTTPException:
            failed += 1

    await interaction.followup.send(
        f"Broadcast complete: {sent} sent, {failed} failed.",
        ephemeral=True,
    )


@bot.tree.command(name="serverinfo", description="Show information about this server")
async def serverinfo(interaction: discord.Interaction) -> None:
    guild = interaction.guild
    if guild is None:
        await interaction.response.send_message(
            "Run this command inside a server.",
            ephemeral=True,
        )
        return

    embed = discord.Embed(
        title=guild.name,
        description=guild.description or "No server description",
        color=discord.Color.blurple(),
    )
    embed.add_field(name="Owner", value=str(guild.owner), inline=True)
    embed.add_field(name="Members", value=str(guild.member_count), inline=True)
    embed.add_field(name="Channels", value=str(len(guild.channels)), inline=True)
    embed.add_field(name="Roles", value=str(len(guild.roles)), inline=True)
    embed.add_field(name="Created", value=guild.created_at.strftime("%Y-%m-%d"), inline=True)
    if guild.icon:
        embed.set_thumbnail(url=guild.icon.url)
    await interaction.response.send_message(embed=embed)


@bot.tree.command(name="userinfo", description="Show information about a member")
@app_commands.describe(member="Member to inspect")
async def userinfo(
    interaction: discord.Interaction,
    member: discord.Member | None = None,
) -> None:
    member = member or interaction.user
    if not isinstance(member, discord.Member):
        await interaction.response.send_message(
            "This command must be used in a server.",
            ephemeral=True,
        )
        return

    embed = discord.Embed(
        title=str(member),
        color=member.color,
    )
    embed.set_thumbnail(url=member.display_avatar.url)
    embed.add_field(name="ID", value=str(member.id), inline=True)
    embed.add_field(name="Joined", value=member.joined_at.strftime("%Y-%m-%d") if member.joined_at else "Unknown", inline=True)
    embed.add_field(name="Created", value=member.created_at.strftime("%Y-%m-%d"), inline=True)
    embed.add_field(name="Roles", value=", ".join(role.mention for role in reversed(member.roles[1:])) or "None", inline=False)
    await interaction.response.send_message(embed=embed)


@bot.tree.command(name="avatar", description="Display a member's avatar")
@app_commands.describe(member="Member whose avatar should be shown")
async def avatar(
    interaction: discord.Interaction,
    member: discord.Member | None = None,
) -> None:
    member = member or interaction.user
    embed = discord.Embed(
        title=f"{member.display_name}'s avatar",
        color=discord.Color.blurple(),
    )
    embed.set_image(url=member.display_avatar.url)
    await interaction.response.send_message(embed=embed)


@bot.tree.command(name="roll", description="Roll one or more dice")
@app_commands.describe(dice="Dice in D&D format, such as 2d6")
async def roll(interaction: discord.Interaction, dice: str = "1d6") -> None:
    match = re.fullmatch(r"(\d{1,2})d(\d{1,4})", dice.strip().lower())
    if not match:
        await interaction.response.send_message(
            "Use dice format like `1d6`, `2d20`, or `4d100`.",
            ephemeral=True,
        )
        return

    count, sides = map(int, match.groups())
    if count > 20 or sides > 1000:
        await interaction.response.send_message(
            "Use no more than 20 dice and 1000 sides.",
            ephemeral=True,
        )
        return

    values = [random.randint(1, sides) for _ in range(count)]
    await interaction.response.send_message(
        f"🎲 {dice.lower()} = {sum(values)} (`{' + '.join(map(str, values))}`)"
    )


@bot.tree.command(name="remind", description="Set an in-memory reminder")
@app_commands.describe(minutes="Minutes until the reminder", text="Reminder text")
async def remind(
    interaction: discord.Interaction,
    minutes: app_commands.Range[int, 1, 10080],
    text: str,
) -> None:
    if not isinstance(interaction.channel, discord.TextChannel):
        await interaction.response.send_message(
            "Reminders can only be set in a text channel.",
            ephemeral=True,
        )
        return

    due = datetime.now(timezone.utc) + timedelta(minutes=minutes)
    reminders[interaction.user.id] = (due, interaction.channel, text)
    await interaction.response.send_message(
        f"Reminder set for <t:{int(due.timestamp())}:R>.",
        ephemeral=True,
    )


@bot.tree.command(name="clear", description="Delete recent messages")
@app_commands.describe(amount="Number of messages to delete")
async def clear(
    interaction: discord.Interaction,
    amount: app_commands.Range[int, 1, 100],
) -> None:
    if not isinstance(interaction.channel, discord.TextChannel):
        await interaction.response.send_message(
            "This command requires a text channel.",
            ephemeral=True,
        )
        return
    if not interaction.user.guild_permissions.manage_messages:
        await interaction.response.send_message(
            "You need Manage Messages permission.",
            ephemeral=True,
        )
        return
    if not interaction.channel.permissions_for(interaction.guild.me).manage_messages:
        await interaction.response.send_message(
            "I need Manage Messages permission.",
            ephemeral=True,
        )
        return

    deleted = await interaction.channel.purge(limit=amount)
    await interaction.response.send_message(
        f"Deleted {len(deleted)} messages.",
        ephemeral=True,
    )


@bot.tree.command(name="kick", description="Kick a member")
@app_commands.describe(member="Member to kick", reason="Reason for the action")
async def kick(
    interaction: discord.Interaction,
    member: discord.Member,
    reason: str = "No reason provided",
) -> None:
    if not interaction.user.guild_permissions.kick_members:
        await interaction.response.send_message("You need Kick Members permission.", ephemeral=True)
        return
    if not interaction.guild.me.guild_permissions.kick_members:
        await interaction.response.send_message("I need Kick Members permission.", ephemeral=True)
        return
    if member == interaction.guild.owner or member.top_role >= interaction.user.top_role:
        await interaction.response.send_message("You cannot kick this member.", ephemeral=True)
        return

    await member.kick(reason=reason)
    await interaction.response.send_message(f"Kicked {member.mention}. Reason: {reason}")


@bot.tree.command(name="ban", description="Ban a member")
@app_commands.describe(member="Member to ban", reason="Reason for the action")
async def ban(
    interaction: discord.Interaction,
    member: discord.Member,
    reason: str = "No reason provided",
) -> None:
    if not interaction.user.guild_permissions.ban_members:
        await interaction.response.send_message("You need Ban Members permission.", ephemeral=True)
        return
    if not interaction.guild.me.guild_permissions.ban_members:
        await interaction.response.send_message("I need Ban Members permission.", ephemeral=True)
        return
    if member == interaction.guild.owner or member.top_role >= interaction.user.top_role:
        await interaction.response.send_message("You cannot ban this member.", ephemeral=True)
        return

    await member.ban(reason=reason, delete_message_days=0)
    await interaction.response.send_message(f"Banned {member.mention}. Reason: {reason}")


@bot.tree.command(name="timeout", description="Temporarily timeout a member")
@app_commands.describe(member="Member to timeout", minutes="Duration in minutes", reason="Reason")
async def timeout(
    interaction: discord.Interaction,
    member: discord.Member,
    minutes: app_commands.Range[int, 1, 40320],
    reason: str = "No reason provided",
) -> None:
    if not interaction.user.guild_permissions.moderate_members:
        await interaction.response.send_message("You need Timeout Members permission.", ephemeral=True)
        return

    until = datetime.now(timezone.utc) + timedelta(minutes=minutes)
    await member.timeout(until, reason=reason)
    await interaction.response.send_message(
        f"Timed out {member.mention} until <t:{int(until.timestamp())}:F>. Reason: {reason}"
    )


@bot.tree.command(name="untimeout", description="Remove a member's timeout")
@app_commands.describe(member="Member to untimeout", reason="Reason")
async def untimeout(
    interaction: discord.Interaction,
    member: discord.Member,
    reason: str = "No reason provided",
) -> None:
    if not interaction.user.guild_permissions.moderate_members:
        await interaction.response.send_message("You need Timeout Members permission.", ephemeral=True)
        return

    await member.timeout(None, reason=reason)
    await interaction.response.send_message(f"Removed timeout for {member.mention}.")


@bot.tree.command(name="slowmode", description="Set a channel slowmode delay")
@app_commands.describe(seconds="Slowmode in seconds (0 to disable)")
async def slowmode(
    interaction: discord.Interaction,
    seconds: app_commands.Range[int, 0, 21600],
) -> None:
    if not isinstance(interaction.channel, discord.TextChannel):
        await interaction.response.send_message("This command requires a text channel.", ephemeral=True)
        return
    if not interaction.user.guild_permissions.manage_channels:
        await interaction.response.send_message("You need Manage Channels permission.", ephemeral=True)
        return

    await interaction.channel.edit(slowmode_delay=seconds)
    await interaction.response.send_message(
        f"Slowmode set to {seconds} seconds." if seconds else "Slowmode disabled."
    )


@bot.tree.command(name="setnickname", description="Change a member's nickname")
@app_commands.describe(member="Member to rename", nickname="New nickname")
async def setnickname(
    interaction: discord.Interaction,
    member: discord.Member,
    nickname: str,
) -> None:
    if not interaction.user.guild_permissions.manage_nicknames:
        await interaction.response.send_message("You need Manage Nicknames permission.", ephemeral=True)
        return
    if not interaction.guild.me.guild_permissions.manage_nicknames:
        await interaction.response.send_message("I need Manage Nicknames permission.", ephemeral=True)
        return

    await member.edit(nick=nickname[:32])
    await interaction.response.send_message(f"Changed {member.mention}'s nickname.")


@bot.tree.command(name="prefix", description="Show the configured text command prefix")
async def prefix(interaction: discord.Interaction) -> None:
    await interaction.response.send_message(
        f"The text command prefix is `{COMMAND_PREFIX}`.",
        ephemeral=True,
    )


@bot.event
async def on_command_error(
    ctx: commands.Context,
    error: commands.CommandError,
) -> None:
    if isinstance(error, commands.MissingPermissions):
        await ctx.send("You do not have permission to run this command.")
    elif isinstance(error, commands.CheckFailure):
        await ctx.send("This command cannot be used here.")
    elif isinstance(error, commands.MissingRequiredArgument):
        await ctx.send(f"Missing argument: `{error.param.name}`")
    elif isinstance(error, commands.CommandNotFound):
        return
    else:
        await ctx.send("An unexpected error occurred.")
        print(error, file=sys.stderr)


@bot.command(name="ping")
async def prefix_ping(ctx: commands.Context) -> None:
    await ctx.send(f"Pong! Latency: {round(bot.latency * 1000)} ms")


@bot.command(name="say")
@commands.has_permissions(administrator=True)
async def prefix_say(ctx: commands.Context, *, message: str) -> None:
    await ctx.message.delete()
    await ctx.send(
        message,
        allowed_mentions=discord.AllowedMentions.none(),
    )


def main() -> None:
    if not TOKEN:
        print(
            "DISCORD_TOKEN is not set. Copy .env.example to .env and add your bot token.",
            file=sys.stderr,
        )
        raise SystemExit(1)

    token = os.getenv("DISCORD_TOKEN")
    if not token:
        print("DISCORD_TOKEN is not set.", file=sys.stderr)
        raise SystemExit(1)

    bot.run(token)


if __name__ == "__main__":
    main()
