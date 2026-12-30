// Whom the app may talk to and what it may load: the page's Content Security Policy (BUG-198). The
// browser refuses everything that isn't listed here, so a mistake in the code, or in a library, can't
// send a person's data somewhere else. The build writes it into index.html (vite.config.ts), as GitHub
// Pages sends no headers of ours. A host the app begins to use goes in here first, with what for:
// tests/site-policy.test.ts compares the list with the code.
//
// What it doesn't cover: another site can still show the app in a frame (a <meta> can't forbid that),
// the page itself, a link or a new window can go to any address, and the service worker (public/sw.js)
// has no policy, though it only asks this site. Anybody can also receive data on Google's hosts (below), in
// a form of their own for example.

/** Services that are asked for public data, with what for. */
const SERVICES: Readonly<Record<string, string>> = {
  "https://open.er-api.com": "today's exchange rates",
  "https://api.frankfurter.dev": "exchange rates of past days",
  "https://api.coingecko.com": "prices of coins",
  "https://api.mfapi.in": "prices of Indian funds",
  "https://api.fiscaldata.treasury.gov": "when a US Treasury bill or bond matures",
  "https://coins.llama.fi": "prices of tokens on Base and OP Mainnet",
  "https://base-rpc.publicnode.com": "what a wallet holds on Base",
  "https://mainnet.base.org": "the same, when the one before doesn't answer",
  "https://optimism-rpc.publicnode.com": "what a wallet holds on OP Mainnet",
  "https://mainnet.optimism.io": "the same, when the one before doesn't answer",
  "https://solana-rpc.publicnode.com": "what a wallet holds on Solana",
  "https://api.jup.ag": "prices of Solana tokens, and what a wallet lends at Jupiter",
  "https://api.kamino.finance": "what a wallet lends at Kamino",
};

/** Google's own hosts: sign-in, the window to pick a folder, Drive and Sheets. All of them, not the
 *  few seen in use: Google names no full list for the picker and moves things between them, and one that
 *  is missing would lock people out of their sync. The price is that a mistake could still send something
 *  to somebody's form, script or storage at Google. */
const GOOGLE = ["https://*.google.com", "https://*.googleapis.com", "https://*.gstatic.com", "https://*.googleusercontent.com"];

const DIRECTIVES: Readonly<Record<string, readonly string[]>> = {
  "default-src": ["'none'"],
  // No inline scripts, and no text run as code.
  "script-src": ["'self'", "https://accounts.google.com", "https://apis.google.com"],
  "connect-src": ["'self'", ...Object.keys(SERVICES), ...GOOGLE],
  "worker-src": ["'self'"],
  "frame-src": GOOGLE,
  // Safari before 15.5 doesn't know worker-src and looks here.
  "child-src": ["'self'", ...GOOGLE],
  "img-src": ["'self'", "data:", ...GOOGLE],
  // Google's picker writes its styles into the page. A style can't send anything: what it loads is
  // held to this list too.
  "style-src": ["'self'", "'unsafe-inline'", ...GOOGLE],
  "font-src": ["'self'", ...GOOGLE],
  "manifest-src": ["'self'"],
  "base-uri": ["'none'"],
  "form-action": ["https://accounts.google.com"],
};

/** The policy as the browser reads it. */
export const SITE_POLICY = Object.entries(DIRECTIVES)
  .map(([name, sources]) => [name, ...sources].join(" "))
  .join("; ");

/** What the policy stands behind in index.html: how the page is written, which has to come early. */
const CHARSET = '<meta charset="UTF-8" />';

/** `html` (index.html) with the policy, before anything that loads. */
export function withSitePolicy(html: string): string {
  if (!html.includes(CHARSET)) throw new Error(`index.html has no ${CHARSET} for the build to put the policy behind`);
  return html.replace(CHARSET, `${CHARSET}\n    <meta http-equiv="Content-Security-Policy" content="${SITE_POLICY}" />`);
}
