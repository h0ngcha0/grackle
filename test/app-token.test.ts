import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { webApi } from "@slack/bolt";
import { keepAppTokenFresh, tokensFileFor, withCurrentAppToken } from "../src/app-token.ts";
import type { Bot } from "../src/config.ts";

const HOUR = 3_600_000;
const quiet = { error() {} };
const noop = () => {};
const flush = () => new Promise((resolve) => setImmediate(resolve));

function rotatingBot(): Bot {
  return {
    name: "Allen",
    slackBotToken: "xoxb-1",
    slackAppToken: "xoxe.xapp-0",
    slackAppRefreshToken: "xoxe-0",
    slackClientId: "1.2",
    slackClientSecret: "secret",
    webhookUrl: "https://example.com/hook",
    webhookKey: "key",
    allowedUsers: [],
    listen: false,
    allowBots: true,
  };
}

const tokensFile = (saved?: object) => {
  const path = join(mkdtempSync(join(tmpdir(), "grackle-")), "bots.tokens.json");
  if (saved) writeFileSync(path, JSON.stringify(saved));
  return path;
};
const saved = (path: string) => JSON.parse(readFileSync(path, "utf8"));

/** A fake Slack that hands out numbered token pairs and records each refresh token it was given. */
function fakeOAuth(fail: (call: number) => Error | undefined = () => undefined) {
  const spent: (string | undefined)[] = [];
  const access = async (args: { refresh_token?: string }) => {
    spent.push(args.refresh_token);
    const error = fail(spent.length);
    if (error) throw error;
    return { ok: true, access_token: `xoxe.xapp-${spent.length}`, refresh_token: `xoxe-${spent.length}`, expires_in: 12 * 3600 };
  };
  return { client: { oauth: { v2: { access } } } as unknown as Pick<webApi.WebClient, "oauth">, spent };
}

/** Moves the mocked clock a minute at a time, as real time would, letting each refresh finish. */
function mockClock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  return async (ms: number) => {
    for (let left = ms; left > 0; left -= 60_000) {
      t.mock.timers.tick(Math.min(60_000, left));
      await flush();
    }
  };
}

test("keeps bots.json's refreshed tokens in bots.tokens.json beside it", () => {
  assert.equal(tokensFileFor("bots.json"), "bots.tokens.json");
  assert.equal(tokensFileFor("/config/bots.json"), "/config/bots.tokens.json");
  assert.equal(tokensFileFor("config/allen"), "config/allen.tokens.json");
});

test("refreshes the app token at start and an hour before each expiry, saving every new pair", async (t) => {
  const advance = mockClock(t);
  const slack = fakeOAuth((call) => (call === 3 ? new Error("An API error occurred: ratelimited") : undefined));
  const errors: string[] = [];
  const bot = rotatingBot();
  const simon = { slackAppToken: "xoxe.xapp-s", slackAppRefreshToken: "xoxe-s" };
  const file = tokensFile({ "xoxe-s0": simon });

  await keepAppTokenFresh(bot, file, { error: (message: string) => errors.push(message) }, noop, slack.client);
  assert.equal(bot.slackAppToken, "xoxe.xapp-1");
  assert.deepEqual(saved(file), { "xoxe-s0": simon, "xoxe-0": { slackAppToken: "xoxe.xapp-1", slackAppRefreshToken: "xoxe-1" } });

  await advance(11 * HOUR - 1);
  assert.deepEqual(slack.spent, ["xoxe-0"]);
  await advance(1);
  assert.equal(bot.slackAppRefreshToken, "xoxe-2");

  // The third refresh fails, keeps the unspent token, and is tried again 5 minutes later.
  await advance(11 * HOUR);
  assert.equal(errors.length, 1);
  await advance(5 * 60_000);
  assert.deepEqual(slack.spent, ["xoxe-0", "xoxe-1", "xoxe-2", "xoxe-2"]);
  assert.deepEqual(saved(file)["xoxe-0"], { slackAppToken: "xoxe.xapp-4", slackAppRefreshToken: "xoxe-4" });
});

test("starts from the saved pair while the config still has the token it came from, even under a new name", async () => {
  const slack = fakeOAuth();
  const file = tokensFile({ "xoxe-0": { slackAppToken: "xoxe.xapp-7", slackAppRefreshToken: "xoxe-7" } });
  const stop = await keepAppTokenFresh({ ...rotatingBot(), name: "Al" }, file, quiet, noop, slack.client);
  await stop();
  assert.deepEqual(slack.spent, ["xoxe-7"]);
  assert.deepEqual(Object.keys(saved(file)), ["xoxe-0"]);
});

test("starts over from a new token put in the config, keeping the old token's pair", async () => {
  const slack = fakeOAuth((call) => (call === 1 ? new Error("An API error occurred: invalid_refresh_token") : undefined));
  const file = tokensFile({ "xoxe-0": { slackAppToken: "xoxe.xapp-7", slackAppRefreshToken: "xoxe-7" } });
  // A stale copy of the config, with a token Slack already spent.
  await assert.rejects(keepAppTokenFresh({ ...rotatingBot(), slackAppRefreshToken: "xoxe-old" }, file, quiet, noop, slack.client));
  // Putting the right config back finds the pair again.
  const stop = await keepAppTokenFresh(rotatingBot(), file, quiet, noop, slack.client);
  await stop();
  assert.deepEqual(slack.spent, ["xoxe-old", "xoxe-7"]);
});

test("refreshes within minutes of waking when the computer slept past the refresh time", async (t) => {
  const advance = mockClock(t);
  const slack = fakeOAuth();
  await keepAppTokenFresh(rotatingBot(), tokensFile(), quiet, noop, slack.client);

  // Asleep for 12 hours: the wall clock moves on, but timers don't run.
  t.mock.timers.setTime(Date.now() + 12 * HOUR);
  await advance(5 * 60_000);
  assert.deepEqual(slack.spent, ["xoxe-0", "xoxe-1"]);
});

test("doesn't spend the refresh token when the new pair couldn't be saved", async () => {
  const slack = fakeOAuth();
  const file = join(tokensFile(), "..", "missing", "bots.tokens.json");
  await assert.rejects(keepAppTokenFresh(rotatingBot(), file, quiet, noop, slack.client), /couldn't refresh the Slack app token: ENOENT/);
  assert.deepEqual(slack.spent, []);
});

test("stops at start with a clear error when Slack refuses the refresh token", async () => {
  const slack = fakeOAuth(() => new Error("An API error occurred: invalid_refresh_token"));
  const file = tokensFile();
  await assert.rejects(
    keepAppTokenFresh(rotatingBot(), file, quiet, noop, slack.client),
    /couldn't refresh the Slack app token: An API error occurred: invalid_refresh_token/,
  );
  assert.equal(saved(file)["xoxe-0"].slackAppRefreshToken, "xoxe-0");
});

test("gives up on the bot alone, without exiting, when Slack refuses a later refresh", async (t) => {
  const advance = mockClock(t);
  const exit = t.mock.method(process, "exit", () => undefined as never);
  const refused = Object.assign(new Error("An API error occurred: invalid_refresh_token"), { data: { error: "invalid_refresh_token" } });
  const slack = fakeOAuth((call) => (call === 2 ? refused : undefined));
  let revoked = 0;
  await keepAppTokenFresh(rotatingBot(), tokensFile(), quiet, () => revoked++, slack.client);

  await advance(24 * HOUR);
  assert.equal(revoked, 1);
  assert.deepEqual(slack.spent, ["xoxe-0", "xoxe-1"]);
  assert.equal(exit.mock.callCount(), 0);
});

test("stopping waits for a refresh in flight to be saved, then refreshes no more", async (t) => {
  const advance = mockClock(t);
  let answer = (_: unknown) => {};
  const spent: (string | undefined)[] = [];
  const access = (args: { refresh_token?: string }) => {
    spent.push(args.refresh_token);
    const pair = { ok: true, access_token: `xoxe.xapp-${spent.length}`, refresh_token: `xoxe-${spent.length}`, expires_in: 12 * 3600 };
    return spent.length === 1 ? Promise.resolve(pair) : new Promise((resolve) => (answer = () => resolve(pair)));
  };
  const file = tokensFile();
  const stop = await keepAppTokenFresh(rotatingBot(), file, quiet, noop, { oauth: { v2: { access } } } as never);

  await advance(11 * HOUR);
  assert.deepEqual(spent, ["xoxe-0", "xoxe-1"]);
  let stopped = false;
  const stopping = stop().then(() => (stopped = true));
  await flush();
  assert.equal(stopped, false);
  answer(undefined);
  await stopping;
  assert.equal(saved(file)["xoxe-0"].slackAppRefreshToken, "xoxe-2");

  await advance(24 * HOUR);
  assert.equal(spent.length, 2);
});

test("signs Socket Mode requests with the app token current at the time", async (t) => {
  const seen: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    seen.push(req.headers.authorization);
    res.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/apps.connections.open`;
  const bot = rotatingBot();
  const signed = withCurrentAppToken(bot);

  await signed(url, { method: "POST", headers: { Authorization: "Bearer xoxe.xapp-0" } }).then((res) => res.text());
  bot.slackAppToken = "xoxe.xapp-1";
  await signed(url, { method: "POST", headers: { Authorization: "Bearer xoxe.xapp-0" } }).then((res) => res.text());
  assert.deepEqual(seen, ["Bearer xoxe.xapp-0", "Bearer xoxe.xapp-1"]);
});
