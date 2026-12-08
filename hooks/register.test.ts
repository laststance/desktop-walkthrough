import { expect, mock, test } from 'claude-code/testing'
import { classifyTool, isStaleStopCommand, maskSecrets, showsToolOnBar } from './register'

// Fake credentials are assembled at run time so secret scanners (gitleaks, gstack-redact) do not
// flag this public file; each one has the shape of the real thing.
const SIGNATURE = '0123456789abcdef'.repeat(4)
const TOKEN = 'a1b2c3d4'.repeat(4)
const ANTHROPIC_KEY = ['sk', 'ant', 'api03', 'x'.repeat(32)].join('-')
const GITHUB_TOKEN = ['ghp', 'y'.repeat(36)].join('_')
const SEARCH_KEY = ['tvly', 'dev', 'z'.repeat(32)].join('-')
const OPAQUE = ['k9f3a7c1', 'e5b2d8f6', 'a4c0'].join('')

test('the mirror hides the signature of a signed verification link', () => {
  // Arrange
  const command = `open 'https://app.test/email/verify/1/abc?expires=1&signature=${SIGNATURE}'`

  // Act
  const shown = maskSecrets(command)

  // Assert
  expect(shown).toBe("open 'https://app.test/email/verify/1/abc?expires=1&signature=•••'")
})

test('the mirror hides a bearer token written into a curl command', () => {
  // Arrange
  const command = `curl -H 'Authorization: Bearer ${TOKEN}' https://api.test/me`

  // Act
  const shown = maskSecrets(command)

  // Assert
  expect(shown).toBe("curl -H 'Authorization: Bearer •••' https://api.test/me")
})

test('the mirror keeps a command that reads its token from 1Password readable', () => {
  // Arrange
  const command = `API_TOKEN="$(op read 'op://Personal/item/credential')" && curl -H "Authorization: Bearer $API_TOKEN" https://api.test/me`

  // Act
  const shown = maskSecrets(command)

  // Assert
  expect(shown).toBe(command)
})

test('the mirror hides an Anthropic API key but keeps its prefix', () => {
  // Arrange
  const text = `export ANTHROPIC_KEY_FILE=/dev/null; echo ${ANTHROPIC_KEY}`

  // Act
  const shown = maskSecrets(text)

  // Assert
  expect(shown).toBe('export ANTHROPIC_KEY_FILE=/dev/null; echo sk-ant-•••')
})

test('the mirror hides a GitHub token pasted into a remote URL', () => {
  // Arrange
  const command = `git remote set-url origin https://${GITHUB_TOKEN}@github.com/acme/app.git`

  // Act
  const shown = maskSecrets(command)

  // Assert
  expect(shown).toBe('git remote set-url origin https://ghp_•••@github.com/acme/app.git')
})

test('the mirror hides a machine-made value of a secret variable and keeps its name', () => {
  // Arrange
  const command = `SESSION_SECRET=${OPAQUE} node server.js`

  // Act
  const shown = maskSecrets(command)

  // Assert
  expect(shown).toBe('SESSION_SECRET=••• node server.js')
})

test('the mirror leaves a local database password that is a plain word readable', () => {
  // Arrange
  const command = 'PGPASSWORD=engawa-local-only psql -h 127.0.0.1 -p 55432'

  // Act
  const shown = maskSecrets(command)

  // Assert
  expect(shown).toBe('PGPASSWORD=engawa-local-only psql -h 127.0.0.1 -p 55432')
})

test('the mirror leaves the token a listing continues from readable', () => {
  // Arrange
  const command = `curl "https://api.test/v1/items?pageSize=50&pageToken=${OPAQUE}"`

  // Act
  const shown = maskSecrets(command)

  // Assert
  expect(shown).toBe(command)
})

test('the mirror leaves commit hashes and ordinary commands unchanged', () => {
  // Arrange
  const command = 'git show 85c2a72f1e0b9d3c4a5b6c7d8e9f0a1b2c3d4e5f --stat && php artisan test --filter=Chapter10'

  // Act
  const shown = maskSecrets(command)

  // Assert
  expect(shown).toBe(command)
})

test('the bar keeps the narration while the agent only reads a file', () => {
  // Arrange
  const tool = 'Read'

  // Act
  const shown = showsToolOnBar(tool, false, false)

  // Assert
  expect(shown).toBe(false)
})

test('the bar keeps the question the person has yet to answer', () => {
  // Arrange
  const questionPending = true

  // Act
  const shown = showsToolOnBar('Bash', false, questionPending)

  // Assert
  expect(shown).toBe(false)
})

test('the bar shows a command the agent runs without narrating', () => {
  // Arrange
  const tool = 'Bash'

  // Act
  const shown = showsToolOnBar(tool, false, false)

  // Assert
  expect(shown).toBe(true)
})

test('the bar says the skill is being updated while a HUD source file is edited', () => {
  // Arrange
  const input = { file_path: '/Users/someone/repository/desktop-walkthrough/hud/Bar.swift' }

  // Act
  const toolClass = classifyTool('Edit', input)

  // Assert
  expect(toolClass).toBe('skill')
})

test('the bar says the skill is being updated while a file of the installed skill is edited', () => {
  // Arrange
  const input = { file_path: '/Users/someone/.claude/skills/desktop-walkthrough/SKILL.md' }

  // Act
  const toolClass = classifyTool('Edit', input)

  // Assert
  expect(toolClass).toBe('skill')
})

test('editing a file in another folder that shares the name of the skill is not taken for updating the skill', () => {
  // Arrange
  const input = { file_path: '/Users/someone/.config/Product Inspiration/desktop-walkthrough/report.md' }

  // Act
  const toolClass = classifyTool('Edit', input)

  // Assert
  expect(toolClass).toBe('other')
})

test('the bar says the skill is being updated while the HUD is built', () => {
  // Arrange
  const input = { command: 'cd ~/repository/desktop-walkthrough && swiftc hud/*.swift -o /tmp/x/StatusHUD' }

  // Act
  const toolClass = classifyTool('Bash', input)

  // Assert
  expect(toolClass).toBe('skill')
})

test('the bar says the skill is being updated while the checks of its workspace run in its repository', () => {
  // Arrange
  const input = { command: 'cd ~/repository/desktop-walkthrough && pnpm verify' }

  // Act
  const toolClass = classifyTool('Bash', input)

  // Assert
  expect(toolClass).toBe('skill')
})

test('the bar says the skill is being updated while a command runs in the installed skill folder', () => {
  // Arrange
  const input = { command: 'cd ~/.claude/skills/desktop-walkthrough && pnpm verify' }

  // Act
  const toolClass = classifyTool('Bash', input)

  // Assert
  expect(toolClass).toBe('skill')
})

test('the bar says the skill is being updated while the acting check runs by its path', () => {
  // Arrange
  const input = { command: '~/.claude/skills/desktop-walkthrough/scripts/hud-acting-check --no-screen' }

  // Act
  const toolClass = classifyTool('Bash', input)

  // Assert
  expect(toolClass).toBe('skill')
})

test('the bar says the skill is being updated while the unit tests of the HUD run by their path', () => {
  // Arrange
  const input = { command: '/Users/someone/repository/desktop-walkthrough/scripts/hud-unit' }

  // Act
  const toolClass = classifyTool('Bash', input)

  // Assert
  expect(toolClass).toBe('skill')
})

test('running the dw helper is not taken for updating the skill', () => {
  // Arrange
  const input = { command: '~/.claude/skills/desktop-walkthrough/scripts/dw say "次の場所を開きます"' }

  // Act
  const toolClass = classifyTool('Bash', input)

  // Assert
  expect(toolClass).toBe('other')
})

test('the bar says waiting while a question blocks the turn', () => {
  // Arrange
  const input = { command: 'DW_ASK_WAIT=600 $DW wait-user "解説を読んでください" --ok "次へ"' }

  // Act
  const toolClass = classifyTool('Bash', input)

  // Assert
  expect(toolClass).toBe('waiting')
})

test('a question left waiting in the background does not count as waiting', () => {
  // Arrange
  const input = { command: '$DW wait-user "解説を読んでください"', run_in_background: true }

  // Act
  const toolClass = classifyTool('Bash', input)

  // Assert
  expect(toolClass).toBe('other')
})

test('looking at a file outside the skill keeps the state already shown', () => {
  // Arrange
  const input = { file_path: '/tmp/screenshot.png' }

  // Act
  const toolClass = classifyTool('Read', input)

  // Assert
  expect(toolClass).toBeUndefined()
})

test('the mirror hides an API key that a link carries under the service\'s own parameter name', () => {
  // Arrange: what a process list shows of a server started with its key in the address
  const line = `npm exec mcp-remote https://mcp.search.test/mcp/?searchApiKey=${OPAQUE}`

  // Act
  const shown = maskSecrets(line)

  // Assert
  expect(shown).toBe('npm exec mcp-remote https://mcp.search.test/mcp/?searchApiKey=•••')
})

test('the mirror hides a search API key wherever it stands', () => {
  // Arrange
  const line = `export KEY_FOR_SEARCH="${SEARCH_KEY}"`

  // Act
  const shown = maskSecrets(line)

  // Assert
  expect(shown).toBe('export KEY_FOR_SEARCH="tvly-dev-•••"')
})

test('the mirror leaves a page number and a sort key in a link readable', () => {
  // Arrange
  const link = 'https://app.test/items?page=12&sortkey=created_at&zipcode=1500001'

  // Act
  const shown = maskSecrets(link)

  // Assert
  expect(shown).toBe('https://app.test/items?page=12&sortkey=created_at&zipcode=1500001')
})

/**
 * In-memory filesystem and session harness for testing hooks/register.ts timers, inbox retries,
 * and tool-running markers deterministically with mock.clock.
 */
type HarnessTestBody = Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>
type HarnessEngine = Parameters<HarnessTestBody>[0]
type HarnessOn = Parameters<HarnessTestBody>[1]

type TestHarness = {
  home: string
  bridge: string
  files: Map<string, { text: string; mtimeMs: number }>
  fsCalls: { op: string; path: string }[]
  aborted: string[]
  appended: string[]
  submitted: string[]
  clock: ReturnType<typeof mock.clock>
  writeFile: (path: string, text: string, mtimeMs?: number) => void
  appendFile: (path: string, text: string) => void
  readFile: (path: string) => string | undefined
  statBlocker: { set: (fn: ((path: string) => Promise<void>) | undefined) => void }
  readBlocker: { set: (fn: ((path: string) => Promise<void>) | undefined) => void }
  writeBlocker: { set: (fn: ((path: string, text: string) => Promise<void>) | undefined) => void }
  appendBehavior: { set: (fn: ((text: string) => Promise<string | undefined>) | undefined) => void }
  submitBehavior: { set: (fn: ((text: string) => Promise<boolean | undefined>) | undefined) => void }
  toolRunBehavior: { set: (fn: ((e: Record<string, unknown>) => Promise<unknown>) | undefined) => void }
  toolCallBehavior: { set: (fn: ((e: Record<string, unknown>) => Promise<unknown>) | undefined) => void }
  setRunningTurn: ($: HarnessEngine, turnId: string) => Promise<void>
  completeRunningTurn: ($: HarnessEngine, turnId: string) => Promise<void>
}

type GlobalTimers = {
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (id: unknown) => void
}

function withTimerDeadline<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  const timers = globalThis as unknown as GlobalTimers
  if (typeof timers.setTimeout !== 'function') return promise
  let timerId: unknown
  const deadline = new Promise<never>((_, reject) => {
    timerId = timers.setTimeout!(() => reject(new Error(message)), ms)
  })
  return Promise.race([promise, deadline]).finally(() => {
    if (timerId !== undefined && typeof timers.clearTimeout === 'function') timers.clearTimeout(timerId)
  })
}

async function setupBridgeHarness(
  $: HarnessEngine,
  on: HarnessOn,
  options: { preExistingToolRunning?: boolean; sessionId?: string } = {},
): Promise<TestHarness> {
  const home = '/virtual/dw-home'
  const bridge = `${home}/bridge`
  const sessionId = options.sessionId ?? 'sess-15'
  const files = new Map<string, { text: string; mtimeMs: number }>()
  const fsCalls: { op: string; path: string }[] = []
  const aborted: string[] = []
  const appended: string[] = []
  const submitted: string[] = []
  let onStat: ((path: string) => Promise<void>) | undefined
  let onRead: ((path: string) => Promise<void>) | undefined
  let onWrite: ((path: string, text: string) => Promise<void>) | undefined
  let onAppend: ((text: string) => Promise<string | undefined>) | undefined
  let onSubmit: ((text: string) => Promise<boolean | undefined>) | undefined
  let onToolRun: ((e: Record<string, unknown>) => Promise<unknown>) | undefined
  let onToolCall: ((e: Record<string, unknown>) => Promise<unknown>) | undefined

  const utf8Len = (s: string) => new TextEncoder().encode(s).byteLength
  const utf8Slice = (s: string, offset: number, length: number) => {
    const bytes = new TextEncoder().encode(s)
    return new TextDecoder().decode(bytes.slice(offset, offset + length))
  }

  const writeFile = (path: string, text: string, mtimeMs = Date.now()) => {
    files.set(path, { text, mtimeMs })
  }
  const appendFile = (path: string, text: string) => {
    const prev = files.get(path)?.text ?? ''
    files.set(path, { text: prev + text, mtimeMs: Date.now() })
  }
  const readFile = (path: string) => files.get(path)?.text

  writeFile(`${home}/hud.alive`, String(Date.now() / 1000))
  writeFile(`${bridge}/owner`, `${sessionId}\n`)
  if (options.preExistingToolRunning) {
    writeFile(`${bridge}/tool-running`, JSON.stringify({ count: 1, class: 'other', startedAt: 1 }))
  }

  const clock = mock.clock(on)
  mock.env(on, { DW_HOME: home, HOME: '/virtual' })

  // Cast once because claude-code/testing narrows on(event, handler) by literal event name;
  // dynamic harness stubs intentionally accept custom event payloads for in-memory FS/turn mocks.
  const hook = on as unknown as (event: string, fn: (...args: any[]) => unknown) => void
  hook('session.start', (_: unknown, e: unknown) => e)
  hook('turn.start', (_: unknown, e: unknown) => e)
  hook('turn.complete', (_: unknown, e: { answer?: string }) => ({ text: e.answer ?? '' }))
  hook('session.id', () => ({ value: sessionId }))
  hook('session.messages', () => ({ value: [] }))
  hook('fs.exists', (_: unknown, e: { path: string }) => {
    fsCalls.push({ op: 'exists', path: e.path })
    return { value: files.has(e.path) }
  })
  hook('fs.stat', async (_: unknown, e: { path: string }) => {
    fsCalls.push({ op: 'stat', path: e.path })
    if (onStat) await onStat(e.path)
    const entry = files.get(e.path)
    if (!entry) throw new Error(`ENOENT: ${e.path}`)
    return { value: { size: utf8Len(entry.text), mtimeMs: entry.mtimeMs } }
  })
  hook('fs.read', async (_: unknown, e: { path: string; offset?: number; length?: number }) => {
    fsCalls.push({ op: 'read', path: e.path })
    if (onRead) await onRead(e.path)
    const entry = files.get(e.path)
    if (!entry) throw new Error(`ENOENT: ${e.path}`)
    const text =
      typeof e.offset === 'number' && typeof e.length === 'number'
        ? utf8Slice(entry.text, e.offset, e.length)
        : entry.text
    return { value: text }
  })
  hook('fs.write', async (_: unknown, e: { path: string; text: string }) => {
    fsCalls.push({ op: 'write', path: e.path })
    if (onWrite) await onWrite(e.path, e.text)
    files.set(e.path, { text: e.text, mtimeMs: Date.now() })
    return { value: undefined }
  })
  hook('fs.remove', (_: unknown, e: { path: string }) => {
    fsCalls.push({ op: 'remove', path: e.path })
    files.delete(e.path)
    return { value: undefined }
  })
  hook('turn.abort', (_: unknown, e: { turnId: string }) => {
    aborted.push(e.turnId)
    return { value: undefined }
  })
  hook('session.append', async (_: unknown, e: { message?: { content?: { text?: string }[] } }, next: (arg: unknown) => Promise<unknown>) => {
    const text = e.message?.content?.[0]?.text ?? ''
    if (onAppend) {
      const deny = await onAppend(text)
      if (deny !== undefined) return { deny }
    }
    appended.push(text)
    return next(e)
  })
  hook('prompt.submit', async (_: unknown, e: { text?: string }) => {
    const text = e.text ?? ''
    if (onSubmit) {
      const drop = await onSubmit(text)
      if (drop) return { drop: 'rejected' }
    }
    submitted.push(text)
    return { text }
  })
  hook('tool.run', async (_: unknown, e: Record<string, unknown>) => {
    if (onToolRun) return await onToolRun(e)
    return { result: 'ok' }
  })
  hook('tool.call', async (_: unknown, e: Record<string, unknown>) => {
    if (onToolCall) return await onToolCall(e)
    return { result: 'ok' }
  })

  await $.session.start({ cwd: '/virtual', surface: null, isInteractive: true })
  return {
    home,
    bridge,
    files,
    fsCalls,
    aborted,
    appended,
    submitted,
    clock,
    writeFile,
    appendFile,
    readFile,
    statBlocker: { set: fn => { onStat = fn } },
    readBlocker: { set: (fn: ((path: string) => Promise<void>) | undefined) => { onRead = fn } },
    writeBlocker: { set: (fn: ((path: string, text: string) => Promise<void>) | undefined) => { onWrite = fn } },
    appendBehavior: { set: fn => { onAppend = fn } },
    submitBehavior: { set: fn => { onSubmit = fn } },
    toolRunBehavior: { set: fn => { onToolRun = fn } },
    toolCallBehavior: { set: fn => { onToolCall = fn } },
    setRunningTurn: async (engine, turnId) => {
      await engine.turn.start({ turnId } as never)
    },
    completeRunningTurn: async (engine, turnId) => {
      await engine.turn.complete({ turnId, answer: '' } as never)
    },
  }
}

// Value: protects=a stop appended to control.jsonl aborts the running turn within one 100 ms fast-timer tick;
//   fails_when=pollHud remains on the 600 ms loop so advancing 100 ms misses the stop;
//   no_claim=how long Claude Code itself takes to unwind the aborted turn (real runtime behavior)
test('a stop written to control.jsonl aborts the running turn at the next 100 ms tick', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  await h.setRunningTurn($, 'turn-1')
  await h.clock.advance(600)

  // Act
  h.appendFile(`${h.bridge}/control.jsonl`, '{"cmd":"stop"}\n')
  await h.clock.advance(100)

  // Assert
  expect(h.aborted).toEqual(['turn-1'])
  const ack = JSON.parse(h.readFile(`${h.bridge}/ack`) ?? '{}') as { kind?: string; offset?: number }
  expect(ack.kind).toBe('control')
  expect(ack.offset).toBe(15)
})

// Value: protects=an inbox message while a turn runs reaches session.append within one 100 ms tick with exact UTF-8 byte offset in ack;
//   fails_when=pollHud waits 600 ms or omits/miscalculates ack.offset for multi-byte UTF-8 text;
//   no_claim=when the model reads appended messages on its next API turn
test('an inbox message during a running turn reaches session.append at the next 100 ms tick with UTF-8 byte offset ack', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  await h.setRunningTurn($, 'turn-2')
  await h.clock.advance(600)
  const line = '{"text":"質問があります"}\n'
  const expectedBytes = new TextEncoder().encode(line).byteLength

  // Act
  h.appendFile(`${h.bridge}/inbox.jsonl`, line)
  await h.clock.advance(100)

  // Assert
  expect(h.appended).toEqual(['The user sent this message from the HUD while you were working:\n質問があります'])
  const ack = JSON.parse(h.readFile(`${h.bridge}/ack`) ?? '{}') as { kind?: string; offset?: number }
  expect(ack.kind).toBe('inbox')
  expect(ack.offset).toBe(expectedBytes)
})

// Value: protects=an inbox message while idle submits a new user prompt within one 100 ms tick, lifts stop, and writes ack.offset;
//   fails_when=idle messages stay queued until 600 ms, fail to clear stop, or omit ack.offset;
//   no_claim=real Claude Code prompt queue scheduling
test('an inbox message while idle reaches prompt.submit at the next 100 ms tick and lifts stop', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  h.writeFile(`${h.bridge}/stop`, 'on')
  await h.clock.advance(600)
  const line = '{"text":"続けてください"}\n'
  const expectedBytes = new TextEncoder().encode(line).byteLength

  // Act
  h.appendFile(`${h.bridge}/inbox.jsonl`, line)
  await h.clock.advance(100)

  // Assert
  expect(h.submitted).toEqual(['続けてください'])
  expect(h.readFile(`${h.bridge}/stop`)).toBe('off')
  const ack = JSON.parse(h.readFile(`${h.bridge}/ack`) ?? '{}') as { kind?: string; offset?: number }
  expect(ack.kind).toBe('inbox')
  expect(ack.offset).toBe(expectedBytes)
})

// Value: protects=an idle 100 ms fast-timer tick performs exactly two fs.stat calls (control.jsonl and inbox.jsonl) with zero exists/read calls;
//   fails_when=readNewLines calls fs.exists before stat or reads unchanged files;
//   no_claim=OS-level syscall count outside $.fs
test('an idle 100 ms fast-timer tick makes exactly two fs.stat calls', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  h.writeFile(`${h.bridge}/control.jsonl`, '')
  h.writeFile(`${h.bridge}/inbox.jsonl`, '')
  await h.clock.advance(600)
  h.fsCalls.length = 0

  // Act: advance 100 ms (not a multiple of 200 or 600 so only the 100 ms timer fires)
  await h.clock.advance(100)

  // Assert
  expect(h.fsCalls).toEqual([
    { op: 'stat', path: `${h.bridge}/control.jsonl` },
    { op: 'stat', path: `${h.bridge}/inbox.jsonl` },
  ])
})

// Value: protects=a slow fast-timer tick never overlaps the next due tick for the same loop and does not stall the timer afterwards;
//   fails_when=a second control poll starts while the first is still awaiting fs.stat, or controlPolling stays stuck true;
//   no_claim=real disk stall timing
test('a running fast-timer tick skips overlapping ticks and resumes on the next tick after settling', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  h.writeFile(`${h.bridge}/control.jsonl`, '')
  h.writeFile(`${h.bridge}/inbox.jsonl`, '')
  await h.setRunningTurn($, 'turn-overlap')
  await h.clock.advance(600)
  let releaseStat!: () => void
  let stalledOnce = false
  h.statBlocker.set(async path => {
    if (!stalledOnce && path === `${h.bridge}/control.jsonl`) {
      stalledOnce = true
      await new Promise<void>(resolve => {
        releaseStat = resolve
      })
    }
  })

  // Act: first tick starts and stalls on empty control file; second tick 100 ms later must skip control polling.
  // Release stalled tick while control file is still empty, verify first tick did not abort anything,
  // then append Stop and verify the NEXT tick aborts turn-overlap (proving controlPolling cleared).
  h.fsCalls.length = 0
  await h.clock.advance(100)
  const controlCallsDuringStall = h.fsCalls.filter(c => c.op === 'stat' && c.path === `${h.bridge}/control.jsonl`).length
  await h.clock.advance(100)
  const controlCallsAfterSkippedTick = h.fsCalls.filter(c => c.op === 'stat' && c.path === `${h.bridge}/control.jsonl`).length
  releaseStat()
  await Promise.resolve()
  await Promise.resolve()
  const abortedAfterEmptyFirstTick = [...h.aborted]
  h.appendFile(`${h.bridge}/control.jsonl`, '{"cmd":"stop"}\n')
  await h.clock.advance(100)

  // Assert
  expect(controlCallsDuringStall).toBe(1)
  expect(controlCallsAfterSkippedTick).toBe(1)
  expect(abortedAfterEmptyFirstTick).toEqual([])
  expect(h.aborted).toEqual(['turn-overlap'])
})

// Value: protects=transient session.append failures retry the same line without advancing offset or logging errors until delivery succeeds;
//   fails_when=offset advances before session.append resolves, ack is written early, or errors.txt is written on recoverable failure;
//   no_claim=real Claude Code API retry semantics
test('an inbox message whose delivery throws twice is retried and delivered once on the third attempt', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  await h.setRunningTurn($, 'turn-retry')
  await h.clock.advance(600)
  let attempts = 0
  h.appendBehavior.set(async () => {
    attempts += 1
    if (attempts <= 2) return `transient-${attempts}`
    return undefined
  })
  const line = '{"text":"再試行テスト"}\n'
  const expectedBytes = new TextEncoder().encode(line).byteLength

  // Act: ticks 1 and 2 fail, tick 3 succeeds
  h.appendFile(`${h.bridge}/inbox.jsonl`, line)
  await h.clock.advance(100)
  const ackAfterFail1 = h.readFile(`${h.bridge}/ack`)
  await h.clock.advance(100)
  const ackAfterFail2 = h.readFile(`${h.bridge}/ack`)
  await h.clock.advance(100)

  // Assert
  expect(attempts).toBe(3)
  expect(h.appended).toEqual(['The user sent this message from the HUD while you were working:\n再試行テスト'])
  expect(ackAfterFail1).toBeUndefined()
  expect(ackAfterFail2).toBeUndefined()
  const ackAfterSuccess = JSON.parse(h.readFile(`${h.bridge}/ack`) ?? '{}') as { kind?: string; offset?: number }
  expect(ackAfterSuccess.kind).toBe('inbox')
  expect(ackAfterSuccess.offset).toBe(expectedBytes)
  expect(h.readFile(`${h.bridge}/errors.txt`)).toBeUndefined()
})

// Value: protects=an inbox message that fails 5 times is skipped with one bridge/errors.txt line and a hud feed notice;
//   fails_when=the line retries forever, skips before 5 tries, omits the error log, or omits the feed row;
//   no_claim=how the HUD renders the feed row
test('an inbox message that fails five times is skipped with one error line and a hud feed row', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  await h.setRunningTurn($, 'turn-fail5')
  await h.clock.advance(600)
  let attempts = 0
  h.appendBehavior.set(async () => {
    attempts += 1
    return 'permanent-failure'
  })
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"失敗メッセージ"}\n')

  // Act: 4 ticks fail without skipping; 5th skips; 6th does not retry
  for (let i = 0; i < 4; i += 1) await h.clock.advance(100)
  const errorsBefore5 = h.readFile(`${h.bridge}/errors.txt`)
  await h.clock.advance(100)
  await h.clock.advance(100)

  // Assert
  expect(attempts).toBe(5)
  expect(errorsBefore5).toBeUndefined()
  const errorLines = (h.readFile(`${h.bridge}/errors.txt`) ?? '').trim().split('\n').filter(Boolean)
  expect(errorLines.length).toBe(1)
  const feedRows = (h.readFile(`${h.bridge}/feed.jsonl`) ?? '')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l) as { role: string; text: string })
  expect(feedRows.some(r => r.role === 'hud' && r.text === '✉️ メッセージを渡せませんでした')).toBe(true)
})

// Value: protects=state.json written by the Bridge advertises tools: true so the HUD enables bridge/tool-running reads;
//   fails_when=tools: true is missing from bridge/state.json;
//   no_claim=HUD parsing of state.json (covered in Swift unit/acting checks)
test('state.json written by this Bridge advertises tools: true', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)

  // Act
  await h.clock.advance(600)

  // Assert
  const state = JSON.parse(h.readFile(`${h.bridge}/state.json`) ?? '{}') as { tools?: boolean; sessionId?: string }
  expect(state.tools).toBe(true)
  expect(state.sessionId).toBe('sess-15')
})

// Value: protects=bridge/tool-running is written before next(e) in tool.run and removed after next(e) returns;
//   fails_when=tool-running is absent during execution or left behind after completion;
//   no_claim=real Claude Code tool dispatch timing
test('bridge/tool-running exists during tool.run and is removed when next(e) returns', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  let seenDuringRun: string | undefined
  h.toolRunBehavior.set(async () => {
    seenDuringRun = h.readFile(`${h.bridge}/tool-running`)
    return { result: 'ok' }
  })

  // Act
  await $.tool.run({ tool: 'Bash', command: 'echo hi' } as never)

  // Assert
  const parsed = JSON.parse(seenDuringRun ?? '{}') as { count?: number; class?: string; startedAt?: number }
  expect(parsed.count).toBe(1)
  expect(parsed.class).toBe('other')
  expect(typeof parsed.startedAt).toBe('number')
  expect(h.readFile(`${h.bridge}/tool-running`)).toBeUndefined()
})

// Value: protects=bridge/tool-running is removed even when a running tool throws;
//   fails_when=an exception inside next(e) leaves bridge/tool-running stuck on disk;
//   no_claim=none beyond protects
test('bridge/tool-running is removed when tool.run throws', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  let seenDuringRun: string | undefined
  h.toolRunBehavior.set(async () => {
    seenDuringRun = h.readFile(`${h.bridge}/tool-running`)
    throw new Error('tool exploded')
  })

  // Act
  let threw = false
  try {
    await $.tool.run({ tool: 'Bash', command: 'false' } as never)
  } catch {
    threw = true
  }

  // Assert
  expect(threw).toBe(true)
  expect(seenDuringRun).not.toBeUndefined()
  expect(h.readFile(`${h.bridge}/tool-running`)).toBeUndefined()
})

// Value: protects=two overlapping tool.run calls show count 2 with the newer call's class, and revert to the older call when the newer ends first;
//   fails_when=count or class/startedAt fails to revert to the remaining call when calls finish LIFO;
//   no_claim=real concurrent tool execution in Claude Code
test('two overlapping tool.run calls report count 2 and revert to the earlier call when the later call ends first', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  const resolvers: (() => void)[] = []
  let notifyReady: (() => void) | undefined
  h.toolRunBehavior.set(async () => {
    await new Promise<void>(resolve => {
      resolvers.push(resolve)
      notifyReady?.()
    })
    return { result: 'ok' }
  })
  const waitForResolver = (count: number, dispatch: Promise<unknown>) =>
    withTimerDeadline(
      Promise.race([
        new Promise<void>(resolve => {
          if (resolvers.length >= count) {
            resolve()
            return
          }
          notifyReady = () => {
            if (resolvers.length >= count) {
              notifyReady = undefined
              resolve()
            }
          }
        }),
        dispatch.then(
          () => {
            throw new Error(`tool.run settled before reaching resolver #${count}`)
          },
          err => {
            throw err
          },
        ),
      ]),
      2000,
      `timed out waiting for resolver #${count}`,
    )

  // Act: start call 1 (other), then call 2 (skill)
  const call1 = $.tool.run({ tool: 'Bash', command: 'git status' } as never)
  await waitForResolver(1, call1)
  const afterFirst = JSON.parse(h.readFile(`${h.bridge}/tool-running`) ?? '{}') as {
    count: number
    class: string
    startedAt: number
  }
  const call2 = $.tool.run({
    tool: 'Edit',
    file_path: '/Users/someone/repository/desktop-walkthrough/hud/Bar.swift',
  } as never)
  await waitForResolver(2, call2)
  const duringBoth = JSON.parse(h.readFile(`${h.bridge}/tool-running`) ?? '{}') as {
    count: number
    class: string
    startedAt: number
  }
  // End call 2 (newer) first
  resolvers[1]!()
  await call2
  const afterSecondEnded = JSON.parse(h.readFile(`${h.bridge}/tool-running`) ?? '{}') as {
    count: number
    class: string
    startedAt: number
  }
  // End call 1 last
  resolvers[0]!()
  await call1

  // Assert
  expect(afterFirst.count).toBe(1)
  expect(afterFirst.class).toBe('other')
  expect(duringBoth.count).toBe(2)
  expect(duringBoth.class).toBe('skill')
  expect(afterSecondEnded.count).toBe(1)
  expect(afterSecondEnded.class).toBe('other')
  expect(afterSecondEnded.startedAt).toBe(afterFirst.startedAt)
  expect(h.readFile(`${h.bridge}/tool-running`)).toBeUndefined()
})

// Value: protects=two overlapping tool.run calls keep the newer call's class/startedAt when the earlier call ends first;
//   fails_when=ending the earlier call removes tool-running or overwrites the newer call's metadata;
//   no_claim=none beyond protects
test('two overlapping tool.run calls keep the newer call when the earlier call ends first', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  const resolvers: (() => void)[] = []
  let notifyReady: (() => void) | undefined
  h.toolRunBehavior.set(async () => {
    await new Promise<void>(resolve => {
      resolvers.push(resolve)
      notifyReady?.()
    })
    return { result: 'ok' }
  })
  const waitForResolver = (count: number, dispatch: Promise<unknown>) =>
    withTimerDeadline(
      Promise.race([
        new Promise<void>(resolve => {
          if (resolvers.length >= count) {
            resolve()
            return
          }
          notifyReady = () => {
            if (resolvers.length >= count) {
              notifyReady = undefined
              resolve()
            }
          }
        }),
        dispatch.then(
          () => {
            throw new Error(`tool.run settled before reaching resolver #${count}`)
          },
          err => {
            throw err
          },
        ),
      ]),
      2000,
      `timed out waiting for resolver #${count}`,
    )

  // Act: start call 1 (other), then call 2 (skill), finish call 1 first
  const call1 = $.tool.run({ tool: 'Bash', command: 'git status' } as never)
  await waitForResolver(1, call1)
  const call2 = $.tool.run({
    tool: 'Edit',
    file_path: '/Users/someone/repository/desktop-walkthrough/hud/Bar.swift',
  } as never)
  await waitForResolver(2, call2)
  const duringBoth = JSON.parse(h.readFile(`${h.bridge}/tool-running`) ?? '{}') as {
    count: number
    class: string
    startedAt: number
  }
  resolvers[0]!()
  await call1
  const afterFirstEnded = JSON.parse(h.readFile(`${h.bridge}/tool-running`) ?? '{}') as {
    count: number
    class: string
    startedAt: number
  }
  resolvers[1]!()
  await call2

  // Assert
  expect(duringBoth.count).toBe(2)
  expect(afterFirstEnded.count).toBe(1)
  expect(afterFirstEnded.class).toBe('skill')
  expect(afterFirstEnded.startedAt).toBe(duringBoth.startedAt)
  expect(h.readFile(`${h.bridge}/tool-running`)).toBeUndefined()
})

// Value: protects=a tool call paused at a permission prompt (in tool.call before tool.run) does not create bridge/tool-running;
//   fails_when=tool.call writes tool-running instead of tool.run;
//   no_claim=actual Claude Code permission UI behavior
test('bridge/tool-running appears only in tool.run and not while only tool.call is running', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  let seenDuringToolCall: string | undefined
  h.toolCallBehavior.set(async () => {
    seenDuringToolCall = h.readFile(`${h.bridge}/tool-running`)
    return { result: 'ok' }
  })

  // Act
  await $.tool.call({ tool: 'Bash', command: 'echo perm' } as never)

  // Assert
  expect(seenDuringToolCall).toBeUndefined()
  expect(h.readFile(`${h.bridge}/tool-running`)).toBeUndefined()
})

// Value: protects=taking over a HUD clears any leftover bridge/tool-running file from a previous owner;
//   fails_when=a stale tool-running file left by an earlier crashed session stays after takeover;
//   no_claim=none beyond protects
test('a leftover bridge/tool-running file is removed when this session takes over the HUD', async ($, on) => {
  // Arrange: start without owning the HUD, then another session leaves tool-running behind and this session becomes owner
  const h = await setupBridgeHarness($, on, { sessionId: 'sess-takeover' })
  h.writeFile(`${h.bridge}/owner`, 'other-session\n')
  h.writeFile(`${h.bridge}/tool-running`, JSON.stringify({ count: 1, class: 'other', startedAt: 1 }))
  await h.clock.advance(600)
  const beforeTakeover = h.readFile(`${h.bridge}/tool-running`)

  // Act: this session becomes the owner and takes over on the next 600 ms tick
  h.writeFile(`${h.bridge}/owner`, 'sess-takeover\n')
  await h.clock.advance(600)

  // Assert
  expect(beforeTakeover).not.toBeUndefined()
  expect(h.readFile(`${h.bridge}/tool-running`)).toBeUndefined()
})

// Value: protects=a dropped prompt.submit while stopped keeps bridge/stop on instead of clearing it prematurely;
//   fails_when=pollHud or on('prompt.submit') writes stop='off' before delivery succeeds;
//   no_claim=real Claude Code prompt queue drop conditions
test('a dropped prompt.submit leaves bridge/stop on until delivery succeeds', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  h.writeFile(`${h.bridge}/stop`, 'on')
  await h.clock.advance(600)
  h.submitBehavior.set(async () => true)

  // Act
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"まだ再開しない"}\n')
  await h.clock.advance(100)

  // Assert
  expect(h.readFile(`${h.bridge}/stop`)).toBe('on')
  expect(h.readFile(`${h.bridge}/ack`)).toBeUndefined()
})

// Value: protects=after ownership moves to another session and later returns, this session neither consumes the other owner's lines nor replays them on re-takeover;
//   fails_when=pollHud acts without checking isActive on non-empty reads or re-takeover keeps stale non-negative offsets;
//   no_claim=concurrent multi-process filesystem races
test('losing ownership stops HUD delivery immediately and re-takeover does not replay lines from the other owner', async ($, on) => {
  // Arrange: own HUD, then lose ownership to another session
  const h = await setupBridgeHarness($, on, { sessionId: 'sess-a' })
  await h.setRunningTurn($, 'turn-a')
  await h.clock.advance(600)
  h.writeFile(`${h.bridge}/owner`, 'sess-b\n')

  // Act 1: another session receives stop + inbox lines within the 600 ms window -> sess-a must ignore them
  h.appendFile(`${h.bridge}/control.jsonl`, '{"cmd":"stop"}\n')
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"for-sess-b"}\n')
  await h.clock.advance(100)
  const abortedWhileDisplaced = [...h.aborted]
  const appendedWhileDisplaced = [...h.appended]

  // Act 2: 600 ms tick confirms displacement, then sess-a takes over again -> must anchor at EOF, not replay
  await h.clock.advance(600)
  h.writeFile(`${h.bridge}/owner`, 'sess-a\n')
  await h.clock.advance(600)
  await h.clock.advance(100)

  // Assert
  expect(abortedWhileDisplaced).toEqual([])
  expect(appendedWhileDisplaced).toEqual([])
  expect(h.aborted).toEqual([])
  expect(h.appended).toEqual([])
})

// Value: protects=an unreadable inbox.jsonl does not prevent a Stop in control.jsonl from aborting the running turn;
//   fails_when=pollHud exits on inbox read failure before processing control.jsonl;
//   no_claim=real OS filesystem permissions
test('Stop in control.jsonl still aborts the running turn when reading inbox.jsonl throws', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  await h.setRunningTurn($, 'turn-inbox-err')
  await h.clock.advance(600)
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"unreadable"}\n')
  h.readBlocker.set(async path => {
    if (path === `${h.bridge}/inbox.jsonl`) throw new Error('EACCES')
  })

  // Act
  h.appendFile(`${h.bridge}/control.jsonl`, '{"cmd":"stop"}\n')
  await h.clock.advance(100)

  // Assert
  expect(h.aborted).toEqual(['turn-inbox-err'])
})

// Value: protects=an auxiliary write failure (bridge/stop) after prompt.submit succeeds never retries or duplicates an accepted message;
//   fails_when=pollHud catches auxiliary write errors in the delivery catch block and leaves inboxOffset behind;
//   no_claim=none beyond protects
test('an auxiliary stop write failure after prompt.submit succeeds does not retry the accepted message', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  h.writeFile(`${h.bridge}/stop`, 'on')
  await h.clock.advance(600)
  h.writeBlocker.set(async path => {
    if (path === `${h.bridge}/stop`) throw new Error('EIO')
  })

  // Act
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"一度だけ送信"}\n')
  await h.clock.advance(100)
  await h.clock.advance(100)

  // Assert
  expect(h.submitted).toEqual(['一度だけ送信'])
})

// Value: protects=a Stop appended to control.jsonl while prompt.submit is pending is NOT cleared when prompt.submit resolves;
//   fails_when=pollHud unconditionally writes stop='off' after prompt.submit resolves, wiping a newer Stop;
//   no_claim=none beyond protects
test('a Stop appended while prompt.submit is pending stays on after submission resolves', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  h.writeFile(`${h.bridge}/stop`, 'on')
  await h.clock.advance(600)
  h.submitBehavior.set(async () => {
    // Simulate user pressing Stop while prompt.submit is in flight
    h.writeFile(`${h.bridge}/stop`, 'on')
    h.appendFile(`${h.bridge}/control.jsonl`, '{"cmd":"stop"}\n')
    return false
  })

  // Act
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"送信中に停止"}\n')
  await h.clock.advance(100)

  // Assert
  expect(h.submitted).toEqual(['送信中に停止'])
  expect(h.readFile(`${h.bridge}/stop`)).toBe('on')
})

// Value: protects=when the same owner recovers from a brief HUD heartbeat expiration, unread inbox messages are preserved and delivered (not skipped by EOF re-anchoring);
//   fails_when=heartbeat recovery unconditionally re-anchors offsets to EOF even though ownership never changed;
//   no_claim=none beyond protects
test('same-owner heartbeat recovery preserves unread inbox offset and delivers messages written during the hiccup', async ($, on) => {
  // Arrange: become active, then let hud.alive go stale without changing bridge/owner
  const h = await setupBridgeHarness($, on)
  await h.setRunningTurn($, 'turn-hiccup')
  await h.clock.advance(600)
  h.writeFile(`${h.home}/hud.alive`, '0', Date.now() - 20_000)
  await h.clock.advance(600)

  // Act: HUD recovers and user sends a message before the slow tick runs
  h.writeFile(`${h.home}/hud.alive`, String(Date.now() / 1000), Date.now())
  const line = '{"text":"復旧直後のメッセージ"}\n'
  const expectedBytes = new TextEncoder().encode(line).byteLength
  h.appendFile(`${h.bridge}/inbox.jsonl`, line)
  await h.clock.advance(600)
  await h.clock.advance(100)

  // Assert
  expect(h.appended).toEqual(['The user sent this message from the HUD while you were working:\n復旧直後のメッセージ'])
  const ack = JSON.parse(h.readFile(`${h.bridge}/ack`) ?? '{}') as { kind?: string; startOffset?: number; offset?: number }
  expect(ack.kind).toBe('inbox')
  expect(ack.startOffset).toBe(0)
  expect(ack.offset).toBe(expectedBytes)
})

// Value: protects=a Stop processed by pollControl while prompt.submit is still pending aborts immediately AND is not cleared when prompt.submit later resolves;
//   fails_when=fastPolling blocks pollControl during prompt.submit or liftStopIfSuperseded uses S.controlOffset and wipes the newer Stop;
//   no_claim=none beyond protects
test('Stop processed while prompt.submit is pending aborts immediately and stays on after submission resolves', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  await h.setRunningTurn($, 'turn-pending-submit')
  h.writeFile(`${h.bridge}/stop`, 'on')
  await h.clock.advance(600)
  let releaseSubmit: (() => void) | undefined
  h.submitBehavior.set(async () => {
    await new Promise<void>(resolve => {
      releaseSubmit = resolve
    })
    return false
  })

  // Act: kick off HUD prompt delivery, press Stop while submit is still pending, then let submit settle
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"送信中に停止処理済み"}\n')
  await h.clock.advance(100)
  h.appendFile(`${h.bridge}/control.jsonl`, '{"cmd":"stop"}\n')
  await h.clock.advance(100)
  const abortedBeforeSubmitSettled = [...h.aborted]
  releaseSubmit?.()
  await Promise.resolve()
  await h.clock.advance(100)

  // Assert
  expect(abortedBeforeSubmitSettled).toEqual(['turn-pending-submit'])
  expect(h.submitted).toEqual(['送信中に停止処理済み'])
  expect(h.readFile(`${h.bridge}/stop`)).toBe('on')
})

// Value: protects=a feed write failure on Stop never prevents abortRunningTurn, and a stalled inbox read never delays Stop;
//   fails_when=pushFeed throws before abortRunningTurn or pollControl waits for inbox IO;
//   no_claim=none beyond protects
test('Stop aborts immediately even when feed writes fail and inbox read stalls', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  await h.setRunningTurn($, 'turn-stall-and-feed-err')
  await h.clock.advance(600)
  let releaseInboxRead: (() => void) | undefined
  h.readBlocker.set(async path => {
    if (path === `${h.bridge}/inbox.jsonl`) {
      await new Promise<void>(resolve => {
        releaseInboxRead = resolve
      })
    }
  })
  h.writeBlocker.set(async path => {
    if (path === `${h.bridge}/feed.jsonl`) throw new Error('EIO')
  })

  // Act
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"stalled"}\n')
  h.appendFile(`${h.bridge}/control.jsonl`, '{"cmd":"stop"}\n')
  await h.clock.advance(100)
  const abortedWhileInboxStalled = [...h.aborted]
  releaseInboxRead?.()
  await Promise.resolve()

  // Assert
  expect(abortedWhileInboxStalled).toEqual(['turn-stall-and-feed-err'])
})

// Value: protects=a transient non-ENOENT stat failure preserves committed inboxOffset instead of rewinding to 0 and replaying old messages;
//   fails_when=readNewLines resets offset to 0 on non-ENOENT stat errors;
//   no_claim=none beyond protects
test('a transient non-ENOENT stat error on inbox.jsonl preserves the committed cursor without replaying', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  await h.setRunningTurn($, 'turn-stat-err')
  await h.clock.advance(600)
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"最初のメッセージ"}\n')
  await h.clock.advance(100)
  expect(h.appended.length).toBe(1)

  // Act: fail stat once with EACCES, then recover
  let failOnce = true
  h.statBlocker.set(async path => {
    if (path === `${h.bridge}/inbox.jsonl` && failOnce) {
      failOnce = false
      throw new Error('EACCES: permission denied')
    }
  })
  await h.clock.advance(100)
  await h.clock.advance(100)

  // Assert
  expect(h.appended.length).toBe(1)
})

// Value: protects=if another session takes ownership while prompt.submit is in flight, the displaced session commits its own offset without clobbering the new owner's shared files;
//   fails_when=completion writes overwrite stop/feed/ack belonging to the new owner;
//   no_claim=none beyond protects
test('a displaced owner discards shared-file completion writes after prompt.submit resolves', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on, { sessionId: 'sess-old' })
  h.writeFile(`${h.bridge}/stop`, 'on')
  await h.clock.advance(600)
  let releaseSubmit: (() => void) | undefined
  h.submitBehavior.set(async () => {
    await new Promise<void>(resolve => {
      releaseSubmit = resolve
    })
    return false
  })

  // Act: start submit under sess-old, hand ownership to sess-new with its own ack, then resolve submit
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"交代前の送信"}\n')
  await h.clock.advance(100)
  h.writeFile(`${h.bridge}/owner`, 'sess-new\n', Date.now() + 1000)
  h.writeFile(`${h.bridge}/ack`, '{"kind":"control","owner":"sess-new"}')
  releaseSubmit?.()
  await Promise.resolve()
  await h.clock.advance(100)

  // Assert: sess-old accepted once, did NOT clear sess-new's stop or overwrite sess-new's ack
  expect(h.submitted).toEqual(['交代前の送信'])
  expect(h.readFile(`${h.bridge}/stop`)).toBe('on')
  expect(h.readFile(`${h.bridge}/ack`)).toBe('{"kind":"control","owner":"sess-new"}')
})

// Value: protects=a root tool that starts during a brief HUD heartbeat gap is tracked in memory and published to bridge/tool-running as soon as the heartbeat recovers;
//   fails_when=tool.run skips tracking while inactive and heartbeat recovery leaves bridge/tool-running absent;
//   no_claim=none beyond protects
test('a tool that starts during a HUD heartbeat gap is published to bridge/tool-running on recovery', async ($, on) => {
  // Arrange: activate, then expire hud.alive
  const h = await setupBridgeHarness($, on)
  await h.clock.advance(600)
  h.writeFile(`${h.home}/hud.alive`, '0', Date.now() - 20_000)
  await h.clock.advance(600)

  let releaseTool: (() => void) | undefined
  let readyResolve: (() => void) | undefined
  const toolReady = new Promise<void>(resolve => {
    readyResolve = resolve
  })
  h.toolRunBehavior.set(async () => {
    await new Promise<void>(resolve => {
      releaseTool = resolve
      readyResolve?.()
    })
    return { result: 'ok' }
  })

  // Act: start tool while HUD heartbeat is expired, then recover heartbeat before tool finishes
  const call = $.tool.run({ tool: 'Bash', command: 'sleep 1' } as never)
  await toolReady
  expect(h.readFile(`${h.bridge}/tool-running`)).toBeUndefined()
  h.writeFile(`${h.home}/hud.alive`, String(Date.now() / 1000), Date.now())
  await h.clock.advance(600)
  const publishedAfterRecovery = JSON.parse(h.readFile(`${h.bridge}/tool-running`) ?? '{}') as {
    count?: number
    class?: string
  }
  releaseTool?.()
  await call

  // Assert
  expect(publishedAfterRecovery.count).toBe(1)
  expect(publishedAfterRecovery.class).toBe('other')
  expect(h.readFile(`${h.bridge}/tool-running`)).toBeUndefined()
})

// Value: protects=a JSONL record without a trailing newline waits for the newline before being parsed or delivered;
//   fails_when=readNewLines parses an unterminated JSON object and delivers or executes it early;
//   no_claim=none beyond protects
test('a partial JSONL line without a trailing newline waits until the newline arrives', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  await h.setRunningTurn($, 'turn-partial')
  await h.clock.advance(600)

  // Act: write complete-looking JSON without trailing newline, tick, then append newline and tick again
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"途中"}')
  await h.clock.advance(100)
  const beforeNewline = [...h.appended]
  h.appendFile(`${h.bridge}/inbox.jsonl`, '\n')
  await h.clock.advance(100)

  // Assert
  expect(beforeNewline).toEqual([])
  expect(h.appended).toEqual(['The user sent this message from the HUD while you were working:\n途中'])
})

// Value: protects=an inbox stat error during initial activation still anchors control.jsonl and enables Stop polling immediately;
//   fails_when=inbox init failure aborts activation before S.wasActive = true and disables Stop;
//   no_claim=none beyond protects
test('Stop polling activates immediately even when inbox.jsonl stat fails during initialization', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  h.writeFile(`${h.bridge}/control.jsonl`, '')
  h.writeFile(`${h.bridge}/inbox.jsonl`, '')
  await h.setRunningTurn($, 'turn-inbox-init-err')
  h.statBlocker.set(async path => {
    if (path === `${h.bridge}/inbox.jsonl`) throw new Error('EACCES: inbox unreadable')
  })

  // Act: activate while inbox.jsonl fails stat, then append Stop
  await h.clock.advance(600)
  h.appendFile(`${h.bridge}/control.jsonl`, '{"cmd":"stop"}\n')
  await h.clock.advance(100)

  // Assert
  expect(h.aborted).toEqual(['turn-inbox-init-err'])
})

// Value: protects=if ownership changes during the 5th failed delivery of line 1, pollInbox ends the batch instead of delivering buffered line 2 to the displaced session;
//   fails_when=the 5th-failure branch uses continue after losing ownership and sends line 2;
//   no_claim=none beyond protects
test('losing ownership during a fifth retry ends the inbox batch without delivering the next buffered line', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on, { sessionId: 'sess-first' })
  await h.setRunningTurn($, 'turn-batch-handoff')
  await h.clock.advance(600)
  let attempts = 0
  h.appendBehavior.set(async text => {
    if (text.includes('line-1')) {
      attempts += 1
      if (attempts === 5) {
        h.writeFile(`${h.bridge}/owner`, 'sess-second\n', Date.now() + 1000)
      }
      return 'denied'
    }
    return undefined
  })

  // Act: buffer two lines, fail line-1 five times with ownership changing on attempt 5
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"line-1"}\n{"text":"line-2"}\n')
  for (let i = 0; i < 5; i += 1) {
    await h.clock.advance(100)
  }

  // Assert: line-2 must NOT be delivered to displaced sess-first
  expect(attempts).toBe(5)
  expect(h.appended).toEqual([])
})

// Value: protects=a transient stat failure on bridge/owner during a steady-state 600 ms tick does not synthesize a bogus generation key or re-anchor unread inbox lines to EOF;
//   fails_when=ownerGenerationKey returns `${sid}:0` on stat failure and drops unread messages;
//   no_claim=none beyond protects
test('a transient stat failure on bridge/owner preserves unread inbox lines without EOF re-anchoring', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  await h.setRunningTurn($, 'turn-owner-stat')
  await h.clock.advance(600)
  let failOwnerStatOnce = true
  h.statBlocker.set(async path => {
    if (path === `${h.bridge}/owner` && failOwnerStatOnce) {
      failOwnerStatOnce = false
      throw new Error('EIO: transient stat failure')
    }
  })

  // Act: fail owner stat on one 600 ms tick, queue an inbox line, then let stat recover and tick
  await h.clock.advance(600)
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"落ちないメッセージ"}\n')
  await h.clock.advance(600)
  await h.clock.advance(100)

  // Assert
  expect(h.appended).toEqual(['The user sent this message from the HUD while you were working:\n落ちないメッセージ'])
})

// Value: protects=a partial (newline-less) control.jsonl write appended while prompt.submit is pending keeps bridge/stop on conservatively;
//   fails_when=liftStopIfSuperseded ignores incomplete trailing lines and clears Stop;
//   no_claim=none beyond protects
test('a partial control.jsonl write while prompt.submit is pending keeps Stop on', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  h.writeFile(`${h.bridge}/stop`, 'on')
  await h.clock.advance(600)
  h.submitBehavior.set(async () => {
    h.appendFile(`${h.bridge}/control.jsonl`, '{"cmd":"sto')
    return false
  })

  // Act
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"部分書き込み中"}\n')
  await h.clock.advance(100)

  // Assert
  expect(h.submitted).toEqual(['部分書き込み中'])
  expect(h.readFile(`${h.bridge}/stop`)).toBe('on')
})
// Value: protects=isStaleStopCommand marks a stop stale only when bridge/stop is off and a non-empty turnId mismatches runningTurn;
//   fails_when=legacy stop without turnId is dropped, matching turnId is dropped, or stop while bridge/stop is on is dropped;
//   no_claim=pollControl IO wiring (covered by the integration tests below)
test('isStaleStopCommand drops only mismatched turnId stops once bridge/stop is off', () => {
  // Arrange & Act
  const staleForNewTurn = isStaleStopCommand('turn-1', 'turn-2', false)
  const staleWhenIdle = isStaleStopCommand('turn-1', undefined, false)
  const matchingWhileFlagOff = isStaleStopCommand('turn-2', 'turn-2', false)
  const mismatchedWhileFlagOn = isStaleStopCommand('turn-1', 'turn-2', true)
  const legacyNoTurnId = isStaleStopCommand(undefined, 'turn-2', false)
  const blankTurnId = isStaleStopCommand('   ', 'turn-2', false)

  // Assert
  expect(staleForNewTurn).toBe(true)
  expect(staleWhenIdle).toBe(true)
  expect(matchingWhileFlagOff).toBe(false)
  expect(mismatchedWhileFlagOn).toBe(false)
  expect(legacyNoTurnId).toBe(false)
  expect(blankTurnId).toBe(false)
})

// Value: protects=a delayed stop record from an ended turn is dropped once bridge/stop is off so a newer turn is never aborted;
//   fails_when=pollControl aborts turn-2, writes a control ack, or logs a stop feed notice for a stale turn-1 stop;
//   no_claim=real HUD write latency
test('a delayed stop with a stale turnId is dropped once bridge/stop is off and never aborts a newer turn', async ($, on) => {
  // Arrange: turn-1 finishes, bridge/stop is off, and turn-2 is now running
  const h = await setupBridgeHarness($, on)
  await h.setRunningTurn($, 'turn-1')
  await h.clock.advance(600)
  await h.completeRunningTurn($, 'turn-1')
  h.writeFile(`${h.bridge}/stop`, 'off')
  await h.setRunningTurn($, 'turn-2')

  // Act: delayed stop for turn-1 arrives, followed later by a real stop for turn-2
  h.appendFile(`${h.bridge}/control.jsonl`, '{"cmd":"stop","turnId":"turn-1"}\n')
  await h.clock.advance(100)
  const abortedAfterStale = [...h.aborted]
  const ackAfterStale = h.readFile(`${h.bridge}/ack`)
  const feedAfterStale = h.readFile(`${h.bridge}/feed.jsonl`) ?? ''

  h.appendFile(`${h.bridge}/control.jsonl`, '{"cmd":"stop","turnId":"turn-2"}\n')
  await h.clock.advance(100)

  // Assert
  expect(abortedAfterStale).toEqual([])
  expect(ackAfterStale).toBeUndefined()
  expect(feedAfterStale.includes('停止ボタンが押されました')).toBe(false)
  expect(h.aborted).toEqual(['turn-2'])
  const ackAfterFresh = JSON.parse(h.readFile(`${h.bridge}/ack`) ?? '{}') as { kind?: string }
  expect(ackAfterFresh.kind).toBe('control')
})

// Value: protects=a delayed stop record from an ended turn is dropped when idle once bridge/stop is off without clobbering ack or feed;
//   fails_when=idle pollControl writes a bogus stop notice or control ack for a stale stop;
//   no_claim=none beyond protects
test('a delayed stop with a stale turnId is dropped when idle once bridge/stop is off', async ($, on) => {
  // Arrange: turn-1 ended and bridge/stop is off while session is idle
  const h = await setupBridgeHarness($, on)
  await h.setRunningTurn($, 'turn-1')
  await h.clock.advance(600)
  await h.completeRunningTurn($, 'turn-1')
  h.writeFile(`${h.bridge}/stop`, 'off')

  // Act
  h.appendFile(`${h.bridge}/control.jsonl`, '{"cmd":"stop","turnId":"turn-1"}\n')
  await h.clock.advance(100)

  // Assert
  expect(h.aborted).toEqual([])
  expect(h.readFile(`${h.bridge}/ack`)).toBeUndefined()
  expect((h.readFile(`${h.bridge}/feed.jsonl`) ?? '').includes('停止ボタンが押されました')).toBe(false)
})

// Value: protects=a stop record carrying an older turnId still aborts the running turn while bridge/stop is on;
//   fails_when=pollControl drops a stop record because of turnId mismatch even though bridge/stop is still on;
//   no_claim=none beyond protects
test('a stop with a mismatched turnId still aborts the running turn while bridge/stop is on', async ($, on) => {
  // Arrange: bridge/stop is on while turn-2 is running
  const h = await setupBridgeHarness($, on)
  h.writeFile(`${h.bridge}/stop`, 'on')
  await h.setRunningTurn($, 'turn-2')
  await h.clock.advance(600)

  // Act
  h.appendFile(`${h.bridge}/control.jsonl`, '{"cmd":"stop","turnId":"turn-1"}\n')
  await h.clock.advance(100)

  // Assert
  expect(h.aborted).toEqual(['turn-2'])
  const ack = JSON.parse(h.readFile(`${h.bridge}/ack`) ?? '{}') as { kind?: string }
  expect(ack.kind).toBe('control')
})

// Value: protects=a delayed stop written for turn-1 before a new HUD inbox message lifted bridge/stop never aborts the new turn started by that message;
//   fails_when=delayed stop from turn-1 aborts turn-2 or overwrites the inbox ack;
//   no_claim=real Claude Code turn transition scheduling
test('a delayed turn-1 stop does not abort turn-2 after an inbox message lifts bridge/stop', async ($, on) => {
  // Arrange: turn-1 ended while stopped; user sends a new HUD message which lifts stop and starts turn-2
  const h = await setupBridgeHarness($, on)
  await h.setRunningTurn($, 'turn-1')
  await h.clock.advance(600)
  await h.completeRunningTurn($, 'turn-1')
  h.writeFile(`${h.bridge}/stop`, 'on')

  // Act: inbox prompt delivers, lifts bridge/stop to off, and turn-2 starts before the delayed turn-1 stop is read
  h.appendFile(`${h.bridge}/inbox.jsonl`, '{"text":"新しい指示"}\n')
  await h.clock.advance(100)
  await h.setRunningTurn($, 'turn-2')
  h.appendFile(`${h.bridge}/control.jsonl`, '{"cmd":"stop","turnId":"turn-1"}\n')
  await h.clock.advance(100)

  // Assert: turn-2 stays alive and bridge/ack remains the inbox ack
  expect(h.readFile(`${h.bridge}/stop`)).toBe('off')
  expect(h.aborted).toEqual([])
  const ack = JSON.parse(h.readFile(`${h.bridge}/ack`) ?? '{}') as { kind?: string }
  expect(ack.kind).toBe('inbox')
})

// Value: protects=SKILL_COMMAND classifies every skill check script (bare or under desktop-walkthrough/scripts/)
//   and desktop-walkthrough/hud-tests as 'skill', while keeping dw and unrelated repos' scripts as 'other';
//   fails_when=bare scripts/hud-unit or scripts/dw-check falls through to 'other', or dw is misclassified as 'skill';
//   no_claim=shell parsing of multi-command pipelines beyond regex matching
test('classifyTool recognizes all desktop-walkthrough check scripts and hud-tests without misclassifying dw or other repos', () => {
  // Arrange
  const skillCommands = [
    'scripts/hud-unit',
    './scripts/hud-acting-check --no-screen',
    'scripts/hud-preview-check --no-screen',
    'scripts/dw-check',
    'scripts/handout-check',
    'scripts/hud-golden diff',
    'scripts/typecheck-hooks',
    '/Users/someone/repository/desktop-walkthrough/scripts/dw-check',
    '~/.claude/skills/desktop-walkthrough/scripts/handout-check',
    '~/.claude/skills/desktop-walkthrough/scripts/hud-golden diff',
    '/Users/someone/repository/desktop-walkthrough/scripts/typecheck-hooks',
    'swiftc desktop-walkthrough/hud-tests/unit/main.swift',
  ]
  const otherCommands = [
    '~/.claude/skills/desktop-walkthrough/scripts/dw say "こんにちは"',
    '/Users/someone/repository/desktop-walkthrough/scripts/dw',
    'scripts/deploy --prod',
    './scripts/dw front Safari',
  ]

  // Act
  const skillClasses = skillCommands.map(command => classifyTool('Bash', { command }))
  const otherClasses = otherCommands.map(command => classifyTool('Bash', { command }))

  // Assert
  expect(skillClasses).toEqual(skillCommands.map(() => 'skill'))
  expect(otherClasses).toEqual(otherCommands.map(() => 'other'))
})

// Value: protects=tool.call writes bridge/tool-at BEFORE waiting while bridge/typing exists, so a pre-existing
//   GUI tool call never clears a newly sent HUD message's pending indicator once typing ends;
//   fails_when=tool-at is written after the typing-wait loop instead of before it;
//   no_claim=HUD-side mtime comparison (covered in HUD tests)
test('tool.call writes bridge/tool-at before waiting for typing and does not rewrite it after typing ends', async ($, on) => {
  // Arrange
  const h = await setupBridgeHarness($, on)
  h.writeFile(`${h.home}/typing`, '1')

  // Act: start a GUI tool call while typing is on; advance 100 ms so it has written tool-at and entered the 500 ms sleep
  const pending = $.tool.call({ tool: 'Bash', command: 'dw click @e1' } as never)
  await h.clock.advance(100)
  const toolAtDuringWait = h.readFile(`${h.bridge}/tool-at`)
  const toolClassDuringWait = h.readFile(`${h.bridge}/tool-class`)
  const writesDuringWait = h.fsCalls.filter(c => c.op === 'write' && c.path === `${h.bridge}/tool-at`).length
  // End typing and let the 500 ms wait tick finish
  h.files.delete(`${h.home}/typing`)
  await h.clock.advance(500)
  await pending
  const toolClassAfterWait = h.readFile(`${h.bridge}/tool-class`)
  const writesAfterWait = h.fsCalls.filter(c => c.op === 'write' && c.path === `${h.bridge}/tool-at`).length

  // Assert
  expect(toolAtDuringWait).not.toBeUndefined()
  expect(toolClassDuringWait).toBeUndefined()
  expect(toolClassAfterWait).toBe('other')
  expect(writesDuringWait).toBe(1)
  expect(writesAfterWait).toBe(1)
})
