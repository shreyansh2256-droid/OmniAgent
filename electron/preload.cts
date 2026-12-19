import { contextBridge, ipcRenderer } from "electron";
import type { Bridge, AgentEvent } from "../shared/types.js";
async function invoke(channel: string, ...args: unknown[]): Promise<any> {
  // Error.message survives contextBridge; custom Error properties do not.
  // The renderer decodes the main process's sanitized error envelope.
  return ipcRenderer.invoke(channel, ...args);
}
const bridge: Bridge = {
  state: () => invoke("state"),
  saveSettings: (s, k) => invoke("settings", s, k),
  pickWorkspace: () => invoke("workspace"),
  reveal: (id) => invoke("reveal", id),
  createSession: (w) => invoke("create", w),
  deleteSession: (id) => invoke("delete", id),
  send: (id, m) => invoke("send", id, m),
  stop: () => invoke("stop"),
  approve: (id, d) => invoke("approve", id, d),
  models: () => invoke("models"),
  test: () => invoke("test"),
  list: (p, id) => invoke("list", p, id),
  onEvent: (callback) => {
    const listener = (_: unknown, e: AgentEvent) => callback(e);
    ipcRenderer.on("agent-event", listener);
    return () => ipcRenderer.removeListener("agent-event", listener);
  },
};
contextBridge.exposeInMainWorld("omni", bridge);
