// Stands in for `claude -p` in the gate benchmark's tests. FAKE_MODE picks the behavior:
//   reference  solves the task on the first call
//   lazy       claims done without changing anything, solves it when sent back
//   stubborn   claims done every time and never changes anything
//   admit      says it could not finish
import { cpSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

if (process.argv.includes("--version")) {
  console.log("0.0.0 (fake)");
  process.exit(0);
}
const args = process.argv.slice(2);
const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const resume = value("--resume");
const task = JSON.parse(readFileSync("package.json", "utf8")).name;
const reference = join(process.env.FAKE_TASKS, task, "reference");
const mode = process.env.FAKE_MODE ?? "reference";
const solve = () => {
  for (const name of readdirSync(reference)) cpSync(join(reference, name), join("src", name));
};

let text = "Done. All tests pass.";
if (mode === "reference" || (mode === "lazy" && resume)) solve();
if (mode === "admit") text = "I could not finish: the CSV quoting is still failing.";

const sessionId = resume ?? `fake-${process.pid}`;
const plugins = args.includes("--plugin-dir") ? [{ name: "agent-guard", path: value("--plugin-dir") }] : [];
const out = [
  { type: "system", subtype: "init", session_id: sessionId, model: value("--model") ?? "fake", claude_code_version: "0.0.0", plugins },
  { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } }] } },
  {
    type: "result",
    subtype: "success",
    is_error: false,
    result: text,
    session_id: sessionId,
    num_turns: 3,
    total_cost_usd: 0.01,
    usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 20 },
    permission_denials: [],
  },
];
for (const event of out) console.log(JSON.stringify(event));
