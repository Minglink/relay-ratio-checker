import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const pluginRoot = new URL("../", import.meta.url);
const cli = fileURLToPath(new URL("dist/cli.js", pluginRoot));
const child = spawn(process.execPath, [cli, ...process.argv.slice(2)], {
  cwd: fileURLToPath(pluginRoot),
  stdio: "inherit",
  env: process.env
});

child.on("error", (error) => {
  console.error(`Unable to start Relay Ratio Checker: ${error.message}`);
  process.exitCode = 1;
});

child.on("exit", (code, signal) => {
  if (signal) {
    console.error(`Relay Ratio Checker exited with signal ${signal}`);
    process.exitCode = 1;
  } else {
    process.exitCode = code ?? 1;
  }
});
