// Bundles the server into dist/. Only the root package.json `dependencies` stay external: they load
// native binaries or read files beside themselves, so they must exist in node_modules at run time.
import { chmod, mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

const root = import.meta.dirname;
const outdir = path.join(root, "dist");
const { dependencies } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));

const result = await build({
  absWorkingDir: root,
  // The server finds bin.mjs, claude-history-worker.mjs and read-only-files.mjs beside its own chunks, so dist stays flat.
  entryPoints: ["apps/server/src/bin.ts", "apps/server/src/claude-history-worker.ts", "apps/server/src/read-only-files.ts"],
  outdir,
  entryNames: "[name]",
  chunkNames: "chunk-[name]-[hash]",
  outExtension: { ".js": ".mjs" },
  platform: "node",
  target: "node24",
  format: "esm",
  bundle: true,
  splitting: true,
  write: false,
  minifyWhitespace: true,
  minifySyntax: true,
  keepNames: true,
  legalComments: "eof",
  external: Object.keys(dependencies).flatMap((name) => [name, `${name}/*`]),
  // Prefer ESM entries: jsonc-parser's UMD main requires its own files at run time.
  mainFields: ["module", "main"],
  // Bundled CommonJS packages still call require() for Node's built-ins.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module";const require = __createRequire(import.meta.url);',
  },
  define: {
    __T3CODE_BUILD_CHANNEL__: '"latest"',
    __T3CODE_TELEMETRY_CHANNEL__: '"dev"',
    __T3CODE_BUILD_RELAY_URL__: '""',
    __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__: '""',
    __T3CODE_BUILD_CLERK_CLI_OAUTH_CLIENT_ID__: '""',
    __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_URL__: '""',
    __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_DATASET__: '""',
    __T3CODE_BUILD_RELAY_CLIENT_OTLP_TRACES_TOKEN__: '""',
  },
  logLevel: "info",
});

await mkdir(outdir, { recursive: true });
const names = new Set(result.outputFiles.map((file) => path.basename(file.path)));
for (const name of await readdir(outdir)) {
  if (name.endsWith(".mjs") && !names.has(name)) await unlink(path.join(outdir, name));
}
await Promise.all(result.outputFiles.map((file) => writeFile(file.path, file.contents)));
await chmod(path.join(outdir, "bin.mjs"), 0o755);
console.log(`Built ${result.outputFiles.length} files in ${path.relative(process.cwd(), outdir) || "."}`);
