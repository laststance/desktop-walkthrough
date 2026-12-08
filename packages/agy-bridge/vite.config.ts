import { builtinModules } from 'node:module'
import { defineConfig } from 'vite'

const nodeBuiltins = new Set([...builtinModules, ...builtinModules.map((mod) => `node:${mod}`)])

/**
 * Single-file Node ESM bundle for Antigravity hooks and `dw watch-inbox`.
 * Committed under `dist/bridge.mjs` so runtime execution needs only `node`, not `node_modules`.
 */
export default defineConfig({
  build: {
    target: 'node22',
    minify: false,
    sourcemap: false,
    emptyOutDir: true,
    outDir: 'dist',
    lib: {
      entry: 'src/cli.ts',
      formats: ['es'],
      fileName: () => 'bridge.mjs',
    },
    rolldownOptions: {
      external: (id) => nodeBuiltins.has(id),
    },
  },
})
