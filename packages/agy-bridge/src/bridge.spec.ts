/**
 * Behavior tests for the Antigravity bridge (`@dw/agy-bridge`) and its fast-path hook wrapper
 * (`scripts/agy-hook`).
 *
 * Every test states its value card (`protects / fails_when / no_claim`) and follows AAA structure.
 */
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { liveDocumentSchema, transcriptDocumentSchema } from '@dw/protocol'
import { afterEach, describe, expect, it } from 'vitest'

import { classifyAntigravityTool, showsToolOnBar } from './classify'
import { commitOffset, peekUnreadJsonl } from './cursor'
import { atomicWrite, readBridgeState, readJson, readTrimmed, resolvePaths, writeBridgeState } from './fs'
import { handleHookEvent, handleWatchClaim } from './hooks'
import { convertTranscript, parseTranscriptLines, syncTranscript, unwrapToolArgs } from './transcript'
import type { BridgePaths } from './types'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')
const AGY_HOOK = path.join(REPO_ROOT, 'scripts/agy-hook')
const BRIDGE_DIST = path.join(REPO_ROOT, 'packages/agy-bridge/dist/bridge.mjs')

const tempDirs: string[] = []

function makeTempHome(): { home: string; paths: BridgePaths } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-agy-bridge-'))
  tempDirs.push(home)
  const paths = resolvePaths(home)
  fs.mkdirSync(paths.bridge, { recursive: true })
  return { home, paths }
}

function activateOwner(p: BridgePaths, owner = 'conv-owner-1', gen = 'gen-1', now = 1_700_000_000_000): void {
  atomicWrite(p.owner, `${owner}\n`)
  atomicWrite(p.harness, 'antigravity\n')
  atomicWrite(p.watchGen, `${gen}\n`)
  atomicWrite(p.stop, 'off')
  atomicWrite(p.alive, `${Math.floor(now / 1000)}\n`)
  const mtime = new Date(now)
  fs.utimesSync(p.alive, mtime, mtime)
}

function rejectStdout(): never {
  throw new Error('should not write stdout')
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('PreToolUse hook gate and tool classification', () => {
  it('passes through with empty stdout and leaves state untouched for non-owner sessions', () => {
    // Value: protects=non-owner Antigravity sessions are never blocked or mutated by a walkthrough; fails_when=PreToolUse emits JSON ({} denies tools in Antigravity) or writes status.txt for another session; no_claim=shell wrapper fast-path (tested separately via scripts/agy-hook)
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    atomicWrite(paths.stop, 'on')

    // Act
    const result = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-other',
        rootConversationId: 'conv-other',
        toolCall: { name: 'run_command', args: { CommandLine: 'ls' } },
      },
      paths,
      { now: () => now },
    )

    // Assert
    expect(result).toEqual({ stdout: null, exitCode: 0 })
    expect(fs.existsSync(paths.status)).toBe(false)
    expect(fs.existsSync(paths.toolAt)).toBe(false)
  })

  it('passes through with empty stdout for subagents even when root conversation is stopped', () => {
    // Value: protects=subagents spawned by the walkthrough session are never denied by HUD stop; fails_when=subagent conversationId !== rootConversationId is gated or denied; no_claim=Antigravity parent/subagent payload shape (verified in live agy -p smoke)
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    atomicWrite(paths.stop, 'on')

    // Act
    const result = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-subagent-9',
        rootConversationId: 'conv-owner',
        toolCall: { name: 'run_command', args: { CommandLine: 'echo sub' } },
      },
      paths,
      { now: () => now },
    )

    // Assert
    expect(result).toEqual({ stdout: null, exitCode: 0 })
  })

  it('emits empty stdout on allow and masks secrets in status.txt for active owner', () => {
    // Value: protects=allowed Antigravity tools pass through without permission-prompt override and never leak secrets to status.txt; fails_when=PreToolUse emits {} or leaks tokens into status.txt; no_claim=StatusHUD rendering of status.txt
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    // Assemble fake token at runtime matching hooks/register.test.ts so secret scanners never flag this public test
    const token = ['ghp', '1234567890', 'a'.repeat(26)].join('_')

    // Act
    const result = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-owner',
        rootConversationId: 'conv-owner',
        toolCall: {
          name: 'run_command',
          args: {
            CommandLine: `curl -H "Authorization: Bearer ${token}" https://api.github.com/user`,
            toolSummary: 'Fetch user profile',
          },
        },
      },
      paths,
      { now: () => now },
    )

    // Assert
    expect(result).toEqual({ stdout: null, exitCode: 0 })
    expect(readTrimmed(paths.toolAt)).toBe('1700000000000')
    expect(readTrimmed(paths.toolClass)).toBe('other')
    const status = readTrimmed(paths.status)
    expect(status).toContain('run_command: Fetch user profile')
    expect(status).not.toContain(token)
    expect(status).toContain('Authorization: Bearer •••')
  })

  it('denies tool execution when HUD stop flag is on', () => {
    // Value: protects=pressing ⏹ Stop on the HUD halts the next Antigravity tool call; fails_when=PreToolUse allows tools while bridge/stop is on; no_claim=mid-stream model abort (out of scope)
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    atomicWrite(paths.stop, 'on')

    // Act
    const result = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-owner',
        rootConversationId: 'conv-owner',
        toolCall: { name: 'run_command', args: { CommandLine: 'agent-desktop click e1' } },
      },
      paths,
      { now: () => now },
    )

    // Assert
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toEqual({
      decision: 'deny',
      reason:
        'desktop-walkthrough: the user pressed ⏹ Stop on the HUD. Do not continue; wait for their message.',
    })
  })

  it('holds GUI commands while user is typing in the HUD and denies if stop arrives during wait', () => {
    // Value: protects=GUI actions yield keyboard focus while the user types in the HUD and stop immediately if ⏹ Stop is clicked mid-wait; fails_when=GUI command executes during typing or ignores stop arriving while waiting; no_claim=real wall-clock sleep (uses deterministic clock/sleep injection)
    // Arrange
    let clock = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', clock)
    atomicWrite(paths.typing, '1')
    let sleeps = 0

    // Act (case 1: typing clears on 2nd poll -> allow with empty stdout)
    const allowed = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-owner',
        toolCall: { name: 'run_command', args: { CommandLine: 'agent-desktop click e4' } },
      },
      paths,
      {
        now: () => clock,
        sleepMs: (ms) => {
          clock += ms
          sleeps += 1
          if (sleeps === 2) fs.unlinkSync(paths.typing)
        },
      },
    )

    // Assert (case 1)
    expect(sleeps).toBe(2)
    expect(allowed).toEqual({ stdout: null, exitCode: 0 })
    // GUI commands narrate via `dw say` and must not clobber status.txt
    expect(fs.existsSync(paths.status)).toBe(false)

    // Arrange (case 2: stop arrives while waiting on typing)
    atomicWrite(paths.typing, '1')
    let stopSleeps = 0

    // Act (case 2)
    const denied = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-owner',
        toolCall: { name: 'run_command', args: { CommandLine: 'dw click e4' } },
      },
      paths,
      {
        now: () => clock,
        sleepMs: (ms) => {
          clock += ms
          stopSleeps += 1
          if (stopSleeps === 1) atomicWrite(paths.stop, 'on')
        },
      },
    )

    // Assert (case 2)
    expect(stopSleeps).toBe(1)
    expect(denied).toEqual({
      stdout: {
        decision: 'deny',
        reason: 'desktop-walkthrough: stopped from the HUD while waiting.',
      },
      exitCode: 0,
    })
  })

  it('classifies Antigravity tools into waiting, skill, quiet undefined, and other and preserves status bar narration', () => {
    // Value: protects=HUD state badge shows 待機中 / スキル更新中 / その他作業中 accurately for Antigravity tools and quiet/question-open tools do not overwrite bar narration; fails_when=tool classification or showsToolOnBar drifts; no_claim=Swift HUD badge layout
    // Arrange / Act / Assert
    expect(classifyAntigravityTool('ask_question', {})).toBe('waiting')
    expect(classifyAntigravityTool('schedule', { DurationSeconds: 10 })).toBe('waiting')
    expect(
      classifyAntigravityTool('run_command', { CommandLine: 'dw ask --title Hi', WaitMsBeforeAsync: 5000 }),
    ).toBe('waiting')
    expect(
      classifyAntigravityTool('run_command', { CommandLine: 'dw ask --title Hi', WaitMsBeforeAsync: 500 }),
    ).toBe('other')
    expect(
      classifyAntigravityTool('edit_file', {
        Path: '/Users/dev/repository/desktop-walkthrough/hud/Bar.swift',
      }),
    ).toBe('skill')
    expect(
      classifyAntigravityTool('run_command', {
        CommandLine: 'cd /Users/dev/repository/desktop-walkthrough && scripts/check',
      }),
    ).toBe('skill')
    expect(classifyAntigravityTool('read_file', { Path: '/tmp/notes.txt' })).toBeUndefined()
    expect(classifyAntigravityTool('update_focus', { focus: 'Working' })).toBeUndefined()
    expect(classifyAntigravityTool('search_web', { query: 'macOS' })).toBe('other')

    expect(showsToolOnBar('read_file', false, false)).toBe(false)
    expect(showsToolOnBar('update_focus', false, false)).toBe(false)
    expect(showsToolOnBar('run_command', true, false)).toBe(false)
    expect(showsToolOnBar('run_command', false, true)).toBe(false)
    expect(showsToolOnBar('run_command', false, false)).toBe(true)
  })
})

describe('Deterministic 4-step batch precedence (PreInvocation / PostInvocation / Stop)', () => {
  it('lifts stop and injects inbox prompt when control has [stop, resume] plus unread inbox in PreInvocation', () => {
    // Value: protects=control resume + inbox prompt in one batch delivers the prompt and leaves stop off; fails_when=stop stays on or inbox prompt is dropped; no_claim=Antigravity runtime handling of injectSteps
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    commitOffset(paths.controlOffset, 0)
    commitOffset(paths.inboxOffset, 0)
    fs.writeFileSync(paths.control, '{"cmd":"stop"}\n{"cmd":"resume"}\n', 'utf8')
    fs.writeFileSync(paths.inbox, '{"text":"hi from HUD"}\n', 'utf8')

    // Act
    const result = handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-owner', invocationNum: 1 },
      paths,
      { now: () => now },
    )

    // Assert
    expect(result).toEqual({
      stdout: {
        injectSteps: [
          { userMessage: 'The user sent this message from the HUD while you were working:\nhi from HUD' },
        ],
      },
      exitCode: 0,
    })
    expect(readTrimmed(paths.stop)).toBe('off')
    expect(readBridgeState(paths)).toMatchObject({ busy: true, stopped: false, sessionId: 'conv-owner' })
    expect(readJson<{ kind: string }>(paths.ack)?.kind).toBe('inbox')
  })

  it('lifts stop and injects inbox prompt when control has [stop] plus unread inbox in PreInvocation (speaking lifts stop)', () => {
    // Value: protects=a user prompt queued after ⏹ Stop resumes the walkthrough instead of terminating and dropping the prompt; fails_when=stop terminates while an inbox prompt is queued; no_claim=Stop event behavior (tested separately)
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    commitOffset(paths.controlOffset, 0)
    commitOffset(paths.inboxOffset, 0)
    fs.writeFileSync(paths.control, '{"cmd":"stop"}\n', 'utf8')
    fs.writeFileSync(paths.inbox, '{"text":"keep going instead"}\n', 'utf8')

    // Act
    const result = handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-owner', invocationNum: 1 },
      paths,
      { now: () => now },
    )

    // Assert
    expect(result.stdout).toEqual({
      injectSteps: [
        {
          userMessage: 'The user sent this message from the HUD while you were working:\nkeep going instead',
        },
      ],
    })
    expect(readTrimmed(paths.stop)).toBe('off')
  })

  it('terminates PreInvocation when control has [stop] alone and writes control ack', () => {
    // Value: protects=⏹ Stop halts the next model invocation cleanly and notifies Pending.swift via bridge/ack; fails_when=invocation continues or ack is missing; no_claim=Swift Pending.swift polling
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    commitOffset(paths.controlOffset, 0)
    commitOffset(paths.inboxOffset, 0)
    fs.writeFileSync(paths.control, '{"cmd":"stop"}\n', 'utf8')

    // Act
    const result = handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-owner', invocationNum: 1 },
      paths,
      { now: () => now },
    )

    // Assert
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toMatchObject({
      terminationBehavior: 'terminate',
    })
    expect(readTrimmed(paths.stop)).toBe('on')
    expect(readBridgeState(paths)).toMatchObject({ busy: false, stopped: true, sessionId: 'conv-owner' })
    expect(readJson<{ kind: string; at: number }>(paths.ack)).toMatchObject({ kind: 'control', at: now })
  })

  it('lifts pre-existing stop on a fresh chat turn (invocationNum=0) unless a fresh stop command arrived', () => {
    // Value: protects=sending a new chat turn in Antigravity clears an older HUD stop, whereas a freshly clicked ⏹ Stop still terminates; fails_when=new chat turn stays stuck stopped or fresh stop is ignored; no_claim=Antigravity invocationNum numbering
    // Arrange (case 1: pre-existing stop=on, no fresh stop in control.jsonl)
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    atomicWrite(paths.stop, 'on')
    commitOffset(paths.controlOffset, 0)
    commitOffset(paths.inboxOffset, 0)

    // Act (case 1)
    const resumed = handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-owner', invocationNum: 0 },
      paths,
      { now: () => now },
    )

    // Assert (case 1)
    expect(resumed).toEqual({ stdout: {}, exitCode: 0 })
    expect(readTrimmed(paths.stop)).toBe('off')
    expect(readBridgeState(paths)).toMatchObject({ busy: true, stopped: false })

    // Arrange (case 2: fresh stop in control.jsonl on invocationNum=0)
    fs.writeFileSync(paths.control, '{"cmd":"stop"}\n', 'utf8')

    // Act (case 2)
    const stopped = handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-owner', invocationNum: 0 },
      paths,
      { now: () => now + 100 },
    )

    // Assert (case 2)
    expect(stopped.stdout).toMatchObject({ terminationBehavior: 'terminate' })
    expect(readTrimmed(paths.stop)).toBe('on')
  })

  it('uses force_continue on PostInvocation for unread inbox and terminate on stop', () => {
    // Value: protects=PostInvocation extends the turn when a HUD message arrives mid-response and terminates when stopped; fails_when=PostInvocation omits force_continue or fails to terminate; no_claim=Antigravity runtime loop
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    commitOffset(paths.controlOffset, 0)
    commitOffset(paths.inboxOffset, 0)
    fs.writeFileSync(paths.inbox, '{"text":"check step 2"}\n', 'utf8')

    // Act (case 1: inbox -> force_continue)
    const continued = handleHookEvent('PostInvocation', { conversationId: 'conv-owner' }, paths, {
      now: () => now,
    })

    // Assert (case 1)
    expect(continued).toEqual({
      stdout: {
        injectSteps: [
          { userMessage: 'The user sent this message from the HUD while you were working:\ncheck step 2' },
        ],
        terminationBehavior: 'force_continue',
      },
      exitCode: 0,
    })

    // Arrange (case 2: stop -> terminate)
    fs.writeFileSync(paths.control, '{"cmd":"stop"}\n', 'utf8')

    // Act (case 2)
    const terminated = handleHookEvent('PostInvocation', { conversationId: 'conv-owner' }, paths, {
      now: () => now + 50,
    })

    // Assert (case 2)
    expect(terminated.stdout).toMatchObject({ terminationBehavior: 'terminate' })
    expect(readBridgeState(paths)).toMatchObject({ busy: false, stopped: true })
  })

  it('returns decision:continue on Stop for unread inbox, but leaves inbox untouched when continuationActive is true or stop is on', () => {
    // Value: protects=Stop delivers queued prompts without dropping messages when continuationActive=true or stop=on prevents continuation; fails_when=Stop consumes inbox.offset or writes inbox ack without delivering the prompt; no_claim=dw watch-inbox pickup (tested below)
    // Arrange (case 1: continuationActive === true -> must NOT consume inbox)
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    commitOffset(paths.controlOffset, 0)
    commitOffset(paths.inboxOffset, 0)
    fs.writeFileSync(paths.inbox, '{"text":"do not lose me"}\n', 'utf8')

    // Act (case 1)
    const skipped = handleHookEvent(
      'Stop',
      { conversationId: 'conv-owner', continuationActive: true },
      paths,
      { now: () => now },
    )

    // Assert (case 1)
    expect(skipped).toEqual({ stdout: {}, exitCode: 0 })
    expect(readTrimmed(paths.inboxOffset)).toBe('0')
    expect(fs.existsSync(paths.ack)).toBe(false)
    expect(readBridgeState(paths)).toMatchObject({ busy: false, stopped: false })

    // Act (case 2: normal Stop -> consumes inbox and returns decision: "continue")
    const continued = handleHookEvent(
      'Stop',
      { conversationId: 'conv-owner', continuationActive: false },
      paths,
      { now: () => now + 100 },
    )

    // Assert (case 2)
    expect(continued).toEqual({
      stdout: {
        decision: 'continue',
        reason: 'The user sent this message from the HUD while you were working:\ndo not lose me',
      },
      exitCode: 0,
    })
    expect(Number(readTrimmed(paths.inboxOffset))).toBeGreaterThan(0)
    expect(readJson<{ kind: string }>(paths.ack)?.kind).toBe('inbox')

    // Arrange (case 3: control [stop] + inbox together before Stop -> leave inbox unread, ack only control)
    const offsetBefore = Number(readTrimmed(paths.inboxOffset))
    fs.writeFileSync(paths.control, '{"cmd":"stop"}\n', 'utf8')
    fs.appendFileSync(paths.inbox, '{"text":"after stop"}\n', 'utf8')

    // Act (case 3)
    const stopped = handleHookEvent('Stop', { conversationId: 'conv-owner' }, paths, {
      now: () => now + 200,
    })

    // Assert (case 3)
    expect(stopped).toEqual({ stdout: {}, exitCode: 0 })
    expect(Number(readTrimmed(paths.inboxOffset))).toBe(offsetBefore)
    expect(readJson<{ kind: string }>(paths.ack)?.kind).toBe('control')
    expect(readBridgeState(paths)).toMatchObject({ busy: false, stopped: true })
  })
})

describe('Transcript conversion, secret masking, schema validity, and stale-revision protection', () => {
  it('converts representative Antigravity transcript into @dw/protocol-valid documents with ordered GENERIC pairing and masked secrets', () => {
    // Value: protects=Mirror renders Antigravity prompts, replies, parallel tool calls, outputs, and errors without schema mismatch or secret leaks; fails_when=Zod schema rejects output, GENERIC pairing misaligns, JSON-encoded args stay stringified, or secrets survive; no_claim=WebView visual layout
    // Arrange
    // Assemble fake key at runtime matching hooks/register.test.ts so secret scanners never flag this public test
    const secret = ['sk', 'proj', 'a1b2c3d4e5f6g7h8i9j0'.repeat(2)].join('-')
    const jsonl = [
      JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        created_at: '2026-12-08T10:00:00.000Z',
        content: `<USER_REQUEST>\nhi with ${secret}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>`,
      }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-08T10:00:01.000Z',
        output_tokens: 25,
        content: 'Checking two things now.',
        tool_calls: [
          { name: 'read_file', args: { Path: '"a.ts"' } },
          { name: 'run_command', args: { CommandLine: '"echo 1"', WaitMsBeforeAsync: '5000' } },
        ],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'GENERIC',
        content: 'file a content',
      }),
      JSON.stringify({
        step_index: 3,
        type: 'GENERIC',
        content: `Command exited with code 0.\n1 (${secret})`,
      }),
      JSON.stringify({
        step_index: 4,
        type: 'ERROR_MESSAGE',
        content: `Rate limit hit for ${secret}`,
      }),
      '{"step_index": 5, "type": "PLANNER_RESPONSE", "content": "partial trailing write',
    ].join('\n')

    // Act
    const steps = parseTranscriptLines(jsonl)
    const converted = convertTranscript(steps, 'conv-owner', true, 1_700_000_000_000)

    // Assert — strict @dw/protocol Zod validation
    const parsedTranscript = transcriptDocumentSchema.parse(converted.transcript)
    const parsedLive = liveDocumentSchema.parse(converted.live)

    expect(parsedTranscript.v).toBe(1)
    expect(parsedTranscript.sessionId).toBe('conv-owner')
    expect(parsedTranscript.dropped).toBe(0)
    expect(parsedTranscript.rows).toHaveLength(5)
    expect(parsedTranscript.rows[0]).toEqual({
      kind: 'prompt',
      id: 'prompt-0',
      text: 'hi with sk-proj-•••',
      origin: 'composer',
    })
    expect(parsedTranscript.rows[1]).toEqual({
      kind: 'reply',
      id: 'reply-1',
      text: 'Checking two things now.',
      isFirstOfReply: true,
    })
    expect(parsedTranscript.rows[2]).toEqual({
      kind: 'tool',
      id: 'tool-1-0',
      tool: 'read_file',
      input: { Path: 'a.ts' },
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
      output: 'file a content',
    })
    expect(parsedTranscript.rows[3]).toEqual({
      kind: 'tool',
      id: 'tool-1-1',
      tool: 'run_command',
      input: { CommandLine: 'echo 1', WaitMsBeforeAsync: 5000 },
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
      output: 'Command exited with code 0.\n1 (sk-proj-•••)',
    })
    expect(parsedTranscript.rows[4]).toEqual({
      kind: 'notice',
      id: 'notice-4',
      text: 'Rate limit hit for sk-proj-•••',
      command: null,
    })
    expect(parsedLive.isBusy).toBe(true)
    expect(parsedLive.responseLength).toBe(100)
    expect(converted.feed.map((e) => e.role)).toEqual(['you', 'agent', 'tool', 'tool', 'hud'])
    expect(JSON.stringify(converted)).not.toContain(secret)
    expect(unwrapToolArgs({ flag: 'true', count: '42', raw: 'plain text' })).toEqual({
      flag: true,
      count: 42,
      raw: 'plain text',
    })
  })

  it('clips oversized tool outputs and caps rows/feed deterministically without duplicating on repeated syncs', () => {
    // Value: protects=large transcripts stay bounded to Mirror protocol limits and repeated syncTranscript calls are idempotent; fails_when=unclipped strings exceed limits or repeated sync duplicates rows; no_claim=Mirror browser scroll performance
    // Arrange
    const { home, paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', 1_700_000_000_000)
    writeBridgeState(paths, { busy: false, stopped: false, sessionId: 'conv-owner', at: 1_700_000_000_000 })
    const longOutput = Array.from({ length: 60 }, (_, idx) => `line-${idx}`).join('\n')
    const lines: string[] = []
    for (let i = 0; i < 405; i += 1) {
      lines.push(
        JSON.stringify({
          step_index: i,
          type: 'USER_INPUT',
          created_at: '2026-12-08T10:00:00.000Z',
          content: `<USER_REQUEST>msg-${i}</USER_REQUEST>`,
        }),
      )
    }
    lines.push(
      JSON.stringify({
        step_index: 405,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-08T10:01:00.000Z',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'seq 60' } }],
      }),
      JSON.stringify({ step_index: 406, type: 'GENERIC', content: longOutput }),
    )
    const transcriptPath = path.join(home, 'transcript_full.jsonl')
    fs.writeFileSync(transcriptPath, `${lines.join('\n')}\n`, 'utf8')

    // Act
    const first = syncTranscript(paths, 'conv-owner', transcriptPath, false, 1_700_000_000_000)
    const snapshotA = fs.readFileSync(paths.mirrorTranscript, 'utf8')
    const feedA = fs.readFileSync(paths.feed, 'utf8')
    const second = syncTranscript(paths, 'conv-owner', transcriptPath, false, 1_700_000_000_500)
    const snapshotB = fs.readFileSync(paths.mirrorTranscript, 'utf8')
    const feedB = fs.readFileSync(paths.feed, 'utf8')

    // Assert
    expect(first).toBe(true)
    expect(second).toBe(true)
    expect(snapshotB).toBe(snapshotA)
    expect(feedB).toBe(feedA)
    const doc = transcriptDocumentSchema.parse(JSON.parse(snapshotA))
    expect(doc.rows).toHaveLength(400)
    expect(doc.dropped).toBe(6)
    const lastRow = doc.rows.at(-1)
    expect(lastRow?.kind).toBe('tool')
    if (lastRow?.kind === 'tool') {
      expect(lastRow.output).toMatchObject({ lines: 60, chars: longOutput.length })
    }
    expect(feedA.trim().split('\n')).toHaveLength(300)
  })

  it('rejects stale PostToolUse snapshots and preserves busy:false after Stop ends a turn', () => {
    // Value: protects=a delayed PostToolUse hook can never regress mirror-transcript.json to fewer steps or flip mirror-live.json back to isBusy:true after Stop; fails_when=stale snapshot overwrites newer state or resurrects spinner; no_claim=kernel flock timing (tested separately)
    // Arrange
    const now = 1_700_000_000_000
    const { home, paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    const fullTranscript = path.join(home, 'full.jsonl')
    const staleTranscript = path.join(home, 'stale.jsonl')
    const fourSteps = [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>go</USER_REQUEST>' }),
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'step 1' }),
      JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', content: 'step 2' }),
      JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', content: 'done' }),
    ]
    fs.writeFileSync(fullTranscript, `${fourSteps.join('\n')}\n`, 'utf8')
    fs.writeFileSync(staleTranscript, `${fourSteps.slice(0, 2).join('\n')}\n`, 'utf8')

    // Stop publishes 4 steps and marks busy: false
    handleHookEvent('Stop', { conversationId: 'conv-owner', transcriptPath: fullTranscript }, paths, {
      now: () => now,
    })

    // Act — delayed PostToolUse with 2 steps (stale) and then 4 steps (same revision)
    const rejected = syncTranscript(paths, 'conv-owner', staleTranscript, undefined, now + 50)
    const keptIdle = syncTranscript(paths, 'conv-owner', fullTranscript, undefined, now + 100)

    // Assert
    expect(rejected).toBe(false)
    expect(keptIdle).toBe(true)
    const doc = transcriptDocumentSchema.parse(JSON.parse(fs.readFileSync(paths.mirrorTranscript, 'utf8')))
    const live = liveDocumentSchema.parse(JSON.parse(fs.readFileSync(paths.mirrorLive, 'utf8')))
    expect(doc.rows).toHaveLength(4)
    expect(live.isBusy).toBe(false)
    expect(readBridgeState(paths)?.syncSeq).toBe(4)
  })
})

describe('Raw-byte JSONL cursor and watch-claim delivery semantics', () => {
  it('tracks exact UTF-8 byte offsets and leaves a partial trailing line unread until newline arrives', () => {
    // Value: protects=multi-byte Japanese HUD prompts and half-written lines never skew offsets or get dropped; fails_when=character length is used as byte offset or trailing partial line is skipped; no_claim=concurrent filesystem append atomicity
    // Arrange
    const { paths } = makeTempHome()
    commitOffset(paths.inboxOffset, 0)
    const line1 = `${JSON.stringify({ text: 'こんにちは世界' })}\n`
    const partialLine2 = '{"text":"途中まで'
    fs.writeFileSync(paths.inbox, line1 + partialLine2, 'utf8')

    // Act (pass 1: only line1 is newline-terminated)
    const first = peekUnreadJsonl(paths.inbox, paths.inboxOffset)
    commitOffset(paths.inboxOffset, first.nextOffset)

    // Assert (pass 1)
    expect(first.records).toEqual([{ text: 'こんにちは世界' }])
    expect(first.nextOffset).toBe(Buffer.byteLength(line1, 'utf8'))

    // Act (pass 2: remainder of line2 arrives with newline)
    fs.appendFileSync(paths.inbox, '書いた"}\n', 'utf8')
    const second = peekUnreadJsonl(paths.inbox, paths.inboxOffset)
    commitOffset(paths.inboxOffset, second.nextOffset)

    // Assert (pass 2)
    expect(second.records).toEqual([{ text: '途中まで書いた' }])
    expect(second.nextOffset).toBe(fs.statSync(paths.inbox).size)
  })

  it('delivers two queued prompts on idle watch-claim, lifts stop, writes ack, and never advances offset on stdout failure', () => {
    // Value: protects=dw watch-inbox delivers queued prompts in order and preserves inbox.offset when stdout write fails (EPIPE); fails_when=broken pipe loses a prompt or successful delivery omits ack/stop-off; no_claim=Antigravity Reactive Wakeup scheduling
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    atomicWrite(paths.stop, 'on')
    writeBridgeState(paths, { busy: false, stopped: true, sessionId: 'conv-owner', at: now })
    commitOffset(paths.inboxOffset, 0)
    fs.writeFileSync(paths.inbox, '{"text":"first prompt"}\n{"text":"second prompt"}\n', 'utf8')

    // Act (case 1: broken pipe throws before offset commit)
    const failed = handleWatchClaim(
      paths,
      'conv-owner',
      'gen-1',
      () => {
        throw new Error('EPIPE')
      },
      () => now,
    )

    // Assert (case 1: offset, stop, and ack must all remain untouched)
    expect(failed.exitCode).toBe(1)
    expect(readTrimmed(paths.inboxOffset)).toBe('0')
    expect(readTrimmed(paths.stop)).toBe('on')
    expect(fs.existsSync(paths.ack)).toBe(false)

    // Act (case 2: retry succeeds)
    let captured = ''
    const delivered = handleWatchClaim(
      paths,
      'conv-owner',
      'gen-1',
      (text) => {
        captured += text
      },
      () => now + 50,
    )

    // Assert (case 2)
    expect(delivered.exitCode).toBe(0)
    expect(captured).toBe('first prompt\n\nsecond prompt\n')
    expect(Number(readTrimmed(paths.inboxOffset))).toBe(fs.statSync(paths.inbox).size)
    expect(readTrimmed(paths.stop)).toBe('off')
    expect(readJson<{ kind: string; at: number }>(paths.ack)).toMatchObject({
      kind: 'inbox',
      at: now + 50,
    })
  })

  it('defers while session is busy (exit 11) and exits cleanly (exit 2) on watch.gen rotation, harness switch, or HUD death', () => {
    // Value: protects=stale watchers exit cleanly after dw end / restart / Antigravity-to-Claude handoff and never steal prompts while a turn is running; fails_when=watcher claims during busy turn or keeps polling after gen/harness change; no_claim=dw watch-inbox shell loop
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    commitOffset(paths.inboxOffset, 0)
    fs.writeFileSync(paths.inbox, '{"text":"queued"}\n', 'utf8')
    // Act & Assert — busy turn defers (exit 11)
    writeBridgeState(paths, { busy: true, stopped: false, sessionId: 'conv-owner', at: now })
    expect(handleWatchClaim(paths, 'conv-owner', 'gen-1', rejectStdout, () => now).exitCode).toBe(11)

    // Act & Assert — mismatched state.sessionId defers (exit 11)
    writeBridgeState(paths, { busy: false, stopped: false, sessionId: 'conv-previous', at: now })
    expect(handleWatchClaim(paths, 'conv-owner', 'gen-1', rejectStdout, () => now).exitCode).toBe(11)

    // Act & Assert — rotated watch.gen (same-session restart) exits 2
    writeBridgeState(paths, { busy: false, stopped: false, sessionId: 'conv-owner', at: now })
    atomicWrite(paths.watchGen, 'gen-2\n')
    expect(handleWatchClaim(paths, 'conv-owner', 'gen-1', rejectStdout, () => now).exitCode).toBe(2)

    // Act & Assert — Antigravity-to-Claude handoff exits 2
    atomicWrite(paths.watchGen, 'gen-1\n')
    atomicWrite(paths.harness, 'claude\n')
    expect(handleWatchClaim(paths, 'conv-owner', 'gen-1', rejectStdout, () => now).exitCode).toBe(2)

    // Act & Assert — stale HUD heartbeat exits 2
    atomicWrite(paths.harness, 'antigravity\n')
    expect(handleWatchClaim(paths, 'conv-owner', 'gen-1', rejectStdout, () => now + 20_000).exitCode).toBe(2)

    // Inbox was never consumed by any rejected probe
    expect(readTrimmed(paths.inboxOffset)).toBe('0')
  })
})

describe('Subprocess fast-path (scripts/agy-hook) and kernel flock(2) mutual exclusion', () => {
  it('exits fast with empty stdout for non-owner, subagent, and owner-ID-in-lastUserInput without invoking Node', () => {
    // Value: protects=scripts/agy-hook never spawns Node or blocks unrelated sessions even when the owner ID appears inside lastUserInput; fails_when=fast-path leaks stdout on PreToolUse or false-matches lastUserInput; no_claim=wall-clock latency measurement
    // Arrange
    const now = Date.now()
    const { home, paths } = makeTempHome()
    activateOwner(paths, 'conv-owner-exact', 'gen-1', now)
    atomicWrite(paths.stop, 'on')
    const env = { ...process.env, DW_HOME: home }

    // Act — 3 payloads that must all bypass Node and emit empty stdout for PreToolUse
    const payloads = [
      { conversationId: 'conv-other', rootConversationId: 'conv-other', toolCall: { name: 'run_command' } },
      {
        conversationId: 'conv-sub',
        rootConversationId: 'conv-owner-exact',
        toolCall: { name: 'run_command' },
      },
      {
        conversationId: 'conv-other-2',
        rootConversationId: 'conv-other-2',
        lastUserInput: 'mentioning conv-owner-exact inside prompt text',
        toolCall: { name: 'run_command' },
      },
    ]

    for (const payload of payloads) {
      const stdout = execFileSync(AGY_HOOK, ['PreToolUse'], {
        input: JSON.stringify(payload),
        env,
        encoding: 'utf8',
      })
      // Assert
      expect(stdout).toBe('')
    }

    // Active owner with stop=on MUST hit Node and emit deny JSON
    const deniedStdout = execFileSync(AGY_HOOK, ['PreToolUse'], {
      input: JSON.stringify({
        conversationId: 'conv-owner-exact',
        rootConversationId: 'conv-owner-exact',
        toolCall: { name: 'run_command', args: { CommandLine: 'echo hi' } },
      }),
      env,
      encoding: 'utf8',
    })
    expect(JSON.parse(deniedStdout)).toMatchObject({ decision: 'deny' })
  })

  it('serializes concurrent processes via kernel flock(2) so a queued inbox prompt is delivered exactly once', async () => {
    // Value: protects=concurrent hook and watch-claim processes racing on bridge.lock never double-deliver an inbox line; fails_when=both processes claim the same prompt or F_SETFD drops the lock across exec; no_claim=cross-host NFS locking
    // Arrange
    const now = Date.now()
    const { home, paths } = makeTempHome()
    activateOwner(paths, 'conv-owner-lock', 'gen-lock', now)
    writeBridgeState(paths, { busy: false, stopped: false, sessionId: 'conv-owner-lock', at: now })
    commitOffset(paths.inboxOffset, 0)
    fs.writeFileSync(paths.inbox, '{"text":"exactly-once-message"}\n', 'utf8')

    // Hold bridge.lock in a background perl process for 250 ms ($|=1 flushes immediately while locked)
    const holder = spawn(
      'perl',
      [
        '-MFcntl=:flock',
        '-e',
        '$|=1; open(my $l, "+>>", $ARGV[0]) or exit 1; flock($l, LOCK_EX) or exit 1; print "LOCKED\\n"; select(undef,undef,undef,0.25);',
        paths.lock,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    const holderDone = new Promise<void>((resolve) => holder.once('close', () => resolve()))

    await new Promise<void>((resolve, reject) => {
      holder.stdout.once('data', () => resolve())
      holder.once('error', reject)
    })

    const runLockedClaim = (): Promise<{ code: number | null; stdout: string }> =>
      new Promise((resolve, reject) => {
        const child = spawn(
          'perl',
          [
            '-MFcntl=:flock,F_SETFD',
            '-e',
            'open(my $lock, "+>>", $ARGV[0]) or exit 1; flock($lock, LOCK_EX) or exit 1; fcntl($lock, F_SETFD, 0) or exit 1; shift @ARGV; exec @ARGV or exit 127;',
            paths.lock,
            process.execPath,
            BRIDGE_DIST,
            'watch-claim',
            '--owner',
            'conv-owner-lock',
            '--gen',
            'gen-lock',
          ],
          { env: { ...process.env, DW_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] },
        )
        let stdout = ''
        child.stdout.on('data', (chunk) => {
          stdout += String(chunk)
        })
        child.once('error', reject)
        child.once('close', (code) => resolve({ code, stdout }))
      })

    // Act — launch 2 racing watch-claim processes while the lock is held, then wait for all
    const [resultA, resultB] = await Promise.all([runLockedClaim(), runLockedClaim()])
    await holderDone

    // Assert — strictly one process delivers (exit 0) and the other sees empty queue (exit 11)
    const outcomes = [resultA, resultB].toSorted((a, b) => (a.code ?? 99) - (b.code ?? 99))
    expect(outcomes[0]).toEqual({ code: 0, stdout: 'exactly-once-message\n' })
    expect(outcomes[1]).toEqual({ code: 11, stdout: '' })
  })
})
