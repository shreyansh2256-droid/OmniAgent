import fs from "node:fs/promises";
import path from "node:path";
import { safeStorage } from "electron";
import {
  defaults,
  type Session,
  type Settings,
  type CapabilityReport,
} from "../shared/types.js";
export class Store {
  settings: Settings = { ...defaults };
  sessions: Session[] = [];
  capabilities: CapabilityReport[] = [];
  private encrypted = "";
  private queue = Promise.resolve();
  constructor(private dir: string) {}
  async load() {
    await fs.mkdir(this.dir, { recursive: true });
    try {
      const data = JSON.parse(
        await fs.readFile(path.join(this.dir, "state.json"), "utf8"),
      );
      this.settings = { ...defaults, ...data.settings };
      this.sessions = data.sessions ?? [];
      this.encrypted = data.encryptedKey ?? "";
      this.capabilities = data.capabilities ?? [];
    } catch (e: any) {
      if (e.code !== "ENOENT")
        throw new Error(
          "Local state could not be loaded. Back up and repair state.json in the application data directory.",
        );
    }
  }
  get hasKey() {
    return !!this.encrypted;
  }
  key() {
    if (!this.encrypted) return "";
    if (!safeStorage.isEncryptionAvailable())
      throw new Error("OS credential encryption is unavailable.");
    return safeStorage.decryptString(Buffer.from(this.encrypted, "base64"));
  }
  setKey(key: string) {
    if (!key) {
      this.encrypted = "";
      return;
    }
    if (
      !safeStorage.isEncryptionAvailable() ||
      (process.platform === "linux" &&
        safeStorage.getSelectedStorageBackend() === "basic_text")
    )
      throw new Error(
        "A working OS keychain is required. Enable Secret Service or KWallet before storing a key.",
      );
    this.encrypted = safeStorage.encryptString(key).toString("base64");
  }
  snapshot() {
    return {
      settings: this.settings,
      sessions: this.sessions,
      hasKey: this.hasKey,
      capabilities: this.capabilities,
    };
  }
  save() {
    const data = JSON.stringify({
      settings: this.settings,
      sessions: this.sessions,
      encryptedKey: this.encrypted,
      capabilities: this.capabilities,
    });
    const task = this.queue
      .catch(() => {})
      .then(async () => {
        const dest = path.join(this.dir, "state.json"),
          temp = dest + ".tmp";
        await fs.writeFile(temp, data, { mode: 0o600 });
        await fs.rename(temp, dest);
      });
    this.queue = task;
    return task;
  }
}
