import type { ProviderId } from "./types.js";
export const providers: {
  id: ProviderId;
  name: string;
  baseURL: string;
  note: string;
}[] = [
  {
    id: "custom",
    name: "Custom OpenAI-compatible",
    baseURL: "",
    note: "Use the exact API root and model ID supplied by your provider.",
  },
  {
    id: "omniroute",
    name: "OmniRoute (local gateway)",
    baseURL: "http://localhost:20128/v1",
    note: "Use the model ID from this gateway, including its provider prefix. Capabilities depend on the entire route.",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    baseURL: "https://openrouter.ai/api/v1",
    note: "Model support and pricing vary. No free-price claim is inferred from the name.",
  },
  {
    id: "openai",
    name: "OpenAI",
    baseURL: "https://api.openai.com/v1",
    note: "Uses max_completion_tokens and omits temperature for recognized reasoning models.",
  },
  {
    id: "deepseek",
    name: "DeepSeek direct",
    baseURL: "https://api.deepseek.com/v1",
    note: "Uses the documented Chat Completions endpoint with thinking disabled for predictable tool round trips.",
  },
  {
    id: "gemini",
    name: "Google Gemini (OpenAI compatibility)",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    note: "Uses Google’s documented compatibility endpoint; retains tool thought-signature metadata.",
  },
  {
    id: "groq",
    name: "Groq",
    baseURL: "https://api.groq.com/openai/v1",
    note: "Choose an exact model from your account. Free-tier quotas are account/model-specific.",
  },
  {
    id: "ollama",
    name: "Ollama (local)",
    baseURL: "http://localhost:11434/v1",
    note: "No API key required for a local Ollama server. Download a tool-capable model separately.",
  },
  {
    id: "agentrouter",
    name: "AgentRouter (OpenAI compatibility)",
    baseURL: "https://agentrouter.org/v1",
    note: "Gateway route support must be tested; the model name alone does not establish tool compatibility.",
  },
];
