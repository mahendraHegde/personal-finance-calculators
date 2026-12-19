/// <reference types="vite/client" />

/** Set by the build (vite.config.ts `define`); absent on a development server and in the tests,
 *  so read them only through src/version.ts, which checks. */
declare const __APP_VERSION__: string | undefined;
declare const __APP_BUILT_AT__: string | undefined;
