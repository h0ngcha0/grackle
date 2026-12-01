import { readFileSync } from "node:fs";

export type Bot = {
  name: string;
  slackBotToken: string;
  slackAppToken: string;
  webhookUrl: string;
  webhookKey: string;
  /** Slack user IDs allowed to talk to this bot. Empty means everyone in the workspace. */
  allowedUsers: string[];
  /** Read along in its channels and group DMs and decide when to speak up, not only when mentioned. */
  listen: boolean;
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
    if (typeof value === "string" && value.startsWith("xoxe.")) {
      throw new Error(
        `${where}.${key} is a rotating Slack token, which expires after 12 hours. Turn off token rotation for the Slack app and create a new token.`,
      );
    }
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

  return {
    name: string("name"),
    slackBotToken: string("slackBotToken", "xoxb-"),
    slackAppToken: string("slackAppToken", "xapp-"),
    webhookUrl: string("webhookUrl", "https://"),
    webhookKey: string("webhookKey"),
    allowedUsers,
    listen,
  };
}
