import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { defineConfig } from "vite";

const builtins = new Set([
  ...builtinModules,
  ...builtinModules.map((id) => `node:${id}`),
]);

/**
 * Emits a self-contained ESM bundle (server plus `@storybook/mcp` and its transitive
 * dependencies) into `build/mcp/`, so the target host needs plain `node` and nothing else.
 */
export default defineConfig({
  resolve: {
    // `ssr` resolution externalizes dependencies by default; the artifact must be
    // self-contained, so bundle everything but Node builtins.
    noExternal: true,
  },
  build: {
    target: "node22",
    ssr: true,
    outDir: "build/mcp",
    emptyOutDir: true,
    ssrEmitAssets: false,
    minify: false,
    sourcemap: true,
    lib: {
      entry: path.resolve("mcp/index.ts"),
      // `mcp/index.ts` uses top-level await, which CJS cannot represent.
      formats: ["es"],
    },
    rollupOptions: {
      external: (id: string) => builtins.has(id) || builtins.has(id.split("/")[0]),
      output: {
        codeSplitting: false,
        // Explicit name: the lib `fileName` callback is ignored on the SSR output path.
        entryFileNames: "index.mjs",
      },
    },
  },
  plugins: [
    {
      // `mcp/` imports its own modules with a `.ts` suffix (Node type-stripping convention),
      // which the bundler resolves to an extensionless id. Fall back to the TS source.
      name: "mcp-resolve-ts-sources",
      enforce: "pre",
      load(id) {
        if (/\.(t|j)sx?$|\.json$/.test(id)) {
          return null;
        }
        const source = `${id}.ts`;
        return existsSync(source) ? readFileSync(source, "utf8") : null;
      },
    },
  ],
});