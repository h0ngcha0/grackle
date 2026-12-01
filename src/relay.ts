import { App, type Logger, type webApi } from "@slack/bolt";
import type { Bot } from "./config.ts";

type WebClient = webApi.WebClient;
type Log = Pick<Logger, "info" | "warn" | "error">;

// Grok Bot staff guidance: a webhook run takes up to about 4,000 characters of text.
const MAX_TEXT_CHARS = 4000;
const CONTEXT_MESSAGES = 20;
const WEBHOOK_TIMEOUT_MS = 15_000;
const MENTION = /<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g;

export type SlackMessage = {
  channel: string;
  ts: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
  edited?: unknown;
  text?: string;
};

type EarlierMessage = {
  ts?: string;
  user?: string;
  bot_id?: string;
  bot_profile?: { name?: string };
  username?: string;
  text?: string;
};

export type Payload = {
  bot: string;
  kind: "mention" | "dm";
  channel: string;
  /** Pass to chat.postMessage as thread_ts. Null means reply at the top level of the DM. */
  thread_ts: string | null;
  user: string;
  user_name: string;
  text: string;
  /** Earlier messages in the thread or conversation, oldest first, one "name: text" per line. */
  context: string;
};

export type NameOf = (userId: string) => Promise<string>;

export function createApp(bot: Bot): App {
  // Deferred so a bad bot token surfaces from app.init() instead of as an unhandled rejection.
  const app = new App({
    token: bot.slackBotToken,
    appToken: bot.slackAppToken,
    socketMode: true,
    deferInitialization: true,
  });
  const nameOf = nameLookup(app.client);

  app.event("app_mention", async ({ event, client, logger }) => {
    await relay(bot, client, nameOf, event, "mention", logger);
  });
  // Channel messages only reach the bot through app_mention; here we only take DMs.
  app.message(async ({ message, client, logger }) => {
    if (message.channel_type === "im") await relay(bot, client, nameOf, message, "dm", logger);
  });

  return app;
}

export function shouldForward(bot: Bot, msg: SlackMessage): msg is SlackMessage & { user: string } {
  // Ignoring bots, including the other relayed Grok Bots, keeps them from talking to each other forever.
  if (!msg.user || msg.bot_id) return false;
  // Slack resends a mention when it is edited; forwarding it again would start a second run.
  if (msg.edited) return false;
  // A person's message has no subtype, or one of these two.
  if (msg.subtype && msg.subtype !== "file_share" && msg.subtype !== "thread_broadcast") return false;
  return bot.allowedUsers.length === 0 || bot.allowedUsers.includes(msg.user);
}

export async function relay(
  bot: Bot,
  client: WebClient,
  nameOf: NameOf,
  msg: SlackMessage,
  kind: Payload["kind"],
  log: Log,
): Promise<void> {
  if (!shouldForward(bot, msg)) return;
  const threadTs = kind === "mention" ? (msg.thread_ts ?? msg.ts) : (msg.thread_ts ?? null);

  // Grok Bot runs take a while, so show right away that the message was picked up.
  await client.reactions
    .add({ channel: msg.channel, timestamp: msg.ts, name: "eyes" })
    .catch((err: Error) => log.warn(`${bot.name}: couldn't add reaction: ${err.message}`));

  let context: string[] = [];
  try {
    const earlier = await earlierMessages(client, msg);
    context = await Promise.all(earlier.map((m) => contextLine(m, nameOf)));
  } catch (err) {
    log.warn(`${bot.name}: couldn't read conversation context: ${(err as Error).message}`);
  }

  const payload = buildPayload(
    {
      bot: bot.name,
      kind,
      channel: msg.channel,
      thread_ts: threadTs,
      user: msg.user,
      user_name: await nameOf(msg.user),
      text: await readable(msg.text ?? "", nameOf),
    },
    context,
  );

  try {
    await postWebhook(bot, payload);
    log.info(`${bot.name}: forwarded ${kind} from ${payload.user_name}`);
  } catch (err) {
    const reason = (err as Error).message;
    log.error(`${bot.name}: webhook failed: ${reason}`);
    await client.chat.postMessage({
      channel: msg.channel,
      thread_ts: threadTs ?? undefined,
      text: `:warning: Couldn't pass this on to ${bot.name} on Grok (${reason}). Try again in a bit.`,
    });
  }
}

/** Keeps the newest context lines that fit next to the message text. */
export function buildPayload(fields: Omit<Payload, "context">, contextLines: string[]): Payload {
  const text = fields.text.slice(0, MAX_TEXT_CHARS);
  let budget = MAX_TEXT_CHARS - text.length;
  let start = contextLines.length;
  while (start > 0 && contextLines[start - 1].length + 1 <= budget) {
    start--;
    budget -= contextLines[start].length + 1;
  }
  let context = contextLines.slice(start).join("\n");
  // A newest message too long to fit on its own, like a pasted log, is cut instead of dropped.
  if (start === contextLines.length && start > 0) context = contextLines[start - 1].slice(0, budget);
  return { ...fields, text, context };
}

export async function postWebhook(bot: Bot, payload: Payload): Promise<void> {
  const res = await fetch(bot.webhookUrl, {
    method: "POST",
    headers: { authorization: `Bearer ${bot.webhookKey}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = (await res.text()).slice(0, 200);
    throw new Error(`HTTP ${res.status}${body ? `: ${body}` : ""}`);
  }
}

export function nameLookup(client: WebClient): NameOf {
  const names = new Map<string, Promise<string>>();
  return (id) => {
    let name = names.get(id);
    if (!name) {
      name = client.users.info({ user: id }).then(
        ({ user }) => user?.profile?.display_name || user?.real_name || user?.name || id,
        () => {
          names.delete(id);
          return id;
        },
      );
      names.set(id, name);
    }
    return name;
  };
}

async function earlierMessages(client: WebClient, msg: SlackMessage): Promise<EarlierMessage[]> {
  let messages: EarlierMessage[] = [];
  if (msg.thread_ts) {
    // Replies come oldest first, so read every page up to the mention and keep the tail.
    const pages = client.paginate("conversations.replies", { channel: msg.channel, ts: msg.thread_ts, latest: msg.ts, limit: 200 });
    for await (const page of pages) messages.push(...((page as { messages?: EarlierMessage[] }).messages ?? []));
  } else {
    const res = await client.conversations.history({ channel: msg.channel, latest: msg.ts, limit: CONTEXT_MESSAGES });
    messages = (res.messages ?? []).toReversed();
  }
  // Slack timestamps have a fixed width, so string order is time order.
  return messages.filter((m) => m.ts !== undefined && m.ts < msg.ts).slice(-CONTEXT_MESSAGES);
}

async function contextLine(m: EarlierMessage, nameOf: NameOf): Promise<string> {
  const who = m.bot_id ? (m.bot_profile?.name ?? m.username ?? "bot") : m.user ? await nameOf(m.user) : "someone";
  return `${who}: ${await readable(m.text ?? "", nameOf)}`;
}

async function readable(text: string, nameOf: NameOf): Promise<string> {
  const ids = [...new Set(Array.from(text.matchAll(MENTION), (m) => m[1]))];
  const names = new Map(await Promise.all(ids.map(async (id) => [id, await nameOf(id)] as const)));
  return text.replace(MENTION, (_, id: string) => `@${names.get(id)}`);
}
