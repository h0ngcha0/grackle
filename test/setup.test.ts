import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createAppUrl, dmSender, manifestFor, routineRequest, secretName } from "../src/setup.ts";

const repoFile = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

test("fills the bot's name and description into the Slack app manifest", () => {
  const manifest = manifestFor(repoFile("slack-app-manifest.yaml"), 'Chief: "of $&Staff"', "Finds $1M deals");
  assert.match(manifest, /^ {2}name: "Chief: \\"of \$&Staff\\""$/m);
  assert.match(manifest, /^ {4}display_name: "Chief: \\"of \$&Staff\\""$/m);
  assert.match(manifest, /^ {2}description: "Finds \$1M deals"$/m);
  assert.doesNotMatch(manifest, /: Allen$/m);
  assert.equal(decodeURIComponent(createAppUrl(manifest).split("manifest_yaml=")[1]), manifest);
});

test("asks the Grok Bot for its routine with the owner's member ID filled in", () => {
  const prompt = repoFile("routine-prompt.txt");
  assert.match(prompt, /<YOUR MEMBER ID>/);

  const request = routineRequest(prompt, "Acme Slack", { memberId: "U0123ABCD", botMemberId: "U0BOT1", secret: "SLACK_BOT_TOKEN_QI_U0BOT1" });
  assert.match(request, /^Create a routine called "Acme Slack" with a webhook trigger\./);
  assert.match(request, /Only member\nID U0123ABCD \(me\)/);
  assert.match(request, /Your token is the SLACK_BOT_TOKEN_QI_U0BOT1 secret, and no other/);
  assert.match(request, /"user_id": "U0BOT1"/);
  assert.doesNotMatch(request, /<YOUR MEMBER ID>|<BOT MEMBER ID>|<SECRET NAME>|SLACK_BOT_TOKEN secret:/);
});

test("names each bot's token secret after the bot, so bots on one Grok account don't overwrite each other's", () => {
  assert.equal(secretName("Dario", "U0BOT1"), "SLACK_BOT_TOKEN_DARIO_U0BOT1");
  assert.equal(secretName("Chief of Staff!", "U0BOT1"), "SLACK_BOT_TOKEN_CHIEF_OF_STAFF_U0BOT1");
  assert.equal(secretName("小明", "U0BOT1"), "SLACK_BOT_TOKEN_U0BOT1");
});

test("takes the member ID only from a DM with the code that someone typed to the bot", () => {
  const dm = { type: "message", channel_type: "im", channel: "D1", user: "U0123ABCD", ts: "1.2", text: "here: 482913" };
  const envelope = (event: object) => ({ envelope_id: "e1", type: "events_api", payload: { event } });
  assert.equal(dmSender(envelope(dm), "482913"), "U0123ABCD");
  assert.equal(dmSender(envelope({ ...dm, text: "hi" }), "482913"), undefined);
  assert.equal(dmSender(envelope({ ...dm, bot_id: "B1" }), "482913"), undefined);
  assert.equal(dmSender(envelope({ ...dm, subtype: "message_changed" }), "482913"), undefined);
  assert.equal(dmSender(envelope({ ...dm, channel_type: "channel" }), "482913"), undefined);
  assert.equal(dmSender({ type: "hello" } as object, "482913"), undefined);
});
