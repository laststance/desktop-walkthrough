import type { StandIn } from './stand-in-ide.mjs'

/** Starts a stand-in bridge (see stand-in-bridge.mjs for the scene file's keys). */
export function startStandInBridge(files: { sceneFile: string; requestsFile: string }): Promise<StandIn>
