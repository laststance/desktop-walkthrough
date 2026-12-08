// A document with elements, a stylesheet and a scroll position, as the preview's web view has them
// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  find,
  findAll,
  mountCodePage,
  scroller,
  unmountCodePage,
  type CodeRequest,
  type MountedCodePage,
} from './mount'
import { CODE_PAGE, declarationsOf, readText, styleOf } from './pages'

/** A request for a file at its linked rows, as the HUD makes it; each spec says what it changes. */
function file(overrides: Partial<CodeRequest> = {}): CodeRequest {
  return {
    id: 1,
    path: 'src/board/Board.tsx',
    text: 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n',
    lines: null,
    open: [1, 8],
    notice: null,
    note: null,
    ...overrides,
  }
}

/** The source lines of a text, as a reader counts them: the last line break ends a line, it starts none. */
const linesOf = (text: string) => text.replace(/\n$/, '').split('\n')

/** The red, green and blue of a colour, each 0 to 255. A tinted colour holds fractions. */
type Rgb = readonly [number, number, number]

/** The red, green and blue of a colour written as `#rrggbb`. */
const channelsOf = (hex: string): Rgb => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
]

/**
 * What a translucent colour shows over an opaque one.
 *
 * @param share - The translucent colour's alpha, 0 to 1.
 *
 * @example
 * tinted([0, 0, 0], [255, 255, 255], 0.5) // [127.5, 127.5, 127.5]
 */
const tinted = (base: Rgb, tint: Rgb, share: number): Rgb => [
  base[0] + (tint[0] - base[0]) * share,
  base[1] + (tint[1] - base[1]) * share,
  base[2] + (tint[2] - base[2]) * share,
]

/** One channel of a colour, 0 to 255, in linear light as WCAG 2 defines it. */
const linearOf = (channel: number) => {
  const share = channel / 255
  return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4
}

/** A colour's relative luminance as WCAG 2 defines it: 0 for black, 1 for white. */
const luminanceOf = ([red, green, blue]: Rgb) =>
  0.2126 * linearOf(red) + 0.7152 * linearOf(green) + 0.0722 * linearOf(blue)

/**
 * The contrast of a text colour on a background, as WCAG 2 defines it (1 to 21).
 *
 * @example
 * contrastOf(channelsOf('#ffffff'), channelsOf('#000000')) // 21
 */
function contrastOf(text: Rgb, background: Rgb): number {
  const lighter = Math.max(luminanceOf(text), luminanceOf(background))
  const darker = Math.min(luminanceOf(text), luminanceOf(background))
  return (lighter + 0.05) / (darker + 0.05)
}

/** The number of each row and its code, in order. */
const drawn = () =>
  findAll('.row').map((row) => [find('.num', row).textContent, find('.code', row).textContent] as const)

/** A file of 200 rows, each wider than any preview: the page has room to scroll both ways. */
const WIDE_ROWS =
  Array.from({ length: 200 }, (_, i) => `const row${i + 1} = '${'x'.repeat(260)}'`).join('\n') + '\n'

/**
 * Hand the page a mouse event as WebKit does for the pointer: on an element, bubbling to the document.
 *
 * @param init - Which button changed (`button`), which are held (`buttons`), and the place in CSS px
 *   of the view (`clientX`, `clientY`).
 */
function mouse(target: EventTarget, type: 'mousedown' | 'mousemove' | 'mouseup', init: MouseEventInit): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }))
}

/** The `drag` messages the page posted, in order. */
const dragMessages = (page: MountedCodePage) =>
  page.posted
    .map((posted) => posted.message)
    .filter((message) => (message as { type?: string }).type === 'drag')

let page: MountedCodePage

afterEach(() => {
  vi.restoreAllMocks()
  unmountCodePage()
})

describe('which rows are marked as linked', () => {
  // Value: protects=the rows a link names, and only those, are marked (the tint and the bar are
  // drawn from the `linked` class); fails_when=the range is off by one at either end, or rows
  // outside it are marked; no_claim=how the mark looks (a stylesheet, not laid out here) and that the
  // numbers the HUD sends are the link's (the HUD's parser decides them)
  test('rows 3 to 5 of eight are the only linked rows for the lines [3, 5]', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(file({ lines: [3, 5] }))

    // Assert
    expect(findAll('.row.linked').map((row) => row.dataset['line'])).toEqual(['3', '4', '5'])
    expect(findAll('.row')).toHaveLength(8)
  })

  // Value: protects=a link that names no lines marks no row; fails_when=a null range marks all
  // rows or the first one; no_claim=nothing about a range
  test('no row is linked when the link names no lines', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(file({ lines: null }))

    // Assert
    expect(findAll('.row.linked')).toHaveLength(0)
  })

  // Value: protects=a single linked line marks one row; fails_when=[a, a] marks none (an open
  // range) or two; no_claim=nothing about longer ranges
  test('the single line [6, 6] marks only row 6', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(file({ lines: [6, 6] }))

    // Assert
    expect(findAll('.row.linked').map((row) => row.dataset['line'])).toEqual(['6'])
  })

  // Value: protects=a range that runs past the end of the file marks the rows that exist and draws
  // nothing else (the HUD sends no lines at all when the whole range is past the end);
  // fails_when=the range makes rows appear, or throws; no_claim=that the HUD tells the reader the lines
  // are missing (its note does)
  test('the lines [7, 20] of an eight-row file mark rows 7 and 8 and add no row', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(file({ lines: [7, 20] }))

    // Assert
    expect(findAll('.row.linked').map((row) => row.dataset['line'])).toEqual(['7', '8'])
    expect(findAll('.row')).toHaveLength(8)
  })
})

describe('what a row holds', () => {
  // Value: protects=each row's number is in a cell of its own and the code cell holds the source
  // line, nothing else (the empty line too), so copying code takes no number;
  // fails_when=a number is put into the code cell, or a line is cut, changed or moved to another row;
  // no_claim=that the number cell cannot be selected (a stylesheet check below, and a web view
  // is needed to see a selection)
  test('rows are numbered from 1, each number in its own cell and each source line in the code cell', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(file({ text: 'alpha\n\nbeta\n  gamma\t(1)\n' }))

    // Assert
    expect(drawn()).toEqual([
      ['1', 'alpha'],
      ['2', ''],
      ['3', 'beta'],
      ['4', '  gamma\t(1)'],
    ])
  })

  // Value: protects=a file with Windows line ends is drawn as the same rows, with no carriage return
  // left in a code cell; fails_when=a carriage return stays (the web view would draw a second line
  // in the row); no_claim=how a web view draws a carriage return (it is gone from the text here)
  test('a file with CRLF line ends has no carriage return in its code cells', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(file({ text: 'let a = 1\r\nlet b = 2\r\n' }))

    // Assert
    expect(drawn()).toEqual([
      ['1', 'let a = 1'],
      ['2', 'let b = 2'],
    ])
  })

  // Value: protects=an empty line is still a line of its own when rows are selected and copied (the
  // web view gives an empty block no line break, so the code cell holds a <br>); fails_when=the
  // cell of an empty line holds nothing at all, and a copied function loses its blank lines;
  // no_claim=that the web view then copies a blank line (headless Chromium and Playwright's WebKit,
  // run by hand outside this suite, kept the blank rows in a selection; the HUD's own web view was not tried)
  test('an empty line has a line break in its code cell, and a line with text has none', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(file({ text: 'a\n\nb\n' }))

    // Assert
    expect(findAll('.row').map((row) => find('.code', row).querySelectorAll('br').length)).toEqual([0, 1, 0])
  })

  // Value: protects=the number cell has the width of the largest row number and no less than two
  // digits (a custom property, in `ch`); fails_when=a file of 120 rows gets the width of two digits
  // (its numbers run into the code), or the width stays that of a longer earlier file; no_claim=the
  // width in pixels (a web view measures it, jsdom does not)
  test('the number cell is as wide as the largest row number: two digits for 8 rows, three for 120', () => {
    // Arrange
    page = mountCodePage()
    const longText = Array.from({ length: 120 }, (_, index) => `row ${index + 1}`).join('\n') + '\n'

    // Act
    page.dwCode(file())
    const short = find('#rows').style.getPropertyValue('--digits')
    page.dwCode(file({ text: longText, open: [1, 10] }))
    const long = find('#rows').style.getPropertyValue('--digits')

    // Assert
    expect([short, long]).toEqual(['2', '3'])
  })
})

describe('what is shown in place of the code, and above it', () => {
  // Value: protects=a notice shows its two rows, first and second, and no code; fails_when=code
  // rows stay from an earlier call, a row of the notice is missing, or the second is shown first;
  // no_claim=their colours and font (a stylesheet check below)
  test('a notice shows its two rows and draws no code row', () => {
    // Arrange
    page = mountCodePage()
    page.dwCode(file({ lines: [2, 3] }))

    // Act
    page.dwCode(
      file({
        text: '',
        open: [1, 2],
        notice: ['このコミットに、このファイルはありません', 'リンクをクリックすると GitHub で開きます'],
      }),
    )

    // Assert
    expect(findAll('.notice-row').map((row) => row.textContent)).toEqual([
      'このコミットに、このファイルはありません',
      'リンクをクリックすると GitHub で開きます',
    ])
    expect(find('.notice-row').classList.contains('notice-title')).toBe(true)
    expect(findAll('.notice-row')[1]?.classList.contains('notice-hint')).toBe(true)
    expect(findAll('.row')).toHaveLength(0)
  })

  // Value: protects=the note row is there when the HUD gives one and is not there when it does not;
  // fails_when=an empty band stays above the code (it would take 20 px the HUD did not size the panel
  // for), or the note is missing; no_claim=that it stays in place when the code scrolls (a
  // stylesheet check below; jsdom does not scroll)
  test('a note row is present only when a note is given', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(file({ note: 'この行はファイルにありません（全 8 行）' }))
    const withNote = document.getElementById('note')?.textContent ?? null
    page.dwCode(file({ note: null }))
    const afterwards = document.getElementById('note')

    // Assert
    expect(withNote).toBe('この行はファイルにありません（全 8 行）')
    expect(afterwards).toBeNull()
  })

  // Value: protects=a note sits above the rows in the document, so the sticky row is the first thing
  // the reader sees and the rows keep their own block; fails_when=the note is put below the rows or
  // inside them (it would be one more numbered row); no_claim=its position on screen
  test('the note row comes before the rows', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(file({ note: 'note' }))

    // Assert
    expect(Array.from(document.body.children).map((element) => element.id)).toEqual(['note', 'rows'])
  })
})

describe('a call replaces what the page showed', () => {
  // Value: protects=the panel is reused for another link, so the second file shows alone: its rows,
  // its marks, no note of the first; fails_when=rows, marks or the note of the first call stay;
  // no_claim=that the HUD sends the calls in order
  test('a second call leaves nothing of the first: rows, marks and note', () => {
    // Arrange
    page = mountCodePage()
    page.dwCode(file({ text: 'a\nb\nc\nd\n', lines: [2, 3], note: 'first note' }))

    // Act
    page.dwCode(file({ id: 2, path: 'lib/Parser.php', text: 'x\ny\n', lines: null, note: null }))

    // Assert
    expect(drawn()).toEqual([
      ['1', 'x'],
      ['2', 'y'],
    ])
    expect(findAll('.row.linked')).toHaveLength(0)
    expect(document.getElementById('note')).toBeNull()
  })

  // Value: protects=a notice after a file, and a file after a notice, each leave only themselves;
  // fails_when=the notice rows or the code rows of the earlier call stay; no_claim=nothing
  // beyond the document's elements
  test('a file after a notice shows the file alone, and a notice after the file shows the notice alone', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(file({ text: '', notice: ['a', 'b'] }))
    const afterNotice = [findAll('.notice-row').length, findAll('.row').length]
    page.dwCode(file({ text: 'x\ny\n' }))
    const afterFile = [findAll('.notice-row').length, findAll('.row').length]

    // Assert
    expect(afterNotice).toEqual([2, 0])
    expect(afterFile).toEqual([0, 2])
  })
})

describe('a preview shown again starts with nothing selected', () => {
  // Value: protects=issue 12, design decision 1: the panel's web view is reused for the next file, and a
  // release in it reads the page's selection to decide whether the preview is pinned; a selection left
  // from the file shown before would pin a preview whose reader selected nothing (on screen, W25 failed
  // so); fails_when=dwCode leaves a selection of the earlier file in place, for the same file shown again
  // or for another one; no_claim=WebKit's own way with a selection whose rows are replaced (it kept the
  // text selected, seen on screen); jsdom moves a range out of removed nodes as the DOM standard says, so
  // the spec selects the whole document, as Command-A does, whose ends lie outside the rows. The page
  // clears the selection with removeAllRanges: no range is left (rangeCount 0)
  test('text selected in a file is no longer selected once dwCode shows that file again, or another', () => {
    // Arrange
    page = mountCodePage()
    page.dwCode(file())
    page.runFrames()
    window.getSelection()?.selectAllChildren(document.body)
    const selectedBefore = String(window.getSelection())

    // Act: the same file again; then, with text selected once more, another file
    page.dwCode(file({ id: 2 }))
    const afterSameFile = [String(window.getSelection()), window.getSelection()?.rangeCount]
    window.getSelection()?.selectAllChildren(document.body)
    page.dwCode(file({ id: 3, path: 'lib/Parser.php', text: 'x\ny\n' }))
    const afterAnotherFile = [String(window.getSelection()), window.getSelection()?.rangeCount]

    // Assert
    expect(selectedBefore).not.toBe('')
    expect([afterSameFile, afterAnotherFile]).toEqual([
      ['', 0],
      ['', 0],
    ])
  })
})

describe('file content is only ever text', () => {
  /** A file whose lines are markup that would run if it reached the page as HTML. */
  const HOSTILE = '<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n"><svg onload=alert(1)>\n'

  // Value: protects=a file that holds tags, in a language highlight.js knows, in one it does not and
  // with no highlight.js, creates no element of the page, and each code cell's text is the source line;
  // fails_when=markup of a file reaches the page as elements (a script or an image appears);
  // no_claim=that scripts would run in a web view (jsdom here does not load images), only that no such
  // element exists
  test.each([
    { name: 'a .html file (a grammar)', path: 'public/index.html', loaded: true },
    { name: 'a .neon file (no grammar)', path: 'config/common.neon', loaded: true },
    { name: 'a file when highlight.js did not load', path: 'src/a.ts', loaded: false },
  ])('$name: its tags create no element and show as text', ({ path, loaded }) => {
    // Arrange
    page = mountCodePage(loaded ? {} : { hljs: null })

    // Act
    page.dwCode(file({ path, text: HOSTILE }))

    // Assert
    const names = new Set(findAll('#rows *').map((element) => element.localName))
    expect([...names].filter((name) => name !== 'div' && name !== 'span' && name !== 'br')).toEqual([])
    expect(findAll('.code').map((cell) => cell.textContent)).toEqual(linesOf(HOSTILE))
  })

  // Value: protects=the path, a notice and a note, which come from a page and are not trusted, are
  // set as text; fails_when=one of them is put in as HTML, so a tag in it becomes an element;
  // no_claim=that the HUD sends only paths it parsed
  test('a path, a notice and a note that hold tags become text, not elements', () => {
    // Arrange
    page = mountCodePage()
    const tag = '<img src=x onerror=alert(1)>'

    // Act
    page.dwCode(file({ path: `"${tag}.ts`, text: '', notice: [tag, '<b>second</b>'], note: tag }))
    const noticeTexts = findAll('.notice-row').map((row) => row.textContent)
    const noteText = document.getElementById('note')?.textContent
    const elements = findAll('.notice-row *, #note *').map((element) => element.localName)

    // Assert
    expect(noticeTexts).toEqual([tag, '<b>second</b>'])
    expect(noteText).toBe(tag)
    expect(document.title).toBe(`"${tag}.ts`)
    expect(elements).toEqual([])
  })
})

describe('when the page tells the HUD and where it opens', () => {
  // Value: protects=the HUD hears `shown` with its id once per call, after the file is drawn and
  // scrolled (it puts the panel on screen then); fails_when=nothing is posted, the id is not echoed,
  // or it is posted before the scroll (the panel would appear at the top for a moment);
  // no_claim=that the HUD receives the message (the channel is a stand-in)
  test('shown is posted with the id of the call, once, after the page is scrolled to the opening row', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(
      file({
        id: 7,
        text: Array.from({ length: 30 }, (_, i) => `row ${i + 1}`).join('\n') + '\n',
        open: [11, 20],
      }),
    )

    // Assert
    expect(page.posted).toEqual([{ message: { type: 'shown', id: 7 }, scrollTop: 200 }])
  })

  // Value: protects=the file opens with row open[0] first in view: scrollTop is (open[0] - 1) x 20,
  // at once and again at the next animation frame (a web view that is not on screen yet may lay
  // out late); fails_when=the page opens at the top, the row height differs from 20, or the second
  // scroll is missing (a late layout would leave it wherever it was);
  // no_claim=that the row is in view on screen: jsdom does not scroll or clamp, so this checks
  // the number the page sets
  test('scrollTop is (open[0] - 1) x 20 right after drawing and again at the next frame', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(file({ text: 'x\n'.repeat(581), lines: [289, 307], open: [286, 310] }))
    const atOnce = scroller().scrollTop
    scroller().scrollTop = 0 // a web view that laid out late has put it back
    page.runFrames()
    const atFrame = scroller().scrollTop

    // Assert
    expect([atOnce, atFrame]).toEqual([5700, 5700])
  })

  // Value: protects=dwToLines goes back to the opening row with no sideways scroll, wherever the
  // reader scrolled; fails_when=it scrolls to row 1, leaves the sideways scroll, or uses the
  // rows of an earlier call; no_claim=a click on the header's control reaches it (the HUD calls it)
  test('dwToLines scrolls back to row open[0] and to the left, after the reader scrolled away', () => {
    // Arrange
    page = mountCodePage()
    page.dwCode(file({ text: 'x\n'.repeat(100), open: [41, 50] }))
    scroller().scrollTop = 1500
    scroller().scrollLeft = 300

    // Act
    page.dwToLines()

    // Assert
    expect([scroller().scrollTop, scroller().scrollLeft]).toEqual([800, 0])
  })

  // Value: protects=a page opened in a plain browser, where there is no HUD channel, still draws;
  // fails_when=the missing channel makes dwCode throw before or after drawing;
  // no_claim=what a plain browser shows beyond the rows
  test('without a HUD channel the rows are still drawn', () => {
    // Arrange
    page = mountCodePage({ hud: false })

    // Act
    page.dwCode(file())

    // Assert
    expect(findAll('.row')).toHaveLength(8)
  })

  // Value: protects=the code is still shown, as plain text in the same rows, when highlight.js did
  // not load; fails_when=no row is drawn, or a row is dropped; no_claim=that the real library's
  // output differs (the highlighted case is in rules.spec.ts)
  test('without highlight.js the same rows are drawn as plain text', () => {
    // Arrange
    page = mountCodePage({ hljs: null })

    // Act
    page.dwCode(file({ path: 'src/a.ts', text: 'const a = 1\nconst b = 2\n' }))

    // Assert
    expect(drawn()).toEqual([
      ['1', 'const a = 1'],
      ['2', 'const b = 2'],
    ])
    expect(find('#rows').innerHTML).not.toContain('hljs-')
  })

  // Value: protects=a file that highlight.js knows is drawn with its token spans inside the code
  // cell, and the cell's text stays the source line; fails_when=the highlighted HTML is not put in the
  // cell, or its text differs from the line; no_claim=colours
  test('a highlighted file has token spans in its code cells and the same text', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(file({ path: 'src/a.ts', text: 'const a = 1\n' }))

    // Assert
    expect(find('.code').innerHTML).toBe(
      '<span class="hljs-keyword">const</span> a = <span class="hljs-number">1</span>',
    )
    expect(find('.code').textContent).toBe('const a = 1')
  })
})

describe('a selection drag in the code: what the page tells the HUD and how it scrolls', () => {
  // Value: protects=issue 12, cause 2: the HUD hears that a selection drag started in the code, so it
  // can keep the preview while the button is held; fails_when=a press on the code posts nothing, or
  // posts something else than `{type: 'drag', id, active: true}`; no_claim=that WebKit hands the page the
  // press (the on-screen case W24), and that the HUD reads the message (hud-unit U78 holds its rule)
  test('a primary press on a code cell tells the HUD a selection drag started', () => {
    // Arrange
    page = mountCodePage()
    page.dwCode(file())
    page.runFrames()

    // Act
    mouse(find('.row[data-line="3"] .code'), 'mousedown', {
      button: 0,
      buttons: 1,
      clientX: 200,
      clientY: 50,
    })

    // Assert
    expect(dragMessages(page)).toEqual([{ type: 'drag', id: 1, active: true }])
  })

  // Value: protects=a selection drag starts anywhere on a row right of its number, the empty part of a
  // short row too (its code cell ends 24 px after the line's text); fails_when=only a press on the code
  // cell starts a drag, so a drag begun right of a short line neither holds the preview nor scrolls;
  // no_claim=what WebKit selects from such a press (on screen it selects from the end of the line)
  test('a primary press on a row outside its code cell tells the HUD a selection drag started', () => {
    // Arrange
    page = mountCodePage()
    page.dwCode(file())
    page.runFrames()

    // Act: on the row itself, right of the end of its code cell
    mouse(find('.row[data-line="3"]'), 'mousedown', {
      button: 0,
      buttons: 1,
      clientX: 600,
      clientY: 50,
    })

    // Assert
    expect(dragMessages(page)).toEqual([{ type: 'drag', id: 1, active: true }])
  })

  // Value: protects=issue 12: after the release the HUD's rules run as before (the preview closes 0.4 s
  // after the pointer rests outside), because the page says the drag ended; a release of another button
  // meanwhile ends nothing; fails_when=the release posts nothing (the HUD would wait on the button
  // alone), the end lacks its reason or whether text is selected, or the release of the secondary button
  // ends the drag; why_new=every other release in this file is the primary button's; seam=none;
  // no_claim=that a release outside the view reaches the page (the on-screen case W25), and what WebKit
  // sends for a context menu
  test('releasing the secondary button ends nothing, and releasing the primary one tells the HUD the drag ended by a release, with nothing selected', () => {
    // Arrange
    page = mountCodePage()
    page.dwCode(file())
    page.runFrames()
    mouse(find('.row[data-line="3"] .code'), 'mousedown', {
      button: 0,
      buttons: 1,
      clientX: 200,
      clientY: 50,
    })

    // Act: the secondary button let go, then the primary one
    mouse(document, 'mouseup', { button: 2, buttons: 1, clientX: 200, clientY: 50 })
    const afterTheSecondary = dragMessages(page)
    mouse(document, 'mouseup', { button: 0, buttons: 0, clientX: 200, clientY: 50 })

    // Assert
    expect(afterTheSecondary).toEqual([{ type: 'drag', id: 1, active: true }])
    expect(dragMessages(page)).toEqual([
      { type: 'drag', id: 1, active: true },
      { type: 'drag', id: 1, active: false, reason: 'up', selected: false, x: 200, y: 50, text: '' },
    ])
  })

  // Value: protects=issue 12, criterion 8: a press that starts no selection of code (on a row number,
  // on the note row, with the secondary button, or a Control-click, which opens the context menu)
  // never holds a preview open; fails_when=any of those four posts a `drag` message;
  // no_claim=presses on the header, which is the HUD's own view and never reaches the page
  test('a press on a number cell, on the note row, with the secondary button or with Control starts no drag', () => {
    // Arrange
    page = mountCodePage()
    page.dwCode(file({ note: 'この行はファイルにありません（全 8 行）' }))
    page.runFrames()
    const code = find('.row[data-line="3"] .code')

    // Act
    mouse(find('.row[data-line="3"] .num'), 'mousedown', { button: 0, buttons: 1, clientX: 10, clientY: 70 })
    mouse(document, 'mouseup', { button: 0, buttons: 0, clientX: 10, clientY: 70 })
    mouse(find('#note'), 'mousedown', { button: 0, buttons: 1, clientX: 200, clientY: 10 })
    mouse(document, 'mouseup', { button: 0, buttons: 0, clientX: 200, clientY: 10 })
    mouse(code, 'mousedown', { button: 2, buttons: 2, clientX: 200, clientY: 70 })
    mouse(document, 'mouseup', { button: 2, buttons: 0, clientX: 200, clientY: 70 })
    mouse(code, 'mousedown', { button: 0, buttons: 1, ctrlKey: true, clientX: 200, clientY: 70 })
    mouse(document, 'mouseup', { button: 0, buttons: 0, ctrlKey: true, clientX: 200, clientY: 70 })

    // Assert
    expect(dragMessages(page)).toEqual([])
  })

  // Value: protects=a preview that is handed another file while a drag runs (a notice whose code
  // arrived, the panel reused for another link) leaves no drag running in the page; fails_when=dwCode
  // leaves the drag on, so the new file scrolls under a pointer that drags nothing, or the HUD never
  // hears the end; no_claim=that the HUD clears its own record on present (hud/CodePreview.swift)
  test('drawing another file ends a running drag, and the HUD hears that a redraw ended it', () => {
    // Arrange
    page = mountCodePage()
    page.dwCode(file())
    page.runFrames()
    mouse(find('.row[data-line="3"] .code'), 'mousedown', {
      button: 0,
      buttons: 1,
      clientX: 200,
      clientY: 50,
    })

    // Act
    page.dwCode(file({ id: 2, path: 'lib/Parser.php', text: 'x\ny\n' }))

    // Assert: redraw carries the outgoing file's request id, and a new drag carries the new file's
    expect(dragMessages(page)).toEqual([
      { type: 'drag', id: 1, active: true },
      { type: 'drag', id: 1, active: false, reason: 'redraw', selected: false },
    ])
  })

  // Value: protects=issue 20: drag messages carry dwCode's request id so a press and release still
  // queued from an earlier file are dropped by the HUD after present draws another file;
  // fails_when=drag messages omit `id`, or a redraw reports the new file's id instead of the old one;
  // no_claim=that the HUD drops mismatched ids (hud-unit U188, hud/CodePreview.swift)
  test('drag messages carry the request id of the file drawn, and redraw reports the outgoing file id', () => {
    // Arrange
    page = mountCodePage()
    page.dwCode(file({ id: 7 }))
    page.runFrames()

    // Act: start a drag on file 7, draw file 8, then drag and release on file 8
    mouse(find('.row[data-line="3"] .code'), 'mousedown', {
      button: 0,
      buttons: 1,
      clientX: 200,
      clientY: 50,
    })
    page.dwCode(file({ id: 8, path: 'lib/Parser.php', text: 'alpha\nbeta\n' }))
    page.runFrames()
    const code = find('.row[data-line="1"] .code')
    mouse(code, 'mousedown', { button: 0, buttons: 1, clientX: 200, clientY: 20 })
    window.getSelection()?.selectAllChildren(code)
    mouse(document, 'mouseup', { button: 0, buttons: 0, clientX: -40, clientY: 20 })

    // Assert
    expect(dragMessages(page)).toEqual([
      { type: 'drag', id: 7, active: true },
      { type: 'drag', id: 7, active: false, reason: 'redraw', selected: false },
      { type: 'drag', id: 8, active: true },
      { type: 'drag', id: 8, active: false, reason: 'up', selected: true, x: -40, y: 20, text: 'alpha' },
    ])
  })

  // Value: protects=issue 20: a window blur while the primary button is still held does not end the
  // selection drag, so scrolling keeps running and the release still reports 'up' with the selection;
  // fails_when=a blur ends the drag prematurely (scroll stops and the release pins nothing);
  // no_claim=how WebKit delivers blur events on a non-activating panel
  test('a window blur during a held drag leaves the drag running, scrolling continues, and release still ends it as up', () => {
    // Arrange: 200 rows; a drag held 10 px above the lower edge of the code
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    const code = find('.row[data-line="3"] .code')
    mouse(code, 'mousedown', { button: 0, buttons: 1, clientX: 200, clientY: 50 })
    mouse(document, 'mousemove', { buttons: 1, clientX: 300, clientY: 752 })
    page.runFrames(0)
    const beforeBlur = scroller().scrollTop

    // Act: window blurs while button is still held, another frame runs, then release with text selected
    window.dispatchEvent(new Event('blur'))
    page.runFrames(1000 / 60)
    const afterBlur = scroller().scrollTop
    window.getSelection()?.selectAllChildren(code)
    mouse(document, 'mouseup', { button: 0, buttons: 0, clientX: -60, clientY: 50 })

    // Assert: scrolling kept advancing after blur, and only the release ended the drag
    expect(beforeBlur).toBeCloseTo(13.57, 1)
    expect(afterBlur).toBeCloseTo(27.14, 1)
    expect(dragMessages(page)).toEqual([
      { type: 'drag', id: 1, active: true },
      {
        type: 'drag',
        id: 1,
        active: false,
        reason: 'up',
        selected: true,
        x: -60,
        y: 50,
        text: `const row3 = '${'x'.repeat(260)}'`,
      },
    ])
  })

  // Value: protects=issue 12, engineering decision 4: once a move says no primary button is held, the
  // page scrolls the code no further, toward the edge the pointer was last near or any other;
  // fails_when=the drag loop keeps scrolling after such a move, or the move ends the drag (the release
  // that WebKit hands the page right after it would then pin nothing); no_claim=that WebKit reports the
  // buttons of a move (it reads them from AppKit's NSEvent.pressedMouseButtons when it hands the page
  // the event, not from the event)
  test('after a mouse move with no primary button held, ten frames scroll nothing and the drag stays open for its release', () => {
    // Arrange: 200 rows; a drag held 10 px above the lower edge of the code, for two frames
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    mouse(find('.row[data-line="3"] .code'), 'mousedown', {
      button: 0,
      buttons: 1,
      clientX: 200,
      clientY: 50,
    })
    mouse(document, 'mousemove', { buttons: 1, clientX: 300, clientY: 752 })
    page.runFrames(0)
    page.runFrames(1000 / 60)
    const beforeTheMove = scroller().scrollTop

    // Act: a move with no button held, still 10 px above the lower edge; ten frames pass
    mouse(document, 'mousemove', { buttons: 0, clientX: 300, clientY: 752 })
    for (let frame = 2; frame < 12; frame++) page.runFrames((frame * 1000) / 60)

    // Assert: two frames of 2 + 18 x 18 / 28 px, none after the move, and no end yet
    expect(beforeTheMove).toBeCloseTo(27.14, 1)
    expect(scroller().scrollTop).toBe(beforeTheMove)
    expect(dragMessages(page)).toEqual([{ type: 'drag', id: 1, active: true }])
  })

  // Value: protects=issue 12, design decision 1, for a real hand: a selection dragged out of the preview
  // and let go while the pointer still moves pins the preview. WebKit hands the page the last move after
  // the button is up, so it reads as no button held, and the release follows 0 to 4 ms later;
  // fails_when=that move ends the drag ('nobutton'), so the release finds none and the preview closes
  // with the selection (seen in 7 of 9 releases with the real pointer); no_claim=the HUD's pin and
  // Command-C (hud-preview-check W37)
  test('a move with no button held, then the release, ends the drag once, as a release with text selected', () => {
    // Arrange: a drag over the code cell's text
    page = mountCodePage()
    page.dwCode(file())
    page.runFrames()
    const code = find('.row[data-line="3"] .code')
    mouse(code, 'mousedown', { button: 0, buttons: 1, clientX: 200, clientY: 50 })
    mouse(document, 'mousemove', { buttons: 1, clientX: 200, clientY: 120 })
    window.getSelection()?.selectAllChildren(code)

    // Act: the last move, read after the button went up, then the release
    mouse(document, 'mousemove', { buttons: 0, clientX: 200, clientY: 140 })
    mouse(document, 'mouseup', { button: 0, buttons: 0, clientX: 200, clientY: 140 })

    // Assert
    expect(dragMessages(page)).toEqual([
      { type: 'drag', id: 1, active: true },
      { type: 'drag', id: 1, active: false, reason: 'up', selected: true, x: 200, y: 140, text: 'three' },
    ])
  })

  // Value: protects=issue 12, decision from the review of the pull request: the HUD decides whether a
  // release outside the preview keeps its selection from where the button was let go, not from where the
  // pointer is when the message arrives, and gives the selection Command-C with the text the release left,
  // not 60 ms later with the page's own selection report; fails_when=the end of a release lacks its place
  // (`x`, `y`, the mouseup's) or its text, or another end (redraw, a lost release) carries a place
  // the HUD would take for a release's; why_new=the cases above read only whether text is selected;
  // seam=none: the page's own listeners, `dwCode` and `dwEndDrag`; no_claim=what the HUD makes of the
  // place (hud-unit U103 and U104, hud-preview-check W41)
  test('the end of a release says where the button was let go and the text it left; a redraw and a lost release say no place', () => {
    // Arrange
    page = mountCodePage()
    page.dwCode(file())
    page.runFrames()
    const press = () =>
      mouse(find('.row[data-line="3"] .code'), 'mousedown', {
        button: 0,
        buttons: 1,
        clientX: 200,
        clientY: 50,
      })

    // Act: a release 100 px left of the view with the code cell's text selected; then a drag ended by
    // another file drawn, and one ended by the HUD as a lost release
    press()
    window.getSelection()?.selectAllChildren(find('.row[data-line="3"] .code'))
    mouse(document, 'mouseup', { button: 0, buttons: 0, clientX: -100, clientY: 47 })
    window.getSelection()?.removeAllRanges()
    press()
    page.dwCode(file({ id: 2 }))
    press()
    page.dwEndDrag('nobutton')

    // Assert
    expect(dragMessages(page)).toEqual([
      { type: 'drag', id: 1, active: true },
      { type: 'drag', id: 1, active: false, reason: 'up', selected: true, x: -100, y: 47, text: 'three' },
      { type: 'drag', id: 1, active: true },
      { type: 'drag', id: 1, active: false, reason: 'redraw', selected: false },
      { type: 'drag', id: 2, active: true },
      { type: 'drag', id: 2, active: false, reason: 'nobutton', selected: false },
    ])
  })

  // Value: protects=a release that never comes after a move with no button held (the button let go over
  // another app) still ends the drag: the HUD's dwEndDrag does it 0.3 s later; fails_when=the drag waits
  // for a release for ever after such a move, and the HUD never hears it end; no_claim=when the HUD calls
  // it (hud-unit U98 and U99, hud-preview-check W34)
  test('dwEndDrag ends a drag that saw a move with no button held, as a lost release', () => {
    // Arrange: a drag, then a move with no button held
    page = mountCodePage()
    page.dwCode(file())
    page.runFrames()
    mouse(find('.row[data-line="3"] .code'), 'mousedown', {
      button: 0,
      buttons: 1,
      clientX: 200,
      clientY: 50,
    })
    mouse(document, 'mousemove', { buttons: 0, clientX: 200, clientY: 120 })

    // Act
    page.dwEndDrag('nobutton')

    // Assert
    expect(dragMessages(page)).toEqual([
      { type: 'drag', id: 1, active: true },
      { type: 'drag', id: 1, active: false, reason: 'nobutton', selected: false },
    ])
  })

  // Value: protects=a selection drag whose release never reached the page (the button let go over another
  // app, with no move over the page after it) stops scrolling once the HUD ends it; fails_when=the page
  // has no dwEndDrag, posts no end with the HUD's reason, or its drag loop scrolls on; no_claim=when the
  // HUD calls it (hud-unit U98 and U99, hud-preview-check W34)
  test('dwEndDrag ends a running drag: the HUD hears why, and the page scrolls no further', () => {
    // Arrange: 200 rows; a drag held 10 px above the lower edge of the code, for two frames
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    mouse(find('.row[data-line="3"] .code'), 'mousedown', {
      button: 0,
      buttons: 1,
      clientX: 200,
      clientY: 50,
    })
    mouse(document, 'mousemove', { buttons: 1, clientX: 300, clientY: 752 })
    page.runFrames(0)
    page.runFrames(1000 / 60)
    const beforeTheEnd = scroller().scrollTop

    // Act: the HUD ends the drag; ten more frames
    page.dwEndDrag('nobutton')
    for (let frame = 2; frame < 12; frame++) page.runFrames((frame * 1000) / 60)

    // Assert: two frames of 2 + 18 x 18 / 28 px, and none after the end
    expect(dragMessages(page)).toEqual([
      { type: 'drag', id: 1, active: true },
      { type: 'drag', id: 1, active: false, reason: 'nobutton', selected: false },
    ])
    expect(beforeTheEnd).toBeCloseTo(27.14, 1)
    expect(scroller().scrollTop).toBe(beforeTheEnd)
  })

  // Value: protects=issue 12, criterion 2: with the button held and the pointer still 10 px inside an
  // edge of the code, the page scrolls 300 px or more in 1 s toward that edge (right, down, up, and up
  // under a note row, whose 20 px the code's top starts below), and stops within one frame once the
  // pointer is 40 px inside; fails_when=nothing scrolls while the pointer is inside the view (cause 1),
  // the speed is under 300 px a second there, a frame scrolls after the pointer left the band, the frames
  // are not scaled by the time between them, or the note row's 20 px are left out of the code's top;
  // why_new=no other case drags in a file shown under a note row; seam=none;
  // no_claim=the browser's clamping to the scroll range (jsdom clamps nothing and lays nothing out:
  // its view is 1024 x 768 CSS px, and its number cells end at 0), and the selection's extension
  // (jsdom has no caretRangeFromPoint: the on-screen case W23)
  test.each([
    {
      edge: 'right',
      note: null,
      held: [1014, 300],
      inside: [984, 300],
      axis: 'scrollLeft',
      from: 0,
      to: 814.29,
    },
    {
      edge: 'bottom',
      note: null,
      held: [300, 752],
      inside: [300, 722],
      axis: 'scrollTop',
      from: 0,
      to: 814.29,
    },
    {
      edge: 'top',
      note: null,
      held: [300, 16],
      inside: [300, 46],
      axis: 'scrollTop',
      from: 2000,
      to: 1185.71,
    },
    {
      edge: 'top, under a note,',
      note: 'この行はファイルにありません（全 200 行）',
      held: [300, 36],
      inside: [300, 66],
      axis: 'scrollTop',
      from: 2000,
      to: 1185.71,
    },
  ] as const)(
    'held 10 px inside the $edge edge of the code for 1 s the page scrolls 814 px toward it, and stops within a frame 40 px inside',
    ({ note, held, inside, axis, from, to }) => {
      // Arrange: 200 rows wider than the view, the view at `from`; the note row, when there is one, over the code.
      // The press lies more than 28 px inside every edge, under the note too: each edge is armed
      page = mountCodePage()
      page.dwCode(file({ text: WIDE_ROWS, open: [1, 25], note }))
      page.runFrames()
      scroller()[axis] = from
      mouse(find('.row[data-line="3"] .code'), 'mousedown', {
        button: 0,
        buttons: 1,
        clientX: 200,
        clientY: 100,
      })

      // Act: the pointer still at 10 px inside the edge for 60 frames of 1/60 s
      mouse(document, 'mousemove', { buttons: 1, clientX: held[0], clientY: held[1] })
      for (let frame = 0; frame < 60; frame++) page.runFrames((frame * 1000) / 60)
      const afterOneSecond = scroller()[axis]
      // Act: the pointer moves to 40 px inside the edge; three more frames
      mouse(document, 'mousemove', { buttons: 1, clientX: inside[0], clientY: inside[1] })
      page.runFrames(1000)
      const nextFrame = scroller()[axis]
      page.runFrames(1000 + 1000 / 60)
      page.runFrames(1000 + 2000 / 60)
      const twoFramesLater = scroller()[axis]

      // Assert: 60 frames of 2 + 18 x 18 / 28 px, at least the 300 px of the criterion
      expect(afterOneSecond).toBeCloseTo(to, 1)
      expect([nextFrame, twoFramesLater]).toEqual([afterOneSecond, afterOneSecond])
    },
  )

  // Value: protects=after a pause in painting (a busy machine, a panel that was covered) the code moves on
  // by at most two frames' worth in one frame, and does not jump; fails_when=a frame scrolls by more than
  // two frames' worth, or the frames are not scaled by the time between them; no_claim=how often WebKit
  // paints a panel that is covered
  test('a frame that comes 1 s after the one before scrolls two frames’ worth, not more', () => {
    // Arrange: 200 rows, the view at the top, a drag held 10 px above the lower edge of the code
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    mouse(find('.row[data-line="3"] .code'), 'mousedown', {
      button: 0,
      buttons: 1,
      clientX: 200,
      clientY: 50,
    })
    mouse(document, 'mousemove', { buttons: 1, clientX: 300, clientY: 752 })

    // Act: a first frame, then the next one 1 s later
    page.runFrames(0)
    const afterFirstFrame = scroller().scrollTop
    page.runFrames(1000)
    const afterThePause = scroller().scrollTop

    // Assert: 2 + 18 x 18 / 28 px a frame; one frame, then two frames' worth
    expect(afterFirstFrame).toBeCloseTo(13.57, 1)
    expect(afterThePause).toBeCloseTo(40.71, 1)
  })

  // Value: protects=a click on a row near the top or bottom of the view, or on the first characters of a
  // line, leaves the code where it is: a press that does not move is no drag toward an edge;
  // fails_when=the page scrolls from the press on, before the pointer has moved, or the HUD hears of the
  // drag only once the pointer moves (the preview would not be held from the press); no_claim=WebKit's own
  // selection of a word or a line on a click
  test('a press 10 px above the lower edge of the code with no move scrolls nothing over 10 frames, and the HUD hears of the drag at once', () => {
    // Arrange: 200 rows, the view at the top
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()

    // Act: a press on row 3's code cell, 10 px above the lower edge of the code; ten frames, no move
    mouse(find('.row[data-line="3"] .code'), 'mousedown', {
      button: 0,
      buttons: 1,
      clientX: 300,
      clientY: 752,
    })
    for (let frame = 0; frame < 10; frame++) page.runFrames((frame * 1000) / 60)

    // Assert
    expect(dragMessages(page)).toEqual([{ type: 'drag', id: 1, active: true }])
    expect(scroller().scrollTop).toBe(0)
  })

  // Value: protects=a press that wobbles by a pixel or three scrolls nothing, and a drag scrolls once the
  // pointer has moved 4 px from the press; fails_when=a move under 4 px starts the scroll, or a move of
  // 4 px or more does not; why_new=the case above holds the pointer still; seam=none: the page's own
  // listeners and frames, run by hand; no_claim=what WebKit selects meanwhile (jsdom selects nothing).
  // The press lies 2 px above the lower edge, so that edge is not armed (an armed edge needs a press
  // 40 px inside, out of reach of a 4 px move) and the move takes the pointer past the edge, where such
  // an edge pulls: only the 4 px decide
  test.each([
    { moved: 3, to: [300, 763], scrollTop: 0 },
    { moved: 5, to: [300, 765], scrollTop: 39.29 },
  ] as const)(
    'a press 2 px above the lower edge of the code moved $moved px down past it scrolls $scrollTop px down over 10 frames',
    ({ to, scrollTop }) => {
      // Arrange: 200 rows, the view at the top, a press 2 px above the lower edge of the code
      page = mountCodePage()
      page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
      page.runFrames()
      mouse(find('.row[data-line="3"] .code'), 'mousedown', {
        button: 0,
        buttons: 1,
        clientX: 300,
        clientY: 760,
      })

      // Act: the move down past the edge; ten frames of 1/60 s
      mouse(document, 'mousemove', { buttons: 1, clientX: to[0], clientY: to[1] })
      for (let frame = 0; frame < 10; frame++) page.runFrames((frame * 1000) / 60)

      // Assert: 10 frames of 2 + 3 x 18 / 28 px once the move counts (the pointer 3 px past the edge)
      expect(scroller().scrollTop).toBeCloseTo(scrollTop, 1)
    },
  )
})

describe('a frame left over from an earlier drag', () => {
  // Value: protects=a press that has not moved 4 px scrolls nothing, also when a frame of the drag before it is
  // still asked for and runs after the new press; fails_when=that frame scrolls for the new press and asks for
  // more, so a click near an edge right after a drag scrolls the code; why_new=the threshold's other cases
  // start from a page with no frame waiting; seam=none: the page's own listeners and frames, run by hand
  // (`page.frames` holds the frames asked for and not run); no_claim=how often a real frame is left over
  test('a frame left from an earlier drag scrolls nothing for a press moved 3 px, asks for no other, and a move of 5 px then scrolls', () => {
    // Arrange: 200 rows, the view at the top; drag A, from the middle of the code to 10 px above the lower
    // edge, released with its frame still asked for
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    mouse(find('.row[data-line="3"] .code'), 'mousedown', {
      button: 0,
      buttons: 1,
      clientX: 200,
      clientY: 100,
    })
    mouse(document, 'mousemove', { buttons: 1, clientX: 200, clientY: 752 })
    mouse(document, 'mouseup', { button: 0, buttons: 0, clientX: 200, clientY: 752 })
    const leftOver = page.frames.length
    // Press B 2 px above the lower edge, and a move of 3 px down past it
    mouse(find('.row[data-line="3"] .code'), 'mousedown', {
      button: 0,
      buttons: 1,
      clientX: 300,
      clientY: 760,
    })
    mouse(document, 'mousemove', { buttons: 1, clientX: 300, clientY: 763 })

    // Act: the frame that was left runs; then a move of 5 px from the press, and ten frames
    page.runFrames(0)
    const afterTheLeftOver = [scroller().scrollTop, page.frames.length]
    mouse(document, 'mousemove', { buttons: 1, clientX: 300, clientY: 765 })
    for (let frame = 1; frame <= 10; frame++) page.runFrames((frame * 1000) / 60)

    // Assert: 10 frames of 2 + 3 x 18 / 28 px once the move counts (the pointer 3 px past the edge)
    expect(leftOver).toBe(1)
    expect(afterTheLeftOver).toEqual([0, 0])
    expect(scroller().scrollTop).toBeCloseTo(39.29, 1)
  })
})

describe('a drag that begins inside the band of an edge: the edge pulls only once the drag came from farther inside', () => {
  /**
   * Hand the page a drag the way a hand moves: steps of `step` CSS px from where the pointer is, three
   * frames of 1/60 s after each.
   *
   * @returns The time of the last frame run, in ms.
   */
  function dragInSteps(
    from: [number, number],
    step: [number, number],
    steps: number,
    startAt: number,
  ): number {
    let now = startAt
    for (let n = 1; n <= steps; n++) {
      mouse(document, 'mousemove', {
        buttons: 1,
        clientX: from[0] + step[0] * n,
        clientY: from[1] + step[1] * n,
      })
      for (let frame = 0; frame < 3; frame++) {
        page.runFrames(now)
        now += 1000 / 60
      }
    }
    return now
  }

  /** Press the primary button on row 3's code cell at a place of the view. */
  const press = (x: number, y: number) =>
    mouse(find('.row[data-line="3"] .code'), 'mousedown', { button: 0, buttons: 1, clientX: x, clientY: y })

  // Value: protects=issue 12, decision from the pre-landing review: a selection dragged sideways inside the
  // first visible row scrolls nothing, as on main (the defect: with the real pointer the first visible row
  // went from 286 to 207 in about 1.4 s); fails_when=the top edge pulls while the drag never left its band,
  // so the code scrolls up under a selection of one row; why_new=every earlier drag case pressed outside the
  // bands; seam=none: the page's own listeners and frames, the frames run by hand; no_claim=what WebKit
  // selects meanwhile (jsdom selects nothing), and where the rows lie (jsdom lays nothing out: the first
  // visible row's middle is 16 px down, 10 px under the 6 px band)
  test('a drag 100 px to the right inside the first visible row scrolls nothing over 60 frames', () => {
    // Arrange: 200 rows, scrolled 2000 px down; a press in the middle of the first visible row
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    scroller().scrollTop = 2000
    press(200, 16)

    // Act: twenty steps of 5 px to the right, in the same row
    dragInSteps([200, 16], [5, 0], 20, 0)

    // Assert
    expect(scroller().scrollTop).toBe(2000)
  })

  // Value: protects=the same for the last visible row: a selection dragged sideways in it scrolls nothing
  // (about 73 rows down with the real pointer); fails_when=the bottom edge pulls while the drag never left
  // its band; why_new=as above, for the bottom edge; seam=as above; no_claim=as above (the last visible
  // row's middle is 752 px down, 10 px over the lower 6 px band of a view 768 px high)
  test('a drag 100 px to the right inside the last visible row scrolls nothing over 60 frames', () => {
    // Arrange: 200 rows, the view at the top; a press in the middle of the last visible row
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    press(200, 752)

    // Act: twenty steps of 5 px to the right, in the same row
    dragInSteps([200, 752], [5, 0], 20, 0)

    // Assert
    expect(scroller().scrollTop).toBe(0)
  })

  // Value: protects=a drag begun in the first visible row that goes down into the code and comes back up
  // into that row scrolls up as any drag toward the top does: the top edge is armed once the pointer was
  // farther than 40 px under it (it goes to 94 px); fails_when=the row scrolls before the pointer left it, or an edge once
  // armed does not pull; why_new=the cases above never leave the band; seam=as above; no_claim=as above
  test('a drag from the first visible row down out of its band and back into it scrolls up, and not before', () => {
    // Arrange: 200 rows, scrolled 2000 px down; a press in the first visible row, dragged 50 px right in it
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    scroller().scrollTop = 2000
    press(200, 16)
    const inTheRow = dragInSteps([200, 16], [5, 0], 10, 0)
    const beforeLeaving = scroller().scrollTop

    // Act: down to 100 px from the top (out of the band) and back to the first row; 60 frames there
    mouse(document, 'mousemove', { buttons: 1, clientX: 250, clientY: 100 })
    page.runFrames(inTheRow)
    mouse(document, 'mousemove', { buttons: 1, clientX: 250, clientY: 16 })
    for (let frame = 1; frame <= 60; frame++) page.runFrames(inTheRow + (frame * 1000) / 60)

    // Assert: 60 frames of 2 + 18 x 18 / 28 px up, the pointer 18 px into the armed band
    expect(beforeLeaving).toBe(2000)
    expect(scroller().scrollTop).toBeCloseTo(1185.71, 1)
  })

  // Value: protects=a drag begun in the first visible row that goes on above the code (onto the 6 px strip,
  // the note, the header, out of the panel) still scrolls up, gently near the edge: the band of an edge that
  // is not armed begins past the edge, 2 px a frame just past it, 20 at 28 px past it; fails_when=the top edge that is
  // not armed pulls nothing past it, or pulls as an armed one (20 px a frame at the edge already);
  // why_new=the cases above stay inside the code; seam=as above; no_claim=what WebKit's own autoscroll adds
  // outside the view (jsdom has none)
  test('a drag from the first visible row to 14 px above the code scrolls up 11 px a frame', () => {
    // Arrange: 200 rows, scrolled 2000 px down; a press in the first visible row
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    scroller().scrollTop = 2000
    press(200, 16)

    // Act: the pointer to 14 px above the top edge of the code, without leaving the band downward; 60 frames
    mouse(document, 'mousemove', { buttons: 1, clientX: 200, clientY: -8 })
    for (let frame = 0; frame < 60; frame++) page.runFrames((frame * 1000) / 60)

    // Assert: 60 frames of 2 + 14 x 18 / 28 px
    expect(scroller().scrollTop).toBeCloseTo(1340, 1)
  })

  // Value: protects=issue 12, decision 4 from the pre-landing review: a selection dragged sideways in the second
  // visible row, whose middle lies 2 px under the top band's inner line (28 px inside), and wobbling 2 px across
  // that line and back, scrolls nothing: an edge is armed only 40 px inside, 12 px past where its band begins;
  // fails_when=the edge is armed at the band's own line, so a 2 px wobble arms it and the row then scrolls
  // 2.6 px a frame, about eight rows a second; why_new=the cases of the first visible row press in that row or far inside;
  // seam=none: the page's own listeners and frames, run by hand; no_claim=what WebKit selects meanwhile
  test('a sideways drag 27 px under the top edge that wobbles to 29 px and back scrolls nothing over 60 frames', () => {
    // Arrange: 200 rows, scrolled 2000 px down; a press 27 px under the top edge of the code (y 33)
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    scroller().scrollTop = 2000
    press(200, 33)

    // Act: to 29 px under the edge, 5 px right, and back to 27 px, 5 px further; 60 frames
    mouse(document, 'mousemove', { buttons: 1, clientX: 205, clientY: 35 })
    page.runFrames(0)
    mouse(document, 'mousemove', { buttons: 1, clientX: 210, clientY: 33 })
    for (let frame = 1; frame <= 60; frame++) page.runFrames((frame * 1000) / 60)

    // Assert
    expect(scroller().scrollTop).toBe(2000)
  })

  // Value: protects=the same for a hand: a selection dragged to the right along the middle of the second
  // visible row, each step 3 px up or down, scrolls nothing; fails_when=as above, the wobble arms the top edge;
  // why_new=the case above wobbles once; seam=as above; no_claim=as above
  test('a drag to the right along the second visible row whose steps wobble 3 px up and down scrolls nothing', () => {
    // Arrange: 200 rows, scrolled 2000 px down; a press in the middle of the second visible row (y 36)
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    scroller().scrollTop = 2000
    press(200, 36)

    // Act: twenty steps of 5 px to the right, at 39 and 33 px down by turns (the last at 33, in the band); 60 frames
    let now = 0
    for (let n = 1; n <= 20; n++) {
      mouse(document, 'mousemove', { buttons: 1, clientX: 200 + 5 * n, clientY: n % 2 === 1 ? 39 : 33 })
      for (let frame = 0; frame < 3; frame++) {
        page.runFrames(now)
        now += 1000 / 60
      }
    }

    // Assert
    expect(scroller().scrollTop).toBe(2000)
  })

  // Value: protects=issue 12, decision 4 from the pre-landing review: the depth that arms the top edge is
  // 40 px, on both sides: a press 41 px under the edge dragged up into the band scrolls up as an armed edge
  // does, and one 39 px under it does not; fails_when=the edge is armed nearer than 40 px (a press at 39 px
  // scrolls), or farther (a press at 41 px does not); why_new=a mutation read found the top's arming depth
  // unpinned (14, 26 and 30 px survived); seam=as above; no_claim=as above
  test.each([
    { inside: 41, y: 47, scrollTop: 1185.71 },
    { inside: 39, y: 45, scrollTop: 2000 },
  ])(
    'a press $inside px under the top edge dragged up into the band leaves scrollTop at $scrollTop after 60 frames',
    ({ y, scrollTop }) => {
      // Arrange: 200 rows, scrolled 2000 px down; the press
      page = mountCodePage()
      page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
      page.runFrames()
      scroller().scrollTop = 2000
      press(200, y)

      // Act: up to 10 px under the top edge, 18 px into the band; 60 frames
      mouse(document, 'mousemove', { buttons: 1, clientX: 200, clientY: 16 })
      for (let frame = 0; frame < 60; frame++) page.runFrames((frame * 1000) / 60)

      // Assert: an armed edge pulls 2 + 18 x 18 / 28 px a frame there; one that is not, nothing
      expect(scroller().scrollTop).toBeCloseTo(scrollTop, 1)
    },
  )

  // Value: protects=the same depth for the bottom edge: a press 41 px above it dragged down into the band
  // scrolls down, one 39 px above it does not; fails_when=as above, for the bottom; why_new=only the bottom's
  // 29 px was pinned before; seam=as above; no_claim=as above
  test.each([
    { inside: 41, y: 721, scrollTop: 814.29 },
    { inside: 39, y: 723, scrollTop: 0 },
  ])(
    'a press $inside px above the lower edge dragged down into the band leaves scrollTop at $scrollTop after 60 frames',
    ({ y, scrollTop }) => {
      // Arrange: 200 rows, the view at the top; the press
      page = mountCodePage()
      page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
      page.runFrames()
      press(200, y)

      // Act: down to 10 px above the lower edge, 18 px into the band; 60 frames
      mouse(document, 'mousemove', { buttons: 1, clientX: 200, clientY: 752 })
      for (let frame = 0; frame < 60; frame++) page.runFrames((frame * 1000) / 60)

      // Assert
      expect(scroller().scrollTop).toBeCloseTo(scrollTop, 1)
    },
  )

  // Value: protects=issue 12, decision 4 from the pre-landing review: a selection along the first pixel row of
  // the first visible row (the pointer exactly on the code's top edge) scrolls nothing; fails_when=an edge
  // that is not armed pulls on the edge itself (2 px a frame); why_new=the cases of the first visible row hold the pointer
  // inside the row or well past the edge; seam=as above; no_claim=as above
  test('a drag to the right along the top edge of the code itself scrolls nothing over 60 frames', () => {
    // Arrange: 200 rows, scrolled 2000 px down; a press on the code's top edge (y 6)
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    scroller().scrollTop = 2000
    press(200, 6)

    // Act: twenty steps of 5 px to the right, on the edge
    dragInSteps([200, 6], [5, 0], 20, 0)

    // Assert
    expect(scroller().scrollTop).toBe(2000)
  })

  // Value: protects=the wobble across the band's inner line arms no edge at the bottom and at the left either:
  // a drag along the row before the last, and one down the first characters in view, each wobbling 2 px across
  // the line 28 px inside, scroll nothing; fails_when=the bottom or the left edge is armed at its band's own
  // line; why_new=the cases above wobble at the top; seam=as above; no_claim=as above (jsdom's number cells
  // end at 0: the code's left edge is the view's)
  test.each([
    {
      edge: 'bottom',
      at: [200, 735],
      steps: [
        [205, 733],
        [210, 735],
      ],
      axis: 'scrollTop',
      from: 0,
    },
    {
      edge: 'left',
      at: [27, 300],
      steps: [
        [29, 305],
        [27, 310],
      ],
      axis: 'scrollLeft',
      from: 300,
    },
    {
      edge: 'right',
      at: [997, 300],
      steps: [
        [995, 305],
        [997, 310],
      ],
      axis: 'scrollLeft',
      from: 300,
    },
  ] as const)(
    'a drag 27 px inside the $edge edge that wobbles to 29 px and back scrolls nothing over 60 frames',
    ({ at, steps, axis, from }) => {
      // Arrange: 200 rows wider than the view, at `from`; the press 27 px inside the edge
      page = mountCodePage()
      page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
      page.runFrames()
      scroller()[axis] = from
      press(at[0], at[1])

      // Act: to 29 px inside and back to 27 px, 5 px along the edge each time; 60 frames
      mouse(document, 'mousemove', { buttons: 1, clientX: steps[0][0], clientY: steps[0][1] })
      page.runFrames(0)
      mouse(document, 'mousemove', { buttons: 1, clientX: steps[1][0], clientY: steps[1][1] })
      for (let frame = 1; frame <= 60; frame++) page.runFrames((frame * 1000) / 60)

      // Assert
      expect(scroller()[axis]).toBe(from)
    },
  )

  // Value: protects=the left edge is armed by a press in the middle of the code, so a selection dragged from
  // there to the code's left edge scrolls left at the band's speed; fails_when=the left edge is never armed
  // (the drag would scroll left only past the number cells); why_new=only the left edge's side that is not
  // armed had a case, and W23 passes either way (it drags onto the number cells); seam=as above; no_claim=as
  // above
  test('a drag from the middle of the code to 10 px right of its left edge scrolls left 814 px in 60 frames', () => {
    // Arrange: 200 rows wider than the view, scrolled 2000 px right; a press in the middle of the code
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    scroller().scrollLeft = 2000
    press(500, 300)

    // Act: to 10 px right of the left edge, 18 px into the band; 60 frames
    mouse(document, 'mousemove', { buttons: 1, clientX: 10, clientY: 300 })
    for (let frame = 0; frame < 60; frame++) page.runFrames((frame * 1000) / 60)

    // Assert: 60 frames of 2 + 18 x 18 / 28 px
    expect(scroller().scrollLeft).toBeCloseTo(1185.71, 1)
  })

  // Value: protects=the right edge stays unarmed for a press in its band: a selection dragged to the left from
  // the last characters in view leaves the view where it is; fails_when=the right edge pulls though the drag
  // never came from farther inside (dragScrollStep ignoring `armed.right` failed no case before);
  // why_new=only the right edge's armed side had a case; seam=as above; no_claim=as above
  test('a drag to the left from 10 px inside the right edge of the code keeps scrollLeft', () => {
    // Arrange: 200 rows wider than the view, scrolled 300 px right; a press 10 px inside the right edge
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    scroller().scrollLeft = 300
    press(1014, 300)

    // Act: twenty steps of 5 px to the left, in the same row
    dragInSteps([1014, 300], [-5, 0], 20, 0)

    // Assert
    expect(scroller().scrollLeft).toBe(300)
  })

  // Value: protects=a selection dragged to the right from the first characters of a line in a view scrolled
  // to the right leaves the view where it is: the left band holds those characters, and the drag never came
  // from farther right; fails_when=the left edge pulls while the drag never left its band, so the code
  // scrolls left under the selection; why_new=the cases above are about rows; seam=as above; no_claim=as
  // above (jsdom's number cells end at 0, so the code's left edge is the view's)
  test('a drag to the right from the first characters in view of a row scrolled 300 px right keeps scrollLeft', () => {
    // Arrange: 200 rows wider than the view, scrolled 300 px right; a press 10 px right of the code's left edge
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    scroller().scrollLeft = 300
    press(10, 300)

    // Act: twenty steps of 5 px to the right, in the same row
    dragInSteps([10, 300], [5, 0], 20, 0)

    // Assert
    expect(scroller().scrollLeft).toBe(300)
  })

  test('dwStopDragScroll stops drag scrolling immediately while keeping the drag alive for a subsequent mouseup', () => {
    // Arrange: 200 rows, drag moving down into the bottom band so it scrolls
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    press(200, 300)
    mouse(document, 'mousemove', { buttons: 1, clientX: 200, clientY: 752 })
    page.runFrames(0)
    page.runFrames(16.7)
    const afterStart = scroller().scrollTop

    // Act: HUD pauses scroll on first sight of button-up, frames run, then real mouseup arrives
    page.dwStopDragScroll()
    for (let frame = 2; frame <= 20; frame++) page.runFrames((frame * 1000) / 60)
    const afterPause = scroller().scrollTop
    mouse(document, 'mouseup', { button: 0, clientX: -100, clientY: 752 })

    // Assert: scrolling stopped right away, and mouseup still emitted the 'up' end message
    expect(afterStart).toBeGreaterThan(0)
    expect(afterPause).toBe(afterStart)
    expect(dragMessages(page).at(-1)).toMatchObject({ type: 'drag', active: false, reason: 'up' })
  })
})

describe('accessibility, overflow cue, and row cap', () => {
  test('code view sets region role, file aria-label, aria-current on linked rows, and status role on notices and notes', () => {
    // Arrange
    page = mountCodePage()

    // Act: draw code with linked lines and a note
    page.dwCode(file({ path: 'src/board/Board.tsx', lines: [2, 3], note: 'note text' }))
    const codeRegion = [find('#rows').getAttribute('role'), find('#rows').getAttribute('aria-label')]
    const linkedCurrent = findAll('.row.linked').map((row) => row.getAttribute('aria-current'))
    const unlinkedCurrent = findAll('.row:not(.linked)').map((row) => row.getAttribute('aria-current'))
    const noteRole = find('#note').getAttribute('role')

    // Act: switch to a notice
    page.dwCode(file({ text: '', open: [1, 2], notice: ['title', 'hint'], note: null }))
    const noticeRegion = [find('#rows').getAttribute('role'), find('#rows').getAttribute('aria-label')]

    // Assert
    expect(codeRegion).toEqual(['region', 'src/board/Board.tsx'])
    expect(linkedCurrent).toEqual(['location', 'location'])
    expect(unlinkedCurrent.every((value) => value === null)).toBe(true)
    expect(noteRole).toBe('status')
    expect(noticeRegion).toEqual(['status', null])
  })

  test('toggles has-overflow-right class based on horizontal scroll overflow', () => {
    // Arrange
    page = mountCodePage()
    Object.defineProperty(scroller(), 'scrollWidth', { configurable: true, value: 1200 })
    Object.defineProperty(scroller(), 'clientWidth', { configurable: true, value: 600 })

    // Act: drawn at scrollLeft 0 -> overflows right; scrolled to the end -> cue clears
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    const atStart = document.body.classList.contains('has-overflow-right')
    scroller().scrollLeft = 600
    dispatchEvent(new Event('scroll'))
    const atEnd = document.body.classList.contains('has-overflow-right')

    // Assert
    expect(atStart).toBe(true)
    expect(atEnd).toBe(false)
  })

  test('caps DOM rows at 20,000 and adds a note when more rows are handed to dwCode directly', () => {
    // Arrange: 20,005 short lines
    page = mountCodePage()
    const huge = Array.from({ length: 20_005 }, (_, i) => `r${i}`).join('\n') + '\n'

    // Act
    page.dwCode(file({ text: huge, open: [1, 10] }))

    // Assert
    expect(findAll('.row')).toHaveLength(20_000)
    expect(document.getElementById('note')?.textContent).toBe(
      '先頭 20000 行まで表示しています（全 20005 行）',
    )
  })
})

describe('a selection drag follows the visible edges (clientWidth and clientHeight), not behind scroll bars', () => {
  /** Stand in for a 15 px vertical and 15 px horizontal scroll bar inside jsdom’s 1024 x 768 view. */
  function withScrollBars(clientWidth: number, clientHeight: number): void {
    const view = scroller()
    vi.spyOn(view, 'clientWidth', 'get').mockReturnValue(clientWidth)
    vi.spyOn(view, 'clientHeight', 'get').mockReturnValue(clientHeight)
  }

  // Value: protects=issue 18 comment: the right and lower drag-scroll bands measure from the document's
  // clientWidth and clientHeight rather than innerWidth and innerHeight, so a drag held inside the
  // visible edge scrolls even where innerWidth/innerHeight would place the pointer outside the 28 px band;
  // fails_when=codeArea reads innerWidth or innerHeight (a pointer 24 px inside clientWidth/clientHeight is
  // 39 px inside innerWidth/innerHeight and would scroll 0 px instead of 274.29 px);
  // why_new=jsdom leaves clientWidth and clientHeight at 0, so earlier cases fell back to innerWidth/innerHeight;
  // seam=vi.spyOn on scroller()'s clientWidth and clientHeight getters;
  // no_claim=whether a browser renders scroll bars when the stylesheet hides them
  test.each([
    {
      edge: 'right',
      held: [985, 300],
      inside: [969, 300],
      axis: 'scrollLeft',
    },
    {
      edge: 'bottom',
      held: [300, 723],
      inside: [300, 707],
      axis: 'scrollTop',
    },
  ] as const)(
    'with 15 px scroll bars (1009 x 753 in 1024 x 768), held 24 px inside the visible $edge edge scrolls 274 px in 1 s and stops 40 px inside',
    ({ held, inside, axis }) => {
      // Arrange: 200 wide rows; 15 px scroll bars shrink the visible edges to right 1009 and bottom 747
      page = mountCodePage()
      page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
      page.runFrames()
      withScrollBars(1009, 753)
      mouse(find('.row[data-line="3"] .code'), 'mousedown', {
        button: 0,
        buttons: 1,
        clientX: 200,
        clientY: 100,
      })

      // Act: hold 24 px inside the visible edge (4 px into its 28 px band, 39 px inside innerWidth/innerHeight) for 60 frames
      mouse(document, 'mousemove', { buttons: 1, clientX: held[0], clientY: held[1] })
      for (let frame = 0; frame < 60; frame++) page.runFrames((frame * 1000) / 60)
      const afterOneSecond = scroller()[axis]
      // Act: move to 40 px inside the visible edge; two more frames
      mouse(document, 'mousemove', { buttons: 1, clientX: inside[0], clientY: inside[1] })
      page.runFrames(1000)
      const nextFrame = scroller()[axis]
      page.runFrames(1000 + 1000 / 60)
      const frameAfter = scroller()[axis]

      // Assert: 60 frames of 2 + 4 x 18 / 28 px = 274.29 px, then stopped
      expect(afterOneSecond).toBeCloseTo(274.29, 1)
      expect([nextFrame, frameAfter]).toEqual([afterOneSecond, afterOneSecond])
    },
  )

  // Value: protects=issue 18 comment: arming depth (40 px inside) for the right and bottom edges also
  // counts from clientWidth and clientHeight, so a selection begun 39 px inside the visible edge stays
  // unarmed while one 41 px inside arms it; fails_when=armEdges reads innerWidth or innerHeight (a press
  // 39 px inside clientWidth/clientHeight is 54 px inside innerWidth/innerHeight and would wrongly arm);
  // why_new=earlier arming cases ran with clientWidth/clientHeight at 0;
  // seam=vi.spyOn on scroller()'s clientWidth and clientHeight getters;
  // no_claim=real browser scrollbar layout
  test.each([
    {
      edge: 'right',
      inside: 41,
      pressAt: [968, 300],
      dragTo: [999, 300],
      axis: 'scrollLeft',
      expected: 814.29,
    },
    { edge: 'right', inside: 39, pressAt: [970, 300], dragTo: [999, 300], axis: 'scrollLeft', expected: 0 },
    {
      edge: 'bottom',
      inside: 41,
      pressAt: [300, 706],
      dragTo: [300, 737],
      axis: 'scrollTop',
      expected: 814.29,
    },
    { edge: 'bottom', inside: 39, pressAt: [300, 708], dragTo: [300, 737], axis: 'scrollTop', expected: 0 },
  ] as const)(
    'with 15 px scroll bars, a press $inside px inside the visible $edge edge dragged to 10 px inside scrolls $expected px in 60 frames',
    ({ pressAt, dragTo, axis, expected }) => {
      // Arrange: 200 wide rows; 15 px scroll bars give visible right 1009 (arms < 969) and bottom 747 (arms < 707)
      page = mountCodePage()
      page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
      page.runFrames()
      withScrollBars(1009, 753)
      mouse(find('.row[data-line="3"] .code'), 'mousedown', {
        button: 0,
        buttons: 1,
        clientX: pressAt[0],
        clientY: pressAt[1],
      })

      // Act: drag to 10 px inside the visible edge (18 px into its band); 60 frames
      mouse(document, 'mousemove', { buttons: 1, clientX: dragTo[0], clientY: dragTo[1] })
      for (let frame = 0; frame < 60; frame++) page.runFrames((frame * 1000) / 60)

      // Assert
      expect(scroller()[axis]).toBeCloseTo(expected, 1)
    },
  )

  // Value: protects=issue 18 comment: while extending a selection during a scroll past the bottom-right
  // corner, caretRangeFromPoint is clamped inside clientWidth and clientHeight (not innerWidth/innerHeight),
  // so it never queries a point behind a scroll bar; fails_when=extendSelection receives area.right/bottom
  // from innerWidth/innerHeight (passing 1023, 761 instead of 1008, 746);
  // why_new=jsdom lacks caretRangeFromPoint so earlier cases skipped extendSelection;
  // seam=vi.spyOn on scroller()'s clientWidth/clientHeight and a stub document.caretRangeFromPoint;
  // no_claim=WebKit's own caret hit-testing
  test('a drag scrolled past the bottom-right corner clamps caretRangeFromPoint to clientWidth - 1 and clientHeight - 7', () => {
    // Arrange: 200 wide rows, a selection present, 15 px scroll bars (1009 x 753), and a caretRangeFromPoint spy
    page = mountCodePage()
    page.dwCode(file({ text: WIDE_ROWS, open: [1, 25] }))
    page.runFrames()
    withScrollBars(1009, 753)
    const code = find('.row[data-line="3"] .code')
    window.getSelection()?.selectAllChildren(code)
    const caretCalls: [number, number][] = []
    Object.defineProperty(document, 'caretRangeFromPoint', {
      configurable: true,
      value: (x: number, y: number) => {
        caretCalls.push([x, y])
        return null
      },
    })

    try {
      // Act: start a drag in the middle and drag far past the bottom-right corner for one frame
      mouse(code, 'mousedown', { button: 0, buttons: 1, clientX: 200, clientY: 100 })
      mouse(document, 'mousemove', { buttons: 1, clientX: 1100, clientY: 850 })
      page.runFrames(0)

      // Assert: clamped inside visible area (right = 1009 -> 1008, bottom = 753 - 6 = 747 -> 746)
      expect(caretCalls).toEqual([[1008, 746]])
    } finally {
      Reflect.deleteProperty(document, 'caretRangeFromPoint')
    }
  })
})

describe('the numbers the HUD sizes the panel by, as the stylesheet states them', () => {
  const css = styleOf(readText(CODE_PAGE))

  // Value: protects=a row is 20 px high in the font the HUD assumes, so the panel it sizes from N rows
  // (N x 20 + 12 CSS px) shows them whole; fails_when=the row height, line height or font changes,
  // or the rows' block gets another vertical padding or margin; no_claim=that a web view lays the
  // rows out that way (jsdom does not lay out; headless Chromium and Playwright's WebKit, run by hand
  // outside this suite, measured 20px rows and N x 20 + 12; the HUD's own web view was not tried)
  test('a row is 20px high, in 12.5px/20px monospace, and the rows sit between 6px and 6px', () => {
    // Arrange: the page's stylesheet

    // Act
    const root = declarationsOf(css, ':root')
    const row = declarationsOf(css, '.row')
    const cells = declarationsOf(css, '.num, .code')
    const rows = declarationsOf(css, '#rows')
    const body = declarationsOf(css, 'body')
    const code = declarationsOf(css, '.code')

    // Assert
    expect(row['height']).toBe('20px')
    expect(cells['height']).toBe('20px')
    expect(rows['padding']).toBe('6px 0')
    expect(rows['margin']).toBe('0')
    expect(body['font']).toBe('12.5px/20px ui-monospace, "SF Mono", Menlo, monospace')
    expect(code['tab-size']).toBe('4')
    expect(code['margin-right']).toBe('24px')
    expect(code['padding-right']).toBeUndefined()
    expect(row['white-space']).toBe('pre')
    expect(root['--bg']).toBe('#0d1117')
  })

  // Value: protects=the note row is at least 20 px high, fixed across the top, opaque and above the
  // number cells, wraps cleanly at narrow widths or high zoom, and the rows start under it
  test('the note row is fixed across the top, opaque, wraps cleanly, and the rows start under it', () => {
    // Arrange: the page's stylesheet

    // Act
    const root = declarationsOf(css, ':root')
    const note = declarationsOf(css, '#note')
    const num = declarationsOf(css, '.num')
    const rowsUnderNote = declarationsOf(css, '#note + #rows')

    // Assert
    expect(note['position']).toBe('fixed')
    expect([note['top'], note['left'], note['right']]).toEqual(['0', '0', '0'])
    expect(note['min-height']).toBe('20px')
    expect(note['white-space']).toBe('pre-wrap')
    expect(note['box-sizing']).toBe('border-box')
    expect(note['background']).toBe('var(--header-bg)')
    expect(root['--header-bg']).toBe('#161b22')
    expect(Number(note['z-index'])).toBeGreaterThan(Number(num['z-index']))
    expect(rowsUnderNote['margin-top']).toBe('var(--note-height, 20px)')
  })

  // Value: protects=the 6 px above the first row of the view and under its last row stay empty, so
  // a preview that opens on a row shows no cut edge of the row before it or after it;
  // fails_when=a band is removed, loses its height, its opaque page colour or its fixed place at
  // the view's edge, takes clicks, drops under the sticky number cells, covers the note, or does
  // not start under the note when there is one; no_claim=how the bands look in a web view
  test('the 6px above the first row and under the last row of the view are empty bands that take no click', () => {
    // Arrange: the page's stylesheet

    // Act
    const bands = declarationsOf(css, '#rows::before, #rows::after')
    const upper = declarationsOf(css, '#rows::before')
    const lower = declarationsOf(css, '#rows::after')
    const upperUnderNote = declarationsOf(css, '#note + #rows::before')
    const num = declarationsOf(css, '.num')
    const note = declarationsOf(css, '#note')

    // Assert
    expect(bands['content']).toBe('""')
    expect(bands['position']).toBe('fixed')
    expect([bands['left'], bands['right']]).toEqual(['0', '0'])
    expect(bands['height']).toBe('6px')
    expect(bands['background']).toBe('var(--bg)')
    expect(bands['pointer-events']).toBe('none')
    expect(Number(bands['z-index'])).toBeGreaterThan(Number(num['z-index']))
    expect(Number(bands['z-index'])).toBeLessThan(Number(note['z-index']))
    expect(upper['top']).toBe('0')
    expect(lower['bottom']).toBe('0')
    expect(upperUnderNote['top']).toBe('var(--note-height, 20px)')
  })

  // Value: protects=a notice uses 20 px line height in the system font and wraps inside narrow panels
  test('a notice uses 13px/20px system font, wraps inside the panel, and uses #e6edf3 then #8b949e', () => {
    // Arrange: the page's stylesheet

    // Act
    const root = declarationsOf(css, ':root')
    const row = declarationsOf(css, '.notice-row')
    const title = declarationsOf(css, '.notice-title')
    const hint = declarationsOf(css, '.notice-hint')
    const noticeRows = declarationsOf(css, '#rows.is-notice')

    // Assert
    expect(row['min-height']).toBe('20px')
    expect(row['font']).toBe('13px/20px -apple-system, "Hiragino Sans", sans-serif')
    expect(row['white-space']).toBe('pre-wrap')
    expect(noticeRows['width']).toBe('100%')
    expect([title['color'], hint['color']]).toEqual(['var(--fg-strong)', 'var(--muted)'])
    expect([root['--fg-strong'], root['--muted']]).toEqual(['#e6edf3', '#8b949e'])
  })

  // Value: protects=a selection (and Command-C) never holds a row number: the number cell cannot be
  // selected, by the unprefixed property and the -webkit- one both, as the page's contract asks;
  // fails_when=either declaration is removed, or the number cell becomes selectable text;
  // no_claim=that a selection is free of the number in a web view (headless Chromium and Playwright's
  // WebKit, run by hand outside this suite, returned the code lines only; the HUD's own web view was not tried)
  test('the number cell is user-select none, with and without the prefix, and sticks to the left', () => {
    // Arrange: the page's stylesheet

    // Act
    const num = declarationsOf(css, '.num')

    // Assert
    expect(num['user-select']).toBe('none')
    expect(num['-webkit-user-select']).toBe('none')
    expect(num['position']).toBe('sticky')
    expect(num['left']).toBe('0')
    expect(num['text-align']).toBe('right')
  })

  // Value: protects=a row number has 4.5:1+ contrast in default and Increase contrast modes, and
  // Increase contrast lifts accent (#87ebc4), linked tint, hairline, selection, and hint together
  test('a row number has a contrast of 4.5:1 or more in default and Increase contrast modes', () => {
    // Arrange: default and high-contrast linked row tints over the page colour
    const pageColour = channelsOf('#0d1117')
    const linkedRow = tinted(pageColour, [92, 204, 158], 0.13)
    const highContrastLinked = tinted(pageColour, [135, 235, 196], 0.2)

    // Act
    const root = declarationsOf(css, ':root')
    const contrastBlock = /@media \(prefers-contrast: more\) \{([\s\S]*?)\n  \}/.exec(css)?.[1] ?? ''
    const contrastRoot = declarationsOf(contrastBlock, ':root')
    const colour = root['--muted'] ?? ''
    const more = contrastRoot['--muted'] ?? ''

    // Assert
    expect(declarationsOf(css, 'html, body')['background']).toBe('var(--bg)')
    expect(root['--accent-tint']).toBe('rgba(92, 204, 158, .13)')
    expect(contrastOf(channelsOf(colour), pageColour)).toBeGreaterThanOrEqual(4.5)
    expect(contrastOf(channelsOf(colour), linkedRow)).toBeGreaterThanOrEqual(4.5)
    expect(colour).toBe('#8b949e')
    expect(more).toBe('#b1bac4')
    expect(contrastOf(channelsOf(more), highContrastLinked)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRoot['--accent']).toBe('#87ebc4')
    expect(contrastRoot['--accent-tint']).toBe('rgba(135, 235, 196, .20)')
    expect(contrastRoot['--rule']).toBe('rgba(240, 246, 252, .35)')
    expect(declarationsOf(css, '::selection')['background']).toBe('var(--selection-bg)')
  })

  // Value: protects=a heading of a Markdown, INI or TOML file can be read on the page and on a linked
  // row: the theme's own blue for it, #1f6feb, reads at 4.1:1 and 3.3:1, so the page states another;
  // fails_when=the page's rule for a heading is removed, or its colour is dimmed so that either
  // ratio falls under 4.5:1; no_claim=the theme's other colours (they are in the theme's file, which
  // this suite does not read; computed by hand from that file on 2026-12-03, each reads at 4.9:1 or
  // more on a linked row), nor the colours a display shows
  test('a heading in the code has a contrast of 4.5:1 or more on the page and on a linked row', () => {
    // Arrange: the page's colour, and the tint of a linked row laid over it
    const pageColour = channelsOf('#0d1117')
    const linkedRow = tinted(pageColour, [92, 204, 158], 0.13)

    // Act
    const colour = declarationsOf(css, '.code .hljs-section')['color'] ?? ''

    // Assert
    expect(contrastOf(channelsOf(colour), pageColour)).toBeGreaterThanOrEqual(4.5)
    expect(contrastOf(channelsOf(colour), linkedRow)).toBeGreaterThanOrEqual(4.5)
    expect(colour).toBe('#58a6ff')
  })

  // Value: protects=a linked row has the tint and, in its number cell, the 3 px bar in #5ccc9e, and
  // the number cell stays opaque (the same tint over the page's colour)
  test('a linked row is tinted rgba(92, 204, 158, .13) and its number cell carries a 3px #5ccc9e bar', () => {
    // Arrange: the page's stylesheet

    // Act
    const root = declarationsOf(css, ':root')
    const linked = declarationsOf(css, '.row.linked')
    const linkedNum = declarationsOf(css, '.row.linked .num')
    const pageStyle = declarationsOf(css, 'html, body')

    // Assert
    expect(linked['background']).toBe('var(--accent-tint)')
    expect(linkedNum['box-shadow']).toBe('inset 3px 0 0 var(--accent)')
    expect(linkedNum['background']).toBe('linear-gradient(var(--accent-tint), var(--accent-tint)), var(--bg)')
    expect(pageStyle['background']).toBe('var(--bg)')
    expect([root['--bg'], root['--accent'], root['--accent-tint']]).toEqual([
      '#0d1117',
      '#5ccc9e',
      'rgba(92, 204, 158, .13)',
    ])
  })

  // Value: protects=a row never wraps and the tint reaches the end of what scrolls sideways (the
  // rows' block is as wide as its widest row); fails_when=rows may wrap or the block is only as
  // wide as the view; no_claim=the scroll width in a web view
  test('rows do not wrap and their block is as wide as the widest row', () => {
    // Arrange: the page's stylesheet

    // Act
    const rows = declarationsOf(css, '#rows')
    const row = declarationsOf(css, '.row')

    // Assert
    expect(row['white-space']).toBe('pre')
    expect(rows['width']).toBe('max-content')
    expect(rows['min-width']).toBe('100%')
  })

  // Value: protects=issue 18: on a Mac with "Show scroll bars: Always" (or a mouse without a trackpad),
  // hiding the document scroll bars keeps the HUD's N x 20 + 12 CSS px sizing intact so the horizontal
  // scroll bar never covers the lower half of the last visible row and the vertical one never covers the
  // right edge of the code; both standard scrollbar-width: none (Safari 18.2+) and ::-webkit-scrollbar
  // (older WebKit) are declared; fails_when=either declaration is removed;
  // why_new=no stylesheet check covered scrollbar visibility before; seam=none;
  // no_claim=how a given WebKit build renders the hidden scroll bar
  test('the document hides its scroll bars with both scrollbar-width and ::-webkit-scrollbar', () => {
    // Arrange: the page's stylesheet

    // Act
    const pageStyle = declarationsOf(css, 'html, body')
    const webkitScrollbar = declarationsOf(css, 'html::-webkit-scrollbar, body::-webkit-scrollbar')

    // Assert
    expect(pageStyle['scrollbar-width']).toBe('none')
    expect(webkitScrollbar['display']).toBe('none')
  })
})

describe('the page loads what the HUD gives it, from its own folder', () => {
  // Value: protects=the page's libraries are the ones in its own `vendor/` folder, relative, and it
  // allows nothing from the network, as explainer/note.html does; fails_when=a library is loaded by
  // an absolute or remote URL, or the policy opens a network source; no_claim=that the web view
  // enforces the policy (not tried here)
  test('it links vendor/highlight.js and vendor/highlight.css by relative paths under the note page policy', () => {
    // Arrange
    const codePage = readText(CODE_PAGE)
    const note = readText(CODE_PAGE.replace('code.html', 'note.html'))
    const policy = /<meta http-equiv="Content-Security-Policy" content="[^"]*">/

    // Act
    const sources = Array.from(codePage.matchAll(/(?:src|href)="([^"]+)"/g), (found) => found[1])

    // Assert
    expect(sources).toEqual(['vendor/highlight.css', 'vendor/highlight.js'])
    expect(policy.exec(codePage)?.[0]).toBe(policy.exec(note)?.[0])
  })
})

describe('debugger-style values in explainer/code.html', () => {
  const css = styleOf(readText(CODE_PAGE))

  // Value: protects=issue 16, criteria 6, 15 and 17 + design decisions 2, 3 and 5: dwCode draws .val chips on matching rows with visually hidden 値：, truncates inline text at 79+… while keeping title up to 199+…, and displays the source label in #note.val-note;
  //   fails_when=values miss their rows, lack the hidden 値： prefix or title, or the note row shows yellow instead of --val-fg;
  //   no_claim=actual WKWebView selection exclusion (checked on screen by hud-preview-check)
  test('draws .val chips on their rows with hidden 値：, truncation, and #note.val-note source label', () => {
    // Arrange
    page = mountCodePage()
    const longVal = 'v'.repeat(100)
    const veryLongVal = 'w'.repeat(250)
    const text = Array.from({ length: 120 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n') + '\n'

    // Act
    page.dwCode(
      file({
        path: 'src/cart/checkout.ts',
        text,
        lines: [110, 115],
        open: [107, 118],
        values: [
          [112, 'cart.items.length = 3'],
          [113, longVal],
          [114, veryLongVal],
        ],
        source: 'test',
      }),
    )

    // Assert
    const note = find('#note')
    expect(note.textContent).toBe('値：テストの値')
    expect(note.classList.contains('val-note')).toBe(true)
    const row112Val = find('.row[data-line="112"] .val')
    expect(row112Val.textContent).toBe('値：cart.items.length = 3')
    expect(row112Val.querySelector('.val-sr')?.textContent).toBe('値：')
    expect(row112Val.getAttribute('title')).toBe('cart.items.length = 3')
    const row113Val = find('.row[data-line="113"] .val')
    expect(row113Val.textContent).toBe(`値：${'v'.repeat(79)}…`)
    expect(row113Val.getAttribute('title')).toBe(longVal)
    const row114Val = find('.row[data-line="114"] .val')
    expect(row114Val.textContent).toBe(`値：${'w'.repeat(79)}…`)
    expect(row114Val.getAttribute('title')).toBe(`${'w'.repeat(199)}…`)
    expect(document.querySelector('.row[data-line="111"] .val')).toBeNull()
  })

  // Value: protects=issue 16, criterion 8: value rows past the file's end are omitted, and when no value lies inside the file no #note row is drawn;
  //   fails_when=past-end value rows throw, append to the wrong row, or leave a spurious source note row;
  //   no_claim=none beyond protects
  test('omits value rows past the file end and hides #note when none fit', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(
      file({
        text: 'const a = 1;\nconst b = 2;\n',
        lines: [1, 2],
        open: [1, 2],
        values: [[99, 'past end']],
        source: 'run',
      }),
    )

    // Assert
    expect(findAll('.val')).toHaveLength(0)
    expect(document.getElementById('note')).toBeNull()
  })

  // Value: protects=issue 16, design decision 2: when a past-end warning note is passed, that warning note is shown in yellow (no .val-note) and no value chips are drawn;
  //   fails_when=values overwrite the warning note or render chips underneath a past-end warning;
  //   no_claim=none beyond protects
  test('shows past-end warning note without values when request.note is set', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(
      file({
        text: 'const a = 1;\nconst b = 2;\n',
        lines: null,
        open: [1, 2],
        note: 'この行はファイルにありません（全 2 行）',
        values: [[1, 'a = 1']],
        source: 'run',
      }),
    )

    // Assert
    const note = find('#note')
    expect(note.textContent).toBe('この行はファイルにありません（全 2 行）')
    expect(note.classList.contains('val-note')).toBe(false)
    expect(findAll('.val')).toHaveLength(0)
  })

  // Value: protects=issue 16, criterion 11: HTML-like value text reaches code.html as literal text and creates zero injected elements;
  //   fails_when=value text is interpolated into HTML string templates instead of textContent/createTextNode;
  //   no_claim=none beyond protects
  test('renders HTML-like value text literally without creating any element', () => {
    // Arrange
    page = mountCodePage()

    // Act
    page.dwCode(
      file({
        text: 'const x = input;\n',
        lines: [1, 1],
        open: [1, 1],
        values: [[1, '<img src=x onerror=alert(1)>']],
        source: 'example',
      }),
    )

    // Assert
    expect(document.querySelector('img')).toBeNull()
    expect(find('.row[data-line="1"] .val').textContent).toBe('値：<img src=x onerror=alert(1)>')
  })

  // Value: protects=issue 16, design decisions 1 and 2 and criterion 16: .val is upright and unselectable, #note.val-note uses var(--val-fg), and --val-fg over --val-bg on a linked row achieves >= 4.5:1 contrast;
  //   fails_when=.val becomes italic or selectable, #note.val-note stays yellow, or contrast drops below 4.5:1;
  //   no_claim=actual monitor colour calibration
  test('.val is upright and unselectable, #note.val-note uses --val-fg, and contrast on a linked row is >= 4.5:1', () => {
    // Arrange
    const rootDecl = declarationsOf(css, ':root')
    const pageDecl = declarationsOf(css, 'html, body')
    const linkedDecl = declarationsOf(css, '.row.linked')
    const valDecl = declarationsOf(css, '.val')
    const valSrDecl = declarationsOf(css, '.val-sr')
    const valNoteDecl = declarationsOf(css, '#note.val-note')
    const parseRgba = (value: string): [[number, number, number], number] => {
      const m = /rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)/.exec(value)
      expect(m).not.toBeNull()
      return [[Number(m?.[1]), Number(m?.[2]), Number(m?.[3])], Number(m?.[4])]
    }
    const resolveVar = (value: string): string => {
      const m = /^var\((--[a-z0-9-]+)\)$/.exec(value.trim())
      return m?.[1] ? (rootDecl[m[1]] ?? value) : value
    }
    const [valBgRgb, valBgAlpha] = parseRgba(rootDecl['--val-bg'] ?? '')
    const [linkedRgb, linkedAlpha] = parseRgba(resolveVar(linkedDecl['background'] ?? ''))
    const pageColour = channelsOf(resolveVar(pageDecl['background'] ?? ''))
    const linkedRow = tinted(pageColour, linkedRgb, linkedAlpha)
    const chipOnPage = tinted(pageColour, valBgRgb, valBgAlpha)
    const chipOnLinked = tinted(linkedRow, valBgRgb, valBgAlpha)
    const fg = channelsOf(rootDecl['--val-fg'] ?? '')

    // Act & Assert
    expect(valDecl['font-style']).toBe('normal')
    expect(valDecl['user-select']).toBe('none')
    expect(valDecl['-webkit-user-select']).toBe('none')
    expect(valSrDecl['user-select']).toBe('none')
    expect(valSrDecl['-webkit-user-select']).toBe('none')
    expect(valNoteDecl['color']).toBe('var(--val-fg)')
    expect(contrastOf(fg, chipOnPage)).toBeGreaterThanOrEqual(4.5)
    expect(contrastOf(fg, chipOnLinked)).toBeGreaterThanOrEqual(4.5)
  })

  // Value: protects=drag-release selection text posted to Swift strips .val chips and hidden 値： prefixes so fallback Command-C never leaks annotations;
  //   fails_when=endDrag reports raw String(getSelection()) including .val text;
  //   no_claim=native WebKit copy: action behavior
  test('drag release posts selected code without .val chips or hidden 値： prefixes', () => {
    // Arrange
    page = mountCodePage()
    page.dwCode(
      file({
        text: 'const a = 1;\nconst b = 2;\n',
        lines: [1, 2],
        open: [1, 2],
        values: [
          [1, 'a = 1'],
          [2, 'b = 2'],
        ],
        source: 'run',
      }),
    )
    const [row1, row2] = findAll('.row')
    const code1 = row1?.querySelector('.code')
    const code2 = row2?.querySelector('.code')
    expect(code1).toBeTruthy()
    expect(code2).toBeTruthy()
    const range = document.createRange()
    range.setStart(code1!, 0)
    range.setEnd(code2!, code2!.childNodes.length)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    // Act: start a drag on row 1 and release on row 2
    mouse(code1!, 'mousedown', { button: 0, buttons: 1, clientX: 20, clientY: 25 })
    mouse(document, 'mouseup', { button: 0, buttons: 0, clientX: 80, clientY: 45 })
    const dragEnd = dragMessages(page).find(
      (m): m is { type: 'drag'; active: false; reason: string; text?: string } =>
        typeof m === 'object' && m !== null && 'active' in m && m.active === false,
    )

    // Assert
    expect(dragEnd?.text).toBe('const a = 1;\nconst b = 2;')
    expect(dragEnd?.text).not.toContain('値：')
  })

  // Value: protects=whole-document selection spanning #note and #rows drops #note, .num, and .val and preserves line breaks between rows;
  //   fails_when=selectionText queries only :scope > .row or fails to remove #note, concatenating lines or leaking the source label;
  //   no_claim=native WebKit Select All shortcut wiring
  test('whole-body selection spanning #note and #rows strips #note and .val while preserving row newlines', () => {
    // Arrange
    page = mountCodePage()
    page.dwCode(
      file({
        text: 'const a = 1;\nconst b = 2;\n',
        lines: [1, 2],
        open: [1, 2],
        values: [
          [1, 'a = 1'],
          [2, 'b = 2'],
        ],
        source: 'test',
      }),
    )
    const range = document.createRange()
    range.selectNodeContents(document.body)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)

    // Act
    mouse(find('.row[data-line="1"] .code'), 'mousedown', { button: 0, buttons: 1, clientX: 20, clientY: 25 })
    mouse(document, 'mouseup', { button: 0, buttons: 0, clientX: 80, clientY: 45 })
    const dragEnd = dragMessages(page).find(
      (m): m is { type: 'drag'; active: false; reason: string; text?: string } =>
        typeof m === 'object' && m !== null && 'active' in m && m.active === false,
    )

    // Assert
    expect(dragEnd?.text).toBe('const a = 1;\nconst b = 2;')
    expect(dragEnd?.text).not.toContain('値：')
  })
})
