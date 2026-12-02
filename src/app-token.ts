import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { type Logger, webApi } from "@slack/bolt";
import type { Bot } from "./config.ts";

type Log = Pick<Logger, "error">;
type OAuth = Pick<webApi.WebClient, "oauth">;

// Refresh an hour before the 12-hour token expires. Timers pause while the computer sleeps, so
// rather than wait 11 hours on one timer, check the clock every few minutes. That also retries
// a failed refresh.
const REFRESH_EARLY_MS = 60 * 60_000;
const CHECK_MS = 5 * 60_000;

/**
 * Each bot's newest token pair, kept in a file of the relay's own so the config stays as you
 * wrote it. Pairs are keyed by the config's refresh token they descend from, not the bot's
 * name: a renamed bot keeps its pair, and a new token put in the config starts a pair of its
 * own, leaving the old one there for when that config comes back.
 */
type SavedTokens = Record<string, { slackAppToken: string; slackAppRefreshToken: string }>;

/** bots.json keeps its refreshed tokens in bots.tokens.json, next to it. */
export const tokensFileFor = (configPath: string): string => configPath.replace(/(\.json)?$/, ".tokens.json");

const readTokens = (file: string): SavedTokens => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});

function saveTokens(file: string, from: string, bot: Bot): void {
  const saved = readTokens(file);
  saved[from] = { slackAppToken: bot.slackAppToken, slackAppRefreshToken: bot.slackAppRefreshToken ?? "" };
  // Written beside it and renamed over it, so a crash mid-write can't lose the one refresh token that works.
  writeFileSync(`${file}.tmp`, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/** Settles once no refresh is in flight, so shutdown can wait for a newly issued pair to be saved. */
export let refreshing: Promise<unknown> = Promise.resolve();
const track = <T>(refresh: Promise<T>): Promise<T> => {
  refreshing = Promise.allSettled([refreshing, refresh]);
  return refresh;
};

/**
 * Swaps a rotating app-level token for a new one now, starting from the bot's saved pair if it
 * has one, then keeps doing so before each one expires. Rejects if the first refresh fails.
 * Calls revoked once Slack refuses the refresh token for good. Returns a function that stops
 * refreshing, once a refresh in flight is saved.
 */
export async function keepAppTokenFresh(
  bot: Bot,
  tokensFile: string,
  log: Log,
  revoked: () => void,
  // No retries: a retried request could spend the one-time refresh token twice.
  client: OAuth = new webApi.WebClient(undefined, { retryConfig: { retries: 0 }, timeout: 15_000 }),
): Promise<() => Promise<void>> {
  const from = bot.slackAppRefreshToken ?? "";
  const saved = readTokens(tokensFile)[from];
  if (saved) {
    bot.slackAppToken = saved.slackAppToken;
    bot.slackAppRefreshToken = saved.slackAppRefreshToken;
  }

  let refreshAt = 0;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> = Promise.resolve();
  const refresh = async (): Promise<void> => {
    // Each refresh token works once, so make sure a new pair can be saved before spending it.
    saveTokens(tokensFile, from, bot);
    const res = await client.oauth.v2.access({
      client_id: bot.slackClientId ?? "",
      client_secret: bot.slackClientSecret ?? "",
      grant_type: "refresh_token",
      refresh_token: bot.slackAppRefreshToken,
    });
    if (!res.access_token || !res.refresh_token || !res.expires_in) {
      throw new Error("Slack's response had no new app token");
    }
    bot.slackAppToken = res.access_token;
    bot.slackAppRefreshToken = res.refresh_token;
    saveTokens(tokensFile, from, bot);
    refreshAt = Date.now() + res.expires_in * 1000 - REFRESH_EARLY_MS;
  };
  const run = () => (inFlight = track(refresh()));
  const failed = (err: Error) => {
    if ((err as { data?: { error?: string } }).data?.error === "invalid_refresh_token") {
      // Retrying can't help, and once its app token expires the bot would drop off Slack anyway.
      stopped = true;
      log.error(
        `${bot.name}: Slack no longer accepts its refresh token, so it's disconnected. Put a new app-level token and refresh token in the config.`,
      );
      revoked();
      return;
    }
    log.error(`${bot.name}: couldn't refresh the Slack app token, trying again in 5 minutes: ${err.message}`);
  };
  const check = () => {
    timer = setTimeout(async () => {
      if (Date.now() >= refreshAt) await run().catch(failed);
      if (!stopped) check();
    }, CHECK_MS);
  };

  try {
    await run();
  } catch (err) {
    throw new Error(`couldn't refresh the Slack app token: ${(err as Error).message}`);
  }
  check();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await inFlight.catch(() => {});
  };
}

/** The Socket Mode client keeps the app token it started with; this signs its requests with the current one. */
export function withCurrentAppToken(bot: Bot): webApi.FetchFunction {
  return (url, init) =>
    fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string>), Authorization: `Bearer ${bot.slackAppToken}` } });
}
