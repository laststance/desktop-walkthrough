// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest'

import { find, mountCodePage, unmountCodePage } from './mount'

afterEach(() => {
  unmountCodePage()
})

describe('mountCodePage cleans up listeners and spies across mounts and script throws', () => {
  // Value: protects=issue 20: mounting a second time without calling unmountCodePage first removes the
  // earlier mount's document listeners instead of leaking them into the next mount's events;
  // fails_when=both the first and second mount's listeners fire on a mouse event after a second mount
  test('a second mount without an unmount removes the earlier mount listeners', () => {
    // Arrange: mount once, then mount again without unmounting
    const first = mountCodePage()
    first.dwCode({
      id: 1,
      path: 'src/a.ts',
      text: 'one\ntwo\n',
      lines: null,
      open: [1, 2],
      notice: null,
      note: null,
    })
    const second = mountCodePage()
    second.dwCode({
      id: 2,
      path: 'src/b.ts',
      text: 'three\nfour\n',
      lines: null,
      open: [1, 2],
      notice: null,
      note: null,
    })
    const firstPostedBefore = first.posted.length

    // Act: dispatch a mousedown on the second mount's code cell
    find('.row[data-line="1"] .code').dispatchEvent(
      new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: 1,
        clientX: 50,
        clientY: 10,
      }),
    )

    // Assert: only the second mount heard the event; the first mount received nothing new
    expect(first.posted).toHaveLength(firstPostedBefore)
    expect(second.posted.map((entry) => entry.message)).toEqual([
      { type: 'shown', id: 2 },
      { type: 'drag', id: 2, active: true },
    ])
  })

  // Value: protects=issue 20: when the page script throws mid-execution (after adding listeners),
  // mountCodePage still restores its addEventListener spies and removes the partial listeners;
  // fails_when=either spy stays wrapped or partial listeners remain attached on document
  test('restores addEventListener spies and cleans up partial listeners when the page script throws', () => {
    // Arrange: allow the first document.addEventListener (mousedown) to register, then throw on the second
    const originalAdd = document.addEventListener
    let calls = 0
    const throwingAdd: typeof document.addEventListener = function (
      this: Document,
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) {
      calls += 1
      if (calls === 2) throw new Error('boom during mount')
      return originalAdd.call(this, type, listener, options)
    }
    document.addEventListener = throwingAdd

    // Act
    let caught: unknown
    let documentWasMocked = true
    let windowWasMocked = true
    try {
      mountCodePage()
    } catch (error) {
      caught = error
    } finally {
      documentWasMocked = vi.isMockFunction(document.addEventListener)
      windowWasMocked = vi.isMockFunction(window.addEventListener)
      document.addEventListener = originalAdd
    }

    // Assert: error propagated, both spies restored, and the partial mousedown listener was removed
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe('boom during mount')
    expect(documentWasMocked).toBe(false)
    expect(windowWasMocked).toBe(false)

    // Dispatch a mousedown on a synthetic row with a spy webkit channel to prove no partial listener survived
    const leaked: unknown[] = []
    vi.stubGlobal('webkit', {
      messageHandlers: { dw: { postMessage: (message: unknown) => leaked.push(message) } },
    })
    document.body.innerHTML = '<div class="row"><span class="code">x</span></div>'
    find('.row .code').dispatchEvent(
      new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: 1,
        clientX: 50,
        clientY: 10,
      }),
    )
    expect(leaked).toEqual([])
  })
})
