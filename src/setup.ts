/** The Slack app manifest with the bot's name and description filled in. */
export function manifestFor(template: string, name: string, description: string): string {
  // JSON strings are valid YAML, so quoting this way survives names with colons or quotes.
  // Replacer functions, unlike replacement strings, leave a "$" in the name as it is.
  return template
    .replace(/^(\s*(?:name|display_name):) .*$/gm, (_, key) => `${key} ${JSON.stringify(name)}`)
    .replace(/^(\s*description:) .*$/m, (_, key) => `${key} ${JSON.stringify(description)}`);
}

/** Slack's "create app" page with the manifest filled in. */
export function createAppUrl(manifest: string): string {
  return `https://api.slack.com/apps?new_app=1&manifest_yaml=${encodeURIComponent(manifest)}`;
}

export type Envelope = {
  payload?: { event?: { type?: string; channel_type?: string; subtype?: string; bot_id?: string; user?: string; text?: string } };
};

/** The member ID of the person who wrote a Socket Mode envelope's message, when it is a DM to the bot with code in it. */
export function dmSender(envelope: Envelope, code: string): string | undefined {
  const event = envelope.payload?.event;
  // Bots and edits don't count: only a message someone typed says who they are.
  if (event?.type === "message" && event.channel_type === "im" && !event.subtype && !event.bot_id && event.text?.includes(code)) return event.user;
}

/** The Grok Bot secret that holds this bot's Slack token, like SLACK_BOT_TOKEN_DARIO_U0456WXYZ. */
export function secretName(botName: string, botMemberId: string): string {
  // A Grok account's bots share their secrets, so a name two bots use lets one overwrite the other's token.
  // Bot names can repeat, like one Grok Bot in two workspaces, but the bot's member ID is its own.
  const name = botName.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
  return ["SLACK_BOT_TOKEN", name, botMemberId].filter(Boolean).join("_");
}

/** The message that asks the Grok Bot to create its webhook routine, with the routine prompt's blanks filled in. */
export function routineRequest(prompt: string, routineName: string, fill: { memberId: string; botMemberId: string; secret: string }): string {
  return `Create a routine called "${routineName}" with a webhook trigger. Use the text below as its instruction, word for word.

${prompt.replaceAll("<YOUR MEMBER ID>", fill.memberId).replaceAll("<BOT MEMBER ID>", fill.botMemberId).replaceAll("<SECRET NAME>", fill.secret)}`;
}
