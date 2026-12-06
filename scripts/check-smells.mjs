// Tiny zero-dependency lint for things a reviewer would flag in src/.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const rules = [
  [/(:|<|as)\s*any\b/, "explicit any"],
  [/\bconsole\.(log|debug)\(/, "console.log in library code"],
  [/\b(TODO|FIXME|XXX)\b/, "unfinished marker"],
  [/@ts-(ignore|nocheck|expect-error)/, "type check suppressed"],
  [/[^=!]==[^=]|!=[^=]/, "loose equality"],
  [/\beval\(|new Function\(/, "dynamic code"],
  [/\/(home|workspace|Users)\/[\w.-]+/, "absolute machine path"],
];
let problems = 0;
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (path.endsWith(".ts")) {
      readFileSync(path, "utf8").split("\n").forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, "").replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""');
        for (const [re, label] of rules) {
          if (re.test(label === "absolute machine path" ? line : code)) {
            console.error(`${path}:${i + 1}  ${label}: ${line.trim()}`);
            problems++;
          }
        }
      });
    }
  }
}
for (const dir of ["src", "examples"]) {
  try { walk(dir); } catch (e) { if (e.code !== "ENOENT") throw e; }
}
if (problems) { console.error(`\n${problems} problem(s).`); process.exit(1); }
console.log("lint: clean");
