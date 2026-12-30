// The page's Content Security Policy (BUG-198): every host that the code asks is in it, no other host
// is, and it stands before anything that loads. That a build has it, and that the app works under it, is what
// the journeys show (e2e/): one looks for it in the page, and all of them fail on the error that the browser
// writes for a refused request.
// Run with: tsx tests/site-policy.test.ts

import { readdirSync, readFileSync } from "node:fs";
import { SITE_POLICY, withSitePolicy } from "../src/lib/site-policy";
import { done, eq, ok, section } from "./_harness";

const directives = new Map(SITE_POLICY.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1)]));
const sources = (name: string): string[] => directives.get(name) ?? directives.get("default-src")!;

/** Does this entry of the policy stand for `origin`, as a browser reads it? "*." is any name before, at
 *  least one. */
const covers = (entry: string, origin: string): boolean =>
  entry.startsWith("https://*.") ? origin.startsWith("https://") && origin.endsWith(entry.slice("https://*".length)) : entry === origin;
const allowed = (name: string, origin: string): boolean => sources(name).some((entry) => covers(entry, origin));

/** Every address written in the app's code, by where it stands. Not the one in a comment. */
const inCode = new Map<string, string>();
for (const file of readdirSync("src", { recursive: true, encoding: "utf8" })) {
  if (!/\.tsx?$/.test(file) || file.endsWith("site-policy.ts")) continue;
  for (const [, url] of readFileSync(`src/${file}`, "utf8").matchAll(/["'`](https?:\/\/[^"'`\s$]+)/g)) inCode.set(url, file);
}

section("[policy] what the code asks is allowed");
{
  ok(inCode.size >= 15, `the code's addresses were found (${inCode.size})`);
  for (const [url, file] of inCode) {
    const { origin } = new URL(url);
    ok(allowed("connect-src", origin), `${origin} (${file})`);
  }
  const scripts = [...inCode.keys()].filter((url) => /\/gsi\/client$|\.js$/.test(url));
  eq(scripts.length, 2, "Google's two scripts were found");
  for (const url of scripts) ok(allowed("script-src", new URL(url).origin), `${url} may be loaded as a script`);
}

section("[policy] nothing is allowed that the code doesn't ask");
{
  const asked = [...inCode.keys()].map((url) => new URL(url).origin);
  /** Google's code asks these by itself, not ours. */
  const google = /^https:\/\/\*\.(google|googleapis|gstatic|googleusercontent)\.com$/;
  for (const [name, entries] of directives) {
    for (const entry of entries.filter((e) => !e.startsWith("'") && e !== "data:" && !google.test(e))) {
      ok(asked.some((origin) => covers(entry, origin)), `${name}: ${entry} is asked somewhere`);
    }
  }
  ok(!/unsafe-eval'|\*(?!\.)|http:/.test(SITE_POLICY), "no text run as code, no host of any name, nothing without encryption");
  eq(sources("script-src").join(" "), "'self' https://accounts.google.com https://apis.google.com", "scripts come from this site and from two of Google's, and none is written in the page");
  eq(sources("object-src").join(), "'none'", "what isn't named is refused");
  // `default-src` doesn't stand in for these two: without them all is allowed.
  eq(directives.get("base-uri")?.join(), "'none'", "no script can move the page's own addresses");
  eq(directives.get("form-action")?.join(), "https://accounts.google.com", "a form can only go to Google's sign-in");
}

section("[policy] Google's code may ask Google");
{
  // A host that is missing here can lock people out of their sync, and nothing else would tell: Google names
  // no full list, and the journeys only know a pretend Google. One address of each of its four domains.
  const hosts = ["https://docs.google.com", "https://content.googleapis.com", "https://ssl.gstatic.com", "https://lh3.googleusercontent.com"];
  for (const name of ["connect-src", "frame-src", "child-src", "img-src", "style-src", "font-src"]) {
    eq(hosts.filter((host) => !allowed(name, host)).join(), "", `${name}: all of its domains`);
  }
}

section("[policy] where it goes in the page");
{
  const page = withSitePolicy(readFileSync("index.html", "utf8"));
  const at = page.indexOf('http-equiv="Content-Security-Policy"');
  ok(at > 0 && at < page.indexOf("<link") && at < page.indexOf("<script"), "before anything that loads");
  ok(page.indexOf("<meta charset") < 1024 && page.indexOf("<meta charset") < at, "after how the page is written, which a browser only looks for in the first 1,024 bytes");
  ok(!SITE_POLICY.includes('"'), "it can stand in an attribute");
  ok(!/<script(?![^>]*\bsrc=)/.test(page) && !/ on\w+="/.test(page), "the page has no script of its own, which would be refused");
  let refused = "";
  try {
    withSitePolicy("<html></html>");
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e);
  }
  ok(refused.includes("no <meta charset"), `a page without that line stops the build, rather than ship it without a policy: "${refused}"`);
}

done();
