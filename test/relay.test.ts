import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import type { webApi } from "@slack/bolt";
import type { Bot } from "../src/config.ts";
import { batcher, buildPayload, nameLookup, type Payload, relay, runLimit, shouldForward, type SlackMessage } from "../src/relay.ts";

const NAMES: Record<string, string> = { U1: "Jane", U2: "Bob", UALLEN: "Allen" };
const quiet = { info() {}, warn() {}, error() {} };

const bot: Bot = {
  name: "Allen",
  slackBotToken: "xoxb-1",
  slackAppToken: "xapp-1",
  webhookUrl: "",
  webhookKey: "secret",
  allowedUsers: [],
  listen: false,
  allowBots: true,
};

function fakeSlack(earlier: object[]) {
  const posts: object[] = [];
  const reactions: object[] = [];
  const pages: unknown[][] = [];
  const client = {
    reactions: { add: async (args: object) => reactions.push(args) },
    chat: { postMessage: async (args: object) => posts.push(args) },
    users: { info: async ({ user }: { user: string }) => ({ user: { profile: { display_name: NAMES[user] } } }) },
    conversations: { history: async () => ({ messages: earlier }) },
    async *paginate(method: string, args: object) {
      pages.push([method, args]);
      yield { messages: earlier };
    },
  } as unknown as webApi.WebClient;
  return { client, posts, reactions, pages };
}

async function fakeWebhook(t: TestContext, status = 200) {
  const requests: { headers: IncomingHttpHeaders; body: unknown }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      requests.push({ headers: req.headers, body: JSON.parse(body) });
      res.writeHead(status).end(status === 200 ? "" : "Automation run rate limit exceeded");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`, requests };
}

async function send(client: webApi.WebClient, url: string, msg: SlackMessage, kind: Payload["kind"], botRuns = runLimit(5, 3_600_000)) {
  await relay({ ...bot, webhookUrl: url }, client, nameLookup(client), msg, kind, quiet, botRuns);
}

const thread = [
  { ts: "1730000000.000100", user: "U2", text: "<@U1> can you check the numbers?" },
  { ts: "1730000000.000200", bot_id: "B9", bot_profile: { name: "Simon" }, text: "Numbers look fine" },
  { ts: "1730000000.000300", user: "U1", text: "<@UALLEN> what do you think?" },
  { ts: "1730000000.000400", user: "U2", text: "posted after the mention" },
];
const mention = { channel: "C1", ts: "1730000000.000300", thread_ts: "1730000000.000100", user: "U1", text: "<@UALLEN> what do you think?" };

test("forwards people, not edits, and respects allowedUsers", () => {
  const msg = { channel: "C1", ts: "1.0", user: "U1", text: "hi" };
  assert.equal(shouldForward(bot, msg, "dm"), true);
  assert.equal(shouldForward(bot, { ...msg, subtype: "message_changed" }, "dm"), false);
  assert.equal(shouldForward(bot, { ...msg, edited: { user: "U1", ts: "1.1" } }, "mention"), false);
  assert.equal(shouldForward(bot, { ...msg, subtype: "file_share" }, "dm"), true);
  assert.equal(shouldForward(bot, { ...msg, subtype: "thread_broadcast" }, "chat"), true);
  assert.equal(shouldForward({ ...bot, allowedUsers: ["U2"] }, msg, "mention"), false);
});

test("forwards another bot only when it @mentions this one, and allowBots and allowedUsers let it", () => {
  const fromBot = { channel: "C1", ts: "1.0", user: "UJIM", bot_id: "BJIM", text: "<@UALLEN> book a ticket" };
  assert.equal(shouldForward(bot, fromBot, "mention"), true);
  assert.equal(shouldForward(bot, { ...fromBot, subtype: "thread_broadcast" }, "mention"), true);
  assert.equal(shouldForward({ ...bot, allowedUsers: ["U1"] }, fromBot, "mention"), false);
  assert.equal(shouldForward({ ...bot, allowedUsers: ["U1", "UJIM"] }, fromBot, "mention"), true);
  assert.equal(shouldForward(bot, fromBot, "dm"), false);
  assert.equal(shouldForward(bot, fromBot, "chat"), false);
  assert.equal(shouldForward({ ...bot, allowBots: false }, fromBot, "mention"), false);
});

test("buildPayload keeps the newest context that fits in 4,000 characters", () => {
  const fields = { bot: "Allen", kind: "mention" as const, channel: "C1", thread_ts: "1.0", user: "U1", user_name: "Jane", from_bot: false, text: "q".repeat(1000) };
  const lines = [`old: ${"a".repeat(1500)}`, `mid: ${"b".repeat(1500)}`, `new: ${"c".repeat(1000)}`];
  assert.equal(buildPayload(fields, lines).context, `${lines[1]}\n${lines[2]}`);

  const pastedLog = `Bob: ${"l".repeat(5000)}`;
  assert.equal(buildPayload(fields, ["old: hi", pastedLog]).context, pastedLog.slice(0, 3000));

  const long = buildPayload({ ...fields, text: "x".repeat(5000) }, lines);
  assert.equal(long.text.length, 4000);
  assert.equal(long.context, "");
});

test("forwards a thread mention with readable names and earlier thread messages", async (t) => {
  const webhook = await fakeWebhook(t);
  const slack = fakeSlack(thread);
  await send(slack.client, webhook.url, mention, "mention");

  assert.equal(webhook.requests.length, 1);
  assert.equal(webhook.requests[0].headers.authorization, "Bearer secret");
  assert.deepEqual(webhook.requests[0].body, {
    bot: "Allen",
    kind: "mention",
    channel: "C1",
    thread_ts: "1730000000.000100",
    user: "U1",
    user_name: "Jane",
    from_bot: false,
    text: "@Allen (UALLEN) what do you think?",
    context: "Bob: @Jane (U1) can you check the numbers?\nSimon: Numbers look fine",
  });
  assert.deepEqual(slack.pages, [
    ["conversations.replies", { channel: "C1", ts: "1730000000.000100", latest: "1730000000.000300", limit: 200 }],
  ]);
  assert.deepEqual(slack.reactions, [{ channel: "C1", timestamp: "1730000000.000300", name: "eyes" }]);
  assert.deepEqual(slack.posts, []);
});

test("forwards a top-level DM with the conversation oldest first and no thread", async (t) => {
  const webhook = await fakeWebhook(t);
  const newestFirst = [
    { ts: "1730000000.000200", bot_id: "B1", bot_profile: { name: "Allen" }, text: "Morning!" },
    { ts: "1730000000.000100", user: "U1", text: "Hi Allen" },
  ];
  const slack = fakeSlack(newestFirst);
  await send(slack.client, webhook.url, { channel: "D1", ts: "1730000000.000300", user: "U1", text: "Any news?" }, "dm");

  const body = webhook.requests[0].body as { thread_ts: unknown; context: string };
  assert.equal(body.thread_ts, null);
  assert.equal(body.context, "Jane: Hi Allen\nAllen: Morning!");
});

test("answers a bot's mention as from_bot, at most 5 times per conversation within the hour", async (t) => {
  const webhook = await fakeWebhook(t);
  const slack = fakeSlack([]);
  const botRuns = runLimit(5, 3_600_000);
  const fromJim = (ts: string, thread_ts?: string) => ({
    channel: "C1",
    ts,
    thread_ts,
    user: "UJIM",
    bot_id: "BJIM",
    bot_profile: { name: "Jim" },
    text: "<@UALLEN> thanks!",
  });

  // Six top-level mentions, each its own thread to reply in, still share the channel's allowance.
  for (let i = 1; i <= 6; i++) await send(slack.client, webhook.url, fromJim(`1.${i}`), "mention", botRuns);
  await send(slack.client, webhook.url, fromJim("2.1", "2.0"), "mention", botRuns);

  assert.equal(webhook.requests.length, 6);
  const first = webhook.requests[0].body as { user: string; user_name: string; from_bot: boolean; thread_ts: string };
  assert.deepEqual([first.user, first.user_name, first.from_bot, first.thread_ts], ["UJIM", "Jim", true, "1.1"]);
  assert.equal((webhook.requests[5].body as { thread_ts: string }).thread_ts, "2.0");
});

test("runLimit forgets calls older than its window", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const allow = runLimit(2, 60_000);
  assert.deepEqual([allow("a"), allow("a"), allow("a"), allow("b")], [true, true, false, true]);
  t.mock.timers.tick(60_000);
  assert.equal(allow("a"), true);
});

test("tells the thread when the Grok Bot webhook fails", async (t) => {
  const webhook = await fakeWebhook(t, 429);
  const slack = fakeSlack(thread);
  await send(slack.client, webhook.url, mention, "mention");

  assert.equal(slack.posts.length, 1);
  const post = slack.posts[0] as { channel: string; thread_ts: string; text: string };
  assert.equal(post.channel, "C1");
  assert.equal(post.thread_ts, "1730000000.000100");
  assert.match(post.text, /Couldn't pass this on to Allen on Grok \(HTTP 429: Automation run rate limit exceeded\)/);
});

test("sends a chat run with the conversation up to now, without a reaction or a failure post", async (t) => {
  const webhook = await fakeWebhook(t, 429);
  const newestFirst = [
    { ts: "1730000000.000300", bot_id: "B9", bot_profile: { name: "Simon" }, text: "Try Acme Law" },
    { ts: "1730000000.000200", user: "U1", text: "Any recs? It's for a deal", edited: { user: "U1", ts: "1730000000.000250" } },
    { ts: "1730000000.000100", user: "U2", text: "Who knows a good lawyer?" },
  ];
  const slack = fakeSlack(newestFirst);
  await send(slack.client, webhook.url, { channel: "G1", ts: "1730000000.000200", user: "U1", text: "Any recs?" }, "chat");

  const body = webhook.requests[0].body as { kind: string; thread_ts: unknown; text: string; context: string };
  assert.equal(body.kind, "chat");
  assert.equal(body.thread_ts, null);
  assert.equal(body.text, "Any recs? It's for a deal");
  assert.equal(body.context, "Bob: Who knows a good lawyer?\nJane: Any recs? It's for a deal\nSimon: Try Acme Law");
  assert.deepEqual(slack.reactions, []);
  assert.deepEqual(slack.posts, []);
});

test("skips a chat run whose message was deleted while it waited", async (t) => {
  const webhook = await fakeWebhook(t);
  const slack = fakeSlack([{ ts: "1730000000.000100", user: "U2", text: "Who knows a good lawyer?" }]);
  await send(slack.client, webhook.url, { channel: "G1", ts: "1730000000.000200", user: "U1", text: "Any recs?" }, "chat");
  assert.equal(webhook.requests.length, 0);
});

const running = new AbortController().signal;

test("batches a conversation until it goes quiet, but no longer than the max wait", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const sent: string[] = [];
  const chats = batcher(120_000, 600_000, (msg) => sent.push(msg.ts), running);
  const msg = (ts: string) => ({ channel: "C1", ts, user: "U1" });

  chats.add(msg("1"));
  t.mock.timers.tick(60_000);
  chats.add(msg("2"));
  t.mock.timers.tick(119_999);
  assert.deepEqual(sent, []);
  t.mock.timers.tick(1);
  assert.deepEqual(sent, ["2"]);

  // A message every minute never leaves two quiet minutes, so the max wait sends the batch.
  for (let i = 0; i < 10; i++) {
    chats.add(msg(`busy${i}`));
    t.mock.timers.tick(60_000);
  }
  assert.deepEqual(sent, ["2", "busy9"]);
});

test("batches threads separately, but a thread on the waiting message takes it over", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const sent: string[] = [];
  const chats = batcher(120_000, 600_000, (msg) => sent.push(msg.ts), running);

  chats.add({ channel: "C1", ts: "1", user: "U1" });
  chats.add({ channel: "C1", ts: "2", user: "U1" });
  chats.add({ channel: "C1", ts: "3", thread_ts: "1", user: "U1" });
  t.mock.timers.tick(120_000);
  assert.deepEqual(sent.toSorted(), ["2", "3"]);

  chats.add({ channel: "C1", ts: "4", user: "U1" });
  chats.add({ channel: "C1", ts: "5", thread_ts: "4", user: "U1" });
  t.mock.timers.tick(120_000);
  assert.deepEqual(sent.toSorted(), ["2", "3", "5"]);
});

test("drops a batch when the bot is mentioned in it, or in a thread on its waiting message, or once the bot is stopped", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const sent: string[] = [];
  const stopped = new AbortController();
  const chats = batcher(120_000, 600_000, (msg) => sent.push(msg.ts), stopped.signal);

  chats.add({ channel: "C1", ts: "1", user: "U1" });
  chats.cancel({ channel: "C1", ts: "2", user: "U1" });
  chats.add({ channel: "C2", ts: "3", user: "U1" });
  chats.cancel({ channel: "C2", ts: "4", thread_ts: "3", user: "U1" });
  chats.add({ channel: "C3", ts: "5", user: "U1" });
  stopped.abort();
  t.mock.timers.tick(600_000);
  assert.deepEqual(sent, []);
});
