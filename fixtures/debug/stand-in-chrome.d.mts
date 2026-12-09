import type { StandIn } from './stand-in-ide.mjs'

/** Starts a stand-in Chrome debugging port (see stand-in-chrome.mjs for the scene file's keys). */
export function startStandInChrome(options: {
  sceneFile: string
  requestsFile: string
  port?: number
}): Promise<StandIn>
