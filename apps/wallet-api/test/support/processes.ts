import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import path from "node:path";

const distDir = path.resolve(import.meta.dirname, "../../dist");

/** A free TCP port on localhost. */
export async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  server.close();
  await once(server, "close");
  return port;
}

export interface Spawned {
  child: ChildProcess;
  stdout: () => string;
  stderr: () => string;
  /**
   * Resolves with the exit code once the process has exited and its output
   * streams have closed, so `stdout()` and `stderr()` are complete.
   */
  exited: Promise<number | null>;
}

/**
 * Spawns a built runnable (`dist/<entry>.js`) with exactly `env` (plus
 * `PATH`): no `--env-file`, no inherited config.
 */
export function spawnBuilt(
  entry: "main" | "worker" | "migrate",
  env: Record<string, string>,
): Spawned {
  const child = spawn(process.execPath, [path.join(distDir, `${entry}.js`)], {
    env: { PATH: process.env.PATH ?? "", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
  child.stderr.setEncoding("utf8").on("data", (d: string) => (err += d));
  // `close`, not `exit`: `exit` can fire while stdout/stderr still hold
  // unread output, and callers read it right after awaiting this.
  const exited = once(child, "close").then(([code]) => code as number | null);
  return { child, stdout: () => out, stderr: () => err, exited };
}

/** Polls `fn` until it returns true or `timeoutMs` passes. */
export async function waitFor(
  fn: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
  what = "condition",
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}
