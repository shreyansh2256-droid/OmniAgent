import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { runAgent } from "../electron/agent.js";
import { completion, endpoint } from "../electron/provider.js";
import {
  ToolRunner,
  securePath,
  destructive,
  shell,
} from "../electron/tools.js";
import { defaults, type Session } from "../shared/types.js";
async function fixture(t: any) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "omni-test-"));
  t.after(() =>
    fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    }),
  );
  return root;
}
async function server(
  t: any,
  handler: (body: any, res: http.ServerResponse) => void,
) {
  const s = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    handler(body ? JSON.parse(body) : {}, res);
  });
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  t.after(() => {
    s.closeAllConnections();
    s.close();
  });
  return `http://127.0.0.1:${(s.address() as any).port}/v1`;
}
function sse(res: http.ServerResponse, chunks: unknown[]) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const data =
    chunks.map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join("") +
    "data: [DONE]\r\n\r\n";
  for (let i = 0; i < data.length; i += 7) res.write(data.slice(i, i + 7));
  res.end();
}
const delta = (d: unknown, finish_reason: string | null = null) => ({
  choices: [{ index: 0, delta: d, finish_reason }],
});
const fresh = (root: string): Session => ({
  id: "test",
  title: "Test",
  workspace: root,
  messages: [{ role: "user", content: "Create hello.txt" }],
  actions: [],
  updatedAt: new Date().toISOString(),
});
test("agent streams fragmented tool arguments, performs approved write, sends result, and finishes", async (t) => {
  const root = await fixture(t);
  await fs.writeFile(
    path.join(root, "OMNIAGENT.md"),
    "Use concise explanations.",
  );
  let requests = 0,
    approvals = 0;
  const baseURL = await server(t, (body, res) => {
    requests++;
    assert.equal(body.stream, true);
    assert.equal(body.tools.length, 6);
    assert.match(body.messages[0].content, /Use concise explanations/);
    if (requests === 1)
      sse(res, [
        delta({ content: "Creating the file." }),
        delta({
          tool_calls: [
            {
              index: 0,
              id: "call_1",
              type: "function",
              function: {
                name: "write_file",
                arguments: '{"path":"hello.txt",',
              },
            },
          ],
        }),
        delta(
          {
            tool_calls: [
              { index: 0, function: { arguments: '"content":"Hello"}' } },
            ],
          },
          "tool_calls",
        ),
      ]);
    else {
      assert.equal(body.messages.at(-1).role, "tool");
      assert.match(body.messages.at(-1).content, /Saved hello.txt/);
      sse(res, [delta({ content: "Done." }, "stop")]);
    }
  });
  const s = fresh(root);
  const settings = { ...defaults, baseURL };
  let text = "";
  await runAgent(
    s,
    settings,
    "fake-test-key",
    new ToolRunner(root, settings, async (a) => {
      approvals++;
      assert.match(a.diff!, /\+Hello/);
      return "once";
    }),
    new AbortController().signal,
    (e) => {
      if (e.type === "delta") text += e.text;
    },
    async () => {},
  );
  assert.equal(requests, 2);
  assert.equal(approvals, 1);
  assert.equal(
    await fs.readFile(path.join(root, "hello.txt"), "utf8"),
    "Hello",
  );
  assert.equal(s.messages.at(-1)?.content, "Done.");
  assert.match(text, /Creating the file.Done/);
});
test("denial is sent back to model and does not modify file", async (t) => {
  const root = await fixture(t);
  let turn = 0;
  const baseURL = await server(t, (body, res) => {
    if (turn++ === 0)
      sse(res, [
        delta(
          {
            tool_calls: [
              {
                index: 0,
                id: "deny",
                function: {
                  name: "write_file",
                  arguments: JSON.stringify({ path: "no.txt", content: "no" }),
                },
              },
            ],
          },
          "tool_calls",
        ),
      ]);
    else {
      assert.match(body.messages.at(-1).content, /User denied/);
      sse(res, [delta({ content: "I will leave it unchanged." }, "stop")]);
    }
  });
  const settings = { ...defaults, baseURL };
  await runAgent(
    fresh(root),
    settings,
    "fake",
    new ToolRunner(root, settings, async () => "deny"),
    new AbortController().signal,
    () => {},
    async () => {},
  );
  await assert.rejects(fs.stat(path.join(root, "no.txt")));
});
test("path traversal, absolute escape, symlink escape and destructive commands are blocked", async (t) => {
  const root = await fixture(t),
    outside = await fixture(t);
  await assert.rejects(securePath(root, "../secret"));
  await assert.rejects(securePath(root, outside));
  await fs.symlink(
    outside,
    path.join(root, "link"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(securePath(root, "link/secret"));
  assert.equal(destructive("rm -rf /"), true);
  assert.equal(destructive("format C:"), true);
  assert.equal(destructive("Remove-Item -Recurse C:\\"), true);
  assert.equal(destructive("npm test"), false);
  const runner = new ToolRunner(root, defaults, async () => {
    throw new Error("must not request approval");
  });
  assert.match(
    await runner.execute(
      "run_command",
      { command: "rm -rf /", cwd: "." },
      new AbortController().signal,
    ),
    /blocked/,
  );
});
test("file tools: read, list, literal search, exact edit, and conflict detection", async (t) => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, "a.txt"), "Hello world\nHello again");
  const decision: "once" | "session" = "once";
  const runner = new ToolRunner(root, defaults, async () => decision);
  const signal = new AbortController().signal;
  assert.match(
    await runner.execute("read_file", { path: "a.txt" }, signal),
    /Hello world/,
  );
  assert.match(
    await runner.execute("list_directory", { path: "." }, signal),
    /a.txt/,
  );
  assert.match(
    await runner.execute(
      "search_files",
      { pattern: "world", directory: "." },
      signal,
    ),
    /"line":1/,
  );
  assert.match(
    await runner.execute(
      "edit_file",
      { path: "a.txt", old_string: "Hello", new_string: "Hi" },
      signal,
    ),
    /exactly once/,
  );
  assert.match(
    await runner.execute(
      "edit_file",
      { path: "a.txt", old_string: "Hello world", new_string: "Hi world" },
      signal,
    ),
    /Saved/,
  );
  const conflict = new ToolRunner(root, defaults, async () => {
    await fs.writeFile(path.join(root, "a.txt"), "user edit");
    return "once";
  });
  assert.match(
    await conflict.execute(
      "write_file",
      { path: "a.txt", content: "overwrite" },
      signal,
    ),
    /changed during approval/,
  );
  assert.equal(
    await fs.readFile(path.join(root, "a.txt"), "utf8"),
    "user edit",
  );
});
test("session permission is scoped to tool type", async (t) => {
  const root = await fixture(t);
  let approvals = 0;
  const runner = new ToolRunner(root, defaults, async () => {
    approvals++;
    return "session";
  });
  const signal = new AbortController().signal;
  await runner.execute("write_file", { path: "a", content: "one" }, signal);
  await runner.execute("write_file", { path: "b", content: "two" }, signal);
  assert.equal(approvals, 1);
  await runner.execute(
    "edit_file",
    { path: "a", old_string: "one", new_string: "three" },
    signal,
  );
  assert.equal(approvals, 2);
});
test("provider errors are actionable and do not echo server secrets", async (t) => {
  for (const [code, pattern] of [
    [401, /key rejected/],
    [429, /rate limit/],
    [400, /request payload/],
  ] as const) {
    const baseURL = await server(t, (_, res) => {
      res.writeHead(code);
      res.end("sensitive response");
    });
    await assert.rejects(
      completion(
        { ...defaults, baseURL },
        "fake",
        [],
        [],
        new AbortController().signal,
        () => {},
      ),
      pattern,
    );
  }
  assert.throws(() => endpoint("http://remote.example/v1", "/models"), /HTTPS/);
  assert.throws(
    () => endpoint("https://user:password@example.com", "/models"),
    /credentials/,
  );
});
test("maximum iterations stops a repeated tool loop", async (t) => {
  const root = await fixture(t);
  const baseURL = await server(t, (_, res) =>
    sse(res, [
      delta(
        {
          tool_calls: [
            {
              index: 0,
              id: crypto.randomUUID(),
              function: { name: "list_directory", arguments: '{"path":"."}' },
            },
          ],
        },
        "tool_calls",
      ),
    ]),
  );
  const settings = { ...defaults, baseURL, maxIterations: 2 };
  await assert.rejects(
    runAgent(
      fresh(root),
      settings,
      "fake",
      new ToolRunner(root, settings, async () => "deny"),
      new AbortController().signal,
      () => {},
      async () => {},
    ),
    /2 iterations/,
  );
});
test("stop cancels an in-flight stream promptly", async (t) => {
  const baseURL = await server(t, (_, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(
      "data: " + JSON.stringify(delta({ content: "Working" })) + "\n\n",
    );
  });
  const controller = new AbortController();
  const start = Date.now();
  const promise = completion(
    { ...defaults, baseURL },
    "fake",
    [],
    [],
    controller.signal,
    () => controller.abort(),
  );
  await assert.rejects(promise);
  assert.ok(Date.now() - start < 2000);
});
test("shell captures output, truncates it, times out, and cancels", async (t) => {
  const root = await fixture(t);
  const signal = new AbortController().signal;
  const result = JSON.parse(
    await shell(
      "node -e \"process.stdout.write('x'.repeat(70000));process.stderr.write('err')\"",
      root,
      10000,
      signal,
    ),
  );
  assert.equal(result.stdout.length, 64000);
  assert.equal(result.stderr, "err");
  assert.equal(result.truncated, true);
  const timed = JSON.parse(
    await shell('node -e "setTimeout(()=>{},20000)"', root, 1000, signal),
  );
  assert.equal(timed.exitCode, null);
  assert.equal(timed.timedOut, true);
  const controller = new AbortController();
  const promise = shell(
    'node -e "setTimeout(()=>{},20000)"',
    root,
    10000,
    controller.signal,
  );
  setTimeout(() => controller.abort(), 200);
  await assert.rejects(promise, /cancelled/);
});
test("truncated streams and incomplete tool calls fail safely", async (t) => {
  const baseURL = await server(t, (_, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end("data: " + JSON.stringify(delta({ content: "partial" })) + "\n\n");
  });
  await assert.rejects(
    completion(
      { ...defaults, baseURL },
      "fake",
      [],
      [],
      new AbortController().signal,
      () => {},
    ),
    /ended early/,
  );
});
