// Which release of the app is running. The build fills these in from package.json and the time it
// was built (vite.config.ts); a development server and the tests have neither.

import { versionLabel } from "./lib/release";

/** "1.2.0", or "dev" when not built for release. */
export const APP_VERSION: string = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";

/** When this build was made, as an ISO timestamp; null when not built for release. */
export const APP_BUILT_AT: string | null = typeof __APP_BUILT_AT__ === "string" ? __APP_BUILT_AT__ : null;

/** "v1.2.0", or "dev". */
export const APP_VERSION_LABEL = versionLabel(APP_VERSION);
