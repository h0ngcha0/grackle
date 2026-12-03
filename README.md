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

- **A teammate, not a tool.** One Slack app per bot: @mention it, DM it, invite it to channels.
- **It knows the conversation.** Each message reaches the bot with the thread or DM around it.
- **It can read along.** With `listen` on, a bot follows group chats and speaks up when it has
  something to add.
- **It works with other agents.** Other bots can @mention it, and it never acts for you on
  their say-so without asking you first.
- **Nothing to expose.** Slack's Socket Mode means no public URL, open ports or TLS.
- **Guided setup.** `npm run add-bot` opens Slack for you, checks every token, writes the
  config, and then checks that messages get through.
- **No restarts.** Add, change or remove a bot in `bots.json` while grackle runs, and only that
  bot connects, reconnects or disconnects.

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

grackle owns the Slack side: one Slack app per bot, connected over Socket Mode. When someone
mentions a bot or DMs it, grackle forwards the message, with the earlier messages of the thread
or DM as context, to that bot's webhook routine. The Grok Bot then posts its answer back to
Slack itself, as its own Slack app.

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
npm start   # in another terminal, when add-bot asks
```

`npm run add-bot` sets up one Grok Bot. Run it once per bot, on a computer with a browser and
the Grok Bot app at hand. It:

1. opens Slack's "create app" page with the bot's manifest filled in, then the app's install
   page, and checks the app's two tokens with Slack;
2. finds your member ID from a code you send the bot in Slack;
3. puts the bot token on your clipboard for a Grok Bot secret of the bot's own, like
   `SLACK_BOT_TOKEN_ALLEN_U0456WXYZ`, then a message that asks the bot to create its webhook routine,
   with your member ID filled in;
4. asks for the routine's webhook URL and key, saves the bot to `bots.json`, and can send a
   test run;
5. waits while you start grackle: for the bot's hello in your Slack DMs, then for grackle's 👀
   on a message you send the bot and the bot's answer. If one doesn't come, it says what to
   check.

For a step-by-step walkthrough with screenshots of Slack and Grok, see
[Add a bot with `npm run add-bot`](docs/add-bot.md).

DMs work right away. To use a bot in a channel, run `/invite @Allen` there and mention it.

## Run it

grackle only makes outgoing connections, and the heavy lifting happens in Grok's cloud. It
must be running to hear Slack, though: mentions sent while it is offline are missed. Your
laptop is fine for trying it out. For everyday use, run it on any small always-on machine,
such as a cheap VPS, a home server or a Raspberry Pi.

### With Node.js

```bash
npm start
```

`npm start -- --config path/to/bots.json` reads the config from somewhere else.

### With Docker

Build the image:

```bash
docker build -t grackle .
```

To build on one kind of machine for another, for example on an Apple silicon Mac for an x86
server:

```bash
docker buildx build --platform linux/amd64 -t grackle .
```

How and where you run it is up to you. The container reads `/config/bots.json` and runs as user
ID 1000, so that user needs to be able to read the file. When a bot has a rotating app token,
it also needs to write to the folder, where grackle keeps the refreshed tokens, and to read and
write `bots.tokens.json` if you move one in (for example, `chown 1000 config/bots.tokens.json`).
`npm run add-bot` makes `bots.json` readable only by you. Mount the folder that holds
`bots.json` rather than the file, so the container keeps seeing it after an editor saves a new
copy. For example:

```bash
docker run -d --name grackle --restart unless-stopped -v "$PWD/config:/config" grackle
```

To add a bot later, run `npm run add-bot` where you keep `bots.json`, and copy the file to the
server. The running relay connects the new bot within seconds, and the other bots carry on.
Earlier versions of grackle wrote refreshed tokens into `bots.json`. If one ran with your
config, copy the server's `bots.json` back once and keep that copy from then on.

## Configuration

`bots.json` holds one entry per bot. `npm run add-bot` writes it for you; see
[`bots.example.json`](bots.example.json) for its shape. grackle only reads it, and picks up
changes within seconds of a save: it connects added bots, reconnects changed ones and
disconnects removed ones, leaving the others alone. If a save has a mistake in it, grackle logs
it and keeps the bots running as they were.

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

A rotating app token expires every 12 hours, so grackle refreshes it and keeps each new pair
in a file of its own next to the config, `bots.tokens.json`. Leave that file where the relay
runs. If you move the relay to another machine, stop it and move `bots.tokens.json` along with
`bots.json`, and never run two relays with the same bot. `bots.json` keeps the tokens you put in
it. If you put a new token in it, for example after generating one in Slack, grackle starts over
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

The routine's instruction is in [`routine-prompt.txt`](routine-prompt.txt). It tells the Grok
Bot how to read the webhook body, when to reply, how to post to Slack, and that only you may
ask it to use your private apps, such as email, calendar or files.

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
  `listen` reading along). For `chat`, `text` is the latest message from a person once the
  conversation has gone quiet, as it reads then, and `context` runs up to now, so it includes
  `text` and anything said after it.
- `thread_ts` is `null` when the reply goes at the top level of the DM or conversation.
- `from_bot` is `true` when another bot wrote `text`.
- Mentions keep the member ID after the name, so the Grok Bot can mention or DM that person
  itself.
- `context` holds up to 20 messages, trimmed from the oldest end so that `text` and `context`
  together stay within about 4,000 characters, the limit Grok's staff have given for a webhook
  call. If the newest message is too long on its own, it is cut short.

## Good to know

- **Replies take a while.** Every message starts a new routine run, which is slower than live
  chat and can start a few minutes late when Grok is busy. The 👀 reaction shows the message
  was picked up. A listening bot waits until a conversation has been quiet for 2 minutes (10
  at most) and then reads it in one run.
- **It uses your Grok usage.** Every run counts against your plan's usage. Grok allows 200
  runs an hour per routine and 300 an hour across all routines.
- **The runs show up in the Grok app.** Each run, and the bot's reply, appears in that bot's
  chat in the Grok Bot app.
- **Without `listen`, mention the bot every time in channels and group DMs.** It only sees
  messages there that mention it, even in a thread it has already replied in. 1:1 DMs never
  need a mention.
- **Listening bots step back when someone else is @mentioned,** and wait for the next message.
- **Several listening bots in one conversation** read it at the same moment and can't see each
  other's answers yet, so an open question may get an answer from each. Give each bot its own
  area in its persona, or let only one of them listen there.
- **Bots answer other bots only when @mentioned.** Another bot or agent can @mention a Grok
  Bot to ask for something, and gets one answer, without a mention back. A bot's other
  messages never start a run. As a backstop, a Grok Bot answers at most 5 bot mentions per
  hour in each thread, and 5 more at a channel's top level, so two bots that keep mentioning
  each other soon stop. The other bot has to post its mention as one finished message: agents
  that stream a reply by editing it as they go aren't picked up reliably, so turn that off.
- **A bot can't act for you.** When another bot asks a Grok Bot to use your private apps or to
  act on your behalf, the Grok Bot first DMs you what was asked and by whom, and acts only once
  you confirm there.
- **Approval prompts.** If Grok asks you in the app to approve the bot's Slack post, approve
  it there. Approval requests from background runs expire after 30 minutes.

## Security and terms

- `bots.json` and `bots.tokens.json` hold your Slack tokens and secrets and your webhook keys.
  Keep them private; they are git-ignored.
- Anyone who can message a bot can start a run on your Grok account. Use `allowedUsers` to
  limit who can. Keep the routine prompt's paragraphs on who may use your private apps and on
  messages from bots, so other people and bots can't use your private apps through it,
  including by writing instructions into a thread or copying your display name.
- With `listen` on, every message in the channels and group DMs the bot is in goes to Grok,
  not just the ones addressed to it. Tell the people there, and only add a listening bot to
  conversations where that's fine.
- grackle doesn't log message text.
- Grok's consumer terms say you may not make your account available to anyone else. Letting
  teammates talk to a bot on your personal plan is a grey area; the official way to do this
  is a Team plan with Team Bots. Use this at your own risk.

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
