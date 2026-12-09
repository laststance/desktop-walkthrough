import { expect, test } from 'vitest'

import type { Value } from './backend'
import { chooseValues, valueLine, type ValueReaders } from './values'

/** The value `key` of `known`, as a debugger answers: a value, or a refusal for one it does not have. */
function read(known: Record<string, string>, key: string): Promise<Value> {
  const value = known[key]
  return value === undefined
    ? Promise.reject(new Error(`the debugger has no ${key}`))
    : Promise.resolve({ name: key, value, hasChildren: false })
}

/** A frame with these top-level values; a nested value and an expression are read from the two maps. */
function frameWith(
  topLevel: [name: string, value: string][],
  nested: Record<string, string> = {},
  evaluated: Record<string, string> = {},
): ValueReaders {
  return {
    topLevel: topLevel.map(([name, value]) => ({ name, value, hasChildren: false })),
    valueAt: (valuePath) => read(nested, valuePath.join('.')),
    evaluate: (expression) => read(evaluated, expression),
  }
}

// Value: protects=the values on a Note and a page are the asked-for ones first, in the order asked, then the ones the paused line names;
//   fails_when=the order asked is lost, a value is shown twice, or a name that is only part of another word (`id` in `valid`) is picked;
//   no_claim=none beyond protects
test('the asked-for values come first, then the values the paused line names', async () => {
  // Arrange
  const frame = frameWith([
    ['id', '7'],
    ['total', '4200'],
    ['cart', '{items: 2}'],
    ['coupon', '"WELCOME10"'],
  ])

  // Act
  const chosen = await chooseValues(['coupon'], '  const valid = check(cart, coupon, total)', frame)

  // Assert
  expect(chosen).toEqual([
    { name: 'coupon', value: '"WELCOME10"' },
    { name: 'total', value: '4200' },
    { name: 'cart', value: '{items: 2}' },
  ])
})

// Value: protects=a Pause shows six values at most;
//   fails_when=a value past the cap is shown (a Note that no longer fits under the browser);
//   no_claim=none beyond protects
test('six values are shown at most', async () => {
  // Arrange
  const frame = frameWith([
    ['a', '1'],
    ['b', '2'],
    ['c', '3'],
    ['d', '4'],
    ['e', '5'],
    ['f', '6'],
    ['g', '7'],
  ])

  // Act
  const chosen = await chooseValues(['g'], 'use(a, b, c, d, e, f, g)', frame)

  // Assert
  expect(chosen.map((value) => value.name)).toEqual(['g', 'a', 'b', 'c', 'd', 'e'])
})

// Value: protects=with nothing asked for and no name on the paused line, the frame's first six values are shown;
//   fails_when=such a Pause shows no value at all;
//   no_claim=none beyond protects
test('without a request and without a name on the line, the first values of the frame are shown', async () => {
  // Arrange
  const frame = frameWith([
    ['$request', '{Request}'],
    ['$user', '{User}'],
  ])

  // Act
  const withLine = await chooseValues([], '    return view("cart");', frame)
  const withoutFile = await chooseValues([], null, frame)

  // Assert
  expect(withLine.map((value) => value.name)).toEqual(['$request', '$user'])
  expect(withoutFile.map((value) => value.name)).toEqual(['$request', '$user'])
})

// Value: protects=a dotted entry is read as a path below a top-level value, also for a PHP name with its $;
//   fails_when=a dotted entry is evaluated as an expression or looked up as one name;
//   no_claim=the child names a debugger uses for list items (`[0]` or `0`)
test('a dotted entry is read as a path below a value', async () => {
  // Arrange
  const frame = frameWith([['$cart', '{Cart}']], { '$cart.items': 'array(2)' })

  // Act
  const chosen = await chooseValues(['$cart.items'], null, frame)

  // Assert
  expect(chosen).toEqual([{ name: '$cart.items', value: 'array(2)' }])
})

// Value: protects=an entry with any other character is evaluated as an expression; a name the frame does not list is asked of the evaluator; one the debugger cannot read is kept and says so;
//   fails_when=an expression is looked up as a name, or an unreadable entry disappears from the Note without a word;
//   no_claim=none beyond protects
test('an expression is evaluated, and an entry that cannot be read says so', async () => {
  // Arrange
  const frame = frameWith(
    [['items', 'Array(2)']],
    {},
    { 'items.length > 1': 'true', router: '{pathname: "/cart"}' },
  )

  // Act
  const chosen = await chooseValues(['items.length > 1', 'router', 'gone', 'gone.deeper'], null, frame)

  // Assert
  expect(chosen).toEqual([
    { name: 'items.length > 1', value: 'true' },
    { name: 'router', value: '{pathname: "/cart"}' },
    { name: 'gone', value: '(not readable here)' },
    { name: 'gone.deeper', value: '(not readable here)' },
  ])
})

// Value: protects=a value whose name says it is a secret is never shown, whatever its text;
//   fails_when=a token-named value is shown on the Note, the page or the Handout;
//   no_claim=a secret under a name that says nothing (the next test covers its shape)
test('a value with a secret-sounding name is masked', () => {
  // Arrange
  const names = [
    'apiKey',
    'api_key',
    'sessionId',
    'csrfToken',
    'password',
    'Authorization',
    'cookieJar',
    'clientSecret',
  ]

  // Act
  const lines = names.map((name) => valueLine({ name, value: '"plain-looking-text"' }))

  // Assert
  expect(lines).toEqual([
    'apiKey = •••',
    'api_key = •••',
    'sessionId = •••',
    'csrfToken = •••',
    'password = •••',
    'Authorization = •••',
    'cookieJar = •••',
    'clientSecret = •••',
  ])
})

// Value: protects=a secret-shaped text is masked under any name (the shapes the Mirror hides and a Handout refuses);
//   fails_when=a token is shown because its variable has a harmless name;
//   no_claim=that every secret has a known shape (the same limit maskSecrets has)
test('a secret-shaped text is masked under a harmless name', () => {
  // Arrange
  const githubToken = `ghp_${'a1B2c3D4e5F6'.repeat(3)}`

  // Act
  const line = valueLine({ name: 'header', value: `"Bearer ${githubToken}"` })

  // Assert
  expect(line).not.toContain('ghp_')
  expect(line).toContain('•••')
})

// Value: protects=a value is one line of 80 characters at most: line breaks and runs of spaces collapsed, a longer line cut to 79 characters and an ellipsis;
//   fails_when=a line is longer than 80 characters or keeps a line break (it would break the page's values fence);
//   no_claim=none beyond protects
test('a value is written on one line of 80 characters at most', () => {
  // Arrange
  const short = { name: 'cart', value: '{\n  items: 2,\n  total: 4200\n}' }
  const long = { name: 'html', value: `"${'x'.repeat(200)}"` }

  // Act
  const shortLine = valueLine(short)
  const longLine = valueLine(long)

  // Assert
  expect(shortLine).toBe('cart = { items: 2, total: 4200 }')
  expect(longLine).toBe(`html = "${'x'.repeat(71)}…`)
  expect([...longLine]).toHaveLength(80)
})
