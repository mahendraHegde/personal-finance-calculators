// Before the journeys: the app built from this copy of the code, and the release before it, built
// from its tag. "Before" is the newest release whose app differs from the code here, so on a commit
// that is being released it is the one people still have.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "vite";

export const ROOT = path.resolve(import.meta.dirname, "../..");
const KEPT = path.join(ROOT, "e2e/.builds");
/** What the app is made of. A change elsewhere (tests, docs) makes no new version of it. */
const APP = ["src", "public", "index.html"];

export type Build = "current" | "previous" | "next";
export const buildFolder = (build: Build): string => path.join(KEPT, build);
export const certificate = { key: path.join(KEPT, "key.pem"), cert: path.join(KEPT, "cert.pem") };

const run = (cwd: string, command: string, ...args: string[]): string =>
  execFileSync(command, args, { cwd, encoding: "utf8", stdio: "pipe", maxBuffer: 1 << 28 });

function previousRelease(): string {
  const tags = run(ROOT, "git", "tag", "--merged", "HEAD", "--sort=-v:refname", "--list", "v*").split("\n").filter(Boolean);
  const other = tags.find((tag) => {
    try {
      run(ROOT, "git", "diff", "--quiet", tag, "--", ...APP);
      return false;
    } catch {
      return true;
    }
  });
  if (!other) throw new Error("No earlier release to test against. Get the tags first: git fetch origin --tags");
  return other;
}

/** A release as it was published: its own code with its own dependencies. Built once and kept. */
function buildRelease(tag: string): void {
  const done = path.join(KEPT, tag);
  if (!existsSync(path.join(done, "index.html"))) {
    const source = path.join(KEPT, `source-${tag}`);
    rmSync(source, { recursive: true, force: true });
    mkdirSync(source, { recursive: true });
    const packed = path.join(KEPT, `${tag}.tar`);
    run(ROOT, "git", "archive", "--output", packed, tag);
    run(source, "tar", "-xf", packed);
    run(source, "npm", "ci", "--no-audit", "--no-fund", "--prefer-offline");
    run(source, "npx", "vite", "build", "--outDir", `${done}.new`, "--emptyOutDir", "--logLevel", "error");
    renameSync(`${done}.new`, done);
    rmSync(source, { recursive: true, force: true });
    rmSync(packed);
  }
  rmSync(buildFolder("previous"), { recursive: true, force: true });
  run(KEPT, "cp", "-R", done, "previous");
}

/** The code as it is here, as if it were released now: one version up, so that a device with the
 *  release before it notices a new one. */
async function buildCurrent(): Promise<void> {
  const { version } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { version: string };
  const next = version.replace(/\d+$/, (patch) => String(Number(patch) + 1));
  const outDir = buildFolder("current");
  await build({ root: ROOT, logLevel: "error", define: { __APP_VERSION__: JSON.stringify(next) }, build: { outDir, emptyOutDir: true } });
  const worker = path.join(outDir, "sw.js");
  writeFileSync(worker, readFileSync(worker, "utf8").replace(`"${version}+`, `"${next}+`));
}

/** A release after this one: the same code with a higher version, and files with names of their own
 *  as a change of the code gives them. What a device with this release does when another comes out
 *  depends on this release's worker, not on that of the one before (BUG-142). */
function buildNext(): void {
  const [from, to] = [buildFolder("current"), buildFolder("next")];
  rmSync(to, { recursive: true, force: true });
  run(KEPT, "cp", "-R", from, to);
  const names = readdirSync(path.join(to, "assets"));
  const [, version, time] = /const BUILD = "([\d.]+)\+([^"]+)"/.exec(readFileSync(path.join(from, "sw.js"), "utf8"))!;
  const next = version.replace(/\d+$/, (patch) => String(Number(patch) + 1));
  const later = new Date(Date.parse(time) + 60_000).toISOString();
  const ofNext = (text: string): string =>
    names.reduce((t, name) => t.replaceAll(name, `next-${name}`), text).replaceAll(`"${version}"`, `"${next}"`).replaceAll(`"${version}+`, `"${next}+`).replaceAll(time, later);
  for (const file of ["index.html", "sw.js", ...names.map((name) => `assets/${name}`)]) {
    writeFileSync(path.join(to, file), ofNext(readFileSync(path.join(from, file), "utf8")));
  }
  for (const name of names) renameSync(path.join(to, "assets", name), path.join(to, "assets", `next-${name}`));
}

export default async function prepare(): Promise<void> {
  mkdirSync(KEPT, { recursive: true });
  // The pretend Google answers on https, so it needs a certificate. Nothing outside a test sees it.
  if (!existsSync(certificate.cert)) {
    run(KEPT, "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3650", "-subj", "/CN=pretend", "-keyout", "key.pem", "-out", "cert.pem");
  }
  buildRelease(previousRelease());
  await buildCurrent();
  buildNext();
}
