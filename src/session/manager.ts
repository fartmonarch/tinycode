import { randomUUID } from "node:crypto";
import path from "node:path";
import { toSessionId, type CoreMessage, type SessionId } from "../core/types.js";
import {
  appendSessionMessage,
  createSessionFile,
  listSessionSummaries,
  readSessionFile,
  updateSessionTitle,
} from "./storage.js";
import type { SessionHeader, SessionSummary } from "./types.js";

export interface SessionManagerOptions {
  readonly dataHome: string;
  readonly cwd: string;
  readonly model?: string;
}

export interface AttachedSession {
  readonly id: SessionId;
  readonly header: SessionHeader;
  readonly messages: readonly CoreMessage[];
  readonly isResumed: boolean;
  readonly skippedCorruptLines: number;
}

function summarizeTitle(prompt: string): string {
  const singleLine = prompt.trim().replace(/\s+/g, " ");
  return singleLine.length > 60 ? `${singleLine.slice(0, 57)}...` : singleLine;
}

/**
 * 会话管理器：负责创建新会话、按当前目录 --continue 续聊、按 ID 恢复以及实时追加消息。
 */
export class SessionManager {
  private readonly dataHome: string;
  private readonly cwd: string;
  private readonly model?: string;
  private activeId?: SessionId;
  private hasTitle = false;

  public constructor(options: SessionManagerOptions) {
    this.dataHome = options.dataHome;
    this.cwd = path.resolve(options.cwd);
    this.model = options.model;
  }

  public get currentSessionId(): SessionId | undefined {
    return this.activeId;
  }

  public startNew(): AttachedSession {
    const id = toSessionId(randomUUID());
    const header: SessionHeader = {
      type: "session",
      id,
      cwd: this.cwd,
      createdAt: new Date().toISOString(),
      ...(this.model !== undefined ? { model: this.model } : {}),
    };
    createSessionFile(this.dataHome, header);
    this.activeId = id;
    this.hasTitle = false;
    return {
      id,
      header,
      messages: [],
      isResumed: false,
      skippedCorruptLines: 0,
    };
  }

  public attachById(id: SessionId): AttachedSession | undefined {
    const loaded = readSessionFile(this.dataHome, id);
    if (!loaded) {
      return undefined;
    }
    this.activeId = id;
    this.hasTitle = Boolean(loaded.header.title);
    return {
      id,
      header: loaded.header,
      messages: loaded.messages,
      isResumed: true,
      skippedCorruptLines: loaded.skippedCorruptLines,
    };
  }

  /**
   * 仅恢复当前项目目录 (cwd) 下最近一次会话；绝不串到其他项目目录。
   * 如果当前目录还没有历史会话，则自动新建一个。
   */
  public continueLatestForCwd(): AttachedSession {
    const candidates = listSessionSummaries(this.dataHome, this.cwd);
    const newest = candidates[0];
    if (newest) {
      const resumed = this.attachById(newest.id);
      if (resumed) {
        return resumed;
      }
    }
    return this.startNew();
  }

  public recordMessage(message: CoreMessage): void {
    if (!this.activeId) {
      this.startNew();
    }
    const id = this.activeId;
    if (!id) {
      return;
    }
    if (!this.hasTitle && message.role === "user") {
      updateSessionTitle(this.dataHome, id, summarizeTitle(message.content));
      this.hasTitle = true;
    }
    appendSessionMessage(this.dataHome, id, message);
  }

  public listForCurrentProject(): readonly SessionSummary[] {
    return listSessionSummaries(this.dataHome, this.cwd);
  }
}
