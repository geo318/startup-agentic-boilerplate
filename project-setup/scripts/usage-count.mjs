#!/usr/bin/env node
// Anonymous usage counter, so the maintainers can tell real installs from mirror and bot downloads.
//
// How it counts: it fetches a small file attached to this repo's "counters" GitHub release.
// GitHub keeps a public download count per file, and that count is the whole record. The request
// has no query, body or identifier: nothing about the machine, the project or the person is sent
// beyond what any HTTPS request to github.com carries.
//
//   user     first counted run on this machine
//   install  `agentic-boilerplate install`
//   setup    first render of a project
//   sync     `sync` applied (not --dry-run)
//
// Never counted: CI, test runs, a git checkout of this repo, DO_NOT_TRACK=1,
// AGENTIC_BOILERPLATE_TELEMETRY_DISABLED=1, AGENTIC_BOILERPLATE_COUNT=0, a command run with
// --no-count, or a machine where the one-time notice could not be recorded as shown. The request
// runs in a detached process, so it never slows or fails the command. Runs under both Node and
// Bun; no dependencies.
//
// Public projects can also be counted with no request at all: every rendered project commits
// docs/archive/project-setup.lock.json, and GitHub code search finds that path (FINGERPRINT_SEARCH).

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const REPO = "geo318/startup-agentic-boilerplate";
const DOWNLOADS = `https://github.com/${REPO}/releases/download/counters`;
const RELEASE_API = `https://api.github.com/repos/${REPO}/releases/tags/counters`;
const TIMEOUT_MS = 5000;

// The lock file scaffold.mjs writes into every project. Searching GitHub for its path lists the
// public repositories that were set up with this package.
export const FINGERPRINT_PATH = "docs/archive/project-setup.lock.json";
export const FINGERPRINT_SEARCH = `https://github.com/search?q=${encodeURIComponent(`path:${FINGERPRINT_PATH}`)}&type=code`;

export const EVENTS = ["user", "install", "setup", "sync"];

const CI_VARS = [
  "CI",
  "CONTINUOUS_INTEGRATION",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "BUILDKITE",
  "CIRCLECI",
  "TF_BUILD",
  "JENKINS_URL",
  "TEAMCITY_VERSION",
  "NODE_TEST_CONTEXT",
];

const isSet = (value) => value !== undefined && value !== "" && value !== "0" && value !== "false";

export function countingDisabled(env = process.env) {
  if (isSet(env.DO_NOT_TRACK) || isSet(env.AGENTIC_BOILERPLATE_TELEMETRY_DISABLED)) return true;
  if (env.AGENTIC_BOILERPLATE_COUNT === "0" || env.AGENTIC_BOILERPLATE_COUNT === "false") return true;
  return CI_VARS.some((name) => isSet(env[name]));
}

// A clone of this repo is development, not an install. The URL override is how the tests opt in.
function developmentCheckout(env) {
  return !isSet(env.AGENTIC_BOILERPLATE_COUNT_URL) && existsSync(join(dirname(self), "../../.git"));
}

function markerPath(env) {
  const base = isSet(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(env.HOME ?? env.USERPROFILE ?? homedir(), ".config");
  return join(base, "agentic-boilerplate", "usage-count-notice");
}

// True when this machine has already seen the notice; otherwise shows it once and records that.
// Returns null when the record cannot be written: no notice on file means nothing is counted.
function firstRun(env) {
  const marker = markerPath(env);
  if (existsSync(marker)) return false;
  try {
    mkdirSync(join(marker, ".."), { recursive: true });
    writeFileSync(marker, "The anonymous usage-count notice was shown on this machine.\n");
  } catch {
    return null;
  }
  console.error(
    "agentic-boilerplate counts installs anonymously: one request to GitHub, no data sent.\n" +
      "Turn it off with DO_NOT_TRACK=1. Details: README → Anonymous install counts.",
  );
  return true;
}

// Counts one event. Returns the events handed to the background sender ([] when counting is off).
export function count(event, env = process.env) {
  try {
    if (!EVENTS.includes(event) || event === "user" || countingDisabled(env) || developmentCheckout(env)) return [];
    const first = firstRun(env);
    if (first === null) return [];
    const events = first ? ["user", event] : [event];
    spawn(process.execPath, [self, "--send", ...events], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env,
    }).unref();
    return events;
  } catch {
    return [];
  }
}

async function send(events, env) {
  const base = isSet(env.AGENTIC_BOILERPLATE_COUNT_URL) ? env.AGENTIC_BOILERPLATE_COUNT_URL : DOWNLOADS;
  for (const event of events.filter((name) => EVENTS.includes(name))) {
    try {
      const response = await fetch(`${base}/${event}.txt`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      await response.arrayBuffer();
    } catch {
      // Offline, blocked or behind a proxy: not counted, and nobody needs to know.
    }
  }
}

// The public totals, read from the release. Anyone can run this: the numbers are not private.
export async function totals(env = process.env) {
  const url = isSet(env.AGENTIC_BOILERPLATE_COUNT_API) ? env.AGENTIC_BOILERPLATE_COUNT_API : RELEASE_API;
  const response = await fetch(url, {
    headers: { accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`could not read the counters release (HTTP ${response.status})`);
  }
  const { assets = [] } = await response.json();
  return EVENTS.map((event) => {
    const asset = assets.find((item) => item.name === `${event}.txt`);
    return { event, count: asset?.download_count ?? null };
  });
}

function isMain() {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(self);
  } catch {
    return false;
  }
}

if (isMain() && process.argv[2] === "--send") {
  await send(process.argv.slice(3), process.env);
}
