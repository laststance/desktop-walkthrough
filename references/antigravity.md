# Antigravity (Gemini) integration guide

`desktop-walkthrough` runs natively in both Claude Code and Antigravity from one repository.

## Install in Antigravity

Install directly from GitHub:

```sh
agy plugin install https://github.com/ryota-murakami/desktop-walkthrough
agy plugin enable desktop-walkthrough
```

For local development (live edits apply immediately; start a new conversation after changing `hooks.json`):

```sh
mkdir -p ~/.gemini/config/plugins
ln -s ~/repository/desktop-walkthrough ~/.gemini/config/plugins/desktop-walkthrough
agy plugin validate ~/.gemini/config/plugins/desktop-walkthrough
agy plugin enable desktop-walkthrough
```

## How the Antigravity bridge works

Unlike Claude Code's in-process TypeScript hook module (`hooks/register.ts`), Antigravity executes synchronous shell hooks declared in root `hooks.json`:

1. **Fast-path wrapper (`scripts/agy-hook`)**: runs on `SessionStart`, `PreInvocation`, `PreToolUse`, `PostToolUse`, `PostInvocation`, and `Stop`.
   - Non-walkthrough sessions (when `bridge/owner` is absent or does not match `conversationId` / `rootConversationId`) exit in ~1 ms without launching Node.
   - `PreToolUse` and `PostToolUse` emit **empty stdout with exit `0`** on passthrough so Antigravity's own permission policy is never overridden or blocked.
2. **Bridge bundle (`packages/agy-bridge/dist/bridge.mjs`)**: committed single-file Node ESM bundle (no `node_modules` needed at runtime) that shares `hooks/secrets.ts` (`maskSecrets`) and `@dw/protocol` schemas:
   - Gates GUI commands during `typing` and denies tools (`decision: "deny"`) when `bridge/stop` is `on`.
   - Applies `bridge/control.jsonl` and `bridge/inbox.jsonl` under kernel `flock(2)` (`bridge/bridge.lock`), injecting mid-turn HUD messages and feedback button presses in the user role via `PreInvocation` / `PostInvocation` `injectSteps` (with `Stop` returning a fixed `decision: "continue"` reason so the continuation `PreInvocation` delivers the prompt as a user message).
   - Converts Antigravity's `transcript_full.jsonl` into `@dw/protocol` `mirror-transcript.json`, `mirror-live.json`, and `feed.jsonl` (atomic renames; secrets masked).
   - Skips subagents (`conversationId !== rootConversationId`).
3. **Idle HUD prompts (`dw watch-inbox`)**:
   - Because Antigravity has no external API to start a new turn in an idle GUI conversation (`agy -r` targets the separate `~/.gemini/antigravity-cli/` store), run `$DW watch-inbox` as a background `run_command` (`WaitMsBeforeAsync: 500`) before ending a turn when expecting HUD messages.
   - `watch-inbox` shares `bridge/bridge.lock`, `bridge/inbox.offset`, and `bridge/watch.gen` with the hooks: while `busy: true` it defers to hook injection; while `busy: false` it claims one new inbox batch, prints it to stdout, advances the offset, writes `bridge/ack`, and exits `0` — triggering Antigravity's Reactive Wakeup to resume the conversation.
   - Exit codes: `0` message delivered on stdout, `2` walkthrough/HUD ended or owner/generation changed, `75` timeout reached, `1` usage/runtime error.

## Known differences from Claude Code

- **Mid-stream stop**: Antigravity has no `turn.abort()` hook API. Pressing ⏹ Stop halts the next tool call (`PreToolUse` deny), next invocation (`terminationBehavior: "terminate"`), and running `dw` commands (`gate()` / `yield_to_user()`), but cannot cancel an in-flight model streaming chunk mid-response.
- **Tool-running state (`bridge/tool-running`)**: `PreToolUse` records active tool calls in `bridge/tool-running` and `PostToolUse` / `PreInvocation` / `Stop` clear them (advertising `tools: true` in `bridge/state.json`). Because Antigravity fires `PreToolUse` before its permission prompt (no separate `tool.run` hook), a tool waiting on a permission dialog appears as running rather than `考え中`.
- **Mirror granularity**: Mirror updates at each step boundary from `transcript_full.jsonl` (no character-by-character token streaming or terminal spinner animation).
- **Tool name mapping**: `AskUserQuestion` → `ask_question`, `Bash` → `run_command`, `Read`/`Edit`/`Write` → `read_file`/`edit_file`/`write_file`.
