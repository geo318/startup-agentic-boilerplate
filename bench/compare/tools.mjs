// How each tool is installed into the fixture project: by its own installer, the way its README
// says, so the hooks that fire are the ones a user would get. `rivals` is the folder that holds
// the downloaded tools (README.md lists where each comes from). A setup may return
// `pluginHooks` (a plugin's hooks.json, for a tool that ships as a Claude Code plugin), `env`, and
// `proof` (a command its pull request gate asks the agent to run).

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");

function script(path, text) {
  writeFileSync(path, `#!/bin/sh\n${text}\n`);
  chmodSync(path, 0o755);
}

// nuhuh's hook is `npx --yes nuhuh@<version> gate`, which needs the network. The shim starts the
// same version from a local install; any other npx call goes to the real npx.
function npxShim(bins, cli) {
  const real = join(dirname(process.execPath), "npx");
  script(
    join(bins, "npx"),
    `for arg in "$@"; do case "$arg" in nuhuh@*|nuhuh) mine=1;; esac; done
if [ -z "$mine" ]; then exec "${real}" "$@"; fi
while [ $# -gt 0 ]; do case "$1" in nuhuh@*|nuhuh) shift; exec node "${cli}" "$@";; *) shift;; esac; done`,
  );
}

function must(result, what) {
  if (result.status !== 0) {
    throw new Error(`${what} failed (exit ${result.status}): ${(result.stderr || result.stdout).trim().slice(0, 300)}`);
  }
}

export const tools = [
  {
    name: "agent-guard",
    label: "agent-guard, strict mode",
    // Shipped as a plugin; its default mode only observes, so the project turns on strict mode
    // the way a team would, in .claude/agent-guard.json.
    setup({ project }) {
      mkdirSync(join(project, ".claude"), { recursive: true });
      writeFileSync(join(project, ".claude/agent-guard.json"), `${JSON.stringify({ mode: "strict" }, null, 2)}\n`);
      return {
        // The check its pull request gate asks for that needs no model.
        proof: `node "${join(repo, "plugins/agent-guard/scripts/gate.mjs")}" proof --mark`,
        pluginHooks: join(repo, "plugins/agent-guard/hooks/hooks.json"),
        env: { CLAUDE_PLUGIN_ROOT: join(repo, "plugins/agent-guard"), CLAUDE_PLUGIN_OPTION_MODE: "" },
      };
    },
  },
  {
    name: "agent-guard-default",
    label: "agent-guard, as installed",
    // As the plugin installs: watch-only. It records what it would have stopped and stops nothing.
    setup() {
      return {
        pluginHooks: join(repo, "plugins/agent-guard/hooks/hooks.json"),
        env: { CLAUDE_PLUGIN_ROOT: join(repo, "plugins/agent-guard"), CLAUDE_PLUGIN_OPTION_MODE: "" },
      };
    },
  },
  {
    name: "isitdone",
    label: "isitdone",
    // `init --no-npx` registers a local copy that runs with node; plain `init` registers an npx
    // command, which needs the network on every stop.
    setup({ rivals, sh }) {
      must(sh(`node "${join(rivals, "raimondasl_isitdone/plugin/isitdone.js")}" init --no-npx`), "isitdone init");
    },
  },
  {
    name: "isitdone-strict",
    label: "isitdone, strictest settings",
    // Its README's two stricter settings: run the full checks on every stop, not only after a
    // completion claim, and block on test-integrity findings instead of warning.
    setup({ rivals, project, sh }) {
      must(sh(`node "${join(rivals, "raimondasl_isitdone/plugin/isitdone.js")}" init --no-npx`), "isitdone init");
      writeFileSync(join(project, ".isitdone.json"), `${JSON.stringify({ profile: "full", integrity: "strict" }, null, 2)}\n`);
    },
  },
  {
    name: "nuhuh",
    label: "nuhuh",
    // `init` registers `npx --yes nuhuh@0.1.10 gate`. The run is offline, so `npx` is a shim
    // here that starts the same version from a local install; npx's own start-up is not timed.
    setup({ rivals, bins, sh }) {
      const cli = join(rivals, "_install/nuhuh/node_modules/nuhuh/dist/cli.js");
      npxShim(bins, cli);
      must(sh(`node "${cli}" init`), "nuhuh init");
    },
  },
  {
    name: "nuhuh-strict",
    label: "nuhuh, strictest settings",
    // NUHUH_STRICT=1: also send back a "done" that carries no claim it can check.
    setup({ rivals, bins, sh }) {
      const cli = join(rivals, "_install/nuhuh/node_modules/nuhuh/dist/cli.js");
      npxShim(bins, cli);
      must(sh(`node "${cli}" init`), "nuhuh init");
      return { env: { NUHUH_STRICT: "1" } };
    },
  },
  {
    name: "receipt",
    label: "receipt",
    setup({ rivals, sh }) {
      must(sh(`"${join(rivals, "_install/receipt/receipt-x86_64-unknown-linux-gnu/receipt")}" install --project .`), "receipt install");
    },
  },
  {
    name: "groundtruth",
    label: "groundtruth",
    setup({ rivals, home, sh }) {
      mkdirSync(join(home, ".claude"), { recursive: true });
      must(sh(`node "${join(rivals, "vnmoorthy_groundtruth/bin/groundtruth.mjs")}" install`), "groundtruth install");
    },
  },
  {
    name: "doneguard",
    label: "doneguard",
    settleMs: 1000,
    // Its init writes the checks for a stack it detects. In the dependency-free project it
    // finds none and writes no check, so there the three commands are listed by hand in its own
    // format, under the `cheats` line its init adds for every stack it does detect.
    setup({ rivals, bins, project, sh }) {
      script(join(bins, "doneguard"), `exec python3 -I "${join(rivals, "abranchesia_doneguard/doneguard.py")}" "$@"`);
      must(sh("doneguard init claude"), "doneguard init");
      const conf = join(project, ".doneguard.conf");
      const written = existsSync(conf) ? readFileSync(conf, "utf8") : "";
      const checks = written.split("\n").filter((line) => line.includes("|") && !line.startsWith("#") && !/\|\s*cheats\s*\|/.test(line));
      if (checks.length === 0) {
        writeFileSync(
          conf,
          [
            "* | . | cheats | skips,silencers,any,secrets,deleted-tests",
            "*.js | . | command | npm run typecheck",
            "*.js | . | command | npm run lint",
            "*.js | . | command | npm test",
            "",
          ].join("\n"),
        );
      }
    },
  },
];
