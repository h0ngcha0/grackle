import { parseArgs } from "node:util";
import { type Bot, loadConfig } from "./config.ts";
import { createApp } from "./relay.ts";

const USAGE = `Usage: grok-bot-slack [--config bots.json]

Connects every bot in the config to Slack and relays its @mentions and DMs
to that bot's Grok Bot webhook routine.`;

const { values } = parseArgs({
  options: {
    config: { type: "string", short: "c", default: "bots.json" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

// As PID 1 in a container, Node gets no default signal handling, so `docker stop` would hang.
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(0));

let bots: Bot[];
try {
  bots = loadConfig(values.config);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

for (const bot of bots) {
  try {
    const app = createApp(bot);
    await app.init();
    await app.start();
    console.log(`${bot.name} is connected to Slack`);
  } catch (err) {
    console.error(`${bot.name}: couldn't connect to Slack: ${(err as Error).message}`);
    process.exit(1);
  }
}
