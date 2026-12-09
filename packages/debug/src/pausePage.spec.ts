import { expect, test } from 'vitest'

import { excerpt, noteMarkdown, pageMarkdown, type PauseSnapshot } from './pausePage'

/** A file of `count` lines: `line 1` … `line <count>`. */
function fileOf(count: number): string {
  return `${Array.from({ length: count }, (_unused, index) => `line ${index + 1}`).join('\n')}\n`
}

const snapshot: PauseSnapshot = {
  n: 3,
  session: 'fe',
  file: '/web/src/CartForm.tsx',
  shownFile: 'src/CartForm.tsx',
  line: 10,
  label: 'onSubmit (CartForm.tsx:10)',
  valueLines: ['count = 3', 'coupon = "WELCOME10"'],
}

// Value: protects=the code of a Pause page is the paused line with up to six lines before and after, and the row the values hang on is the paused line's;
//   fails_when=the row is off by one at a file's first or last lines, or a line outside the file is shown;
//   no_claim=none beyond protects
test('the excerpt and the row of the paused line at the start, the middle and the end of a file', () => {
  // Arrange
  const source = fileOf(20)

  // Act
  const atStart = excerpt(source, 2)
  const inMiddle = excerpt(source, 10)
  const atEnd = excerpt(source, 20)
  const pastEnd = excerpt(source, 21)

  // Assert
  expect(atStart).toEqual({ code: fileOf(8).trimEnd(), row: 2 })
  expect(inMiddle?.code.split('\n')).toEqual([
    'line 4',
    'line 5',
    'line 6',
    'line 7',
    'line 8',
    'line 9',
    'line 10',
    'line 11',
    'line 12',
    'line 13',
    'line 14',
    'line 15',
    'line 16',
  ])
  expect(inMiddle?.row).toBe(7)
  expect(atEnd?.code.split('\n').at(-1)).toBe('line 20')
  expect(atEnd?.row).toBe(7)
  expect(pastEnd).toBeNull()
})

// Value: protects=a frame's label reaches the page as the debugger wrote it: PHP's `__invoke` and `{closure}` are code, not Markdown, and a frame without a label leaves no empty mark;
//   fails_when=the label is written as plain text (`__invoke` turns bold and loses its underscores), or an empty label leaves `（・be）`;
//   no_claim=that the HUD draws inline code this way (the page template has its own tests in packages/codepreview)
test('the position line keeps a frame label as code, and leaves an empty one out', () => {
  // Arrange
  const phpFrame = {
    ...snapshot,
    session: 'be',
    label: 'CartController.php:42, App\\Http\\CartController->__invoke()',
  }
  const noLabel = { ...snapshot, session: 'be', label: '' }
  const page = { meaning: '', title: 't', source: null, picture: null }

  // Act
  const withLabel = pageMarkdown({ ...page, snapshot: { ...phpFrame, valueLines: [] } })
  const withoutLabel = pageMarkdown({ ...page, snapshot: { ...noLabel, valueLines: [] } })

  // Assert
  expect(withLabel).toBe(
    '**止まった位置** `src/CartForm.tsx:10`（`CartController.php:42, App\\Http\\CartController->__invoke()`・be）\n',
  )
  expect(withoutLabel).toBe('**止まった位置** `src/CartForm.tsx:10`（be）\n')
})

// Value: protects=a Pause page is valid for dw explain: the meaning, the paused position, the code in its language, a values fence (source: run) whose rows are the paused line's, and the picture;
//   fails_when=the values sit on another row than the paused line, the fence lacks `source: run`, or the image path is not ../images/;
//   no_claim=that the HUD draws it (the page template has its own tests in packages/codepreview)
test('a page holds the meaning, the position, the code with its values on the paused row, and the picture', () => {
  // Arrange
  const page = {
    meaning: 'カートの中身をサーバーに送る。\n',
    title: '1/3 送信ボタン',
    snapshot,
    source: fileOf(20),
    picture: 'pause-20261209-231500-3.png',
  }

  // Act
  const markdown = pageMarkdown(page)

  // Assert
  expect(markdown).toBe(
    [
      'カートの中身をサーバーに送る。',
      '',
      '**止まった位置** `src/CartForm.tsx:10`（`onSubmit (CartForm.tsx:10)`・fe）',
      '',
      '```tsx',
      'line 4',
      'line 5',
      'line 6',
      'line 7',
      'line 8',
      'line 9',
      'line 10',
      'line 11',
      'line 12',
      'line 13',
      'line 14',
      'line 15',
      'line 16',
      '```',
      '',
      '```values',
      'source: run',
      '7: count = 3',
      '7: coupon = "WELCOME10"',
      '```',
      '',
      '<img src="../images/pause-20261209-231500-3.png" alt="1/3 送信ボタン のときのブラウザ" width="860">',
      '',
    ].join('\n'),
  )
})

// Value: protects=a Pause without values has no values fence, and one without a picture no image line;
//   fails_when=an empty values fence (dw explain reports it as a problem) or a broken image line is written;
//   no_claim=none beyond protects
test('a page without values and without a picture has no values fence and no image', () => {
  // Arrange
  const page = {
    meaning: '何も持たない行。',
    title: '2/3',
    snapshot: { ...snapshot, valueLines: [] },
    source: fileOf(20),
    picture: null,
  }

  // Act
  const markdown = pageMarkdown(page)

  // Assert
  expect(markdown).not.toContain('```values')
  expect(markdown).not.toContain('<img')
  expect(markdown.endsWith('line 16\n```\n')).toBe(true)
})

// Value: protects=when the local file cannot be read (a file of the server's, a built chunk) the page has no code and no fence, and the values follow the position as a list;
//   fails_when=the values are dropped, or a values fence is written with no code block above it (dw explain reports an orphan block);
//   no_claim=none beyond protects
test('a page for a file that cannot be read lists the values under the position', () => {
  // Arrange
  const page = { meaning: 'サーバー側の処理。', title: '3/3', snapshot, source: null, picture: null }

  // Act
  const markdown = pageMarkdown(page)

  // Assert
  expect(markdown).toBe(
    [
      'サーバー側の処理。',
      '',
      '**止まった位置** `src/CartForm.tsx:10`（`onSubmit (CartForm.tsx:10)`・fe）',
      '',
      '- `count = 3`',
      '- `coupon = "WELCOME10"`',
      '',
    ].join('\n'),
  )
})

// Value: protects=text from the program cannot break the page: code that holds a fence gets a longer one, a frame label like <anonymous> and a title with quotes are escaped;
//   fails_when=a ``` line in the source ends the code block early, or `<anonymous>` is read as a tag and vanishes;
//   no_claim=the Explainer's own sanitizing of the page
test('code with a fence in it, a label with angle brackets and a title with quotes stay text', () => {
  // Arrange
  const page = {
    meaning: 'Markdown を組み立てる。',
    title: '"引用" <b>',
    snapshot: {
      ...snapshot,
      file: '/web/docs.md',
      shownFile: 'docs.md',
      line: 2,
      label: '<anonymous>',
      valueLines: [],
    },
    source: 'intro\n```js\nconst x = 1\n```\n',
    picture: 'p.png',
  }

  // Act
  const markdown = pageMarkdown(page)

  // Assert
  // Inside inline code the angle brackets are text as they are
  expect(markdown).toContain('（`<anonymous>`・fe）')
  expect(markdown).toContain('````\nintro\n```js\nconst x = 1\n```\n````')
  expect(markdown).toContain('alt="&quot;引用&quot; &lt;b&gt; のときのブラウザ"')
})

// Value: protects=the Note of a Pause is the meaning, then 値 and the values as inline code; a value that holds a backtick stays inside its code span;
//   fails_when=the values are missing from the Note, or a backtick in a value ends the code span early;
//   no_claim=where the HUD places the Note: live check L3
test('a note holds the meaning and the values as inline code', () => {
  // Arrange
  const withValues = { meaning: 'カートを送る。\n', valueLines: ['count = 3', 'tpl = `a`'] }
  const withoutValues = { meaning: 'カートを送る。\n', valueLines: [] }

  // Act
  const note = noteMarkdown(withValues)
  const bare = noteMarkdown(withoutValues)

  // Assert
  expect(note).toBe('カートを送る。\n\n**値**\n\n- `count = 3`\n- `` tpl = `a` ``\n')
  expect(bare).toBe('カートを送る。\n')
})

// Value: protects=a credential written in the source beside the paused line is masked in the page's code, like one among the values;
//   fails_when=the excerpt is copied as it is: a token in the file reaches the record's page and handbook before any Handout check;
//   no_claim=which shapes count as a secret (hooks/secrets.ts decides; a GitHub token shape is used here)
test('a secret-shaped text in the code around the paused line is masked', () => {
  // Arrange: built here so that no token-shaped text stands in this file
  const tokenShaped = `ghp_${'a1B2c3D4e5F6'.repeat(3)}`
  const source = ['const a = 1', `const key = '${tokenShaped}'`, 'send(a, key)'].join('\n')

  // Act
  const page = pageMarkdown({
    meaning: '送る。',
    title: '送信',
    snapshot: {
      n: 1,
      session: 'fe',
      file: '/web/a.ts',
      shownFile: 'a.ts',
      line: 3,
      label: 'send()',
      valueLines: [],
    },
    source,
    picture: null,
  })

  // Assert
  expect(page).not.toContain(tokenShaped)
  expect(page).toContain('const a = 1')
  expect(page).toContain('send(a, key)')
})

// Value: protects=a private key written in the source is masked line by line from where it begins in the file: an excerpt that starts inside the key shows none of it; and a frame label with a line break stays one line of code;
//   fails_when=the key's first line lies above the excerpt and its body is copied into the page; or a label with a blank line ends the code span and the rest is read as Markdown;
//   no_claim=a key that is not between BEGIN and END lines
test('a private key that begins above the excerpt is masked, and a label keeps to one line', () => {
  // Arrange: the key's BEGIN line is 8 lines above the paused line (the excerpt reaches 6 lines up)
  const body = ['bGluZTE=', 'bGluZTI=', 'bGluZTM=']
  const source = [
    'const pem = `',
    `-----BEGIN ${'PRIVATE'} KEY-----`,
    ...body,
    `-----END ${'PRIVATE'} KEY-----`,
    '`',
    'const a = 1',
    'const b = 2',
    'send(a, b)',
  ].join('\n')

  // Act
  const page = pageMarkdown({
    meaning: '送る。',
    title: '送信',
    snapshot: {
      n: 1,
      session: 'fe',
      file: '/web/a.ts',
      shownFile: 'a.ts',
      line: 10,
      label: 'send\n\n<b>x</b>',
      valueLines: [],
    },
    source,
    picture: null,
  })

  // Assert
  for (const line of body) expect(page).not.toContain(line)
  expect(page).toContain('send(a, b)')
  expect(page).toContain('`send <b>x</b>`')
})

// Value: protects=a secret whose key stands on the line above its value is masked in the page's code, as it would be on one line;
//   fails_when=the code is masked one line at a time: `"token":` on one line and the credential on the next reach the record's page;
//   no_claim=a value more than one line below its key
test('a credential on the line below its key is masked', () => {
  // Arrange: built here so that no credential-shaped text stands in this file
  const credential = `${'a1B2c3D4'.repeat(2)}`
  const source = [
    'const config = {',
    '  "token":',
    `    "${credential}",`,
    '  "retries": 3,',
    '}',
    'send(config)',
  ].join('\n')

  // Act
  const page = pageMarkdown({
    meaning: '送る。',
    title: '送信',
    snapshot: {
      n: 1,
      session: 'fe',
      file: '/web/a.ts',
      shownFile: 'a.ts',
      line: 6,
      label: 'send()',
      valueLines: [],
    },
    source,
    picture: null,
  })

  // Assert
  expect(page).not.toContain(credential)
  expect(page).toContain('"retries": 3,')
})

// Value: protects=a credential on the line below its key is masked also when that line holds a second credential the masker finds by itself;
//   fails_when=the two lines are read together only when the value's line was left as it was: the second credential is masked and the first one reaches the record's page;
//   no_claim=a value more than one line below its key
test('a credential below its key is masked beside a second credential on its line', () => {
  // Arrange: built here so that no credential-shaped text stands in this file
  const first = 'a1B2c3D4'.repeat(2)
  const second = 'x9Y8z7W6'.repeat(2)
  const source = [
    'const config = {',
    '  "token":',
    `    "${first}", "apiKey": "${second}",`,
    '}',
    'send(config)',
  ].join('\n')

  // Act
  const page = pageMarkdown({
    meaning: '送る。',
    title: '送信',
    snapshot: { ...snapshot, line: 5, valueLines: [] },
    source,
    picture: null,
  })

  // Assert
  expect(page).not.toContain(first)
  expect(page).not.toContain(second)
  expect(page).toContain('    "•••", "apiKey": "•••",')
  expect(page).toContain('send(config)')
})

// Value: protects=a secret-shaped text quoted in the Pause's explanation is masked on the page and on the Note, like the values;
//   fails_when=the `--meaning` text is copied as it is: a token quoted from the paused program reaches the record, the Note and a Handout;
//   no_claim=a secret with no shape the masker knows
test('a credential quoted in the meaning is masked on the page and on the Note', () => {
  // Arrange: built here so that no credential-shaped text stands in this file
  const credential = `ghp_${'a1B2c3D4'.repeat(3)}`
  const meaning = `ここで \`${credential}\` を送る。`

  // Act
  const page = pageMarkdown({
    meaning,
    title: '送信',
    snapshot: { ...snapshot, valueLines: [] },
    source: null,
    picture: null,
  })
  const note = noteMarkdown({ meaning, valueLines: [] })

  // Assert
  expect(page).not.toContain(credential)
  expect(page).toContain('ここで `ghp_•••` を送る。')
  expect(note).toBe('ここで `ghp_•••` を送る。\n')
})

// Value: protects=a Pause page is built for code that holds one very long line of backtick runs (generated code);
//   fails_when=the runs are spread into the arguments of one call: beyond what a call takes, building the page throws RangeError and neither the page nor the Note is written;
//   no_claim=how the Explainer draws such a line
test('code with hundreds of thousands of backtick runs still gets its page', () => {
  // Arrange
  const source = `${'` '.repeat(600_000)}\nsend()\n`

  // Act
  const page = pageMarkdown({
    meaning: '送る。',
    title: '送信',
    snapshot: { ...snapshot, line: 2, valueLines: [] },
    source,
    picture: null,
  })

  // Assert
  expect(page).toContain('\n```tsx\n` ` ')
  expect(page).toContain('\nsend()\n```\n')
})
