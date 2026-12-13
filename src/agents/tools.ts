import { z } from "zod";
import { defineBuiltinTool, type RegisteredTool } from "../tools/registry.js";
import type { SubAgentManager } from "./manager.js";
import { toSubAgentId } from "./types.js";

const SpawnAgentSchema = z.object({
  prompt: z.string().min(1, "子代理调研任务描述不能为空"),
  label: z.string().optional(),
});

const WaitAgentSchema = z.object({
  id: z.string().min(1, "子代理 ID 不能为空"),
});

const CloseAgentSchema = z.object({
  id: z.string().min(1, "子代理 ID 不能为空"),
});

const ListAgentsSchema = z.object({});

/**
 * 生成主代理可用的 4 个只读子代理协调工具。
 * 注意：这些工具只注册到主代理工具箱，绝不注册给子代理自身。
 */
export function createSubAgentTools(
  manager: SubAgentManager,
): readonly RegisteredTool[] {
  const spawnTool = defineBuiltinTool({
    name: "spawn_agent",
    label: "派生只读子代理",
    description:
      "派发一个只读调研子代理去后台查找或阅读代码（最多同时 3 个，只能读不能改）",
    readOnly: true,
    schema: SpawnAgentSchema,
    async execute(params) {
      const snapshot = manager.spawn({
        prompt: params.prompt,
        ...(params.label !== undefined ? { label: params.label } : {}),
      });
      return {
        output: `已启动只读子代理 ${snapshot.id} (${snapshot.label})，请用 wait_agent 等待其调研报告。`,
        details: { id: snapshot.id, label: snapshot.label, status: snapshot.status },
      };
    },
  });

  const waitTool = defineBuiltinTool({
    name: "wait_agent",
    label: "等待子代理报告",
    description: "等待指定只读子代理完成调研并获取结构化报告与耗时 Trace",
    readOnly: true,
    schema: WaitAgentSchema,
    async execute(params, signal) {
      const res = await manager.wait(toSubAgentId(params.id), signal);
      return {
        output: [
          `子代理 ${res.id} 状态: ${res.status}`,
          `Trace: 轮次=${res.trace.iterations}, 工具调用=${res.trace.toolCalls}, 耗时=${res.trace.durationMs}ms`,
          `报告内容:\n${res.summary}`,
        ].join("\n"),
        details: {
          id: res.id,
          status: res.status,
          trace: res.trace,
          ...(res.errorCode !== undefined ? { errorCode: res.errorCode } : {}),
        },
      };
    },
  });

  const listTool = defineBuiltinTool({
    name: "list_agents",
    label: "列出子代理",
    description: "查看所有只读子代理的当前状态与摘要",
    readOnly: true,
    schema: ListAgentsSchema,
    async execute() {
      const all = manager.list();
      if (all.length === 0) {
        return { output: "当前没有派生任何子代理。" };
      }
      const lines = all.map(
        (item) => `- ${item.id} [${item.status}] ${item.label}`,
      );
      return {
        output: lines.join("\n"),
        details: { count: all.length, active: manager.activeCount() },
      };
    },
  });

  const closeTool = defineBuiltinTool({
    name: "close_agent",
    label: "关闭子代理",
    description: "中止并关闭指定运行中的子代理",
    readOnly: true,
    schema: CloseAgentSchema,
    async execute(params) {
      const closed = manager.close(toSubAgentId(params.id));
      if (!closed) {
        throw new Error(`未找到子代理: ${params.id}`);
      }
      return {
        output: `已关闭子代理 ${params.id}`,
        details: { id: params.id },
      };
    },
  });

  return [spawnTool, waitTool, listTool, closeTool];
}
