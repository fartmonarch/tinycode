import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ScriptedFakeModel } from "../src/adapters/fake/fake-ports.js";
import {
  createReadOnlySubAgentRegistry,
  SubAgentManager,
} from "../src/agents/manager.js";
import { createSubAgentTools } from "../src/agents/tools.js";
import { toToolCallId } from "../src/core/types.js";
import { RegistryToolPort, ToolRegistry } from "../src/tools/registry.js";

describe("Step 4: 只读子代理监督制度测试", () => {
  let workspace: string;

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-subagent-"));
    fs.writeFileSync(path.join(workspace, "secret.ts"), "export const v = 42;\n");
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  it("1. 隔离防线：子代理工具箱只有 4 个只读工具，严禁写入与递归派生", () => {
    const subRegistry = createReadOnlySubAgentRegistry(workspace);
    expect(subRegistry.names()).toEqual(["read", "ls", "find", "grep"]);
    expect(subRegistry.has("write")).toBe(false);
    expect(subRegistry.has("edit")).toBe(false);
    expect(subRegistry.has("bash")).toBe(false);
    expect(subRegistry.has("spawn_agent")).toBe(false);
  });

  it("2. 监督闭环：通过主工具 spawn_agent / wait_agent 获取调研报告与 Trace", async () => {
    const manager = new SubAgentManager({
      projectRoot: workspace,
      createModel: () =>
        new ScriptedFakeModel([
          {
            kind: "call_tool",
            toolCallId: toToolCallId("sub-read-1"),
            intent: { name: "read", arguments: { path: "secret.ts" } },
          },
          (state) => ({
            kind: "respond",
            content: `调研完成：${state.observations[0]?.output ?? ""}`,
          }),
        ]),
    });

    const mainRegistry = new ToolRegistry();
    for (const tool of createSubAgentTools(manager)) {
      mainRegistry.register(tool);
    }
    const mainPort = new RegistryToolPort(mainRegistry);
    const signal = new AbortController().signal;

    const spawnRes = await mainPort.execute(
      {
        name: "spawn_agent",
        arguments: { prompt: "查一下 secret.ts 的内容", label: "查secret" },
      },
      signal,
    );
    expect(spawnRes.status).toBe("success");
    const agentId = String(spawnRes.details?.id);

    const waitRes = await mainPort.execute(
      { name: "wait_agent", arguments: { id: agentId } },
      signal,
    );
    expect(waitRes.status).toBe("success");
    expect(waitRes.output).toContain("状态: completed");
    expect(waitRes.output).toContain("轮次=1, 工具调用=1");
    expect(waitRes.output).toContain("export const v = 42;");
  });

  it("3. 并发上限 3 与独立预算熔断：第 4 个并发拒绝，单子代理超步数不影响其他子代理", async () => {
    const manager = new SubAgentManager({
      projectRoot: workspace,
      defaultBudget: { maxIterations: 2 },
      createModel: () =>
        new ScriptedFakeModel([
          // 一个故意永远只调 ls 不结束的死循环子代理剧本
          {
            kind: "call_tool",
            toolCallId: toToolCallId("s-1"),
            intent: { name: "ls", arguments: {} },
          },
          {
            kind: "call_tool",
            toolCallId: toToolCallId("s-2"),
            intent: { name: "ls", arguments: {} },
          },
          {
            kind: "call_tool",
            toolCallId: toToolCallId("s-3"),
            intent: { name: "ls", arguments: {} },
          },
        ]),
    });

    const s1 = manager.spawn({ prompt: "任务1" });
    const s2 = manager.spawn({ prompt: "任务2" });
    const s3 = manager.spawn({ prompt: "任务3" });

    // 第 4 个同时启动必须被并发上限拦截
    expect(() => manager.spawn({ prompt: "任务4" })).toThrow(
      "并发上限 (3)",
    );

    // 验证 s1 会触发独立预算上限 failed，且 s2 / s3 照常收尾不卡死
    const r1 = await manager.wait(s1.id);
    expect(r1.status).toBe("failed");
    expect(r1.errorCode).toBe("budget_iterations");

    const r2 = await manager.wait(s2.id);
    const r3 = await manager.wait(s3.id);
    expect(r2.status).toBe("failed");
    expect(r3.status).toBe("failed");
    expect(manager.activeCount()).toBe(0);
  });
});
