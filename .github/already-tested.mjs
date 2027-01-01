// Have the tests passed on main already for the commit that is being released (deploy.yml)? Then the
// release doesn't run the journeys and the linter again. Sets the output `passed` to true or false.
//
// It counts when the push to main started test.yml in the last 24 hours and it passed at the first try,
// for this commit, or for the one before it when this one changes nothing but the version number and
// hasn't failed itself. (The unit tests run in each release, as one of them looks at that number.) While
// the run for this commit is still going and the one before it doesn't count, this waits. Anything else,
// and anything unclear, is "false": the release then runs all of the tests itself.

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const { GH_TOKEN, GITHUB_API_URL, GITHUB_OUTPUT, GITHUB_REPOSITORY, GITHUB_RUN_ATTEMPT } = process.env;
const MINUTE = 60_000;
const FRESH = 24 * 60 * MINUTE;
/** test.yml stops after an hour. */
const LONGEST = 65 * MINUTE;
/** How long after a push its run can take to show up. */
const APPEARS = 2 * MINUTE;

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** The newest run of test.yml that a push of `sha` to main started. */
async function runOf(sha, tries = 3) {
  try {
    const res = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/workflows/test.yml/runs?head_sha=${sha}&branch=main&event=push&per_page=1`, {
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${GH_TOKEN}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const run = (await res.json()).workflow_runs[0];
    if (run && !(run.head_sha === sha && run.head_branch === "main" && run.event === "push")) throw new Error("GitHub answered with another run");
    return run;
  } catch (e) {
    if (tries <= 1) throw e;
    await pause(5000);
    return runOf(sha, tries - 1);
  }
}

/** A test that passes only on a second try has failed (AGENTS.md), so only the first try counts. */
const isGood = (run) => run?.status === "completed" && run.conclusion === "success" && run.run_attempt === 1 && Date.now() - Date.parse(run.created_at) < FRESH;

/** The commit before `sha`, when `sha` changes nothing but the version number. */
function beforeVersion(sha) {
  const [, ...parents] = git("rev-list", "--parents", "-n", "1", sha).split(" ");
  if (parents.length !== 1) return undefined;
  const changed = git("diff", "--name-only", parents[0], sha).split("\n").sort().join(" ");
  if (changed !== "package-lock.json package.json") return undefined;
  const without = (commit, file) => {
    const all = JSON.parse(git("show", `${commit}:${file}`));
    delete all.version;
    if (file === "package-lock.json") delete all.packages[""].version;
    return JSON.stringify(all);
  };
  return changed.split(" ").every((file) => without(parents[0], file) === without(sha, file)) ? parents[0] : undefined;
}

async function passed() {
  if (Number(GITHUB_RUN_ATTEMPT ?? 1) > 1) return [false, "This release is run once more, so nothing is skipped."];
  const sha = git("rev-parse", "HEAD");
  const before = beforeVersion(sha);
  const started = Date.now();
  for (;;) {
    const own = await runOf(sha);
    if (isGood(own)) return [true, `The tests passed on main for this commit: ${own.html_url}`];
    if (own && (own.status === "completed" || own.run_attempt > 1)) return [false, `The run on main for this commit doesn't count (${own.conclusion ?? own.status}, try ${own.run_attempt}, ${own.created_at}): ${own.html_url}`];
    const other = before && (await runOf(before));
    if (isGood(other)) return [true, `This commit only sets the version, and the tests passed on main for the one before it: ${other.html_url}`];
    if (Date.now() - started > (own ? LONGEST : APPEARS)) return [false, own ? "The run on main for this commit takes too long." : "The tests didn't run on main for this commit."];
    console.log(own ? `Waiting for the run on main: ${own.html_url}` : "Waiting for the run on main to start.");
    await pause(MINUTE / 2);
  }
}

const [yes, why] = await passed().catch((e) => [false, `Couldn't find out: ${e.message}`]);
console.log(`${why}\n${yes ? "The release runs the unit tests and the long ones." : "The release runs all of the tests."}`);
if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `passed=${yes}\n`);
