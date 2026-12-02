import { existsSync, readFileSync, writeFileSync } from "node:fs";

export type Bot = {
  name: string;
  slackBotToken: string;
  slackAppToken: string;
  /** Only for a rotating app-level token (xoxe.xapp-), which the relay refreshes with these. */
  slackAppRefreshToken?: string;
  slackClientId?: string;
  slackClientSecret?: string;
  webhookUrl: string;
  webhookKey: string;
  /** Slack user IDs allowed to talk to this bot. Empty means everyone in the workspace. */
  allowedUsers: string[];
  /** Read along in its channels and group DMs and decide when to speak up, not only when mentioned. */
  listen: boolean;
  /** Answer other bots that @mention it. */
  allowBots: boolean;
};

export function loadConfig(path: string): Bot[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`Can't read config ${path}: ${(err as Error).message}`);
  }
  return parseConfig(raw);
}

export function parseConfig(raw: unknown): Bot[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("Config must be a non-empty JSON array of bots");
  }
  const bots = raw.map(parseBot);
  const names = new Set<string>();
  for (const bot of bots) {
    if (names.has(bot.name)) throw new Error(`Duplicate bot name "${bot.name}"`);
    names.add(bot.name);
  }
  return bots;
}

function parseBot(entry: unknown, index: number): Bot {
  const where = `bots[${index}]`;
  if (typeof entry !== "object" || entry === null) throw new Error(`${where} must be an object`);
  const fields = entry as Record<string, unknown>;

  // The prefixes catch the most common setup mistake: pasting the wrong token or URL.
  const string = (key: string, prefix = ""): string => {
    const value = fields[key];
    if (typeof value !== "string" || !value.startsWith(prefix) || value.length === prefix.length) {
      throw new Error(`${where}.${key} must be a string${prefix ? ` starting with "${prefix}"` : ""}`);
    }
    return value;
  };

  const allowedUsers = fields.allowedUsers ?? [];
  if (!Array.isArray(allowedUsers) || !allowedUsers.every((id) => typeof id === "string")) {
    throw new Error(`${where}.allowedUsers must be an array of Slack user IDs`);
  }
  const listen = fields.listen ?? false;
  if (typeof listen !== "boolean") throw new Error(`${where}.listen must be true or false`);
  const allowBots = fields.allowBots ?? true;
  if (typeof allowBots !== "boolean") throw new Error(`${where}.allowBots must be true or false`);
  if (String(fields.slackBotToken).startsWith("xoxe.")) {
    throw new Error(
      `${where}.slackBotToken is a rotating token, which the relay can't refresh. Create the Slack app from slack-app-manifest.yaml, which keeps bot token rotation off.`,
    );
  }
  // A rotating app-level token expires every 12 hours, so the relay needs what it takes to refresh it.
  const rotating = String(fields.slackAppToken).startsWith("xoxe.");

  return {
    name: string("name"),
    slackBotToken: string("slackBotToken", "xoxb-"),
    slackAppToken: string("slackAppToken", rotating ? "xoxe.xapp-" : "xapp-"),
    ...(rotating && {
      slackAppRefreshToken: string("slackAppRefreshToken", "xoxe-"),
      slackClientId: string("slackClientId"),
      slackClientSecret: string("slackClientSecret"),
    }),
    webhookUrl: string("webhookUrl", "https://"),
    webhookKey: string("webhookKey"),
    allowedUsers,
    listen,
    allowBots,
  };
}

/** Adds a bot to the config file, or replaces the entry with its name, keeping the other bots as they are. */
export function saveBot(path: string, bot: Bot): void {
  const bots: unknown[] = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : [];
  const index = bots.findIndex((b) => (b as { name?: unknown }).name === bot.name);
  if (index === -1) bots.push(bot);
  else bots[index] = bot;
  parseConfig(bots);
  // The file holds secrets, so only its owner may read a newly created one.
  writeFileSync(path, `${JSON.stringify(bots, null, 2)}\n`, { mode: 0o600 });
}

/**
 * Writes a bot's new app-level token pair back to the config, since each refresh token works
 * only once. Refuses if the entry no longer holds `previous`, so a bot replaced since the relay
 * started, by `npm run add-bot` or by hand, isn't overwritten with the old app's tokens.
 */
export function saveAppTokens(path: string, bot: Bot, previous: string | undefined): void {
  const bots = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>[];
  const entry = bots.find((b) => b.name === bot.name);
  if (!entry) throw new Error(`Can't save ${bot.name}'s new Slack app token: it's no longer in ${path}`);
  if (entry.slackAppRefreshToken !== previous) {
    throw new Error(`${bot.name}'s app token in ${path} changed since the relay started. Restart the relay to use it.`);
  }
  entry.slackAppToken = bot.slackAppToken;
  entry.slackAppRefreshToken = bot.slackAppRefreshToken;
  writeFileSync(path, `${JSON.stringify(bots, null, 2)}\n`);
}
