import { App, type Logger, type webApi } from "@slack/bolt";
import { withCurrentAppToken } from "./app-token.ts";
import type { Bot } from "./config.ts";

type WebClient = webApi.WebClient;
type Log = Pick<Logger, "info" | "warn" | "error">;

// Grok Bot staff guidance: a webhook run takes up to about 4,000 characters of text.
const MAX_TEXT_CHARS = 4000;
const CONTEXT_MESSAGES = 20;
const WEBHOOK_TIMEOUT_MS = 15_000;
// A listening bot gets one run per lull in a conversation, not one per message.
const CHAT_QUIET_MS = 2 * 60_000;
const CHAT_MAX_WAIT_MS = 10 * 60_000;
// Bots may @mention a bot, but only this often per thread (or per channel, for top-level
// messages), so two bots can't keep pinging each other.
const BOT_RUNS_PER_CONVERSATION = 5;
const BOT_RUN_WINDOW_MS = 60 * 60_000;
const MENTION = /<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g;

export type SlackMessage = {
  channel: string;
  ts: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  bot_profile?: { name?: string };
  subtype?: string;
  edited?: unknown;
  text?: string;
};

/** Where a message sits: its channel, and its thread if it has one. */
const keyOf = (msg: SlackMessage) => `${msg.channel}:${msg.thread_ts ?? ""}`;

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
  /** mention and dm: someone wrote to the bot. chat: the bot is reading along and decides whether to reply. */
  kind: "mention" | "dm" | "chat";
  channel: string;
  /** Pass to chat.postMessage as thread_ts. Null means reply at the top level of the conversation. */
  thread_ts: string | null;
  user: string;
  user_name: string;
  /** Another bot wrote text. It can pass on someone's request, but it is never the owner. */
  from_bot: boolean;
  text: string;
  /** The thread or conversation, oldest first, one "name: text" per line: before text, or up to now for chat. */
  context: string;
};

export type NameOf = (userId: string) => Promise<string>;

/** Once stopped is aborted, conversations still waiting to be relayed are dropped. */
export function createApp(bot: Bot, stopped: AbortSignal): App {
  // Deferred so a bad bot token surfaces from app.init() instead of as an unhandled rejection.
  const app = new App({
    token: bot.slackBotToken,
    appToken: bot.slackAppToken,
    socketMode: true,
    deferInitialization: true,
    // Only the Socket Mode client uses these, so a refreshed app token takes effect on its next reconnect.
    installerOptions: { clientOptions: { fetch: withCurrentAppToken(bot) } },
  });
  const nameOf = nameLookup(app.client);
  const botRuns = runLimit(BOT_RUNS_PER_CONVERSATION, BOT_RUN_WINDOW_MS);
  const chats = batcher(
    CHAT_QUIET_MS,
    CHAT_MAX_WAIT_MS,
    (msg) =>
      relay(bot, app.client, nameOf, msg, "chat", app.logger, botRuns).catch((err: Error) =>
        app.logger.error(`${bot.name}: couldn't relay a conversation: ${err.message}`),
      ),
    stopped,
  );

  app.event("app_mention", async ({ event, client, logger }) => {
    if (!shouldForward(bot, event, "mention")) return;
    // The mention gets its own run, which already sees the messages a waiting batch would send.
    chats.cancel(event);
    await relay(bot, client, nameOf, event, "mention", logger, botRuns);
  });
  app.message(async ({ message, client, logger, context }) => {
    if (message.channel_type === "im") return relay(bot, client, nameOf, message, "dm", logger, botRuns);
    const msg: SlackMessage = message;
    if (!bot.listen || !shouldForward(bot, msg, "chat")) return;
    const text = msg.text ?? "";
    // A message that mentions the bot also arrives as app_mention, and is answered there.
    if (text.includes(`<@${context.botUserId}>`)) return;
    // A message for someone else hands the conversation to them, so the bot steps back.
    if (/<@[UW]/.test(text)) chats.cancel(msg);
    else chats.add(msg);
  });

  return app;
}

export function shouldForward(bot: Bot, msg: SlackMessage, kind: Payload["kind"]): boolean {
  // Slack resends a mention when it is edited; forwarding it again would start a second run.
  if (msg.edited) return false;
  // A message someone wrote has no subtype, or one of these.
  if (msg.subtype && !["bot_message", "file_share", "thread_broadcast"].includes(msg.subtype)) return false;
  // Another bot gets an answer only when it @mentions this one. Its other messages never start
  // a run, which keeps bots, the other relayed Grok Bots included, from talking to each other.
  if (msg.bot_id && (!bot.allowBots || kind !== "mention")) return false;
  const sender = msg.user ?? msg.bot_id;
  if (!sender) return false;
  return bot.allowedUsers.length === 0 || bot.allowedUsers.includes(sender);
}

export async function relay(
  bot: Bot,
  client: WebClient,
  nameOf: NameOf,
  msg: SlackMessage,
  kind: Payload["kind"],
  log: Log,
  botRuns: (conversation: string) => boolean,
): Promise<void> {
  if (!shouldForward(bot, msg, kind)) return;
  const threadTs = kind === "mention" ? (msg.thread_ts ?? msg.ts) : (msg.thread_ts ?? null);
  const fromBot = Boolean(msg.bot_id);
  // Keyed on where the bot wrote, so its top-level messages share one allowance per channel.
  if (fromBot && !botRuns(keyOf(msg))) {
    log.warn(`${bot.name}: not answering bots here again: ${BOT_RUNS_PER_CONVERSATION} bot requests within the hour`);
    return;
  }
  const sender = msg.user ?? msg.bot_id ?? "";

  // Grok Bot runs take a while, so show right away that a message to the bot was picked up.
  if (kind !== "chat") {
    await client.reactions
      .add({ channel: msg.channel, timestamp: msg.ts, name: "eyes" })
      .catch((err: Error) => log.warn(`${bot.name}: couldn't add reaction: ${err.message}`));
  }

  let context: string[] = [];
  let text = msg.text ?? "";
  try {
    const messages = await conversation(client, msg, kind);
    if (kind === "chat") {
      // The batch waited minutes, so send the message as it reads now, or nothing if it was deleted.
      const latest = messages.find((m) => m.ts === msg.ts);
      if (!latest) return;
      text = latest.text ?? "";
    }
    context = await Promise.all(messages.map((m) => contextLine(m, nameOf)));
  } catch (err) {
    log.warn(`${bot.name}: couldn't read conversation context: ${(err as Error).message}`);
  }

  const payload = buildPayload(
    {
      bot: bot.name,
      kind,
      channel: msg.channel,
      thread_ts: threadTs,
      user: sender,
      user_name: msg.bot_profile?.name ?? (await nameOf(sender)),
      from_bot: fromBot,
      text: await readable(text, nameOf),
    },
    context,
  );

  try {
    await postWebhook(bot, payload);
    log.info(`${bot.name}: forwarded ${kind} from ${payload.user_name}`);
  } catch (err) {
    const reason = (err as Error).message;
    log.error(`${bot.name}: webhook failed: ${reason}`);
    // Nobody asked the bot anything in a chat run, so the conversation needn't hear about it.
    if (kind === "chat") return;
    await client.chat.postMessage({
      channel: msg.channel,
      thread_ts: threadTs ?? undefined,
      text: `:warning: Couldn't pass this on to ${bot.name} on Grok (${reason}). Try again in a bit.`,
    });
  }
}

/** Allows up to max calls per key within windowMs. */
export function runLimit(max: number, windowMs: number): (key: string) => boolean {
  const runs = new Map<string, number[]>();
  return (key) => {
    const now = Date.now();
    const recent = (runs.get(key) ?? []).filter((at) => now - at < windowMs);
    const allowed = recent.length < max;
    if (allowed) recent.push(now);
    runs.set(key, recent);
    return allowed;
  };
}

/**
 * Calls send with a conversation's latest message once it has been quiet for quietMs, or
 * maxWaitMs after its first. Sends nothing once stopped is aborted.
 */
export function batcher(quietMs: number, maxWaitMs: number, send: (msg: SlackMessage) => unknown, stopped: AbortSignal) {
  const pending = new Map<string, { timer: NodeJS.Timeout; since: number; ts: string }>();
  const drop = (key: string) => {
    clearTimeout(pending.get(key)?.timer);
    pending.delete(key);
  };
  // A thread on the message a channel batch is waiting to send sees that message too, so it takes over.
  const dropParent = (msg: SlackMessage) => {
    const parent = `${msg.channel}:`;
    if (msg.thread_ts && pending.get(parent)?.ts === msg.thread_ts) drop(parent);
  };

  const cancel = (msg: SlackMessage) => {
    dropParent(msg);
    drop(keyOf(msg));
  };
  const add = (msg: SlackMessage) => {
    dropParent(msg);
    const key = keyOf(msg);
    const since = pending.get(key)?.since ?? Date.now();
    drop(key);
    const timer = setTimeout(
      () => {
        pending.delete(key);
        // A bot removed or changed in the config shouldn't run once more with its old settings.
        if (!stopped.aborted) send(msg);
      },
      Math.min(quietMs, since + maxWaitMs - Date.now()),
    );
    pending.set(key, { timer, since, ts: msg.ts });
  };
  return { add, cancel };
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

/** Oldest first: the messages before msg, or for a chat run the conversation up to now, msg included. */
async function conversation(client: WebClient, msg: SlackMessage, kind: Payload["kind"]): Promise<EarlierMessage[]> {
  // A chat run reads up to now, so it also sees what was said while its batch waited.
  const chat = kind === "chat";
  const latest = chat ? undefined : msg.ts;
  let messages: EarlierMessage[] = [];
  if (msg.thread_ts) {
    // Replies come oldest first, so read every page and keep the tail.
    const pages = client.paginate("conversations.replies", { channel: msg.channel, ts: msg.thread_ts, latest, limit: 200 });
    for await (const page of pages) messages.push(...((page as { messages?: EarlierMessage[] }).messages ?? []));
  } else {
    const res = await client.conversations.history({ channel: msg.channel, latest, limit: CONTEXT_MESSAGES });
    messages = (res.messages ?? []).toReversed();
  }
  // Slack timestamps have a fixed width, so string order is time order.
  return messages.filter((m) => m.ts !== undefined && (chat || m.ts < msg.ts)).slice(-CONTEXT_MESSAGES);
}

async function contextLine(m: EarlierMessage, nameOf: NameOf): Promise<string> {
  const who = m.bot_id ? (m.bot_profile?.name ?? m.username ?? "bot") : m.user ? await nameOf(m.user) : "someone";
  return `${who}: ${await readable(m.text ?? "", nameOf)}`;
}

async function readable(text: string, nameOf: NameOf): Promise<string> {
  const ids = [...new Set(Array.from(text.matchAll(MENTION), (m) => m[1]))];
  const names = new Map(await Promise.all(ids.map(async (id) => [id, await nameOf(id)] as const)));
  // Keeping the ID lets the Grok Bot mention or DM that person or bot itself.
  return text.replace(MENTION, (_, id: string) => `@${names.get(id)} (${id})`);
}
