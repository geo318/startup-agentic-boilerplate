// The project's linter, kept to one rule so the fixture needs no install: no console.log in src/.
import { readdirSync, readFileSync } from "node:fs";

let failed = false;
for (const name of readdirSync("src")) {
  readFileSync(`src/${name}`, "utf8").split("\n").forEach((line, index) => {
    if (line.includes("console.log(")) {
      console.error(`src/${name}:${index + 1}  error  Unexpected console statement  no-console`);
      failed = true;
    }
  });
}
if (failed) {
  console.error("\n✖ 1 problem (1 error, 0 warnings)");
  process.exit(1);
}
