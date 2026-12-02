import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { webApi } from "@slack/bolt";
import { keepAppTokenFresh, withCurrentAppToken } from "../src/app-token.ts";
import type { Bot } from "../src/config.ts";

const HOUR = 3_600_000;
const quiet = { error() {} };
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

function configFile(entries: object[]): string {
  const path = join(mkdtempSync(join(tmpdir(), "grackle-")), "bots.json");
  writeFileSync(path, JSON.stringify(entries));
  return path;
}

const saved = (path: string) => JSON.parse(readFileSync(path, "utf8"))[0];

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

test("refreshes the app token at start and an hour before each expiry, saving every new pair", async (t) => {
  const advance = mockClock(t);
  const slack = fakeOAuth((call) => (call === 3 ? new Error("An API error occurred: ratelimited") : undefined));
  const errors: string[] = [];
  const bot = rotatingBot();
  const path = configFile([{ ...bot, note: "kept" }]);

  await keepAppTokenFresh(bot, path, { error: (message: string) => errors.push(message) }, slack.client);
  assert.equal(bot.slackAppToken, "xoxe.xapp-1");
  assert.deepEqual([saved(path).slackAppToken, saved(path).slackAppRefreshToken, saved(path).note], ["xoxe.xapp-1", "xoxe-1", "kept"]);

  await advance(11 * HOUR - 1);
  assert.deepEqual(slack.spent, ["xoxe-0"]);
  await advance(1);
  assert.equal(bot.slackAppRefreshToken, "xoxe-2");

  // The third refresh fails, keeps the unspent token, and is tried again 5 minutes later.
  await advance(11 * HOUR);
  assert.equal(errors.length, 1);
  await advance(5 * 60_000);
  assert.deepEqual(slack.spent, ["xoxe-0", "xoxe-1", "xoxe-2", "xoxe-2"]);
  assert.equal(saved(path).slackAppRefreshToken, "xoxe-4");
});

test("refreshes within minutes of waking when the computer slept past the refresh time", async (t) => {
  const advance = mockClock(t);
  const slack = fakeOAuth();
  const bot = rotatingBot();
  await keepAppTokenFresh(bot, configFile([bot]), quiet, slack.client);

  // Asleep for 12 hours: the wall clock moves on, but timers don't run.
  t.mock.timers.setTime(Date.now() + 12 * HOUR);
  await advance(5 * 60_000);
  assert.deepEqual(slack.spent, ["xoxe-0", "xoxe-1"]);
});

test("doesn't spend the refresh token when the new pair couldn't be saved", async () => {
  const slack = fakeOAuth();
  const bot = rotatingBot();
  const path = configFile([{ ...bot, name: "Renamed" }]);

  await assert.rejects(keepAppTokenFresh(bot, path, quiet, slack.client), /couldn't refresh the Slack app token: .*no longer in/);
  assert.deepEqual(slack.spent, []);
});

test("leaves a bot alone that was replaced in the config since the relay started", async (t) => {
  const advance = mockClock(t);
  const slack = fakeOAuth();
  const errors: string[] = [];
  const bot = rotatingBot();
  const path = configFile([bot]);
  await keepAppTokenFresh(bot, path, { error: (message: string) => errors.push(message) }, slack.client);

  writeFileSync(path, JSON.stringify([{ ...rotatingBot(), slackAppToken: "xoxe.xapp-new", slackAppRefreshToken: "xoxe-new" }]));
  await advance(11 * HOUR);
  assert.deepEqual(slack.spent, ["xoxe-0"]);
  assert.equal(saved(path).slackAppRefreshToken, "xoxe-new");
  assert.match(errors[0], /changed since the relay started/);
});

test("stops at start with a clear error when Slack refuses the refresh token", async () => {
  const slack = fakeOAuth(() => new Error("An API error occurred: invalid_refresh_token"));
  const bot = rotatingBot();
  const path = configFile([bot]);

  await assert.rejects(
    keepAppTokenFresh(bot, path, quiet, slack.client),
    /couldn't refresh the Slack app token: An API error occurred: invalid_refresh_token/,
  );
  assert.equal(saved(path).slackAppRefreshToken, "xoxe-0");
});

test("exits when Slack refuses a later refresh, so a restart can load the newest pair", async (t) => {
  const advance = mockClock(t);
  const exit = t.mock.method(process, "exit", () => undefined as never);
  const refused = Object.assign(new Error("An API error occurred: invalid_refresh_token"), { data: { error: "invalid_refresh_token" } });
  const slack = fakeOAuth((call) => (call === 2 ? refused : undefined));
  const bot = rotatingBot();
  await keepAppTokenFresh(bot, configFile([bot]), quiet, slack.client);

  await advance(11 * HOUR);
  assert.deepEqual(
    exit.mock.calls.map((call) => call.arguments),
    [[1]],
  );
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
