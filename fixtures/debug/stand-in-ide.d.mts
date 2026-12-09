/** A running stand-in server: its address and how to stop it. */
export type StandIn = { url: string; port: number; close: () => Promise<void> }

/** Starts a stand-in IDE (see stand-in-ide.mjs for the scene file's keys). */
export function startStandInIde(files: {
  sceneFile: string
  requestsFile: string
  toolsFile: string
}): Promise<StandIn>
