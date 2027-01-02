import { build, defineConfig, type Plugin } from 'vite'
import { basename, resolve } from 'path'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

interface ModuleGraph {
  getModuleIds: () => Iterable<string>
  getModuleInfo: (id: string) => { isEntry: boolean; importedIds: readonly string[]; dynamicallyImportedIds: readonly string[] } | null
}

/**
 * What a page needs to start goes into one file per set of pages that need
 * it. Left alone, Rollup also splits it by which lazy part shares it, down to
 * a file for each icon. Modules only lazy parts need are left to Rollup.
 *
 * What one page starts with and another reads later is kept apart too, so the
 * second doesn't read all of the first page with it. The script a page runs
 * is in no group: reading a group must never start a page.
 */
function startupChunks() {
  let names: Map<string, string> | null = null
  const group = (graph: ModuleGraph) => {
    const reach = (from: string, lazy: boolean) => {
      const seen = new Set([from])
      const waiting = [from]
      for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
        const info = graph.getModuleInfo(id)
        for (const next of [...(info?.importedIds ?? []), ...(lazy ? info?.dynamicallyImportedIds ?? [] : [])]) {
          if (!seen.has(next)) { seen.add(next); waiting.push(next) }
        }
      }
      return seen
    }
    const users = new Map<string, string[]>()
    const scripts = new Set<string>()
    const entries = [...graph.getModuleIds()].filter((id) => graph.getModuleInfo(id)?.isEntry).sort()
    const atStart = new Set<string>()
    for (const entry of entries) {
      scripts.add(entry)
      for (const script of graph.getModuleInfo(entry)?.importedIds ?? []) if (/\/src\//.test(script)) scripts.add(script)
      const page = basename(entry, '.html')
      const started = reach(entry, false)
      for (const id of started) atStart.add(id)
      for (const id of reach(entry, true)) users.set(id, [...(users.get(id) ?? []), started.has(id) ? page : `${page}_later`])
    }
    return new Map([...users].filter(([id]) => atStart.has(id) && !scripts.has(id)).map(([id, pages]) => [id, pages.join('-')]))
  }
  return (id: string, graph: ModuleGraph) => (names ??= group(graph)).get(id)
}

/** Monaco's source maps are 40 MB in the app, and no crash of ours is in them. */
function dropMonacoSourceMaps(): Plugin {
  return {
    name: 'drop-monaco-source-maps',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const [name, file] of Object.entries(bundle)) {
        if (!/\/(MonacoEditor|(editor|ts|css|html|json)\.worker)-[^/]+$/.test(name)) continue
        if (name.endsWith('.map')) delete bundle[name]
        else if (file.type === 'chunk') file.code = file.code.replace(/\n\/\/# sourceMappingURL=\S+\s*$/, '\n')
      }
    },
  }
}

/**
 * `import source from './x.ts?frame'` — the script and all it imports, bundled
 * into one string, for a sandboxed frame that can load nothing itself.
 */
function frameScripts(): Plugin {
  return {
    name: 'frame-scripts',
    enforce: 'pre',
    async load(id) {
      if (!id.endsWith('?frame')) return
      const entry = id.slice(0, -'?frame'.length)
      this.addWatchFile(entry)
      const result = await build({
        configFile: false,
        logLevel: 'warn',
        define: { 'process.env.NODE_ENV': '"production"' },
        build: {
          write: false,
          copyPublicDir: false,
          lib: { entry, formats: ['iife'], name: 'frame' },
        },
      })
      const [{ output }] = result as { output: { code: string }[] }[]
      return { code: `export default ${JSON.stringify(output[0].code)}`, map: { mappings: '' } }
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [
    react({
      babel: {
        plugins: [
          ['babel-plugin-react-compiler', {
            // Set REACT_COMPILER_LOG=1 in your shell to see per-file
            // bailout reasons during build. Silent by default to keep
            // normal CI / dev output clean.
            ...(process.env.REACT_COMPILER_LOG ? {
              logger: {
                logEvent(filename: string, event: { kind: string; fnLoc?: { start?: { line?: number } }; detail?: { reason?: string; description?: string; loc?: { start?: { line?: number } } | string } }) {
                  if (event.kind === 'CompileError' || event.kind === 'CompileSkip') {
                    const fnLine = event.fnLoc?.start?.line
                    const loc = event.detail?.loc
                    const errLine = typeof loc === 'object' && loc?.start?.line
                    console.warn('[react-compiler]', event.kind, filename, `fn:${fnLine ?? '?'}${errLine ? ` err:${errLine}` : ''}`, event.detail?.reason ?? '', event.detail?.description ?? '')
                  }
                },
              },
            } : {}),
          }],
        ],
      },
    }),
    tailwindcss(),
    frameScripts(),
    dropMonacoSourceMaps(),
  ],
  // In perf mode, swap react-dom for the profiling-enabled build so
  // <Profiler onRender> actually fires in our perf-build bundle. The
  // alias is gated on mode === "perf" so a normal `npm run build` is
  // bit-for-bit identical to before.
  resolve: mode === 'perf' ? {
    alias: {
      'react-dom/client': 'react-dom/profiling',
    },
  } : undefined,
  build: {
    // Keep production crash reports resolvable back to their TypeScript sources.
    sourcemap: true,
    rollupOptions: {
      output: { manualChunks: startupChunks() },
      input: {
        main: resolve(__dirname, 'index.html'),
        radio: resolve(__dirname, 'radio.html'),
        tray: resolve(__dirname, 'tray.html'),
        'phone-tray': resolve(__dirname, 'phone-tray.html'),
        'buddy-mini': resolve(__dirname, 'buddy-mini.html'),
        dictation: resolve(__dirname, 'dictation.html'),
        launch: resolve(__dirname, 'launch.html'),
      },
    },
  },
  server: {
    proxy: {
      // Proxy API requests to the backend
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        // Enable WebSocket proxying
        ws: true,
      },
    },
  },
}))
