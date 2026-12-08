import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Not `*.test.ts`: `claude plugin test` treats every `*.test.ts` file under the plugin as a hooks test.
    include: ['src/**/*.spec.ts'],
  },
})
