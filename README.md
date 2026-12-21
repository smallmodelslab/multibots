# Multibots

Bots that run on your own computers, on your ChatGPT or Grok subscription or
models you host. An open alternative to Grok Bot: each bot has a conversation, routines that wake it on
a schedule, when their webhook is called, or when an app or a web page changes, a library of the files it keeps, and the computer it runs on.

No service of ours runs the bots. Any of the user's computers running
Multibots can be a server, which keeps a copy of every bot and runs them with
its own ChatGPT or Grok sign-in or the models it connects; Settings turns server mode
off on the rest, which then only show the bots, as the phone does. Computers
find each other over Tailscale and talk directly, so a laptop chats with the
bots its always-on desktops run, and they run their routines while it sleeps.
Bots outlive any server: a run goes on from its last step on another one.
Multibots Cloud, in private testing, is a server we host, for those who turn
it on.

## Moving from OpenBots

Multibots replaces OpenBots. On macOS, quit OpenBots on every server computer,
install Multibots once from [multibots.ca](https://multibots.ca/docs/), and remove
only the old application bundle. Keep offline servers stopped until updated.
The new bundle ID is `com.multibots`; macOS's updater cannot cross bundle
IDs. Future Multibots releases update normally. Linux's existing update feed
redirects to Multibots.

The profile stays at `~/Library/Application Support/OpenBots` on macOS and
`$XDG_CONFIG_HOME/OpenBots` (normally `~/.config/OpenBots`) on Linux. Its bots,
computer ID, credentials, pairing, analytics preference, update channel,
Chromium session and extension folder remain in place. Electron keeps the
`OpenBots` encryption identity before ready and switches to the Multibots name
once ready. The Chrome extension retains its key and native host ID; protocol
3 reloads its existing unpacked installation with the new name. The peer HTTP
protocol and webhook relay namespace remain unchanged for existing peers and
queued requests. These are persistent identities, not public branding.

## Download and install

Multibots runs on Apple silicon Macs, x64 Windows and x86-64 Linux. There is
no Intel Mac version yet. On Windows, bots can't use Chrome yet.

- [macOS, Apple silicon](https://wrkrsh.com/download/multibots/mac): open the
  disk image and drag Multibots to Applications.
- [Windows, x64](https://wrkrsh.com/download/multibots/windows): run the
  installer. It installs Multibots for you alone, with no administrator rights.
- [Linux, x86-64](https://wrkrsh.com/download/multibots/linux): make the
  AppImage executable and run it.

  ```sh
  chmod +x multibots-*-linux-x86_64.AppImage
  ./multibots-*-linux-x86_64.AppImage
  ```

The links always give the newest release. Each installer's SHA-256 is in the
[release catalog](https://downloads.wrkrsh.com/multibots/channels/stable.json).

Then, as the [install guide](https://multibots.ca/docs/) covers in more
detail:

1. In Settings, sign in to ChatGPT or Grok, add models you host, or any
   combination.
2. To use bots from more than one computer, install
   [Tailscale](https://tailscale.com/download) on each, signed in as the same
   Tailscale user, and copy the pairing code from one computer's Settings
   into the others.
3. On macOS, allow what Multibots asks for: Local Network, to reach Multibots
   on your other computers (until it is allowed, they cannot connect);
   the microphone, when you start a voice chat or dictate; and, for bots to see and use
   the screen, Screen Recording and Accessibility for Multidesktop Bridge,
   which the Computer tab asks for. For bots to read
   and write your iMessages, Allow under Messages in Settings opens Full Disk
   Access, where you turn on Multibots Messages; macOS then asks whether it may
   use Messages.

## How it works

- **The runtime** (`src/runtime`) is everything but the window: one
  `multibots` executable, built with `bun build --compile`, that starts at
  login and keeps the bots running with every window closed. The app installs
  it from the release catalog the first time it opens, showing what it is
  doing, and the runtime then updates itself as the monorepo's
  `docs/self-update.md` describes, moving to a new release once no bot is
  running. Its commands: `multibots up` registers it as a login service
  (a LaunchAgent, a systemd user unit, or a Windows logon task) and starts
  it; `down` stops and removes that; `status`; `update [--check]`; `run`,
  which the service runs. Windows reach it over a socket in the data folder
  (a named pipe on Windows), never a TCP port, with the token beside it that
  only the user can read; [`packages/multibots-runtime`](packages/multibots-runtime/README.md)
  holds the protocol, the connection and the install, for any app that uses
  it. Each window says which protocol it speaks, and one that needs a newer
  runtime has it update first. The runtime is also Chrome's native messaging
  host.
- **Bots** live in each server's data folder, one folder each under
  `bots/<id>`: `bot.json`, the visible `messages.json`, the model's
  `context.json`, with its older turns, which no model is sent again, in
  `history/`, `routines.json`, its webhooks, its whiteboard, and `files/`,
  the bot's folder. Its shell starts there and what it keeps there is its
  library, but for what the user sent it, in `files/attachments/`; the model
  sees the newest four images and reaches the rest by path. `messages.json`
  also keeps the recap the bot last wrote with `write_recap` of what it has
  in progress, shown as plain text after its newest message.
- **A bot's memory** (`src/runtime/features/memory.ts`) is what it saved
  itself with `remember`, deciding what is worth it: the user's preferences,
  the rules they gave it, facts, and a dated log of its work, in `memory.json`
  beside its conversation, and facts about the user in the one all the bots
  share. Each run is told it, the newest first as room allows, and finds the
  rest with `search_memory`. The user sees, corrects and removes it by asking.
  It goes with the bot, the facts it shared included, and not with its
  conversation. Import in Settings gives what another AI assistant knows about
  the user to a bot of theirs, in its conversation.
- **Servers** (`src/runtime/replica.ts`) each keep every bot's folder. One server
  writes a bot at a time and sends each file it changes to the others at
  once, with its version: when it was written, and by which server. The one
  holding a bot while it runs or is in a voice chat writes it; an idle bot is
  written by the server its id picks among those online, and a bot woken
  then goes to the server holding the fewest of those with a model to run
  it on (`src/runtime/bots.ts`). Each
  time a server is given a bot, its run state's term goes up, and outranks
  the time a copy was written, so a server that held the bot before cannot
  write over the one holding it now. Every
  command for a bot goes to its writer, and a window asks any server. A
  server that goes away leaves its bots to the others, which go on from each
  run's last saved step. Two servers that meet, as when one comes back,
  each take what the other wrote meanwhile, and one that comes back takes
  it before it runs anything; one that comes back while none
  of them is online cannot know what they did, and may run a step again.
  Servers that cannot reach each other both run a bot until they meet, and
  its conversation then keeps what each said. A server a copy fails to
  reach gets no later one until it is handed what it missed, each bot's
  library before its own files, so it never has a step without the files
  that step made. Packages in `node_modules` and files over 200 MiB stay on
  the server that has them, and no copy writes over such a file. Each
  server also sends on, every minute, what changed in its bots' libraries
  without a run, as what a shell left running writes. Turning server mode off hands every bot
  to the servers online first; the last server cannot be turned off, nor
  one whose bots keep files over 200 MiB until the user moves them out.
- **Where a bot runs** is any server, or the one the user picks under Runs on
  in its details (`runsOn`). One with a server picked is written and run there
  while that is online, and waits while it isn't. Others prefer the user's
  computers: Multibots Cloud writes them only while no computer is online, and
  runs them only while none that is has a model.
- **Multibots Cloud** ([`relay/src/cloud.ts`](relay/src/cloud.ts)) is a server
  on the internet, one Cloudflare Durable Object for each user's, in the
  relay's Worker. It runs the runtime's own `Bots`, `Replica` and tools, on
  Claude with the user's Anthropic API key (`src/runtime/claude.ts`), its
  disk the object's SQLite storage and its clock alarms, so nothing runs
  while nothing happens and a run goes on from its last step after a
  restart. A bot's shell there is a Linux sandbox at E2B, the user's own,
  which starts for its first command, is kept paused between them, and has
  the bot's folder brought up to date before each and taken back after
  (`relay/src/shell.ts`). Files over 10 MB stay on the server or in the
  sandbox that has them. It has no voice chats, Chrome, screen, iMessage,
  Composio or Multiwork, and reaches the user's computers only as a server
  does, not their shells. Settings turns it on with an invite and a key, and
  every paired computer then keeps a WebSocket to it
  (`src/runtime/cloudLink.ts`), signed as between computers; those that
  can't reach each other over Tailscale talk through it. Turning it off
  deletes all it keeps, once one computer has every bot. The phone reaches
  it only through a computer.
- **A team bot** ([`relay/src/team.ts`](relay/src/team.ts)) is shared with
  other people: a Durable Object of its own in the relay's Worker, with no
  pairing code and no link to any computer, so nothing anyone asks of it runs
  as a person on their machine. Its owner makes it with an invite to
  Multibots Cloud and the Anthropic key that pays for everyone, and invites
  each member by a link of their own, good once. Joining trades the link's
  secret for a code the member's Multibots makes, which the owner never sees;
  each person asks at their own address, signing with their own code as one
  computer does to another, and what they may ask is a list
  (`TeamAsks`, `src/shared/features/team.ts`), the owner's apart. Each person
  has a chat of their own, hidden from everyone else, its owner included: to
  the runtime's `Bots` each chat is a bot, with its own conversation, routines,
  whiteboard and folder, and a request names none, as it is always answered
  from the asker's. A chat's shell is a sandbox of that chat's alone, with its
  folder and never a conversation; leaving or being removed deletes the chat
  and its sandbox. It has Multibots Cloud's limits (`relay/src/hosted.ts`), and
  only the features it names, so none shows a chat the others. It learns for
  everyone with `teach_team` (`relay/src/lessons.ts`): what its owner tells it
  every chat's instructions have at once, and what comes from a member, or
  from a routine, waits, seen by the owner alone, until they approve it. The
  user's servers keep which team bots they are in and the codes, sealed, pass
  on what a window asks of one, as of any bot, and hear of its changes over a
  WebSocket while a window shows them (`src/runtime/features/team.ts`).
- **The agent** (`src/runtime/bots.ts`) runs in a server's runtime with the AI SDK
  on Codex's Responses endpoint (`src/runtime/codex.ts`), on GPT-6.3 Astra where
  the ChatGPT account offers it and else its best model (`src/runtime/chatgpt.ts`),
  on Grok's subscription Responses proxy (`src/runtime/xai.ts`, `src/runtime/grok.ts`),
  and the user's own models, in the fallback order Settings sets: each model
  call goes to the first that answers (`src/runtime/fallback.ts`), so a run that loses ChatGPT
  midway carries on with the next. A model further down is had only when a
  call reaches it, and gets as much of the conversation as fits its own
  window. It has a shell on its server, and, through
  Multidesktop, on the user's other computers, and web search on ChatGPT
  (`src/runtime/tools.ts`). A run sends the
  newest turns that fit, at most about half the first model's window, and
  leaves out its oldest tools' results once its own steps would not;
  messages that arrive during a run wait for the next one. A shell command
  is done when its shell exits, so what it starts in the background goes
  on. A run saves each
  step as it finishes, with its inbox and its reply, so if the runtime quits or
  crashes, or its server goes, it goes on from its last finished step: nothing
  is lost or said twice, but a tool call in flight at that moment may run
  again.
- **Routines** are the bot's own instructions with what starts them, up to
  eight triggers each: times, a webhook, what a feature says happened, and a
  watch, which looks at a page, the answer of a tool that only reads, or a
  command's output on an interval, with no model, and starts the routine once
  that changes
  (`src/runtime/features/triggers.ts`). What is there at the first look counts
  as seen, and so does what changes while the routine is paused. A trigger but
  a time may be narrowed, to what meets conditions on its fields, and to what
  fits a description, which a model checks before a run starts; what it can't
  check starts the routine, the bot told so. One routine starts 200 runs an
  hour and all of them 300, and scheduled ones are five minutes apart; a run
  past that fails and isn't tried again. Each routine keeps its last 20 runs,
  and how each ended, in the write the run itself is saved in.
- **Group chats** (`src/runtime/features/groups.ts`, `src/features/groups`)
  are two to six of the user's bots in one conversation with them. The
  messages are in the folder the bots share, not in any bot's conversation,
  and a bot reads one in its own context, told what the group said lately. A
  message goes to the bots it names with `@`, or all with `@everyone`, and to
  the one it replies to. One that names nobody goes to the bot it calls by
  name, or that spoke last, which answers or hands it on with `pass_on`. A bot
  hands another work by naming it with `@` in what it says; after 24 messages
  of theirs with none of the user's, they stop until the user writes. The
  first to answer names the group, until the user does.
- **Webhooks** wake routines from elsewhere, such as admin.wrkrsh.com's
  alerts. With nothing of its own on the internet, Multibots takes them at a
  relay, a Cloudflare Worker and Durable Object at hooks.wrkrsh.com
  ([`relay`](relay/src/index.ts)), which holds each request until the server
  writing the bot takes it over a WebSocket, so none is lost while no server
  listens. Opening the routine from the bot's details, the user copies its
  URL and picks its sender: any that shows a Bearer key, or GitHub, Stripe,
  Slack or a sender of Standard Webhooks, which sign each request
  ([`packages/webhooks`](packages/webhooks/src/senders.ts)). The secret is
  made here, for the user to copy, or pasted from the sender. Every server
  keeps it with the bot, and the secret its writer listens with, sealed like
  the ChatGPT sign-in (`src/runtime/webhooks.ts`), and the bot never sees either. The relay keeps
  the sender's secret to check each request and to answer the sender's own
  checks while the computer sleeps. A request wakes the bot with its body and its
  headers, but for those that prove who sent it, as
  data, once it is saved with the bot's context in one write, so a request
  is never taken twice, and the relay lets it go only once every server
  online has that write, so none is lost when the server that took it goes.
  A scheduled routine is taken the same way: due, it is saved in the bot's
  inbox with when it came due, so a server that takes over before its next
  time was saved does not run it again.
- **Multiwork** is where the user asks their bots about mail, and where the
  bots answer (`src/runtime/multiwork.ts`; the protocol is Multiwork's
  `ARCHITECTURE.md`, "Bots"). A server is linked to the user's account
  through OAuth with PKCE, which Multiwork's desktop or Multibots' settings
  start and the user allows in their browser; it is linked once Multiwork
  has taken its bots, and names the account. While linked it publishes the
  bots it writes every 100 seconds, each with its hook at the relay and a
  Standard Webhooks secret, kept with the bot so every server that writes it
  publishes the same, and withdraws them when unlinked. Multiwork wakes a bot
  with a signed request to its hook, about an email it is asked about, mail
  it watches, a pipeline's step, a question answered or the coding agents it
  started in Multifactory having stopped; the runtime checks
  the signature again and that the wake is from the linked account, and
  takes it in the same write as the bot's inbox, once, to run alone. The bot
  reaches Multiwork's tools as itself, each call naming the wake its run
  answers, so that Multiwork wakes it again in the same conversation for what
  the run asked the user or started in Multifactory. What it answers is kept
  with the wake and sent as mail into that conversation, again until
  Multiwork has it, by a server linked to that account, not to its chat here. A text the
  bot writes for the user to send while it answers one keeps that account and
  that mail: the runtime shows it there, who it is to and what it says, and
  tells what became of it, in a call Multiwork's catalog leaves out so no bot
  is given it (`publish_drafts`). A run that wrote one and ends with no reply
  is answered for in the runtime's words. Texts written in a chat here or by a
  routine here never leave the user's computers.
- **The whiteboard** each bot shares with the user is Multiwork's, on the
  shared [`packages/whiteboard`](packages/whiteboard): Excalidraw's
  elements in `whiteboard.json`, its images' files in `whiteboard/`. Windows
  draw on it through the bot's server, which merges what each changed
  element by element. The bot looks with `view_whiteboard`, its elements as
  text and an image its server renders by running the installed app
  headless (its `render-whiteboard` mode, a hidden window on
  `src/renderer/whiteboard.html`), with or without a window open; with no app
  installed the bot gets the elements alone and is told why. It draws with
  `edit_whiteboard`.
- **Pages** (`src/runtime/features/pages.ts`) are what a bot turns work into:
  a report, a dashboard or a tracker, in its own HTML, which stays in its
  library, shows in the conversation as a card and opens beside it. A page's
  numbers are kept apart from its layout, so `edit_page` refreshes them, as a
  routine does, without touching the rest, and the page takes them where it
  is open without losing the filter or tab it is on. The user comments on one
  part of a page, and the comments go to the bot with their next message,
  each with that part's HTML. A button on a page runs one of the bot's
  routines once the user confirms. A page is the user's alone until they share
  it by a link anyone opens, which the relay serves
  ([`relay/src/pages.ts`](relay/src/pages.ts)) and every change reaches; it
  keeps its address for as long as it is shared. The relay knows a page by a
  secret made here, its id being the secret's hash, so only the bot's servers
  change it or take it down, and one taken down stays down. Where a change
  can't reach the relay, the link shows the page before it, and the Share menu
  has it sent again; a deleted bot's links are taken down once it is reached.
- **The screen** of a bot's server is its own to see and use, as Grok Bot's
  bots have theirs (`src/runtime/computer.ts`), through the
  [Multidesktop](https://wrkrsh.com/multidesktop) client the runtime's release
  carries beside it on a Mac, Windows and Linux: the release
  `scripts/runtime.ts` names, as Multidesktop's own release signed it, without
  its cloud and its setup app, checked with the runtime's signature before a
  release is used. So a server needs nothing but the runtime for its bots to
  use its screen. The runtime runs it without a cloud
  (`multidesktop --local`), a desktop that serves only this user's programs
  on a local socket and ends with the runtime. On Linux it needs a glibc as
  recent as Ubuntu 24.04's and a desktop session with libva, PipeWire,
  PulseAudio and xkbcommon; for apps' elements `python3-gi`,
  `gir1.2-atspi-2.0` and `at-spi2-core`; and to paste, `xclip`.
  Reading the screen's text and scroll-capturing need macOS's Vision, so a
  bot is offered them for a Mac's own screen, and for the user's other
  computers with a note that they work only on a Mac's. A bot's computer tool runs
  JavaScript in m11's computer-use REPL, the API every wrkrsh product shares,
  for the rest of its run; the model sees the newest three screenshots, and
  none are kept after. Once Settings signs m11 in to Multidesktop's cloud,
  the bot also reaches the user's other computers there: its shell and
  computer tools name the one they act on, and run on its server otherwise.
  On macOS, Multidesktop Bridge, a process of its own, needs Screen Recording
  and Accessibility, which the Computer tab asks for; when macOS has it
  start again for a grant, the runtime and its bots go on. A window on another of the user's
  computers watches the server's screen live there, over WebRTC, its offer
  handed to the desktop by that server's Multibots. A bot on this computer
  uses the screen the user sees, so nothing streams.
- **Taking over** that screen (`src/runtime/features/takeover.ts`,
  `src/features/takeover`) puts the user's mouse and keyboard on it, from its
  live view in the Computer tab or a card a bot shows when it meets a step only
  they can do, such as a passkey or a CAPTCHA. While they have it, what a bot
  was doing there or in Chrome is stopped and what any bot on that server asks
  of either waits. _I'm done_ gives it back and wakes the bot that asked;
  closing the view, or losing it for 30 seconds, only gives it back. On the
  computer itself the screen is already the user's, and one without Multibots is
  used at that computer, so there the card only waits for _I'm done_.
- **iMessage** (`src/runtime/imessage.ts`) lets bots on a Mac search and read
  the user's texts and write ones for them to send, once the user allows it
  under Messages in Settings. A text a bot writes is a draft in its
  conversation, with the text, who it goes to and Send and Don't send; the run
  ends without waiting for it, the bot's avatar shows a mark until it is
  decided, and the bot's next run is told what came of it. Nothing leaves
  before Send, and it goes over iMessage alone: someone whose newest text was
  over SMS is texted at their address, and a group over SMS, or whose name or
  people changed since the draft, isn't. A number without its country's code
  that may be two people's is refused, and who Contacts has only such a number
  for shows with the number it goes to. The draft names the Mac that wrote it,
  and only that Mac sends it, whichever server writes the bot by then; it
  keeps each text it sends in `imessage.json`, claimed first, so pressed
  twice, or stopped in the middle, one goes once. One it cannot tell went says
  so, for the user to look in Messages. A Mac that was away for 10 minutes
  after Send no longer sends it. While the server writing the bot is of a
  release before drafts, or can't be reached, the buttons are disabled; Send
  alone is while the draft's Mac is away or has server mode off.
  What macOS asks for, Full Disk Access to read Messages and leave to use
  Messages to send, goes to an app of its own in the runtime's release,
  Multibots Messages ([`src/messages-app`](src/messages-app/main.swift)), and
  not to the runtime, whose bots' shells would have it too. The runtime copies
  it beside its releases, where an update renews it in place so its entry in
  System Settings stays, and checks its signature each time it runs it. Only a bot running on that Mac has the tools, and only
  what it asks for is read.
- **Email** (`src/runtime/features/email.ts`) gives a user's bots one address
  of their own, claimed on a card a bot shows or under Email in Settings, for
  good: it can't be changed, and no name is given out twice. It is in private
  testing, on for one user at a time: the relay knows a user by their Multibots
  Cloud, whose invite `MAIL_INVITES` lists, and each claims one address. The relay
  ([`relay/src/mail.ts`](relay/src/mail.ts)) receives and sends for its domain
  through Resend, and holds each mail, for 30 days at most, until a server
  keeps it: one of the user's computers, over a WebSocket, or Multibots Cloud
  while none is online, looking every 5 minutes and leaving what is over 10 MB
  for a computer. What came and what was sent stay in the folder the bots
  share, each mail as it came (`shared/files/email/`) and what is read and
  searched of it (`shared/email/`), so every server has them and every bot of
  the user's can read them. Mail to `name+anything@` is the same address's.
  A mail the user asks for in the conversation goes out at once, unless
  Auto-review would ask about it; one a routine, another bot or anything else
  brings about waits as a draft. Routines can wait
  for mail, from the senders the user names, and only from those whose domain
  vouches for them (DMARC) unless the user says otherwise. Someone written to
  for the first time gets a message of their own, with a link to get no more,
  and whoever uses it, or whose mail bounces or who calls it spam, is skipped
  from then on. One mail goes to 50 people at most with 10 files of 10 MB
  together, and an address writes to 100 people a day, 20 of them new.
  In place of claiming one, the user can link an address at a domain of
  their own that Resend receives and sends for, on their Resend API key
  (Settings, Email): its mail is taken by asking Resend each minute
  (`src/runtime/features/email/resend.ts`), and sent through Resend, without
  the relay's notices and daily limits.
  Every bot's instructions say how to write an email, and list the mail that
  came and no bot has marked done (`mark_email_done`), the newest 20, until
  one does.
- **Handoffs** (`src/runtime/features/handoffs.ts`) let a bot message
  another with files from its folder. The other wakes, does the work, and can
  message back later, which wakes the first; neither waits. Each message is in
  both conversations, under the bot it went to or came from, which opens that
  bot. Each bot is told the others' names and what they are for, so the user
  writes `@` and a name in the composer to say who a piece of work goes to.
  There is no switch: the user tells a bot not to message others, or to ask
  first.
- **The vault** (`src/runtime/features/vault.ts`) holds the user's logins,
  contact info and secrets, such as API keys, saved in Settings, from a
  password manager's CSV file, or in a card a bot shows. Bots list it by name
  and use what is in it without being told it. A login goes only into a page
  of its own website, or one under it, in the bot's Chrome tab, and a password
  only into a password field. A fill from the vault names the website it
  goes to. If the fields move to another origin while approval is pending,
  the fill stops. The extension checks the frame's origin, fills
  the fields and shows them as dots. It leaves passwords out of all it tells
  bots, pictures too, until Chrome closes, and codes out of what it tells of
  their tab. An app on the screen can't be told its site, so the user lets each
  fill there, and a password goes only into a field that hides it. What isn't
  saved the user types into a form card, which fills it on the server whose page or
  screen it is. A secret goes into one command's environment
  (`shell_with_secrets`) and reads as ••• in its output
  (`src/shared/conceal.ts`).
- **ChatGPT** (`src/runtime/chatgpt.ts`) signs in with Codex's device code. The
  tokens stay on this computer, sealed with a key the runtime keeps in the
  system keychain (Windows' DPAPI), or on Linux without a keyring in a file
  only the user can read, as Codex keeps them (`src/runtime/seal.ts`). What
  the app sealed with Electron before the runtime existed, the app opens once
  on its first launch after the update and hands to the runtime, which seals
  it its own way before it starts.
  Each server signs in for itself, since a refresh token works once.
- **Grok** (`src/runtime/grok.ts`, `src/runtime/xai.ts`) signs in with xAI's
  device-code OAuth flow (`auth.x.ai`, using xAI's shared public Grok CLI client
  id) so bots can run chat on a Grok subscription (such as SuperGrok or an
  eligible X Premium plan) through `cli-chat-proxy.grok.com/v1`. Tokens stay
  sealed on this computer (`grok.json`), and each server signs in for itself.
  Grok joins the chat fallback list (`Order`) and does not provide voice chats,
  transcription, or image/video generation.
- **Own models** (`src/runtime/ownModels.ts`, `src/runtime/ownServer.ts`) are
  servers behind an OpenAI-style API, such as vLLM, SGLang, Ollama, LM
  Studio, mlx-audio or OpenAI's own: each an address, a model and an
  optional key, kept on each server and sealed like the ChatGPT sign-in.
  Settings adds any number of bots' models, which run on chat completions
  (a tool's screenshots go to it in a message after the tool's result, and
  ChatGPT's web searches are left out of what it said), and any number of
  a voice's transcription and speech models, as open speech models such as
  Ming's are served, and models that make the images and videos of its
  bots. Each list has its own fallback order with ChatGPT in it, but for
  videos, which it makes none of. Connecting checks the server's `/models`
  and suggests them, and has a speech model say a word: a bot that picks none of the voices its
  `/audio/voices` lists speaks in the server's own when it takes a call
  without one, as Ming's does, else in the first it lists or OpenAI's. A
  chat model's context window is the one the user gives it, else the one
  its `/models` says at the start of each run, else the last it said,
  else 128K tokens. A model
  that turns down a request for its images and takes it without them gets
  a note in each image's place from then on.
- **Connectors** (`src/runtime/connectors`) are the apps bots reach directly,
  each an MCP server and how it signs in: Notion, Linear, T3 Code and
  Multifactory in Multibots' own catalog (`catalog.ts`), and any the user adds
  on the Plugins page, by its address, with headers or a client ID if it
  takes them, or as a command on the server computer. A bot uses them all
  from one tool, `run_code`: a JavaScript REPL of its run, in QuickJS, where
  each app is an object, as in
  `const pages = await notion.search("launch plan")`, so what an app answers
  stays in a variable and the bot prints what it needs of it. A program that
  takes code as the wrkrsh products do (`m11 mcp`, `yeecell-cli mcp`) is
  another place `run_code` runs it. A bot that needs an app that isn't
  connected shows a card to connect it, and is woken once it is. Give the
  bot a public HTTPS MCP URL like `https://neokki.app/mcp` and it can request a
  new server in chat. Check the address and click Connect to contact the
  server, then sign in if asked. As with Plugins, all your bots can use it.
  A call that sends someone a message (`messages.ts`) waits as a draft,
  as Composio's do:
  known by what its tool is called, or by the catalog where the name doesn't
  tell.

  Signing in (`src/runtime/oauth.ts`, which the link to Multiwork uses too)
  is OAuth with PKCE in the browser, as the client described at
  [multibots.ca/oauth/client.json](site/public/oauth/client.json) where the
  app reads such a document, else as one that registers itself, else with the
  client ID the user gave. The keys, and the address or command of one the
  user added, are sealed on every server, so a bot has its apps wherever it
  runs. One server renews each sign-in for the rest
  (`renewing.ts`), since Notion and Linear take a refresh token once and
  Notion ends the sign-in of whoever sends an old one; another takes over
  only once that one has stayed out of sight, and of two copies of a sign-in
  the one renewed more often stands. An app only one computer reaches, such as
  its T3 Code or a command, is asked for through it.

- **Images and videos** (`src/runtime/features/media.ts`) are made by bots
  when asked, from a description, from images in the bot's folder such as
  those the user attached, or both, in the shapes and lengths Grok Bot
  offers. Images come from the ChatGPT sign-in (`gpt-image-2`, on the same
  plan as the bots) or an image model of the user's, videos from a video
  model of theirs, the first that works of each list. A model served at
  `api.x.ai` is asked as xAI's API is, and is the only one that takes a last
  frame and moments between; any other as vLLM-Omni is, OpenAI's fields and
  the size in pixels. ChatGPT has no field for a shape, so it is told it in
  words. A bot is given the tool for what its server makes and told why it
  has none for the rest; Multibots Cloud, on Claude, makes neither. A request
  a model's content rules turn down goes to no other. Each lands in the
  library, under `images/` or `videos/`, and in the conversation in its own
  shape, and opens full screen with the conversation's others
  (`openViewer` in `src/features/media/viewer.tsx`), to zoom, play, copy and
  download.
- **Plugins** (`src/runtime/plugins.ts`) are the apps bots reach through
  [Composio](https://composio.dev), on the user's own Composio API key,
  kept on each server and sealed like the ChatGPT sign-in. The Plugins
  page lists Composio's apps after the connectors, those connected first, and
  connects one with Composio's sign-in in the browser. Bots take Composio's tools from one
  session, kept across launches: they search for the tools a task needs, run
  them, and hand the user a link to connect an app that is not connected
  yet. Every computer given the same key shares its connections, since its
  Composio project has the one user `openbots`.
- **Skills** (`src/runtime/features/skills.ts`) say how to do a task: when to
  use one, what it needs, its steps, how to check the result, what to return
  and what the user approves. A bot saves one with `save_skill` when the user
  asks it to keep a process, and all the user's bots share it, as a Markdown
  file in the folder they share. Each run, a bot is told only the names and
  one-line descriptions of those it has, and reads one with `read_skill` when
  it uses it. The user reads, deletes and turns skills on or off for a bot
  under Skills in its details. One brought over with a Grok Bot, or with a bot
  someone shared, is off for the other bots until then.
- **Drafts** (`src/runtime/features/drafts.ts`): an email or a chat message a
  bot sends through an app waits as a card in its conversation, marked Needs
  approval, with whom it goes to, what it says and its files, all of which the
  user may change, and Send and Discard. Disable drafts, on a card, has that
  bot send at once what the user asks it to; what it writes unasked, as in a
  routine, waits all the same. A file that changed since the user last saw the
  draft stops the send and brings the card back with it marked. One goes out
  through the apps of the server it was written on; when that is offline,
  through those of the server writing the bot. None goes out twice: one whose
  app never answered says so, for the user to look there first. Composio's
  tools that send are known by name, the rest by what they are called
  (`src/runtime/features/appMessages.ts`). This covers what bots send with
  the apps' tools, not what they could do in their shell or a browser.
- **Grok Bot's bots** come over in the new-bot wizard (`src/runtime/grokBot.ts`):
  one of those Grok Bot's app keeps on this computer, with its name,
  instructions and colour, or one from a Grok Bot template recipe, a JSON
  file the user asks their Grok bot for. A recipe's skills become skills here,
  and what it remembers goes to the bot's memory; on its first run the bot
  sets up its routines,
  whose schedules Grok Bot gives in words, paused until the user turns them
  on, and links the apps it used.
- **Bots make new bots** (`src/runtime/features/newbots.ts`). One suggests
  another, when the user asks for it or a job should have a bot of its own,
  with a card: its name, look and job, and Dismiss and Add. Nothing exists
  until Add, which makes the bot with that job as its instructions and sends
  it a first message from the bot that suggested it, so it starts at once; the
  one that suggested it is told. Duplicate, in a bot's menu in the sidebar,
  copies its look, instructions, voice, the server it runs on and its
  routines, not its conversation or files. The copy's routines are off, as the
  bot copied still runs them, until the user turns them on.
- **The primary bot** (`src/runtime/features/primary.ts`) is the one the user
  picks as their main point of contact, with a star after its name. Its
  instructions say how the user's other bots are doing, for it to hand them
  work. Every four hours between 9:00 and 21:00 it checks in: a run that only
  looks, through its conversation, its routines and the connected apps, and
  says one thing worth offering or, mostly, nothing, which leaves no trace.
  Nobody asked for it, so a message it writes to someone waits as a draft. A
  routine it thinks of is a card the user adds or dismisses, and it tells them
  once of each app that signed them out.
- **Sharing a bot** (`src/runtime/features/templates.ts`) gives others a copy
  that starts as it does: its look, name, instructions, skills and routines,
  and never its conversation, memories, files, logins or computer. A routine
  goes with what starts it, but for a date, and for a watch that runs a command
  or a tool; a feature's own trigger goes once it says how
  (`TriggerKind.shared`).
  Share, in its details, shows all of that in a card, with what
  looks like a secret or personal in it (`templateLeaks.ts`), and what the
  card shows is what is shared: a template, kept at the relay
  ([`relay/src/template.ts`](relay/src/template.ts)) and shown on its page,
  `multibots.ca/bots/<id>` ([`site/template.ts`](site/template.ts)). Its id
  is the hash of a secret kept sealed with the bot, so only the user's
  servers update it, or take it down when the user stops sharing it or
  deletes the bot, trying until the relay has let go. Add to Multibots, on
  its page, opens the app, which shows what it holds and makes a bot of the
  user's own, with its routines paused, in their time zone, and webhooks of
  its own.
- **Peers** (`src/runtime/peers.ts`) come from `tailscale status`: the online
  devices of the same Tailscale user, not tagged devices such as shared
  servers. Each client listens on its own tailnet
  address (port 47100, or `MULTIBOTS_PORT`) and answers only those devices'
  addresses, and of those only the clients holding its pairing code
  (`src/shared/peer.ts`). Settings shows the code; the user copies one
  computer's into the others and into the phone. Every request is signed
  with the code, for the address it is sent to, and the computer answering
  proves it holds the code too, so the code never crosses the tailnet. A
  client asks a server about the bots (`packages/multibots-runtime`, `Commands`),
  which hands each bot's command to its writer, and hears what changes on
  each computer's event stream, which also tells the servers what the bots
  each one writes are doing. A client that finds another says hello, so the
  other connects back, and asks it for the computers it reaches.
- **Voice chat** is Codex's voice mode on the ChatGPT sign-in of the bot's
  server (`src/runtime/voice.ts`), or its own transcription and speech
  models, whichever comes first in the voice's fallback order once it can
  be had (one of each kind for its own); a call ChatGPT can't place falls
  back to the user's models. The window offers a WebRTC call with its
  microphone (`src/features/bots/voiceChat.ts`); the bot's server places it
  at Codex's endpoint and joins the call's socket, which hands what the user
  asks to the bot as a message and gives the voice what the bot says. The
  call takes only a voice, so the bot's language and pace go to the voice in
  words. On the user's own models, the window hears the user itself: it
  sends what they say between pauses as WAV (`voice.hear`), which the first
  transcription model that answers writes down for the bot, and plays the
  first speech model's reading of what the bot says (`voice.listen`), not
  hearing meanwhile. The bot then writes its replies to be read aloud. The
  call ends when no speech model answers. One in which something was said
  leaves a card in the conversation with its length, which opens on what was
  said.
- **Dictation and voice memos** (`src/runtime/features/voice.ts`,
  `src/features/voice`): the microphone in the composer, or Cmd/Ctrl+D while
  it is focused, pressed or held, writes what the user says where their caret
  is, a pause at a time. The bot's server writes it down, on ChatGPT's
  transcription or the user's own transcription models, in the voice's order.
  A bot sends a voice memo with `send_voice_memo`, read out by the user's
  speech models in its voice, as ChatGPT reads nothing out outside a call.
  Settings picks the microphone for both dictation and voice chats, on each
  computer its own.
- **Notifications** (`src/main/features/notifications.ts`) are the app's:
  each open one hears of every bot, whichever server runs it, and tells the
  user once, when a bot has answered or waits for them, if they are at that
  computer (used in the last two minutes, and not by a bot), the bot's chat
  isn't in front of them and the bot's are on. Back at a computer, they are
  told there of what came meanwhile. What bots say in a group chat is marked in
  the sidebar alone. The switch, which the bot turns too when asked, and how
  far the user has seen each bot are kept in the folder the bots share
  (`notifications.json`), so what they read on one computer is read on all.
- **Links** to a bot's chat are `multibots://app/v1/prompt?id=…&text=…`, the
  text put in the message box for the user to send, or the same after the #
  of `https://multibots.ca/open/` (`site/open`), a page that opens the app
  where such links can't be clicked.
- **The phone** ([`mobile`](mobile/README.md)) is a client of the user's
  servers: an Expo app in Messages' layout that reaches the user's computers
  over the tailnet as they reach each other. Given one computer's address, it
  finds the rest through it (`GET /openbots/peers`).
- **The window** (`src/renderer`, `src/features`, and `src/main`, which
  installs and starts the runtime, connects and relays) is Multiwork's
  desktop GUI in Grok Bot's layout, without a bar along the top: pinned bots in a grid over
  the rest of the user's bots, the conversation, and the bot's details beside
  it. Of a long conversation it draws only the part being read
  (`src/features/bots/reading.ts`).
- **Sections and hidden bots** (`src/features/roster`) are how the user
  organises the sidebar: a bot's menu moves it to a section, and hides it in
  Hidden Bots at the foot, where it works as before. Every server keeps them,
  and of each section and bot what changed last wins.
- **Search** (`src/features/search`) goes through what the server it asks has
  in memory, with no index: ⌘K finds bots, messages, files, links and
  routines across every chat and opens each where it is, through the newest
  50,000 messages first and older ones on request, and ⌘F finds words in the
  chat on screen. ⌘/ lists every shortcut (`src/features/shortcuts`).

## Security

A bot acts as you on its servers, and on the computers it reaches through
Multidesktop. Its shell runs commands with your permissions, unsandboxed,
and it reads web search results and the apps you connect, where it can also
change what you can. The code it writes for them runs apart, reaching only
those apps, but a command you add as a connector runs as you. Anything it reads, such as a web page, an email, a webhook's request or a
file, can try to steer it into running commands or sending your data
elsewhere (prompt injection). Give a bot only the apps you would let it act
in, and make servers only of computers you would let it use.

Auto-review, on until you turn it off in Settings, checks each thing a bot is
about to do, such as a command, an app's action or a click, before it is
done. What is plainly harmless, such as listing its own files, goes ahead at
once. For the rest the bot's model is asked, apart from the bot's run,
whether it goes ahead, is stopped, or needs you: then a card shows the action
and what it is done with, and the run waits for Allow once, Always allow,
which saves a rule, or Deny. Only your own messages count as asking for
something; what a page, an email, a webhook or another bot says never does.
A card that a routine or other background work led to closes after 30
minutes; one your message led to waits until you answer it or send the bot
something else. With Ask every time, approving a screen call runs it once on
the same computer if access is still allowed. For screen actions stopped by
Auto-review, the bot looks again before acting. Your rules,
up to 20 that ask first and 20 that allow, are in your words, and one that asks
first wins. They aren't asked about what only the two of you see: the bot's
whiteboard, its questions and drafts for you, and looking around its own tabs
in Chrome. What can't be checked, as when the model fails, asks you. For each
computer, choose separately whether bots can use its screen and run shell
commands. Each can ask every time, always allow or never allow, even with
Auto-review off. This controls the computer tool and app forms. Browser tools
and commands have separate access, and a shell can still use OS tools to see
or control a screen. What a routine checks by itself every few minutes is
reviewed once, when the routine is set, as no one is there to ask: it runs no
command on a computer where commands ask or don't run. A message you would
still be asked about waits as a draft: one through an app with a bot's drafts
off, and one from the bots' email address.

Auto-review is a model's judgement and can be wrong either way. It stops a
bot's mistakes and most attempts to steer it, not everything, so it stands
beside the care above, not in its place. It checks what a bot does, not what
its commands then do, and not the web searches its model's provider runs.

Your primary bot also reads without being asked: when it checks in, what it
finds in your connected apps goes to its model. It then has no shell, browser
or computer, and only those tools of your apps that say they change nothing;
iMessage is not among them. Auto-review doesn't check what it does then.

A bot someone shares is told what they wrote, which can steer it the same way.
Read what it holds before you add it. A bot you share is public to anyone with
its link.

Multibots Cloud, when you turn it on, keeps a copy of every bot, with its
conversation and files, and your pairing code, which lets it run commands on your
computers as they can on each other. The Worker seals the code, your
Anthropic key, the bots' webhook secrets and your apps' sign-ins with a key of its own; bots'
conversations and files rest only on Cloudflare's encryption. Whoever controls that Worker
can read your bots and run commands on your computers.

A team bot keeps everyone's chats with it at the relay, as Multibots Cloud
keeps bots. Its owner can't open another person's chat, and neither can the
bot while it talks to someone else, but whoever controls the Worker can read
them all.

Once you allow iMessage, every bot on that Mac can read all of your texts.
What it reads goes to its model and stays in its context, which each of your
servers keeps. The texts it writes wait for you to press Send, and the signed
Multibots Messages app answers only the signed runtime, so a bot's shell can't
read or send by running it. That stops a bot's mistakes, not one
steered into working around it: a bot acts as you, so it could
press Send itself through the screen or the runtime's local socket. To stop
bots reading and sending, turn Multibots Messages off in System Settings,
Privacy & Security, under Full Disk Access and Automation.

A page is a bot's own HTML, and what the bot read may have steered what it
wrote. It runs in a frame of its own, in the window and at its link: it has
no network, no storage and no way to the app or the site around it
(`src/shared/frame.ts`). The app asks before it opens a link of a page's,
showing where it leads, or runs a routine for it. One way out is left that no
browser closes: a page's script can make a WebRTC connection, which tells a
server it names that the page was opened, and may tell it what the page holds.
Once you share a page, anyone who has its link can read
it, and the relay's Worker keeps a copy it can read, until you stop sharing it
or delete it.

While you have a bot's screen, its computer and Chrome tools wait, so nothing
you type there is in a screenshot they take. A bot has a shell on that
computer too, which does not wait, and what you leave on the screen when you
are done is there for it to see. Text you paste is typed rather than put on
that computer's clipboard, unless it is long or has several lines.

The vault keeps passwords and secrets out of what bots read, so out of their
models, conversations and folders. Each of your servers keeps all of it, sealed
with its own key, Multibots Cloud included. It stops mistakes and leaks, not a
bot steered into working around it: a bot's shell runs as you, so it
could send a secret out in a command, write it to a file and read that, or open
the vault as the runtime does. A bot signs in with a saved login without
asking you. It can read contact info once a page shows it back, and anything but
a password that an app on the screen shows.

Anyone can write to your bots' email address. What they write is given to a
bot as someone else's words, never as yours, but it can still try to steer the
one that reads it, and all your bots can read all of its mail. Leave a routine
that acts on mail to the senders you trust. Mail passes through, and waits
at, the relay and Resend, which can read it. A secret your servers keep sealed
is all that says the address is yours, and it can't be had back once every one
of them is gone.

Your bots answer only your computers and phone that hold your pairing code;
other users of a computer, and other devices on your tailnet, cannot reach
them, and the data folder is yours alone to read. Anything that runs as you
can, as it could run the commands itself. A new code in Settings cuts off
every computer and phone until they are given it.

## Adding a feature

A feature is files of its own and one line in a list on each side. It edits
nothing the features share: not the protocol, `src/runtime/bots.ts` or
`tools.ts`, the conversation, Details, Settings or the sidebar. One nobody
uses costs a bot's run, the lists and the app's start nothing.

| File                             | Holds                                                                                                                                                                                                       | Listed in                       |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `src/runtime/features/<name>.ts` | The bot's tools, what its instructions say, the commands windows ask, its kinds of card, and what it keeps (`Feature`, `src/runtime/features.ts`)                                                           | `src/runtime/features/index.ts` |
| `src/features/<name>/window.tsx` | How its cards look, its button in the composer, its sections in a bot's details, in Settings and in the sidebar, its page, and its panel beside a conversation (`WindowFeature`, `src/features/feature.ts`) | `src/features/features.ts`      |
| `src/main/features/<name>.ts`    | What only the app can do, beside its window and with it closed, such as notifications (`AppFeature`, `src/main/feature.ts`)                                                                                 | `src/main/features/index.ts`    |
| `src/shared/features/<name>.ts`  | The types both sides share: its commands and what its cards hold. The phone reads them from here too                                                                                                        |                                 |

```ts
// src/shared/features/notes.ts
export type NotesCommands = {
  list: { input: null; result: string[] };
};

// src/runtime/features/notes.ts
// The notes the user kept, by the card that asked.
type Kept = { [cardId: string]: string };
export const notes = defineFeature<NotesCommands>({
  name: "notes",
  prompt: () => "Suggest a note with suggest_note when the user may want one.",
  tools: (run) => ({
    suggest_note: tool({
      description: "Asks the user whether to keep a note.",
      inputSchema: z.object({ note: z.string() }),
      execute: async ({ note }) => {
        await run.card("note", { note });
        return "Asked. You are woken with their answer.";
      },
    }),
  }),
  cards: {
    note: defineCard<{ note: string }>({
      text: ({ data, state, choice }) =>
        state === "waiting"
          ? `Keep the note “${data.note}”?`
          : `${choice === "keep" ? "Kept" : "Dropped"} the note “${data.note}”.`,
      decide: async (card, { choice }, { botId, host }) => {
        if (choice !== "keep") return;
        await host.bot(botId).update<Kept>("notes.json", {}, (kept) => ({
          ...kept,
          [card.id]: card.data.note,
        }));
        return { wake: "The user kept the note." };
      },
    }),
  },
  commands: {
    list: async (_input, { botId, host }) =>
      Object.values(await host.bot(botId!).read<Kept>("notes.json", {})),
  },
});

// src/features/notes/window.tsx
const notes = featureClient<NotesCommands>("notes");
export const notesWindow: WindowFeature = {
  name: "notes",
  cards: { note: NoteCard },
  details: [{ tab: "details", Section: lazy(() => import("./NotesSection")) }],
};
```

- **Its name** is small letters and digits, a letter first, and none a bot's
  own files have. Servers and windows say what they can do by it (`Host.can`,
  `can()`), so a feature never raises `protocol`, which stays for what every
  feature shares. A command for a server of a release before the feature
  fails with “Update Multibots on … first.”, and a window says the same on
  what it disables (`cardHold`, `featuresHold`). A runtime asks whether a
  window open on its computer has the feature with `host.window(name)`.
- **A feature is live once it is listed**: its tools and what it tells the bot
  are in every run on every server, Multibots Cloud included, and its places
  are in every window. One in progress merges its files and leaves its lines
  out of the lists until it ships; the window's flags
  (`src/features/flags.ts`) are one computer's, so they cannot hold a
  feature back on the servers.
- **Tools and what it tells the bot** (`tools`, `prompt`) are gathered as a
  run begins, beside its model. Name a tool for the feature: one named as a
  tool the bot already has is left out. One that fails is left out of the
  run, and the bot told why. `prompt` may also answer `news`, what changed
  since the bot was last told, which goes in its conversation, and `told`,
  what the next run goes by for that. Keep both quick, and read nothing a run
  may not need: they run every run of every bot. `voice` says what ChatGPT's
  voice knows of the feature in a voice chat. What a tool starts for the run,
  such as a program, closes in `run.onEnd`.
- **Commands** are asked by windows with one command of the protocol,
  `feature`. One about a bot goes to the server writing it and takes the
  bot's turn, so nothing else changes the bot meanwhile; one about none is
  answered by a server that has the feature. They answer at once: what takes
  long wakes the bot with `host.wake(botId, text)` and is done in its run.
  A feature asks one of a server of its choice with
  `host.askServer(hostId, command, input)`, for what that computer alone has:
  `host.servers()` are those online that have the feature. Those named in
  `anytime` take no turn, as they only read or wait on the internet, so
  nothing else the user asks of the bot waits for them: one may take a while.
  `host.changed(botId?)` has the windows that asked ask again; a file written
  says so itself. Analytics counts each one by name; list in `quiet` those no
  press of the user's asks, such as what only reads.
- **Files** a bot makes for the user go in its library:
  `host.bot(botId).add(path, data)` keeps one in the bot's `files` folder,
  numbered when its name is taken, and `run.show(files, text)` shows files of
  the library in the conversation (`Message.files`). `folder` there is where
  that is on this server, for `host.disk`, and `scan` sends the other servers
  what else was written in it. In the window, `files` says how a feature draws
  the types it takes, in the bot's messages and the user's, what their menu
  does with them beside Download, and with `open` what the library opens them in; a file no
  feature takes is a card that opens it. A page shows one from
  `bridge.fileUrl(botId, path)`, streamed from this computer's copy or the
  server writing the bot (`src/main/files.ts`), reads its bytes with
  `bridge.readFile`, and saves some where the user picks with
  `bridge.saveFiles`. What a bot made that is no file of its folder, such as a
  page, a feature adds to its library with `library`.
- **What the user sends** with files reaches a bot as the feature with `carries`
  brings it there (`src/features/library/send.ts`), its message said on the
  server with `host.receive`. `link` draws a link on a line of its own in a bot's
  message.
- **What makes images and videos** on a server is `host.makers("images")` or
  `("videos")`: the user's own models, and ChatGPT while signed in, which
  `host.chatgpt(path, init)` asks. It is none in Multibots Cloud.
- **Cards** are what a bot shows for the user to decide. `run.card(kind,
  data)` or `host.cards.show(botId, kind, data)` adds one, waiting, in a
  message of its own: the bot is marked in every list (`Bot.waiting`), and
  its next run is told the cards it showed last and what came of them. The
  user's answer is one command, `card.decide`, which the kind's `decide`
  handles on the server writing the bot, in the bot's turn: it settles with
  what the card then holds and, with `wake`, what to wake the bot with;
  failing, it leaves the card waiting. It is asked again for a card whose
  outcome could not be kept, so what it does goes by the card's id, as the
  note above is kept under it. `text` says the card in plain words, in its
  state: a window, phone or app that doesn't know the kind shows that, and
  for one that waits, that it takes an update to answer. A kind with no
  `decide` only shows something, such as a page, and waits for nothing.
  One that shows what the user did themselves is `known`, and doesn't mark
  the bot unread.
- **Voice**: `host.voice` writes down what the user says and reads out a bot's
  words in its voice, on the models this server's voice chats have; `hears`
  and `speaks` say whether it can. `voiceChat` hears of each voice chat that
  ended, with what was said in it.
- **A tool the bot already has**, its own or an app's, is stood in for by
  `wrap(tools, run)`, given every tool of the run and answering with those it
  has in their place: to ask the user first, or keep what was done. What it
  calls of the tool it stands in for is reviewed as below, and may wait for
  the user, who then has the whole called anew: so call that before anything
  else is done.
- **The user's apps** are reached with `host.plugins`: `run` runs a tool of
  Composio's, once, `upload` holds a file for one, and `apps` lists those
  connected, with the ones that need a new sign-in. Each computer has its
  own Composio key or none (`ready`), and Multibots Cloud has none.
- **A message to someone**, such as an email or a chat message, goes out with
  `run.send(message)`, never by a tool of the feature's own: it waits in the
  conversation as a draft the user can change and send, or goes out at once
  for a bot whose drafts they turned off (never one sent with `waits`, which
  its feature already had reviewed). The feature says how it is sent
  under a name in its `sends`, which is given the message as the user left it,
  the bytes of its files as they reviewed them, and an id that is the same
  however often that message is sent. It settles once the message is sent, and
  fails with why it wasn't, which the draft then says and waits; or with
  `MaybeSent` when it can't tell. `with` carries what only it needs, such as
  the thread a message answers.
- **What a bot does is reviewed** before it is done: a feature with `review`
  is asked about each call of a run's tools, every feature's and the bot's
  own, and lets it run, refuses it with why, or asks the user with a card of
  a kind that has `goes`. The run ends there, kept with the bot
  (`src/runtime/review.ts`), so the bot answers and runs meanwhile, and goes
  on from the same call once the user answers, after a restart too, on the
  server that asked while it is online. A call cut off as it was done is never
  done again by itself. `harmless` names the feature's tools, or what they are
  given, that only read what is the bot's or only show the user a card, so no
  review is spent on them; any other tool needs nothing and is reviewed.
  `shown` says what a call of one of its tools does in words the user knows,
  for the card and the review, where its input names things by ids, as the
  vault's `fill_from_vault` names a login by its website and username.
  What a feature does itself, in a tool's place or otherwise, isn't: ask
  `run.allows(tool, input)` first, which answers whether the reviews let it
  go ahead without the user, as a message sent with no draft does. Outside a
  run, as in a routine's check, no one can be asked: there `host.shell` runs
  nothing on a computer a feature's `unattended` says why not of.
- **What it keeps** is JSON named for it: `<name>.json`, `<name>.sealed`,
  sealed with each server's own key, or `<name>.<key>.sealed` where each of
  several secrets changes on its own, and files under `<name>/`, which `list`
  names.
  `host.bot(botId)` keeps them in the bot's folder, which the server writing
  the bot writes, and `host.shared` in the folder all the bots share, which
  any server writes. Every server keeps both, as it keeps a bot's folder. The
  newest write of a file wins. For its JSON and its sealed files, `merge` can
  keep what the newer lacks of the version it replaces: it is asked every time
  a newer one comes from another server, not only after two wrote apart, so it
  builds on the newer and answers nothing when the newer has it all, and what
  was removed is marked removed, not left out, or it comes back. Files that are
  no JSON, such as a skill's, go in `host.shared.folder`, sent on by
  `host.shared.scan()` and once a minute. Features run in Multibots Cloud
  too: reach files through `host.disk`, never `node:fs`.
- **What one server does for them all**, such as keeping a connection, is done
  where `host.leads()` says so: every server asks, and one is told yes, the
  user's computers before Multibots Cloud. It changes as servers come and go.
- **Which user asks** our relay for something of theirs, such as an email
  address, `host.asUser` says in a request's headers: the relay knows a user by
  their Multibots Cloud, and it is null without one.
- **In the background**, `start` keeps something going on every server that
  runs the bots, such as a connection, and answers what ends it; `tick` looks
  at what is due every 15 seconds. Multibots Cloud sleeps between
  (`host.sleeps`), so it keeps no connection, and wakes by when `next` says.
  What changes a bot does so only on the server writing it.
- **Having a bot look at something** nobody asked it to, as when a time comes:
  `host.look(botId, text)`, in the bot's turn, while `host.canLook(botId)`. It
  is a run that can change nothing (`Run.looks`): it has web search, the tools
  of the user's apps that say they only read, and the features' tools in their
  `looksWith`, which read or ask the user, as with a card. One with no reply
  and no card leaves nothing behind, and one that fails or is stopped says
  nothing. None begins while a server of a release before looks is online, as
  that would run it with every tool. A message it writes waits as a draft, as
  any the user didn't ask for.
- **What routines wait for**: `triggers` declares the kinds of thing that
  happen in what the feature brings, such as mail: what the bot says of one
  (`input`), and that in words for the user (`text`). `set_routine` then takes
  it beside times and a webhook, with conditions on the fields of its items
  and a description, which every kind has without doing a thing. When one
  happens, any one server, the one that heard of it, says so with
  `host.fire({ on, id, at, items })`: it goes to the servers writing the bots
  whose routines wait for it, each routine takes one `id` once, and it
  settles once every server online has that, or fails, to be fired again. The
  runs kept of a routine and the hour's limits are the bots' own
  (`src/runtime/routines.ts`), as for a time. `host.routines` reads and
  changes a bot's routines, `run` starts one now, telling the bot how the
  user asked for it, as with a button on a page, and `setRoutine`
  (`src/runtime/features/triggers.ts`) sets one as `set_routine` does, as for
  one the user adds from a card.
- **Outside a run**, in the background, `host.writes(botId)` says whether this
  server writes a bot, `host.turn(botId, act)` takes the bot's turn to change
  it, and `host.shell` and `host.tools` do what its run would with no model.
- **One bot reaches another** through `host.bots`: `send(from, to, text,
  files?)` puts a message in the other's conversation, shown and told to its
  model as from the bot (`Message.from`), and wakes it, and shows it in the
  sender's too, as to the other (`Message.to`); its files are named by their
  paths in the sender's folder. `create` makes a bot, with the
  files its folder starts with, its routines, and a first message from another
  bot, and answers the one there is for an `id` made before, such as a card's;
  `list` is every bot as a window lists them, and `messages` and `files` read
  what one has. A copy of a bot (`copyOf`) starts with the JSON files a feature
  names in `copied`.
  In a bot's turn, which a command about it and its cards' `decide` hold,
  `send` settles once the message is on its way rather than there, and to
  that bot it fails: wake it with `host.wake`, or `decide`'s `wake`.
  `host.ask(name, input, botId)` asks a command of the feature's own about
  another bot, on the server writing it, as that bot's own `host.wake` is
  only to be had there; `failed`, its last argument, takes what went wrong,
  which in a bot's turn is otherwise only logged.
- **A run whose reply is the feature's** comes of `host.wake(botId, text, {
  about, id, files })`: `about` is the feature's own name for what it
  answers, as a group chat's id. Such wakes wait with the bot's others, and
  one run reads all of the same `about`, in the bot's one context; its tools
  and prompt find it as `run.about`, `Bot.workingOn` says
  `<name>:<about>` while it goes, and what it says goes to the feature's
  `answered` in place of the bot's conversation, with the same message id
  until that settles. One `id` still waiting is taken once, and `run.reads()`
  says which a tool's run answers. `wanted` lets go of those a bot need answer
  no more, as of a group it left. Stop ends only what the bot answers now, so
  its conversation and each `about` go on apart; `working` draws what its own
  conversation says meanwhile.
- **A bot's beginning and end**: `onImport` keeps what the feature takes of a
  Grok Bot recipe, or of a bot someone shared, in the new bot's folder before
  the bot is there; `onShare` says what of the feature goes with a bot the user
  shares, such as its skills, for someone else's `onImport` to take; and
  `onDelete` removes what it keeps of a deleted bot outside its folder, which
  goes by itself.
- **The internet**: `host.relay(path, init)` asks the relay, for what has to
  be reached from anywhere.
- **What a bot made** is never put in the window itself. A feature shows it
  in a frame, `<iframe sandbox={frameSandbox} src={…}>` at
  `window.multibots.frames` + `<feature>/<bot>/<path>`, whose HTML the
  feature's `frame` command answers for that path, and which has no network
  and no way to the window (`src/shared/frame.ts`). What it sends with
  `postMessage` is a stranger's word: check each, and act only on what the
  user pressed. `window.multibots.savePdf(url, title)` saves a frame as a PDF.
- **A bot of a feature's own**, which no server of the user's runs, such as
  one someone else shares, has an id of `<name>-` and then the feature's own.
  What a window asks of it goes to `elsewhere`, on any server, which answers
  as a server does for its bots, and `host.changed(botId)` says it changed.
  The window lists those its `bots` gives beside the user's, each with what
  `bot.delete` is to it, and shows the feature's `Details` beside their
  conversations.
- **This computer** is `host.computer`: whether the bots here use its screen
  or the user's Chrome, `repls` on its screen and the user's other computers
  (`src/runtime/computer.ts`), and `take(session)`, by which the user takes
  the screen in a view of it: until that view closes, every bot's computer and
  Chrome tools there wait (`src/runtime/turns.ts`). Its Chrome is
  `host.browser`, and in a run its shell is `run.shell`, whose
  `run(command, { secrets })` puts values in the command's environment and
  takes them out of its output. A card may be decided on another server than
  the one whose tab or screen it is about: keep `host.id` in it, and
  `host.askServer` has that server do one of the feature's commands.
- **In the window**, a card's look is a component given the card, why it is held
  and `decide`; build it from `CardFrame` and `CardAction`
  (`src/features/bots/CardFrame.tsx`), which disable an answer with its hint
  rather than hide it. A section in a bot's details names its tab, and
  renders a `Section`; one in Settings a `SettingsSection`, and may open a
  bot's conversation with `onSelect`. `sidebar` is a section above the list of
  bots, `mark` a mark after a bot's name and what it means in the bot's hover
  card, `menu` a bot's items in the menu right-clicking it there opens, whose
  `MenuItem`s take why they can't be used now as `hold`, `composer` a button
  in a bot's composer, which writes where the user's caret is with `write`,
  and `pane` a page,
  with its button at the foot of the sidebar when it has an `Icon`. One with
  many pages names each by a `place` of its own, which its section in the
  sidebar is told and goes to with `onPlace`, and may have `Details` beside
  it; `create` puts its page with no place in the sidebar's New menu, and
  `dialogs` are what else that menu opens.
  `mentions` is a hook that lists what `@` offers in a bot's composer, whose
  name is written in the message as `@Name`; another composer offers a list of
  its own with `useMentions`
  (`src/features/mentions`). `found` is a hook that lists what the search
  palette finds of the feature's own below the bots, such as group chats.
  `Always` is a part with no place of its own, there
  for as long as the window is, such as a dialog that opens over any of it,
  given where the window is (`at`). `useGroups` puts bots under headings in
  the sidebar, and `conversation` is drawn over the top of a bot's chat.
  `actions` are what it does at a keystroke, from the palette (`palette`), the
  top of the sidebar (`top`) or the user's menu (`menu`), all listed under ⌘/;
  no feature listens for keys itself. Go anywhere through
  `src/features/open.ts`: `openBot(botId, { messageId, tab, reveal })` opens a
  bot at a message, or at what says `data-reveal` in its details, and
  `openPane` a page.
  `screen` adds to another computer's live screen in a bot's details, and
  `viewScreen` (`src/features/bots/screen.ts`) shows one live anywhere.
  `featureClient<Commands>(name)` asks the feature's
  commands: `use` shows what one answers, asked again when its server says it
  changed, and `call` asks one now; `useFeatureHold(name)` is why neither can
  be, as with no server that has the feature. `compose(botId, text)`
  (`src/features/compose.ts`) starts a message in the bot's composer for the
  user to go on with and send, before what they had written; `writeTo` puts one
  there whether or not the conversation is open, unless the user is writing
  something else, and `composing()` adds to what the composer on screen has.
  Load what is more than a few lines with React's `lazy`, so the window starts
  as fast with the feature as without, but not a card: until it has loaded it
  would show as one the window can't answer. `openSettings(id)`
  (`src/features/openSettings.ts`) opens Settings at an element by its id, a
  section's being `settings-` and its title. A
  part that fails is left out, and the rest of the window stays. The phone
  (`mobile/`) and Multiwork's apps show cards as their text until they are
  given a look.
- **In the app**, a feature hears what changes and asks the runtime as a
  window does, and `bridge.appFeature(feature, name, input)` is how its
  window asks it something. It starts with the app, so it does nothing then
  but listen.
- **Links** open the app from a browser, a note or another app:
  `multibots://app/v1/<name>?<params>`, each name one of a feature's `links`,
  a function given what the link carries. The app takes it
  (`src/main/links.ts`), brings its window to the front and hands it over
  once the bots are known. Anyone can write a link, so one only shows or
  fills in something for the user to agree to.
- **Beside a conversation**, `beside` is a panel in place of the bot's details,
  opened with `showBeside(botId, { feature, input })` (`src/features/beside.ts`).
  A section in a bot's details comes over its tab's own when it is `first`.
  `changeComments` (`src/features/bots/comments.ts`) adds what the user says of
  a part of something to their next message, which carries it to the bot
  (`Message.comments`). `confirm` asks before something can't be undone, or,
  `harmless`, before it does more than its button shows.
- **Testing and measuring**: `src/runtime/rig.ts` makes servers in folders of
  their own whose model says what a test has it say, as
  `src/runtime/features.test.ts` does for a feature like the one above, with
  two servers for what they share. `bun run bench` times a run, the lists and
  a server's start: run it before and after.

The iMessage draft is older than cards and stays as it is, with its own
commands (`draft.decide`, `draft.send`) and `Message.draft`, which released
runtimes, the phone and Multiwork's apps read.

## Development

Build the [native Mac client with CrossyTop](crossytop/README.md) or use the
Electron app below.

Bots use colored squircle avatars with saved hats and glasses. The new-bot
wizard (on the shared `@wrkrsh/wizard`) dresses a bot as it is made; Details →
Appearance changes its outfit later and downloads a looking-around, working or
waiting GIF.
The live avatars and exports share one SVG/motion engine in
[`src/features/avatars`](src/features/avatars/README.md). Generate a GIF from the
command line with `bun run avatar:gif --hue 215 --hat cap --glasses round --out bot.gif`.

Use Node 24 and Bun 1.4.4.

`packages/` holds copies of the wrkrsh packages Multibots shares with other
apps: client-log, composer, computer-use, electron-update, flags, glow,
multibots-runtime, pencil, webhooks, whiteboard and wizard. They are kept as they are there, so formatting and lint leave them
alone; types still check them.

```sh
cd multibots
bun install
bun run dev
```

`bun run dev` runs the runtime from source (`MULTIBOTS_RUNTIME`, the command
the app starts instead of installing one) beside the window, and
`bun run runtime -- <command>` runs its commands; closing the window leaves it
running. `MULTIBOTS_INSTALL` puts an installed runtime and its `bin/multibots`
link elsewhere, `MULTIBOTS_SERVICE` names its login service, and
`MULTIBOTS_DOWNLOADS` points both at another release catalog, so a test
install never touches the real one.

`MULTIBOTS_HOME` points a client at another data folder and `MULTIBOTS_PORT` at
another port, so more clients, servers or not, run beside the first on one
computer. Each finds the first on this computer's tailnet address, and the
rest through it.

`MULTIBOTS_RELAY` points a client's webhooks, shared pages and Multibots Cloud
at another relay, such as `wrangler dev`'s at `http://127.0.0.1:8787` (`bun
run dev` in `relay/`). For a cloud there, give `relay/.dev.vars` the Worker's
secrets: `CLOUD_INVITES`, the invites it takes; `CLOUD_KEY`, 32 random bytes
in hex that seal what it keeps; and `E2B_API_KEY` for shells. The address a
cloud is reached at is the one it is asked at, so run `wrangler dev` with
`--local-upstream` set to its own. `bun run test` in `relay/` starts one for
itself, with an Anthropic of its own, and asks it things as the runtime does.

`MULTIBOTS_SITE` is where the links of shared bots lead in place of
https://multibots.ca, such as `wrangler dev --host multibots.ca` in `site/`,
which reads them from a relay run the same way beside it.

For the bots' email there, give `.dev.vars` `MAIL_DOMAIN`, `MAIL_INVITES`, the
invites whose users may claim an address, `RESEND_API_KEY`,
`RESEND_WEBHOOK_SECRET`, and `RESEND_URL` to send nothing for real, at a
stand-in for Resend's API: `GET /emails/receiving/<id>`, the mail at its
`raw.download_url`, and `POST /emails`, with its `email.received` events signed
and POSTed to `/mail`.

`MULTIWORK_APP_URL` links to another Multiwork, such as a local one, in place
of multiwork.app.

`MULTIBOTS_MULTIFACTORY` points the Multifactory connector at another board's
MCP server, and `T3CODE_HOME` T3 Code's at another T3's folder, as T3 itself
reads it. `MULTIBOTS_OAUTH_CLIENT` is another document to sign in to apps as.

A runtime run from source uses the Multidesktop client `bun scripts/runtime.ts
multidesktop` fetches into `node_modules/.cache/multidesktop`, as `bun run dev`
does first.
`MULTIBOTS_MULTIDESKTOP` points at a Multidesktop build of one's own instead,
such as a `cargo build` directory after `./bundle-macos.sh` on macOS.

`MULTIBOTS_MESSAGES` names a program that answers in place of Multibots
Messages: one request as JSON on its input, one line of JSON on its output.
Develop against a stub that reads a database you made: the app itself answers
only a signed release, as it reads your own texts and sends real ones.

On macOS the app needs Local Network access to reach other clients; until it
is allowed, requests to and from it hang.

Checks: `bun run format:check`, `bun run lint`, `bun run typecheck`, `bun run test`
and `bun run build`, here and in `packages/multibots-runtime`; in `relay/` and
`site/`, the same but `test`.

[multibots.ca](https://multibots.ca) is [`site`](site/index.html), its own
package beside the app: the bot from `src/features/avatars` wakes up, greets
the visitor and says what it does as they scroll. `bun run dev` there serves
it. Its download buttons are wrkrsh.com's links to the current installers
(`wrkrsh.com/download/multibots/<platform>`), and a Cloudflare Worker
(`site/worker.ts`) serves the build, fills in the pages of the bots people
share, and proxies PostHog, for the site and for the app. Beside the install guide, a few pages each answer one question people
ask search and answer engines. `site/public/llms.txt` sums Multibots up for
the agents that read it, and is served for `/` to clients that ask for
Markdown; the build makes the sitemap from the pages in `site/vite.config.ts`.
The monorepo's CI deploys it when a commit that moves its `multibots`
gitlink reaches the monorepo's `main`; a merge here alone deploys nothing.

Released builds tell PostHog which features are used, whether they worked,
and what failed (`src/runtime/analytics.ts`), unless the user turns it off under
Privacy in Settings. Features in progress ship behind flags
(`src/features/flags.ts`), set under Flags in Settings; every analytics event
and log record names the flags on.

`bun run package` builds an unsigned installer for this computer into `dist/`,
and `bun run build` the runtime into `dist-runtime/release`
(`bun run runtime:pack` archives it as the release catalog serves it).
The runtime also has an Intel Mac release, for Multiwork's Intel app; a Mac
builds it with `MULTIBOTS_RUNTIME_TARGET=x86_64-apple-darwin`.
`bun scripts/runtime-smoke.ts` runs two releases of it as a user's computer
does (installed, supervised, restarted, updated), as the release workflow
does on each platform; give it a stub `tailscale` first on `PATH` on a
computer whose own Multibots uses the tailnet.
Signed installers, runtimes and JavaScript updates are released from the
wrkrsh monorepo's GitHub Actions. Installed apps update through
[`packages/electron-update`](packages/electron-update/README.md).

## License

Multibots is free software under the [GNU Affero General Public License
v3.0](LICENSE).
