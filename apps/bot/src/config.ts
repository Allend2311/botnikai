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

/** Treat empty environment variables as "not set". */
const optionalText = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    schema.optional(),
  );

const envSchema = z.object({
  DISCORD_TOKEN: z.string().min(1, "DISCORD_TOKEN is required"),
  DISCORD_CLIENT_ID: z.string().min(1, "DISCORD_CLIENT_ID is required"),
  DISCORD_CLIENT_SECRET: z.string().min(1, "DISCORD_CLIENT_SECRET is required"),
  DISCORD_APPLICATION_ID: z.string().min(1, "DISCORD_APPLICATION_ID is required"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required (Supabase connection string)"),
  DIRECT_URL: z.string().optional(),
  APP_URL: z.string().default("https://kaibots.netlify.app"),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  // Bot presence shown in Discord.
  BOT_PRESENCE_STATUS: z.enum(["online", "idle", "dnd", "invisible"]).default("dnd"),
  BOT_ACTIVITY_TYPE: z
    .enum(["Playing", "Streaming", "Listening", "Watching", "Custom", "Competing"])
    .default("Playing"),
  BOT_ACTIVITY_NAME: z
    .preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z.string().trim().min(1).default("Exploring the forest"),
    ),
  BOT_ACTIVITY_STATE: z
    .preprocess(
      (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
      z.string().trim().min(1).default("On an adventure"),
    ),
  BOT_ACTIVITY_URL: optionalText(z.string().url()),
  // Optional: rename the bot account when it starts (Discord rate-limits this).
  BOT_USERNAME: optionalText(z.string().trim().min(2).max(32)),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues.map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`).join("\n");
  console.error(`\n[config] Invalid environment:\n${issues}\n\nCopy .env.example to .env and fill it in.\n`);
  process.exit(1);
}

export const config = parsed.data;

export const isProduction = config.NODE_ENV === "production";
