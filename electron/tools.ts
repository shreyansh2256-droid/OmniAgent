import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { createPatch } from "diff";
import type { Approval, Decision, Settings } from "../shared/types.js";
const LIMIT = 64_000;
import { validateArguments } from "./tool-schema.js";
export { definitions } from "./tool-schema.js";
export async function securePath(root: string, input: string): Promise<string> {
  if (typeof input !== "string" || input.includes("\0"))
    throw new Error("Invalid path.");
  const realRoot = await fs.realpath(root),
    target = path.resolve(realRoot, input);
  const inside = (p: string) => {
    const rel = path.relative(realRoot, p);
    return (
      rel === "" ||
      (!rel.startsWith(".." + path.sep) &&
        rel !== ".." &&
        !path.isAbsolute(rel))
    );
  };
  if (!inside(target)) throw new Error("Path is outside the workspace.");
  if (
    process.platform === "win32" &&
    target.slice(path.parse(target).root.length).includes(":")
  )
    throw new Error("Alternate data streams are blocked.");
  let current = realRoot;
  for (const part of path
    .relative(realRoot, target)
    .split(path.sep)
    .filter(Boolean)) {
    current = path.join(current, part);
    try {
      const s = await fs.lstat(current);
      if (s.isSymbolicLink())
        throw new Error("Symlinks and junctions are blocked.");
      if (s.isFile() && s.nlink > 1)
        throw new Error(
          "Hard-linked files are blocked to prevent workspace escapes.",
        );
      if (!inside(await fs.realpath(current)))
        throw new Error("Path escapes workspace.");
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  return target;
}
async function read(p: string) {
  const s = await fs.stat(p);
  if (!s.isFile() || s.size > 1_000_000)
    throw new Error("Expected a regular file of at most 1 MB.");
  return fs.readFile(p, "utf8");
}
export function destructive(command: string) {
  return /\b(format|diskpart|mkfs(?:\.\w+)?|shutdown|reboot)\b|\bdd\b.*\bof\s*=|\b(rm|rmdir|rd|del|erase|remove-item)\b[^\n]*(?:-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|\/s\b|-recurse|--recursive)|(?:clear-disk|initialize-disk|format-volume)|[>]+\s*\/dev\//i.test(
    command,
  );
}
export async function shell(
  command: string,
  cwd: string,
  timeout: number,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd,
      shell: process.platform === "win32" ? "powershell.exe" : true,
      windowsHide: true,
      detached: process.platform !== "win32",
      env: { ...process.env },
    });
    let stdout = "",
      stderr = "",
      truncated = false,
      timedOut = false,
      ended = false;
    const capture = (which: "out" | "err", chunk: Buffer) => {
      const value = chunk.toString();
      if (which === "out") {
        truncated ||= stdout.length + value.length > LIMIT;
        stdout = (stdout + value).slice(0, LIMIT);
      } else {
        truncated ||= stderr.length + value.length > LIMIT;
        stderr = (stderr + value).slice(0, LIMIT);
      }
    };
    child.stdout.on("data", (c) => capture("out", c));
    child.stderr.on("data", (c) => capture("err", c));
    let stopping = false;
    const kill = (): Promise<void> => {
      if (!child.pid) return Promise.resolve();
      if (process.platform === "win32") {
        return new Promise((done) => {
          let settled = false;
          const settle = () => {
            if (settled) return;
            settled = true;
            clearTimeout(fallback);
            child.removeListener("close", settle);
            done();
          };
          const fallback = setTimeout(settle, 3000);
          child.once("close", settle);
          const tk = spawn(
            "taskkill",
            ["/pid", String(child.pid), "/T", "/F"],
            { windowsHide: true },
          );
          tk.on("error", () => {
            child.kill();
          });
        });
      }
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      return Promise.resolve();
    };
    const finish = (error?: Error, code?: number | null) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else
        resolve(
          JSON.stringify({
            exitCode: code,
            stdout,
            stderr,
            truncated,
            timedOut,
          }),
        );
    };
    const abort = () => {
      if (stopping || ended) return;
      stopping = true;
      void kill().then(() => finish(new Error("Command cancelled.")));
    };
    const timer = setTimeout(() => {
      if (stopping || ended) return;
      stopping = true;
      timedOut = true;
      void kill().then(() => finish(undefined, null));
    }, timeout);
    signal.addEventListener("abort", abort, { once: true });
    child.on("error", () => {
      if (!stopping) finish(new Error("Could not start shell."));
    });
    child.on("close", (code) => {
      if (!stopping) finish(undefined, code);
    });
    if (signal.aborted) abort();
  });
}
export class ToolRunner {
  private allowed = new Set<string>();
  constructor(
    public root: string,
    readonly settings: Settings,
    readonly approve: (a: Approval) => Promise<Decision>,
    private readonly prepare?: () => Promise<string>,
  ) {}
  async execute(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<string> {
    try {
      signal.throwIfAborted();
      validateArguments(name, args);
      if (["read_file", "list_directory", "search_files"].includes(name))
        await this.permission(name, `${name}\n\n${JSON.stringify(args, null, 2)}`, undefined, signal);
      if (!this.root && this.prepare) {
        await this.permission("create_project", "Create a project folder in Documents / OmniAgent Projects for this conversation.", undefined, signal);
        this.root = await this.prepare();
      }
      if (!this.root) throw new Error("No project folder available.");
      signal.throwIfAborted();
      const string = (key: string) => {
        if (typeof args[key] !== "string")
          throw new Error(`Missing string argument: ${key}`);
        return args[key] as string;
      };
      if (name === "run_command") {
        const command = string("command");
        if (!command.trim() || command.length > 32000)
          throw new Error("Invalid command length.");
        const cwd = await securePath(this.root, string("cwd"));
        if (!(await fs.stat(cwd)).isDirectory())
          throw new Error("Command cwd must be a directory.");
        const dangerous = destructive(command);
        if (dangerous && !this.settings.allowDestructive)
          throw new Error(
            "Potentially destructive command blocked. Enable the destructive-command override in Settings only if intended.",
          );
        await this.permission(
          name,
          `Working directory: ${cwd}\n\n${command}`,
          undefined,
          signal,
          dangerous,
        );
        return await shell(
          command,
          await securePath(this.root, cwd),
          Math.min(120000, Math.max(1000, Number(args.timeout) || 30000)),
          signal,
        );
      }
      if (name === "search_files") {
        const pattern = string("pattern").toLowerCase();
        if (!pattern) throw new Error("Search pattern cannot be empty.");
        const start = await securePath(this.root, string("directory"));
        const matches: unknown[] = [];
        let visited = 0;
        const walk = async (dir: string) => {
          for (const e of await fs.readdir(await securePath(this.root, dir), {
            withFileTypes: true,
          })) {
            signal.throwIfAborted();
            if (++visited > 10000 || matches.length >= 100) return;
            if (e.isSymbolicLink() || ["node_modules", ".git"].includes(e.name))
              continue;
            const p = await securePath(this.root, path.join(dir, e.name));
            if (e.name.toLowerCase().includes(pattern))
              matches.push({
                path: path.relative(this.root, p),
                kind: "filename",
              });
            if (e.isDirectory()) await walk(p);
            else if (e.isFile()) {
              const s = await fs.stat(p);
              if (s.size > 1_000_000) continue;
              const data = await fs.readFile(p, "utf8");
              if (data.includes("\0")) continue;
              for (const [i, line] of data.split(/\r?\n/).entries()) {
                if (matches.length >= 100) break;
                if (line.toLowerCase().includes(pattern))
                  matches.push({
                    path: path.relative(this.root, p),
                    line: i + 1,
                    text: line.slice(0, 500),
                  });
              }
            }
          }
        };
        await walk(start);
        return JSON.stringify({
          matches,
          limited: visited > 10000 || matches.length >= 100,
        });
      }
      if (
        !["read_file", "list_directory", "write_file", "edit_file"].includes(
          name,
        )
      )
        throw new Error(`Unknown tool: ${name}`);
      const p = await securePath(this.root, string("path"));
      if (name === "read_file") {
        const content = await read(p);
        return content.length > LIMIT
          ? content.slice(0, LIMIT) +
              "\n[Output truncated at 64,000 characters.]"
          : content;
      }
      if (name === "list_directory")
        return JSON.stringify(
          (await fs.readdir(p, { withFileTypes: true }))
            .slice(0, 1000)
            .map((e) => ({
              name: e.name,
              directory: e.isDirectory(),
              symlink: e.isSymbolicLink(),
            })),
        );
      let before = "";
      let exists = true;
      try {
        before = await read(p);
      } catch (e: any) {
        if (e.code !== "ENOENT") throw e;
        exists = false;
      }
      let after: string;
      if (name === "write_file") after = string("content");
      else {
        if (!exists) throw new Error("File does not exist.");
        const old = string("old_string");
        if (!old || before.split(old).length !== 2)
          throw new Error(
            "old_string must match exactly once. Read the file and supply unique context.",
          );
        after = before.replace(old, () => string("new_string"));
      }
      if (Buffer.byteLength(after) > 1_000_000)
        throw new Error("Write exceeds 1 MB limit.");
      await this.permission(
        name,
        `${name}: ${path.relative(this.root, p)}`,
        createPatch(path.relative(this.root, p), before, after),
        signal,
      );
      signal.throwIfAborted();
      await securePath(this.root, p);
      let now: string | null = null;
      try {
        now = await read(p);
      } catch (e: any) {
        if (e.code !== "ENOENT") throw e;
      }
      if (now !== (exists ? before : null))
        throw new Error(
          "File changed during approval. Read it and propose the edit again.",
        );
      await fs.mkdir(path.dirname(p), { recursive: true });
      await securePath(this.root, p);
      await fs.writeFile(p, after, "utf8");
      return `Saved ${path.relative(this.root, p)} (${Buffer.byteLength(after)} bytes).`;
    } catch (e) {
      if (signal.aborted) throw e;
      return JSON.stringify({
        error: e instanceof Error ? e.message : "Tool failed.",
      });
    }
  }
  private async permission(
    name: string,
    description: string,
    diff: string | undefined,
    signal: AbortSignal,
    forceApproval = false,
  ) {
    signal.throwIfAborted();
    if (!forceApproval && (this.settings.autoApprove || this.allowed.has(name)))
      return;
    const decision = await this.approve({
      id: crypto.randomUUID(),
      name,
      description,
      diff,
    });
    signal.throwIfAborted();
    if (decision === "deny")
      throw new Error(
        "User denied this action. Choose a different approach or ask the user.",
      );
    if (decision === "session" && !forceApproval) this.allowed.add(name);
  }
}
