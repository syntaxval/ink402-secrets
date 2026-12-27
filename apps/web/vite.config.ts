import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build, defineConfig, loadEnv, type Plugin } from "vite";

const WORKER_FILE = "whisper-worker.js";

/** A background worker has to be one plain file at the root of the site. */
async function buildWorker(): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: "warn",
    publicDir: false,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      write: false,
      lib: {
        entry: fileURLToPath(new URL("src/whisper-worker.ts", import.meta.url)),
        formats: ["iife"],
        name: "whisperWorker",
        fileName: () => WORKER_FILE,
      },
    },
  });
  const [bundle] = Array.isArray(result) ? result : [result];
  const file = bundle && "output" in bundle ? bundle.output[0] : undefined;
  if (!file) throw new Error("The background worker wasn't built");
  return file.code;
}

const whisperWorker: Plugin = {
  name: "whisper-worker",
  configureServer(server) {
    server.middlewares.use(`/${WORKER_FILE}`, (_request, response, next) => {
      buildWorker().then((code) => {
        response.setHeader("Content-Type", "text/javascript");
        response.setHeader("Cache-Control", "no-cache");
        response.end(code);
      }, next);
    });
  },
  async generateBundle() {
    this.emitFile({ type: "asset", fileName: WORKER_FILE, source: await buildWorker() });
  },
};

export default defineConfig(({ command, mode }) => {
  if (command === "build" && !loadEnv(mode, import.meta.dirname).VITE_INK402_CONTRACT) {
    throw new Error("The page doesn't know its contract. Run `set-up production` in apps/api.");
  }
  return {
    plugins: [react(), tailwindcss(), whisperWorker],
    server: {
      port: 5273,
      allowedHosts: true,
      proxy: {
        "/api": {
          target: "http://localhost:4120",
          changeOrigin: true,
          xfwd: true,
        },
        "/health": {
          target: "http://localhost:4120",
          changeOrigin: true,
          xfwd: true,
        },
      },
    },
  };
});
