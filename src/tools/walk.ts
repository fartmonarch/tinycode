import fs from "node:fs";
import path from "node:path";
import { displayPath } from "./paths.js";

const DEFAULT_IGNORED_DIRS = new Set<string>([
  "node_modules",
  ".git",
  "dist",
  ".next",
  ".turbo",
]);

export interface WalkOptions {
  readonly projectRoot: string;
  readonly startDir: string;
  readonly maxEntries?: number;
  readonly signal?: AbortSignal;
}

/**
 * 递归遍历工作区内的普通文件，自动跳过 node_modules / .git 等噪声目录，
 * 且不跟随指向工作区外的软链接目录。
 */
export function walkWorkspaceFiles(options: WalkOptions): string[] {
  const maxEntries = options.maxEntries ?? 2000;
  const results: string[] = [];
  const stack: string[] = [options.startDir];

  while (stack.length > 0 && results.length < maxEntries) {
    options.signal?.throwIfAborted();
    const currentDir = stack.pop();
    if (!currentDir) {
      continue;
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }

    // 逆序入栈以保持正序遍历
    const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const entry = sorted[i];
      if (!entry) {
        continue;
      }
      if (entry.isDirectory()) {
        if (DEFAULT_IGNORED_DIRS.has(entry.name)) {
          continue;
        }
        stack.push(path.join(currentDir, entry.name));
      } else if (entry.isFile()) {
        const fullPath = path.join(currentDir, entry.name);
        results.push(displayPath(options.projectRoot, fullPath));
        if (results.length >= maxEntries) {
          break;
        }
      }
    }
  }

  return results.sort();
}

/**
 * 将常见 glob 模式（如 "**\/*.ts", "src/*.md"）转换为安全的正则表达式。
 */
export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.trim().split(path.sep).join("/");
  let regexStr = "^";
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          regexStr += "(?:.*/)?";
          i += 3;
          continue;
        }
        regexStr += ".*";
        i += 2;
        continue;
      }
      regexStr += "[^/]*";
      i += 1;
      continue;
    }

    if (ch === "?") {
      regexStr += "[^/]";
      i += 1;
      continue;
    }

    if (ch !== undefined && ".+^${}()|[]\\".includes(ch)) {
      regexStr += `\\${ch}`;
    } else if (ch !== undefined) {
      regexStr += ch;
    }
    i += 1;
  }

  regexStr += "$";
  return new RegExp(regexStr);
}
