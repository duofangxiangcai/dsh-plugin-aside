# dsh-plugin-aside

English | [中文](./README.zh.md)

A side-question panel for **DeepSeek Harness (DSH)**: whenever a term, a phrase, or a piece of an answer in the main chat is unclear, ask about it in a right-sidebar panel. The question is answered by a throwaway subagent that inherits the main conversation's context, and **the answer never enters the main chat** — your main agent keeps its context clean and keeps working on its own task.

## What it does

- Adds a **旁路问答 / Aside** tab type to the right sidebar, with a card on the sidebar guide page.
- Adds a **旁问 / Aside** button to the session header that opens the panel with one click.
- When you ask, the plugin forks the current session through the `subagents` service with `delivery: "caller"`:
  - the forked child is seeded with the parent's completed turns, so it sees the conversation so far;
  - the child's result comes back to the plugin and is rendered only in the panel;
  - nothing is appended to the parent's model-visible history, so the main agent's prompt is byte-identical before and after your side question.
- If the main agent is **mid-turn**, the visible part of the running turn (streaming text plus the tool calls / tool results committed in that turn) is attached to the question as a snapshot. The main agent is not interrupted, steered, or woken up.
- Each side-question child is pinned to the `read-only` sandbox right after creation, so it cannot edit files or run mutating commands.
- History is kept per session in the browser's `localStorage` (last 30 finished Q&As); each answer links to the child session transcript.
- Stop button aborts the HTTP request and disposes the in-flight child.

## Requirements

- DeepSeek Harness `>=0.2.1-rc.3 <0.3.0` (web UI: Desktop app or the `web` profile).
- The `fork` subagent provider must be loaded (`@deepseek-ai/dsh-subagent-fork-in-process` is part of the shipped `web-app` bundle).
- A model provider configured in DSH, since the child answers with the same provider/model as the session.
- Node `^22.19.0 || >=24` for running the plugin's tests locally.

No runtime dependencies. The plugin does not import any `@deepseek-ai/*` package.

## Install

### Installed profile (recommended)

From the DSH Plugin manager, add this repository (or a local checkout) as a plugin bundle. For a CLI-managed profile:

```sh
# from a local checkout
dsh plugin --profile <profile> add /path/to/dsh-plugin-aside

# or straight from GitHub
dsh plugin --profile <profile> add github:duofangxiangcai/dsh-plugin-aside
```

The `desktop` profile is managed by the Desktop application; install through its Plugin manager UI instead of the CLI.

After installing, the Plugin manager lists **旁路问答 / Aside** (title, description and icon come from `locale/*.json` and `icon.svg`). The patch in [`cordis.patch.yml`](./cordis.patch.yml) inserts one Host row:

```yaml
- id: aside
  name: dsh-plugin-aside
  config:
    provider: fork
    routePath: /aside
    maxQuestionChars: 4000
    maxInFlightChars: 6000
    includeInFlight: true
```

## Usage

1. Open a conversation. Click **旁问** in the session header (or open the right sidebar and pick the **旁路问答** card on the guide page).
2. Type the term or passage you want explained and press `Enter` (`Shift+Enter` for a newline), or click **发送**.
3. The answer appears only in the panel. Tags under each answer show whether it was based on completed turns (`基于已完成上下文`) or also included the running turn (`含进行中回合`), how long it took, and a link to the child session transcript.
4. The main chat is untouched: no new user message, no new assistant message, no interruption of a running turn.

## Configuration

Override the row's `config` in your profile's `cordis.patch.yml` (by `id: aside`):

| Key | Default | Meaning |
| --- | --- | --- |
| `provider` | `fork` | `subagents` provider used to fork the conversation context. Must be loaded in the profile. |
| `routePath` | `/aside` | Loopback route prefix of the Host half. The panel posts to `POST <routePath>/ask`. |
| `maxQuestionChars` | `4000` | Maximum accepted question length, in characters. |
| `maxInFlightChars` | `6000` | Character budget of the in-flight turn snapshot attached to a question. |
| `includeInFlight` | `true` | Attach the visible part of a still-running turn. Set to `false` to fork completed turns only. |

## How it works

```
Browser (lib/client.js)                     Host (index.js)                      DSH services
┌──────────────────────┐   POST /aside/ask  ┌──────────────────────┐   startActivation  ┌──────────┐
│ right-sidebar panel  │ ─────────────────▶ │ loopback HTTP route  │ ─────────────────▶ │ subagents│
│ session header btn   │   X-DSH-Aside      │ fork + delivery:caller│                   │  (fork)  │
│ localStorage history │ ◀───────────────── │ read-only hardening   │ ◀───────────────── │ child    │
└──────────────────────┘   {ok, answer, …}  └──────────────────────┘  result to caller   └──────────┘
         ▲                                            │ listens: agent/assistant-stream (live text)
         │                                            │         agent/created (pin sandbox/mode)
         └── slot: sidebar.right.pane.tab ────────────┘         agent/disposed
```

- **Host half** (`index.js`, `lib/core.js`)
  - Registers the loopback-only route via `ctx.inject(['webServer'], …)` and unregisters it on unload.
  - `POST <routePath>/ask` validates the request (loopback address, `Origin` on loopback, `Content-Type: application/json`, `X-DSH-Aside: dsh-plugin-aside`), then calls `ctx.subagents.startActivation({ provider, label: '旁路问答 · …', request: { prompt, parent }, delivery: 'caller', signal })`.
  - Tracks `agent/assistant-stream` frames per agent to keep the live text of the running attempt, and combines it with the committed in-flight events of the session into a bounded snapshot.
  - On `agent/created`, when the new child's `subagent/descriptor` label matches an in-flight ask of this plugin, appends `sandbox/mode: { mode: 'read-only' }` to the child before its first request.
  - If the HTTP connection closes before the answer arrives (panel closed / Stop pressed / page unloaded), the child is disposed.
- **Client half** (`lib/client.js`, plain `__ModuleLoader__` factory, no build step)
  - Registers locale namespace `aside` (zh/en), a small prefixed stylesheet built only from `--dsw-alias-*` theme tokens, the right-sidebar tab type + guide entry, the `sidebar.right.pane.tab` body, and the `conversation.session.header.utilities` button.
  - History: `localStorage["dsh-aside.v1.<sessionId>"]`, at most 30 finished items per session.

## Security and privacy

- The Host route binds to the existing DSH web server (loopback by default) and refuses non-loopback client addresses, cross-origin `Origin` headers, non-JSON bodies, and requests without the `X-DSH-Aside` header; write requests are bounded to 256 KiB.
- The plugin stores nothing on the server: no database, no session events, no new event types.
- The only model call is the child's own call through your configured DSH model provider. What leaves the machine is what that provider already receives from DSH.
- Side-question children always run in the `read-only` sandbox.

## Known behaviour and limitations

- **Fork seeds completed turns only.** Whatever the main agent has not finished committing yet (a streaming answer, a tool call in progress) is passed as a plain-text snapshot capped by `maxInFlightChars`; reasoning deltas are intentionally not included. The snapshot is a best-effort picture at the moment the question is sent.
- **One fresh child per question.** Side questions do not share memory with each other; the panel keeps only the Q&A history in the browser.
- **The child inherits the parent's tools and approval policy.** DSH's fork provider has no per-child tool restriction API, so the plugin hardens the child with the `read-only` sandbox mode instead. With the `read-only` sandbox the child can still read files and search, which is intended for explaining code and terms.
- **Children are visible in the subagent catalog.** Each question creates a subagent child session; the parent session gets DSH's non-surface `subagent/catalog` record, so the header's subagent counter increases and the transcript can be opened from the "查看子会话记录" link. That record is not model-visible and is never sent to the main agent.
- **Requires an active session.** The panel answers only inside an open conversation; asking before the session is activated returns an explicit error in the panel.
- **Not a slash command.** This plugin only ships the panel and the header button.

## Development

```sh
npm run check   # node --check on index.js, lib/core.js, lib/client.js
npm test        # node --test test/*.test.mjs  (20 tests, fake Cordis context + fake HTTP)
```

```
index.js              Host plugin: route, fork orchestration, stream tracking, child hardening
lib/core.js           Pure helpers: prompt building, in-flight snapshot, result extraction, config
lib/client.js         Browser module: panel, header button, tab type, locale, styles
cordis.patch.yml      Bundle patch row (`id: aside`)
locale/{zh,en}.json   Plugin manager metadata (meta.title / meta.description)
icon.svg              Plugin icon (64x64, original artwork)
test/host.test.mjs    Unit tests (node:test)
```

### Verified against

- DSH Desktop runtime `0.2.1-rc.3` on Windows with a disposable CLI profile (`base` + `web-app` bundles):
  - Plugin shows in the Plugin manager with its localized title/description/icon and is enabled.
  - Header button opens the right-sidebar panel; a question is answered by a forked child that quotes the main conversation.
  - Parent session log: the side question never appears in `user/message` (model surface); it only shows up in the non-surface `subagent/catalog` label. `turn/start`, `turn/end` and `assistant/message` counts are unchanged by asking.
  - Child session log: seeded with the parent's completed turns; `sandbox/mode: read-only` is appended before the child's first `request/header`.
  - While the main agent was generating a long answer, a side question was answered in ~3 s with the `含进行中回合` tag, describing what the main agent had streamed so far; the main turn then completed normally.
  - Stop button aborts the request and the panel shows `已停止。`; history survives a page reload.
- Not verified there: pixel-level visual check in light/dark themes (the automated browser in the test environment reported no usable viewport for screenshots). Styles use only `--dsw-alias-*` tokens and were checked through computed styles / DOM structure.

## License

[MIT](./LICENSE)