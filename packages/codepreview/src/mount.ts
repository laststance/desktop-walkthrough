import { vi } from 'vitest'

import { hljs as realHljs, type Hljs } from './hljs'
import { CODE_PAGE, bodyWithoutScripts, inlineScripts, readText, styleOf } from './pages'

/** What the HUD hands `dwCode` for one file or one notice. */
export type CodeRequest = {
  id: number
  path: string
  text: string
  lines: [number, number] | null
  open: [number, number]
  notice: [string, string] | null
  note: string | null
  values?: [number, string][] | null
  source?: string | null
}

/** A message the page posted to the HUD, with where the page was scrolled when it did. */
export type Posted = { message: unknown; scrollTop: number }

/** The page of the Code preview, loaded into the specs' DOM, and what the HUD sees of it. */
export type MountedCodePage = {
  /** `window.dwCode`, as the page defines it. */
  dwCode(request: CodeRequest): void
  /** `window.dwToLines`, as the page defines it. */
  dwToLines(): void
  /** `window.dwEndDrag`, as the page defines it: the HUD ends a drag whose release never reached the page. */
  dwEndDrag(reason: string): void
  /** `window.dwStopDragScroll`, as the page defines it: stops the drag loop without ending the drag. */
  dwStopDragScroll(): void
  /** Everything the page posted on the `dw` channel, in order. */
  posted: Posted[]
  /** The animation frames the page asked for and that have not run. */
  frames: ((now: number) => void)[]
  /**
   * Run the animation frames that are waiting, as the web view does at its next frame.
   *
   * @param now - The frame's time in ms, which the web view hands every frame (0 when not given).
   */
  runFrames(now?: number): void
}

/** A listener the page's scripts added to the document or the window, with what it was added with. */
type Added = { target: EventTarget; call: Parameters<EventTarget['addEventListener']> }

/**
 * The listeners the page's scripts added, taken away again by {@link unmountCodePage}.
 *
 * Why it exists: the specs share one document and one window, and the page's script adds listeners
 * to both each time it is mounted. Left there, the listeners of an earlier spec would hear the next
 * spec's events and post to its channel too.
 */
let added: Added[] = []

/** The element the document scrolls with. */
export function scroller(): Element {
  return document.scrollingElement ?? document.documentElement
}

/**
 * Load explainer/code.html into the DOM of the spec and run its scripts, as the HUD's web view does.
 *
 * Why it exists: `dwCode` draws into a document, so the specs need that document. The page's own
 * `<style>` and body markup are put into the spec's document and its two inline scripts are run, the
 * rules first (the second uses them as globals). The HUD's side is stood in for: the `dw` message
 * channel, highlight.js as `window.hljs`, and the animation frames the specs run by hand.
 *
 * @param options.hljs - highlight.js as the page sees it: the real build by default, `null` for a
 *   page whose library did not load.
 * @param options.hud - `false`: no `window.webkit`, as in a plain browser.
 * @returns The page's three entry points and what it posted.
 * @throws When code.html does not hold exactly the two inline scripts, or they define no
 *   `window.dwCode`, `window.dwToLines` and `window.dwEndDrag`.
 */
export function mountCodePage(options: { hljs?: Hljs | null; hud?: boolean } = {}): MountedCodePage {
  // Remove any listeners and globals left by a previous mount that was not unmounted first
  unmountCodePage()
  const page = readText(CODE_PAGE)
  const scripts = inlineScripts(page)
  if (scripts.length !== 2)
    throw new Error(`code.html has ${scripts.length} inline scripts, not the rules and the page's own`)
  document.head.innerHTML = `<style>${styleOf(page)}</style>`
  document.body.innerHTML = bodyWithoutScripts(page)

  const posted: Posted[] = []
  const frames: ((now: number) => void)[] = []
  vi.stubGlobal(
    'webkit',
    options.hud === false
      ? undefined
      : {
          messageHandlers: {
            dw: {
              postMessage: (message: unknown) => posted.push({ message, scrollTop: scroller().scrollTop }),
            },
          },
        },
  )
  vi.stubGlobal('hljs', options.hljs === null ? undefined : (options.hljs ?? realHljs))
  vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => frames.push(callback))

  // The rules and the page's own script in one function: the second reads the first's declarations.
  // The listeners they add are heard on the way, so that unmountCodePage can take them away
  const onDocument = vi.spyOn(document, 'addEventListener')
  const onWindow = vi.spyOn(window, 'addEventListener')
  let ran = false
  try {
    new Function(scripts.join('\n'))()
    ran = true
  } finally {
    added = [
      ...onDocument.mock.calls.map((call) => ({ target: document, call })),
      ...onWindow.mock.calls.map((call) => ({ target: window, call })),
    ]
    onDocument.mockRestore()
    onWindow.mockRestore()
    if (!ran) unmountCodePage()
  }

  const dwCode = Reflect.get(globalThis, 'dwCode') as MountedCodePage['dwCode']
  const dwToLines = Reflect.get(globalThis, 'dwToLines') as MountedCodePage['dwToLines']
  const dwEndDrag = Reflect.get(globalThis, 'dwEndDrag') as MountedCodePage['dwEndDrag']
  const dwStopDragScroll = Reflect.get(globalThis, 'dwStopDragScroll') as MountedCodePage['dwStopDragScroll']
  if (
    typeof dwCode !== 'function' ||
    typeof dwToLines !== 'function' ||
    typeof dwEndDrag !== 'function' ||
    typeof dwStopDragScroll !== 'function'
  ) {
    unmountCodePage()
    throw new Error(
      'the page defines no window.dwCode, window.dwToLines, window.dwEndDrag and window.dwStopDragScroll',
    )
  }
  return {
    dwCode,
    dwToLines,
    dwEndDrag,
    dwStopDragScroll,
    posted,
    frames,
    runFrames: (now = 0) => {
      // A frame that asks for the next one leaves it waiting for the next call
      for (const frame of frames.splice(0)) frame(now)
    },
  }
}

/** Take the page out of the spec's DOM and give back what it stood in for. */
export function unmountCodePage(): void {
  for (const { target, call } of added) target.removeEventListener(call[0], call[1], call[2])
  added = []
  vi.unstubAllGlobals()
  Reflect.deleteProperty(globalThis, 'dwCode')
  Reflect.deleteProperty(globalThis, 'dwToLines')
  Reflect.deleteProperty(globalThis, 'dwEndDrag')
  Reflect.deleteProperty(globalThis, 'dwStopDragScroll')
  document.body.className = ''
  document.documentElement.style.removeProperty('--note-height')
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  document.title = ''
  scroller().scrollTop = 0
  scroller().scrollLeft = 0
}

/** The first element that matches, or an error that names the selector. */
export function find<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T {
  const element = root.querySelector<T>(selector)
  if (element === null) throw new Error(`nothing matches ${selector}`)
  return element
}

/** Every element that matches. */
export function findAll<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T[] {
  return Array.from(root.querySelectorAll<T>(selector))
}
