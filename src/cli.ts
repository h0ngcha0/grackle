import { watchFile } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { keepAppTokenFresh, refreshing, tokensFileFor } from "./app-token.ts";
import { type Bot, loadConfig } from "./config.ts";
import { createApp } from "./relay.ts";
import { runBots } from "./run-bots.ts";

const USAGE = `Usage: npm start -- [--config bots.json]

Connects every bot in the config to Slack and relays its @mentions, DMs and,
for bots with "listen", conversations in its channels and group DMs to that
bot's Grok Bot webhook routine. Bots added to, changed in or removed from the
config while it runs are connected, reconnected or disconnected.`;

// How often to look for changes to the config, and to retry bots that couldn't connect.
const WATCH_MS = 2_000;
const RETRY_MS = 5 * 60_000;
// Socket Mode retries some refusals, like a revoked app token, forever, and Bolt retries a
// failing auth.test for half an hour. Give up on the bot instead, so it doesn't hold up changes
// to the others.
const START_MS = 60_000;

const { values } = parseArgs({
  options: {
    config: { type: "string", short: "c", default: "bots.json" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

// As PID 1 in a container, Node gets no default signal handling, so `docker stop` would hang.
// Wait a moment for a token refresh in flight, so its new pair is saved. Docker kills after 10 seconds.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => void Promise.race([refreshing, sleep(5_000)]).then(() => process.exit(0)));
}

// A config that can't be read at start is a setup mistake. Later ones leave the bots running.
try {
  loadConfig(values.config);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const tokensFile = tokensFileFor(values.config);

async function connect(bot: Bot): Promise<() => Promise<void>> {
  const stopped = new AbortController();
  const app = createApp(bot, stopped.signal);
  // A refresh token Slack refuses for good keeps the bot off until its tokens change in the config.
  const stopRefreshing = bot.slackAppRefreshToken ? await keepAppTokenFresh(bot, tokensFile, console, () => void app.stop()) : async () => {};
  const disconnect = async () => {
    stopped.abort();
    await stopRefreshing();
    await app.stop();
  };
  try {
    const timeout = sleep(START_MS, undefined, { ref: false }).then(() => {
      throw new Error("Slack didn't open a connection within a minute");
    });
    // A bot given up on mustn't start once a slow init finishes, or it would open a connection nobody tracks.
    const start = app.init().then(() => (stopped.signal.aborted ? undefined : app.start()));
    await Promise.race([start, timeout]);
  } catch (err) {
    // Stopping ends Socket Mode's waits between reconnects. A request it's already retrying keeps
    // going until Slack answers, then stops without connecting.
    await disconnect();
    throw err;
  }
  return disconnect;
}

const sync = runBots(values.config, connect, console);
// Watch before the first sync, so a change saved while it connects isn't missed.
watchFile(values.config, { interval: WATCH_MS }, () => void sync());
setInterval(() => void sync(), RETRY_MS);
void sync();
