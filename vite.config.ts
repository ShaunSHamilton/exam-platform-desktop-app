import { readFileSync } from "node:fs";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tanstackRouter from "@tanstack/router-plugin/vite";

const ENVIRONMENTS = ["development", "staging", "production"];

// https://v2.tauri.app/start/frontend/vite/
const visionPackage = "node_modules/@mediapipe/tasks-vision";

/** The license of the bundled vision library asks for its notices to be passed on. */
const visionNotices = {
  name: "vision-notices",
  generateBundle(this: { emitFile: (file: EmittedAsset) => void }) {
    for (const name of ["LICENSE", "NOTICE"]) {
      this.emitFile({
        type: "asset",
        fileName: `proctoring/mediapipe/${name}`,
        source: readFileSync(`${visionPackage}/${name}`),
      });
    }
  },
};
type EmittedAsset = { type: "asset"; fileName: string; source: Uint8Array };

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");

  const environment = env.ENVIRONMENT || "production";
  if (!ENVIRONMENTS.includes(environment)) {
    throw new Error(
      `ENVIRONMENT must be one of [${ENVIRONMENTS.join(",")}], found ${environment}.`,
    );
  }

  return {
    plugins: [
      tanstackRouter({
        target: "react",
        routesDirectory: "./frontend/routes",
        generatedRouteTree: "./frontend/routeTree.gen.ts",
        autoCodeSplitting: true,
      }),
      react(),
      visionNotices,
    ],
    worker: { format: "es" },
    build: {
      sourcemap: true,
      rolldownOptions: {
        input: ["index.html", "frontend/exam/proctoring/vision/frame.html"],
      },
    },
    // Vite options tailored for Tauri development, applied in `tauri dev` or `tauri build`:
    // 1. do not obscure Rust errors
    clearScreen: false,
    // 2. Tauri expects a fixed port; fail if it is taken
    server: {
      port: 1420,
      strictPort: true,
      // 3. do not watch the Rust side
      watch: { ignored: ["**/backend/**", "**/target/**"] },
    },
    define: {
      __APP_VERSION__: JSON.stringify(env.npm_package_version),
      __ENVIRONMENT__: JSON.stringify(environment),
    },
  };
});
