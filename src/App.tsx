import SettingsView from "./SettingsView";
import { displayError } from "./errors";
import { modeLabels, type ActiveMode } from "../shared/types";
import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import type {
  Approval,
  Bridge,
  Decision,
  FileEntry,
  State,
} from "../shared/types";
declare global {
  interface Window {
    omni: Bridge;
  }
}
const api = window.omni;
function Markdown({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeHighlight]}
      components={{
        a: ({ children, href }) => (
          <span title={href} className="text-teal-300">
            {children}
          </span>
        ),
        img: ({ alt }) => <span>[Image: {alt}]</span>,
      }}
    >
      {text}
    </ReactMarkdown>
  );
}
function Tree({
  sessionId,
  path = "",
  depth = 0,
}: {
  sessionId: string;
  path?: string;
  depth?: number;
}) {
  const [entries, setEntries] = useState<FileEntry[]>([]),
    [open, setOpen] = useState<string[]>([]),
    [error, setError] = useState("");
  useEffect(() => {
    api
      .list(path, sessionId)
      .then(setEntries)
      .catch((e) => setError(e.message));
  }, [path, sessionId]);
  return (
    <div style={{ paddingLeft: depth ? 12 : 0 }}>
      {error && <p className="text-red-300">{error}</p>}
      {entries.map((e) => (
        <div key={e.path}>
          {!e.directory ? (
            <div className="tree-row" title={e.path}>
              · {e.name}
            </div>
          ) : (
            <button
              className="tree-row"
              title={e.path}
              onClick={() =>
                e.directory &&
                setOpen((v) =>
                  v.includes(e.path)
                    ? v.filter((p) => p !== e.path)
                    : [...v, e.path],
                )
              }
            >
              {e.directory ? (open.includes(e.path) ? "▾" : "▸") : "·"}{" "}
              <span>{e.name}</span>
            </button>
          )}
          {e.directory && open.includes(e.path) && depth < 20 && (
            <Tree sessionId={sessionId} path={e.path} depth={depth + 1} />
          )}
        </div>
      ))}
    </div>
  );
}
export default function App() {
  const [state, setState] = useState<State | null>(null),
    [id, setId] = useState(""),
    [workspace, setWorkspace] = useState(""),
    [draft, setDraft] = useState(""),
    [busy, setBusy] = useState(false),
    [stream, setStream] = useState(""),
    [error, setError] = useState(""),
    [errorDetails, setErrorDetails] = useState(""),
    [notice, setNotice] = useState(""),
    [mode, setMode] = useState<ActiveMode | null>(null),
    [settings, setSettings] = useState(false),
    [panel, setPanel] = useState(false),
    [approval, setApproval] = useState<Approval | null>(null),
    [tab, setTab] = useState<"files" | "actions">("files"),
    [refresh, setRefresh] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const [feedback, flash] = useState("");
  useEffect(() => {
    if (!feedback) return;
    const t = setTimeout(() => flash(""), 3000);
    return () => clearTimeout(t);
  }, [feedback]);
  useEffect(() => {
    if (!busy && !settings) input.current?.focus();
  }, [busy, settings, id, state !== null]);
  const bottom = useRef<HTMLDivElement>(null);
  const current = state?.sessions.find((s) => s.id === id);
  const fail = (e: unknown) => {
    const info = displayError(e);
    setError(info.message);
    setErrorDetails(info.details ?? "");
  };
  useEffect(() => {
    api
      .state()
      .then((s) => {
        setState(s);
        if (s.sessions[0]) {
          setId(s.sessions[0].id);
          setWorkspace(s.sessions[0].workspace);
        }
      })
      .catch(fail);
    return api.onEvent((e) => {
      if (e.type === "notice") setNotice(e.message);
      if (e.type === "mode") setMode(e.mode);
      if (e.type === "delta") setStream((s) => s + e.text);
      if (e.type === "session") {
        setWorkspace(e.session.workspace);
        setStream("");
        setState((s) =>
          s
            ? {
                ...s,
                sessions: [
                  e.session,
                  ...s.sessions.filter((v) => v.id !== e.session.id),
                ],
              }
            : s,
        );
      }
      if (e.type === "approval") setApproval(e.approval);
      if (e.type === "error") {
        setError(e.message);
        setErrorDetails(e.details ?? "");
        setStream("");
      }
      if (e.type === "done") {
        setBusy(false);
        setApproval(null);
        setRefresh((n) => n + 1);
      }
    });
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && busy) void api.stop().catch(fail);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [busy]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [current?.messages.length, stream, approval]);
  const reset = () => {
    setError("");
    setErrorDetails("");
    setMode(null);
    setNotice("");
    setDraft("");
    setTab("files");
  };
  const fresh = () => {
    reset();
    setId("");
    setWorkspace("");
    setPanel(false);
    flash("New chat ready");
    input.current?.focus();
  };
  const add = async (root = "") => {
    const s = await api.createSession(root);
    setState((v) => (v ? { ...v, sessions: [s, ...v.sessions] } : v));
    setId(s.id);
    setWorkspace(s.workspace);
    return s;
  };
  const pick = async () => {
    try {
      const root = await api.pickWorkspace();
      if (root) {
        await add(root);
        reset();
        setPanel(true);
        flash("Project opened in a new chat");
      }
    } catch (e) {
      fail(e);
    }
  };
  const send = async () => {
    if (!draft.trim() || busy) return;
    setError("");
    setErrorDetails("");
    setNotice("");
    setMode(null);
    setBusy(true);
    const message = draft;
    setDraft("");
    try {
      const chat = current ?? (await add());
      await api.send(chat.id, message);
    } catch (e) {
      setBusy(false);
      setDraft(message);
      fail(e);
    }
  };
  const decide = async (d: Decision) => {
    if (!approval) return;
    try {
      await api.approve(approval.id, d);
      setApproval(null);
    } catch (e) {
      fail(e);
    }
  };
  if (!state)
    return <div className="p-10">{error || "Starting OmniAgent…"}</div>;
  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-icon">O</span>
          <div>
            OmniAgent<small>PERSONAL ASSISTANT</small>
          </div>
        </div>
        <button className="primary new-chat" disabled={busy} onClick={fresh}>
          ＋ New chat
        </button>
        <button
          className="workspace"
          disabled={busy}
          onClick={() => void pick()}
        >
          <span className="eyebrow">OPEN PROJECT ↗</span>
          <strong title={workspace}>
            {workspace ? workspace.split(/[\\/]/).pop() : "Select a folder"}
          </strong>
          <small>{workspace || "Optional · opens a new chat"}</small>
        </button>
        <div className="flex justify-between items-center mt-7 mb-3">
          <span className="eyebrow">CONVERSATIONS</span>
          {workspace && (
            <button
              className="icon"
              title="Open project folder"
              onClick={() =>
                void api
                  .reveal(id)
                  .then(() => flash("Folder opened"))
                  .catch(fail)
              }
            >
              Open folder ↗
            </button>
          )}
        </div>
        <div className="session-list">
          {state.sessions.map((s) => (
            <div
              key={s.id}
              className={`session ${id === s.id ? "selected" : ""}`}
            >
              <button
                disabled={busy}
                onClick={() => {
                  reset();
                  setId(s.id);
                  setWorkspace(s.workspace);
                  setError("");
                  setErrorDetails("");
                  setMode(null);
                  setNotice("");
                }}
              >
                <span>◌</span> {s.title}
              </button>
              <button
                className="delete"
                title="Delete conversation"
                disabled={busy}
                onClick={() => {
                  if (window.confirm("Delete this local conversation?"))
                    void api
                      .deleteSession(s.id)
                      .then(() => {
                        setState((v) =>
                          v
                            ? {
                                ...v,
                                sessions: v.sessions.filter(
                                  (x) => x.id !== s.id,
                                ),
                              }
                            : v,
                        );
                        if (id === s.id) fresh();
                        flash("Conversation deleted");
                      })
                      .catch(fail);
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <div className="sidebar-bottom">
          <span className="provider-dot" />
          {state.settings.model}
          <button disabled={busy} onClick={() => setSettings(true)}>
            ⚙ Settings
          </button>
        </div>
      </aside>
      <main>
        <header>
          <div>
            <span className="eyebrow">{workspace ? "PROJECT" : "CHAT"}</span>
            <h1>{current?.title || "New chat"}</h1>
          </div>
          <button onClick={() => setPanel((v) => !v)}>
            {panel ? "Hide" : "Show"} inspector
          </button>
        </header>
        <div className="conversation">
          {!current?.messages.length && (
            <div className="welcome">
              <div className="welcome-symbol">✳</div>
              <h2>How can I help?</h2>
              <p>
                {workspace
                  ? "Ask a question or work on your project."
                  : "Ask anything. If you need files, I’ll create a project folder for this chat."}
              </p>
              <div className="suggestions">
                {[
                  "Explain a concept",
                  "Plan my day",
                  "Build a simple website",
                ].map((t) => (
                  <button
                    key={t}
                    onClick={() => {
                      setDraft(t + " ");
                      input.current?.focus();
                    }}
                  >
                    {t} ↗
                  </button>
                ))}
              </div>
              <small>
                {workspace
                  ? "Read-only tools run automatically. You approve changes."
                  : "Projects are saved in Documents / OmniAgent Projects."}
              </small>
            </div>
          )}
          {current?.messages.map((m, i) =>
            m.role === "tool" ? null : (
              <article className={`message ${m.role}`} key={i}>
                <div className="message-label">
                  {m.role === "user" ? "YOU" : "✳ OMNIAGENT"}
                </div>
                {m.content && (
                  <div className="markdown">
                    <Markdown text={m.content} />
                  </div>
                )}
                {m.tool_calls?.map((c) => {
                  const action = current.actions.find((a) => a.id === c.id);
                  return (
                    <details className="tool" key={c.id}>
                      <summary>
                        <span className="text-teal-300">⌘</span>{" "}
                        {c.function.name}
                        <span className="tool-status">
                          {action?.result ? "Completed" : "Pending"}
                        </span>
                      </summary>
                      <div className="tool-body">
                        <p className="eyebrow">ARGUMENTS</p>
                        <pre>{c.function.arguments}</pre>
                        <p className="eyebrow mt-3">RESULT</p>
                        <pre>{action?.result || "Waiting…"}</pre>
                      </div>
                    </details>
                  );
                })}
              </article>
            ),
          )}
          {stream && (
            <article className="message assistant">
              <div className="message-label">
                ✳ OMNIAGENT <span className="pulse">●</span>
              </div>
              <div className="markdown">
                <Markdown text={stream} />
              </div>
            </article>
          )}
          {busy && !stream && (
            <p className="working">
              ●{" "}
              {approval
                ? "Waiting for your approval…"
                : notice || "Agent is working…"}
            </p>
          )}
          <div ref={bottom} />
        </div>
        <footer>
          {feedback && (
            <div className="toast" role="status">
              {feedback}
            </div>
          )}
          <div className="mode-note">
            {modeLabels[mode ?? current?.lastMode ?? state.settings.mode]}
            {(mode ?? current?.lastMode ?? state.settings.mode) === "chat"
              ? " · File and terminal tools unavailable."
              : ""}
          </div>
          {error && (
            <div role="alert" className="error">
              {error}
              <button disabled={busy} onClick={() => setSettings(true)}>
                Settings
              </button>
              <button
                onClick={() => {
                  setError("");
                  setErrorDetails("");
                }}
              >
                ×
              </button>
            </div>
          )}
          {errorDetails && (
            <details className="technical">
              <summary>Technical details (sanitized)</summary>
              <pre>{errorDetails}</pre>
            </details>
          )}
          <div className="composer">
            <textarea
              aria-label="Message OmniAgent"
              rows={3}
              value={draft}
              ref={input}
              disabled={busy}
              placeholder="Message OmniAgent or ask it to build something…"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <div className="flex justify-between items-center">
              <small>
                {state.settings.autoApprove
                  ? "⚠ Auto-approve enabled"
                  : "◇ Changes require approval"}{" "}
                · {state.settings.model}
              </small>
              {busy ? (
                <button
                  className="stop"
                  onClick={() => void api.stop().catch(fail)}
                >
                  ■ Stop
                </button>
              ) : (
                <button
                  className="primary"
                  disabled={!draft.trim()}
                  onClick={() => void send()}
                >
                  Send ↑
                </button>
              )}
            </div>
          </div>
          <p className="composer-hint">
            Enter to send · Shift+Enter for a new line · Esc to stop
          </p>
        </footer>
      </main>
      {panel && (
        <aside className="inspector">
          <div className="tabs">
            <button
              className={tab === "files" ? "active" : ""}
              onClick={() => setTab("files")}
            >
              Files
            </button>
            <button
              className={tab === "actions" ? "active" : ""}
              onClick={() => setTab("actions")}
            >
              Activity
            </button>
            <button
              disabled={!workspace || tab !== "files"}
              onClick={() => {
                setRefresh((n) => n + 1);
                flash("Refreshing files…");
              }}
              title="Refresh file tree"
            >
              ↻
            </button>
          </div>
          <div className="inspector-content">
            {current ? (
              tab === "files" ? (
                !workspace ? (
                  <small>Files appear here when a project starts.</small>
                ) : (
                  <Tree key={`${id}-${refresh}`} sessionId={id} />
                )
              ) : current.actions.length ? (
                current.actions.map((a) => (
                  <details className="activity" key={a.id}>
                    <summary>
                      {a.name}
                      <small>{new Date(a.at).toLocaleTimeString()}</small>
                    </summary>
                    <pre>{a.args}</pre>
                    <pre>{a.result || "Pending"}</pre>
                  </details>
                ))
              ) : (
                <small>No actions yet.</small>
              )
            ) : (
              <small>Files and activity will appear here.</small>
            )}
          </div>
          <div className="inspector-note">
            <span className="provider-dot" /> On your machine
            <br />
            <small>
              File tools stay in the workspace. Approved shell commands have OS
              access.
            </small>
          </div>
        </aside>
      )}
      {settings && (
        <SettingsView
          state={state}
          onClose={() => setSettings(false)}
          onSaved={(next) => {
            setState(next);
            setError("");
            setErrorDetails("");
            setMode(null);
            flash("Settings saved");
          }}
        />
      )}{" "}
      {approval && (
        <div className="overlay">
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label="Approve action"
          >
            <p className="eyebrow text-amber-300">YOUR APPROVAL IS REQUIRED</p>
            <h2>
              {approval.name === "run_command"
                ? "Run this command?"
                : approval.diff ? "Apply this file change?" : "Allow this action?"}
            </h2>
            <pre className="approval-description">{approval.description}</pre>
            {approval.diff && (
              <pre className="diff">
                {approval.diff.split("\n").map((line, i) => (
                  <div
                    key={i}
                    className={
                      line.startsWith("+")
                        ? "added"
                        : line.startsWith("-")
                          ? "removed"
                          : ""
                    }
                  >
                    {line || " "}
                  </div>
                ))}
              </pre>
            )}
            {approval.name === "run_command" && (
              <p className="warning">
                Shell commands are not sandboxed and can access files outside
                the workspace. Review the full command carefully.
              </p>
            )}
            <small>
              “Always allow this session” approves all future {approval.name}{" "}
              calls in this conversation until the app restarts or settings
              change.
            </small>
            <div className="flex flex-wrap justify-end gap-2 mt-5">
              <button onClick={() => void decide("deny")}>Deny</button>
              <button onClick={() => void decide("session")}>
                Always allow this session
              </button>
              <button className="primary" onClick={() => void decide("once")}>
                Allow once
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
