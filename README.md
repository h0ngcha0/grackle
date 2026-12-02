# grackle

Bring your personal Grok Bots into Slack as their own teammates. Each bot gets its own
@handle, avatar and DMs, keeps its persona, memory and connected apps, and answers in the
thread where it was asked.

This relay works with the Grok Bot you already have on a personal plan, through the bot's
webhook routines.

```
 Slack                         grackle                           Grok Bot (cloud)
 ─────                         ───────                           ────────────────
 "@Allen any news?"  ───────▶  adds 👀, collects the thread,  ──▶ Allen's webhook routine runs
                               calls Allen's webhook              with his memory and apps
 Allen replies in the thread  ◀──────── chat.postMessage with the Allen Slack app's token
```

The relay owns the Slack side: one Slack app per bot, connected over Socket Mode. When
someone mentions a bot or DMs it, the relay forwards the message, with the earlier messages
of the thread or DM as context, to that bot's webhook routine. The Grok Bot then posts its
answer back to Slack itself, as its own Slack app.

## What you need

- A Grok plan that includes Grok Bot (Premium, Super or Ultra on The X Subscription, or a
  linked legacy SuperGrok or X Premium+ plan).
- A Slack workspace where you can create apps. The free Slack plan allows 10 apps, so up to
  10 bots.
- An always-on machine with Node.js 22.18+ or Docker.

## Where to run it

Socket Mode only makes outgoing connections, so there is no public URL, port forwarding or
TLS to set up, and the heavy lifting happens in Grok's cloud. The relay must be running to
hear Slack, though: mentions sent while it is offline are missed. Your laptop is fine for
trying it out. For everyday use, run it on any small always-on machine: a cheap VPS, a home
server or a Raspberry Pi.

## Get started

```bash
git clone https://github.com/h0ngcha0/grackle.git
cd grackle
npm install
npm run add-bot
npm start
```

`npm run add-bot` sets up one Grok Bot. Run it once per bot, on a computer with a browser and
the Grok Bot app at hand. It:

1. opens Slack's "create app" page with the bot's manifest filled in, then asks for the
   app's two tokens and checks them with Slack;
2. puts the bot token on your clipboard for the Grok Bot's `SLACK_BOT_TOKEN` secret, then a
   message that asks the bot to create its webhook routine, with your member ID filled in;
3. asks for the routine's webhook URL and key, saves the bot to `bots.json`, and can send a
   test run so the bot says hello in your Slack DMs.

DMs work right away. To use a bot in a channel, run `/invite @Allen` there and mention it.
[Set up a bot by hand](#set-up-a-bot-by-hand) explains each setting in `bots.json`, if you
want to change one later.

## Set up a bot by hand

These are the steps `npm run add-bot` walks you through. The examples use a bot named Allen.

### 1. Create its Slack app

1. Go to [api.slack.com/apps](https://api.slack.com/apps) → **Create New App** → **From a
   manifest**, pick your workspace and paste [`slack-app-manifest.yaml`](slack-app-manifest.yaml).
   Replace `Allen` with your bot's name.
2. **Basic Information** → **App-Level Tokens** → **Generate Token and Scopes**, add the
   `connections:write` scope and generate. This `xapp-…` token is the `slackAppToken`.

   If token rotation is on for the app, which can't be undone, the token starts with
   `xoxe.xapp-` and expires every 12 hours. Slack shows it once, together with a refresh token
   (`xoxe-…`): copy both. The relay refreshes the token itself and saves each new pair to
   `bots.json`. For that it also needs the **Client ID** and **Client Secret** from **Basic
   Information** → **App Credentials**.
3. **Install App** → install it to your workspace. The **Bot User OAuth Token** (`xoxb-…`)
   is the `slackBotToken`.
4. Optional: under **Basic Information** → **Display Information**, give the app the same
   picture as your Grok Bot.

### 2. Give the Grok Bot a webhook routine

1. In the Grok Bot app, ask Allen to save a secret named `SLACK_BOT_TOKEN`, and paste the
   `xoxb-…` token when he asks for it.
2. Create a routine for Allen with a **webhook** trigger, and use
   [`routine-prompt.txt`](routine-prompt.txt) as its instruction, with `<YOUR MEMBER ID>`
   replaced by your Slack member ID (Slack profile → ⋮ → **Copy member ID**).
3. Open the routine's details. The webhook URL is the `webhookUrl` and its key is the
   `webhookKey`.

### 3. Add it to `bots.json`

```bash
cp bots.example.json bots.json
```

Fill in one entry per bot. `allowedUsers` is a list of Slack member IDs, of people and of
other bots, that may talk to the bot (Slack profile → ⋮ → **Copy member ID**). Leave it empty
to let anyone who can message the bot talk to it, including guests, people from other
companies in shared channels, and other bots.

By default a bot only answers @mentions and DMs. Set `listen` to `true` to have it read along
in the channels and group DMs it is in and decide for itself when to speak up, like a person
in a group chat.

Other bots and AI agents can ask a bot something by @mentioning it, if `allowedUsers` lets
them. Set `allowBots` to `false` to have it ignore all bots.

For a rotating app token, also fill in `slackAppRefreshToken`, `slackClientId` and
`slackClientSecret`. The relay then rewrites `bots.json` each time it refreshes the token, so
reload the file in your editor before you change it. Saving an older copy would put back a
refresh token Slack has already used.

### 4. Invite it to channels

DMs work right away. To use a bot in a channel, run `/invite @Allen` there and mention it.

## Run it

### On your machine

```bash
npm start
```

`npm start -- --config path/to/bots.json` reads the config from somewhere else.

### On a server, with Docker

Run `npm run add-bot` on your computer, then copy `bots.json` to the server and run:

```bash
docker build -t grackle .
mkdir -p config && mv bots.json config/ && sudo chown 1000 config/bots.json
docker run -d --name grackle --restart unless-stopped -v "$PWD/config:/config" grackle
```

The container runs as user ID 1000. `npm run add-bot` makes `bots.json` readable only by you,
so the `chown` lets the container read it, and write it when it refreshes a rotating app
token. The folder is mounted rather than the file so the container keeps seeing `bots.json`
after an editor saves a new copy of it. Check the logs with `docker logs -f grackle`, and run
`docker restart grackle` after editing `bots.json`.

To add a bot later, start from the server's copy, since the relay may have refreshed tokens in
it: run `docker stop grackle`, copy `config/bots.json` to your computer, run
`npm run add-bot -- --config <that copy>`, copy it back over `config/bots.json`, and run
`docker start grackle`.

## Routine prompt

The routine's instruction is in [`routine-prompt.txt`](routine-prompt.txt). It tells the Grok
Bot how to read the webhook body, when to reply, how to post to Slack, and that only you may
ask it to use your private apps, such as email, calendar or files.

## What the routine receives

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

`kind` is `mention` (an @mention in a channel or group DM), `dm`, or `chat` (a bot with
`listen` reading along). For `chat`, `text` is the latest message from a person once the
conversation has gone quiet, as it reads then, and `context` runs up to now, so it includes
`text` and anything said after it. `thread_ts` is `null` when the reply goes at the top level
of the DM or conversation. `from_bot` is `true` when another bot wrote `text`. Mentions keep
the member ID after the name, so the Grok Bot can mention or DM that person itself.

`context` holds up to 20 messages, trimmed from the oldest end so that `text` and `context`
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

- `bots.json` holds your Slack tokens and secrets and your webhook keys. Keep it private; it
  is git-ignored.
- Anyone who can message a bot can start a run on your Grok account. Use `allowedUsers` to
  limit who can. Keep the routine prompt's paragraphs on who may use your private apps and on
  messages from bots, so other people and bots can't use your private apps through it,
  including by writing instructions into a thread or copying your display name.
- With `listen` on, every message in the channels and group DMs the bot is in goes to Grok,
  not just the ones addressed to it. Tell the people there, and only add a listening bot to
  conversations where that's fine.
- The relay doesn't log message text.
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
