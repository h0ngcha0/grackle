import { type Bot, loadConfig } from "./config.ts";

type Log = { info: (message: string) => void; error: (message: string) => void };

/**
 * Keeps one connection per bot in the config. The returned function reads the config and
 * connects added bots, disconnects removed ones and reconnects changed ones, leaving the others
 * alone. It also retries bots that couldn't connect. Calls run one after another.
 */
export function runBots(
  configPath: string,
  /** Connects a bot to Slack, and returns how to disconnect it. */
  connect: (bot: Bot) => Promise<() => Promise<void>>,
  log: Log,
): () => Promise<void> {
  const running = new Map<string, { config: string; disconnect: () => Promise<void> }>();

  const apply = async () => {
    let bots: Bot[];
    try {
      bots = loadConfig(configPath);
    } catch (err) {
      log.error(`${(err as Error).message}. The bots keep running as they were.`);
      return;
    }
    const wanted = new Map(bots.map((bot) => [bot.name, JSON.stringify(bot)]));

    // Disconnect first, so a changed bot's old connection is gone before its new one starts.
    const leaving = [...running].filter(([name, { config }]) => wanted.get(name) !== config);
    await Promise.all(
      leaving.map(async ([name, { disconnect }]) => {
        running.delete(name);
        log.info(wanted.has(name) ? `${name} changed in the config, reconnecting` : `${name} was removed from the config`);
        await disconnect().catch((err: Error) => log.error(`${name}: couldn't disconnect: ${err.message}`));
      }),
    );
    await Promise.all(
      bots
        .filter((bot) => !running.has(bot.name))
        .map(async (bot) => {
          try {
            // A copy, since connecting may refresh its app token, and the comparison needs the config's.
            const disconnect = await connect(structuredClone(bot));
            running.set(bot.name, { config: JSON.stringify(bot), disconnect });
            log.info(`${bot.name} is connected to Slack`);
          } catch (err) {
            log.error(`${bot.name}: couldn't connect to Slack: ${(err as Error).message}`);
          }
        }),
    );
  };

  let queue = Promise.resolve();
  return () => (queue = queue.then(apply));
}
