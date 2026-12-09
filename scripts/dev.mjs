import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspaces = ["@united-technologies/api", "@united-technologies/web"];
const npmCli = process.env.npm_execpath;
const children = [];
let stopping = false;

if (!npmCli) throw new Error("Run the local development servers with `npm run dev`.");

function stopAll(exitCode, signal = "SIGTERM") {
  if (stopping) return;
  stopping = true;
  process.exitCode = exitCode;
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  }
}

for (const workspace of workspaces) {
  const child = spawn(process.execPath, [npmCli, "run", "dev", `--workspace=${workspace}`], {
    cwd: root,
    stdio: "inherit",
  });
  children.push(child);
  child.once("error", (error) => {
    console.error(`Failed to start ${workspace}:`, error);
    stopAll(1);
  });
  child.once("exit", (code) => {
    if (!stopping) stopAll(code || 1);
  });
}

process.once("SIGINT", () => stopAll(130, "SIGINT"));
process.once("SIGTERM", () => stopAll(143));
