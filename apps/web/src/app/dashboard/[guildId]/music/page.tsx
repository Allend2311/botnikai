import { notFound } from "next/navigation";
import { CHANNEL_TYPE, getGuildContext } from "@/lib/guild";
import { prisma } from "@/lib/prisma";
import { isBotOnline } from "@/lib/bot-status";
import { Badge, Card, EmptyState, Stat } from "@/components/ui";
import { PageHeader, StatusPill } from "@/components/page-header";
import { WEBSITE_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

const COMMANDS = [
  {
    name: "/listening play <song or URL>",
    description:
      "Join your voice channel and play a song, or add it to the queue when something is already playing.",
  },
  {
    name: "/listening pause",
    description: "Pause the current song without leaving the voice channel.",
  },
  {
    name: "/listening resume",
    description: "Resume playback after it has been paused.",
  },
  {
    name: "/listening skip",
    description: "Skip the current song and start the next one in the queue.",
  },
  {
    name: "/listening queue",
    description: "Show what is playing, what is up next and the recently played songs.",
  },
  {
    name: "/listening now",
    description: "Show the song that is currently playing.",
  },
  {
    name: "/listening stop",
    description: "Stop playback, clear the queue and leave the voice channel.",
  },
];

const PREFIX_COMMANDS = [
  { name: "!play <song or URL>", description: "Same as /listening play." },
  { name: "!pause", description: "Pause the current song." },
  { name: "!resume", description: "Resume playback." },
  { name: "!skip / !next", description: "Skip to the next song." },
  { name: "!previous / !prev", description: "Go back to the previous song." },
  { name: "!queue / !list", description: "Show the queue and history." },
  { name: "!stop", description: "Stop playback and leave the call." },
];

const SOURCES = [
  {
    label: "YouTube",
    description: "Search by song name or paste a video or playlist link.",
  },
  {
    label: "Spotify",
    description: "Paste a track, album or playlist link — it is matched to YouTube.",
  },
  {
    label: "SoundCloud",
    description: "Paste a SoundCloud track link.",
  },
  {
    label: "Direct audio",
    description: "Paste a direct MP3, WAV, OGG or other audio stream URL.",
  },
];

export default async function MusicPage({
  params,
}: {
  params: Promise<{ guildId: string }>;
}) {
  const { guildId } = await params;
  const context = await getGuildContext(guildId);
  if (!context) notFound();

  const [botStatus, listeningStats] = await Promise.all([
    prisma.botStatus.findUnique({ where: { id: "primary" } }),
    prisma.commandStat.findUnique({
      where: { guildId_name: { guildId, name: "listening" } },
      select: { count: true },
    }),
  ]);

  const online = isBotOnline(botStatus);
  const voiceChannels = context.channels.filter(
    (channel) => channel.type === CHANNEL_TYPE.GUILD_VOICE,
  ).length;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Voice & audio"
        title="Music"
        description={`Play music in your voice channels with ${WEBSITE_NAME}. Start a song from Discord, then control playback from the command or the dashboard.`}
        action={
          <StatusPill
            label={online ? "Bot online" : "Bot offline"}
            tone={online ? "emerald" : "amber"}
          />
        }
      />

      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-3">
        <Stat label="Listening runs" value={listeningStats?.count ?? 0} hint="Recorded in this server" />
        <Stat label="Voice channels" value={voiceChannels} hint="Available for playback" />
        <Stat
          label="Playback"
          value={online ? "Ready" : "Offline"}
          hint={online ? "Bot is connected" : "Start the bot to play music"}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card
          title="Slash commands"
          description="Use these commands in any channel in this server."
        >
          <ul className="divide-y divide-white/5">
            {COMMANDS.map((command) => (
              <li
                key={command.name}
                className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-baseline sm:gap-4"
              >
                <code className="shrink-0 text-xs font-medium text-brand-200">{command.name}</code>
                <span className="text-[11px] leading-relaxed text-slate-400 sm:text-xs">
                  {command.description}
                </span>
              </li>
            ))}
          </ul>
        </Card>

        <Card
          title="Prefix commands"
          description="For servers that prefer the classic chat commands."
        >
          <ul className="divide-y divide-white/5">
            {PREFIX_COMMANDS.map((command) => (
              <li
                key={command.name}
                className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-baseline sm:gap-4"
              >
                <code className="shrink-0 text-xs font-medium text-brand-200">{command.name}</code>
                <span className="text-[11px] leading-relaxed text-slate-400 sm:text-xs">
                  {command.description}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card
          title="Supported sources"
          description="Paste a link or search by name — the bot resolves it automatically."
        >
          <ul className="space-y-3">
            {SOURCES.map((source) => (
              <li
                key={source.label}
                className="flex flex-col gap-1 rounded-xl border border-white/[0.06] bg-white/[0.018] px-3 py-3 sm:flex-row sm:items-center sm:gap-4"
              >
                <Badge tone="violet">{source.label}</Badge>
                <span className="text-[11px] leading-relaxed text-slate-400 sm:text-xs">
                  {source.description}
                </span>
              </li>
            ))}
          </ul>
        </Card>

        <Card title="Requirements" description="What the bot needs to play audio.">
          <ul className="space-y-3 text-xs leading-relaxed text-slate-400 sm:text-sm">
            <li className="flex gap-3">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-cyan-300" />
              <span>You must be in a voice channel before running a play command.</span>
            </li>
            <li className="flex gap-3">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-cyan-300" />
              <span>
                The bot needs the <strong className="text-slate-200">Connect</strong> and{" "}
                <strong className="text-slate-200">Speak</strong> permissions in that channel.
              </span>
            </li>
            <li className="flex gap-3">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-cyan-300" />
              <span>Audio is processed with ffmpeg, which ships with the bot.</span>
            </li>
            <li className="flex gap-3">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-cyan-300" />
              <span>
                When the queue ends the bot leaves the channel after a short timeout.
              </span>
            </li>
          </ul>
        </Card>
      </div>

      <Card title="How playback works" description="Autoplay and queue behavior.">
        {listeningStats ? (
          <div className="space-y-3 text-xs leading-relaxed text-slate-400 sm:text-sm">
            <p>
              The bot keeps a queue per server. New songs are appended while a track is playing,
              and autoplay picks a related song when the queue runs empty.
            </p>
            <p>
              Use <code className="text-brand-200">/listening queue</code> to see the current
              track, the next songs and the recently played history.
            </p>
          </div>
        ) : (
          <EmptyState
            title="No music played yet"
            description="Join a voice channel and run /listening play to start the first song. Usage will be recorded here."
          />
        )}
      </Card>
    </div>
  );
}
