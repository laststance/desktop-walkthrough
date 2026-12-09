import { expect, test } from 'vitest'

import { plainPath } from './plainPath'

// Value: protects=a file URL a debugger reports is read the way Node reads file URLs: escapes decoded, and a query or a fragment (a bundler's `?v=…`) is no part of the path, so dw finds the source file;
//   fails_when=`?v=1a2b` or `#L3` stays in the path: dw cannot read the file, shows no code on the Pause page and cannot match the breakpoint's place;
//   no_claim=which debuggers report such URLs (none was seen live)
test('a file URL with a query or a fragment names the file without them', () => {
  // Arrange
  const withQuery = 'file:///Users/me/web/src/Cart%20Form.tsx?v=1a2b'
  const withFragment = 'file://localhost/Users/me/web/src/a.ts#L3'

  // Act
  const fromQuery = plainPath(withQuery)
  const fromFragment = plainPath(withFragment)

  // Assert
  expect(fromQuery).toBe('/Users/me/web/src/Cart Form.tsx')
  expect(fromFragment).toBe('/Users/me/web/src/a.ts')
})

// Value: protects=a file URL Node refuses to turn into a path (a stray % that is no escape, another host) still gives its path as written, and a plain path is left as it is;
//   fails_when=one such URL ends the command with an exception, or a plain path is changed;
//   no_claim=that an IDE reports such URLs
test('a file URL that cannot be decoded keeps its path as written, and a plain path stays as it is', () => {
  // Arrange
  const strayPercent = 'file:///Users/me/web/100%.ts'
  const otherHost = 'file://build-host/Users/me/web/a.ts'

  // Act
  const fromStrayPercent = plainPath(strayPercent)
  const fromOtherHost = plainPath(otherHost)
  const plain = plainPath('/Users/me/web/src/a.ts')

  // Assert
  expect(fromStrayPercent).toBe('/Users/me/web/100%.ts')
  expect(fromOtherHost).toBe('/Users/me/web/a.ts')
  expect(plain).toBe('/Users/me/web/src/a.ts')
})
