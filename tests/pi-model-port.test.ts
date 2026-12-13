import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PiModelPort } from "../src/adapters/pi/pi-model-port.js";
import { collectRun, createTask } from "../src/core/loop.js";
import { ModelRegistry } from "../src/model/registry.js";
import {
  PermissionGuardedToolPort,
  PermissionManager,
} from "../src/permissions/manager.js";
import {
  createBuiltinToolsRegistry,
  RegistryToolPort,
} from "../src/tools/index.js";

describe("Step 3a: Pi SDK 真实适配器 (PiModelPort + fauxProvider) 集成测试", () => {
  let workspace: string;

  beforeEach(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), "tinycode-pi-"));
    fs.writeFileSync(
      path.join(workspace, "calc.ts"),
      "export const sum = (a: number, b: number) => a - b;\n",
    );
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  it("1. 通过 PiModelPort + fauxProvider 驱动真实 read/edit 工具修复代码并流式输出", async () => {
    const modelRegistry = new ModelRegistry();
    const mockModel = modelRegistry.enableMock();
    const mockHandle = modelRegistry.mockHandle;
    expect(mockHandle).toBeDefined();

    // 编写 Pi fauxProvider 剧本：第1轮 read -> 第2轮 edit -> 第3轮 总结回复
    mockHandle?.setResponses([
      fauxAssistantMessage([fauxToolCall("read", { path: "calc.ts" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage(
        [
          fauxToolCall("edit", {
            path: "calc.ts",
            oldText: "return a - b;", // 故意先验证，不对：源文件是 => a - b
            newText: "=> a + b;",
          }),
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("已发现并尝试处理 calc.ts。"),
    ]);

    // 修正第2轮参数使其精确匹配 "=> a - b;"
    mockHandle?.setResponses([
      fauxAssistantMessage([fauxToolCall("read", { path: "calc.ts" })], {
        stopReason: "toolUse",
      }),
      (context) => {
        // 验证 Pi Context 中确实收到了 toolResult 观察结果
        const hasToolResult = context.messages.some(
          (m) => m.role === "toolResult",
        );
        expect(hasToolResult).toBe(true);
        return fauxAssistantMessage(
          [
            fauxToolCall("edit", {
              path: "calc.ts",
              oldText: "=> a - b;",
              newText: "=> a + b;",
            }),
          ],
          { stopReason: "toolUse" },
        );
      },
      fauxAssistantMessage("已成功把减号修复为加号！"),
    ]);

    const toolRegistry = createBuiltinToolsRegistry(workspace);
    const permissions = new PermissionManager({
      projectRoot: workspace,
      mode: "auto",
    });
    const tools = new PermissionGuardedToolPort(
      new RegistryToolPort(toolRegistry),
      permissions,
    );

    const streamedChunks: string[] = [];
    const piModel = new PiModelPort({
      registry: modelRegistry,
      model: mockModel,
      systemPrompt: "你是一个编码助手",
      tools: toolRegistry,
      onTextDelta: (delta) => streamedChunks.push(delta),
    });

    const result = await collectRun({
      task: createTask("修复 calc.ts 里的加法 Bug"),
      model: piModel,
      tools,
    });

    expect(result.terminalEvent.type).toBe("run_completed");
    if (result.terminalEvent.type === "run_completed") {
      expect(result.terminalEvent.result).toBe("已成功把减号修复为加号！");
    }

    // 验证硬盘上的文件真的被改过来了
    expect(fs.readFileSync(path.join(workspace, "calc.ts"), "utf8")).toContain(
      "=> a + b;",
    );
    // 验证流式 text_delta 确实收到了内容
    expect(streamedChunks.join("")).toContain("已成功把减号修复为加号");
  });

  it("2. 真实适配器必须响应 AbortSignal 取消请求", async () => {
    const modelRegistry = new ModelRegistry();
    const mockModel = modelRegistry.enableMock();
    const piModel = new PiModelPort({
      registry: modelRegistry,
      model: mockModel,
    });

    const controller = new AbortController();
    controller.abort();

    const res = await collectRun({
      task: createTask("被提前取消的任务"),
      model: piModel,
      tools: new RegistryToolPort(createBuiltinToolsRegistry(workspace)),
      signal: controller.signal,
    });

    expect(res.terminalEvent.type).toBe("run_cancelled");
  });
});
