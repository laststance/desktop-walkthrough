import { describe, expect, test } from 'vitest'

import { hljs, vendoredHighlightDigest, type Hljs } from './hljs'
import { DW_SCRIPT, readText } from './pages'
import { loadRules } from './rules'

const { dragScrollStep, languageOf, rowsHtml, splitHighlighted } = loadRules()

/** The rows of a file as the preview draws them: the grammar its path's extension names, the real highlight.js. */
const rowsOf = (path: string, text: string) => rowsHtml(text, languageOf(path, hljs), hljs)

describe('a file is cut into rows without losing what a token is', () => {
  // Value: protects=a block comment over several rows is drawn as a comment on each of its rows, not
  // only on the first; fails_when=a row after the first loses the span that was open at the line break;
  // no_claim=highlight.js and its colours (the HTML here is written by hand), and any layout
  test('a comment over three rows keeps its comment span on each of the three rows', () => {
    // Arrange
    const html = 'x <span class="hljs-comment">/* one\ntwo\nthree */</span> y'

    // Act
    const rows = splitHighlighted(html)

    // Assert
    expect(rows).toEqual([
      'x <span class="hljs-comment">/* one</span>',
      '<span class="hljs-comment">two</span>',
      '<span class="hljs-comment">three */</span> y',
    ])
  })

  // Value: protects=a span inside a span (a template literal with an expression over two rows) is
  // closed and opened again in the same order on the next row; fails_when=the elements are reopened
  // innermost first, or only the outer one is, which would colour the second row wrongly or leave a
  // closing tag with no start; no_claim=highlight.js (the HTML is written by hand)
  test('two nested spans over a line break are closed on the first row and opened again, outer first, on the second', () => {
    // Arrange
    const html = '<span class="hljs-string">`a <span class="hljs-subst">${x\ny}</span> z`</span>'

    // Act
    const rows = splitHighlighted(html)

    // Assert
    expect(rows).toEqual([
      '<span class="hljs-string">`a <span class="hljs-subst">${x</span></span>',
      '<span class="hljs-string"><span class="hljs-subst">y}</span> z`</span>',
    ])
  })

  // Value: protects=a span with two classes (highlight.js writes `hljs-title function_`) is reopened
  // with both; fails_when=the attributes are rebuilt from the first class only, or dropped;
  // no_claim=highlight.js (the HTML is written by hand)
  test('a span with two classes is reopened on the next row with both of them', () => {
    // Arrange
    const html = '<span class="hljs-title function_">a\nb</span>'

    // Act
    const rows = splitHighlighted(html)

    // Assert
    expect(rows).toEqual([
      '<span class="hljs-title function_">a</span>',
      '<span class="hljs-title function_">b</span>',
    ])
  })

  // Value: protects=an empty line in the middle of a file is a row of its own, so every row after it
  // keeps the number the link names; fails_when=empty rows are dropped (all later rows shift up),
  // or a comment that runs through the empty line stops being a comment there;
  // no_claim=highlight.js (the HTML is written by hand)
  test('an empty line in the middle of a file is a row of its own, also inside a comment', () => {
    // Arrange
    const plain = 'a\n\nb'
    const comment = '<span class="hljs-comment">/* a\n\nb */</span>'

    // Act
    const plainRows = splitHighlighted(plain)
    const commentRows = splitHighlighted(comment)

    // Assert
    expect(plainRows).toEqual(['a', '', 'b'])
    expect(commentRows).toEqual([
      '<span class="hljs-comment">/* a</span>',
      '<span class="hljs-comment"></span>',
      '<span class="hljs-comment">b */</span>',
    ])
  })

  // Value: protects=a file with Windows line ends shows the same rows as one with Unix line ends and
  // no stray carriage return at the end of a row, also when the carriage return is the last character
  // inside a span; fails_when=a carriage return stays in the row (the HTML parser would turn it into
  // a second line of the row), or the carriage return inside a span is taken for a lone one;
  // no_claim=highlight.js (the HTML is written by hand)
  test('a file with CRLF line ends gives the rows of an LF file, with no carriage return left', () => {
    // Arrange
    const plain = 'a\r\nb\r\n'
    const insideSpan = '<span class="hljs-comment">// x\r</span>\ny\r\n'

    // Act
    const plainRows = splitHighlighted(plain)
    const spanRows = splitHighlighted(insideSpan)

    // Assert
    expect(plainRows).toEqual(['a', 'b'])
    expect(spanRows).toEqual(['<span class="hljs-comment">// x</span>', 'y'])
  })

  // Value: protects=a carriage return that is no part of a line break never makes a row two lines
  // high (the preview's rows are all 20 px); fails_when=it stays raw in the HTML, which the parser
  // turns into a line break, or it is taken for a line break and every later row number shifts;
  // no_claim=how a web view draws the character (jsdom draws nothing)
  test('a carriage return in the middle of a line stays in its row as a character reference', () => {
    // Arrange
    const html = 'a\rb\nc'

    // Act
    const rows = splitHighlighted(html)

    // Assert
    expect(rows).toEqual(['a&#13;b', 'c'])
  })

  // Value: protects=a file that ends with a line break has as many rows as lines, and the last line
  // break starts no row; fails_when=an empty row appears after the last line (the preview shows a
  // row number the link cannot name, and the number cell widens), or the last line without a line
  // break is lost; no_claim=highlight.js (the HTML is written by hand)
  test.each([
    { name: 'a last line with a line break', html: 'a\nb\n', expected: ['a', 'b'] },
    { name: 'a last line without a line break', html: 'a\nb', expected: ['a', 'b'] },
    { name: 'an empty last line before the last line break', html: 'a\n\n', expected: ['a', ''] },
    { name: 'a file that is one line break', html: '\n', expected: [''] },
    { name: 'an empty file', html: '', expected: [] },
  ])('$name gives the rows of its lines and no row after the last line break', ({ html, expected }) => {
    // Arrange: the case

    // Act
    const rows = splitHighlighted(html)

    // Assert
    expect(rows).toEqual(expected)
  })

  // Value: protects=a "<" that starts no tag never reaches the page as markup; fails_when=it is kept
  // raw (the HTML parser would start an element with whatever follows); no_claim=highlight.js, which
  // escapes every "<" of a file itself (this is the second line of defence)
  test('a less-than sign that starts no tag is kept as text', () => {
    // Arrange
    const html = 'a < b'

    // Act
    const rows = splitHighlighted(html)

    // Assert
    expect(rows).toEqual(['a &lt; b'])
  })
})

describe('the language of a file is its extension, when highlight.js knows it', () => {
  // Value: protects=the extensions of the files that links point at get a grammar (tsx and jsx are
  // aliases, yml is YAML); fails_when=an extension that highlight.js resolves is refused, or the
  // answer is something highlight.js does not resolve to the same grammar;
  // no_claim=the 36 grammars of the real vendored build are all there (only these are tried), and
  // that other builds know the same aliases
  test.each([
    { path: 'src/board/Board.tsx', extension: 'tsx', grammar: 'TypeScript' },
    { path: 'src/api/client.ts', extension: 'ts', grammar: 'TypeScript' },
    { path: 'lib/Parser.php', extension: 'php', grammar: 'php' },
    { path: '.github/workflows/ci.yml', extension: 'yml', grammar: 'YAML' },
    { path: 'docs/README.md', extension: 'md', grammar: 'Markdown' },
    { path: 'src/legacy.js', extension: 'js', grammar: 'JavaScript' },
  ])('$path is read as $extension, the $grammar grammar', ({ path, extension, grammar }) => {
    // Arrange: the real highlight.js of the vendored release

    // Act
    const language = languageOf(path, hljs)

    // Assert
    expect(language).toBe(extension)
    expect(hljs.getLanguage(extension)?.name).toBe(grammar)
  })

  // Value: protects=an upper-case extension is read as its lower-case one; fails_when=the extension
  // is compared as written, so Board.TSX shows as plain text; no_claim=nothing about the grammar
  // (the real highlight.js only answers whether it knows the extension)
  test('an upper-case extension is read as the lower-case one', () => {
    // Arrange: the real highlight.js of the vendored release

    // Act
    const language = languageOf('src/Board.TSX', hljs)

    // Assert
    expect(language).toBe('tsx')
  })

  // Value: protects=a file highlight.js has no grammar for (neon) is shown as plain text, not
  // highlighted by a guess; fails_when=an unknown extension gets some grammar, or the question
  // throws; no_claim=that a neon grammar will never be added (the vendored build has none)
  test('an extension that highlight.js does not know gives no language', () => {
    // Arrange: the real highlight.js of the vendored release

    // Act
    const language = languageOf('config/common.neon', hljs)

    // Assert
    expect(language).toBeNull()
  })

  // Value: protects=a path with no extension is plain text; fails_when=a dot in a folder name or a
  // file name that is only a dot-name (.env) is taken for an extension, or the whole file name is
  // looked up as one; no_claim=nothing about files that do have an extension
  test.each([
    { path: 'Makefile', why: 'a file name with no dot' },
    { path: 'scripts/Makefile', why: 'a file in a folder' },
    { path: 'v1.2/Makefile', why: 'a dot in a folder name only' },
    { path: '.env', why: 'a name that is only a leading dot' },
    { path: 'notes.', why: 'a name that ends with the dot' },
  ])('$path ($why) gives no language', ({ path }) => {
    // Arrange: the real highlight.js of the vendored release

    // Act
    const language = languageOf(path, hljs)

    // Assert
    expect(language).toBeNull()
  })

  // Value: protects=a page whose highlight.js did not load still gets an answer; fails_when=a missing
  // library makes the question throw; no_claim=that the page then draws plain text (a drawing spec does)
  test('no highlight.js gives no language', () => {
    // Arrange: nothing

    // Act
    const language = languageOf('src/a.ts', undefined)

    // Assert
    expect(language).toBeNull()
  })
})

describe('the rows of a file, with the real highlight.js of the vendored release', () => {
  // Value: protects=a .ts, a .tsx and a .php file are coloured (a keyword has its own span);
  // fails_when=the grammar is not found, the extension is read wrongly, or the file is not
  // highlighted at all; no_claim=colours (a stylesheet) and the other tokens of each grammar
  test.each([
    {
      name: 'a .ts file',
      path: 'src/api/client.ts',
      text: 'export const answer: number = 42\n',
      keyword: '<span class="hljs-keyword">const</span>',
    },
    {
      name: 'a .tsx file',
      path: 'src/board/Board.tsx',
      text: 'export function Board() {\n  return <div className="board" />\n}\n',
      keyword: '<span class="hljs-keyword">function</span>',
    },
    {
      name: 'a .php file',
      path: 'lib/Parser.php',
      text: '<?php\nfinal class Parser {}\n',
      keyword: '<span class="hljs-keyword">class</span>',
    },
  ])('$name has a keyword span', ({ path, text, keyword }) => {
    // Arrange: the case

    // Act
    const rows = rowsOf(path, text)

    // Assert
    expect(rows.join('\n')).toContain(keyword)
  })

  // Value: protects=a .neon file, which the vendored highlight.js has no grammar for, is shown as
  // its own text with no highlighting at all; fails_when=a guess (highlightAuto) colours it, or
  // its tab and its colon are changed; no_claim=that no neon grammar exists anywhere
  test('a .neon file has no hljs class in any row', () => {
    // Arrange
    const text = 'services:\n\tfoo: Foo\n'

    // Act
    const rows = rowsOf('config/common.neon', text)

    // Assert
    expect(rows).toEqual(['services:', '\tfoo: Foo'])
    expect(rows.join('\n')).not.toContain('hljs-')
  })

  // Value: protects=a row in the middle of a template literal that spans rows is coloured as a
  // string, because the file is highlighted whole and never row by row;
  // fails_when=the file is highlighted row by row, which draws those rows as code; no_claim=the
  // same for the grammars of other languages (only TypeScript is tried)
  test('a row in the middle of a template literal over several rows carries hljs-string', () => {
    // Arrange
    const text = 'const sql = `\n  select *\n  from users\n`\nexport default sql\n'

    // Act
    const rows = rowsOf('src/sql.ts', text)

    // Assert
    expect(rows).toEqual([
      '<span class="hljs-keyword">const</span> sql = <span class="hljs-string">`</span>',
      '<span class="hljs-string">  select *</span>',
      '<span class="hljs-string">  from users</span>',
      '<span class="hljs-string">`</span>',
      '<span class="hljs-keyword">export</span> <span class="hljs-keyword">default</span> sql',
    ])
  })

  // Value: protects=a link names a row by the number of its line, so the preview has as many rows
  // as the file has lines, for a file with and without the last line break, with one line, with
  // Windows line ends and for an empty file, highlighted or not; fails_when=a row is added after the
  // last line break, a last line without one is lost, or a carriage return makes a row;
  // no_claim=files over 1 MiB (dw never reads them)
  test.each([
    { name: 'a last line with a line break', text: 'const a = 1\nconst b = 2\nconst c = 3\n', count: 3 },
    { name: 'a last line without a line break', text: 'const a = 1\nconst b = 2\nconst c = 3', count: 3 },
    { name: 'one line without a line break', text: 'const a = 1', count: 1 },
    { name: 'one line with a line break', text: 'const a = 1\n', count: 1 },
    { name: 'Windows line ends', text: 'const a = 1\r\nconst b = 2\r\n', count: 2 },
    { name: 'an empty file', text: '', count: 0 },
  ])('$name has $count rows, highlighted or plain', ({ text, count }) => {
    // Arrange: the case

    // Act
    const highlighted = rowsOf('src/a.ts', text)
    const plain = rowsOf('src/a.neon', text)

    // Assert
    expect([highlighted.length, plain.length]).toEqual([count, count])
  })

  // Value: protects=text that looks like markup is shown as text in the plain rows;
  // fails_when="&", "<" or ">" is not escaped, so a file's own tags become tags of the page;
  // no_claim=highlight.js's escaping, which is the other way markup is kept out
  test('plain rows escape the three characters that start markup', () => {
    // Arrange
    const text = '<script>alert(1)</script> & <img src=x onerror=1>\n'

    // Act
    const rows = rowsOf('config/common.neon', text)

    // Assert
    expect(rows).toEqual(['&lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt;img src=x onerror=1&gt;'])
  })

  // Value: protects=a file in a markup language, which highlight.js writes with many spans, still
  // reaches the page as text inside spans only; fails_when=its tags come through as tags;
  // no_claim=every grammar (only the HTML one is tried)
  test('a .html file with a script and an image tag is highlighted with no tag of its own', () => {
    // Arrange
    const text = '<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n'

    // Act
    const markup = rowsOf('public/index.html', text).join('\n')

    // Assert
    expect(markup).not.toMatch(/<(script|img)/)
    expect(markup).toContain('&lt;')
  })

  // Value: protects=the code is drawn, as plain text, when a grammar throws on a text (highlight.js
  // can raise "0 width match regex" in its own rules); fails_when=the error reaches the page and the
  // preview shows nothing; no_claim=that real highlight.js throws on any text we know of: the
  // highlighter here is a stand-in that always throws
  test('a highlighter that throws gives the plain rows', () => {
    // Arrange
    const failing: Hljs = {
      getLanguage: () => ({ name: 'TypeScript' }),
      highlight: () => {
        throw new Error('0 width match regex')
      },
    }

    // Act
    const rows = rowsHtml('a < b\nc\n', 'ts', failing)

    // Assert
    expect(rows).toEqual(['a &lt; b', 'c'])
  })

  // Value: protects=a page whose highlight.js did not load still shows every row, as plain text;
  // fails_when=a missing library makes the rows disappear or throw; no_claim=that the page's own
  // script falls back the same way (a drawing spec does)
  test('no highlight.js gives the plain rows', () => {
    // Arrange: nothing

    // Act
    const rows = rowsHtml('let a = 1\nlet b = 2\n', 'ts', undefined)

    // Assert
    expect(rows).toEqual(['let a = 1', 'let b = 2'])
  })
})

describe('the page scrolls while a selection is dragged near or past an edge of the code', () => {
  /**
   * The code in view of a preview 720 CSS px wide and 506 high: right of number cells 45 px wide,
   * under the 6 px band at the top, above the 6 px band at the bottom.
   */
  const AREA = { left: 45, top: 6, right: 720, bottom: 500 }
  /** Every edge armed: the drag has been farther than 40 px inside from each, as one begun in the middle of the code. */
  const ALL_ARMED = { left: true, top: true, right: true, bottom: true }
  /** The top edge not armed (the drag began in the first visible row and never left its band), the others armed. */
  const TOP_NOT_ARMED = { left: true, top: false, right: true, bottom: true }

  // Value: protects=a reader who drags a selection inside the code, away from its edges, sees the
  // code stand still while the selection grows; fails_when=the band along an edge is wider than 28 px,
  // or a pointer in the middle scrolls the page; no_claim=that the page calls this function only
  // while a drag runs (the page's own specs in dwCode.spec.ts)
  test('a pointer more than 28 px inside every edge of the code scrolls nothing', () => {
    // Arrange
    const middle = { x: 380, y: 250 }
    const nearTopLeft = { x: 74, y: 35 }
    const nearBottomRight = { x: 691, y: 471 }

    // Act
    const steps = [middle, nearTopLeft, nearBottomRight].map((pointer) =>
      dragScrollStep(pointer, AREA, ALL_ARMED),
    )

    // Assert
    expect(steps).toEqual([
      { dx: 0, dy: 0 },
      { dx: 0, dy: 0 },
      { dx: 0, dy: 0 },
    ])
  })

  // Value: protects=issue 12, cause 1: a selection dragged toward the number cells, which cover the
  // first 45 px of the view, scrolls the code to the left while the pointer is still inside the view;
  // fails_when=nothing scrolls until the pointer leaves the view (WebKit's own autoscroll alone), or
  // the band starts at the view's edge instead of the number cells' edge; no_claim=that the page then
  // extends the selection (the on-screen case W23)
  test('at 28 px right of the number cells the page scrolls left 2 px a frame', () => {
    // Arrange
    const pointer = { x: 73, y: 250 }

    // Act
    const step = dragScrollStep(pointer, AREA, ALL_ARMED)

    // Assert
    expect(step).toEqual({ dx: -2, dy: 0 })
  })

  // Value: protects=a selection dragged to the right edge of a wide row scrolls the code to the
  // right at 20 px a frame; fails_when=the speed at the edge differs, or the right edge scrolls left;
  // no_claim=the browser's clamping at the end of the row (it clamps every scroll)
  test('at the right edge of the code the page scrolls right 20 px a frame', () => {
    // Arrange
    const pointer = { x: 720, y: 250 }

    // Act
    const step = dragScrollStep(pointer, AREA, ALL_ARMED)

    // Assert
    expect(step).toEqual({ dx: 20, dy: 0 })
  })

  // Value: protects=issue 12, engineering decision 2: a selection dragged up past the top of the code
  // (onto the header, out of the panel) scrolls up at the edge's 20 px a frame, no faster: outside the
  // view WebKit's own autoscroll adds its speed to the page's; fails_when=the page's speed rises past the
  // edge's, or the top band counts from the view's top instead of from under the 6 px band;
  // no_claim=what WebKit's own autoscroll adds there (measured with the real pointer, 2026-12-08)
  test('32 px above the top of the code the page scrolls up 20 px a frame, as at the edge', () => {
    // Arrange
    const pointer = { x: 380, y: -26 }

    // Act
    const step = dragScrollStep(pointer, AREA, ALL_ARMED)

    // Assert
    expect(step).toEqual({ dx: 0, dy: -20 })
  })

  // Value: protects=a selection dragged down into the band over the bottom of the code scrolls down
  // at a speed that grows with how far into the band it is: 11 px a frame halfway; fails_when=the
  // speed is a step (all or nothing) or grows another way than from 2 at the band's start to 20 at
  // the edge; no_claim=the frame rate (the page scales each step by the time since the last frame)
  test('halfway into the band over the bottom of the code the page scrolls down 11 px a frame', () => {
    // Arrange
    const pointer = { x: 380, y: 486 }

    // Act
    const step = dragScrollStep(pointer, AREA, ALL_ARMED)

    // Assert
    expect(step).toEqual({ dx: 0, dy: 11 })
  })

  // Value: protects=issue 12, criterion 7 with engineering decision 2: the page's speed toward an edge
  // is 2 px a frame where the band begins, 20 at the edge, and 20 past it, however far (WebKit's own
  // autoscroll adds the growth with distance outside the view); fails_when=one of the speeds changes,
  // or the page's speed rises past the edge; no_claim=how far a frame scrolls on screen (the page
  // clamps nothing; the browser does)
  test.each([
    { where: 'at 28 px inside the right edge', x: 692, dx: 2 },
    { where: 'at the right edge', x: 720, dx: 20 },
    { where: 'at 32 px outside the right edge', x: 752, dx: 20 },
    { where: 'at 100 px outside the right edge', x: 820, dx: 20 },
  ])('$where the page scrolls right $dx px a frame', ({ x, dx }) => {
    // Arrange
    const pointer = { x, y: 250 }

    // Act
    const step = dragScrollStep(pointer, AREA, ALL_ARMED)

    // Assert
    expect(step).toEqual({ dx, dy: 0 })
  })

  // Value: protects=a selection dragged into a corner of the code scrolls both ways at once, each
  // axis at the speed of its own edge; fails_when=only one axis scrolls, or one edge's speed is used
  // for both; no_claim=nothing beyond the two numbers
  test('in the bottom-left corner of the code the page scrolls left and down 20 px a frame each', () => {
    // Arrange
    const pointer = { x: 45, y: 500 }

    // Act
    const step = dragScrollStep(pointer, AREA, ALL_ARMED)

    // Assert
    expect(step).toEqual({ dx: -20, dy: 20 })
  })

  // Value: protects=issue 12, criterion 3: a pointer held far outside the panel still scrolls, at the
  // edge's 20 px a frame on each axis, and the page never faster (WebKit's own autoscroll adds its own
  // there); fails_when=a pointer far away makes the page scroll faster than 20 px a frame, or not at
  // all; no_claim=that the preview stays meanwhile (the HUD's rule, hud-unit U78)
  test('a pointer 1000 px above and left of the code scrolls up and left 20 px a frame each', () => {
    // Arrange
    const pointer = { x: -1000, y: -1000 }

    // Act
    const step = dragScrollStep(pointer, AREA, ALL_ARMED)

    // Assert
    expect(step).toEqual({ dx: -20, dy: -20 })
  })

  // Value: protects=issue 12, engineering decision 2: the page's speed stops rising at the edge of the
  // code, so outside the view it adds the edge's speed to WebKit's own autoscroll and no more (both
  // together measured 3280 px/s at 60 px outside with a page that rose to 40 px a frame);
  // fails_when=the page's step grows outside the edge; why_new=the other cases read single speeds, none
  // compares the edge with a point far past it; seam=none, the rule is a pure function of the pointer,
  // the area and the armed edges; no_claim=WebKit's autoscroll itself
  test('the step at the bottom edge of the code and 100 px below it is the same', () => {
    // Arrange
    const atTheEdge = { x: 380, y: 500 }
    const farBelow = { x: 380, y: 600 }

    // Act
    const steps = [atTheEdge, farBelow].map((pointer) => dragScrollStep(pointer, AREA, ALL_ARMED))

    // Assert
    expect(steps).toEqual([
      { dx: 0, dy: 20 },
      { dx: 0, dy: 20 },
    ])
  })

  // Value: protects=issue 12, decision from the pre-landing review: a selection dragged sideways inside
  // the first visible row (which lies wholly inside the top band) scrolls nothing, as on main; fails_when=an
  // edge pulls while the pointer is in its band though the drag never came from farther inside, so the
  // first row's selection scrolls the code up (286 to 207 in about 1.4 s with the real pointer);
  // why_new=every other case of the rule has all four edges armed; seam=none, the rule is a pure function
  // of the pointer, the area and the armed edges; no_claim=when the page arms an edge (dwCode.spec.ts)
  test.each([
    { where: 'where the top band begins, 28 px under the edge', y: 34 },
    { where: 'in the middle of the first row', y: 16 },
    { where: '1 px under the top edge', y: 7 },
  ])('$where, a top edge that is not armed pulls nothing', ({ y }) => {
    // Arrange
    const pointer = { x: 380, y }

    // Act
    const step = dragScrollStep(pointer, AREA, TOP_NOT_ARMED)

    // Assert
    expect(step).toEqual({ dx: 0, dy: 0 })
  })

  // Value: protects=issue 12, decision from the pre-landing review: a drag begun in the first visible
  // row still scrolls up once the pointer goes past the top edge of the code, from 2 px a frame just
  // past it to 20 px a frame 28 px past it, and no faster beyond; fails_when=a top edge that is not
  // armed pulls as an armed one (20 px a frame at the edge already), or not at all, or faster than 20 px
  // a frame far past it; why_new=the outward band exists only for an edge that is not armed; seam=none,
  // a pure function; no_claim=what WebKit's own autoscroll adds outside the view
  test.each([
    { where: '14 px above the top edge', y: -8, up: 11 },
    { where: '28 px above the top edge', y: -22, up: 20 },
    { where: '100 px above the top edge', y: -94, up: 20 },
  ])('$where, a top edge that is not armed pulls up $up px a frame', ({ y, up }) => {
    // Arrange
    const pointer = { x: 380, y }

    // Act
    const step = dragScrollStep(pointer, AREA, TOP_NOT_ARMED)

    // Assert
    expect(step).toEqual({ dx: 0, dy: -up })
  })

  // Value: protects=issue 12, decision 4 from the pre-landing review: a pointer exactly on the top edge of
  // the code (the first pixel row of the first visible row) pulls nothing from an edge that is not armed,
  // and one just past it pulls about 2 px a frame; fails_when=the outward band begins on the edge itself,
  // so a selection along the first row's top pixels scrolls 2 px a frame; why_new=the outward band's cases
  // above all lie well past the edge; seam=none, a pure function; no_claim=how often a real pointer rests
  // on that one pixel row
  test('on the top edge a top edge that is not armed pulls nothing, and 1 px past it about 2.6 px a frame', () => {
    // Arrange
    const onTheEdge = { x: 380, y: 6 }
    const justPast = { x: 380, y: 5 }

    // Act
    const onTheEdgeStep = dragScrollStep(onTheEdge, AREA, TOP_NOT_ARMED)
    const justPastStep = dragScrollStep(justPast, AREA, TOP_NOT_ARMED)

    // Assert: 2 + 1 x 18 / 28 px just past the edge
    expect(onTheEdgeStep).toEqual({ dx: 0, dy: 0 })
    expect(justPastStep.dx).toBe(0)
    expect(justPastStep.dy).toBeCloseTo(-2.643, 3)
  })

  // Value: protects=each edge is armed on its own: a drag begun in the first row and taken to the right
  // edge of the code scrolls right as before, and still not up; fails_when=one flag arms or disarms both
  // axes, or the right edge loses its pull because the top is not armed; why_new=the cases above move
  // the pointer on one axis only; seam=none, a pure function; no_claim=the page's arming of each edge
  test('at the right edge of the first row, with only the top edge not armed, the page scrolls right 20 px a frame and not up', () => {
    // Arrange
    const pointer = { x: 720, y: 16 }

    // Act
    const step = dragScrollStep(pointer, AREA, TOP_NOT_ARMED)

    // Assert
    expect(step).toEqual({ dx: 20, dy: 0 })
  })

  test('an unarmed edge flush with the screen edge pulls gently at 2 px a frame when held on the edge', () => {
    // Arrange: pointer on the code's top edge (y 6), top edge unarmed
    const onTopEdge = { x: 380, y: 6 }

    // Act: without screen edge vs held at screen top edge
    const offScreenEdge = dragScrollStep(onTopEdge, AREA, TOP_NOT_ARMED)
    const atScreenTop = dragScrollStep(onTopEdge, AREA, TOP_NOT_ARMED, { top: true })
    const insideBandAtScreenTop = dragScrollStep({ x: 380, y: 16 }, AREA, TOP_NOT_ARMED, { top: true })

    // Assert
    expect(offScreenEdge).toEqual({ dx: 0, dy: 0 })
    expect(atScreenTop).toEqual({ dx: 0, dy: -2 })
    expect(insideBandAtScreenTop).toEqual({ dx: 0, dy: 0 })
  })
})

describe('highlighting thresholds on large or degenerate files', () => {
  test('skips highlight.js above 256 KiB and above 20,000 rows, returning escaped plain rows', () => {
    // Arrange
    let calls = 0
    const spyHljs = {
      getLanguage: () => ({}),
      highlight: () => {
        calls += 1
        return { value: '<span>highlighted</span>' }
      },
    }
    const overBytes = `const x = "<tag>";\n${'a'.repeat(256 * 1024)}\n`
    const overRows = `${'\n'.repeat(20_001)}<a>\n`

    // Act
    const byBytes = rowsHtml(overBytes, 'ts', spyHljs)
    const byRows = rowsHtml(overRows, 'ts', spyHljs)

    // Assert
    expect(calls).toBe(0)
    expect(byBytes[0]).toBe('const x = "&lt;tag&gt;";')
    expect(byRows[20_001]).toBe('&lt;a&gt;')
  })
})

describe('the highlight.js these specs run', () => {
  // Value: protects=the specs run against the release that dw vendors, byte for byte, so a pass
  // says something about the web view's highlighter; fails_when=dw's pin moves to another release or
  // file and the devDependency stays (or the other way round); no_claim=that the copy in a state
  // folder on a given machine is intact (dw checks that when it fetches the libraries)
  test('is the file dw pins in its EXPLAIN_VENDOR table', () => {
    // Arrange
    const pin =
      /^highlight\.js\|[^|]*\/@highlightjs\/cdn-assets@([0-9.]+)\/highlight\.min\.js\|([0-9a-f]{64})$/m.exec(
        readText(DW_SCRIPT),
      )

    // Act
    const digest = vendoredHighlightDigest()

    // Assert
    expect(pin?.[1]).toBe('11.12.0')
    expect(digest).toBe(pin?.[2])
  })
})
