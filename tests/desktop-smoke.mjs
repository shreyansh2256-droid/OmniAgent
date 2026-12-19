import { _electron as electron } from "playwright";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { once } from "node:events";
const root = await fs.mkdtemp(path.join(os.tmpdir(), "omni-desktop-"));
const workspace = path.join(root, "demo-project");
await fs.mkdir(workspace);
await fs.writeFile(
  path.join(workspace, "README.md"),
  "# Demo project\nA small workspace for OmniAgent.\n",
);
const profile = path.join(root, "profile");
await fs.mkdir(profile);
let failModels = false;
const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  if (req.url === "/v1/models") {
    if (failModels) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: { message: "Invalid API key: fake-desktop-key" },
        }),
      );
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ data: [{ id: "mock-model" }] }));
    return;
  }
  const body = JSON.parse(raw);
  const reply = (content, calls) => {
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
    } else {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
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
          "\n\ndata: [DONE]\n\n",
      );
    }
  };
  if (body.tools?.[0]?.function.name === "compatibility_probe") {
    if (body.messages.at(-1).role === "tool") {
      reply(body.messages.at(-1).content);
      return;
    }
    const nonce = body.messages[0].content.match(/nonce "([^"]+)"/)[1];
    reply(null, [
      {
        id: "probe",
        type: "function",
        function: {
          name: "compatibility_probe",
          arguments: JSON.stringify({ nonce }),
        },
      },
    ]);
    return;
  }
  if (body.messages[0].content.includes("Schemas:")) {
    const last = body.messages.at(-1).content;
    if (last.includes("tool_results")) {
      reply(
        JSON.stringify({
          type: "final",
          message: JSON.parse(last).tool_results[0].result,
        }),
      );
      return;
    }
    const nonce = body.messages[1].content.match(/nonce "([^"]+)"/)[1];
    reply(
      JSON.stringify({
        type: "tool_calls",
        message: "Checking",
        calls: [{ name: "compatibility_probe", arguments: { nonce } }],
      }),
    );
    return;
  }
  if (body.messages.at(-1).content === "Just say hello") {
    reply("Hello there");
    return;
  }
  if (!body.tools) {
    reply("OK");
    return;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const tool = body.messages.at(-1).role !== "tool";
  const d = tool
    ? {
        tool_calls: [
          {
            index: 0,
            id: "desktop-call",
            type: "function",
            function: {
              name: "write_file",
              arguments: JSON.stringify({
                path: "hello.txt",
                content: "Hello from OmniAgent!\n",
              }),
            },
          },
        ],
      }
    : {
        content:
          "Created **hello.txt** in your workspace.\n\n```text\nHello from OmniAgent!\n```",
      };
  res.end(
    "data: " +
      JSON.stringify({
        choices: [{ delta: d, finish_reason: tool ? "tool_calls" : "stop" }],
      }) +
      "\n\ndata: [DONE]\n\n",
  );
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const env = { ...process.env, OMNI_TEST_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
delete env.OMNI_DEV;
let app;
try {
  app = await electron.launch({ args: ["tests/desktop-entry.cjs"], env });
  const page = await app.firstWindow();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.getByRole("button", { name: "⚙ Settings" }).click();
  await page
    .getByLabel("Base URL", { exact: false })
    .fill(`http://127.0.0.1:${server.address().port}/v1`);
  await page.getByLabel("API key", { exact: false }).fill("fake-desktop-key");
  await page.getByLabel("Model", { exact: true }).fill("");
  await page.getByRole("button", { name: "Fetch models", exact: true }).click();
  await page.getByLabel("Search models").fill("mock");
  await page.getByLabel("Available models").selectOption("mock-model");
  assert.equal(
    await page.getByLabel("Model", { exact: true }).inputValue(),
    "mock-model",
  );
  await page
    .getByRole("button", { name: "Save & check compatibility" })
    .click();
  await page
    .getByRole("status")
    .filter({ hasText: "Checks complete" })
    .waitFor();
  assert.equal(await page.locator(".capabilities .badge.pass").count(), 7);
  await page
    .locator(".capabilities")
    .screenshot({ path: "compatibility-preview.png" });
  failModels = true;
  await page
    .getByRole("button", { name: "Refresh models", exact: true })
    .click();
  await page
    .getByRole("status")
    .filter({ hasText: "API key rejected" })
    .waitFor();
  await page.locator(".technical summary").click();
  assert.match(await page.locator(".technical").innerText(), /REDACTED/);
  assert.ok(
    !(await page.locator(".technical").innerText()).includes(
      "fake-desktop-key",
    ),
  );
  failModels = false;
  await page.getByRole("button", { name: "Close settings" }).click();
  const composer = page.getByLabel("Message OmniAgent");
  await composer.fill("Just say hello");
  await composer.press("Enter");
  await page.getByText("Hello there", { exact: true }).waitFor();
  const initial = (await page.evaluate(() => window.omni.state())).sessions[0];
  assert.equal(initial.workspace, "");
  await composer.fill("Create a file");
  await composer.press("Enter");
  await page.getByRole("button", { name: "Allow once", exact: true }).click();
  await page.getByRole("button", { name: "Allow once", exact: true }).click();
  await page
    .locator(".markdown")
    .filter({ hasText: "Created hello.txt" })
    .waitFor();
  const project = (await page.evaluate(() => window.omni.state())).sessions[0];
  assert.equal(project.id, initial.id);
  assert.equal(
    path.dirname(project.workspace),
    path.join(profile, "OmniAgent Projects"),
  );
  assert.equal(
    await fs.readFile(path.join(project.workspace, "hello.txt"), "utf8"),
    "Hello from OmniAgent!\n",
  );
  await page.getByText("Show inspector").click();
  await page.getByTitle("Refresh file tree").click();
  await page.getByText("Activity", { exact: true }).click();
  await page.locator(".activity").waitFor();
  await page.getByRole("button", { name: /New chat/ }).click();
  await page.getByText("How can I help?").waitFor();
  await app.evaluate(({ dialog }, workspace) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [workspace],
    });
  }, workspace);
  await page.getByRole("button", { name: /Select a folder/ }).click();
  await page
    .getByRole("textbox", { name: "Message OmniAgent" })
    .fill("Create a hello file for this project.");
  await page.getByRole("button", { name: "Send ↑" }).click();
  await page.getByRole("dialog", { name: "Approve action" }).waitFor();
  assert.match(await page.locator(".diff").innerText(), /Hello from OmniAgent/);
  await page.screenshot({ path: "approval-preview.png" });
  await page.getByRole("button", { name: "Allow once", exact: true }).click();
  await page
    .locator(".markdown")
    .filter({ hasText: "Created hello.txt" })
    .waitFor();
  assert.equal(
    await fs.readFile(path.join(workspace, "hello.txt"), "utf8"),
    "Hello from OmniAgent!\n",
  );
  assert.equal(await page.evaluate(() => typeof window.require), "undefined");
  const saved = await fs.readFile(path.join(profile, "state.json"), "utf8");
  assert.ok(!saved.includes("fake-desktop-key"));
  assert.ok(JSON.parse(saved).encryptedKey);
  await page.screenshot({ path: "preview.png" });
  assert.deepEqual(errors, []);
  console.log(
    "Desktop smoke passed: empty-model fetch, searchable model selection, capability matrix, safeStorage ciphertext, IPC isolation, folder picker, streamed tool call, approval diff, write, final Markdown, no renderer errors.",
  );
  await app.close();
  app = undefined;
  app = await electron.launch({ args: ["tests/desktop-entry.cjs"], env });
  const reloaded = await app.firstWindow();
  await reloaded
    .locator(".markdown")
    .filter({ hasText: "Created hello.txt" })
    .waitFor();
  console.log("Restart persistence passed.");
} finally {
  if (app) await app.close();
  server.closeAllConnections();
  server.close();
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}
