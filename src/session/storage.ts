import fs from "node:fs";
import path from "node:path";
import { toSessionId, type CoreMessage, type SessionId } from "../core/types.js";
import type {
  SessionHeader,
  SessionLogEntry,
  SessionSummary,
} from "./types.js";

export function getSessionsDir(dataHome: string): string {
  return path.join(dataHome, "sessions");
}

export function getSessionFilePath(dataHome: string, id: SessionId): string {
  return path.join(getSessionsDir(dataHome), `${id}.jsonl`);
}

export function createSessionFile(
  dataHome: string,
  header: SessionHeader,
): string {
  const dir = getSessionsDir(dataHome);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = getSessionFilePath(dataHome, header.id);
  fs.writeFileSync(filePath, `${JSON.stringify(header)}\n`, "utf8");
  return filePath;
}

export function appendSessionMessage(
  dataHome: string,
  id: SessionId,
  message: CoreMessage,
): void {
  const filePath = getSessionFilePath(dataHome, id);
  const entry: SessionMessageEntryLike = {
    type: "message",
    message,
  };
  fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, "utf8");
}

interface SessionMessageEntryLike {
  readonly type: "message";
  readonly message: CoreMessage;
}

/**
 * 仅当会话首次收到用户提问时，更新第一行表头的 title（只替换首行，绝不破坏后续追加行）。
 */
export function updateSessionTitle(
  dataHome: string,
  id: SessionId,
  title: string,
): void {
  const filePath = getSessionFilePath(dataHome, id);
  if (!fs.existsSync(filePath)) {
    return;
  }
  const content = fs.readFileSync(filePath, "utf8");
  const lines = content.split("\n");
  const firstLine = lines[0];
  if (!firstLine) {
    return;
  }

  try {
    const parsed = JSON.parse(firstLine) as SessionLogEntry;
    if (parsed.type !== "session") {
      return;
    }
    const updatedHeader: SessionHeader = { ...parsed, title };
    lines[0] = JSON.stringify(updatedHeader);
    fs.writeFileSync(filePath, lines.join("\n"), "utf8");
  } catch {
    // 表头损坏时保持静默，不破坏现有文件
  }
}

export interface LoadedSessionData {
  readonly header: SessionHeader;
  readonly messages: readonly CoreMessage[];
  readonly skippedCorruptLines: number;
}

/**
 * 读取并解析 .jsonl 会话文件。
 * 若最后一行因程序崩溃/断电而写了一半（JSON 不完整），安全跳过该坏行，保证历史记录不丢！
 */
export function readSessionFile(
  dataHome: string,
  id: SessionId,
): LoadedSessionData | undefined {
  const filePath = getSessionFilePath(dataHome, id);
  if (!fs.existsSync(filePath)) {
    return undefined;
  }

  const raw = fs.readFileSync(filePath, "utf8");
  const rawLines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (rawLines.length === 0) {
    return undefined;
  }

  let header: SessionHeader | undefined;
  const messages: CoreMessage[] = [];
  let skippedCorruptLines = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (!line) {
      continue;
    }
    try {
      const parsed = JSON.parse(line) as SessionLogEntry;
      if (parsed.type === "session" && i === 0) {
        header = parsed;
      } else if (parsed.type === "message") {
        messages.push(parsed.message);
      }
    } catch {
      // 断电导致的损毁尾行（或中间坏行）安全跳过
      skippedCorruptLines += 1;
    }
  }

  if (!header) {
    return undefined;
  }

  return { header, messages, skippedCorruptLines };
}

export function listSessionSummaries(
  dataHome: string,
  cwdFilter?: string,
): SessionSummary[] {
  const dir = getSessionsDir(dataHome);
  if (!fs.existsSync(dir)) {
    return [];
  }

  const normalizedFilter = cwdFilter ? path.resolve(cwdFilter) : undefined;
  const files = fs.readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
  const summaries: SessionSummary[] = [];

  for (const file of files) {
    const id = toSessionId(file.slice(0, -".jsonl".length));
    const loaded = readSessionFile(dataHome, id);
    if (!loaded) {
      continue;
    }
    if (
      normalizedFilter !== undefined &&
      path.resolve(loaded.header.cwd) !== normalizedFilter
    ) {
      continue;
    }
    const stat = fs.statSync(path.join(dir, file));
    summaries.push({
      id: loaded.header.id,
      cwd: loaded.header.cwd,
      createdAt: loaded.header.createdAt,
      updatedAt: stat.mtimeMs,
      ...(loaded.header.model !== undefined
        ? { model: loaded.header.model }
        : {}),
      ...(loaded.header.title !== undefined
        ? { title: loaded.header.title }
        : {}),
      messageCount: loaded.messages.length,
    });
  }

  return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
}
