import assert from "node:assert/strict";
import { test } from "node:test";
import { banner, wrap } from "../src/terminal.ts";

test("draws the banner within 64 columns, without colors when the output is piped", () => {
  const lines = banner().split("\n");
  assert.equal(lines.length, 11);
  assert.ok(lines.every((line) => line.length <= 64));
  assert.match(lines[3], /grackle$/);
  assert.doesNotMatch(banner(), /\x1b/);
});

test("wraps at 72 columns, lining up later lines under the text after the icon", () => {
  const text = "Copy bots.json to where grackle runs, or start grackle here in another terminal with npm start. A running relay connects Allen within seconds.";
  const lines = wrap("  · ", text).split("\n");
  assert.ok(lines.length > 1 && lines.every((line) => line.length <= 72));
  assert.ok(lines.slice(1).every((line) => /^ {4}\S/.test(line)));
  assert.equal(lines.map((line) => line.slice(4)).join(" "), text);
  assert.equal(wrap("  › ", "Paste the webhook key: "), "  › Paste the webhook key: ");
});
