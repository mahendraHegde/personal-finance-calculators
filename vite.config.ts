import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { readFileSync, writeFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import pkg from "./package.json";
import { stampServiceWorker } from "./src/lib/release";
import { withSitePolicy } from "./src/lib/site-policy";

// Which release this build is: the version in package.json and the moment it was built. The app
// shows them (src/version.ts) and the service worker carries the same pair, so a page left open
// can tell when another release has taken over. A development server has neither and says "dev".
const builtAt = new Date().toISOString();
const build = `${pkg.version}+${builtAt}`;

/** Write this build into the service worker copied from public/. Its bytes then differ from one
 *  release to the next, which is how the browser notices a release and installs it. */
function serviceWorkerBuild(): Plugin {
  return {
    name: "service-worker-build",
    apply: "build",
    // Vite copies public/ into the output folder before it writes the bundle, so sw.js is there.
    writeBundle(options) {
      const file = `${options.dir}/sw.js`;
      writeFileSync(file, stampServiceWorker(readFileSync(file, "utf8"), build));
    },
  };
}

/** Write whom the page may talk to into index.html. Not on the development server, which needs scripts
 *  in the page and a socket. */
function sitePolicy(): Plugin {
  return { name: "site-policy", apply: "build", transformIndexHtml: withSitePolicy };
}

// https://vite.dev/config/
export default defineConfig(({ command }) => ({
  base: "/personal-finance-calculators/",
  plugins: [react(), tailwindcss(), serviceWorkerBuild(), sitePolicy()],
  define:
    command === "build"
      ? { __APP_VERSION__: JSON.stringify(pkg.version), __APP_BUILT_AT__: JSON.stringify(builtAt) }
      : {},
  server: {
    host: true,
    allowedHosts: [".srv.us"],
  },
}));
