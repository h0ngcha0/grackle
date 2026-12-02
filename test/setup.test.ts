import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createAppUrl, manifestFor, routineRequest } from "../src/setup.ts";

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

  const request = routineRequest(prompt, "Acme Slack", "U0123ABCD");
  assert.match(request, /^Create a routine called "Acme Slack" with a webhook trigger\./);
  assert.match(request, /Only member\nID U0123ABCD \(me\)/);
  assert.doesNotMatch(request, /<YOUR MEMBER ID>/);
});
