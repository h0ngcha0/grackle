# Add a bot with `npm run add-bot`

`npm run add-bot` sets up one Grok Bot in Slack. It takes about ten minutes. You go back and
forth between the terminal, Slack in your browser, and Grok: the Grok Bot app, and the Grok
desktop app for the routine's webhook. This guide follows it step by step, with the same
numbers as add-bot's steps and a bot named Qi as the example.

## Before you start

- The Grok Bot already exists in the Grok Bot app. You also need the Grok desktop app, which
  shows a routine's webhook.
- Slack is open in your browser, signed in to a workspace where you can create apps.
- You've cloned grackle and run `npm install` (see the [quick start](../README.md#quick-start)).
- If grackle already runs somewhere with other bots, run add-bot on a copy of that `bots.json`,
  in the folder where you keep it or with `npm run add-bot -- -c path/to/bots.json`. add-bot adds
  Qi to the file and keeps the other bots, so you can copy it back when you're done.

Then run:

```bash
npm run add-bot
```

<img src="add-bot/cli-start.png" alt="add-bot starting: grackle drawn in lines next to its name, the two questions about the bot's name and description, and step 1 with its to-dos" width="620">

add-bot writes nothing to `bots.json` until step 4, so you can stop with Ctrl+C at any point
before that. After it saves, Ctrl+C only skips the checks that follow. The Slack app you
created stays, though, and so do the secret and routine in Grok. If you run
add-bot again, don't create them a second time: close the "create app" page, and paste the
same app's tokens and the same routine's webhook.

## Name the bot

```
  › Bot name, as people will see it in Slack (use its Grok name, e.g.
    Allen): Qi
  › Short description for its Slack profile:
```

The name is what people see in Slack. Use the Grok Bot's name, so everyone knows who's
talking. If `bots.json` already has a bot with that name, add-bot asks before replacing it.

The description shows on the bot's Slack profile. Press Enter to use the default one.

## 1. Create the Slack app

add-bot opens Slack's "create app" page with Qi's settings filled in. If no browser opens, type
`l` at the prompt and press Enter to see the link. Slack warns that a 3rd party created the manifest. That's add-bot,
so go on.

<img src="add-bot/slack-create-app.png" alt="Slack's Create from a manifest dialog, showing the manifest with Qi's name filled in" width="450">

Below the manifest, pick your workspace and click **Next**, then **Create**.

<img src="add-bot/slack-create-app-workspace.png" alt="The bottom of the same dialog, with the workspace picker and the Next button" width="450">

Next, Slack needs an app-level token, which lets grackle connect to Slack. Go to **Basic
Information** → **App-Level Tokens** → **Generate Token and Scopes**.

<img src="add-bot/slack-app-level-tokens.png" alt="The App-Level Tokens section of Basic Information, with the Generate Token and Scopes button" width="560">

Name the token anything you like, for example `grackle`. Only you see the name. Click **Add
Scope**, choose `connections:write`, then click **Generate**.

<img src="add-bot/slack-generate-token.png" alt="Slack's Generate an app-level token dialog, with a token name filled in and the connections:write scope added" width="600">

Copy the token, which starts with `xapp-`, and paste it into the terminal. add-bot then shows
only its start and end, as it does for every token and key you paste, so a screenshot of the
terminal doesn't give it away:

```
  › Paste the app-level token: xapp-1-A01…4e5f
```

<img src="add-bot/slack-app-token.png" alt="Slack's dialog for an app-level token, with the token blurred" width="450">

add-bot checks the token with Slack before going on. If Slack refuses it, add-bot says so and
asks again.

If the token starts with `xoxe.xapp-`, token rotation is on for the app. The token expires
every 12 hours, and grackle refreshes it. For that, add-bot also asks for the refresh token
Slack showed next to it, and for the **Client ID** and **Client Secret** from **Basic
Information** → **App Credentials**.

Optional: under **Display Information** on the same page, give the app the same picture as your
Grok Bot.

## 2. Install it in your workspace

add-bot opens the app's **Install App** page. Type `l` and press Enter for its link if no browser
opened. Click **Install**, and then click **Allow**. Copy the **Bot User OAuth Token**, which starts with
`xoxb-`, and paste it:

```
  › Paste the Bot User OAuth Token (xoxb-…): xoxb-12345…1234
  ✓ Qi is in the Acme workspace.
```

<img src="add-bot/slack-install-app.png" alt="The Install App page after installing, with the Bot User OAuth Token blurred" width="640">

Then add-bot asks who you are. It may suggest the workspace's owner. Answer `y` only if that's
you. Otherwise, add-bot shows a code for you to send Qi, which tells it your member ID:

```
  · To find your member ID, search Slack for Qi and send it this code:
    482913. It won't answer yet.
  › Then press Enter. Or paste your member ID (Slack profile → ⋮ → Copy
    member ID):
  ✓ The code came from Jane (U0123ABCD).
```

Search Slack for Qi, open its DM, and send the code. Then press Enter in the terminal. Only you
see the code, so a message with it can only come from you.

You can paste your member ID instead. To find it, open your Slack profile, click **⋮**, then
**Copy member ID**. add-bot then shows the name that goes with it, and you type `y` if it's
yours. When you replace a bot that's already in `bots.json`, add-bot asks for the pasted member
ID straight away, since grackle may already be running that Slack app.

Your member ID matters. Only this member may ask the bot to use your private apps, such as
email, calendar or files, or to act for you.

Two more questions. The capital letter in `(y/N)` is what pressing Enter answers, so type `y` for
yes:

```
  › Let only you talk to Qi for now? (y/N)
  › Let Qi read along in channels and group DMs and decide when to speak
    up? (y/N)
```

- **Let only you talk to Qi.** `y` is the safe start. Qi then answers only you, and ignores
  everyone else, other bots included. With `n`, anyone who can message Qi can start a run on
  your Grok account. That includes guests and people from other companies in shared channels.
  You can change this later with `allowedUsers` in `bots.json`. That setting is a whitelist of
  member IDs, and grackle picks up a change without a restart (see
  [Configuration](../README.md#configuration)).
- **Read along.** With `y`, Qi follows the conversation in channels and group DMs it's in, and
  speaks up when it has something useful to add. With `n`, it only answers when someone
  mentions it or sends it a DM.

## 3. Set up the bot in the Grok Bot app

add-bot puts the bot token on your clipboard. In the Grok Bot app, ask Qi to save a secret
named `SLACK_BOT_TOKEN_QI_U0456WXYZ`, and paste the token when Qi asks for it. Then press Enter in the
terminal.

```
  ✓ The bot token is on your clipboard.
    Type c and press Enter to copy it again.
  › Ask Qi to save a secret named SLACK_BOT_TOKEN_QI_U0456WXYZ, paste
    the bot token, then press Enter.
```

The name ends with Qi's name and its Slack member ID, because the Grok Bots on one Grok account
share their secrets. If two bots saved their tokens under the same name, the second token would
replace the first, and the first bot would post in Slack as the second. The member ID keeps the
name unique even when two bots share a name, like one Grok Bot in two Slack workspaces.

Next, add-bot puts a message on your clipboard. It asks Qi to create a routine with a webhook
trigger, and it holds the routine's instruction with your member ID, Qi's member ID and the
secret's name filled in. Before each post, the routine checks with Slack that the token in
that secret is Qi's own, and posts nothing if it isn't. Send the message to Qi.
Then check that the instruction of the routine Qi created matches the message word for word,
and press Enter.

```
  ✓ A message asking Qi to create its routine is on your clipboard.
    Type c and press Enter to copy it again.
  › Send it to Qi, check the routine's instruction matches it word for
    word, then press Enter.
```

If something else replaced what's on your clipboard, type `c` and press Enter to copy it again.
If add-bot never says something is on your clipboard, your computer has no clipboard command it
can use. Copy the bot token from Slack's **Install App** page again, and copy the routine message
from the terminal, where add-bot prints it instead.

Open the routine in the Grok desktop app. Its **Webhook** section has a URL and a key. Paste
both:

```
  › Paste the webhook URL: https://…
  › Paste the webhook key: f3c9e1a27b…9a0d
```

<img src="add-bot/grok-webhook.png" alt="The routine's Webhook section in the Grok desktop app, with the URL blurred and the key hidden" width="560">

## 4. Save and send a test run

```
  › Send Qi a test run after saving? It should say hello in your Slack
    DMs within minutes. (Y/n)

 4  Saved Qi to bots.json ────────────────────────────────────────── 4/5
    From here on, Ctrl+C only skips the checks.
  ✓ Grok accepted the test run.
```

add-bot saves Qi to `bots.json` and posts a setup message in your DMs with Qi. With the test
run, it asks Qi to say hello in a thread under that message. The hello goes out through the
routine, so it arrives within minutes, even while grackle isn't running.

## 5. Start grackle with Qi

<img src="add-bot/cli-step-5.png" alt="Step 5 in add-bot: the npm start command, then a check mark each for Qi's hello, grackle's 👀 on your message, and Qi's answer" width="620">

Start grackle while add-bot waits:

- **Trying it on this computer:** run `npm start` in another terminal.
- **grackle already runs elsewhere:** copy `bots.json` to where it runs, replacing the old one.
  The running relay connects Qi within seconds. You don't need to restart it. The file must
  still list your other bots, because grackle disconnects any bot missing from it (see
  [Before you start](#before-you-start)).

Meanwhile, add-bot waits up to 10 minutes for Qi's hello, with three typing dots and a clock
while it waits. If Grok asks you in the app to
approve Qi's Slack post, approve it there. The request expires after 30 minutes.

<img src="add-bot/slack-hello.png" alt="Qi's hello in Slack DMs after the test run" width="470">

The hello only shows that Qi can post to Slack. Qi hears what people say in Slack only once
grackle runs with the new `bots.json`. So once grackle runs, send Qi a new message in your
DMs, not in a thread under the hello. grackle puts 👀 on it as soon as it hears it, and passes
it to Grok. add-bot tells you when the 👀 and Qi's answer show up. If one doesn't, it says what
to check, as in the table below.

If Qi's Slack app was made before add-bot asked for the `reactions:read` scope, add-bot can't
see the 👀, so it only tells you to look for it. To get the check, add that scope under **OAuth
& Permissions** and reinstall the app.

DMs to Qi work right away. To use Qi in a channel, run `/invite @Qi` there and mention it.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| `Slack didn't accept that token. Copy it again.` | Copy the whole token again. For the bot token, make sure the app is installed. |
| `That bot token rotates, which the relay can't refresh.` | Bot token rotation was turned on for the app. Press Ctrl+C and run add-bot again, which opens the "create app" page for a new app. |
| `The code hasn't reached Qi yet.` | Check that you sent the code to Qi, the app you just installed, then press Enter again. Or paste your member ID. |
| `Slack has no member with that ID.` | Copy your member ID again: Slack profile → **⋮** → **Copy member ID**. |
| You lost what was on the clipboard | Type `c` and press Enter at that step. If it says `Couldn't copy it.`, copy the token from Slack's **Install App** page instead. |
| `Couldn't post in your Slack DMs with Qi (…)` | The error in brackets says why. If it's `channel_not_found`, the member ID is wrong. Ask Qi to put your member ID in its routine's instruction, rather than creating a second routine. Then run add-bot again with the same app's tokens and the same routine's webhook. |
| `No hello after 10 minutes.` | Open Qi's chat in the Grok Bot app, where the run shows up. Approve Qi's Slack post if Grok asks. If the post failed, check Qi's `SLACK_BOT_TOKEN_QI_…` secret and the routine's instruction. |
| `Grok didn't accept the test run` | Check the webhook URL and key in the routine's **Webhook** section, and fix them in `bots.json`. |
| `No 👀 on your message`, or no 👀 appears on a message in Slack | grackle didn't pick it up. Check that the `bots.json` where grackle runs lists Qi, and that its log says `Qi is connected to Slack`. Messages sent before that are missed, so send yours again. Also check that you're in `allowedUsers`, and that Qi was invited to the channel. |
| `No answer after 10 minutes.`, or 👀 appears in Slack but no answer comes | grackle passed the message to Grok. Open Qi's chat in the Grok Bot app to see the run, and approve its Slack post if Grok asks. If the post failed, check Qi's `SLACK_BOT_TOKEN_QI_…` secret. |
| A bot posts as another bot, or its run says Slack's `auth.test` answered with another `user_id` | Two bots saved their tokens under the same secret name. Bots set up before add-bot named secrets after the bot all used `SLACK_BOT_TOKEN`. For each of them, follow steps 1 to 3 of **Set up a bot by hand** under [Configuration](../README.md#configuration): save its token under a name of its own, and ask it to replace its routine's instruction with the new one, rather than create a second routine. Don't run add-bot again for this: it would reset the bot's settings in `bots.json`, which can stay as they are. |
| `Couldn't pass this on to Qi on Grok (…)` | Grok refused grackle's message. Check that the webhook URL and key in `bots.json` match the routine's **Webhook** section. |
| `Stopped watching after 30 minutes.` | add-bot saw no message from you with grackle's 👀 on it. Once grackle runs, send Qi a new message in your DMs, not in a thread, and look for the 👀. If it never comes, see the `No 👀 on your message` row. |
