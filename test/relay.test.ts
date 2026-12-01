import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import type { webApi } from "@slack/bolt";
import type { Bot } from "../src/config.ts";
import { buildPayload, nameLookup, relay, shouldForward, type SlackMessage } from "../src/relay.ts";

const NAMES: Record<string, string> = { U1: "Jane", U2: "Bob", UALLEN: "Allen" };
const quiet = { info() {}, warn() {}, error() {} };

const bot: Bot = {
  name: "Allen",
  slackBotToken: "xoxb-1",
  slackAppToken: "xapp-1",
  webhookUrl: "",
  webhookKey: "secret",
  allowedUsers: [],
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

async function send(client: webApi.WebClient, url: string, msg: SlackMessage, kind: "mention" | "dm") {
  await relay({ ...bot, webhookUrl: url }, client, nameLookup(client), msg, kind, quiet);
}

const thread = [
  { ts: "1730000000.000100", user: "U2", text: "<@U1> can you check the numbers?" },
  { ts: "1730000000.000200", bot_id: "B9", bot_profile: { name: "Simon" }, text: "Numbers look fine" },
  { ts: "1730000000.000300", user: "U1", text: "<@UALLEN> what do you think?" },
  { ts: "1730000000.000400", user: "U2", text: "posted after the mention" },
];
const mention = { channel: "C1", ts: "1730000000.000300", thread_ts: "1730000000.000100", user: "U1", text: "<@UALLEN> what do you think?" };

test("forwards people, not bots or edits, and respects allowedUsers", () => {
  const msg = { channel: "C1", ts: "1.0", user: "U1", text: "hi" };
  assert.equal(shouldForward(bot, msg), true);
  assert.equal(shouldForward(bot, { ...msg, bot_id: "B1" }), false);
  assert.equal(shouldForward(bot, { ...msg, subtype: "message_changed" }), false);
  assert.equal(shouldForward(bot, { ...msg, edited: { user: "U1", ts: "1.1" } }), false);
  assert.equal(shouldForward(bot, { ...msg, subtype: "file_share" }), true);
  assert.equal(shouldForward(bot, { ...msg, subtype: "thread_broadcast" }), true);
  assert.equal(shouldForward({ ...bot, allowedUsers: ["U2"] }, msg), false);
});

test("buildPayload keeps the newest context that fits in 4,000 characters", () => {
  const fields = { bot: "Allen", kind: "mention" as const, channel: "C1", thread_ts: "1.0", user: "U1", user_name: "Jane", text: "q".repeat(1000) };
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
    text: "@Allen what do you think?",
    context: "Bob: @Jane can you check the numbers?\nSimon: Numbers look fine",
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
