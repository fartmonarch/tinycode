import { randomUUID } from "node:crypto";
import type { Api, Model } from "@earendil-works/pi-ai";
import { PiModelPort } from "./adapters/pi/pi-model-port.js";
import { buildSystemPrompt } from "./agent/prompt.js";
import { SubAgentManager } from "./agents/manager.js";
import { createSubAgentTools } from "./agents/tools.js";
import { loadConfig, resolveDataHome } from "./config/loader.js";
import type { TinyCodeConfig } from "./config/schema.js";
import { ContextManager } from "./context/manager.js";
import { TruncatingToolPort } from "./context/tool-results.js";
import { createTask, runAgentLoop } from "./core/loop.js";
import {
  toRunId,
  toSessionId,
  type AgentEvent,
  type CoreMessage,
  type ModelPort,
  type RunBudget,
  type SessionId,
  type TerminalAgentEvent,
} from "./core/types.js";
import { ModelRegistry, type ModelRef } from "./model/registry.js";
import {
  PermissionGuardedToolPort,
  PermissionManager,
  type PermissionMode,
  type PermissionPromptCallback,
} from "./permissions/manager.js";
import { SessionManager, type AttachedSession } from "./session/manager.js";
import { discoverSkills } from "./skills/loader.js";
import { createLoadSkillTool, SkillRegistry } from "./skills/registry.js";
import {
  createBuiltinToolsRegistry,
  RegistryToolPort,
  type ToolRegistry,
} from "./tools/index.js";

export type SessionAttachMode =
  | { readonly mode: "new" }
  | { readonly mode: "continue" }
  | { readonly mode: "resume"; readonly sessionId: SessionId };

export interface BootstrapOptions {
  readonly projectRoot: string;
  readonly dataHome?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly modelRef?: ModelRef;
  readonly permissionMode?: PermissionMode;
  readonly onPermissionPrompt?: PermissionPromptCallback;
  readonly sessionMode?: SessionAttachMode;
  readonly onTextDelta?: (delta: string) => void;
  readonly budget?: Partial<RunBudget>;
  /** 仅用于测试注入自定义 ModelPort；默认使用 PiModelPort */
  readonly overrideModelPort?: ModelPort;
}

export interface TurnResult {
  readonly events: readonly AgentEvent[];
  readonly terminalEvent: TerminalAgentEvent;
  readonly compacted: boolean;
  readonly savedTokens: number;
}

export interface TinyCodeHarness {
  readonly projectRoot: string;
  readonly dataHome: string;
  readonly config: TinyCodeConfig;
  readonly configWarnings: readonly string[];
  readonly model: Model<Api>;
  readonly modelRegistry: ModelRegistry;
  readonly isMockModel: boolean;
  readonly toolRegistry: ToolRegistry;
  readonly skillRegistry: SkillRegistry;
  readonly permissions: PermissionManager;
  readonly sessions: SessionManager;
  readonly context: ContextManager;
  readonly subAgents: SubAgentManager;
  readonly attachedSession: AttachedSession;
  readonly systemPrompt: string;
  runTurn(
    prompt: string,
    options?: {
      readonly signal?: AbortSignal;
      readonly onEvent?: (event: AgentEvent) => void;
    },
  ): Promise<TurnResult>;
  compactNow(signal?: AbortSignal): Promise<{
    readonly compacted: boolean;
    readonly beforeTokens: number;
    readonly afterTokens: number;
    readonly savedTokens: number;
  }>;
  startNewSession(): AttachedSession;
  shutdown(): void;
}

/**
 * 总装配车间（Composition Root）：
 * 把配置、模型、7 大内置工具、技能、只读子代理、权限闸门、输出截断、
 * JSONL 会话存档与上下文压缩统一组装为可运行的 TinyCodeHarness。
 */
export async function bootstrapHarness(
  options: BootstrapOptions,
): Promise<TinyCodeHarness> {
  const env = options.env ?? process.env;
  const dataHome = options.dataHome ?? resolveDataHome(env);
  const loadedCfg = loadConfig({ projectRoot: options.projectRoot, env });

  const effectivePermissionMode: PermissionMode =
    options.permissionMode ?? loadedCfg.config.permissionMode;

  // 1. 模型解析（未配置 Key 时安全回退到离线 Mock 模式，不崩溃）
  const modelRegistry = new ModelRegistry();
  modelRegistry.setMaxOutputTokens(loadedCfg.config.maxOutputTokens);

  const ref: ModelRef = {
    ...(options.modelRef?.provider !== undefined
      ? { provider: options.modelRef.provider }
      : loadedCfg.config.provider !== undefined
        ? { provider: loadedCfg.config.provider }
        : {}),
    ...(options.modelRef?.model !== undefined
      ? { model: options.modelRef.model }
      : loadedCfg.config.model !== undefined
        ? { model: loadedCfg.config.model }
        : {}),
  };

  let isMockModel = ref.provider === "mock";
  let model: Model<Api>;

  if (isMockModel) {
    model = modelRegistry.enableMock();
  } else {
    try {
      model = await modelRegistry.resolve(ref);
    } catch {
      // 无可用 API Key 时自动启用离线 Mock 模式，并保留可运行的体验
      model = modelRegistry.enableMock();
      isMockModel = true;
    }
  }

  // 2. 工具箱装配（内置 7 工具 + 渐进技能 + 只读子代理）
  const toolRegistry = createBuiltinToolsRegistry(options.projectRoot);
  const discoveredSkills = discoverSkills({
    projectRoot: options.projectRoot,
    dataHome,
  });
  const skillRegistry = new SkillRegistry(discoveredSkills);
  toolRegistry.register(createLoadSkillTool(skillRegistry));

  const subAgents = new SubAgentManager({
    projectRoot: options.projectRoot,
    createModel: (readOnlyTools) =>
      new PiModelPort({
        registry: modelRegistry,
        model,
        systemPrompt:
          "You are a read-only research sub-agent. Inspect files concisely and return an accurate summary.",
        tools: readOnlyTools,
      }),
  });

  for (const subTool of createSubAgentTools(subAgents)) {
    toolRegistry.register(subTool);
  }

  // 3. 套上两层装饰器：ToolRegistry -> 权限闸门 -> 超长输出截断
  const permissions = new PermissionManager({
    projectRoot: options.projectRoot,
    mode: effectivePermissionMode,
    onPrompt: options.onPermissionPrompt,
  });

  const guardedTools = new PermissionGuardedToolPort(
    new RegistryToolPort(toolRegistry),
    permissions,
  );
  const safeToolPort = new TruncatingToolPort(guardedTools, { dataHome });

  // 4. 会话恢复或新建 + 上下文管理
  const sessions = new SessionManager({
    dataHome,
    cwd: options.projectRoot,
    model: `${model.provider}/${model.id}`,
  });

  let attachedSession: AttachedSession;
  const attachMode = options.sessionMode ?? { mode: "new" };
  if (attachMode.mode === "continue") {
    attachedSession = sessions.continueLatestForCwd();
  } else if (attachMode.mode === "resume") {
    const found = sessions.attachById(attachMode.sessionId);
    if (!found) {
      throw new Error(`找不到指定会话 ID: ${attachMode.sessionId}`);
    }
    attachedSession = found;
  } else {
    attachedSession = sessions.startNew();
  }

  const context = new ContextManager({
    contextWindow: model.contextWindow,
    compactAboveTokens: loadedCfg.config.context.compactAboveTokens,
    keepRecentMessages: loadedCfg.config.context.keepRecentMessages,
    dataHome,
  });

  const systemPrompt = buildSystemPrompt({
    projectRoot: options.projectRoot,
    tools: toolRegistry,
    skills: skillRegistry,
  });

  // 5. 组装模型端口与历史对话缓冲
  const baseModelPort: ModelPort =
    options.overrideModelPort ??
    new PiModelPort({
      registry: modelRegistry,
      model,
      systemPrompt,
      tools: toolRegistry,
      onTextDelta: options.onTextDelta,
    });

  let history: CoreMessage[] = [...attachedSession.messages];

  const summarizeOlder = async (
    older: readonly CoreMessage[],
    signal: AbortSignal,
  ): Promise<string> => {
    const digest = older
      .map((m) => {
        if (m.role === "user") return `User: ${m.content.slice(0, 120)}`;
        if (m.role === "tool_result")
          return `Tool(${m.toolName}): ${m.output.slice(0, 80)}`;
        return `Assistant: ${m.decision.kind}`;
      })
      .join("\n");
    const summaryRes = await baseModelPort.decide(
      {
        task: createTask("Summarize earlier conversation concisely"),
        messages: [
          {
            role: "user",
            content: `Please summarize the earlier turns concisely:\n${digest}`,
            timestamp: Date.now(),
          },
        ],
        observations: [],
        iteration: 0,
      },
      signal,
    );
    return summaryRes.decision.kind === "respond"
      ? summaryRes.decision.content
      : digest;
  };

  return {
    projectRoot: options.projectRoot,
    dataHome,
    config: loadedCfg.config,
    configWarnings: loadedCfg.warnings,
    model,
    modelRegistry,
    isMockModel,
    toolRegistry,
    skillRegistry,
    permissions,
    sessions,
    context,
    subAgents,
    get attachedSession() {
      return attachedSession;
    },
    systemPrompt,

    async runTurn(prompt, turnOptions) {
      const controller = new AbortController();
      const signal = turnOptions?.signal
        ? AbortSignal.any([turnOptions.signal, controller.signal])
        : controller.signal;

      // 先检查历史记录是否超预算需要自动压缩
      const compactRes = await context.maybeCompact(
        history,
        summarizeOlder,
        signal,
      );
      if (compactRes.compacted) {
        history = [...compactRes.messages];
      }

      const task = createTask(prompt);
      const userMsg: CoreMessage = {
        role: "user",
        content: prompt,
        timestamp: task.createdAt,
      };
      sessions.recordMessage(userMsg);

      // 构造一个把历史对话带入每轮的模型包装器
      const historyAwareModel: ModelPort = {
        decide(state, sig) {
          const mergedMessages: CoreMessage[] = [
            ...history,
            ...state.messages,
          ];
          return baseModelPort.decide(
            { ...state, messages: mergedMessages },
            sig,
          );
        },
      };

      const events: AgentEvent[] = [];
      const iterator = runAgentLoop({
        task,
        model: historyAwareModel,
        tools: safeToolPort,
        runId: toRunId(randomUUID()),
        budget: options.budget,
        signal,
      });

      let next = await iterator.next();
      while (!next.done) {
        const ev = next.value;
        events.push(ev);
        turnOptions?.onEvent?.(ev);
        next = await iterator.next();
      }

      const finalState = next.value;
      // 把本轮产生的新消息持久化到 JSONL 会话（跳过下标 0，因 userMsg 已提前落盘）
      const newMessages = finalState.messages.slice(1);
      for (const msg of newMessages) {
        sessions.recordMessage(msg);
      }
      history = [...history, ...finalState.messages];

      const terminalEvent = [...events]
        .reverse()
        .find(
          (e): e is TerminalAgentEvent =>
            e.type === "run_completed" ||
            e.type === "run_failed" ||
            e.type === "run_cancelled",
        );

      if (!terminalEvent) {
        throw new Error("内部异常：运行结束未产生终止事件");
      }

      return {
        events,
        terminalEvent,
        compacted: compactRes.compacted,
        savedTokens: compactRes.savedTokens,
      };
    },

    async compactNow(signal = new AbortController().signal) {
      const res = await context.maybeCompact(history, summarizeOlder, signal);
      if (res.compacted) {
        history = [...res.messages];
      }
      return {
        compacted: res.compacted,
        beforeTokens: res.beforeTokens,
        afterTokens: res.afterTokens,
        savedTokens: res.savedTokens,
      };
    },

    startNewSession() {
      attachedSession = sessions.startNew();
      history = [];
      return attachedSession;
    },

    shutdown() {
      subAgents.closeAll();
    },
  };
}

export { toSessionId };
