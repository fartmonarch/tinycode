import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createBuiltinToolsRegistry,
  RegistryToolPort,
} from "../src/tools/index.js";

describe("Step 2b: 变更与命令执行工具 (write / edit / bash)", () => {
  let workspace: string;
  let toolPort: RegistryToolPort;

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-write-"));
    const registry = createBuiltinToolsRegistry(workspace);
    toolPort = new RegistryToolPort(registry);
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  it("createBuiltinToolsRegistry 应该完整注册全部 7 个内置工具", () => {
    const registry = createBuiltinToolsRegistry(workspace);
    expect(registry.names()).toEqual([
      "read",
      "write",
      "edit",
      "bash",
      "grep",
      "find",
      "ls",
    ]);
  });

  it("write 工具应该能自动创建嵌套目录并写入文件", async () => {
    const signal = new AbortController().signal;
    const res = await toolPort.execute(
      {
        name: "write",
        arguments: {
          path: "nested/dir/hello.ts",
          content: "export const x = 1;\n",
        },
      },
      signal,
    );

    expect(res.status).toBe("success");
    expect(res.output).toContain("已新建文件");
    const saved = fs.readFileSync(
      path.join(workspace, "nested/dir/hello.ts"),
      "utf8",
    );
    expect(saved).toBe("export const x = 1;\n");
  });

  it("edit 工具应该精确替换文本并返回 Diff，匹配 0 次或多次时清晰报错", async () => {
    const signal = new AbortController().signal;
    fs.writeFileSync(
      path.join(workspace, "math.ts"),
      "export function add(a: number, b: number) {\n  return a - b;\n}\n",
    );

    // 匹配 0 次时应当报错
    const missRes = await toolPort.execute(
      {
        name: "edit",
        arguments: {
          path: "math.ts",
          oldText: "return a * b;",
          newText: "return a + b;",
        },
      },
      signal,
    );
    expect(missRes.status).toBe("error");
    expect(missRes.output).toContain("未在 math.ts 中找到匹配");

    // 精确匹配 1 次时成功替换并返回 unifiedDiff
    const okRes = await toolPort.execute(
      {
        name: "edit",
        arguments: {
          path: "math.ts",
          oldText: "return a - b;",
          newText: "return a + b;",
        },
      },
      signal,
    );
    expect(okRes.status).toBe("success");
    expect(okRes.output).toContain("-  return a - b;");
    expect(okRes.output).toContain("+  return a + b;");
  });

  it("bash 工具应该返回标准输出，并在非 0 退出码时保留输出而不崩溃", async () => {
    const signal = new AbortController().signal;
    const okRes = await toolPort.execute(
      {
        name: "bash",
        arguments: { command: 'node -e "console.log(123)"' },
      },
      signal,
    );
    expect(okRes.status).toBe("success");
    expect(okRes.output).toContain("exit 0");
    expect(okRes.output).toContain("123");

    // 非 0 退出码对模型非常重要（比如测试失败输出），不应变成异常吞掉输出
    const failRes = await toolPort.execute(
      {
        name: "bash",
        arguments: {
          command: 'node -e "console.error(\'bad\'); process.exit(2)"',
        },
      },
      signal,
    );
    expect(failRes.status).toBe("success");
    expect(failRes.output).toContain("exit 2");
    expect(failRes.output).toContain("bad");
  });
});
