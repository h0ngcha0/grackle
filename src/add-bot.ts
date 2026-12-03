import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { webApi } from "@slack/bolt";
import { type Bot, parseConfig, saveBot } from "./config.ts";
import { postWebhook } from "./relay.ts";
import { createAppUrl, manifestFor, routineRequest } from "./setup.ts";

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
if (bots.some((b) => b.name === name) && !(await yes(`${configPath} already has ${name}. Replace it?`, false))) {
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
const slackAppToken = await ask("   Paste the app-level token: ", async (token) => {
  if (!/^(xoxe\.)?xapp-/.test(token)) return "That isn't an app-level token: it starts with xapp- or xoxe.xapp-.";
  const works = await slackAs(token).apps.connections.open().then(
    () => true,
    () => false,
  );
  return !works && "Slack didn't accept that token. Copy it again.";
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
console.log("   Go to Install App → Install, and click Allow.");
let workspace = "";
const slackBotToken = await ask("   Paste the Bot User OAuth Token (xoxb-…): ", async (token) => {
  if (token.startsWith("xoxe.")) return "That bot token rotates, which the relay can't refresh. Create the app again from the link above.";
  if (!token.startsWith("xoxb-")) return "The Bot User OAuth Token starts with xoxb-.";
  const auth = await slackAs(token).auth.test().catch(() => undefined);
  if (!auth) return "Slack didn't accept that token. Copy it again.";
  workspace = auth.team ?? "";
});
console.log(`   ${name} is in the ${workspace} workspace.`);
// The member ID decides who may use your private apps through the bot, so a guess needs a typed yes.
const owner = await primaryOwner(slackBotToken);
const memberId =
  owner && (await yes(`   Are you ${owner.name} (${owner.id})?`, false))
    ? owner.id
    : await ask("   Your Slack member ID (Slack profile → ⋮ → Copy member ID): ", (id) => !/^[UW][A-Z0-9]+$/.test(id) && "A member ID looks like U0123ABCD.");
const allowedUsers = (await yes(`   Let only you talk to ${name} for now?`, false)) ? [memberId] : [];
const listen = await yes(`   Let ${name} read along in channels and group DMs and decide when to speak up?`, false);

console.log(`\n3. Set up ${name} in the Grok Bot app`);
if (copy(slackBotToken)) console.log("   The bot token is on your clipboard. Type c and press Enter to copy it again.");
await waitWithCopy(`   Ask ${name} to save a secret named SLACK_BOT_TOKEN, paste the bot token, then press Enter. `, slackBotToken);
const request = routineRequest(repoFile("routine-prompt.txt"), `${workspace} Slack`, memberId);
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
console.log(`\n4. Saved ${name} to ${configPath}.`);

if (testRun) {
  await postWebhook(bot, {
    bot: name,
    kind: "dm",
    // A user ID as the channel posts in that person's DM with the bot.
    channel: memberId,
    thread_ts: null,
    user: memberId,
    user_name: memberId === owner?.id ? owner.name : memberId,
    from_bot: false,
    text: "This is a setup check from grackle. Reply with a short hello.",
    context: "",
  }).then(
    () => console.log("   Grok accepted the test run."),
    (err: Error) => console.log(`   Grok didn't accept the test run (${err.message}). Check the webhook URL and key in ${configPath}.`),
  );
}

const start = configPath === "bots.json" ? "npm start" : `npm start -- --config ${configPath}`;
console.log(`\nCopy ${configPath} to where grackle runs, or start grackle here with ${start}. A running relay connects ${name} within seconds.`);
console.log(`To use ${name} in a channel, run /invite @${name} there.`);
process.exit(0);
