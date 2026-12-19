import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { defaults, type Session, type ActiveMode } from "../shared/types.js";
import { completion, fetchModels, buildPayload } from "../electron/provider.js";
import { detectCapabilities } from "../electron/capabilities.js";
import { runAgent, textHistory } from "../electron/agent.js";
import { ToolRunner } from "../electron/tools.js";
import {
  parseStructured, deepSeekEnvelope,
  validateArguments,
  definitions,
} from "../electron/tool-schema.js";
import { errorInfo, providerFailure, sanitize } from "../electron/errors.js";
async function root(t: any) {
  const p = await fs.mkdtemp(path.join(os.tmpdir(), "omni-v11-"));
  t.after(() =>
    fs.rm(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  );
  return p;
}
async function mock(
  t: any,
  handler: (body: any, res: http.ServerResponse, url: string) => void,
) {
  const s = http.createServer(async (req, res) => {
    let raw = "";
    for await (const b of req) raw += b;
    handler(raw ? JSON.parse(raw) : {}, res, req.url ?? "");
  });
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  t.after(() => {
    s.closeAllConnections();
    s.close();
  });
  return `http://127.0.0.1:${(s.address() as any).port}/v1`;
}
function answer(
  res: http.ServerResponse,
  body: any,
  content: string | null,
  calls?: any[],
) {
  if (!body.stream) {
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        choices: [
          {
            finish_reason: calls ? "tool_calls" : "stop",
            message: {
              role: "assistant",
              content,
              ...(calls ? { tool_calls: calls } : {}),
            },
          },
        ],
      }),
    );
    return;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(
    "data: " +
      JSON.stringify({
        choices: [
          {
            delta: {
              content,
              ...(calls
                ? { tool_calls: calls.map((c, index) => ({ ...c, index })) }
                : {}),
            },
            finish_reason: calls ? "tool_calls" : "stop",
          },
        ],
      }) +
      "\n\n",
  );
  res.end("data: [DONE]\n\n");
}
const call = (name: string, args: unknown, id = crypto.randomUUID()) => ({
  id,
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
});
const session = (workspace: string): Session => ({
  id: crypto.randomUUID(),
  workspace,
  title: "test",
  messages: [{ role: "user", content: "Hello" }],
  actions: [],
  updatedAt: new Date().toISOString(),
});
function capabilityHandler(mode: ActiveMode) {
  return (b: any, r: http.ServerResponse, url: string) => {
    if (url.endsWith("/models")) {
      r.end(
        JSON.stringify({ data: [{ id: "mock", owned_by: "test-provider" }] }),
      );
      return;
    }
    if (b.tools?.length) {
      if (
        mode === "structured" ||
        mode === "chat" ||
        (mode === "native" && b.stream)
      ) {
        r.writeHead(400);
        r.end(
          JSON.stringify({
            error: {
              message:
                mode === "native"
                  ? "Streaming function calls unsupported"
                  : "tools[0]: unknown variant custom",
            },
          }),
        );
        return;
      }
      if (b.messages.at(-1).role === "tool") {
        answer(r, b, b.messages.at(-1).content);
        return;
      }
      const nonce = b.messages[0].content.match(/nonce "([^"]+)"/)[1];
      answer(r, b, null, [call("compatibility_probe", { nonce })]);
      return;
    }
    if (b.messages[0].content.includes("Schemas:")) {
      if (mode === "chat") {
        answer(r, b, "I cannot output structured JSON.");
        return;
      }
      if (b.messages.at(-1).content.includes("tool_results")) {
        const marker = JSON.parse(b.messages.at(-1).content).tool_results[0]
          .result;
        answer(r, b, JSON.stringify({ type: "final", message: marker }));
        return;
      }
      const nonce = b.messages[1].content.match(/nonce "([^"]+)"/)[1];
      answer(
        r,
        b,
        JSON.stringify({
          type: "tool_calls",
          message: "Checking",
          calls: [{ name: "compatibility_probe", arguments: { nonce } }],
        }),
      );
      return;
    }
    answer(r, b, "OK");
  };
}
for (const mode of ["native-stream", "native", "structured", "chat"] as const)
  test(`capability detection independently verifies checks and selects ${mode}`, async (t) => {
    const baseURL = await mock(t, capabilityHandler(mode));
    const report = await detectCapabilities(
      { ...defaults, baseURL, model: "mock" },
      "fake",
      new AbortController().signal,
    );
    assert.equal(report.recommended, mode);
    assert.equal(report.checks.authentication.status, "pass");
    assert.equal(report.checks.text.status, "pass");
    assert.equal(report.checks.stream.status, "pass");
    assert.equal(report.checks.model.status, "pass");
    if (mode === "structured")
      assert.equal(report.checks.native.error?.code, "unsupported_tools");
    if (mode === "chat") assert.equal(report.checks.structured.status, "fail");
  });
test("model listing works with empty model and retains exact IDs and provider metadata", async (t) => {
  const baseURL = await mock(t, (b, r, url) => {
    assert.equal(url, "/v1/models");
    assert.deepEqual(b, {});
    r.end(
      JSON.stringify({
        data: [
          {
            id: "provider/model:free",
            owned_by: "provider",
            supported_parameters: ["tools"],
          },
        ],
      }),
    );
  });
  const models = await fetchModels(
    { ...defaults, baseURL, model: "" },
    "",
    new AbortController().signal,
  );
  assert.deepEqual(models, [
    { id: "provider/model:free", provider: "provider", toolsAdvertised: true },
  ]);
  assert.equal("free" in models[0], false);
});
for (const mode of ["native-stream", "native", "structured", "chat"] as const)
  test(`Hello succeeds in ${mode} without executing actions`, async (t) => {
    const workspace = await root(t);
    const baseURL = await mock(t, (b, r) => {
      if (mode === "structured" || mode === "chat") assert.ok(!("tools" in b));
      answer(
        r,
        b,
        mode === "structured"
          ? JSON.stringify({ type: "final", message: "Hello!" })
          : "Hello!",
      );
    });
    const settings = { ...defaults, baseURL };
    const s = session(workspace);
    await runAgent(
      s,
      settings,
      "fake",
      new ToolRunner(workspace, settings, async () => {
        throw new Error("Unexpected approval");
      }),
      new AbortController().signal,
      () => {},
      async () => {},
      mode,
    );
    assert.equal(s.messages.at(-1)?.content, "Hello!");
    assert.equal(s.actions.length, 0);
  });
test("non-streaming coding loop creates Python, approves execution, verifies stdout, edits, reads, and finishes", async (t) => {
  const workspace = await root(t);
  let turn = 0;
  const baseURL = await mock(t, (b, r) => {
    assert.equal(b.stream, false);
    const actions = [
      call("write_file", {
        path: "generated/hello.py",
        content: 'print("Hello World")\n',
      }),
      call("run_command", {
        command: "python hello.py",
        cwd: "generated",
        timeout: 10000,
      }),
      call("edit_file", {
        path: "generated/hello.py",
        old_string: "Hello World",
        new_string: "Hello again",
      }),
      call("read_file", { path: "generated/hello.py" }),
    ];
    if (turn === 2) {
      const output = JSON.parse(b.messages.at(-1).content);
      assert.equal(output.exitCode, 0);
      assert.match(output.stdout, /Hello World/);
    }
    if (turn === 4) assert.match(b.messages.at(-1).content, /Hello again/);
    if (turn < actions.length) answer(r, b, null, [actions[turn++]]);
    else
      answer(r, b, "Verified Hello World, then edited and inspected the file.");
  });
  const settings = { ...defaults, baseURL };
  const s = session(workspace);
  const approvals: string[] = [];
  await runAgent(
    s,
    settings,
    "fake",
    new ToolRunner(workspace, settings, async (a) => {
      approvals.push(a.name);
      if (a.name === "run_command")
        assert.match(a.description, /python hello.py/);
      else if (a.name !== "read_file") assert.ok(a.diff);
      return "once";
    }),
    new AbortController().signal,
    () => {},
    async () => {},
    "native",
  );
  assert.deepEqual(approvals, ["write_file", "run_command", "edit_file", "read_file"]);
  assert.equal(
    await fs.readFile(path.join(workspace, "generated/hello.py"), "utf8"),
    'print("Hello again")\n',
  );
  assert.equal(s.actions.length, 4);
});
test("structured JSON fallback validates, approves write, serializes results as text and completes", async (t) => {
  const workspace = await root(t);
  let turn = 0;
  const baseURL = await mock(t, (b, r) => {
    assert.ok(!("tools" in b));
    assert.ok(b.messages.every((m: any) => m.role !== "tool" && !m.tool_calls));
    if (turn++ === 0)
      answer(
        r,
        b,
        JSON.stringify({
          type: "tool_calls",
          message: "Creating",
          calls: [
            {
              name: "write_file",
              arguments: {
                path: "hello.py",
                content: 'print("Hello World")\n',
              },
            },
          ],
        }),
      );
    else {
      assert.match(b.messages.at(-1).content, /Saved hello.py/);
      answer(r, b, JSON.stringify({ type: "final", message: "Done." }));
    }
  });
  const settings = { ...defaults, baseURL };
  let approvals = 0;
  await runAgent(
    session(workspace),
    settings,
    "fake",
    new ToolRunner(workspace, settings, async () => {
      approvals++;
      return "once";
    }),
    new AbortController().signal,
    () => {},
    async () => {},
    "structured",
  );
  assert.equal(approvals, 1);
  assert.equal(
    await fs.readFile(path.join(workspace, "hello.py"), "utf8"),
    'print("Hello World")\n',
  );
});
test("structured parser rejects prose, fences, extra fields, unknown tools, coercion, and oversized batches", () => {
  for (const value of [
    'run_command("whoami")',
    '```json\n{"type":"final","message":"hi"}\n```',
    JSON.stringify({ type: "final", message: "hi", command: "whoami" }),
    JSON.stringify({
      type: "tool_calls",
      message: "x",
      calls: [{ name: "unknown", arguments: {} }],
    }),
    JSON.stringify({
      type: "tool_calls",
      message: "x",
      calls: [{ name: "read_file", arguments: { path: 3 } }],
    }),
    JSON.stringify({
      type: "tool_calls",
      message: "x",
      calls: Array.from({ length: 9 }, () => ({
        name: "read_file",
        arguments: { path: "x" },
      })),
    }),
  ])
    assert.throws(() => parseStructured(value));
  assert.throws(() =>
    validateArguments("run_command", {
      command: "echo x",
      cwd: ".",
      timeout: "5000",
    }),
  );
  assert.throws(() =>
    validateArguments("write_file", { path: "x", content: "x", extra: true }),
  );
});
test("invalid structured action never executes or asks for approval", async (t) => {
  const workspace = await root(t);
  const baseURL = await mock(t, (b, r) =>
    answer(
      r,
      b,
      JSON.stringify({
        type: "tool_calls",
        message: "x",
        calls: [{ name: "write_file", arguments: { path: "x", content: 42 } }],
      }),
    ),
  );
  const settings = { ...defaults, baseURL };
  let approvals = 0;
  await assert.rejects(
    runAgent(
      session(workspace),
      settings,
      "fake",
      new ToolRunner(workspace, settings, async () => {
        approvals++;
        return "once";
      }),
      new AbortController().signal,
      () => {},
      async () => {},
      "structured",
    ),
    /schema/,
  );
  assert.equal(approvals, 0);
  assert.deepEqual(await fs.readdir(workspace), []);
});
test("no automatic request replay or mode switching after a completed write", async (t) => {
  const workspace = await root(t);
  let requests = 0,
    approvals = 0;
  const baseURL = await mock(t, (b, r) => {
    if (requests++ === 0)
      answer(r, b, null, [
        call("write_file", { path: "once.txt", content: "one" }),
      ]);
    else {
      r.writeHead(503);
      r.end("Unavailable");
    }
  });
  const settings = { ...defaults, baseURL };
  const s = session(workspace);
  await assert.rejects(
    runAgent(
      s,
      settings,
      "fake",
      new ToolRunner(workspace, settings, async () => {
        approvals++;
        return "once";
      }),
      new AbortController().signal,
      () => {},
      async () => {},
      "native",
    ),
    /unavailable/,
  );
  assert.equal(requests, 2);
  assert.equal(approvals, 1);
  assert.equal(s.actions.length, 1);
  assert.equal(
    await fs.readFile(path.join(workspace, "once.txt"), "utf8"),
    "one",
  );
});
test("error categories and secret redaction are preserved", () => {
  for (const [status, raw, code] of [
    [401, "bad key", "authentication"],
    [404, "model not found", "model_unavailable"],
    [400, "model retired", "model_retired"],
    [402, "insufficient credits", "quota"],
    [429, "too many requests", "rate_limit"],
    [400, "tools[0]: unknown variant custom", "unsupported_tools"],
    [400, "stream unsupported", "unsupported_stream"],
    [400, "invalid value", "invalid_request"],
    [503, "maintenance", "provider_unavailable"],
  ] as const) {
    assert.equal(
      providerFailure(
        status,
        JSON.stringify({ error: { message: raw } }),
        "fake",
      ).info.code,
      code,
    );
  }
  const secret = "very-secret-key";
  const e = providerFailure(
    400,
    JSON.stringify({
      error: {
        message: `tools[0] invalid. Authorization: Bearer ${secret} api_key=${secret}`,
      },
    }),
    secret,
  );
  assert.ok(!JSON.stringify(errorInfo(e, secret)).includes(secret));
  assert.ok(
    !sanitize("https://user:password@example.com/path?api_key=secret").includes(
      "password",
    ),
  );
});
test("authentication and rate limits stop further probes, not retried", async (t) => {
  for (const code of [401, 429]) {
    let n = 0;
    const baseURL = await mock(t, (_b, r) => {
      n++;
      r.writeHead(code);
      r.end(
        JSON.stringify({
          error: {
            message: code === 401 ? "Invalid key" : "Rate limit exceeded",
          },
        }),
      );
    });
    const report = await detectCapabilities(
      { ...defaults, baseURL },
      "fake",
      new AbortController().signal,
    );
    assert.equal(n, 1);
    assert.equal(report.recommended, null);
    assert.equal(report.checks.native.status, "unknown");
  }
});
test("native multiple calls retain IDs, strict arguments and Gemini metadata", async (t) => {
  const workspace = await root(t);
  let turn = 0;
  const baseURL = await mock(t, (b, r) => {
    if (turn++ === 0)
      answer(r, b, null, [
        {
          ...call("list_directory", { path: "." }, "a"),
          extra_content: { google: { thought_signature: "test-signature" } },
        },
        call("read_file", { path: "source.txt" }, "b"),
      ]);
    else {
      assert.equal(b.messages.at(-2).tool_call_id, "a");
      assert.equal(b.messages.at(-1).tool_call_id, "b");
      assert.equal(
        b.messages.at(-3).tool_calls[0].extra_content.google.thought_signature,
        "test-signature",
      );
      answer(r, b, "Done.");
    }
  });
  await fs.writeFile(path.join(workspace, "source.txt"), "data");
  const settings = { ...defaults, baseURL };
  await runAgent(
    session(workspace),
    settings,
    "fake",
    new ToolRunner(workspace, settings, async () => "deny"),
    new AbortController().signal,
    () => {},
    async () => {},
    "native",
  );
});
test("hard links and structured traversal remain blocked; dangerous override still asks even with auto-approval", async (t) => {
  const workspace = await root(t),
    outside = await root(t);
  await fs.writeFile(path.join(outside, "secret.txt"), "secret");
  await fs.link(
    path.join(outside, "secret.txt"),
    path.join(workspace, "hard.txt"),
  );
  let approvals = 0;
  const runner = new ToolRunner(
    workspace,
    { ...defaults, autoApprove: true, allowDestructive: true },
    async () => {
      approvals++;
      return "deny";
    },
  );
  const signal = new AbortController().signal;
  assert.match(
    await runner.execute("read_file", { path: "hard.txt" }, signal),
    /Hard-linked/,
  );
  assert.match(
    await runner.execute(
      "write_file",
      { path: "../escape", content: "x" },
      signal,
    ),
    /outside/,
  );
  assert.match(
    await runner.execute(
      "run_command",
      { command: "format C:", cwd: "." },
      signal,
    ),
    /denied/,
  );
  assert.equal(approvals, 1);
});
test("provider-specific token adapter omits unsupported reasoning temperature and chat tools", () => {
  const payload = buildPayload(
    { ...defaults, model: "gpt-5.4" },
    [{ role: "user", content: "Hello" }],
    [],
    { stream: false },
  );
  assert.equal(payload.max_completion_tokens, 4096);
  assert.ok(!("temperature" in payload));
  assert.ok(!("tools" in payload));
  assert.ok(definitions.every((t) => t.type === "function"));
  const history = textHistory(
    [
      {
        role: "assistant",
        content: "x",
        tool_calls: [call("read_file", { path: "a" })],
      },
      { role: "tool", tool_call_id: "a", content: "data" },
    ],
    true,
  );
  assert.ok(history.every((m) => m.role !== "tool" && !m.tool_calls));
});
test("duplicate native tool IDs are rejected before execution", async (t) => {
  const baseURL = await mock(t, (b, r) =>
    answer(r, b, null, [
      call("read_file", { path: "a" }, "dup"),
      call("read_file", { path: "b" }, "dup"),
    ]),
  );
  await assert.rejects(
    completion(
      { ...defaults, baseURL },
      "fake",
      [],
      definitions,
      new AbortController().signal,
      () => {},
      { stream: false },
    ),
    /duplicate/,
  );
});
test("a later rate limit does not turn earlier text success into a chat fallback", async (t) => {
  let requests = 0;
  const handler = capabilityHandler("native-stream");
  const baseURL = await mock(t, (b, r, url) => {
    requests++;
    if (requests > 2) {
      r.writeHead(429);
      r.end(JSON.stringify({ error: { message: "Rate limit exceeded" } }));
    } else handler(b, r, url);
  });
  const report = await detectCapabilities(
    { ...defaults, baseURL, model: "mock" },
    "fake",
    new AbortController().signal,
  );
  assert.equal(requests, 3);
  assert.equal(report.checks.text.status, "pass");
  assert.equal(report.checks.quota.status, "fail");
  assert.equal(report.recommended, null);
});

test("DNS and unavailable channel errors are actionable and stop probes without fallback", async (t) => {
  for (const [status, message, code] of [
    [502, "fetch failed: getaddrinfo ENOTFOUND agentrouter.org", "dns"],
    [
      503,
      "当前分组 default 下对于模型 deepseek-v4.1-flash 无可用渠道",
      "route_unavailable",
    ],
  ] as const) {
    assert.equal(
      providerFailure(status, JSON.stringify({ error: { message } }), "fake")
        .info.code,
      code,
    );
    let requests = 0;
    const handler = capabilityHandler("native-stream");
    const baseURL = await mock(t, (b, r, url) => {
      requests++;
      if (requests > 2) {
        r.writeHead(status);
        r.end(JSON.stringify({ error: { message } }));
      } else handler(b, r, url);
    });
    const report = await detectCapabilities(
      { ...defaults, baseURL, model: "mock" },
      "fake",
      new AbortController().signal,
    );
    assert.equal(requests, 3);
    assert.equal(report.checks.text.status, "pass");
    assert.equal(report.checks.stream.error?.code, code);
    assert.equal(report.checks.quota.status, "unknown");
    assert.equal(report.recommended, null);
  }
});

test("DeepSeek only accepts complete validated envelopes",()=>{
 const sample='<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="read_file"><｜｜DSML｜｜ parameter name="path" string="true">a.txt</｜｜DSML｜｜ parameter></｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>';
 assert.equal(deepSeekEnvelope(sample).calls?.[0].arguments.path,"a.txt");
 for(const bad of [sample+" more","example "+sample,sample.slice(0,-1),sample.replace("read_file","unknown"),sample.replace("path","command")])assert.throws(()=>deepSeekEnvelope(bad));
});
test("live catalog rejection overrides a gateway listing and stops probes",async(t)=>{
 let requests=0;
 const handler=capabilityHandler("native-stream");
 const baseURL=await mock(t,(b,r,url)=>{
 if(++requests===1)return handler(b,r,url);
 r.writeHead(400);r.end(JSON.stringify({error:{message:"Model is not available in the active live catalog"}}));
 });
 const report=await detectCapabilities({...defaults,baseURL,model:"mock"},"fake",new AbortController().signal);
 assert.equal(requests,2);assert.equal(report.checks.model.error?.code,"catalog_unavailable");assert.equal(report.recommended,null);
});
