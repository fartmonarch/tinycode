import type { TinyCodeHarness } from "../bootstrap.js";

export interface SlashCommandResult {
  readonly handled: boolean;
  readonly output?: string;
  readonly shouldExit?: boolean;
}

export async function handleSlashCommand(
  rawInput: string,
  harness: TinyCodeHarness,
): Promise<SlashCommandResult> {
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith("/")) {
    return { handled: false };
  }

  const [cmd] = trimmed.split(/\s+/);
  switch (cmd) {
    case "/help":
      return {
        handled: true,
        output: [
          "可用斜杠命令：",
          "  /help      显示帮助",
          "  /status    查看当前模型、权限模式、会话与工具状态",
          "  /new       开启全新会话",
          "  /sessions  列出当前项目的历史会话",
          "  /agents    查看只读子代理状态",
          "  /compact   立即检查并压缩上下文",
          "  /exit      退出 TinyCode",
        ].join("\n"),
      };

    case "/status":
      return {
        handled: true,
        output: [
          `模型: ${harness.model.provider}/${harness.model.id}${harness.isMockModel ? " (离线 Mock)" : ""}`,
          `工作目录: ${harness.projectRoot}`,
          `权限模式: ${harness.permissions.getMode()}`,
          `当前会话: ${harness.attachedSession.id}`,
          `已加载工具: ${harness.toolRegistry.names().join(", ")}`,
          `已发现技能: ${harness.skillRegistry.list().map((s) => s.name).join(", ") || "(无)"}`,
        ].join("\n"),
      };

    case "/new": {
      const next = harness.startNewSession();
      return {
        handled: true,
        output: `已开启新会话: ${next.id}`,
      };
    }

    case "/sessions": {
      const list = harness.sessions.listForCurrentProject();
      if (list.length === 0) {
        return { handled: true, output: "当前项目暂无已保存会话。" };
      }
      const lines = list.slice(0, 10).map((s) => {
        const title = s.title ?? "(无标题)";
        return `- ${s.id} [${s.messageCount} 条消息] ${title}`;
      });
      return { handled: true, output: lines.join("\n") };
    }

    case "/agents": {
      const agents = harness.subAgents.list();
      if (agents.length === 0) {
        return { handled: true, output: "当前无只读子代理记录。" };
      }
      const lines = agents.map((a) => `- ${a.id} [${a.status}] ${a.label}`);
      return { handled: true, output: lines.join("\n") };
    }

    case "/compact": {
      const res = await harness.compactNow();
      return {
        handled: true,
        output: res.compacted
          ? `压缩完成：${res.beforeTokens} → ${res.afterTokens} tokens（节省 ${res.savedTokens}）`
          : `当前上下文 (${res.beforeTokens} tokens) 未超过压缩阈值，无需压缩。`,
      };
    }

    case "/exit":
    case "/quit":
      return {
        handled: true,
        output: "再见！",
        shouldExit: true,
      };

    default:
      return {
        handled: true,
        output: `未知命令 "${cmd}"，输入 /help 查看所有可用命令。`,
      };
  }
}
