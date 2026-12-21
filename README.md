<p align="center"><a href="https://wantre.github.io/claudybot/en/"><img src="docs/og.png" alt="ClaudyBot: Claude Code on your PCs, in your pocket" width="100%"></a></p>

<h1 align="center">ClaudyBot</h1>

<p align="center">Claude Code works on your PCs. You decide from your phone.<br>
  <a href="https://wantre.github.io/claudybot/en/"><b>See the site</b></a> · <a href="https://github.com/Wantre/claudybot/releases/latest/download/ClaudyBot-Setup.exe"><b>Download for Windows</b></a> · <a href="https://github.com/Wantre/claudybot/releases/latest/download/ClaudyBot.apk"><b>Download the APK</b></a> · <a href="docs/REMOTE.md">Guide (French)</a> · <a href="SECURITY.md">Security</a> · <a href="CHANGELOG.md">Changelog (French)</a> · <a href="README.fr.md">Français</a>
</p>

<p align="center">
  <a href="https://github.com/Wantre/claudybot/releases/latest"><img alt="Version" src="https://img.shields.io/github/v/release/Wantre/claudybot?style=flat-square&labelColor=150d09&label=version&color=ee8a4e"></a>
  <img alt="Windows" src="https://img.shields.io/badge/Windows-10%C2%B7%2011-bda391?style=flat-square&labelColor=150d09">
  <img alt="Android" src="https://img.shields.io/badge/Android-8%2B-bda391?style=flat-square&labelColor=150d09">
  <img alt="Tailscale" src="https://img.shields.io/badge/network-Tailscale%20only-f6eadf?style=flat-square&labelColor=150d09">
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-ee8a4e?style=flat-square&labelColor=150d09"></a>
</p>

---

**ClaudyBot** is a small server plus an app (phone and desktop) that lets you pick up, from anywhere, the [Claude Code](https://docs.claude.com/en/docs/claude-code) conversations running on **your own PCs**. Projects and keys stay on your machines: the phone talks to your PCs over your private [Tailscale](https://tailscale.com) network, never over the open Internet.

> Independent project, not affiliated with Anthropic. "Claude" and "Claude Code" are Anthropic trademarks. ClaudyBot drives the official `claude` tool already installed and signed in on your PC; it bypasses no limit. The app is available in English, French and Spanish. Screenshots show sample data.

## New in 2.33

Dictate your ideas, let the phone listen to a meeting, follow Claude’s work in pictures, and put a page online in two taps.

<table><tr><td width="260" valign="top"><img src="docs/media/tel-idees.webp" alt="Dictating ideas inside a conversation: Claude points out what is missing while you talk (French interface)." width="240"></td><td valign="top">
<ul>
<li><b>New models show up on their own</b>: Opus 5.6 and Sonnet 5.6 are in, and the next ones will appear without a ClaudyBot update: name, price and context come from the Claude Code release notes.</li>
<li><b>Write your ideas, not just say them</b>: The Ideas card now has a text field; Claude also suggests what you hadn’t thought of while you type, with the mic on or off.</li>
<li><b>Meetings</b>: Put the phone on the table: it listens, then Claude returns the summary, decisions, actions, open questions and sources you can check. Everything can be reread, corrected and found again.</li>
<li><b>Dictated ideas</b>: Talk freely inside the conversation. Claude splits your ideas, adds its own suggestions separately and files them by project in the Notes screen.</li>
<li><b>Claude suggests while you talk</b>: During pauses it says out loud what you had not thought of. Keep it or skip it.</li>
<li><b>Images in the thread</b>: What Claude looks at or produces shows up directly in the conversation, as in the Claude app.</li>
<li><b>Task list always in view</b>: Above the message field: the current task, folded or unfolded, and the plan in your artifacts.</li>
<li><b>Public pages</b>: Put an artifact online for free, on GitHub Pages or without an account. Nothing leaves without your approval, and a key found in the page stops everything.</li>
<li><b>Easier to read on a phone</b>: Tables that scroll without broken words, and a bottom bar that slides to more sections.</li>
</ul>
</td></tr></table>

## One screen for all your PCs

The same interface on phone and desktop: the running turn, your conversations, your agents and your plan.

<p align="center"><img src="docs/media/pc-accueil.webp" alt="Home screen on desktop." width="100%"></p>

## What you do with it

<table>
<tr><td width="240" valign="top"><img src="docs/media/tel-conversation.webp" alt="Pick up a conversation" width="220"></td><td valign="top">
<h3>Pick up a conversation</h3><p>The same conversations as in Claude Code, streamed live.</p><ul><li>Thinking, commands and files folded into one line.</li><li>Per-turn diff: accept, undo, comment a line.</li><li>Fork, resume, plan mode, Stop button.</li><li>Images Claude saw or produced and the task list, with nothing to open.</li><li>Maps, tables readable on a phone, HTML and SVG previews, downloadable files.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-appel.webp" alt="Call, show, let it act" width="220"></td><td valign="top">
<h3>Call, show, let it act</h3><p>Talk to Claude while it works, and show it what you see.</p><ul><li>Shared screen, marked-up screenshots or photo, inside ClaudyBot or on top of your apps.</li><li>Notes mode by voice (French commands: « mode notes », « fin des notes »), or with one tap.</li><li>PC or phone lent with your PIN for a limited time; every gesture is asked, unless you choose free mode.</li><li>Hanging up returns everything.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-reunion.webp" alt="Leave the phone on the table during a meeting" width="220"></td><td valign="top">
<h3>Leave the phone on the table during a meeting</h3><p>It listens, you take part. The report is waiting at the end.</p><ul><li>Summary, decisions, actions with owner and date, questions left open.</li><li>Each line links to the passage where it was said; sources come from a real web search.</li><li>One tap sets a marker, even from the notification with the screen off.</li><li>No sound is kept: only the text, on your PC.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-idees.webp" alt="Dictate your ideas" width="220"></td><td valign="top">
<h3>Dictate your ideas</h3><p>Talk freely, Claude files them.</p><ul><li>One note per idea, in the right project, with his own suggestions kept apart.</li><li>Suggestions said out loud during your pauses, if you want them.</li><li>A note can become a task, or work handed to Claude.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-editeur.webp" alt="Mark up a screenshot" width="220"></td><td valign="top">
<h3>Mark up a screenshot</h3><p>Circle, point, blur before sending.</p><ul><li>Button, “+” menu or /capture.</li><li>Password and banking windows are blacked out by the Windows and Android apps.</li><li>A description of your marks goes with the image.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-permission.webp" alt="Allow, or deny" width="220"></td><td valign="top">
<h3>Allow, or deny</h3><p>Each sensitive action asks you first, showing the exact command.</p><ul><li>Allow, deny, “Always” for one precise rule, or allow everything outside the red list.</li><li>Buttons in the Android notification (Android 12 and up).</li><li>One policy per agent: always ask, read-only, autonomous.</li><li>Fingerprint unlock.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-coffre.webp" alt="Keep your private details" width="220"></td><td valign="top">
<h3>Keep your private details</h3><p>One screen with everything, a “+” and templates.</p><ul><li>Payment card with billing address, identity, IBAN, logins, Wi-Fi, note.</li><li>Any name you like; copy field by field.</li><li>Reading a secret again takes your PIN or fingerprint.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-plustard.webp" alt="Write now, send later" width="220"></td><td valign="top">
<h3>Write now, send later</h3><p>The PC sends it for you, with the app closed.</p><ul><li>After the current reply, when the quota is back, or at a chosen time.</li><li>Every queued message can be edited or deleted.</li><li>After a stop or an error, it stays paused.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-limites.webp" alt="Watch your limits" width="220"></td><td valign="top">
<h3>Watch your limits</h3><p>5-hour session, week and Opus, like the /usage command.</p><ul><li>Exact model version, or Auto, which steps down when the quota runs low.</li><li>Spending by project, agent and routine.</li><li>“Resume on its own” when the limit resets.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-comptes.webp" alt="Several Claude accounts" width="220"></td><td valign="top">
<h3>Several Claude accounts</h3><p>A thread carries on with its context when one account hits its limit.</p><ul><li>Priority order, automatic switch with a notification.</li><li>Sign in by link, token or key, kept in the Windows credential store.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-agents.webp" alt="Your own agents" width="220"></td><td valign="top">
<h3>Your own agents</h3><p>Each with its instructions, avatar, model, tools and memory.</p><ul><li>Agent studio, evaluations and rollback.</li><li>Groups of 2 to 6 agents and @ mentions.</li><li>A dedicated browser per agent, with live view: passwords and payments stay yours.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-routines.webp" alt="Let the PC work without you" width="220"></td><td valign="top">
<h3>Let the PC work without you</h3><p>Routines on a schedule or on an event.</p><ul><li>Autonomous missions: one goal, one duration; Claude chains the turns, then checks his work.</li><li>Time, file change, webhook, end of a turn, PC online, incoming e-mail.</li><li>Read-only dry run, history, rollback.</li><li>A task board you can hand to Claude.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-memoire.webp" alt="A memory you control" width="220"></td><td valign="top">
<h3>A memory you control</h3><p>What Claude reads again each session, visible and editable.</p><ul><li>Profile, rules, preferences, projects.</li><li>List or map, and a search across conversations, files and logs.</li></ul></td></tr>
<tr><td width="240" valign="top"><img src="docs/media/tel-appareils.webp" alt="Run your machines" width="220"></td><td valign="top">
<h3>Run your machines</h3><p>ClaudyBot PCs on your network are found on their own.</p><ul><li>A real terminal on each PC, files, git status, tests and pull requests.</li><li>From one PC, Claude can act on another.</li><li>Agents and memory synced, encrypted cross-backups.</li></ul></td></tr>
</table>

## Also

| | |
| --- | --- |
| **Voice** | Dictation in the message field · Hands-free call while Claude works · Open models on the PC, or online voices · One voice per agent |
| **Extensions** | Marketplace plugins, scanned before install · MCP connectors and your Claude account connectors · Skills: install from a link, enable, edit · Duel: two models side by side |
| **Everyday** | Ctrl K palette and six profiles · “While you were away” · Drafts kept, offline send queue · Ephemeral conversations |
| **Files** | Viewer: text, image, PDF, Word, Excel, PowerPoint · Tap passages to quote them to Claude · Versioned artifacts on your network · Pages put online for free, with your approval, and withdrawable · Search by meaning with Ollama, optional |
| **Upkeep** | Signed updates from GitHub, with rollback · Health of each PC, trace of each turn, audit log · Watches Claude Code release notes |
| **Secrets** | Forms the AI never sees · Windows credential store · Secrets masked in logs and for guests |

## How it works

The server runs on your PC and drives the claude tool you already installed and signed in. No API key needed.

```
 Your phone ──Tailscale──▶ PC 1 : ClaudyBot ──▶ claude (Claude Code)
                  └──Tailscale──▶ PC 2 : ClaudyBot ──▶ claude (Claude Code)
```

## Install

On the PC: Python 3.10 or later and Claude Code signed in. For the phone: Tailscale on both the PC and the phone, on the same account.

### 1. On each PC, on Windows

Download ClaudyBot-Setup.exe and open it: it checks what is needed and installs without administrator rights. The program is not signed yet: Windows may ask for “More info”, then “Run anyway”.

[**Download for Windows**](https://github.com/Wantre/claudybot/releases/latest/download/ClaudyBot-Setup.exe)

### 2. Or from the command line

PowerShell, no reboot. -Serve publishes the server inside your Tailscale network only. Undo with install.ps1 -Uninstall.

```powershell
git clone https://github.com/Wantre/claudybot.git
cd claudybot
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1 -Name MyPC -Serve
```

### 3. Or on Linux and macOS

A minimal install: the terminal, credential store and encrypted backups are Windows features.

```bash
git clone https://github.com/Wantre/claudybot.git && cd claudybot
./scripts/install.sh --name MyPC
```

### 4. On the phone

Install ClaudyBot.apk (its SHA-256 is published with each release), or open the PC’s address in Chrome and add it to the home screen. Turn Tailscale on, then enter your PIN.

[**Download the APK**](https://github.com/Wantre/claudybot/releases/latest/download/ClaudyBot.apk)

## Configure

`config/claudybot.local.json` (ignored by git) overrides `config/claudybot.config.json`. The installer writes your Tailscale identity there (`remote.allowed_logins`); without it, ClaudyBot only answers the PC itself, with the PIN.

Several PCs: add `-Peers "OtherPC=http://100.x.y.z:8791"` (or `--peer`), and `-TrustNodes other-pc` so each PC recognises the other by its Tailscale node.

To try the interface with no PC at all, add `?demo` to the address.

## Updates

Settings › Updates: ClaudyBot reads the releases published here (stable or beta), checks their signature, installs on request and keeps what it needs to roll back. If a release does not start, the previous one is restored. A release not signed with the key in `remote/server/release_key.py` is ignored: if you publish your own repository, put your key there and set `remote.update.repo` in your configuration.

## Security

ClaudyBot runs commands on your machines, so it is built to stay closed.

- **No port open to the Internet.** The server listens on 127.0.0.1 and the Tailscale address, never 0.0.0.0.
- **Identity and PIN.** Your Tailscale account, then a PIN you create: 5 attempts, then a 15-minute lockout.
- **No bypass.** Never --dangerously-skip-permissions. By default everything is asked; no answer means denied.
- **Red list.** Even if you choose “Allow everything”, reboots, administrator rights, git push and protected folders are still asked.
- **Checked requests.** The origin of state-changing requests is verified, CORS stays closed.
- **Secrets kept apart.** They stay in the system store and are never sent back to the app.
- **Signed updates.** A release not signed with the repository’s key is ignored.

## Questions

<details><summary><b>Is the vault really safe?</b></summary><p>Windows encrypts it for your user session, it is never sent to Claude, and showing it again takes your PIN or fingerprint. A program running under your Windows account could still decrypt it: it is not an audited password manager.</p></details>
<details><summary><b>Do I need an API key?</b></summary><p>No. ClaudyBot runs the claude tool already signed in to your subscription on the PC. A key still works if you prefer one.</p></details>
<details><summary><b>Where do my conversations go?</b></summary><p>They are stored on your PCs, and Claude Code sends them to Anthropic as usual. ClaudyBot adds no server in the middle. Optional features that call an outside service (maps and routes, online voices, connectors, e-mail) send it what they need.</p></details>
<details><summary><b>Can I use it without Tailscale?</b></summary><p>On the PC itself, yes. From another device, no, on purpose: never expose this server to the Internet.</p></details>
<details><summary><b>Where are my claude.ai artifacts?</b></summary><p>ClaudyBot picks up the ones Claude published from your PCs. It cannot read your claude.ai account’s list: add the others as a file with its link.</p></details>
<details><summary><b>Must my PC stay on?</b></summary><p>Yes: it does the work. The phone only shows and steers it.</p></details>
<details><summary><b>Does the copilot watch my screen all the time?</b></summary><p>Only during a call with screen sharing on: one screenshot goes with each sentence you say. The bar shows it, one button stops it, and hanging up ends everything. Recognised password and banking windows are blacked out.</p></details>
<details><summary><b>Can Claude act on my phone without me?</b></summary><p>No. The loan is opened during a call, with your PIN, for 30 minutes at most, and ends when you hang up. The app refuses password fields, banks, password managers, system settings and ClaudyBot itself. Android first asks you to enable the “ClaudyBot Copilote” accessibility service.</p></details>
<details><summary><b>Is there an iPhone app?</b></summary><p>No native app. The browser version should work but has not been tried on iPhone.</p></details>
<details><summary><b>Are the limits exact?</b></summary><p>They come from the same source as /usage when Claude Code provides it. Otherwise they are computed from your logs and marked as estimates.</p></details>
<details><summary><b>Is this an Anthropic product?</b></summary><p>No. It is an independent project. “Claude” and “Claude Code” are Anthropic trademarks.</p></details>

## Known limits

- A meeting report does not know who is speaking, unless a name is said. Listening to a long real meeting on a real phone has not been tried yet.
- The Android call bar and screen sharing were tried on Google’s Android 14 emulator, not yet on a real phone; speech recognition was not tried there.
- A game in exclusive full screen on Windows can hide the bar: pick borderless full screen.
- Android may ask to “Allow restricted settings” for a sideloaded app before the accessibility service.
- Phone notifications and the Android app’s own start-up screens are still in French.
- The APK is not on the Play Store: it is a WebView shell, signed by the author.
- Terminal, credential store, fingerprint and encrypted backups rely on Windows; the Linux and macOS script is minimal.
- The installer was tried in an empty folder, without Tailscale or history, but not on a brand-new PC; iPhone has not been tried.
- ClaudyBot-Setup.exe is not signed: Windows SmartScreen warns on first launch.
- Cloud conversations created elsewhere are added by their link: Claude does not give apps the list.
- No QR pairing: authentication relies on your Tailscale identity and the PIN.

## Repository layout

| | |
| --- | --- |
| `remote/server` | HTTP server (Python, standard library) |
| `remote/app` | web app (HTML, CSS, JavaScript, no framework) |
| `android` | Android shell, no Gradle (`android/build-win.py`: JDK 17 and build-tools; the signing key stays out of the repository) |
| `core` | configuration, credential store, model router, routines, memory |
| `pc` | Windows app (`pc/build-pc.py`: .NET Framework compiler and WebView2 SDK) |
| `scripts` | install |
| `docs` | this site, the [guide](docs/REMOTE.md) and the [base API (v2.0)](docs/API.md) |

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md). For a vulnerability, see [SECURITY.md](SECURITY.md): please do not open a public issue.

## License

[MIT](LICENSE). Bundled fonts are under SIL OFL 1.1: texts in [`remote/app/fonts`](remote/app/fonts).

---

<p align="center"><sub>© 2026 ClaudyBot · Designed and built by <a href="https://github.com/Wantre">Wantre</a> · MIT</sub></p>
