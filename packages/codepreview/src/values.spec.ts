// DOM environment for testing `parseValues`, `valuesByRow`, `drawValues`, and `codeText` from explainer/page.html
// @vitest-environment jsdom
import { afterEach, describe, expect, test } from 'vitest'

import { EXPLAINER_PAGE, declarationsOf, readText, styleOf } from './pages'
import { loadValues } from './values'

const { parseValues, valuesByRow, drawValues, codeText } = loadValues()

const APPLY_COUPON_CODE =
  [
    'export function applyCoupon(cart: Cart, code: string): Cart {',
    '  const coupon = coupons.find(c => c.code === code);',
    '  if (!coupon || coupon.expiresAt < now()) return cart;',
    '  return { ...cart, total: cart.total - coupon.amount };',
    '}',
  ].join('\n') + '\n'

const CHECKOUT_ADDRESS =
  'https://github.com/acme/shop/blob/0123456789abcdef0123456789abcdef01234567/src/cart/checkout.ts'

afterEach(() => {
  document.body.innerHTML = ''
})

/** RGB channels of a `#rrggbb` hex colour, for WCAG contrast assertions. */
function channelsOf(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

/** Alpha-composite `overlay` over `base`. */
function tinted(
  base: [number, number, number],
  overlay: [number, number, number],
  alpha: number,
): [number, number, number] {
  return [
    base[0] * (1 - alpha) + overlay[0] * alpha,
    base[1] * (1 - alpha) + overlay[1] * alpha,
    base[2] * (1 - alpha) + overlay[2] * alpha,
  ]
}

/** WCAG 2.1 contrast ratio of two sRGB colours. */
function contrastOf(a: [number, number, number], b: [number, number, number]): number {
  const luminance = (rgb: [number, number, number]) => {
    const [r, g, bl] = rgb.map((c) => {
      const s = c / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (bl ?? 0)
  }
  const l1 = luminance(a)
  const l2 = luminance(b)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

/** Parse `rgba(r, g, b, a)` from CSS text into channels + alpha. */
function parseRgba(value: string): { rgb: [number, number, number]; alpha: number } {
  const match = /rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)/.exec(value)
  if (!match) throw new Error(`expected rgba(...), got ${value}`)
  return {
    rgb: [Number(match[1]), Number(match[2]), Number(match[3])],
    alpha: Number(match[4]),
  }
}

/** Helper to construct a `<pre><code class="language-...">` element. */
function preCode(language: string, text: string): HTMLPreElement {
  const pre = document.createElement('pre')
  const code = document.createElement('code')
  code.className = `language-${language}`
  code.textContent = text
  pre.appendChild(code)
  return pre
}

describe('parseValues', () => {
  // Value: protects=issue 16, section 1 and design decision 2: a code-block values block with source: run parses with null target, source 'run', all entries in order, and no errors;
  //   fails_when=source: run is misread as a bad entry line, entries lose order/text, or target is non-null;
  //   no_claim=DOM insertion (tested under drawValues)
  test('parses a code-block values block with source: run', () => {
    // Arrange
    const block = [
      'source: run',
      '1: cart = {id: 1042, total: 5400, items: 3}   code = "SPRING10"',
      '2: coupon = {code: "SPRING10", amount: 540, expiresAt: 2027-03-31}',
      '4: → {id: 1042, total: 4860, items: 3}',
    ].join('\n')

    // Act
    const parsed = parseValues(block)

    // Assert
    expect(parsed).toEqual({
      target: null,
      source: 'run',
      entries: [
        [1, 'cart = {id: 1042, total: 5400, items: 3}   code = "SPRING10"'],
        [2, 'coupon = {code: "SPRING10", amount: 540, expiresAt: 2027-03-31}'],
        [4, '→ {id: 1042, total: 4860, items: 3}'],
      ],
      errors: [],
    })
  })

  // Value: protects=issue 16, criterion 3 and design decision 2: an @ values block with source: test returns the address as target, source 'test', and its entries with no errors;
  //   fails_when=the @ prefix or fragment stripping fails, source: test is rejected, or entries are lost;
  //   no_claim=matching links in startCodeLinks (tested in codeLinks.spec.ts)
  test('parses an @ values block with source: test and returns target and entries', () => {
    // Arrange
    const block = [
      `@ ${CHECKOUT_ADDRESS}`,
      'source: test',
      '112: cart.items.length = 3',
      '113: limit = 50',
    ].join('\n')

    // Act
    const parsed = parseValues(block)

    // Assert
    expect(parsed).toEqual({
      target: CHECKOUT_ADDRESS,
      source: 'test',
      entries: [
        [112, 'cart.items.length = 3'],
        [113, 'limit = 50'],
      ],
      errors: [],
    })
  })

  // Value: protects=issue 16, criterion 3: a malformed line `abc` reports the exact format error and yields no entry;
  //   fails_when=malformed lines are silently dropped without an error or parsed as row NaN;
  //   no_claim=none beyond protects
  test('reports line format error for a bad line `abc`', () => {
    // Arrange
    const block = 'abc\n'

    // Act
    const parsed = parseValues(block)

    // Assert
    expect(parsed).toEqual({
      target: null,
      source: null,
      entries: [],
      errors: ['values: line 1 is not "<row>: <text>"'],
    })
  })

  // Value: protects=issue 16, criterion 3: row 0 reports `values: row 0 is not a row (rows count from 1)` and adds no entry;
  //   fails_when=row 0 is accepted into entries or reports the wrong error message;
  //   no_claim=none beyond protects
  test('reports row 0 error and drops the entry', () => {
    // Arrange
    const block = 'source: example\n0: x\n'

    // Act
    const parsed = parseValues(block)

    // Assert
    expect(parsed).toEqual({
      target: null,
      source: 'example',
      entries: [],
      errors: ['values: row 0 is not a row (rows count from 1)'],
    })
  })

  // Value: protects=issue 16, criterion 3: an empty block and a block with only an @ line return no entries and no errors;
  //   fails_when=an empty or @-only block emits a missing-source error or format error;
  //   no_claim=none beyond protects
  test('returns no entries and no errors for an empty block and an @-only block', () => {
    // Arrange & Act
    const empty = parseValues('\n  \n')
    const targetOnly = parseValues(`@ ${CHECKOUT_ADDRESS}\n`)

    // Assert
    expect(empty).toEqual({ target: null, source: null, entries: [], errors: [] })
    expect(targetOnly).toEqual({ target: CHECKOUT_ADDRESS, source: null, entries: [], errors: [] })
  })

  // Value: protects=issue 16, design decision 2: a block with entries but no source line reports the missing-source error while keeping its parsed entries so they render as 例の値;
  //   fails_when=missing source line goes unreported or drops valid entries;
  //   no_claim=DOM fallback label rendering (tested under drawValues)
  test('reports missing source line when entries exist without source:', () => {
    // Arrange
    const block = '1: count = 3\n'

    // Act
    const parsed = parseValues(block)

    // Assert
    expect(parsed).toEqual({
      target: null,
      source: null,
      entries: [[1, 'count = 3']],
      errors: ['values: no source line (source: run | test | example)'],
    })
  })

  // Value: protects=issue 16, design decision 2: conflicting source lines inside one block resolve to example;
  //   fails_when=the first or last source wins over a conflict;
  //   no_claim=conflicts across multiple blocks (tested under drawValues)
  test('resolves conflicting source lines within one block to example', () => {
    // Arrange
    const block = 'source: run\nsource: test\n1: count = 3\n'

    // Act
    const parsed = parseValues(block)

    // Assert
    expect(parsed.source).toBe('example')
    expect(parsed.errors).toEqual([])
  })
})

describe('valuesByRow', () => {
  // Value: protects=issue 16, criterion 4: multiple entries for the same row join in order with two spaces, and lengths 100 and 250 cut at 79+… for row and 100 / 199+… for title;
  //   fails_when=entries overwrite instead of joining with two spaces, or inline/title cutoffs drift from 79+… / 199+…;
  //   no_claim=how WKWebView renders tooltips for title attributes
  test('joins same-row entries with two spaces and cuts row text at 79+… and title at 199+…', () => {
    // Arrange
    const len100 = 'a'.repeat(100)
    const len250 = 'b'.repeat(250)
    const entries: [number, string][] = [
      [1, 'cart = 1'],
      [1, 'code = "SPRING10"'],
      [2, len100],
      [3, len250],
    ]

    // Act
    const map = valuesByRow(entries)

    // Assert
    expect(map.get(1)).toEqual({
      text: 'cart = 1  code = "SPRING10"',
      title: 'cart = 1  code = "SPRING10"',
    })
    expect(map.get(2)).toEqual({
      text: `${'a'.repeat(79)}…`,
      title: len100,
    })
    expect(map.get(3)).toEqual({
      text: `${'b'.repeat(79)}…`,
      title: `${'b'.repeat(199)}…`,
    })
  })

  // Value: protects=boundary lengths 80 and 200 are kept intact without adding an ellipsis;
  //   fails_when=an off-by-one cuts strings of exact length 80 or 200;
  //   no_claim=none beyond protects
  test('does not cut strings of exact lengths 80 and 200', () => {
    // Arrange
    const len80 = 'c'.repeat(80)
    const len200 = 'd'.repeat(200)

    // Act
    const map = valuesByRow([
      [1, len80],
      [2, len200],
    ])

    // Assert
    expect(map.get(1)).toEqual({ text: len80, title: len80 })
    expect(map.get(2)).toEqual({ text: `${'d'.repeat(79)}…`, title: len200 })
  })
})

describe('drawValues and codeText', () => {
  // Value: protects=issue 16, criteria 1, 2, 14 and 17: a code block followed by a values block with source: run gets 3 inline .val chips (each starting with hidden 値：), shows 値：実行時の値 under the block, removes the values block, keeps reading-block count unchanged, and leaves codeText byte-for-byte equal to the original 5 lines;
  //   fails_when=chips land on wrong rows, values block remains in DOM, copy text includes chips or 値：, or source line is missing;
  //   no_claim=real pointer selection in WKWebView (checked on screen by hud-preview-check)
  test('draws values onto a highlighted code block, adds source line, removes values block, and preserves copy text', () => {
    // Arrange
    const root = document.createElement('div')
    const codePre = preCode('ts', APPLY_COUPON_CODE)
    // Simulate highlight.js wrapping tokens inside nested spans
    const codeEl = codePre.querySelector('code') as HTMLElement
    codeEl.innerHTML =
      [
        '<span class="hljs-keyword">export</span> function applyCoupon(cart: Cart, code: string): Cart {',
        '  <span class="hljs-keyword">const</span> coupon = coupons.find(c =&gt; c.code === code);',
        '  if (!coupon || coupon.expiresAt &lt; now()) return cart;',
        '  <span class="hljs-keyword">return</span> { ...cart, total: cart.total - coupon.amount };',
        '}',
      ].join('\n') + '\n'
    const valuesPre = preCode(
      'values',
      [
        'source: run',
        '1: cart = {id: 1042, total: 5400, items: 3}   code = "SPRING10"',
        '2: coupon = {code: "SPRING10", amount: 540, expiresAt: 2027-03-31}',
        '4: → {id: 1042, total: 4860, items: 3}',
      ].join('\n'),
    )
    root.append(codePre, valuesPre)

    // Act
    const result = drawValues(root)

    // Assert
    expect(result.errors).toEqual([])
    expect(root.querySelector('code.language-values')).toBeNull()
    expect(root.querySelectorAll(':scope > pre')).toHaveLength(1)
    expect(codePre.classList.contains('has-values')).toBe(true)
    expect(codePre.querySelector('.val-source')?.textContent).toBe('値：実行時の値')
    const chips = Array.from(codeEl.querySelectorAll('.val'))
    expect(chips).toHaveLength(3)
    expect(chips.map((c) => c.textContent)).toEqual([
      '値：cart = {id: 1042, total: 5400, items: 3}   code = "SPRING10"',
      '値：coupon = {code: "SPRING10", amount: 540, expiresAt: 2027-03-31}',
      '値：→ {id: 1042, total: 4860, items: 3}',
    ])
    expect(chips.every((c) => c.querySelector('.val-sr')?.textContent === '値：')).toBe(true)
    const renderedLines = (codeEl.textContent ?? '').split('\n')
    expect(renderedLines[0]).toContain('export function applyCoupon')
    expect(renderedLines[0]).toContain('値：cart = {id: 1042, total: 5400, items: 3}   code = "SPRING10"')
    expect(renderedLines[1]).toContain('const coupon = coupons.find')
    expect(renderedLines[1]).toContain('値：coupon = {code: "SPRING10", amount: 540, expiresAt: 2027-03-31}')
    expect(renderedLines[2]).not.toContain('値：')
    expect(renderedLines[3]).toContain('return { ...cart, total: cart.total - coupon.amount }')
    expect(renderedLines[3]).toContain('値：→ {id: 1042, total: 4860, items: 3}')
    expect(renderedLines[4]).not.toContain('値：')
    expect(codeText(codeEl)).toBe(APPLY_COUPON_CODE)
    expect(codeText(codeEl)).not.toContain('値：')
  })

  // Value: protects=issue 16, criterion 2 and section 1: two values blocks after one code block add up in order, and two @ blocks for one address add up in order;
  //   fails_when=the second block overwrites the first or fails to find the preceding code block through the first values block;
  //   no_claim=none beyond protects
  test('combines multiple values blocks for one code block and for one @ address in order', () => {
    // Arrange
    const root = document.createElement('div')
    const codePre = preCode('ts', APPLY_COUPON_CODE)
    const v1 = preCode('values', 'source: run\n1: cart = 1\n')
    const v2 = preCode('values', 'source: run\n1: code = "S"\n5: done\n')
    const a1 = preCode('values', `@ ${CHECKOUT_ADDRESS}\nsource: test\n112: a = 1\n`)
    const a2 = preCode('values', `@ ${CHECKOUT_ADDRESS}\nsource: test\n112: b = 2\n113: c = 3\n`)
    root.append(codePre, v1, v2, a1, a2)

    // Act
    const result = drawValues(root)

    // Assert
    expect(result.errors).toEqual([])
    const chips = Array.from(codePre.querySelectorAll('.val')).map((c) => c.textContent)
    expect(chips).toEqual(['値：cart = 1  code = "S"', '値：done'])
    const combinedLines = (codePre.querySelector('code')?.textContent ?? '').split('\n')
    expect(combinedLines[0]).toContain('値：cart = 1  code = "S"')
    expect(combinedLines[1]).not.toContain('値：')
    expect(combinedLines[4]).toContain('値：done')
    expect(codePre.querySelector('.val-source')?.textContent).toBe('値：実行時の値')
    expect(result.byAddress.get(CHECKOUT_ADDRESS)).toEqual({
      values: [
        [112, 'a = 1  b = 2'],
        [113, 'c = 3'],
      ],
      source: 'test',
    })
  })

  // Value: protects=issue 16, design decision 2 and criterion 14: a missing source line reports its error and renders 値：例の値; two blocks with different sources for one code block or one address render 値：例の値;
  //   fails_when=missing source omits the error or shows the wrong label, or mixed sources keep one of them instead of 例の値;
  //   no_claim=none beyond protects
  test('falls back to 値：例の値 on missing source or mixed sources across blocks', () => {
    // Arrange
    const root = document.createElement('div')
    const code1 = preCode('ts', 'const a = 1;\n')
    const noSource = preCode('values', '1: a = 1\n')
    const code2 = preCode('ts', 'const x = 1;\nconst y = 2;\n')
    const runBlock = preCode('values', 'source: run\n1: x = 1\n')
    const testBlock = preCode('values', 'source: test\n2: y = 2\n')
    const addr1 = preCode('values', `@ ${CHECKOUT_ADDRESS}\nsource: run\n1: p = 1\n`)
    const addr2 = preCode('values', `@ ${CHECKOUT_ADDRESS}\nsource: test\n2: q = 2\n`)
    root.append(code1, noSource, code2, runBlock, testBlock, addr1, addr2)

    // Act
    const result = drawValues(root)

    // Assert
    expect(result.errors).toEqual(['values: no source line (source: run | test | example)'])
    expect(code1.querySelector('.val-source')?.textContent).toBe('値：例の値')
    expect(code2.querySelector('.val-source')?.textContent).toBe('値：例の値')
    expect(result.byAddress.get(CHECKOUT_ADDRESS)?.source).toBe('example')
  })

  // Value: protects=issue 16, criterion 5: a values block after a paragraph and a row past the code block's end report their exact errors while other valid values still render;
  //   fails_when=either error is missing/misworded or stops valid values on the page from drawing;
  //   no_claim=dw explain printing the rendered report's errors
  test('reports no-code-block and past-end-row errors while still rendering valid values', () => {
    // Arrange
    const root = document.createElement('div')
    const p = document.createElement('p')
    p.textContent = 'a paragraph'
    const orphan = preCode('values', 'source: example\n1: orphan = true\n')
    const codePre = preCode('ts', APPLY_COUPON_CODE)
    const withPastEnd = preCode('values', 'source: run\n1: cart = 1\n9: past = true\n')
    root.append(p, orphan, codePre, withPastEnd)

    // Act
    const result = drawValues(root)

    // Assert
    expect(result.errors).toEqual([
      'values: no code block before it',
      "values: row 9 is past the block's 5 rows",
    ])
    expect(root.querySelector('code.language-values')).toBeNull()
    expect(Array.from(codePre.querySelectorAll('.val')).map((c) => c.textContent)).toEqual(['値：cart = 1'])
  })

  // Value: protects=issue 16, eng decision 2: a page stops accepting value entries at 500 and reports `values: more than 500 entries`;
  //   fails_when=a huge values block inserts more than 500 entries or omits the error;
  //   no_claim=HUD-side 500-entry validation (tested in Swift unit tests)
  test('caps entries at 500 per page and reports `values: more than 500 entries`', () => {
    // Arrange
    const root = document.createElement('div')
    const lines = Array.from({ length: 505 }, (_, i) => `${i + 1}: v${i + 1}`).join('\n')
    const block = preCode('values', `@ ${CHECKOUT_ADDRESS}\nsource: test\n${lines}\n`)
    root.append(block)

    // Act
    const result = drawValues(root)

    // Assert
    expect(result.errors).toEqual(['values: more than 500 entries'])
    expect(result.byAddress.get(CHECKOUT_ADDRESS)?.values).toHaveLength(500)
  })

  // Value: protects=issue 16, criterion 11: value text containing HTML markup reaches the DOM as plain text with zero injected elements;
  //   fails_when=innerHTML is used so `<img src=x onerror=alert(1)>` becomes an <img> element;
  //   no_claim=DOMPurify behavior in Handout builder (tested separately)
  test('renders HTML-like value text literally without creating any element', () => {
    // Arrange
    const root = document.createElement('div')
    const codePre = preCode('ts', 'const html = input;\n')
    const valuesPre = preCode('values', 'source: example\n1: <img src=x onerror=alert(1)>\n')
    root.append(codePre, valuesPre)

    // Act
    drawValues(root)

    // Assert
    expect(root.querySelector('img')).toBeNull()
    expect(codePre.querySelector('.val')?.textContent).toBe('値：<img src=x onerror=alert(1)>')
  })

  // Value: protects=issue 16, eng decision 4 and criterion 20: in Handout mode an @ values block is drawn in place with the path as a link, its source label, and `L<row>  <text>` rows (and no injected HTML);
  //   fails_when=Handout drops @ blocks, omits the path link or source label, or misformats the `L<row>  <text>` rows;
  //   no_claim=full `dw handout` renderer pipeline (checked by scripts/handout-check)
  test('draws @ values blocks inline with link, source label, and L<row> rows in handout mode', () => {
    // Arrange
    const root = document.createElement('div')
    const block = preCode(
      'values',
      [`@ ${CHECKOUT_ADDRESS}`, 'source: test', '112: cart.items.length = 3', '113: limit = 50'].join('\n'),
    )
    const xssBlock = preCode(
      'values',
      [`@ ${CHECKOUT_ADDRESS}`, 'source: example', '10: <img src=x onerror=alert(1)>'].join('\n'),
    )
    root.append(block, xssBlock)

    // Act
    const result = drawValues(root, { handout: true })

    // Assert
    expect(result.errors).toEqual([])
    const cards = Array.from(root.querySelectorAll('.val-block'))
    expect(cards).toHaveLength(2)
    const first = cards[0] as HTMLElement
    const link = first.querySelector('a.val-block-path') as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe(CHECKOUT_ADDRESS)
    expect(link.textContent).toBe('src/cart/checkout.ts')
    expect(first.querySelector('.val-block-source')?.textContent).toBe('値：テストの値')
    expect(Array.from(first.querySelectorAll('.val-block-list li')).map((li) => li.textContent)).toEqual([
      'L112  cart.items.length = 3',
      'L113  limit = 50',
    ])
    expect(root.querySelector('img')).toBeNull()
    expect(cards[1]?.querySelector('.val-block-list li')?.textContent).toBe(
      'L10  <img src=x onerror=alert(1)>',
    )
  })

  // Value: protects=issue 16, criterion 13: a page without any values block is completely untouched byte-for-byte by drawValues;
  //   fails_when=drawValues adds classes, nodes, or wrappers to ordinary pages;
  //   no_claim=the full HUD golden comparison (checked by scripts/handout-check)
  test('leaves a page without any values block byte-for-byte unchanged', () => {
    // Arrange
    const root = document.createElement('div')
    root.innerHTML =
      '<h1>Title</h1><p>Paragraph</p><pre><code class="language-ts">const x = 1;\n</code></pre>'
    const before = root.innerHTML

    // Act
    const result = drawValues(root)

    // Assert
    expect(result.errors).toEqual([])
    expect(result.byAddress.size).toBe(0)
    expect(root.innerHTML).toBe(before)
  })
})

describe('explainer/page.html value stylesheet contracts', () => {
  const css = styleOf(readText(EXPLAINER_PAGE))

  // Value: protects=issue 16, design decisions 1, 4 and criterion 16: .val is upright and unselectable, pre.has-values moves コピー to bottom: 6px, --val-fg has >= 4.5:1 contrast on --val-bg over #0d1117, and value styles stay outside reading-marks markers so Handout inherits them;
  //   fails_when=.val becomes italic or selectable, copy button stays at top on blocks with values, contrast drops below 4.5:1, or rules land inside the stripped reading-marks section;
  //   no_claim=rendered pixels in WKWebView
  test('declares upright unselectable .val, bottom copy button on has-values, >= 4.5:1 contrast, and keeps rules outside reading marks', () => {
    // Arrange
    const readingStart = css.indexOf('/* handout: reading marks begin */')
    const readingEnd = css.indexOf('/* handout: reading marks end */')
    const handoutCss = css.slice(0, readingStart) + css.slice(readingEnd)

    // Act
    const rootDecl = declarationsOf(handoutCss, ':root')
    const valDecl = declarationsOf(handoutCss, '.val')
    const copyWithVal = declarationsOf(handoutCss, 'pre.has-values > .copy')
    const fg = channelsOf(rootDecl['--val-fg'] ?? '')
    const bg = parseRgba(rootDecl['--val-bg'] ?? '')
    const chipOnCode = tinted(channelsOf('#0d1117'), bg.rgb, bg.alpha)

    // Assert
    expect(readingStart).toBeGreaterThan(0)
    expect(readingEnd).toBeGreaterThan(readingStart)
    expect(valDecl['font-style']).toBe('normal')
    expect(valDecl['user-select']).toBe('none')
    expect(valDecl['-webkit-user-select']).toBe('none')
    expect(copyWithVal['top']).toBe('auto')
    expect(copyWithVal['bottom']).toBe('6px')
    expect(rootDecl['--val-fg']).toBe('#b1bac4')
    expect(contrastOf(fg, chipOnCode)).toBeGreaterThanOrEqual(4.5)
    expect(handoutCss).toContain('.val-source')
    expect(handoutCss).toContain('.val-block')
    expect(handoutCss).toMatch(
      /@media \(prefers-contrast: more\) \{\s*:root \{ --val-fg: #e6edf3; --val-border: rgba\(255, 255, 255, \.6\); \}/,
    )
  })

  // Value: protects=an @ header that is not a valid GitHub blob URL reports a values: error and renders no Handout card or byAddress entry;
  //   fails_when=mistyped host or non-blob @ URL silently disappears in Explainer or renders a broken link in Handout;
  //   no_claim=checking whether the GitHub repository actually exists
  test('reports a values: error for an invalid @ target and drops it in both Explainer and Handout', () => {
    // Arrange
    const root = document.createElement('div')
    root.append(
      preCode('values', '@ https://gitub.com/acme/shop/blob/main/a.ts#L1-L2\nsource: run\n1: x = 1\n'),
    )

    // Act
    const result = drawValues(root, { handout: true })

    // Assert
    expect(result.errors).toEqual([
      'values: "@ https://gitub.com/acme/shop/blob/main/a.ts" is not a GitHub blob URL',
    ])
    expect(result.byAddress.size).toBe(0)
    expect(root.querySelector('.val-block')).toBeNull()
    expect(root.querySelector('code.language-values')).toBeNull()
  })

  // Value: protects=GitHub blob permalinks carrying ?plain=1 (as in fixtures/code-links/links.tsv) validate as @ targets and normalize to the base blob URL;
  //   fails_when=parseValues strips only #fragment so ?plain=1 fails GITHUB_BLOB_URL validation;
  //   no_claim=non-GitHub hosts
  test('accepts GitHub blob URLs with query parameters such as ?plain=1 on @ headers', () => {
    // Arrange
    const raw = `@ ${CHECKOUT_ADDRESS}?plain=1#L110-L115\nsource: test\n112: cart.items.length = 3\n`

    // Act
    const parsed = parseValues(raw)

    // Assert
    expect(parsed).toEqual({
      target: CHECKOUT_ADDRESS,
      source: 'test',
      entries: [[112, 'cart.items.length = 3']],
      errors: [],
    })
  })
})
