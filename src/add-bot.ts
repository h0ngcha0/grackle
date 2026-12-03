import { spawn, spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { webApi } from "@slack/bolt";
import { type Bot, parseConfig, saveBot } from "./config.ts";
import { type NameOf, nameLookup, postWebhook } from "./relay.ts";
import { createAppUrl, dmSender, type Envelope, manifestFor, routineRequest, secretName } from "./setup.ts";

const configPath = parseArgs({ options: { config: { type: "string", short: "c", default: "bots.json" } } }).values.config;

// Reading lines as a stream keeps answers that arrive before their question, like a multi-line paste.
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
// A client per token: passed per call, the token also goes in the body, where Slack rejects rotating app tokens.
const slackAs = (token: string) => new webApi.WebClient(token, { retryConfig: { retries: 1 } });
const repoFile = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

async function prompt(question: string): Promise<string> {
  process.stdout.write(question);
  const line = await lines.next();
  if (line.done) {
    console.log("\nStopped before the end. Nothing was saved.");
    process.exit(1);
  }
  return line.value.trim();
}

/** Asks until check accepts the answer. check returns what's wrong, or nothing. */
async function ask(question: string, check: (answer: string) => unknown = () => undefined, fallback = ""): Promise<string> {
  for (;;) {
    const answer = (await prompt(question)) || fallback;
    const problem = await check(answer);
    if (!problem) return answer;
    console.log(`   ${problem}`);
  }
}

async function yes(question: string, fallback: boolean): Promise<boolean> {
  const answer = await prompt(`${question} ${fallback ? "(Y/n)" : "(y/N)"} `);
  return answer ? /^y/i.test(answer) : fallback;
}

/** Puts text on the clipboard, if this system has a clipboard command. */
function copy(text: string): boolean {
  const commands = [["pbcopy"], ["clip"], ["wl-copy"], ["xclip", "-selection", "clipboard"]];
  // xclip and wl-copy leave a child serving the clipboard; with their output piped, spawnSync would wait for it.
  return commands.some(([command, ...args]) => spawnSync(command, args, { input: text, stdio: ["pipe", "ignore", "ignore"] }).status === 0);
}

/** Waits for Enter. Typing c first puts text back on the clipboard, in case something else replaced it. */
async function waitWithCopy(question: string, text: string): Promise<void> {
  while (/^c$/i.test(await prompt(question))) console.log(copy(text) ? "   Copied it again." : "   Couldn't copy it.");
}

const MINUTE = 60_000;

/** Runs check every few seconds until it returns something, or until ms have passed. */
async function poll<T>(ms: number, check: () => Promise<T | undefined>): Promise<T | undefined> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // A failed read, like a dropped connection, is tried again on the next round.
    const found = await check().catch(() => undefined);
    if (found) return found;
    await sleep(3000);
  }
}

function openInBrowser(url: string): void {
  const [command, ...args] =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["rundll32", "url.dll,FileProtocolHandler", url]
        : ["xdg-open", url];
  // Without a desktop environment, xdg-open can run the browser in the foreground, so don't wait for it.
  spawn(command, args, { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref();
}

/**
 * Connects to Slack's Socket Mode as the app and passes each envelope Slack sends to onEnvelope.
 * Resolves once Slack says hello, which carries the app's ID.
 */
async function openSocket(appToken: string, onEnvelope: (envelope: Envelope) => void = () => {}): Promise<{ appId?: string; close: () => void }> {
  const { url } = await slackAs(appToken).apps.connections.open();
  const socket = new WebSocket(url ?? "");
  const close = () => socket.close();
  return new Promise((resolve) => {
    // A refused connection, like one past Slack's limit of 10 per app, never says hello.
    setTimeout(() => resolve({ close }), 10_000);
    socket.addEventListener("close", () => resolve({ close }));
    socket.addEventListener("message", ({ data }) => {
      const envelope = JSON.parse(String(data));
      if (envelope.type === "hello") resolve({ appId: envelope.connection_info?.app_id, close });
      // Slack sends an event again until it is acknowledged.
      if (envelope.envelope_id) socket.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
      onEnvelope(envelope);
    });
  });
}

/**
 * Asks who's running add-bot. Whoever DMs the bot the code shown here is them, since nobody else
 * sees it. Otherwise they paste their member ID and confirm the name that goes with it.
 */
async function askMemberId(appToken: string, nameOf: NameOf, listen: boolean): Promise<string> {
  const code = String(randomInt(100_000, 1_000_000));
  let sender: string | undefined;
  // Closed before grackle starts, since Slack gives each event to only one of an app's connections.
  const socket = listen ? await openSocket(appToken, (envelope) => (sender ??= dmSender(envelope, code))).catch(() => undefined) : undefined;
  const listening = Boolean(socket?.appId);
  if (listening) console.log(`   To find your member ID, search Slack for ${name} and send it this code: ${code}. It won't answer yet.`);
  try {
    for (;;) {
      const typed = await ask(
        `   ${listening ? "Then press Enter. Or paste" : "Paste"} your member ID (Slack profile → ⋮ → Copy member ID): `,
        (id) => (id || !listening) && !/^[UW][A-Z0-9]+$/.test(id) && "A member ID looks like U0123ABCD.",
      );
      if (typed) {
        const who = await nameOf(typed);
        if (who === typed) console.log("   Slack has no member with that ID.");
        else if (await yes(`   That's ${who}. Is that you?`, false)) return typed;
      } else if (sender) {
        console.log(`   The code came from ${await nameOf(sender)} (${sender}).`);
        return sender;
      } else {
        console.log(`   The code hasn't reached ${name} yet. Send it, then press Enter.`);
      }
    }
  } finally {
    socket?.close();
  }
}

async function primaryOwner(token: string): Promise<{ id: string; name: string } | undefined> {
  try {
    for await (const page of slackAs(token).paginate("users.list", { limit: 200 })) {
      const members = (page as webApi.UsersListResponse).members ?? [];
      const owner = members.find((m) => m.is_primary_owner);
      if (owner?.id) return { id: owner.id, name: owner.profile?.display_name || owner.real_name || owner.id };
    }
  } catch {
    // Not knowing the owner only means asking for the member ID without a suggestion.
  }
  return undefined;
}

type DmMessage = { ts: string; user?: string; bot_id?: string; text?: string; reactions?: { name?: string }[] };

/** Follows your DM with the bot: the test run's hello, then grackle's 👀 on a new message from you, and the bot's answer. */
async function checkDm(slack: webApi.WebClient, channel: string, setupTs: string, helloComing: boolean): Promise<void> {
  // Top-level messages after ts, newest first. Replies in threads, like the hello, aren't among them.
  const since = async (ts: string) => ((await slack.conversations.history({ channel, oldest: ts, limit: 100 })).messages ?? []) as DmMessage[];

  if (helloComing) {
    console.log(`   Meanwhile, add-bot waits for ${name}'s hello, in a thread under its setup message in your Slack DMs.`);
    console.log(`   If Grok asks you to approve ${name}'s Slack post, approve it in the Grok Bot app.`);
    const hello = await poll(10 * MINUTE, async () => {
      const { messages = [] } = await slack.conversations.replies({ channel, ts: setupTs });
      return messages.find((m) => m.ts !== setupTs && m.bot_id);
    });
    console.log(
      hello
        ? `   ✓ ${name} said hello.`
        : `   No hello after 10 minutes. Open ${name}'s chat in the Grok Bot app, where the run shows up, and approve its Slack post if Grok asks. If the post failed, check the ${secret} secret and the routine's instruction.`,
    );
  }

  // Slack apps made before add-bot asked for reactions:read may not see the 👀.
  const scopes = (await slack.auth.test().catch(() => undefined))?.response_metadata?.scopes ?? [];
  if (!scopes.includes("reactions:read")) {
    console.log(`   Once grackle runs, send ${name} a message in your Slack DMs. A 👀 on it means grackle heard it.`);
    return;
  }
  console.log(`   Once grackle runs, send ${name} a new message in your Slack DMs, not in a thread. add-bot watches for grackle's 👀 on it, and for ${name}'s answer.`);
  let latest = { ts: "", seenAt: 0, warned: false };
  const heard = await poll(30 * MINUTE, async () => {
    // Slack's own timestamps, so a computer clock that's off doesn't matter.
    const mine = (await since(setupTs)).find((m) => m.user === memberId && !m.bot_id);
    if (!mine) return;
    if (mine.reactions?.some((r) => r.name === "eyes")) return mine;
    if (mine.ts !== latest.ts) latest = { ts: mine.ts, seenAt: Date.now(), warned: false };
    // grackle adds 👀 within seconds of hearing a message.
    if (!latest.warned && Date.now() - latest.seenAt > 20_000) {
      latest.warned = true;
      console.log(
        `   No 👀 on your message, so grackle didn't hear it. Check that the ${configPath} grackle runs with lists ${name}, and that its log says "${name} is connected to Slack". Messages sent before that are missed, so send another one.`,
      );
    }
  });
  if (!heard) {
    console.log(`   Stopped watching after 30 minutes. Once grackle runs, a 👀 on your message to ${name} means it was heard.`);
    return;
  }
  console.log("   ✓ grackle heard your message (👀).");
  const answer = await poll(10 * MINUTE, async () => (await since(heard.ts)).find((m) => m.bot_id));
  // grackle itself posts a :warning: when Grok refuses the message.
  if (answer?.text?.startsWith(":warning:")) console.log(`   ${answer.text.replace(":warning: ", "")} Check the webhook URL and key in ${configPath}.`);
  else if (answer) console.log(`   ✓ ${name} answered. It's all set.`);
  else console.log(`   No answer after 10 minutes. grackle passed your message to Grok: open ${name}'s chat in the Grok Bot app to see the run, and approve its Slack post if Grok asks.`);
}

// Check the config can be loaded and saved now, rather than after the whole walkthrough.
let bots: Bot[] = [];
try {
  bots = existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : [];
  parseConfig(bots);
  accessSync(existsSync(configPath) ? configPath : dirname(configPath), constants.W_OK);
} catch (err) {
  console.error(`Can't use ${configPath}: ${(err as Error).message}`);
  process.exit(1);
}

console.log("Add a Grok Bot to Slack. Keep Slack open in your browser and the Grok Bot app at hand.\n");
const name = await ask("Bot name, as people will see it in Slack (use its Grok name, e.g. Allen): ", (n) => !n && "Give the bot a name.");
const replacing = bots.some((b) => b.name === name);
if (replacing && !(await yes(`${configPath} already has ${name}. Replace it?`, false))) {
  process.exit(0);
}
const description = await ask("Short description for its Slack profile: ", undefined, "My Grok Bot, in Slack.");

console.log(`\n1. Create ${name}'s Slack app`);
const url = createAppUrl(manifestFor(repoFile("slack-app-manifest.yaml"), name, description));
openInBrowser(url);
console.log(`   Slack's "create app" page should have opened with ${name} filled in. If it didn't, open:\n   ${url}`);
console.log("   Pick your workspace and click Create.");
console.log("   Then go to Basic Information → App-Level Tokens → Generate Token and Scopes.");
console.log("   Name it anything, like grackle (only you see it), add the connections:write scope and generate.");
console.log(`   Optional: under Display Information on the same page, give ${name} its Grok picture.`);
let appId: string | undefined;
const slackAppToken = await ask("   Paste the app-level token: ", async (token) => {
  if (!/^(xoxe\.)?xapp-/.test(token)) return "That isn't an app-level token: it starts with xapp- or xoxe.xapp-.";
  const socket = await openSocket(token).catch(() => undefined);
  if (!socket) return "Slack didn't accept that token. Copy it again.";
  socket.close();
  appId = socket.appId;
});
let rotation = {};
if (slackAppToken.startsWith("xoxe.")) {
  console.log("   This token expires every 12 hours, so the relay will refresh it. For that it needs:");
  rotation = {
    slackAppRefreshToken: await ask("   The refresh token shown with it (xoxe-…): ", (t) => !t.startsWith("xoxe-") && "The refresh token starts with xoxe-."),
    slackClientId: await ask("   The Client ID (Basic Information → App Credentials): ", (t) => !/^\d+\.\d+$/.test(t) && "The Client ID looks like 1234567890.1234567890."),
    slackClientSecret: await ask("   The Client Secret, from the same place: ", (t) => !/^\w{16,}$/.test(t) && "That doesn't look like a client secret."),
  };
}

console.log(`\n2. Install ${name} in your workspace`);
if (appId) {
  const installUrl = `https://api.slack.com/apps/${appId}/install-on-team`;
  openInBrowser(installUrl);
  console.log(`   Slack's Install App page should have opened. If it didn't, open:\n   ${installUrl}`);
}
console.log(`   ${appId ? "Click" : "Go to Install App, click"} Install, and then Allow.`);
let workspace = "";
let botMemberId = "";
const slackBotToken = await ask("   Paste the Bot User OAuth Token (xoxb-…): ", async (token) => {
  if (token.startsWith("xoxe.")) return "That bot token rotates, which the relay can't refresh. Create the app again from the link above.";
  if (!token.startsWith("xoxb-")) return "The Bot User OAuth Token starts with xoxb-.";
  const auth = await slackAs(token).auth.test().catch(() => undefined);
  if (!auth) return "Slack didn't accept that token. Copy it again.";
  workspace = auth.team ?? "";
  botMemberId = auth.user_id ?? "";
});
console.log(`   ${name} is in the ${workspace} workspace.`);
const nameOf = nameLookup(slackAs(slackBotToken));
// The member ID decides who may use your private apps through the bot, so a guess needs a typed yes.
const owner = await primaryOwner(slackBotToken);
// grackle may already run the app of a bot being replaced, and would lose events to add-bot's listening.
const memberId =
  owner && (await yes(`   Are you ${owner.name} (${owner.id})?`, false)) ? owner.id : await askMemberId(slackAppToken, nameOf, !replacing);
const allowedUsers = (await yes(`   Let only you talk to ${name} for now?`, false)) ? [memberId] : [];
const listen = await yes(`   Let ${name} read along in channels and group DMs and decide when to speak up?`, false);

console.log(`\n3. Set up ${name} in the Grok Bot app`);
if (copy(slackBotToken)) console.log("   The bot token is on your clipboard. Type c and press Enter to copy it again.");
const secret = secretName(name, botMemberId);
await waitWithCopy(`   Ask ${name} to save a secret named ${secret}, paste the bot token, then press Enter. `, slackBotToken);
const request = routineRequest(repoFile("routine-prompt.txt"), `${workspace} Slack`, { memberId, botMemberId, secret });
if (copy(request)) console.log(`   A message asking ${name} to create its routine is on your clipboard. Type c and press Enter to copy it again.`);
else console.log(`   Send ${name} this message:\n\n${request}\n`);
await waitWithCopy(`   Send it to ${name}, check the routine's instruction matches it word for word, then press Enter. `, request);
console.log("   Open the routine in the Grok desktop app. Its Webhook section has a URL and a key.");
const webhookUrl = await ask("   Paste the webhook URL: ", (u) => !u.startsWith("https://") && "The webhook URL starts with https://.");
const webhookKey = (await ask("   Paste the webhook key: ", (k) => !k && "Paste the key.")).replace(/^Bearer\s+/i, "");

// Asked before saving, so stopping at this question really leaves nothing saved.
const testRun = await yes(`\n   Send ${name} a test run after saving? It should say hello in your Slack DMs within minutes.`, true);
const bot: Bot = { name, slackBotToken, slackAppToken, ...rotation, webhookUrl, webhookKey, allowedUsers, listen, allowBots: true };
saveBot(configPath, bot);
console.log(`\n4. Saved ${name} to ${configPath}. From here on, Ctrl+C only skips the checks.`);

const slack = slackAs(slackBotToken);
// A member ID as the channel posts in that person's DM with the bot. The reply says which channel that is.
const dm = await slack.chat
  .postMessage({ channel: memberId, text: `Setting up ${name} with grackle. Grok's hello should show up in this thread.` })
  .catch((err: Error) => {
    console.log(`   Couldn't post in your Slack DMs with ${name} (${err.message}), so add-bot can't check them. Check the member ID.`);
  });
let accepted = false;
if (testRun) {
  try {
    await postWebhook(bot, {
      bot: name,
      kind: "dm",
      channel: dm?.channel ?? memberId,
      // In a thread under the setup message, so a late hello can't pass for an answer later on.
      thread_ts: dm?.ts ?? null,
      user: memberId,
      user_name: await nameOf(memberId),
      from_bot: false,
      text: "This is a setup check from grackle. Reply with a short hello.",
      context: "",
    });
    accepted = true;
    console.log("   Grok accepted the test run.");
  } catch (err) {
    console.log(`   Grok didn't accept the test run (${(err as Error).message}). Check the webhook URL and key in ${configPath}.`);
  }
}

// Shown before any waiting, so stopping the checks with Ctrl+C can't hide it.
const start = configPath === "bots.json" ? "npm start" : `npm start -- --config ${configPath}`;
console.log(`\n5. Start grackle with ${name}`);
console.log(`   Copy ${configPath} to where grackle runs, or start grackle here in another terminal with ${start}. A running relay connects ${name} within seconds.`);
if (dm?.channel && dm.ts) await checkDm(slack, dm.channel, dm.ts, accepted);
console.log(`\nTo use ${name} in a channel, run /invite @${name} there.`);
process.exit(0);
