import { expect, test } from 'vitest'

import type { Value } from './backend'
import { chooseValues, splitValues, type ValueReaders, valueLine } from './values'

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

// Value: protects=for a frame whose debugger lists no values (PhpStorm's JavaScript debugger) the asked-for entries and then the names on the paused line are evaluated: no keyword, no property behind a dot, no called name, nothing in quotes, and a name that is no value there is passed over;
//   fails_when=such a Pause shows no values, a path is looked up in a list that is empty, or `const`, `status` of `response.status` or a text inside quotes is evaluated;
//   no_claim=which names a real page has in scope: live check L3
test('for a frame that lists no values, the names on the paused line are evaluated', async () => {
  // Arrange: the frame lists nothing; the evaluator knows these, and `total` is not initialised yet
  const evaluated: string[] = []
  const known: Record<string, string> = {
    'body.total': '1200',
    body: 'Object {total: 1200}',
    response: 'Response',
    label: '"カート"',
  }
  const frame: ValueReaders = {
    topLevel: [],
    valueAt: () =>
      Promise.reject(new Error("Property 'body' not found at path level 0. Available properties: []")),
    evaluate: (expression) => {
      evaluated.push(expression)
      return read(known, expression)
    },
  }

  // Act
  const chosen = await chooseValues(
    ['body.total'],
    "  const total = await sum(body.items, response.status, 'label') // label of the cart",
    frame,
  )

  // Assert
  expect(chosen).toEqual([
    { name: 'body.total', value: '1200' },
    { name: 'body', value: 'Object {total: 1200}' },
    { name: 'response', value: 'Response' },
  ])
  expect(evaluated).toEqual(['body.total', 'total', 'body', 'response'])
})

// Value: protects=PHP's superglobals are never picked unasked (they preview the environment, cookies and request data), and an asked-for $_ENV, $_SERVER, $_COOKIE or $_SESSION, or anything below or around one, is masked;
//   fails_when=a Pause in PHP shows the server's environment or a cookie on the Note, the page or the Handout;
//   no_claim=secrets in an application's own variables under a name that says nothing
test("PHP's superglobals are never picked unasked, and the secret ones are masked when asked for", async () => {
  // Arrange: a PHP frame as PhpStorm lists it, superglobals first
  const frame = frameWith([
    ['$_COOKIE', '["PHPSTORM"]'],
    ['$_ENV', '["php-fpm", "8.3.37", +48 more]'],
    ['$_GET', '[]'],
    ['$_SERVER', '{array[58]}'],
    ['$GLOBALS', '{array[9]}'],
    ['$count', '3'],
  ])

  // Act
  const unasked = await chooseValues([], '$total = price($_GET, $count);', frame)
  const withoutLine = await chooseValues([], null, frame)
  const asked = [
    { name: '$_ENV', value: '["php-fpm", "8.3.37"]' },
    { name: '$_SERVER.HTTP_HOST', value: '"app.test"' },
    { name: "json_encode($_SESSION['user'])", value: '"{}"' },
    { name: '$_ENVIRONMENT', value: '"staging"' },
  ].map(valueLine)

  // Assert
  expect(unasked).toEqual([{ name: '$count', value: '3' }])
  expect(withoutLine).toEqual([{ name: '$count', value: '3' }])
  expect(asked).toEqual([
    '$_ENV = •••',
    '$_SERVER.HTTP_HOST = •••',
    "json_encode($_SESSION['user']) = •••",
    '$_ENVIRONMENT = "staging"',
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

// Value: protects=a secret-named field inside a value's preview is masked although the value's own name is harmless: an object's password, a PHP array's "token" key, a nested session;
//   fails_when=`body = Object {password: "hunter2"}` reaches the Note, the page and a Handout as it is (dw picks `body` unasked when the paused line names it);
//   no_claim=every preview format of every debugger (JavaScript object previews and PHP arrays, as PhpStorm 2026.3.1 prints them)
test('a secret-named field inside a preview is masked', () => {
  // Act
  const lines = [
    valueLine({ name: 'body', value: 'Object {email: "a@b.c", password: "hunter2"}' }),
    valueLine({ name: '$request', value: '["token" => "t-1 2", "page" => 3]' }),
    valueLine({ name: 'state', value: 'Object {session: {id: 1, user: "x"}, total: 5}' }),
    valueLine({ name: 'body', value: 'Object {total: 1200}' }),
  ]

  // Assert
  expect(lines).toEqual([
    'body = Object {email: "a@b.c", password: •••}',
    '$request = ["token" => •••, "page" => 3]',
    'state = Object {session: •••, total: 5}',
    'body = Object {total: 1200}',
  ])
})

// Value: protects=a secret-named field is masked with all of its value however deep it nests, and to the end when the debugger cut the preview off; short names (`pass`, `dbPass`, `auth`, `credentials`) count as secret, words that only begin like them do not;
//   fails_when=`session: {user: {id: 1}, sid: "x"}` keeps its `sid`, a cut-off preview shows the rest of a secret, `dbPass = "hunter2"` is shown, or `passed` and `author` are hidden;
//   no_claim=every name a team may give a secret
test('a secret field is masked whole, and short secret names count', () => {
  // Act
  const lines = [
    valueLine({ name: 'state', value: 'Object {session: {user: {id: 1}, sid: "sample"}, total: 5}' }),
    valueLine({ name: 'state', value: 'Object {total: 5, token: {a: [1, {b: "x' }),
    valueLine({ name: 'dbPass', value: '"hunter2"' }),
    valueLine({
      name: 'form',
      value: 'Object {user: "admin", pass: "hunter2", auth: "x", credentials: {k: 1}}',
    }),
    valueLine({ name: 'passed', value: '3' }),
    valueLine({ name: 'post', value: 'Object {author: "ann", passenger: 2}' }),
  ]

  // Assert
  expect(lines).toEqual([
    'state = Object {session: •••, total: 5}',
    'state = Object {total: 5, token: •••',
    'dbPass = •••',
    'form = Object {user: "admin", pass: •••, auth: •••, credentials: •••}',
    'passed = 3',
    'post = Object {author: "ann", passenger: 2}',
  ])
})

// Value: protects=a secret field's value is masked to its end when it is several words (`Authorization: Bearer …`), and a secret field inside a text that holds JSON (escaped quotes) is masked too;
//   fails_when=only `Bearer` is replaced and the token after it stays; or `"{\"password\":\"hunter2\"}"` shows its password;
//   no_claim=every way a text can hold another text
test('a secret field of several words, and one inside escaped JSON, are masked whole', () => {
  // Arrange: built here so that no token-shaped text stands in this file
  const opaque = `${'ab12'.repeat(6)}`

  // Act
  const lines = [
    valueLine({ name: 'headers', value: `Object {Authorization: Bearer ${opaque}, Accept: "*/*"}` }),
    valueLine({ name: 'payload', value: '"{\\"email\\":\\"a@b.c\\",\\"password\\":\\"hunter2\\"}"' }),
    valueLine({ name: 'request', value: 'Object {Cookie: theme=dark; sid=abc123, Accept: "*/*"}' }),
    valueLine({ name: 'payload', value: '"{\\"password\\":\\"a\\\\\\"example\\",\\"n\\":1}"' }),
    valueLine({ name: 'payload', value: '"{\\"password\\":\\"a\\\\\\\\\\",\\"n\\":1}"' }),
    valueLine({ name: 'request', value: 'Object {Cookie: theme=(dark); sid=abc123, Accept: "*/*"}' }),
    valueLine({ name: 'config', value: '{"db.password":"test-only","db.host":"h"}' }),
  ]

  // Assert
  expect(lines).toEqual([
    'headers = Object {Authorization: •••, Accept: "*/*"}',
    'payload = "{\\"email\\":\\"a@b.c\\",\\"password\\":•••}"',
    'request = Object {Cookie: •••, Accept: "*/*"}',
    'payload = "{\\"password\\":•••,\\"n\\":1}"',
    'payload = "{\\"password\\":•••,\\"n\\":1}"',
    'request = Object {Cookie: •••, Accept: "*/*"}',
    'config = {"db.password":•••,"db.host":"h"}',
  ])
})

// Value: protects=--values is cut at its commas only between entries: an expression keeps the commas inside its brackets and quotes;
//   fails_when=`items.slice(0, 2)` becomes two entries that cannot be read, and both count toward the six values shown;
//   no_claim=unbalanced brackets (the rest of the text is then one entry)
test('a --values list is cut at the commas between entries, not inside an expression', () => {
  // Act
  const entries = splitValues(' count, items.slice(0, 2),names["a,b"] , f(\'x,y\', [1, 2]),, ')

  // Assert
  expect(entries).toEqual(['count', 'items.slice(0, 2)', 'names["a,b"]', "f('x,y', [1, 2])"])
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

// Value: protects=`pass` and `auth` standing as a name of their own are secret in any case: a value named `Auth`, `Pass`, `AUTH` or `user_Auth` is never shown;
//   fails_when=a credential under a variable named `Auth` reaches the Note, the page and a Handout as it is, or a name that only begins or ends like them (`Author`, `Passed`, `compass`) is hidden;
//   no_claim=every name a team may give a secret
test('a value named Auth or Pass is masked in any case', () => {
  // Act
  const lines = ['Auth', 'Pass', 'AUTH', '$Auth', 'user_Auth', 'Author', 'Passed', 'compass'].map((name) =>
    valueLine({ name, value: '"plain-looking-text"' }),
  )

  // Assert
  expect(lines).toEqual([
    'Auth = •••',
    'Pass = •••',
    'AUTH = •••',
    '$Auth = •••',
    'user_Auth = •••',
    'Author = "plain-looking-text"',
    'Passed = "plain-looking-text"',
    'compass = "plain-looking-text"',
  ])
})

// Value: protects=a value that is one long word with no field in it (an encoded file) is written in time that grows with its length;
//   fails_when=the search for field keys reads the rest of the word again from each of its characters: 220,000 characters then take minutes and `dw debug show` hangs at the Pause (this test runs into its time limit);
//   no_claim=a time in milliseconds
test('a long value with no field in it is written without reading it again from every character', () => {
  // Arrange
  const encoded = 'QUJDREVGR0g'.repeat(20_000)

  // Act
  const line = valueLine({ name: 'file', value: encoded })

  // Assert
  expect(line).toBe('file = QUJDREVGR0gQUJDREVGR0gQUJDREVGR0gQUJDREVGR0gQUJDREVGR0gQUJDREVGR0gQUJDRE…')
})

// Value: protects=six asked-for values fill a Pause: nothing else is read from the debugger;
//   fails_when=the names on the paused line are still evaluated one by one and then dropped: each is a call to the IDE that the Pause waits for;
//   no_claim=none beyond protects
test('with six asked-for values, the names on the paused line are not read', async () => {
  // Arrange: a frame that lists nothing, so every read is an evaluation
  const evaluated: string[] = []
  const frame: ValueReaders = {
    topLevel: [],
    valueAt: () => Promise.reject(new Error('no such path')),
    evaluate: (expression) => {
      evaluated.push(expression)
      return Promise.resolve({ name: expression, value: '1', hasChildren: false })
    },
  }

  // Act
  const chosen = await chooseValues(['a', 'b', 'c', 'd', 'e', 'f'], 'const total = sum(cart, coupon)', frame)

  // Assert
  expect(chosen.map((value) => value.name)).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  expect(evaluated).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
})
