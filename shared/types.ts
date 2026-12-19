export interface Settings {
  baseURL: string;
  model: string;
  temperature: number;
  maxTokens: number;
  maxIterations: number;
  systemPrompt: string;
  autoApprove: boolean;
  allowDestructive: boolean;
  mode: ExecutionMode;
  provider: ProviderId;
  requestTimeout: number;
  tokenParameter: "auto" | "max_tokens" | "max_completion_tokens";
}
export type ActiveMode = "native-stream" | "native" | "structured" | "chat";
export type ExecutionMode = "auto" | ActiveMode;
export type ProviderId =
  | "custom"
  | "omniroute"
  | "openrouter"
  | "openai"
  | "deepseek"
  | "gemini"
  | "groq"
  | "ollama"
  | "agentrouter";
export interface ModelInfo {
  id: string;
  name?: string;
  provider?: string;
  toolsAdvertised?: boolean;
}
export interface ErrorInfo {
  code: string;
  message: string;
  details?: string;
  status?: number;
  retryAfter?: string;
}
export type CheckStatus = "pass" | "fail" | "unknown";
export interface CapabilityCheck {
  status: CheckStatus;
  summary: string;
  error?: ErrorInfo;
}
export interface CapabilityReport {
  baseURL: string;
  model: string;
  checkedAt: string;
  checks: Record<
    | "authentication"
    | "model"
    | "text"
    | "stream"
    | "native"
    | "nativeStream"
    | "structured"
    | "quota",
    CapabilityCheck
  >;
  recommended: ActiveMode | null;
}
export const modeLabels: Record<ExecutionMode, string> = {
  auto: "Automatic (tested capabilities)",
  "native-stream": "A · Native streaming tools",
  native: "B · Native non-streaming tools",
  structured: "C · Validated JSON tools",
  chat: "D · Chat only — no file or terminal tools",
};
export const defaults: Settings = {
  baseURL: "https://api.openai.com/v1",
  model: "gpt-4.1",
  temperature: 0.2,
  maxTokens: 4096,
  maxIterations: 30,
  systemPrompt: "",
  autoApprove: false,
  allowDestructive: false,
  mode: "auto",
  provider: "custom",
  requestTimeout: 120,
  tokenParameter: "auto",
};
export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  extra_content?: Record<string, unknown>;
}
export interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  reasoning_content?: string;
  extra_content?: Record<string, unknown>;
}
export interface Action {
  id: string;
  name: string;
  args: string;
  result?: string;
  at: string;
}
export interface Session {
  id: string;
  title: string;
  workspace: string;
  messages: Message[];
  actions: Action[];
  updatedAt: string;
  lastMode?: ActiveMode;
}
export interface Approval {
  id: string;
  name: string;
  description: string;
  diff?: string;
}
export type Decision = "once" | "session" | "deny";
export type AgentEvent =
  | { type: "delta"; text: string }
  | { type: "session"; session: Session }
  | { type: "approval"; approval: Approval }
  | { type: "done" }
  | { type: "notice"; message: string }
  | { type: "mode"; mode: ActiveMode }
  | { type: "error"; message: string; details?: string; code?: string };
export interface State {
  settings: Settings;
  hasKey: boolean;
  sessions: Session[];
  capabilities?: CapabilityReport[];
}
export interface FileEntry {
  name: string;
  path: string;
  directory: boolean;
}
export interface Bridge {
  state(): Promise<State>;
  saveSettings(settings: Settings, key?: string): Promise<State>;
  pickWorkspace(): Promise<string | null>;
  reveal(id: string): Promise<void>;
  createSession(workspace: string): Promise<Session>;
  deleteSession(id: string): Promise<void>;
  send(id: string, message: string): Promise<void>;
  stop(): Promise<void>;
  approve(id: string, decision: Decision): Promise<void>;
  models(): Promise<ModelInfo[]>;
  test(): Promise<CapabilityReport>;
  list(path: string, sessionId: string): Promise<FileEntry[]>;
  onEvent(callback: (event: AgentEvent) => void): () => void;
}
