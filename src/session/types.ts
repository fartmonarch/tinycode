import type { CoreMessage, SessionId } from "../core/types.js";

export interface SessionHeader {
  readonly type: "session";
  readonly id: SessionId;
  readonly cwd: string;
  readonly createdAt: string;
  readonly model?: string;
  readonly title?: string;
}

export interface SessionMessageEntry {
  readonly type: "message";
  readonly message: CoreMessage;
}

export type SessionLogEntry = SessionHeader | SessionMessageEntry;

export interface SessionSummary {
  readonly id: SessionId;
  readonly cwd: string;
  readonly createdAt: string;
  readonly updatedAt: number;
  readonly model?: string;
  readonly title?: string;
  readonly messageCount: number;
}
