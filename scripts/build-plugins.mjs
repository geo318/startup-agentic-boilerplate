#!/usr/bin/env node
// Builds the Claude Code plugins and the marketplace from the templates, so each skill has one
// source: project-setup/templates/.agents/skills/. Run after changing a skill or the version.
//
//   node scripts/build-plugins.mjs           write plugins/, project-setup/.claude-plugin/ and
//                                            .claude-plugin/marketplace.json
//   node scripts/build-plugins.mjs --check   exit 1 if any of them is out of date (CI runs this)
//
// Hand-written, not generated: plugins/agent-guard/{scripts,hooks,skills,README.md},
// project-setup/README.md and assets/plugin-icon.png (copied to each plugin's .claude-plugin/).
// Generated in plugins/agent-guard: scripts/{evidence,test-proof,pin-check,plant-bugs,weak-tests,
// silent-change,preserve-work}.mjs (copies of the template's) and skills/{pin,strict-tests} (the
// template's skills, calling the scripts through gate.mjs).
// The plugin directory rejects symlinks, so skills are copied, not linked.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = pkg.version;
const repo = "https://github.com/geo318/startup-agentic-boilerplate";
const author = { name: "Giorgi Lomidze", url: "https://github.com/geo318" };
const MARKETPLACE = "agentic-boilerplate";
const BUNDLE = "agentic-boilerplate";

// Skills that stand on their own outside a project-setup project. Each becomes a plugin.
const SKILLS = [
  {
    name: "navigation",
    summary: "Instant, calm in-app navigation: one loading step, no layout shift, measured frame by frame.",
    keywords: ["navigation", "performance", "react", "nextjs", "ux"],
  },
  {
    name: "page-load",
    summary: "Fast Next.js pages: static shells, deferred third parties, LCP rules and CI bundle budgets.",
    keywords: ["nextjs", "performance", "web-vitals", "lcp"],
  },
  {
    name: "skeleton",
    summary: "Loading states that are the page itself, so nothing jumps when data arrives.",
    keywords: ["loading-states", "skeleton", "react", "ux"],
  },
  {
    name: "data-access-audit",
    summary: "Measures what each request costs: queries, round trips, N+1, waterfalls and cold starts.",
    keywords: ["database", "performance", "audit", "n+1"],
  },
  {
    name: "security-audit",
    summary: "Audits untrusted input and exposure: injection, uploads, sessions, headers, config and advisories.",
    keywords: ["security", "audit", "owasp"],
  },
  {
    name: "scorecard",
    summary:
      "Scores an existing repo 1 to 10 per area with evidence (security, tests, layering, SOLID/DRY/YAGNI, structure, docs), plans the fewest fixes to 9 and 10, and ratchets the numbers in CI.",
    keywords: ["audit", "code-quality", "architecture", "testing", "tech-debt"],
  },
];

const GUARD = {
  name: "agent-guard",
  summary:
    "Hooks that stop a coding agent from bypassing git hooks, leaking secrets or reading .env, ask before one-way doors (publish, deploy, merge, delete, send, pay), check lint, types and a real test run before it says done, and gate PRs on a fresh review and tests that fail without the change. Watch-only until you turn on strict mode.",
  keywords: ["hooks", "guardrails", "stop-hook", "testing", "safety", "code-review"],
};

const SETUP = {
  name: "project-setup",
  summary:
    "Turns a product plan, or an existing JS/TS codebase, into a repo coding agents can build in: rules, context docs, checks, hooks and CI.",
  keywords: ["scaffold", "agents-md", "context", "boilerplate", "ci"],
};

// Render flags: every skill on, Claude-specific lines that point at a project's own scripts off.
const RENDER_FLAGS = {
  TYPESCRIPT: true,
  HAS_UI: true,
  NEXTJS: true,
  HAS_DB: true,
  GITHUB: false,
  CLAUDE_CODE: false,
  LEAN: false,
};

// Paths inside a rendered project that point into the skill itself.
const REWRITES = [
  [/node \.agents\/skills\/navigation\/scripts\/measure\.mjs/g, 'node "${CLAUDE_SKILL_DIR}/scripts/measure.mjs"'],
];

// Generated files are keyed by their path with forward slashes, on Windows too: with `\` a
// check would call every skill file stale, and a write would delete what it had just written.
function relativePath(from, to) {
  return relative(from, to).split(sep).join("/");
}

function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

function renderSkills() {
  const target = mkdtempSync(join(tmpdir(), "build-plugins-"));
  const answers = JSON.parse(readFileSync(join(root, "test/fixtures/answers.json"), "utf8"));
  answers.flags = { ...answers.flags, ...RENDER_FLAGS };
  const answersFile = join(target, "answers.json");
  writeFileSync(answersFile, JSON.stringify(answers));
  const result = spawnSync(
    process.execPath,
    [join(root, "project-setup/scripts/scaffold.mjs"), "--answers", answersFile, "--target", target],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`scaffold failed:\n${result.stdout}${result.stderr}`);
  }
  return target;
}

function manifest(plugin, extra = {}) {
  return {
    name: plugin.name,
    displayName: plugin.displayName,
    version,
    description: plugin.summary,
    author,
    homepage: `${repo}#readme`,
    repository: repo,
    license: "MIT",
    keywords: plugin.keywords,
    ...extra,
  };
}

function skillReadme(skill, description) {
  return `# ${skill.name}

${skill.summary}

This plugin ships one skill from [Agentic Boilerplate](${repo}). Claude loads it when a request
matches its description, or you can call it by name.

> ${description.replace(/\n/g, " ")}

## Install

\`\`\`text
/plugin marketplace add geo318/startup-agentic-boilerplate
/plugin install ${skill.name}@${MARKETPLACE}
\`\`\`

Or install everything at once with \`/plugin install ${BUNDLE}@${MARKETPLACE}\`.

## What it runs

The skill is instructions only. It reads your code and runs your project's own commands when you
ask it to. It sends nothing anywhere and collects no data.${
    skill.name === "navigation"
      ? " Its bundled `scripts/measure.mjs` drives a local Chromium through Playwright, which you install in your project; it opens only the URLs in the flows file you give it."
      : skill.name === "scorecard"
        ? " Its bundled `scripts/ratchet.mjs` runs the measuring commands written in your scorecard file and compares the numbers; the skill copies it into your project when you approve the plan."
        : ""
  }

## License

MIT. Source: [project-setup/templates/.agents/skills/${skill.name}](${repo}/tree/main/project-setup/templates/.agents/skills/${skill.name}).
`;
}

function frontmatterDescription(text) {
  const match = /^---\n[\s\S]*?^description:\s*(.+)$/m.exec(text);
  return match ? match[1].replace(/^"|"$/g, "") : "";
}

// Every generated file, by path relative to the repo root.
function expected() {
  const files = new Map();
  const rendered = renderSkills();
  let pinSkill;
  let strictSkill;
  try {
    // The /pin skill for agent-guard: the template's text, with the plugin's way to call the
    // two scripts (gate.mjs adds the project's test command and base).
    pinSkill = readFileSync(join(rendered, ".agents/skills/pin/SKILL.md"), "utf8")
      .replaceAll("node scripts/checks/pin-check.mjs", 'node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" pin')
      .replaceAll("node scripts/checks/test-proof.mjs", 'node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" proof')
      .replace(
        "\n## 5. Change the code\n",
        "\nIf `${CLAUDE_PLUGIN_ROOT}` is empty, this skill was installed without the agent-guard plugin:\nthere is no script to measure with. Check the pins by hand instead: break each branch of the\ncode in turn, see that a pin turns red, and put the code back.\n\n## 5. Change the code\n",
      );
    strictSkill = readFileSync(join(rendered, ".agents/skills/strict-tests/SKILL.md"), "utf8")
      .replaceAll("node scripts/checks/pin-check.mjs", 'node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" pin')
      .replaceAll("node scripts/checks/test-proof.mjs", 'node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" proof')
      .replace(
        "\n## Prune an existing suite\n",
        "\nIf `${CLAUDE_PLUGIN_ROOT}` is empty, this skill was installed without the agent-guard plugin:\nthere is no script to measure with. Break each changed line by hand instead, one at a time, see\nthat a test turns red, and put the code back.\n\n## Prune an existing suite\n",
      );
    for (const skill of SKILLS) {
      const from = join(rendered, ".agents/skills", skill.name);
      if (!existsSync(from)) {
        throw new Error(`skill ${skill.name} did not render; check RENDER_FLAGS`);
      }
      const base = `plugins/${skill.name}`;
      for (const file of walk(from)) {
        let text = readFileSync(file, "utf8");
        if (file.endsWith(".md")) {
          for (const [pattern, replacement] of REWRITES) text = text.replace(pattern, replacement);
        }
        if (file.endsWith("SKILL.md")) {
          // The directory accepts only plain name/description frontmatter from unverified
          // publishers, so `context: fork` is dropped: the plugin skill runs in the main context.
          text = text.replace(/^(---\n[\s\S]*?)^context:.*\n/m, "$1");
        }
        files.set(`${base}/skills/${skill.name}/${relativePath(from, file)}`, text);
      }
      const description = frontmatterDescription(readFileSync(join(from, "SKILL.md"), "utf8"));
      files.set(`${base}/.claude-plugin/plugin.json`, json(manifest(skill)));
      files.set(`${base}/README.md`, skillReadme(skill, description));
    }
  } finally {
    rmSync(rendered, { recursive: true, force: true });
  }

  files.set(
    `plugins/${GUARD.name}/.claude-plugin/plugin.json`,
    json(
      manifest(GUARD, {
        userConfig: {
          mode: {
            type: "string",
            title: "Mode",
            description:
              "observe: log and show what would be blocked, block nothing. strict: deny risky commands and send failing checks back to the agent. A project's .claude/agent-guard.json overrides this.",
            options: ["observe", "strict"],
            default: "observe",
          },
        },
      }),
    ),
  );
  files.set("project-setup/.claude-plugin/plugin.json", json(manifest(SETUP)));
  // One source for the evidence script: the plugin and the reusable action run the template's.
  files.set(
    `plugins/${GUARD.name}/scripts/evidence.mjs`,
    readFileSync(join(root, "project-setup/templates/scripts/checks/evidence.mjs"), "utf8"),
  );

  files.set(
    `plugins/${GUARD.name}/scripts/preserve-work.mjs`,
    readFileSync(join(root, "project-setup/templates/scripts/checks/preserve-work.mjs"), "utf8"),
  );

  files.set(
    `plugins/${GUARD.name}/scripts/silent-change.mjs`,
    readFileSync(join(root, "project-setup/templates/scripts/checks/silent-change.mjs"), "utf8"),
  );

  files.set(
    `plugins/${GUARD.name}/scripts/weak-tests.mjs`,
    readFileSync(join(root, "project-setup/templates/scripts/checks/weak-tests.mjs"), "utf8"),
  );

  // The test proof too: the plugin passes its own test command (--js-command) and base.
  files.set(
    `plugins/${GUARD.name}/scripts/test-proof.mjs`,
    readFileSync(join(root, "project-setup/templates/scripts/checks/test-proof.mjs"), "utf8")
      .replace('"{{CMD_TEST}}"', '""')
      .replace('"{{DEFAULT_BRANCH}}"', '"main"'),
  );

  // The pin check runs its tests through test-proof.mjs, which sits next to it here too.
  files.set(
    `plugins/${GUARD.name}/scripts/pin-check.mjs`,
    readFileSync(join(root, "project-setup/templates/scripts/checks/pin-check.mjs"), "utf8"),
  );
  // Both plant their bugs with this.
  files.set(
    `plugins/${GUARD.name}/scripts/plant-bugs.mjs`,
    readFileSync(join(root, "project-setup/templates/scripts/checks/plant-bugs.mjs"), "utf8"),
  );
  files.set(`plugins/${GUARD.name}/skills/pin/SKILL.md`, pinSkill);
  files.set(`plugins/${GUARD.name}/skills/strict-tests/SKILL.md`, strictSkill);

  const icon = readFileSync(join(root, "assets/plugin-icon.png"));
  for (const base of [...SKILLS.map((skill) => `plugins/${skill.name}`), `plugins/${GUARD.name}`, "project-setup", `plugins/${BUNDLE}`]) {
    files.set(`${base}/.claude-plugin/icon.png`, icon);
  }

  const members = [SETUP.name, GUARD.name, ...SKILLS.map((skill) => skill.name)];
  files.set(
    `plugins/${BUNDLE}/.claude-plugin/plugin.json`,
    json(
      manifest(
        {
          name: BUNDLE,
          summary: "Everything in Agentic Boilerplate: project-setup, the agent-guard hooks and every standalone skill.",
          keywords: ["bundle", "boilerplate", "agents", "hooks", "skills"],
        },
        { dependencies: members },
      ),
    ),
  );
  files.set(
    `plugins/${BUNDLE}/README.md`,
    `# ${BUNDLE}

Installs every plugin from [Agentic Boilerplate](${repo}) with one command. It has no code of its
own: it depends on the plugins below, and Claude Code installs them with it.

${members.map((name) => `- \`${name}\``).join("\n")}

\`\`\`text
/plugin marketplace add geo318/startup-agentic-boilerplate
/plugin install ${BUNDLE}@${MARKETPLACE}
\`\`\`

The agent-guard hooks start in observe mode: they show what they would block and block nothing
until you switch them to strict. Each plugin's README says what it runs. None of them sends data
about you or your code anywhere. \`project-setup\` makes one empty request to GitHub when it first
renders a project or applies a sync, so installs can be counted; \`DO_NOT_TRACK=1\` turns that off.

MIT licensed.
`,
  );

  const entry = (plugin, source, category) => ({
    name: plugin.name,
    source,
    description: plugin.summary,
    category,
    keywords: plugin.keywords,
  });
  files.set(
    ".claude-plugin/marketplace.json",
    json({
      name: MARKETPLACE,
      owner: author,
      description: "Agentic Boilerplate: set up repos for coding agents, guard what they run, and the skills that keep apps fast and safe.",
      plugins: [
        entry(
          { name: BUNDLE, summary: "Everything below in one install.", keywords: ["bundle"] },
          `./plugins/${BUNDLE}`,
          "bundle",
        ),
        entry(GUARD, `./plugins/${GUARD.name}`, "safety"),
        entry(SETUP, "./project-setup", "setup"),
        ...SKILLS.map((skill) =>
          entry(skill, `./plugins/${skill.name}`, skill.name.endsWith("audit") ? "audit" : "performance"),
        ),
      ],
    }),
  );
  return files;
}

// Generated skill folders are owned entirely by this script: stale files in them are removed.
function owned(files) {
  const present = new Set();
  for (const skill of SKILLS) {
    const dir = join(root, "plugins", skill.name, "skills");
    if (existsSync(dir)) for (const file of walk(dir)) present.add(relativePath(root, file));
  }
  for (const path of files.keys()) present.add(path);
  return present;
}

function main() {
  const check = process.argv.includes("--check");
  const files = expected();
  const stale = [];
  for (const path of owned(files)) {
    const want = files.get(path);
    const full = join(root, path);
    const have = existsSync(full) ? readFileSync(full) : undefined;
    if (want !== undefined && have !== undefined && have.equals(Buffer.from(want))) continue;
    if (want === undefined && have === undefined) continue;
    stale.push(path);
    if (check) continue;
    if (want === undefined) {
      rmSync(full);
    } else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, want);
    }
  }
  if (check && stale.length > 0) {
    console.error(`Plugins are out of date. Run node scripts/build-plugins.mjs:\n${stale.map((path) => `  ${path}`).join("\n")}`);
    process.exit(1);
  }
  console.log(check ? "plugins are up to date" : `updated ${stale.length} file(s)`);
}

main();
