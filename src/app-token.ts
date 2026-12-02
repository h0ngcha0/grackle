import { type Logger, webApi } from "@slack/bolt";
import { type Bot, saveAppTokens } from "./config.ts";

type Log = Pick<Logger, "error">;
type OAuth = Pick<webApi.WebClient, "oauth">;

// Refresh an hour before the 12-hour token expires. Timers pause while the computer sleeps, so
// rather than wait 11 hours on one timer, check the clock every few minutes. That also retries
// a failed refresh.
const REFRESH_EARLY_MS = 60 * 60_000;
const CHECK_MS = 5 * 60_000;

/** Settles once no refresh is in flight, so shutdown can wait for a newly issued pair to be saved. */
export let refreshing: Promise<unknown> = Promise.resolve();
const track = <T>(refresh: Promise<T>): Promise<T> => {
  refreshing = Promise.allSettled([refreshing, refresh]);
  return refresh;
};

/**
 * Swaps a rotating app-level token for a new one now, then keeps doing so before each one
 * expires. Rejects if the first refresh fails, so a bad refresh token stops the relay at start.
 */
export async function keepAppTokenFresh(
  bot: Bot,
  configPath: string,
  log: Log,
  // No retries: a retried request could spend the one-time refresh token twice.
  client: OAuth = new webApi.WebClient(undefined, { retryConfig: { retries: 0 }, timeout: 15_000 }),
): Promise<void> {
  let refreshAt = 0;
  const refresh = async (): Promise<void> => {
    // Each refresh token works once, so make sure a new pair can be saved before spending it.
    const spending = bot.slackAppRefreshToken;
    saveAppTokens(configPath, bot, spending);
    const res = await client.oauth.v2.access({
      client_id: bot.slackClientId ?? "",
      client_secret: bot.slackClientSecret ?? "",
      grant_type: "refresh_token",
      refresh_token: spending,
    });
    if (!res.access_token || !res.refresh_token || !res.expires_in) {
      throw new Error("Slack's response had no new app token");
    }
    bot.slackAppToken = res.access_token;
    bot.slackAppRefreshToken = res.refresh_token;
    saveAppTokens(configPath, bot, spending);
    refreshAt = Date.now() + res.expires_in * 1000 - REFRESH_EARLY_MS;
  };
  const failed = (err: Error) => {
    if ((err as { data?: { error?: string } }).data?.error === "invalid_refresh_token") {
      // Another copy of the relay may have used it. A restart loads the newest pair from the config.
      log.error(`${bot.name}: Slack no longer accepts the saved refresh token, so the bot would drop off Slack. Exiting.`);
      process.exit(1);
    }
    log.error(`${bot.name}: couldn't refresh the Slack app token, trying again in 5 minutes: ${err.message}`);
  };
  const check = () =>
    setTimeout(async () => {
      if (Date.now() >= refreshAt) await track(refresh()).catch(failed);
      check();
    }, CHECK_MS);

  try {
    await track(refresh());
  } catch (err) {
    throw new Error(`couldn't refresh the Slack app token: ${(err as Error).message}`);
  }
  check();
}

/** The Socket Mode client keeps the app token it started with; this signs its requests with the current one. */
export function withCurrentAppToken(bot: Bot): webApi.FetchFunction {
  return (url, init) =>
    fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string>), Authorization: `Bearer ${bot.slackAppToken}` } });
}
