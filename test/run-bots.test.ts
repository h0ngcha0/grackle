import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Bot } from "../src/config.ts";
import { runBots } from "../src/run-bots.ts";

const flush = () => new Promise((resolve) => setImmediate(resolve));
const bot = (name: string, more: object = {}) => ({
  name,
  slackBotToken: `xoxb-${name}`,
  slackAppToken: `xapp-${name}`,
  webhookUrl: "https://example.com/hook",
  webhookKey: "key",
  ...more,
});

/** A config file, a fake Slack that records connects and disconnects, and the relay's log. */
function setup(before: (bot: Bot) => unknown = () => {}) {
  const path = join(mkdtempSync(join(tmpdir(), "grackle-")), "bots.json");
  const write = (bots: unknown) => writeFileSync(path, JSON.stringify(bots));
  const events: string[] = [];
  const errors: string[] = [];
  const connect = async (b: Bot) => {
    await before(b);
    events.push(`+${b.name}${b.listen ? " listening" : ""}`);
    // Connecting may refresh the bot's app token; that's not a change to the config.
    b.slackAppToken = "xapp-refreshed";
    return async () => {
      await flush();
      events.push(`-${b.name}`);
    };
  };
  const sync = runBots(path, connect, { info() {}, error: (message) => errors.push(message) });
  return { write, sync, events, errors };
}

test("connects added bots, reconnects changed ones and disconnects removed ones, leaving the others alone", async () => {
  const { write, sync, events } = setup();
  write([bot("Allen"), bot("Simon"), bot("Dario")]);
  await sync();
  assert.deepEqual(events.splice(0), ["+Allen", "+Simon", "+Dario"]);

  await sync();
  assert.deepEqual(events, []);

  write([bot("Allen"), bot("Simon", { listen: true }), bot("Jim")]);
  await sync();
  assert.deepEqual(events.splice(0).sort(), ["+Jim", "+Simon listening", "-Dario", "-Simon"]);

  write([]);
  await sync();
  assert.deepEqual(events.splice(0).sort(), ["-Allen", "-Jim", "-Simon"]);
});

test("disconnects a changed bot before connecting it again", async () => {
  const { write, sync, events } = setup();
  write([bot("Allen")]);
  await sync();
  write([bot("Allen", { listen: true })]);
  await sync();
  assert.deepEqual(events, ["+Allen", "-Allen", "+Allen listening"]);
});

test("keeps the bots running when the config has a mistake", async () => {
  const { write, sync, events, errors } = setup();
  write([bot("Allen")]);
  await sync();
  write([bot("Allen"), { name: "Simon" }]);
  await sync();
  assert.deepEqual(events, ["+Allen"]);
  assert.match(errors[0], /bots\[1\]\.slackBotToken .* The bots keep running as they were\./);
});

test("retries a bot that couldn't connect, without holding up the others", async () => {
  let broken = true;
  const { write, sync, events, errors } = setup((b) => {
    if (b.name === "Simon" && broken) throw new Error("invalid_auth");
  });
  write([bot("Simon"), bot("Allen")]);
  await sync();
  assert.deepEqual(events.splice(0), ["+Allen"]);
  assert.match(errors[0], /Simon: couldn't connect to Slack: invalid_auth/);

  broken = false;
  await sync();
  assert.deepEqual(events, ["+Simon"]);
});

test("connects the other bots while one is still connecting", async () => {
  let release = () => {};
  const stuck = new Promise<void>((resolve) => (release = resolve));
  const { write, sync, events } = setup((b) => b.name === "Simon" && stuck);
  write([bot("Simon"), bot("Allen")]);
  const syncing = sync();
  await flush();
  assert.deepEqual(events, ["+Allen"]);
  release();
  await syncing;
  assert.deepEqual(events, ["+Allen", "+Simon"]);
});

test("applies one change at a time", async () => {
  let release = () => {};
  const slow = new Promise<void>((resolve) => (release = resolve));
  const { write, sync, events } = setup((b) => !b.listen && slow);
  write([bot("Allen")]);
  const first = sync();
  await flush();
  // Saved while Allen is still connecting: the change waits for that to finish.
  write([bot("Allen", { listen: true })]);
  const second = sync();
  await flush();
  assert.deepEqual(events, []);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(events, ["+Allen", "-Allen", "+Allen listening"]);
});
