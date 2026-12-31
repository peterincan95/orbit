import { realpathSync } from "node:fs";
import { defineConfig, type PluginOption } from "vite";

export default defineConfig(async ({ command }) => {
  const plugins: PluginOption[] = [];
  // The dev editor is a local linked package, only loaded by the dev server,
  // so builds (including CI, which doesn't have it) never need it.
  if (command === "serve") {
    // @ts-ignore: a local JS package without types
    const { default: devEditor } = await import("carto-dev-editor/vite");
    plugins.push(
      devEditor({
        copy: ["src/strings.js"],
        css: ["src/style.css"],
        config: ["src/config.js"],
      }),
    );
  }
  return {
    base: "./",
    // The tiles are tens of thousands of files that never change under the server: watching them stalls it
    server: { port: 5199, watch: { ignored: ["**/public/tiles/**"] },
      // In a git worktree node_modules can be a link to the main checkout's
      fs: { allow: [".", ...(command === "serve" ? [realpathSync("node_modules")] : [])] } },
    build: { chunkSizeWarningLimit: 800 },
    plugins,
  };
});
