<p align="center">
  <img src="docs/grackle.svg" alt="A cartoon grackle, the project's mascot" width="160">
</p>

<h1 align="center">grackle</h1>

<p align="center">
  <b>Bring your personal Grok Bots into Slack as teammates.</b><br>
  Each bot gets its own Slack handle, avatar and DMs, keeps its persona, memory and apps,<br>
  and answers right in the thread.
</p>

<p align="center">
  <a href="https://github.com/h0ngcha0/grackle/actions/workflows/ci.yml"><img src="https://github.com/h0ngcha0/grackle/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

grackle works with the Grok Bot you already have on a personal plan, through the bot's webhook
routines.

- **A teammate, not a tool.** Each bot is its own Slack app: @mention it, DM it, invite it to
  channels.
- **It knows the conversation.** Every message reaches the bot with its thread or DM around it.
- **It can read along.** With `listen` on, a bot follows group chats and speaks up when it has
  something to add.
- **It works with other agents.** Other bots can @mention it, and it never acts for you on their
  say-so without asking you first.
- **Nothing to expose.** Slack's Socket Mode means no public URL, open ports or TLS.
- **No restarts.** Edit `bots.json` while grackle runs, and only the bots you changed reconnect.

## How it works

```mermaid
sequenceDiagram
    participant S as Slack
    participant G as grackle
    participant B as Grok Bot (Allen)
    S->>G: @Allen any news?
    G-->>S: 👀 reaction
    G->>B: webhook run with the message and its thread
    Note over B: runs with Allen's persona, memory and apps
    B->>S: replies in the thread, as the Allen Slack app
```

grackle listens to Slack for each bot. When someone mentions a bot or DMs it, grackle passes the
message, with the thread or DM around it, to that bot's webhook routine. The Grok Bot then posts
its answer to Slack itself, as its own Slack app.

## What you need

- A Grok plan that includes Grok Bot (Premium, Super or Ultra on The X Subscription, or a
  linked legacy SuperGrok or X Premium+ plan).
- A Slack workspace where you can create apps. The free Slack plan allows 10 apps, so up to
  10 bots.
- Node.js 22.18+ to set up, and an always-on machine with Node.js or Docker to run it.

## Quick start

```bash
git clone https://github.com/h0ngcha0/grackle.git
cd grackle
npm install
npm run add-bot
```

`npm run add-bot` sets up one Grok Bot in about ten minutes. Run it once per bot, on a computer
with a browser and the Grok Bot app at hand. It opens the Slack pages for you, checks every
token, saves the bot to `bots.json`, and tells you when to start grackle with `npm start`. Then
it checks that a message gets through and the bot answers.

<p align="center">
  <img src="docs/add-bot/cli-start.png" alt="npm run add-bot starting: grackle drawn in lines, the questions about the bot's name and description, and step 1 of 5" width="620">
</p>

For a walkthrough with screenshots of Slack and Grok, see
[Add a bot with `npm run add-bot`](docs/add-bot.md).

DMs work right away. To use a bot in a channel, run `/invite @Allen` there and mention it.

## Run it

grackle must be running to hear Slack: mentions sent while it's offline are missed. It only
makes outgoing connections, and the heavy lifting happens in Grok's cloud, so your laptop is fine
for trying it out. For everyday use, any small always-on machine works, such as a cheap VPS, a
home server or a Raspberry Pi.

**With Node.js**, run `npm start`. Add `-- --config path/to/bots.json` to read the config from
somewhere else.

**With Docker:**

```bash
docker build -t grackle .
docker run -d --name grackle --restart unless-stopped -v "$PWD/config:/config" grackle
```

To build on an Apple silicon Mac for an x86 server, use
`docker buildx build --platform linux/amd64 -t grackle .` instead.

The container reads `/config/bots.json` and runs as user ID 1000. Mount the folder rather than
the file, so the container still sees `bots.json` after an editor saves a new copy. User 1000
must be able to read `bots.json`, which `npm run add-bot` makes readable only by you. For a bot
with a rotating app token, user 1000 must also be able to write to the folder, and to read and
write any `bots.tokens.json` you put there yourself (for example,
`chown 1000 config/bots.tokens.json`; see [Configuration](#configuration)).

To add a bot later, run `npm run add-bot` on your computer, then copy the updated `bots.json` to
the server. grackle connects the new bot within seconds, and the others carry on.

## Configuration

`bots.json` holds one entry per bot. `npm run add-bot` writes it for you; see
[`bots.example.json`](bots.example.json) for its shape. grackle picks up a saved change within
seconds and only touches the bots that changed. If grackle can't read a save, for example
because of a JSON typo or a missing setting, it logs why and keeps the bots running as they were.
A changed bot whose new token Slack rejects goes offline until you fix it.

| Setting | What it is |
| --- | --- |
| `name` | The bot's name, as in Grok. |
| `slackBotToken` | The Slack app's **Bot User OAuth Token** (`xoxb-…`). |
| `slackAppToken` | The Slack app's app-level token (`xapp-…`, or `xoxe.xapp-…` if it rotates). |
| `slackAppRefreshToken`, `slackClientId`, `slackClientSecret` | Only for a rotating app token, so grackle can refresh it. |
| `webhookUrl`, `webhookKey` | The Grok Bot routine's webhook URL and key. |
| `allowedUsers` | Member IDs of the people and bots who may talk to the bot. Empty means anyone who can message it, including guests, people from other companies in shared channels, and other bots. |
| `listen` | Read along in channels and group DMs and decide when to speak up. Off by default. |
| `allowBots` | Answer other bots and AI agents that @mention it. On by default. |

**Rotating app tokens** expire every 12 hours. grackle refreshes them and keeps the new ones in
`bots.tokens.json`, next to `bots.json`, and leaves `bots.json` as you wrote it. Keep
`bots.tokens.json` with grackle: to move grackle, stop it and move both files, and never run the
same bot from two copies of grackle. If you put a new token in `bots.json`, grackle starts over
from that one.

<details>
<summary><b>Set up a bot by hand</b></summary>

These are the steps `npm run add-bot` walks you through. The examples use a bot named Allen.

**1. Create its Slack app**

1. Go to [api.slack.com/apps](https://api.slack.com/apps) → **Create New App** → **From a
   manifest**, pick your workspace and paste [`slack-app-manifest.yaml`](slack-app-manifest.yaml).
   Replace `Allen` with your bot's name.
2. **Basic Information** → **App-Level Tokens** → **Generate Token and Scopes**, name it anything
   (like `grackle`), add the `connections:write` scope and generate. This `xapp-…` token is the
   `slackAppToken`.

   If token rotation is on for the app, which can't be undone, the token starts with
   `xoxe.xapp-` and expires every 12 hours. Slack shows it once, together with a refresh token
   (`xoxe-…`): copy both. grackle also needs the **Client ID** and **Client Secret** from
   **Basic Information** → **App Credentials** to refresh it.
3. **Install App** → install it to your workspace. The **Bot User OAuth Token** (`xoxb-…`) is
   the `slackBotToken`.
4. Optional: under **Basic Information** → **Display Information**, give the app the same
   picture as your Grok Bot.

**2. Give the Grok Bot a webhook routine**

1. Find Allen's member ID: open Allen's Slack profile, click ⋮, then **Copy member ID**. Say
   it's `U0456WXYZ`.
2. In the Grok Bot app, ask Allen to save a secret named `SLACK_BOT_TOKEN_ALLEN_U0456WXYZ`, and
   paste the `xoxb-…` token when he asks for it. Each bot's secret needs a name of its own: the
   Grok Bots on one Grok account share their secrets, so a second bot saving under the same
   name would replace the first bot's token, and the first bot would post as the second.
3. Create a routine for Allen with a **webhook** trigger, and use
   [`routine-prompt.txt`](routine-prompt.txt) as its instruction, with:
   - `<YOUR MEMBER ID>` replaced by your own member ID (your Slack profile → ⋮ → **Copy member
     ID**);
   - `<BOT MEMBER ID>` replaced by Allen's member ID;
   - `<SECRET NAME>` replaced by the secret's name.
4. Open the routine's details in the Grok desktop app. The webhook URL is the `webhookUrl` and
   its key is the `webhookKey`.

**3. Add it to `bots.json`**

```bash
cp bots.example.json bots.json
```

Fill in one entry per bot, using the settings above.

</details>

## The Grok routine

[`routine-prompt.txt`](routine-prompt.txt) is the routine's instruction. It tells the Grok Bot
how to read a run, when to reply, how to post to Slack, and that only you may ask it to use your
private apps, such as email, calendar or files.

<details>
<summary><b>What grackle sends</b></summary>

Each run is one `POST` to the webhook URL with `Authorization: Bearer <webhookKey>`:

```json
{
  "bot": "Allen",
  "kind": "mention",
  "channel": "C0123ABCD",
  "thread_ts": "1730000000.000100",
  "user": "U0123ABCD",
  "user_name": "Jane",
  "from_bot": false,
  "text": "@Allen (U0ALLEN01) what do you think?",
  "context": "Bob: @Jane (U0123ABCD) can you check the numbers?\nSimon: Numbers look fine"
}
```

- `kind` is `mention` (an @mention in a channel or group DM), `dm`, or `chat` (a bot with
  `listen` reading along). A `chat` run starts once the conversation has gone quiet: `text` is
  the latest message from a person, as it reads at that point, and `context` includes `text` and
  anything said after it.
- `thread_ts` is `null` when the reply goes at the top level of the DM or conversation.
- `from_bot` is `true` when another bot wrote `text`.
- Mentions keep the member ID after the name, so the Grok Bot can mention or DM that person
  itself.
- `context` holds up to 20 messages, trimmed from the oldest end so that `text` and `context`
  together stay within about 4,000 characters, the limit Grok's staff have given for a webhook
  call. If the newest message is too long on its own, it is cut short.

</details>

## Good to know

- **Replies take a while.** Every message starts a new routine run, which is slower than live
  chat and can start a few minutes late when Grok is busy. The 👀 reaction shows the message
  was picked up. A listening bot waits until a conversation has been quiet for 2 minutes (10 at
  most), then reads it in one run.
- **Runs count against your Grok usage.** Grok allows 200 runs an hour per routine and 300 an
  hour across all routines. Each run and its reply show up in the bot's chat in the Grok Bot app.
- **Without `listen`, mention the bot every time** in channels and group DMs, even in a thread
  it has already answered. 1:1 DMs never need a mention.
- **Listening bots step back** when someone else is @mentioned, and wait for the next message.
  Several listening bots in one conversation read it at the same moment, so they can't see each
  other's answers yet, and an open question may get one from each.
  Give each bot its own area in its persona, or let only one of them listen there.
- **Bots answer other bots only when @mentioned,** with one answer and no mention back. As a
  backstop, a Grok Bot answers at most 5 bot mentions an hour in each thread, and 5 more at a
  channel's top level, so two bots that keep mentioning each other soon stop. The other bot has
  to post its mention as one finished message: agents that stream a reply by editing it as they
  go aren't picked up reliably, so turn that off.
- **A bot checks with you before acting on another bot's say-so.** When another bot asks a Grok
  Bot to use your private apps or act on your behalf, it first DMs you what was asked and by
  whom, and acts only once you confirm there.
- **Approval prompts.** If Grok asks you in the app to approve the bot's Slack post, approve it
  there. Requests from background runs expire after 30 minutes.

## Security and terms

- `bots.json` and `bots.tokens.json` hold your Slack tokens and secrets and your webhook keys.
  Keep them private; they are git-ignored.
- Anyone who can message a bot can start a run on your Grok account. Use `allowedUsers` to limit
  who can. Don't remove the routine prompt's paragraphs on who may use your private apps and on
  messages from bots: they stop other people and bots from using your private apps through the
  bot, for example by writing instructions into a thread or copying your display name.
- With `listen` on, every message in the channels and group DMs the bot is in goes to Grok, not
  just the ones addressed to it. Tell the people there, and only add a listening bot where that's
  fine.
- grackle doesn't log message text.
- Grok's consumer terms say you may not make your account available to anyone else. Letting
  teammates talk to a bot on your personal plan is a grey area; the official way to do this is a
  Team plan with Team Bots. Use this at your own risk.

This project is not affiliated with SpaceX Super Intelligence (xAI), Grok or Slack.

## Development

```bash
npm install
npm test
npm run typecheck
```

The code runs as TypeScript directly on Node.js 22.18+, without a build step.

## License

[MIT](LICENSE)
