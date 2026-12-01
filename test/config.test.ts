import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConfig } from "../src/config.ts";

const allen = {
  name: "Allen",
  slackBotToken: "xoxb-1",
  slackAppToken: "xapp-1",
  webhookUrl: "https://example.com/hook",
  webhookKey: "key",
};

test("parses bots and defaults allowedUsers to everyone", () => {
  const [bot] = parseConfig([allen]);
  assert.deepEqual(bot, { ...allen, allowedUsers: [] });
});

test("rejects an empty or non-array config", () => {
  assert.throws(() => parseConfig([]), /non-empty JSON array/);
  assert.throws(() => parseConfig({ bots: [allen] }), /non-empty JSON array/);
});

test("rejects swapped tokens and non-https webhooks", () => {
  assert.throws(() => parseConfig([{ ...allen, slackAppToken: "xoxb-1" }]), /bots\[0\]\.slackAppToken .* "xapp-"/);
  assert.throws(() => parseConfig([{ ...allen, webhookUrl: "http://example.com" }]), /webhookUrl/);
  assert.throws(() => parseConfig([{ ...allen, webhookKey: "" }]), /webhookKey/);
});

test("rejects duplicate bot names", () => {
  assert.throws(() => parseConfig([allen, allen]), /Duplicate bot name "Allen"/);
});
