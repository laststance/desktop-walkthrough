/**
 * A scratch folder for one test of a backend: the scene file a stand-in server is driven by and the
 * file it logs its requests to. Used by the specs of `mcp.ts`, `jetbrains.ts` and `bridge.ts`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { isRecord } from '../utils/isRecord'

export type Scratch = {
  dir: string
  sceneFile: string
  requestsFile: string
  /** Replaces the scene the stand-in answers from. */
  arrange: (scene: Record<string, unknown>) => void
  /** The scene as the stand-in left it. */
  scene: () => Record<string, unknown>
  /** Every request the stand-in received, in order. */
  requests: () => Record<string, unknown>[]
  remove: () => void
}

/**
 * Makes a scratch folder holding `scene`.
 *
 * @param scene - What the stand-in answers from (its keys are listed in the stand-in's header).
 * @returns The folder, its two files and how to read them.
 * @example
 * const scratch = makeScratch({ sessions: { 'sess-1': { state: 'running' } } })
 */
export function makeScratch(scene: Record<string, unknown>): Scratch {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-debug-'))
  const sceneFile = path.join(dir, 'scene.json')
  const requestsFile = path.join(dir, 'requests.jsonl')
  const arrange: Scratch['arrange'] = (next) => fs.writeFileSync(sceneFile, JSON.stringify(next))
  arrange(scene)
  fs.writeFileSync(requestsFile, '')
  return {
    dir,
    sceneFile,
    requestsFile,
    arrange,
    scene: () => {
      const stored: unknown = JSON.parse(fs.readFileSync(sceneFile, 'utf8'))
      return isRecord(stored) ? stored : {}
    },
    requests: () =>
      fs
        .readFileSync(requestsFile, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line): unknown => JSON.parse(line))
        .filter(isRecord),
    remove: () => fs.rmSync(dir, { recursive: true, force: true }),
  }
}

/** The `tools/list` answer the stand-in IDE gives: the one written from PhpStorm's Debugger MCP Toolset. */
export const TOOLS_FILE = path.resolve(import.meta.dirname, '../../../../fixtures/debug/tools-list.json')
