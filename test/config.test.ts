import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Bot, parseConfig, saveBot } from "../src/config.ts";

const allen = {
  name: "Allen",
  slackBotToken: "xoxb-1",
  slackAppToken: "xapp-1",
  webhookUrl: "https://example.com/hook",
  webhookKey: "key",
};

test("parses bots and defaults to everyone, mentions only", () => {
  const [bot] = parseConfig([allen]);
  assert.deepEqual(bot, { ...allen, allowedUsers: [], listen: false, allowBots: true });
  assert.equal(parseConfig([{ ...allen, listen: true }])[0].listen, true);
  assert.throws(() => parseConfig([{ ...allen, listen: "yes" }]), /bots\[0\]\.listen must be true or false/);
  assert.equal(parseConfig([{ ...allen, allowBots: false }])[0].allowBots, false);
});

test("accepts a config with no bots, but not one that isn't an array", () => {
  assert.deepEqual(parseConfig([]), []);
  assert.throws(() => parseConfig({ bots: [allen] }), /JSON array of bots/);
});

test("rejects swapped tokens and non-https webhooks", () => {
  assert.throws(() => parseConfig([{ ...allen, slackAppToken: "xoxb-1" }]), /bots\[0\]\.slackAppToken .* "xapp-"/);
  assert.throws(() => parseConfig([{ ...allen, webhookUrl: "http://example.com" }]), /webhookUrl/);
  assert.throws(() => parseConfig([{ ...allen, webhookKey: "" }]), /webhookKey/);
});

test("accepts a rotating app token only with what it takes to refresh it", () => {
  const rotating = { ...allen, slackAppToken: "xoxe.xapp-1", slackAppRefreshToken: "xoxe-1", slackClientId: "1.2", slackClientSecret: "s" };
  assert.equal(parseConfig([rotating])[0].slackAppRefreshToken, "xoxe-1");
  assert.throws(() => parseConfig([{ ...rotating, slackAppRefreshToken: undefined }]), /slackAppRefreshToken must be a string starting with "xoxe-"/);
  assert.throws(() => parseConfig([{ ...rotating, slackClientSecret: "" }]), /slackClientSecret must be a string/);
  assert.throws(() => parseConfig([{ ...allen, slackBotToken: "xoxe.xoxb-1" }]), /slackBotToken is a rotating token/);
});

test("rejects duplicate bot names, and two bots with the same refresh token", () => {
  assert.throws(() => parseConfig([allen, allen]), /Duplicate bot name "Allen"/);
  const rotating = { ...allen, slackAppToken: "xoxe.xapp-1", slackAppRefreshToken: "xoxe-1", slackClientId: "1.2", slackClientSecret: "s" };
  assert.throws(() => parseConfig([rotating, { ...rotating, name: "Simon" }]), /Two bots have the same slackAppRefreshToken/);
  // Bots with fixed app tokens have no refresh token to share.
  assert.equal(parseConfig([allen, { ...allen, name: "Simon" }]).length, 2);
});

test("saveBot creates a private config, adds bots and replaces one in place", () => {
  const path = join(mkdtempSync(join(tmpdir(), "grackle-")), "bots.json");
  const bot = (name: string, webhookKey = "key"): Bot => ({ ...allen, name, webhookKey, allowedUsers: [], listen: false, allowBots: true });

  saveBot(path, bot("Allen"));
  assert.equal(statSync(path).mode & 0o777, 0o600);
  writeFileSync(path, JSON.stringify([{ ...bot("Allen"), note: "kept" }]));
  saveBot(path, bot("Simon"));
  saveBot(path, bot("Allen", "new-key"));

  const saved = JSON.parse(readFileSync(path, "utf8"));
  assert.deepEqual(
    saved.map((b: { name: string; webhookKey: string; note?: string }) => [b.name, b.webhookKey, b.note]),
    [
      ["Allen", "new-key", undefined],
      ["Simon", "key", undefined],
    ],
  );
});

test("saveBot refuses to write a config the relay couldn't load", () => {
  const path = join(mkdtempSync(join(tmpdir(), "grackle-")), "bots.json");
  writeFileSync(path, JSON.stringify([allen]));
  assert.throws(() => saveBot(path, { ...allen, name: "Simon", webhookUrl: "http://x", allowedUsers: [], listen: false, allowBots: true }), /webhookUrl/);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), [allen]);
});
