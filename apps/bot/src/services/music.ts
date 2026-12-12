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
  suppressAutoplayOnce: boolean;
  manualStop: boolean;
  autoplay: boolean;
  recentAutoplay: string[];
  startedAt: number | null;
  advancing: boolean;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function findVideoRenderer(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const renderer = findVideoRenderer(item);
      if (renderer) return renderer;
    }
    return null;
  }
  if (!isRecord(value)) return null;
  if (isRecord(value.videoRenderer)) return value.videoRenderer;
  for (const item of Object.values(value)) {
    const renderer = findVideoRenderer(item);
    if (renderer) return renderer;
  }
  return null;
}

function getYouTubeDuration(value: unknown): number {
  if (!isRecord(value) || typeof value.simpleText !== "string") return 0;
  const parts = value.simpleText.split(":").map(Number);
  if (parts.some((part) => !Number.isInteger(part) || part < 0)) return 0;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

async function searchYouTubeForSpotifyTrack(query: string): Promise<{ url: string; durationInSec: number } | null> {
  const response = await fetch("https://www.youtube.com/youtubei/v1/search?prettyPrint=false", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "Mozilla/5.0 (compatible; GuardBot/1.0)",
    },
    body: JSON.stringify({
      context: { client: { clientName: "WEB", clientVersion: "2.20251212.01.00" } },
      query,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("YouTube search is temporarily unavailable.");

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error("YouTube returned invalid search results for a Spotify playlist track.");
  }
  const renderer = findVideoRenderer(data);
  const videoId = renderer?.videoId;
  if (typeof videoId !== "string" || !videoId) return null;
  return {
    url: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
    durationInSec: getYouTubeDuration(renderer.lengthText),
  };
}

async function resolveSpotifyCollection(
  url: string,
  type: "sp_playlist" | "sp_album",
  requestedBy: string,
): Promise<Track[]> {
  const collectionType = type === "sp_playlist" ? "playlist" : "album";
  const segments = new URL(url).pathname.split("/").filter(Boolean);
  const collectionIndex = segments.indexOf(collectionType);
  const id = collectionIndex >= 0 ? segments[collectionIndex + 1] : undefined;
  if (!id) throw new Error("Could not read the Spotify playlist link.");

  const response = await fetch(`https://open.spotify.com/embed/${collectionType}/${encodeURIComponent(id)}`, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; GuardBot/1.0)" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Spotify could not load that playlist. Check that the link is public and try again.");

  const html = await response.text();
  const dataMatch = html.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!dataMatch) throw new Error("Spotify did not provide track details for that playlist.");

  let data: unknown;
  try {
    data = JSON.parse(dataMatch[1]);
  } catch {
    throw new Error("Spotify returned invalid playlist data.");
  }

  const props = isRecord(data) && isRecord(data.props) ? data.props : null;
  const pageProps = props && isRecord(props.pageProps) ? props.pageProps : null;
  const state = pageProps && isRecord(pageProps.state) ? pageProps.state : null;
  const stateData = state && isRecord(state.data) ? state.data : null;
  const entity = stateData && isRecord(stateData.entity) ? stateData.entity : null;
  const trackList = entity && Array.isArray(entity.trackList) ? entity.trackList : [];
  const spotifyTracks = trackList.flatMap((item) => {
    if (!isRecord(item) || item.isPlayable === false || typeof item.title !== "string" || !item.title.trim()) {
      return [];
    }
    return [{
      title: item.title.trim(),
      artist: typeof item.subtitle === "string" ? item.subtitle.trim() : "",
    }];
  });
  if (spotifyTracks.length === 0) throw new Error("That Spotify playlist has no playable tracks.");

  const resolved: Track[] = [];
  for (let index = 0; index < spotifyTracks.length; index += 5) {
    const batch = spotifyTracks.slice(index, index + 5);
    const tracks = await Promise.all(batch.map(async (spotifyTrack) => {
      const query = [spotifyTrack.title, spotifyTrack.artist].filter(Boolean).join(" ");
      const match = await searchYouTubeForSpotifyTrack(query);
      if (!match) return null;
      return {
        title: spotifyTrack.title,
        url: match.url,
        duration: formatDuration(match.durationInSec ?? 0),
        requestedBy,
        source: type === "sp_playlist" ? "Spotify playlist" : "Spotify album",
      } satisfies Track;
    }));
    resolved.push(...tracks.filter((track): track is Track => track !== null));
  }

  if (resolved.length === 0) throw new Error("Could not find playable videos for that Spotify playlist.");
  return resolved;
}

export async function resolveTracks(query: string, requestedBy: string): Promise<Track[]> {
  const trimmed = query.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const url = new URL(trimmed);
    if (url.hostname === "open.spotify.com") {
      const segments = url.pathname.split("/").filter(Boolean);
      if (segments.includes("playlist")) {
        return resolveSpotifyCollection(trimmed, "sp_playlist", requestedBy);
      }
      if (segments.includes("album")) {
        return resolveSpotifyCollection(trimmed, "sp_album", requestedBy);
      }
    }
  }
  return [await resolveTrack(trimmed, requestedBy)];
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

async function playNext(guildId: string, autoplayDepth = 0, allowAutoplay = true): Promise<void> {
  const queue = queues.get(guildId);
  if (!queue) return;
  if (queue.advancing) return;
  queue.advancing = true;

  try {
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
    if (!next && allowAutoplay && queue.autoplay && autoplayDepth < 2) {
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
      queue.startedAt = null;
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
      queue.startedAt = null;
      // Try the next track in queue; if none, stop.
      if (queue.tracks.length > 0) {
        queue.advancing = false;
        await playNext(guildId, 0, allowAutoplay);
        return;
      } else if (allowAutoplay && next.requestedBy === "Autoplay" && queue.autoplay && autoplayDepth < 2) {
        // try another autoplay pick, but limit retries to avoid loops
        queue.advancing = false;
        await playNext(guildId, autoplayDepth + 1, allowAutoplay);
        return;
      }
    }
  } finally {
    const q = queues.get(guildId);
    if (q) q.advancing = false;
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
      suppressAutoplayOnce: false,
      manualStop: false,
      autoplay: true,
      recentAutoplay: [],
      startedAt: null,
      advancing: false,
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
      const allowAutoplay = !q?.suppressAutoplayOnce;
      if (q) q.suppressAutoplayOnce = false;
      void playNext(guild.id, 0, allowAutoplay);
    });

    player.on("error", (error) => {
      logger.warn("music", `Player error: ${error.message}`);
      const q = queues.get(guild.id);
      if (!q || q.manualStop || q.advancing) return;
      // Force idle flow so advancement happens once.
      q.suppressAutoplayOnce = true;
      try {
        q.player.stop(true);
      } catch {
        q.suppressAutoplayOnce = false;
        void playNext(guild.id, 0, false);
      }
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

export async function enqueueTracks(
  guild: Guild,
  voiceChannel: VoiceBasedChannel,
  tracks: Track[],
): Promise<{ position: number; nowPlaying: boolean; track: Track; added: number }> {
  const first = tracks[0];
  if (!first) throw new Error("No playable tracks were found.");
  const firstResult = await enqueue(guild, voiceChannel, first);
  for (const track of tracks.slice(1)) {
    await enqueue(guild, voiceChannel, track);
  }
  return { ...firstResult, added: tracks.length };
}

export function stop(guildId: string): boolean {
  const existing = getVoiceConnection(guildId);
  const queue = queues.get(guildId);
  if (!queue && !existing) return false;
  if (queue) {
    queue.manualStop = true;
    queue.advancing = false;
    queue.tracks = [];
    queue.nowPlaying = null;
    queue.playing = false;
    queue.startedAt = null;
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

export async function skip(guildId: string): Promise<Track | null> {
  const queue = queues.get(guildId);
  if (!queue || !queue.nowPlaying) return null;
  const skipped = queue.nowPlaying;
  const current = queue.nowPlaying;
  queue.suppressAutoplayOnce = true;

  try {
    queue.player.stop(true);
  } catch {
    // ignore
  }

  // Wait for the idle handler / playNext to advance the queue.
  await new Promise<void>((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const q = queues.get(guildId);
      const advanced = !q || q.nowPlaying !== current || (!q.playing && !q.nowPlaying);
      if (advanced || Date.now() - started > 5000) {
        clearInterval(timer);
        resolve();
      }
    }, 100);
  });

  // Fallback: if nothing advanced (e.g. idle event missed), advance explicitly.
  const q = queues.get(guildId);
  if (q && q.nowPlaying === current) {
    q.suppressAutoplayOnce = false;
    q.manualStop = true;
    await new Promise((resolve) => setTimeout(resolve, 0));
    q.manualStop = false;
    await playNext(guildId, 0, false);
  }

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

  try {
    await startTrack(queue, prev);
    queue.suppressHistoryOnce = false;
    return prev;
  } catch (error) {
    logger.warn("music", `Failed to play previous track ${prev.url}: ${(error as Error).message}`);
    queue.nowPlaying = null;
    queue.playing = false;
    queue.suppressHistoryOnce = false;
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
