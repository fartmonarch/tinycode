import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PathOutsideProjectError,
  resolveWorkspacePath,
} from "../src/tools/paths.js";

describe("Step 2a: 工作区路径守卫测试", () => {
  let tmpDir: string;
  let projectRoot: string;
  let outsideDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-guard-"));
    projectRoot = path.join(tmpDir, "workspace");
    outsideDir = path.join(tmpDir, "outside");
    fs.mkdirSync(projectRoot, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(projectRoot, "hello.txt"), "hi");
    fs.writeFileSync(path.join(outsideDir, "secret.txt"), "top-secret");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("应该放行项目内的正常相对路径与新文件路径", () => {
    const resolvedExisting = resolveWorkspacePath(projectRoot, "hello.txt");
    expect(resolvedExisting).toBe(path.resolve(projectRoot, "hello.txt"));

    const resolvedNew = resolveWorkspacePath(projectRoot, "src/new-file.ts");
    expect(resolvedNew).toBe(path.resolve(projectRoot, "src/new-file.ts"));
  });

  it("应该拦截 ../ 越界路径与工作区外的绝对路径", () => {
    expect(() =>
      resolveWorkspacePath(projectRoot, "../outside/secret.txt"),
    ).toThrow(PathOutsideProjectError);

    expect(() =>
      resolveWorkspacePath(projectRoot, path.join(outsideDir, "secret.txt")),
    ).toThrow(PathOutsideProjectError);
  });

  it("应该识破指向项目外文件的软链接逃逸（若系统允许创建软链接）", () => {
    const linkPath = path.join(projectRoot, "sneaky-link.txt");
    const targetOutside = path.join(outsideDir, "secret.txt");

    try {
      fs.symlinkSync(targetOutside, linkPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // Windows 非管理员且未开开发者模式时可能报 EPERM，此处安全跳过
      if (code === "EPERM" || code === "EACCES") {
        return;
      }
      throw err;
    }

    expect(() => resolveWorkspacePath(projectRoot, "sneaky-link.txt")).toThrow(
      PathOutsideProjectError,
    );
  });
});
