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
    server: { port: 5199 },
    build: { chunkSizeWarningLimit: 800 },
    plugins,
  };
});
