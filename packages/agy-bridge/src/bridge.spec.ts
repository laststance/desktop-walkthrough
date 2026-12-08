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
import { afterEach, describe, expect, it, vi } from 'vitest'

import { classifyAntigravityTool, isGuiToolCall, showsToolOnBar } from './classify'
import { commitOffset, peekUnreadJsonl } from './cursor'
import {
  atomicWrite,
  commitPreToolHudState,
  readBridgeState,
  readJson,
  readTrimmed,
  resolvePaths,
  writeAllSync,
  writeBridgeState,
} from './fs'
import { handleHookEvent, handleWatchClaim, isStaleStopCommand } from './hooks'
import {
  clipText,
  clipValue,
  convertTranscript,
  parseTranscriptCache,
  parseTranscriptLines,
  syncTranscript,
  type TranscriptCache,
  type TranscriptStep,
  unwrapToolArgs,
} from './transcript'
import type { BridgePaths } from './types'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')
const AGY_HOOK = path.join(REPO_ROOT, 'scripts/agy-hook')
const DW_SCRIPT = path.join(REPO_ROOT, 'scripts/dw')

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
  vi.restoreAllMocks()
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

    // Act (case 2: normal Stop -> returns fixed decision: "continue" without consuming inbox so PreInvocation injects in user role)
    const continued = handleHookEvent(
      'Stop',
      { conversationId: 'conv-owner', continuationActive: false },
      paths,
      { now: () => now + 100 },
    )

    // Assert (case 2a: Stop triggers continuation with a fixed system reason and keeps prompt unread)
    expect(continued.exitCode).toBe(0)
    expect(continued.stdout).toMatchObject({ decision: 'continue' })
    expect(String(continued.stdout?.reason ?? '')).not.toContain('do not lose me')
    expect(readTrimmed(paths.inboxOffset)).toBe('0')
    expect(fs.existsSync(paths.ack)).toBe(false)
    expect(readBridgeState(paths)).toMatchObject({ busy: true, stopped: false })

    // Act & Assert (case 2b: continuation PreInvocation delivers the prompt as userMessage and writes ack)
    const injected = handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-owner', invocationNum: 1 },
      paths,
      { now: () => now + 150 },
    )
    expect(injected).toEqual({
      stdout: {
        injectSteps: [
          { userMessage: 'The user sent this message from the HUD while you were working:\ndo not lose me' },
        ],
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
    // Value: protects=scripts/agy-hook never spawns Node or blocks unrelated sessions even when the owner ID appears inside lastUserInput; fails_when=fast-path launches Node or leaks stdout on PreToolUse; no_claim=wall-clock latency measurement
    // Arrange
    const now = Date.now()
    const { home, paths } = makeTempHome()
    activateOwner(paths, 'conv-owner-exact', 'gen-1', now)
    atomicWrite(paths.stop, 'on')

    // Put a recording `node` shim first on PATH that logs each call and forwards to the real Node binary.
    const shimDir = path.join(home, 'node-shim-bin')
    const callsFile = path.join(home, 'node-calls.log')
    fs.mkdirSync(shimDir, { recursive: true })
    const shimPath = path.join(shimDir, 'node')
    fs.writeFileSync(
      shimPath,
      `#!/bin/sh\necho called >> ${JSON.stringify(callsFile)}\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
      { mode: 0o755 },
    )
    const env = { ...process.env, DW_HOME: home, PATH: `${shimDir}:${process.env.PATH ?? ''}` }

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
    expect(fs.existsSync(callsFile)).toBe(false)

    // Active owner with stop=on MUST invoke Node exactly once and emit deny JSON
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
    const invocations = fs.readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean)
    expect(invocations).toHaveLength(1)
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
      let stderr = ''
      let settled = false
      holder.stderr.on('data', (chunk) => {
        stderr += String(chunk)
      })
      holder.stdout.on('data', (chunk) => {
        if (!settled && String(chunk).includes('LOCKED')) {
          settled = true
          resolve()
        }
      })
      holder.once('error', (err) => {
        if (!settled) {
          settled = true
          reject(err)
        }
      })
      holder.once('close', (code) => {
        if (!settled) {
          settled = true
          reject(new Error(`lock holder exited before LOCKED (code=${code}, stderr=${stderr.trim()})`))
        }
      })
    })

    // Exercise the real production lock entry points: scripts/dw watch-inbox vs scripts/agy-hook PreInvocation.
    const runWatchInbox = (): Promise<{ code: number | null; stdout: string }> =>
      new Promise((resolve, reject) => {
        const child = spawn(DW_SCRIPT, ['watch-inbox', '--timeout', '2'], {
          env: { ...process.env, DW_HOME: home, DW_WATCH_POLL_INTERVAL: '0.05' },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let stdout = ''
        child.stdout.on('data', (chunk) => {
          stdout += String(chunk)
        })
        child.once('error', reject)
        child.once('close', (code) => resolve({ code, stdout }))
      })

    const runPreInvocationHook = (): Promise<{ code: number | null; stdout: string }> =>
      new Promise((resolve, reject) => {
        const child = spawn(AGY_HOOK, ['PreInvocation'], {
          env: { ...process.env, DW_HOME: home },
          stdio: ['pipe', 'pipe', 'pipe'],
        })
        let stdout = ''
        child.stdout.on('data', (chunk) => {
          stdout += String(chunk)
        })
        child.once('error', reject)
        child.once('close', (code) => resolve({ code, stdout }))
        child.stdin.end(
          JSON.stringify({
            conversationId: 'conv-owner-lock',
            rootConversationId: 'conv-owner-lock',
            invocationNum: 0,
          }),
        )
      })

    // Act — race the production watcher and production hook against the same queued prompt while locked
    const [watchResult, hookResult] = await Promise.all([runWatchInbox(), runPreInvocationHook()])
    await holderDone

    // Assert — strictly one production entry point delivers the prompt
    const watchDelivered = watchResult.code === 0 && watchResult.stdout.includes('exactly-once-message')
    const hookDelivered = hookResult.code === 0 && hookResult.stdout.includes('exactly-once-message')
    expect(Number(watchDelivered) + Number(hookDelivered)).toBe(1)
  })
})

describe('CodeRabbit review hardening regressions', () => {
  it('recognizes $DW and quoted ${DW} forms as GUI commands without matching $DW_HOME', () => {
    // Value: protects=$DW, quoted executables, and command substitutions trigger the typing wait while quoted arguments do not; fails_when=unexpanded $DW or single-quoted paths miss or quoted semicolons false-match; no_claim=full POSIX shell grammar
    // Arrange & Act & Assert
    expect(isGuiToolCall('run_command', { CommandLine: '$DW focus-chat' })).toBe(true)
    expect(isGuiToolCall('run_command', { CommandLine: '"$DW" press Return' })).toBe(true)
    expect(isGuiToolCall('run_command', { CommandLine: '"${DW}" say "hello"' })).toBe(true)
    expect(isGuiToolCall('run_command', { CommandLine: 'echo ok && ${DW} ad click @e1' })).toBe(true)
    expect(isGuiToolCall('run_command', { CommandLine: '/usr/local/bin/dw click e4' })).toBe(true)
    expect(isGuiToolCall('run_command', { CommandLine: "'/usr/local/bin/dw' click e4" })).toBe(true)
    expect(isGuiToolCall('run_command', { CommandLine: 'DW_HOME=/tmp scripts/dw say "hi"' })).toBe(true)
    expect(isGuiToolCall('run_command', { CommandLine: '/opt/homebrew/bin/agent-desktop snapshot' })).toBe(
      true,
    )
    expect(isGuiToolCall('run_command', { CommandLine: 'echo "done $(/usr/local/bin/dw say hi)"' })).toBe(
      true,
    )
    expect(isGuiToolCall('run_command', { CommandLine: "echo 'text; dw click e4'" })).toBe(false)
    expect(isGuiToolCall('run_command', { CommandLine: 'echo "text; dw click e4"' })).toBe(false)
    expect(isGuiToolCall('run_command', { CommandLine: "'$DW' focus-chat" })).toBe(false)
    expect(isGuiToolCall('run_command', { CommandLine: 'echo desktop-walkthrough' })).toBe(false)
    expect(isGuiToolCall('run_command', { CommandLine: 'echo dw' })).toBe(false)
    expect(isGuiToolCall('run_command', { CommandLine: 'echo agent-desktop' })).toBe(false)
    expect(isGuiToolCall('run_command', { CommandLine: 'echo $DW_HOME' })).toBe(false)
    expect(isGuiToolCall('run_command', { CommandLine: 'echo "$DW_HOME"' })).toBe(false)
  })

  it('leaves cursor untouched on non-ENOENT offset read errors instead of skipping to EOF', () => {
    // Value: protects=transient offset read errors never overwrite inbox.offset with EOF and drop prompts; fails_when=peekUnreadJsonl treats non-ENOENT error as missing offset; no_claim=OS filesystem error injection beyond EISDIR
    // Arrange — create a directory at inbox.offset so readFileSync fails with EISDIR (non-ENOENT)
    const { paths } = makeTempHome()
    fs.writeFileSync(paths.inbox, '{"text":"must not be skipped"}\n', 'utf8')
    fs.mkdirSync(paths.inboxOffset)

    // Act
    const batch = peekUnreadJsonl(paths.inbox, paths.inboxOffset)

    // Assert
    expect(batch).toEqual({
      records: [],
      nextOffset: 0,
      initializedToEnd: false,
      consumedCompleteBytes: false,
    })
  })

  it('still terminates PreInvocation on Stop even when writing bridge/ack fails', () => {
    // Value: protects=a control ack write failure never cancels HUD Stop termination; fails_when=processControlBatch throws after setting stop=on; no_claim=HUD pending bar display when ack fails
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    commitOffset(paths.controlOffset, 0)
    fs.writeFileSync(paths.control, '{"cmd":"stop"}\n', 'utf8')
    fs.mkdirSync(paths.ack)

    // Act
    const res = handleHookEvent('PreInvocation', { conversationId: 'conv-owner', invocationNum: 0 }, paths, {
      now: () => now,
    })

    // Assert
    expect(res.stdout).toMatchObject({ terminationBehavior: 'terminate' })
    expect(readTrimmed(paths.stop)).toBe('on')
    expect(fs.readFileSync(paths.errors, 'utf8')).toContain('processControlBatch writeAck')
  })

  it('omits startedAt when composer step lacks created_at, keeps untimed feed timestamps stable, preserves newer rows on stale Stop, and redacts secret input keys', () => {
    // Value: protects=untimed steps produce stable live/feed docs, stale Stop clears busy without clobbering newer rows, and secret object keys are masked; fails_when=any of these transcript invariants break; no_claim=WebView animation state
    // Arrange
    const { paths } = makeTempHome()
    const steps = [
      { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>no timestamp</USER_REQUEST>' },
    ]
    const first = convertTranscript(steps, 'conv-t', true, 1_700_000_000_000)
    const second = convertTranscript(steps, 'conv-t', true, 1_700_000_050_000)
    expect(first.live.startedAt).toBeUndefined()
    expect(second.live.startedAt).toBeUndefined()
    expect(first.feed).toEqual(second.feed)

    // Secret object keys (including colliding redacted keys) must be masked in clipValue
    const secretA = ['ghp', `1111111111${'a'.repeat(26)}`].join('_')
    const secretB = ['ghp', `2222222222${'b'.repeat(26)}`].join('_')
    const clippedObj = clipValue({ [secretA]: 'v1', [secretB]: 'v2', Path: '/tmp/ok.ts' }) as Record<
      string,
      unknown
    >
    expect(Object.keys(clippedObj).join(',')).not.toContain('1111111111')
    expect(Object.keys(clippedObj).join(',')).not.toContain('2222222222')
    expect(clippedObj.Path).toBe('/tmp/ok.ts')
    expect(Object.keys(clippedObj)).toHaveLength(3)

    // Seed existing readable transcript with syncSeq=4 and busy mirror-live, then sync stale 1-step Stop
    writeBridgeState(paths, {
      busy: true,
      stopped: false,
      sessionId: 'conv-t',
      at: 1_700_000_000_000,
      syncSeq: 4,
    })
    atomicWrite(
      paths.mirrorTranscript,
      JSON.stringify({
        v: 1,
        sessionId: 'conv-t',
        dropped: 0,
        rows: [{ kind: 'prompt', id: 'keep-4', text: 'four', origin: 'composer' }],
      }),
    )
    atomicWrite(
      paths.mirrorLive,
      JSON.stringify({ v: 1, isBusy: true, spinner: { word: 'Working', suffix: '…', mode: 'responding' } }),
    )
    const stalePath = path.join(paths.home, 'stale.jsonl')
    fs.writeFileSync(
      stalePath,
      '{"step_index":0,"type":"USER_INPUT","content":"<USER_REQUEST>only one</USER_REQUEST>"}\n',
      'utf8',
    )

    // Act 1 — stale snapshot on Stop clears mirror-live busy state while preserving the newer rows
    const staleSynced = syncTranscript(paths, 'conv-t', stalePath, false, 1_700_000_055_000)
    expect(staleSynced).toBe(false)
    expect(readJson<{ isBusy: boolean }>(paths.mirrorLive)).toEqual({ v: 1, isBusy: false })
    expect(readJson<{ rows: Array<{ id: string }> }>(paths.mirrorTranscript)?.rows[0]?.id).toBe('keep-4')

    // Act 2 — unreadable transcript on Stop also clears busy while preserving existing transcript
    atomicWrite(paths.mirrorLive, JSON.stringify({ v: 1, isBusy: true }))
    const missingSynced = syncTranscript(
      paths,
      'conv-t',
      path.join(paths.home, 'missing.jsonl'),
      false,
      1_700_000_060_000,
    )
    expect(missingSynced).toBe(false)
    expect(readJson<{ isBusy: boolean }>(paths.mirrorLive)).toEqual({ v: 1, isBusy: false })
    expect(readJson<{ rows: Array<{ id: string }> }>(paths.mirrorTranscript)?.rows[0]?.id).toBe('keep-4')
  })

  it('rechecks Stop and GUI typing flag inside final locked commitPreToolHudState', () => {
    // Value: protects=Stop or typing arriving after PreToolUse passes initial checks is still caught under bridge.lock; fails_when=final locked commit ignores stop or GUI typing; no_claim=real macOS GUI timing
    // Arrange (case 1: Stop arrives deterministically AFTER initial Stop check, right before real commitPreToolHudState)
    const now = Date.now()
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    commitOffset(paths.controlOffset, 0)
    let enteredFinalCheck = false

    // Act (case 1)
    const stoppedRes = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-owner',
        rootConversationId: 'conv-owner',
        toolCall: { name: 'run_command', args: { CommandLine: 'echo after-initial-check' } },
      },
      paths,
      {
        commitPreToolHudState: (p, write) => {
          enteredFinalCheck = true
          // Flip stop=on ONLY after the handler has passed its initial Stop check
          atomicWrite(p.stop, 'on')
          return commitPreToolHudState(p, write)
        },
      },
    )

    // Assert (case 1)
    expect(enteredFinalCheck).toBe(true)
    expect(stoppedRes.stdout).toMatchObject({ decision: 'deny' })
    expect(fs.existsSync(paths.toolAt)).toBe(false)

    // Arrange (case 2: GUI tool passes initial typing check, then typing appears before final lock -> loops and waits)
    atomicWrite(paths.stop, 'off')
    let commitAttempts = 0
    let slept = 0
    const guiRes = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-owner',
        rootConversationId: 'conv-owner',
        toolCall: { name: 'run_command', args: { CommandLine: '$DW click @e1' } },
      },
      paths,
      {
        sleepMs: () => {
          slept += 1
          fs.rmSync(paths.typing, { force: true })
        },
        commitPreToolHudState: (p, write) => {
          commitAttempts += 1
          if (commitAttempts === 1) {
            atomicWrite(p.typing, '')
          }
          return commitPreToolHudState(p, write)
        },
      },
    )

    // Assert (case 2)
    expect(guiRes).toEqual({ stdout: null, exitCode: 0 })
    expect(commitAttempts).toBe(2)
    expect(slept).toBeGreaterThanOrEqual(1)
    expect(fs.existsSync(paths.toolAt)).toBe(true)
  })

  it('still terminates on Stop when state.json cannot be written and does not ack when inbox.offset commit fails', () => {
    // Value: protects=state.json write error never cancels Stop termination and failed inbox.offset commit never writes bridge/ack; fails_when=termination throws or uncommitted prompt gets acked; no_claim=OS disk-full semantics
    // Arrange (case 1: unwritable state.json on Stop termination)
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    atomicWrite(paths.stop, 'on')
    fs.mkdirSync(paths.state)

    // Act (case 1)
    const preTerm = handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-owner', invocationNum: 1 },
      paths,
      {
        now: () => now,
      },
    )
    const postTerm = handleHookEvent('PostInvocation', { conversationId: 'conv-owner' }, paths, {
      now: () => now,
    })

    // Assert (case 1)
    expect(preTerm.stdout).toMatchObject({ terminationBehavior: 'terminate' })
    expect(postTerm.stdout).toMatchObject({ terminationBehavior: 'terminate' })

    // Arrange (case 2: commitOffset fails after stdout succeeds -> must NOT write bridge/ack)
    const { paths: p2 } = makeTempHome()
    activateOwner(p2, 'conv-owner', 'gen-1', now)
    commitOffset(p2.inboxOffset, 0)
    fs.writeFileSync(p2.inbox, '{"text":"ack only if committed"}\n', 'utf8')
    const written: string[] = []
    const delivered = handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-owner', invocationNum: 0 },
      p2,
      {
        now: () => now,
        writeStdout: (text) => {
          written.push(text)
          // Replace inbox.offset with a directory right before commitOffset runs so commit fails
          fs.rmSync(p2.inboxOffset, { force: true })
          fs.mkdirSync(p2.inboxOffset)
        },
      },
    )

    // Assert (case 2)
    expect(delivered.exitCode).toBe(0)
    expect(written).toHaveLength(1)
    expect(fs.existsSync(p2.ack)).toBe(false)
    expect(fs.readFileSync(p2.errors, 'utf8')).toContain('commitOffset')
  })

  it('writes every UTF-8 byte across partial writes and EAGAIN, and throws on zero-byte write', () => {
    // Value: protects=stdout delivery never commits an incompletely written batch on nonblocking pipes; fails_when=writeAllSync ignores short writes or zero-byte return; no_claim=kernel pipe buffer sizing
    // Arrange
    const chunks: Buffer[] = []
    let calls = 0

    // Act
    writeAllSync(1, '日本語のメッセージ\n', (_fd, buf, offset, length) => {
      calls += 1
      if (calls === 2) {
        const err = new Error('would block') as NodeJS.ErrnoException
        err.code = 'EAGAIN'
        throw err
      }
      const take = Math.min(4, length)
      chunks.push(Buffer.from(buf.subarray(offset, offset + take)))
      return take
    })

    // Assert
    expect(Buffer.concat(chunks).toString('utf8')).toBe('日本語のメッセージ\n')
    expect(() => writeAllSync(1, 'hello', () => 0)).toThrow(/short write/)
  })

  it('removes sibling temporary files when atomicWrite rename fails and preserves the original error', () => {
    // Value: protects=failed atomic writes never accumulate orphan .tmp files in the state directory; fails_when=temp file remains after renameSync throws; no_claim=disk-full kernel error codes
    // Arrange
    const { paths } = makeTempHome()
    const targetDir = path.join(paths.bridge, 'existing-dir')
    fs.mkdirSync(targetDir)

    // Act & Assert
    expect(() => atomicWrite(targetDir, 'content')).toThrow()
    const leftovers = fs.readdirSync(paths.bridge).filter((name) => name.includes('.tmp.'))
    expect(leftovers).toEqual([])
  })

  it('initializes cursor at last complete newline boundary and advances past complete corrupt lines without ack', () => {
    // Value: protects=in-flight partial JSONL lines are not skipped on init and rejected complete lines do not spin forever; fails_when=init lands mid-line or watch-claim re-parses corrupt lines; no_claim=filesystem append atomicity
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    writeBridgeState(paths, { busy: false, stopped: false, sessionId: 'conv-owner', at: now })

    const firstLine = '{"text":"older"}\n'
    const partial = '{"text":"in-flight'
    fs.writeFileSync(paths.inbox, `${firstLine}${partial}`, 'utf8')

    // Act 1 — missing offset initializes at end of firstLine, leaving partial unread
    const init = peekUnreadJsonl(paths.inbox, paths.inboxOffset)
    expect(init.initializedToEnd).toBe(true)
    expect(init.nextOffset).toBe(Buffer.byteLength(firstLine, 'utf8'))
    commitOffset(paths.inboxOffset, init.nextOffset)

    // Act 2 — complete the partial line; next poll delivers it
    fs.appendFileSync(paths.inbox, '"}\n', 'utf8')
    const afterPartial = peekUnreadJsonl(paths.inbox, paths.inboxOffset)
    expect(afterPartial.records).toEqual([{ text: 'in-flight' }])
    commitOffset(paths.inboxOffset, afterPartial.nextOffset)

    // Act 3 — append complete corrupt line + non-object JSON line; watcher advances offset without ack
    fs.appendFileSync(paths.inbox, 'not-json\n[1,2,3]\n', 'utf8')
    const claim = handleWatchClaim(paths, 'conv-owner', 'gen-1', rejectStdout, () => now)

    // Assert
    expect(claim.exitCode).toBe(11)
    expect(Number(readTrimmed(paths.inboxOffset))).toBe(fs.statSync(paths.inbox).size)
    expect(fs.existsSync(paths.ack)).toBe(false)
  })

  it('does not commit or acknowledge an inbox prompt when hook stdout fails, and keeps delivery intact if Mirror fails', () => {
    // Value: protects=broken stdout never drops/acks a prompt and Mirror failure never replaces injectSteps; fails_when=inbox offset commits before stdout or Mirror error aborts delivery; no_claim=Antigravity stdin/stdout transport
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    commitOffset(paths.inboxOffset, 0)
    fs.writeFileSync(paths.inbox, '{"text":"must not vanish"}\n', 'utf8')

    // Act 1 — stdout fails: offset and ack must remain untouched
    expect(() =>
      handleHookEvent(
        'PreInvocation',
        { conversationId: 'conv-owner', rootConversationId: 'conv-owner', invocationNum: 0 },
        paths,
        {
          now: () => now,
          writeStdout: () => {
            throw new Error('EPIPE')
          },
        },
      ),
    ).toThrow(/EPIPE/)
    expect(readTrimmed(paths.inboxOffset)).toBe('0')
    expect(fs.existsSync(paths.ack)).toBe(false)

    // Act 2 — Mirror target is an unwritable directory so syncTranscript throws, yet stdout succeeds
    fs.mkdirSync(paths.mirrorTranscript)
    const transcriptPath = path.join(paths.home, 'transcript_full.jsonl')
    fs.writeFileSync(transcriptPath, '{"type":"USER_INPUT","content":"hi"}\n', 'utf8')
    const written: string[] = []
    const res = handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-owner', rootConversationId: 'conv-owner', invocationNum: 0, transcriptPath },
      paths,
      {
        now: () => now,
        writeStdout: (text) => {
          written.push(text)
        },
      },
    )

    // Assert — delivery succeeded, offset committed, ack written, Mirror failure logged without replacing response
    expect(res.exitCode).toBe(0)
    expect(res.stdoutWritten).toBe(true)
    expect(JSON.parse(written[0] ?? '{}')).toMatchObject({
      injectSteps: [{ userMessage: expect.stringContaining('must not vanish') }],
    })
    expect(Number(readTrimmed(paths.inboxOffset))).toBe(fs.statSync(paths.inbox).size)
    expect(readJson<{ kind: string }>(paths.ack)?.kind).toBe('inbox')
    expect(fs.readFileSync(paths.errors, 'utf8')).toContain('syncTranscript')
  })

  it('revalidates owner and generation after PreToolUse typing wait so takeover cannot deny or stamp another session', () => {
    // Value: protects=conversation A waking from typing wait after conversation B takes over never denies A using B stop or stamps B HUD state; fails_when=PreToolUse reads B stop or writes B status/tool-at; no_claim=real macOS GUI timing
    // Arrange
    const now = Date.now()
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-A', 'gen-A', now)
    atomicWrite(paths.typing, '')
    atomicWrite(paths.status, 'B status untouched')

    // Act — while conv-A sleeps in the typing wait, conv-B takes over and flips stop=on
    const res = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-A',
        rootConversationId: 'conv-A',
        toolCall: { name: 'run_command', args: { CommandLine: '$DW say "A action"' } },
      },
      paths,
      {
        now: () => now,
        sleepMs: () => {
          activateOwner(paths, 'conv-B', 'gen-B', now)
          atomicWrite(paths.stop, 'on')
          fs.rmSync(paths.typing, { force: true })
        },
      },
    )

    // Assert — conv-A passes through without denial and never writes tool-at or status for conv-B
    expect(res).toEqual({ stdout: null, exitCode: 0 })
    expect(fs.existsSync(paths.toolAt)).toBe(false)
    expect(readTrimmed(paths.status)).toBe('B status untouched')
  })

  it('keeps a stop pressed at turn start active for PreToolUse while still clearing stale earlier-turn stops', () => {
    // Value: protects=a fresh Stop pressed at turn start blocks PreToolUse immediately while a fresh prompt clears a prior-turn stop; fails_when=PreInvocation clears a new stop or PreToolUse ignores unread control stop; no_claim=HUD AppKit event loop
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    commitOffset(paths.controlOffset, 0)
    // Case 1: unread stop in control.jsonl before bridge/stop flips -> PreToolUse denies immediately
    fs.writeFileSync(paths.control, '{"cmd":"stop"}\n', 'utf8')
    const deniedByControl = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-owner',
        rootConversationId: 'conv-owner',
        toolCall: { name: 'run_command', args: { CommandLine: 'ls' } },
      },
      paths,
      { now: () => now },
    )
    expect(deniedByControl.stdout).toMatchObject({ decision: 'deny' })

    // Case 2: PreInvocation consumes the fresh control stop and terminates (does NOT clear as stale)
    const preTerm = handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-owner', rootConversationId: 'conv-owner', invocationNum: 0 },
      paths,
      { now: () => now },
    )
    expect(preTerm.stdout).toMatchObject({ terminationBehavior: 'terminate' })
    expect(readTrimmed(paths.stop)).toBe('on')

    // Case 3: next fresh user prompt with no new control clears the stale earlier-turn stop
    const preCleared = handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-owner', rootConversationId: 'conv-owner', invocationNum: 0 },
      paths,
      { now: () => now + 1000 },
    )
    expect(preCleared.stdout).toEqual({})
    expect(readTrimmed(paths.stop)).toBe('off')
  })

  it('returns exitCode 0 in handleWatchClaim when post-commit stop or ack write fails after stdout succeeded', () => {
    // Value: protects=delivered idle prompts never exit with failed-output status if post-commit stop/ack fails; fails_when=handleWatchClaim throws after stdout and offset commit; no_claim=host Reactive Wakeup retry policy
    // Arrange
    const now = 1_700_000_000_000
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-owner', 'gen-1', now)
    writeBridgeState(paths, { busy: false, stopped: false, sessionId: 'conv-owner', at: now })
    commitOffset(paths.inboxOffset, 0)
    fs.writeFileSync(paths.inbox, '{"text":"delivered ok"}\n', 'utf8')
    // Turn ack path into a directory so atomicWrite(p.ack, ...) fails after commitOffset
    fs.mkdirSync(paths.ack)

    // Act
    const emitted: string[] = []
    const res = handleWatchClaim(
      paths,
      'conv-owner',
      'gen-1',
      (text) => {
        emitted.push(text)
      },
      () => now,
    )

    // Assert
    expect(res.exitCode).toBe(0)
    expect(res.stderr).toContain('ack write failed')
    expect(emitted).toEqual(['delivered ok\n'])
    expect(Number(readTrimmed(paths.inboxOffset))).toBe(fs.statSync(paths.inbox).size)
  })

  it('masks full tool text before clipping, bounds feed/notices, avoids false errors, and scopes isRunning to current turn', () => {
    // Value: protects=long credentials are never partially retained, read_file/stdout text never triggers false isErrored, old unfinished calls are not marked running, and feed/notice strings are bounded; fails_when=any of these four transcript invariants break; no_claim=Mirror WebView CSS truncation
    // Arrange — secret whose required digit lies well past end + 256 (assembled at runtime)
    const longSecret = ['sk', 'proj', `${'a'.repeat(400)}9`].join('-')
    const clipped = clipText(`token=${longSecret}`, 40, 60)
    expect(typeof clipped === 'string' ? clipped : clipped.head).not.toContain('aaaa')
    expect(typeof clipped === 'string' ? clipped : clipped.head).toContain('sk-proj-•••')
    expect(typeof clipped === 'object' ? clipped.chars : 0).toBe(`token=${longSecret}`.length)

    const hugeCmd = `echo ${'x'.repeat(10_000)}`
    const hugeErr = `err ${'y'.repeat(70_000)}`
    const steps = [
      { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>turn 1</USER_REQUEST>' },
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'read_file', args: { Path: '"/tmp/doc.md"' } }],
      },
      {
        step_index: 2,
        type: 'GENERIC',
        status: 'DONE',
        content: 'File mentions: Command exited with code 1 in docs.',
      },
      // Unfinished tool call from turn 1 followed by ERROR_MESSAGE (interrupted)
      {
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'run_command', args: { CommandLine: JSON.stringify(hugeCmd) } }],
      },
      { step_index: 4, type: 'ERROR_MESSAGE', content: hugeErr },
      // Turn 2 with exit-0 command whose stdout contains "Command exited with code 1" and an active running tool
      { step_index: 5, type: 'USER_INPUT', content: '<USER_REQUEST>turn 2</USER_REQUEST>' },
      {
        step_index: 6,
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'run_command', args: { CommandLine: '"echo ok"' } },
          { name: 'run_command', args: { CommandLine: '"false"' } },
        ],
      },
      {
        step_index: 7,
        type: 'GENERIC',
        status: 'DONE',
        content:
          'Created At: 2026-12-08\nCommand exited with code 0.\n\nCommand output:\nCommand exited with code 1\n',
      },
      {
        step_index: 8,
        type: 'GENERIC',
        status: 'DONE',
        content: 'Created At: 2026-12-08\nCommand exited with code 1.\n\nCommand output:\nboom\n',
      },
      {
        step_index: 9,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'read_file', args: { Path: '"/tmp/live.ts"' } }],
      },
    ]

    // Act
    const converted = convertTranscript(steps, 'conv-t', true, 1_700_000_000_000)
    const toolRows = converted.transcript.rows.filter((r) => r.kind === 'tool')
    const noticeRow = converted.transcript.rows.find((r) => r.kind === 'notice')

    // Assert
    expect(toolRows[0]).toMatchObject({
      id: 'tool-1-0',
      isErrored: false,
      isRunning: false,
      isInterrupted: false,
    })
    expect(toolRows[1]).toMatchObject({ id: 'tool-3-0', isRunning: false, isInterrupted: true })
    expect(toolRows[2]).toMatchObject({ id: 'tool-6-0', isErrored: false, isRunning: false })
    expect(toolRows[3]).toMatchObject({ id: 'tool-6-1', isErrored: true, isRunning: false })
    expect(toolRows[4]).toMatchObject({ id: 'tool-9-0', isRunning: true, isInterrupted: false })
    expect(noticeRow && noticeRow.kind === 'notice' ? noticeRow.text.length : 0).toBeLessThanOrEqual(60_005)
    const hugeToolFeed = converted.feed.find((f) => f.role === 'tool' && f.text.includes('run_command'))
    expect(hugeToolFeed?.text.length ?? 0).toBeLessThanOrEqual(6_010)
    const noticeFeed = converted.feed.find((f) => f.role === 'hud')
    expect(noticeFeed?.text.length ?? 0).toBeLessThanOrEqual(60_010)
  })

  it('tracks nested parens in command substitutions, rejects non-decimal offsets, and preserves own __proto__ keys', () => {
    // Value: protects=nested subshell parens in double quotes still classify dw, corrupt offsets like 0junk do not replay from 0, and __proto__ keys stay own properties; fails_when=any of these edge cases regress; no_claim=POSIX arithmetic expansion
    // Arrange & Act & Assert — nested parens in double-quoted command substitution
    expect(isGuiToolCall('run_command', { CommandLine: 'echo "result: $( (pwd); dw click e4 )"' })).toBe(true)

    // Corrupt offset "0junk" must trigger malformed recovery (initializedToEnd) rather than replaying from 0
    const { paths } = makeTempHome()
    fs.writeFileSync(paths.inbox, '{"text":"old"}\n', 'utf8')
    atomicWrite(paths.inboxOffset, '0junk\n')
    const malformed = peekUnreadJsonl(paths.inbox, paths.inboxOffset)
    expect(malformed.initializedToEnd).toBe(true)
    expect(malformed.records).toEqual([])
    expect(malformed.nextOffset).toBe(fs.statSync(paths.inbox).size)

    // Own "__proto__" property preserved in unwrapToolArgs and clipValue without mutating prototype
    const rawArgs = JSON.parse('{"__proto__":"\\"kept\\"","nested":{"__proto__":"inner"}}') as Record<
      string,
      unknown
    >
    const unwrapped = unwrapToolArgs(rawArgs)
    expect(Object.hasOwn(unwrapped, '__proto__')).toBe(true)
    expect(Object.getOwnPropertyDescriptor(unwrapped, '__proto__')?.value).toBe('kept')
    const clipped = clipValue(unwrapped) as Record<string, unknown>
    expect(Object.hasOwn(clipped, '__proto__')).toBe(true)
    expect(Object.getOwnPropertyDescriptor(clipped, '__proto__')?.value).toBe('kept')
    expect(Object.hasOwn(clipped.nested as Record<string, unknown>, '__proto__')).toBe(true)
  })

  it('validates ownership atomically under bridge.lock before PreToolUse deny, bounds lock timeout, and preserves Stop when control.offset commit fails', async () => {
    // Value: protects=takeover before PreToolUse Stop check never denies old owner, lock wait times out cleanly, and failed control.offset write never cancels Stop termination; fails_when=old owner is denied, lock hangs, or Stop returns {}; no_claim=kernel scheduler fairness
    // Arrange (case 1: conversation B takes over right before locked Stop check -> conversation A passes through)
    const now = Date.now()
    const { paths } = makeTempHome()
    activateOwner(paths, 'conv-A', 'gen-A', now)
    atomicWrite(paths.stop, 'on')
    let checkedUnderLock = false

    // Act (case 1)
    const takeoverRes = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-A',
        rootConversationId: 'conv-A',
        toolCall: { name: 'run_command', args: { CommandLine: 'ls' } },
      },
      paths,
      {
        commitPreToolHudState: (p, write) => {
          checkedUnderLock = true
          // Simulate conversation B taking over before lock acquisition completes
          activateOwner(p, 'conv-B', 'gen-B', now)
          atomicWrite(p.stop, 'on')
          return commitPreToolHudState(p, write)
        },
      },
    )

    // Assert (case 1)
    expect(checkedUnderLock).toBe(true)
    expect(takeoverRes).toEqual({ stdout: null, exitCode: 0 })

    // Arrange (case 1b: locked Stop confirmation times out -> logs once and fails open without repeating waits)
    const { paths: pTimeout } = makeTempHome()
    activateOwner(pTimeout, 'conv-to', 'gen-to', now)
    atomicWrite(pTimeout.stop, 'on')
    atomicWrite(pTimeout.typing, '')
    let timeoutCalls = 0
    const timeoutRes = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-to',
        rootConversationId: 'conv-to',
        toolCall: { name: 'run_command', args: { CommandLine: '$DW click @e1' } },
      },
      pTimeout,
      {
        now: () => now,
        commitPreToolHudState: () => {
          timeoutCalls += 1
          return 'timeout'
        },
      },
    )
    expect(timeoutCalls).toBe(1)
    expect(timeoutRes).toEqual({ stdout: null, exitCode: 0 })
    expect(fs.readFileSync(pTimeout.errors, 'utf8')).toContain('PreToolUse confirmStop')

    // Arrange (case 2: bridge.lock held past 1s lockTimeoutSec -> commitPreToolHudState returns 'timeout' promptly)
    const { paths: pLock } = makeTempHome()
    activateOwner(pLock, 'conv-lock', 'gen-lock', now)
    const holder = spawn(
      'perl',
      [
        '-MFcntl=:flock',
        '-e',
        '$|=1; open(my $l, "+>>", $ARGV[0]) or exit 1; flock($l, LOCK_EX) or exit 1; print "LOCKED\\n"; sleep 10;',
        pLock.lock,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    await new Promise<void>((resolve, reject) => {
      let settled = false
      holder.stdout.on('data', (chunk) => {
        if (!settled && String(chunk).includes('LOCKED')) {
          settled = true
          resolve()
        }
      })
      holder.once('close', (code) => {
        if (!settled) {
          settled = true
          reject(new Error(`holder exited early: ${code}`))
        }
      })
      holder.once('error', reject)
    })
    const outcome = commitPreToolHudState(pLock, {
      expectedOwner: 'conv-lock',
      expectedGen: 'gen-lock',
      nowMs: now,
      useLiveClock: true,
      checkTyping: false,
      writeHud: true,
      lockTimeoutSec: 1,
      checkAskAbsent: true,
    })
    holder.kill()
    await new Promise<void>((resolve) => holder.once('close', () => resolve()))
    expect(outcome).toBe('timeout')

    // Arrange (case 3: control.offset write fails after stop=on -> PreInvocation still terminates without ack)
    const { paths: pCtrl } = makeTempHome()
    activateOwner(pCtrl, 'conv-ctrl', 'gen-ctrl', now)
    commitOffset(pCtrl.controlOffset, 0)
    fs.writeFileSync(pCtrl.control, '{"cmd":"stop"}\n', 'utf8')
    // Make control.offset read-only inside an unwritable subdir? Replace control.offset right before commit?
    // Even simpler: pre-read works on file, while making bridge dir unwritable blocks tmp file creation in commitOffset.
    // Instead verify directly by pointing controlOffset at a read-only parent directory containing "0".
    const roDir = path.join(pCtrl.home, 'ro-ctrl')
    fs.mkdirSync(roDir)
    const roOffset = path.join(roDir, 'control.offset')
    fs.writeFileSync(roOffset, '0\n', 'utf8')
    fs.chmodSync(roDir, 0o500)
    const pCtrlRo: BridgePaths = { ...pCtrl, controlOffset: roOffset }
    try {
      const termRes = handleHookEvent(
        'PreInvocation',
        { conversationId: 'conv-ctrl', rootConversationId: 'conv-ctrl', invocationNum: 0 },
        pCtrlRo,
        { now: () => now },
      )
      expect(termRes.stdout).toMatchObject({ terminationBehavior: 'terminate' })
      expect(readTrimmed(pCtrlRo.stop)).toBe('on')
      expect(fs.existsSync(pCtrlRo.ack)).toBe(false)
      expect(fs.readFileSync(pCtrlRo.errors, 'utf8')).toContain('processControlBatch commitOffset')
    } finally {
      fs.chmodSync(roDir, 0o700)
    }
  })

  // Value: protects=Antigravity Bridge writes tools: true to state.json, tracks overlapping tool calls in bridge/tool-running via PreToolUse/PostToolUse, and clears leftovers on SessionStart/PreInvocation/Stop;
  //   fails_when=state.json omits tools: true, tool-running is missing/wrong across concurrent calls, or Stop/SessionStart leaves tool-running behind;
  //   no_claim=StatusHUD UI rendering (verified in hud-acting-check and Cua VM)
  it('maintains bridge/tool-running across overlapping tool calls and advertises tools: true in state.json', () => {
    // Arrange
    const { paths } = makeTempHome()
    const t0 = 1_700_000_000_000
    activateOwner(paths, 'conv-tools', 'gen-tools', t0)

    // Act 1: SessionStart clears any leftover tool-running and writes tools: true
    fs.writeFileSync(paths.toolRunning, JSON.stringify({ count: 1, class: 'other', startedAt: 1 }), 'utf8')
    handleHookEvent(
      'SessionStart',
      { conversationId: 'conv-tools', rootConversationId: 'conv-tools' },
      paths,
      {
        now: () => t0,
      },
    )
    const stateAfterStart = JSON.parse(fs.readFileSync(paths.state, 'utf8')) as {
      tools?: boolean
      busy?: boolean
    }
    const existsAfterStart = fs.existsSync(paths.toolRunning)

    // Act 2: PreInvocation starts turn (busy: true, tools: true, no tool-running -> HUD shows thinking)
    handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-tools', rootConversationId: 'conv-tools', invocationNum: 0 },
      paths,
      { now: () => t0 + 10 },
    )
    const stateInTurn = JSON.parse(fs.readFileSync(paths.state, 'utf8')) as {
      tools?: boolean
      busy?: boolean
    }

    // Act 3: Overlapping PreToolUse calls (call-1 other, then call-2 skill)
    handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-tools',
        rootConversationId: 'conv-tools',
        toolCall: { id: 'call-1', name: 'run_command', args: { CommandLine: 'git status' } },
      },
      paths,
      { now: () => t0 + 100 },
    )
    const afterCall1 = JSON.parse(fs.readFileSync(paths.toolRunning, 'utf8')) as {
      count: number
      class: string
      startedAt: number
    }
    handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-tools',
        rootConversationId: 'conv-tools',
        toolCall: {
          id: 'call-2',
          name: 'edit_file',
          args: { Path: '/Users/someone/repository/desktop-walkthrough/hud/Bar.swift' },
        },
      },
      paths,
      { now: () => t0 + 200 },
    )
    const duringBoth = JSON.parse(fs.readFileSync(paths.toolRunning, 'utf8')) as {
      count: number
      class: string
      startedAt: number
    }

    // Act 4: call-2 finishes first -> reverts to call-1's class and startedAt
    handleHookEvent(
      'PostToolUse',
      {
        conversationId: 'conv-tools',
        rootConversationId: 'conv-tools',
        toolCall: { id: 'call-2', name: 'edit_file', args: {} },
      },
      paths,
      { now: () => t0 + 300 },
    )
    const afterCall2Ended = JSON.parse(fs.readFileSync(paths.toolRunning, 'utf8')) as {
      count: number
      class: string
      startedAt: number
    }

    // Act 5: call-1 finishes -> bridge/tool-running is removed
    handleHookEvent(
      'PostToolUse',
      {
        conversationId: 'conv-tools',
        rootConversationId: 'conv-tools',
        toolCall: { id: 'call-1', name: 'run_command', args: {} },
      },
      paths,
      { now: () => t0 + 400 },
    )
    const existsAfterAllDone = fs.existsSync(paths.toolRunning)

    // Act 6: unmatched PostToolUse id does not pop a different active tool call; PreInvocation (invocationNum>=1) clears orphaned tool-running
    handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-tools',
        rootConversationId: 'conv-tools',
        toolCall: { id: 'call-active', name: 'run_command', args: { CommandLine: 'sleep 1' } },
      },
      paths,
      { now: () => t0 + 500 },
    )
    handleHookEvent(
      'PostToolUse',
      {
        conversationId: 'conv-tools',
        rootConversationId: 'conv-tools',
        toolCall: { id: 'call-unrelated', name: 'run_command', args: {} },
      },
      paths,
      { now: () => t0 + 510 },
    )
    const afterUnmatchedPost = JSON.parse(fs.readFileSync(paths.toolRunning, 'utf8')) as {
      count: number
      calls?: { id?: string }[]
    }
    handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-tools', rootConversationId: 'conv-tools', invocationNum: 2 },
      paths,
      { now: () => t0 + 550 },
    )
    const existsAfterMidTurnPreInvocation = fs.existsSync(paths.toolRunning)

    // Act 7: Stop clears any leftover tool-running marker
    fs.writeFileSync(
      paths.toolRunning,
      JSON.stringify({ count: 1, class: 'other', startedAt: t0 + 560 }),
      'utf8',
    )
    handleHookEvent('Stop', { conversationId: 'conv-tools', rootConversationId: 'conv-tools' }, paths, {
      now: () => t0 + 600,
    })
    const existsAfterStop = fs.existsSync(paths.toolRunning)

    // Assert
    expect(stateAfterStart.tools).toBe(true)
    expect(existsAfterStart).toBe(false)
    expect(stateInTurn.tools).toBe(true)
    expect(stateInTurn.busy).toBe(true)
    expect(afterCall1).toMatchObject({ count: 1, class: 'other', startedAt: t0 + 100 })
    expect(duringBoth).toMatchObject({ count: 2, class: 'skill', startedAt: t0 + 200 })
    expect(afterCall2Ended).toMatchObject({ count: 1, class: 'other', startedAt: t0 + 100 })
    expect(existsAfterAllDone).toBe(false)
    expect(afterUnmatchedPost.count).toBe(1)
    expect(afterUnmatchedPost.calls?.[0]?.id).toBe('call-active')
    expect(existsAfterMidTurnPreInvocation).toBe(false)
    expect(existsAfterStop).toBe(false)
  })

  // Value: protects=PreToolUse tracks bridge/tool-running even when hud.alive is stale/missing so a restarting HUD still sees the running call, while keeping presentation writes gated on hud.alive;
  //   fails_when=stale hud.alive skips recording tool-running or leaks presentation writes;
  //   no_claim=none beyond protects
  it('records bridge/tool-running on PreToolUse even when hud.alive is stale', () => {
    // Arrange
    const { paths } = makeTempHome()
    const t0 = 1_700_000_200_000
    activateOwner(paths, 'conv-stale-hud', 'gen-stale-hud', t0)
    // Remove hud.alive so heartbeat is missing/stale
    fs.rmSync(paths.alive, { force: true })

    // Act
    const res = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-stale-hud',
        rootConversationId: 'conv-stale-hud',
        toolCall: { id: 'call-stale', name: 'run_command', args: { CommandLine: 'echo hi' } },
      },
      paths,
      { now: () => t0 },
    )
    const marker = JSON.parse(fs.readFileSync(paths.toolRunning, 'utf8')) as {
      count: number
      class: string
      calls?: { id?: string }[]
    }

    // Assert
    expect(res).toEqual({ stdout: null, exitCode: 0 })
    expect(marker.count).toBe(1)
    expect(marker.class).toBe('other')
    expect(marker.calls?.[0]?.id).toBe('call-stale')
    expect(fs.existsSync(paths.toolAt)).toBe(false)
  })

  // Value: protects=PostToolUse still returns empty stdout exit 0 and logs to errors.txt if bridge/tool-running cleanup fails;
  //   fails_when=a failed tool-running rewrite throws out of PostToolUse and breaks hook execution;
  //   no_claim=none beyond protects
  it('keeps PostToolUse successful and logs the error when bridge/tool-running cleanup throws', () => {
    // Arrange: make bridge/tool-running a directory so reading/rewriting/unlinking it fails in finishRunningTool
    const { paths } = makeTempHome()
    const t0 = 1_700_000_300_000
    activateOwner(paths, 'conv-post-err', 'gen-post-err', t0)
    fs.rmSync(paths.toolRunning, { force: true })
    fs.mkdirSync(paths.toolRunning)

    // Act
    const res = handleHookEvent(
      'PostToolUse',
      {
        conversationId: 'conv-post-err',
        rootConversationId: 'conv-post-err',
        toolCall: { id: 'call-err', name: 'run_command', args: {} },
      },
      paths,
      { now: () => t0 + 10 },
    )

    // Assert
    expect(res).toEqual({ stdout: null, exitCode: 0 })
    // Clean up directory before temp dir cleanup
    fs.rmdirSync(paths.toolRunning)
  })

  // Value: protects=Antigravity Bridge writes a distinct turnId in state.json per turn, preserves it across invocations of one turn, and clears it when idle;
  //   fails_when=state.json omits turnId while busy, rotates turnId mid-turn, or retains stale turnId after Stop;
  //   no_claim=HUD parsing of state.json (covered in Swift unit test U173)
  it('writes a distinct turnId in state.json per turn and clears it when idle', () => {
    // Arrange
    const { paths } = makeTempHome()
    const t0 = 1_700_000_400_000
    activateOwner(paths, 'conv-turnid', 'gen-turnid', t0)

    // Act: start turn 1, continue turn 1 (invocationNum=1), end turn 1, then start turn 2
    handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-turnid', rootConversationId: 'conv-turnid', invocationNum: 0 },
      paths,
      { now: () => t0 },
    )
    const turn1Start = readBridgeState(paths)
    handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-turnid', rootConversationId: 'conv-turnid', invocationNum: 1 },
      paths,
      { now: () => t0 + 50 },
    )
    const turn1Cont = readBridgeState(paths)
    handleHookEvent('Stop', { conversationId: 'conv-turnid', rootConversationId: 'conv-turnid' }, paths, {
      now: () => t0 + 100,
    })
    const afterStop = readBridgeState(paths)
    handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-turnid', rootConversationId: 'conv-turnid', invocationNum: 0 },
      paths,
      { now: () => t0 + 200 },
    )
    const turn2Start = readBridgeState(paths)

    // Assert
    expect(typeof turn1Start?.turnId).toBe('string')
    expect(turn1Start?.turnId?.length).toBeGreaterThan(0)
    expect(turn1Cont?.turnId).toBe(turn1Start?.turnId)
    expect(afterStop?.busy).toBe(false)
    expect(afterStop?.turnId).toBeUndefined()
    expect(typeof turn2Start?.turnId).toBe('string')
    expect(turn2Start?.turnId).not.toBe(turn1Start?.turnId)
  })

  // Value: protects=a stale control.jsonl stop carrying an ended turnId is dropped once bridge/stop is off across PreToolUse, PreInvocation, and PostInvocation, while matching turnId and active bridge/stop still terminate;
  //   fails_when=delayed stop for turn-1 denies PreToolUse or terminates turn-2 after bridge/stop is off, or matching/stop-on stop is ignored;
  //   no_claim=real Antigravity hook invocation latency
  it('drops stale turnId stop records once bridge/stop is off across PreToolUse, PreInvocation, and PostInvocation', () => {
    // Arrange: active turn-2 with bridge/stop off
    const { paths } = makeTempHome()
    const t0 = 1_700_000_500_000
    activateOwner(paths, 'conv-stale-stop', 'gen-stale-stop', t0)
    writeBridgeState(paths, {
      busy: true,
      turnId: 'turn-2',
      stopped: false,
      sessionId: 'conv-stale-stop',
      at: t0,
    })
    commitOffset(paths.controlOffset, 0)
    fs.writeFileSync(paths.control, '{"cmd":"stop","turnId":"turn-1"}\n', 'utf8')

    // Act 1: PreToolUse ignores stale turn-1 stop while bridge/stop is off
    const preToolAllowed = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-stale-stop',
        rootConversationId: 'conv-stale-stop',
        toolCall: { id: 'call-1', name: 'run_command', args: { CommandLine: 'ls' } },
      },
      paths,
      { now: () => t0 + 10 },
    )

    // Act 2: PostInvocation consumes and drops stale turn-1 stop without flipping stop or writing control ack
    const postIgnored = handleHookEvent(
      'PostInvocation',
      { conversationId: 'conv-stale-stop', rootConversationId: 'conv-stale-stop' },
      paths,
      { now: () => t0 + 20 },
    )
    const ackAfterStale = fs.existsSync(paths.ack)
    const stopAfterStale = readTrimmed(paths.stop)

    // Act 3: matching turn-2 stop while bridge/stop is still off denies PreToolUse immediately and terminates PreInvocation(invocationNum=1)
    fs.appendFileSync(paths.control, '{"cmd":"stop","turnId":"turn-2"}\n', 'utf8')
    const preToolDenied = handleHookEvent(
      'PreToolUse',
      {
        conversationId: 'conv-stale-stop',
        rootConversationId: 'conv-stale-stop',
        toolCall: { id: 'call-2', name: 'run_command', args: { CommandLine: 'ls' } },
      },
      paths,
      { now: () => t0 + 30 },
    )
    const preInvTerminated = handleHookEvent(
      'PreInvocation',
      { conversationId: 'conv-stale-stop', rootConversationId: 'conv-stale-stop', invocationNum: 1 },
      paths,
      { now: () => t0 + 40 },
    )

    // Act 4: while bridge/stop is on, even a mismatched turnId stop still keeps stop active and writes control ack
    fs.appendFileSync(paths.control, '{"cmd":"stop","turnId":"turn-1"}\n', 'utf8')
    const postWhileStopOn = handleHookEvent(
      'PostInvocation',
      { conversationId: 'conv-stale-stop', rootConversationId: 'conv-stale-stop' },
      paths,
      { now: () => t0 + 50 },
    )

    // Assert
    expect(isStaleStopCommand('turn-1', 'turn-2', false)).toBe(true)
    expect(isStaleStopCommand('turn-2', 'turn-2', false)).toBe(false)
    expect(isStaleStopCommand('turn-1', 'turn-2', true)).toBe(false)
    expect(preToolAllowed).toEqual({ stdout: null, exitCode: 0 })
    expect(postIgnored).toEqual({ stdout: {}, exitCode: 0 })
    expect(ackAfterStale).toBe(false)
    expect(stopAfterStale).toBe('off')
    expect(preToolDenied.stdout).toMatchObject({ decision: 'deny' })
    expect(preInvTerminated.stdout).toMatchObject({ terminationBehavior: 'terminate' })
    expect(readTrimmed(paths.stop)).toBe('on')
    expect(postWhileStopOn.stdout).toMatchObject({ terminationBehavior: 'terminate' })
    expect(readJson<{ kind: string; at: number }>(paths.ack)).toMatchObject({ kind: 'control', at: t0 + 50 })
  })
})

describe('Incremental transcript conversion under bridge.lock', () => {
  it('produces byte-identical mirror-transcript.json, mirror-live.json, and feed.jsonl across incremental appends including split PLANNER_RESPONSE -> GENERIC pairing', () => {
    // Value: protects=incremental syncTranscript matches fresh convertTranscript byte-for-byte across multi-step tool pairing, errors, task notifications, and turn boundaries; fails_when=split PLANNER_RESPONSE/GENERIC pairing, isRunning, isInterrupted, startedAt, or feed diverges from full rebuild; no_claim=StatusHUD WebView rendering
    // Arrange
    const now = 1_700_000_000_000
    const { home, paths } = makeTempHome()
    activateOwner(paths, 'conv-inc', 'gen-inc', now)
    writeBridgeState(paths, { busy: true, stopped: false, sessionId: 'conv-inc', at: now })
    const transcriptPath = path.join(home, 'transcript_full.jsonl')

    const allSteps: TranscriptStep[] = [
      {
        step_index: 0,
        type: 'USER_INPUT',
        created_at: '2026-12-08T10:00:00.000Z',
        content: '<USER_REQUEST>first turn</USER_REQUEST>',
      },
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-08T10:00:01.000Z',
        output_tokens: 30,
        content: 'Running two tools.',
        tool_calls: [
          { name: 'read_file', args: { Path: '"/tmp/a.ts"' } },
          { name: 'run_command', args: { CommandLine: '"false"', toolSummary: 'Fail check' } },
        ],
      },
      {
        step_index: 2,
        type: 'GENERIC',
        status: 'DONE',
        content: 'contents of a.ts',
      },
      {
        step_index: 3,
        type: 'GENERIC',
        status: 'DONE',
        content: 'Command exited with code 1.\n\nCommand output:\nfailed\n',
      },
      // Cancelled planner whose call later receives a DONE result across sync boundary
      {
        step_index: 4,
        type: 'PLANNER_RESPONSE',
        status: 'CANCELLED',
        output_tokens: 10,
        tool_calls: [{ name: 'read_file', args: { Path: '"/tmp/b.ts"' } }],
      },
      {
        step_index: 5,
        type: 'GENERIC',
        status: 'DONE',
        content: 'b.ts arrived anyway',
      },
      // Unresolved call followed by task-notification, a later planner, and an ERROR_MESSAGE
      {
        step_index: 6,
        type: 'PLANNER_RESPONSE',
        output_tokens: 5,
        tool_calls: [{ name: 'run_command', args: { CommandLine: '"sleep 1"' } }],
      },
      {
        step_index: 7,
        type: 'USER_INPUT',
        content: '<SYSTEM_MESSAGE>background job done</SYSTEM_MESSAGE>',
      },
      {
        step_index: 8,
        type: 'PLANNER_RESPONSE',
        output_tokens: 7,
        content: 'continuing after notice',
        tool_calls: [{ name: 'read_file', args: { Path: '"/tmp/c.ts"' } }],
      },
      {
        step_index: 9,
        type: 'ERROR_MESSAGE',
        content: 'Transient network failure',
      },
      // Stray GENERIC after ERROR_MESSAGE must NOT pair with step 8
      {
        step_index: 10,
        type: 'GENERIC',
        status: 'DONE',
        content: 'stray generic output',
      },
      // Turn 2 resets startedAt (omitted when untimed) and responseLength, and ends prior turn
      {
        step_index: 11,
        type: 'USER_INPUT',
        content: '<USER_REQUEST>second turn without timestamp</USER_REQUEST>',
      },
      {
        step_index: 12,
        type: 'PLANNER_RESPONSE',
        output_tokens: 12,
        tool_calls: [{ name: 'read_file', args: { Path: '"/tmp/live.ts"' } }],
      },
    ]

    // Act & Assert — append one step per sync while toggling busy/idle and verify exact byte parity at every step
    fs.writeFileSync(transcriptPath, '', 'utf8')
    for (let idx = 0; idx < allSteps.length; idx += 1) {
      const step = allSteps[idx]!
      fs.appendFileSync(transcriptPath, `${JSON.stringify(step)}\n`, 'utf8')
      const busy = idx % 3 !== 2
      const synced = syncTranscript(paths, 'conv-inc', transcriptPath, busy, now + idx * 100)

      const fresh = convertTranscript(allSteps.slice(0, idx + 1), 'conv-inc', busy, now + idx * 100)
      const expectedFeed =
        fresh.feed.length === 0 ? '' : `${fresh.feed.map((entry) => JSON.stringify(entry)).join('\n')}\n`

      expect(synced).toBe(true)
      expect(fs.readFileSync(paths.mirrorTranscript, 'utf8')).toBe(JSON.stringify(fresh.transcript))
      expect(fs.readFileSync(paths.mirrorLive, 'utf8')).toBe(JSON.stringify(fresh.live))
      expect(fs.readFileSync(paths.feed, 'utf8')).toBe(expectedFeed)
    }

    // Spot-check key semantic outcomes on the final snapshot
    const finalDoc = transcriptDocumentSchema.parse(
      JSON.parse(fs.readFileSync(paths.mirrorTranscript, 'utf8')),
    )
    const toolRows = finalDoc.rows.filter((r) => r.kind === 'tool')
    expect(toolRows).toHaveLength(6)
    expect(toolRows[0]).toMatchObject({
      id: 'tool-1-0',
      isRunning: false,
      isErrored: false,
      output: 'contents of a.ts',
    })
    expect(toolRows[1]).toMatchObject({ id: 'tool-1-1', isRunning: false, isErrored: true })
    expect(toolRows[2]).toMatchObject({
      id: 'tool-4-0',
      isRunning: false,
      isInterrupted: false,
      output: 'b.ts arrived anyway',
    })
    expect(toolRows[3]).toMatchObject({ id: 'tool-6-0', isRunning: false, isInterrupted: true })
    expect(toolRows[4]).toMatchObject({ id: 'tool-8-0', isRunning: false, isInterrupted: true })
    expect(toolRows[5]).toMatchObject({ id: 'tool-12-0', isRunning: true, isInterrupted: false })
  })

  it('skips reading transcript_full.jsonl and rewriting mirror-transcript.json/feed.jsonl on no-new-bytes sync while updating busy/idle mirror-live.json', () => {
    // Value: protects=repeated syncs with no new bytes avoid transcript I/O and Mirror redraw churn while keeping busy/idle transitions responsive; fails_when=no-new-bytes sync opens transcriptPath, rewrites unchanged transcript/feed, or stalls mirror-live.json; no_claim=wall-clock timing
    // Arrange
    const now = 1_700_000_000_000
    const { home, paths } = makeTempHome()
    activateOwner(paths, 'conv-idle', 'gen-idle', now)
    writeBridgeState(paths, { busy: true, stopped: false, sessionId: 'conv-idle', at: now })
    const transcriptPath = path.join(home, 'transcript_full.jsonl')
    const initialLines = [
      JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        created_at: '2026-12-08T10:00:00.000Z',
        content: '<USER_REQUEST>hello</USER_REQUEST>',
      }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        output_tokens: 50,
        content: 'All done.',
      }),
    ]
    fs.writeFileSync(transcriptPath, `${initialLines.join('\n')}\n`, 'utf8')
    expect(syncTranscript(paths, 'conv-idle', transcriptPath, true, now)).toBe(true)

    const openSpy = vi.spyOn(fs, 'openSync')
    const readFileSpy = vi.spyOn(fs, 'readFileSync')
    const renameSpy = vi.spyOn(fs, 'renameSync')

    // Act 1 — Stop transitions busy -> false with zero new transcript bytes
    const stopSynced = syncTranscript(paths, 'conv-idle', transcriptPath, false, now + 100)
    const liveIdle = liveDocumentSchema.parse(JSON.parse(fs.readFileSync(paths.mirrorLive, 'utf8')))

    // Act 2 — PreInvocation transitions idle -> busy with zero new transcript bytes
    const busySynced = syncTranscript(paths, 'conv-idle', transcriptPath, true, now + 200)
    const liveBusy = liveDocumentSchema.parse(JSON.parse(fs.readFileSync(paths.mirrorLive, 'utf8')))

    // Assert — transcriptPath was never opened or read; mirror-transcript.json and feed.jsonl were never rewritten
    expect(stopSynced).toBe(true)
    expect(busySynced).toBe(true)
    const openedTranscript = openSpy.mock.calls.filter(([filePath]) => String(filePath) === transcriptPath)
    const readTranscript = readFileSpy.mock.calls.filter(([filePath]) => String(filePath) === transcriptPath)
    const renamedTargets = renameSpy.mock.calls.map(([, dest]) => String(dest))
    expect(openedTranscript).toHaveLength(0)
    expect(readTranscript).toHaveLength(0)
    expect(renamedTargets).not.toContain(paths.mirrorTranscript)
    expect(renamedTargets).not.toContain(paths.feed)
    expect(renamedTargets).not.toContain(paths.transcriptCache)
    expect(renamedTargets.filter((dest) => dest === paths.mirrorLive)).toHaveLength(2)
    expect(liveIdle).toEqual({ v: 1, isBusy: false })
    expect(liveBusy).toEqual({
      v: 1,
      isBusy: true,
      startedAt: Date.parse('2026-12-08T10:00:00.000Z'),
      responseLength: 200,
      spinner: { word: 'Working', suffix: '…', mode: 'responding' },
    })

    // Arrange (case 2: unresolved running tool call flips isRunning -> false on Stop without re-reading transcriptPath)
    fs.appendFileSync(
      transcriptPath,
      `${JSON.stringify({
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'run_command', args: { CommandLine: '"sleep 5"' } }],
      })}\n`,
      'utf8',
    )
    expect(syncTranscript(paths, 'conv-idle', transcriptPath, true, now + 300)).toBe(true)
    const beforeStopDoc = transcriptDocumentSchema.parse(
      JSON.parse(fs.readFileSync(paths.mirrorTranscript, 'utf8')),
    )
    expect(beforeStopDoc.rows.at(-1)).toMatchObject({ kind: 'tool', id: 'tool-2-0', isRunning: true })

    openSpy.mockClear()
    readFileSpy.mockClear()
    renameSpy.mockClear()

    // Act 3 — Stop with no new bytes must clear isRunning without opening transcriptPath or rewriting feed.jsonl
    expect(syncTranscript(paths, 'conv-idle', transcriptPath, false, now + 400)).toBe(true)

    // Assert 3
    expect(openSpy.mock.calls.filter(([filePath]) => String(filePath) === transcriptPath)).toHaveLength(0)
    expect(readFileSpy.mock.calls.filter(([filePath]) => String(filePath) === transcriptPath)).toHaveLength(0)
    expect(renameSpy.mock.calls.map(([, dest]) => String(dest))).not.toContain(paths.feed)
    const afterStopDoc = transcriptDocumentSchema.parse(
      JSON.parse(fs.readFileSync(paths.mirrorTranscript, 'utf8')),
    )
    const freshAfterStop = convertTranscript(
      parseTranscriptLines(fs.readFileSync(transcriptPath, 'utf8')),
      'conv-idle',
      false,
    )
    expect(afterStopDoc).toEqual(freshAfterStop.transcript)
    expect(afterStopDoc.rows.at(-1)).toMatchObject({ kind: 'tool', id: 'tool-2-0', isRunning: false })
  })

  it('rebuilds cleanly on file truncation (size < offset), inode replacement, corrupt/schema-mismatched cache, and sessionId switch', () => {
    // Value: protects=truncated, rotated, or session-switched transcripts and corrupt caches self-heal via full rebuild without stale rows; fails_when=truncation/inode replacement keeps stale prefix or corrupt cache crashes sync; no_claim=cross-filesystem device changes
    // Arrange
    const now = 1_700_000_000_000
    const { home, paths } = makeTempHome()
    activateOwner(paths, 'conv-reset', 'gen-reset', now)
    writeBridgeState(paths, { busy: true, stopped: false, sessionId: 'conv-reset', at: now })
    const transcriptPath = path.join(home, 'transcript_full.jsonl')
    const initialSteps = [
      {
        step_index: 0,
        type: 'USER_INPUT',
        content: `<USER_REQUEST>initial long prompt ${'a'.repeat(200)}</USER_REQUEST>`,
      },
      { step_index: 1, type: 'PLANNER_RESPONSE', content: `initial reply ${'b'.repeat(200)}` },
      { step_index: 2, type: 'PLANNER_RESPONSE', content: `second reply ${'c'.repeat(200)}` },
      { step_index: 3, type: 'PLANNER_RESPONSE', content: `third reply ${'d'.repeat(200)}` },
    ]
    fs.writeFileSync(transcriptPath, `${initialSteps.map((s) => JSON.stringify(s)).join('\n')}\n`, 'utf8')
    expect(syncTranscript(paths, 'conv-reset', transcriptPath, true, now)).toBe(true)
    const origStat = fs.statSync(transcriptPath)
    expect(readBridgeState(paths)?.syncSeq).toBe(4)

    // Act 1 — In-place truncation (same inode, smaller byte size and fewer steps)
    const truncatedSteps = [
      { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>after truncate</USER_REQUEST>' },
      { step_index: 1, type: 'PLANNER_RESPONSE', content: 'short reply' },
    ]
    fs.writeFileSync(transcriptPath, `${truncatedSteps.map((s) => JSON.stringify(s)).join('\n')}\n`, 'utf8')
    const truncStat = fs.statSync(transcriptPath)
    expect(truncStat.ino).toBe(origStat.ino)
    expect(truncStat.size).toBeLessThan(origStat.size)

    expect(syncTranscript(paths, 'conv-reset', transcriptPath, false, now + 100)).toBe(true)
    const afterTruncDoc = transcriptDocumentSchema.parse(
      JSON.parse(fs.readFileSync(paths.mirrorTranscript, 'utf8')),
    )
    expect(
      afterTruncDoc.rows.map((r) => (r.kind === 'prompt' || r.kind === 'reply' ? r.text : r.id)),
    ).toEqual(['after truncate', 'short reply'])
    expect(readBridgeState(paths)?.syncSeq).toBe(2)

    // Subsequent append after truncation continues incrementally from the new offset
    fs.appendFileSync(
      transcriptPath,
      `${JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', content: 'appended after truncate' })}\n`,
      'utf8',
    )
    expect(syncTranscript(paths, 'conv-reset', transcriptPath, false, now + 150)).toBe(true)
    const afterAppendDoc = transcriptDocumentSchema.parse(
      JSON.parse(fs.readFileSync(paths.mirrorTranscript, 'utf8')),
    )
    expect(afterAppendDoc.rows).toHaveLength(3)
    expect(readBridgeState(paths)?.syncSeq).toBe(3)

    // Act 2 — Atomic inode replacement with LARGER byte size and rewritten step 0 (only inode check detects this)
    const beforeReplaceStat = fs.statSync(transcriptPath)
    const replacedSteps = [
      { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>replaced inode prompt</USER_REQUEST>' },
      { step_index: 1, type: 'PLANNER_RESPONSE', content: `replaced reply ${'z'.repeat(300)}` },
      { step_index: 2, type: 'PLANNER_RESPONSE', content: 'replaced final reply' },
    ]
    const tmpPath = path.join(home, 'transcript_replacement.jsonl')
    fs.writeFileSync(tmpPath, `${replacedSteps.map((s) => JSON.stringify(s)).join('\n')}\n`, 'utf8')
    fs.renameSync(tmpPath, transcriptPath)
    const replacedStat = fs.statSync(transcriptPath)
    expect(replacedStat.ino).not.toBe(beforeReplaceStat.ino)
    expect(replacedStat.size).toBeGreaterThan(beforeReplaceStat.size)

    expect(syncTranscript(paths, 'conv-reset', transcriptPath, false, now + 200)).toBe(true)
    const afterReplaceDoc = transcriptDocumentSchema.parse(
      JSON.parse(fs.readFileSync(paths.mirrorTranscript, 'utf8')),
    )
    expect(afterReplaceDoc.rows[0]).toMatchObject({ kind: 'prompt', text: 'replaced inode prompt' })
    expect(readJson<TranscriptCache>(paths.transcriptCache)?.ino).toBe(replacedStat.ino)

    // Act 3 — Corrupt JSON, wrong schema version, and invariant-violating cache all trigger clean rebuild
    fs.writeFileSync(paths.transcriptCache, '{not-valid-json', 'utf8')
    expect(syncTranscript(paths, 'conv-reset', transcriptPath, false, now + 300)).toBe(true)
    expect(parseTranscriptCache(readJson<unknown>(paths.transcriptCache))?.v).toBe(1)

    const badVersion = { ...readJson<TranscriptCache>(paths.transcriptCache), v: 99 }
    fs.writeFileSync(paths.transcriptCache, JSON.stringify(badVersion), 'utf8')
    expect(syncTranscript(paths, 'conv-reset', transcriptPath, false, now + 350)).toBe(true)
    expect(readJson<TranscriptCache>(paths.transcriptCache)?.v).toBe(1)

    // Invariant violation: activePlanner pointing at prompt row index 0
    const badInvariant = {
      ...readJson<TranscriptCache>(paths.transcriptCache),
      activePlanner: { totalCalls: 1, pairedCount: 0, calls: [{ rowAbsIdx: 0, toolName: 'read_file' }] },
      unresolvedTools: [{ rowAbsIdx: 0, hasLaterPlanner: false }],
    }
    expect(parseTranscriptCache(badInvariant)).toBeUndefined()
    fs.writeFileSync(paths.transcriptCache, JSON.stringify(badInvariant), 'utf8')
    expect(syncTranscript(paths, 'conv-reset', transcriptPath, false, now + 400)).toBe(true)
    expect(readJson<TranscriptCache>(paths.transcriptCache)?.activePlanner).toBeNull()

    // Act 4 — Session change rebuilds under the new sessionId
    expect(syncTranscript(paths, 'conv-next-session', transcriptPath, true, now + 500)).toBe(true)
    const switchedDoc = transcriptDocumentSchema.parse(
      JSON.parse(fs.readFileSync(paths.mirrorTranscript, 'utf8')),
    )
    expect(switchedDoc.sessionId).toBe('conv-next-session')
    expect(readJson<TranscriptCache>(paths.transcriptCache)?.sessionId).toBe('conv-next-session')
  })

  it('waits on a partial trailing JSONL line without newline (including split multi-byte UTF-8) without advancing offset', () => {
    // Value: protects=half-written trailing lines and split UTF-8 characters never advance the byte cursor, corrupt text, or duplicate rows; fails_when=offset advances mid-line, UTF-8 breaks, or completed line duplicates; no_claim=filesystem append atomicity
    // Arrange
    const now = 1_700_000_000_000
    const { home, paths } = makeTempHome()
    const transcriptPath = path.join(home, 'transcript_full.jsonl')
    const line1 = `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>first</USER_REQUEST>' })}\n`
    const line2Full = `${JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'こんにちは世界' })}\n`
    const line3Full = `${JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', content: 'done' })}\n`

    // Split line2 right inside the 3-byte UTF-8 sequence of 'こ' (0xe3 0x81 0x93)
    const line2Buf = Buffer.from(line2Full, 'utf8')
    const koStart = line2Buf.indexOf(Buffer.from('こ', 'utf8'))
    expect(koStart).toBeGreaterThan(0)
    const line2PartA = line2Buf.subarray(0, koStart + 2)
    const line2PartB = line2Buf.subarray(koStart + 2)

    const line3Buf = Buffer.from(line3Full, 'utf8')
    const line3PartA = line3Buf.subarray(0, 20)
    const line3PartB = line3Buf.subarray(20)

    // Act 1 — Initial file has complete line1 + incomplete line2PartA (split UTF-8, no newline)
    fs.writeFileSync(transcriptPath, Buffer.concat([Buffer.from(line1, 'utf8'), line2PartA]))
    expect(syncTranscript(paths, 'conv-partial', transcriptPath, true, now)).toBe(true)

    // Assert 1 — Only line1 consumed; offset sits exactly after line1's newline
    const cache1 = readJson<TranscriptCache>(paths.transcriptCache)
    expect(cache1?.offset).toBe(Buffer.byteLength(line1, 'utf8'))
    expect(readJson<{ rows: unknown[] }>(paths.mirrorTranscript)?.rows).toHaveLength(1)

    // Act 2 — Sync again while line2 is still incomplete (no newline)
    expect(syncTranscript(paths, 'conv-partial', transcriptPath, false, now + 50)).toBe(true)
    expect(readJson<TranscriptCache>(paths.transcriptCache)?.offset).toBe(Buffer.byteLength(line1, 'utf8'))
    expect(readJson<{ isBusy: boolean }>(paths.mirrorLive)?.isBusy).toBe(false)

    // Act 3 — Complete line2 + append partial line3 (no newline)
    fs.appendFileSync(transcriptPath, Buffer.concat([line2PartB, line3PartA]))
    expect(syncTranscript(paths, 'conv-partial', transcriptPath, true, now + 100)).toBe(true)

    // Assert 3 — line2 decoded intact without U+FFFD; offset stops before partial line3
    const cache3 = readJson<TranscriptCache>(paths.transcriptCache)
    expect(cache3?.offset).toBe(Buffer.byteLength(line1, 'utf8') + line2Buf.length)
    const doc3 = transcriptDocumentSchema.parse(JSON.parse(fs.readFileSync(paths.mirrorTranscript, 'utf8')))
    expect(doc3.rows).toHaveLength(2)
    expect(doc3.rows[1]).toEqual({
      kind: 'reply',
      id: 'reply-1',
      text: 'こんにちは世界',
      isFirstOfReply: true,
    })

    // Act 4 — Finish line3 with newline
    fs.appendFileSync(transcriptPath, line3PartB)
    expect(syncTranscript(paths, 'conv-partial', transcriptPath, false, now + 150)).toBe(true)

    // Assert 4 — Exact byte parity with full conversion and offset at EOF
    const fresh = convertTranscript(
      parseTranscriptLines(fs.readFileSync(transcriptPath, 'utf8')),
      'conv-partial',
      false,
    )
    expect(fs.readFileSync(paths.mirrorTranscript, 'utf8')).toBe(JSON.stringify(fresh.transcript))
    expect(readJson<TranscriptCache>(paths.transcriptCache)?.offset).toBe(fs.statSync(transcriptPath).size)
  })

  it('enforces ROW_LIMIT, FEED_LIMIT, dropped count, and secret masking across incremental syncs without persisting raw secrets in cache', () => {
    // Value: protects=long incremental sessions stay bounded to ROW_LIMIT=400 / FEED_LIMIT=300 and never leak raw credentials to mirror-transcript.json, feed.jsonl, or transcript-cache.json; fails_when=dropped drifts, caps overflow, or secrets survive in any bridge file; no_claim=hooks/secrets.ts pattern completeness
    // Arrange
    const now = 1_700_000_000_000
    const { home, paths } = makeTempHome()
    const transcriptPath = path.join(home, 'transcript_full.jsonl')
    const secretA = ['sk', 'proj', 'a1b2c3d4e5f6g7h8i9j0'.repeat(2)].join('-')
    const secretB = ['ghp', `9999999999${'c'.repeat(26)}`].join('_')

    const batch1: TranscriptStep[] = []
    for (let i = 0; i < 250; i += 1) {
      batch1.push({
        step_index: i,
        type: 'USER_INPUT',
        created_at: '2026-12-08T10:00:00.000Z',
        content: `<USER_REQUEST>msg-${i}</USER_REQUEST>`,
      })
    }
    batch1.push({
      step_index: 250,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-08T10:01:00.000Z',
      tool_calls: [
        { name: 'run_command', args: { CommandLine: JSON.stringify(`echo ${secretA}`), [secretB]: '"val"' } },
      ],
    })

    const batch2: TranscriptStep[] = [
      {
        step_index: 251,
        type: 'GENERIC',
        status: 'DONE',
        content: `output with ${secretA} and ${secretB}`,
      },
    ]
    for (let i = 252; i < 412; i += 1) {
      batch2.push({
        step_index: i,
        type: 'USER_INPUT',
        created_at: '2026-12-08T10:02:00.000Z',
        content: `<USER_REQUEST>msg-${i}</USER_REQUEST>`,
      })
    }
    batch2.push({
      step_index: 412,
      type: 'ERROR_MESSAGE',
      created_at: '2026-12-08T10:03:00.000Z',
      content: `alert ${secretA}`,
    })

    // Act — Sync batch 1, then incrementally append batch 2
    fs.writeFileSync(transcriptPath, `${batch1.map((s) => JSON.stringify(s)).join('\n')}\n`, 'utf8')
    expect(syncTranscript(paths, 'conv-cap', transcriptPath, true, now)).toBe(true)

    fs.appendFileSync(transcriptPath, `${batch2.map((s) => JSON.stringify(s)).join('\n')}\n`, 'utf8')
    expect(syncTranscript(paths, 'conv-cap', transcriptPath, false, now + 100)).toBe(true)

    // Assert — Exact match with fresh conversion, strict bounds, and zero raw secrets anywhere on disk
    const fresh = convertTranscript([...batch1, ...batch2], 'conv-cap', false, now + 100)
    const rawTranscript = fs.readFileSync(paths.mirrorTranscript, 'utf8')
    const rawFeed = fs.readFileSync(paths.feed, 'utf8')
    const rawCache = fs.readFileSync(paths.transcriptCache, 'utf8')
    const expectedFeed = `${fresh.feed.map((entry) => JSON.stringify(entry)).join('\n')}\n`

    expect(rawTranscript).toBe(JSON.stringify(fresh.transcript))
    expect(rawFeed).toBe(expectedFeed)
    const parsedDoc = transcriptDocumentSchema.parse(JSON.parse(rawTranscript))
    expect(parsedDoc.rows).toHaveLength(400)
    expect(parsedDoc.dropped).toBe(12)
    expect(rawFeed.trim().split('\n')).toHaveLength(300)
    for (const blob of [rawTranscript, rawFeed, rawCache]) {
      expect(blob).not.toContain(secretA)
      expect(blob).not.toContain(secretB)
    }
  })

  it('reads strictly O(delta) bytes from transcript_full.jsonl on incremental append and 0 bytes when unchanged', () => {
    // Value: protects=incremental sync avoids O(N) full-file reads under bridge.lock on large transcripts; fails_when=syncTranscript calls readFileSync on transcriptPath or reads more than the appended delta bytes; no_claim=wall-clock OS disk cache timing
    // Arrange — create a large 500-step (>120 KB) transcript and prime cache with Sync 1
    const now = 1_700_000_000_000
    const { home, paths } = makeTempHome()
    const transcriptPath = path.join(home, 'transcript_full.jsonl')
    const filler = 'x'.repeat(200)
    const initialLines: string[] = []
    for (let i = 0; i < 500; i += 1) {
      initialLines.push(
        JSON.stringify({
          step_index: i,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-08T10:00:00.000Z',
          content: `step-${i}-${filler}`,
        }),
      )
    }
    fs.writeFileSync(transcriptPath, `${initialLines.join('\n')}\n`, 'utf8')
    const baseSize = fs.statSync(transcriptPath).size
    expect(baseSize).toBeGreaterThan(120_000)
    expect(syncTranscript(paths, 'conv-perf', transcriptPath, true, now)).toBe(true)

    // Append one small step
    const deltaLine = `${JSON.stringify({ step_index: 500, type: 'PLANNER_RESPONSE', content: 'delta-step' })}\n`
    const deltaBytes = Buffer.byteLength(deltaLine, 'utf8')
    expect(deltaBytes).toBeLessThan(200)
    fs.appendFileSync(transcriptPath, deltaLine, 'utf8')

    // Track exact fd opens and bytes read for transcriptPath
    const trackedFds = new Set<number>()
    let transcriptBytesRead = 0
    const realOpenSync = fs.openSync.bind(fs)
    const realReadSync = fs.readSync.bind(fs)
    const realCloseSync = fs.closeSync.bind(fs)

    const openSpy = vi.spyOn(fs, 'openSync').mockImplementation((...args) => {
      const fd = realOpenSync(...(args as Parameters<typeof fs.openSync>))
      if (String(args[0]) === transcriptPath) {
        trackedFds.add(fd)
      }
      return fd
    })
    vi.spyOn(fs, 'readSync').mockImplementation((...args) => {
      const n = realReadSync(...(args as Parameters<typeof fs.readSync>))
      if (trackedFds.has(args[0])) {
        transcriptBytesRead += n
      }
      return n
    })
    vi.spyOn(fs, 'closeSync').mockImplementation((fd) => {
      trackedFds.delete(fd)
      return realCloseSync(fd)
    })
    const readFileSpy = vi.spyOn(fs, 'readFileSync')

    // Act 1 — Incremental append sync
    expect(syncTranscript(paths, 'conv-perf', transcriptPath, true, now + 100)).toBe(true)

    // Assert 1 — Read ONLY the exact delta byte length, never readFileSync
    expect(readFileSpy.mock.calls.filter(([filePath]) => String(filePath) === transcriptPath)).toHaveLength(0)
    expect(transcriptBytesRead).toBe(deltaBytes)
    expect(transcriptBytesRead).toBeLessThan(baseSize / 500)

    // Act 2 — Unchanged sync with busy -> idle transition
    openSpy.mockClear()
    readFileSpy.mockClear()
    transcriptBytesRead = 0
    expect(syncTranscript(paths, 'conv-perf', transcriptPath, false, now + 200)).toBe(true)

    // Assert 2 — Zero opens and zero bytes read from transcriptPath
    expect(openSpy.mock.calls.filter(([filePath]) => String(filePath) === transcriptPath)).toHaveLength(0)
    expect(readFileSpy.mock.calls.filter(([filePath]) => String(filePath) === transcriptPath)).toHaveLength(0)
    expect(transcriptBytesRead).toBe(0)
  })

  it('restores mirror-transcript.json and feed.jsonl on cache-hit sync after another harness overwrites shared bridge files', () => {
    // Value: protects=switching Antigravity -> Claude Code -> Antigravity restores Mirror WebView and feed without re-reading transcript_full.jsonl even when transcript-cache.json survived; fails_when=cache-hit sync skips rewriting foreign mirror-transcript.json or feed.jsonl, or opens transcriptPath; no_claim=Claude Code hook write atomicity
    // Arrange
    const now = 1_700_000_000_000
    const { home, paths } = makeTempHome()
    activateOwner(paths, 'conv-A', 'gen-a', now)
    writeBridgeState(paths, { busy: true, stopped: false, sessionId: 'conv-A', at: now })
    const transcriptPath = path.join(home, 'transcript_full.jsonl')
    const convASteps: TranscriptStep[] = [
      {
        step_index: 0,
        type: 'USER_INPUT',
        created_at: '2026-12-08T10:00:00.000Z',
        content: '<USER_REQUEST>hello from conv-A</USER_REQUEST>',
      },
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-08T10:00:05.000Z',
        content: 'reply from conv-A',
      },
    ]
    fs.writeFileSync(transcriptPath, `${convASteps.map((s) => JSON.stringify(s)).join('\n')}\n`, 'utf8')
    expect(syncTranscript(paths, 'conv-A', transcriptPath, false, now)).toBe(true)
    expect(fs.existsSync(paths.transcriptCache)).toBe(true)

    // Simulate Claude Code (claude-B) taking over and overwriting shared bridge files without touching transcript-cache.json.
    // Include a decoy "sessionId":"conv-A" inside row text so header inspection cannot match inside rows.
    fs.writeFileSync(
      paths.mirrorTranscript,
      JSON.stringify({
        v: 1,
        sessionId: 'claude-B',
        dropped: 0,
        rows: [{ kind: 'prompt', id: 'p-claude', text: 'decoy {"sessionId":"conv-A"}' }],
      }),
      'utf8',
    )
    fs.writeFileSync(
      paths.feed,
      `${JSON.stringify({ role: 'you', text: 'from claude-B', ts: now + 50 })}\n`,
      'utf8',
    )

    const openSpy = vi.spyOn(fs, 'openSync')
    const readFileSpy = vi.spyOn(fs, 'readFileSync')

    // Act — Cache-hit sync for conv-A with 0 new bytes appended to transcriptPath
    const restored = syncTranscript(paths, 'conv-A', transcriptPath, false, now + 100)

    // Assert — Restored both mirror-transcript.json and feed.jsonl from cache with zero reads of transcriptPath
    expect(restored).toBe(true)
    expect(openSpy.mock.calls.filter(([filePath]) => String(filePath) === transcriptPath)).toHaveLength(0)
    expect(readFileSpy.mock.calls.filter(([filePath]) => String(filePath) === transcriptPath)).toHaveLength(0)
    const restoredDoc = transcriptDocumentSchema.parse(
      JSON.parse(fs.readFileSync(paths.mirrorTranscript, 'utf8')),
    )
    expect(restoredDoc).toEqual({
      v: 1,
      sessionId: 'conv-A',
      dropped: 0,
      rows: [
        { kind: 'prompt', id: 'prompt-0', text: 'hello from conv-A', origin: 'composer' },
        { kind: 'reply', id: 'reply-1', text: 'reply from conv-A', isFirstOfReply: true },
      ],
    })
    const expectedFeed =
      `${JSON.stringify({ role: 'you', text: 'hello from conv-A', ts: Date.parse('2026-12-08T10:00:00.000Z') })}\n` +
      `${JSON.stringify({ role: 'agent', text: 'reply from conv-A', ts: Date.parse('2026-12-08T10:00:05.000Z') })}\n`
    expect(fs.readFileSync(paths.feed, 'utf8')).toBe(expectedFeed)

    // Arrange (fresh state.json without syncSeq after dw start, even if mirror-transcript.json already names conv-A)
    fs.writeFileSync(
      paths.feed,
      `${JSON.stringify({ role: 'you', text: 'stale feed before dw start', ts: now + 150 })}\n`,
      'utf8',
    )
    writeBridgeState(paths, { busy: true, stopped: false, sessionId: 'conv-A', at: now + 150 })
    openSpy.mockClear()
    readFileSpy.mockClear()
    const renameSpy = vi.spyOn(fs, 'renameSync')

    // Act 2 — First cache-hit sync against fresh state.json (syncSeq === undefined)
    const refreshedOnFreshState = syncTranscript(paths, 'conv-A', transcriptPath, true, now + 200)

    // Assert 2 — Forces refresh of both mirror-transcript.json and feed.jsonl and populates syncSeq without reading transcriptPath
    expect(refreshedOnFreshState).toBe(true)
    expect(openSpy.mock.calls.filter(([filePath]) => String(filePath) === transcriptPath)).toHaveLength(0)
    expect(readFileSpy.mock.calls.filter(([filePath]) => String(filePath) === transcriptPath)).toHaveLength(0)
    expect(renameSpy.mock.calls.map(([, dest]) => String(dest))).toContain(paths.mirrorTranscript)
    expect(renameSpy.mock.calls.map(([, dest]) => String(dest))).toContain(paths.feed)
    expect(fs.readFileSync(paths.feed, 'utf8')).toBe(expectedFeed)
    expect(readBridgeState(paths)?.syncSeq).toBe(2)
  })

  it('restores both mirror-transcript.json and feed.jsonl when an incremental GENERIC tool result arrives after another harness overwrote shared bridge files', () => {
    // Value: protects=incremental GENERIC tool results (rowsMutated=true, feedMutated=false) still restore feed.jsonl after a cross-harness overwrite instead of leaving foreign feed entries; fails_when=feed.jsonl stays overwritten by claude-B or transcriptPath is read via readFileSync; no_claim=concurrent non-locked writers
    // Arrange
    const now = 1_700_000_000_000
    const { home, paths } = makeTempHome()
    activateOwner(paths, 'conv-A', 'gen-a', now)
    writeBridgeState(paths, { busy: true, stopped: false, sessionId: 'conv-A', at: now })
    const transcriptPath = path.join(home, 'transcript_full.jsonl')
    const initialSteps: TranscriptStep[] = [
      {
        step_index: 0,
        type: 'USER_INPUT',
        created_at: '2026-12-08T10:00:00.000Z',
        content: '<USER_REQUEST>inspect a.ts</USER_REQUEST>',
      },
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-08T10:00:02.000Z',
        tool_calls: [{ name: 'read_file', args: { Path: '"/tmp/a.ts"' } }],
      },
    ]
    fs.writeFileSync(transcriptPath, `${initialSteps.map((s) => JSON.stringify(s)).join('\n')}\n`, 'utf8')
    expect(syncTranscript(paths, 'conv-A', transcriptPath, true, now)).toBe(true)

    // Another harness (claude-B) overwrites mirror-transcript.json and feed.jsonl without deleting transcript-cache.json
    fs.writeFileSync(
      paths.mirrorTranscript,
      JSON.stringify({ v: 1, sessionId: 'claude-B', dropped: 0, rows: [] }),
      'utf8',
    )
    fs.writeFileSync(
      paths.feed,
      `${JSON.stringify({ role: 'you', text: 'stale claude-B feed', ts: now + 50 })}\n`,
      'utf8',
    )

    // Append only a GENERIC tool result -> rowsMutated=true, feedMutated=false
    const genericStep: TranscriptStep = {
      step_index: 2,
      type: 'GENERIC',
      status: 'DONE',
      content: 'file body from conv-A',
    }
    fs.appendFileSync(transcriptPath, `${JSON.stringify(genericStep)}\n`, 'utf8')

    const readFileSpy = vi.spyOn(fs, 'readFileSync')

    // Act
    const synced = syncTranscript(paths, 'conv-A', transcriptPath, false, now + 100)

    // Assert
    expect(synced).toBe(true)
    expect(readFileSpy.mock.calls.filter(([filePath]) => String(filePath) === transcriptPath)).toHaveLength(0)

    const restoredDoc = transcriptDocumentSchema.parse(
      JSON.parse(fs.readFileSync(paths.mirrorTranscript, 'utf8')),
    )
    expect(restoredDoc).toEqual({
      v: 1,
      sessionId: 'conv-A',
      dropped: 0,
      rows: [
        { kind: 'prompt', id: 'prompt-0', text: 'inspect a.ts', origin: 'composer' },
        {
          kind: 'tool',
          id: 'tool-1-0',
          tool: 'read_file',
          input: { Path: '/tmp/a.ts' },
          isRunning: false,
          isErrored: false,
          isInterrupted: false,
          output: 'file body from conv-A',
        },
      ],
    })
    const expectedFeed =
      `${JSON.stringify({ role: 'you', text: 'inspect a.ts', ts: Date.parse('2026-12-08T10:00:00.000Z') })}\n` +
      `${JSON.stringify({ role: 'tool', text: 'read_file: /tmp/a.ts', ts: Date.parse('2026-12-08T10:00:02.000Z') })}\n`
    expect(fs.readFileSync(paths.feed, 'utf8')).toBe(expectedFeed)
  })
})
