import {
  fauxAssistantMessage,
  fauxProvider,
  type Api,
  type AssistantMessageEventStream,
  type Context,
  type FauxProviderHandle,
  type Model,
  type MutableModels,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";

export class ModelNotConfiguredError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "ModelNotConfiguredError";
  }
}

export interface ModelRef {
  readonly provider?: string;
  readonly model?: string;
}

/**
 * 模型注册表：管理 Pi SDK 内置的各大模型厂商与离线 Mock 模型（fauxProvider）。
 */
export class ModelRegistry {
  public readonly models: MutableModels;
  private mock?: FauxProviderHandle;
  private outputCap?: number;

  public constructor() {
    this.models = builtinModels();
  }

  public setMaxOutputTokens(cap: number | undefined): void {
    this.outputCap = cap;
  }

  /**
   * 启用离线脚本化 Mock 模型（无需联网和 API Key，走真实 streamSimple 编解码路径）。
   */
  public enableMock(): Model<string> {
    if (!this.mock) {
      this.mock = fauxProvider({
        provider: "mock",
        models: [{ id: "tinycode-mock", name: "TinyCode Mock" }],
      });
      this.models.setProvider(this.mock.provider);
    }

    this.mock.setResponses([
      fauxAssistantMessage(
        "[TinyCode mock model] 未配置真实模型 Key。可设置 ANTHROPIC_API_KEY / OPENAI_API_KEY，或在 .tinycode/config.json 指定模型。",
      ),
    ]);
    return this.mock.getModel();
  }

  public get mockHandle(): FauxProviderHandle | undefined {
    return this.mock;
  }

  /**
   * 按优先级解析可用模型：显式指定的 provider/model > 已配置 Key 的第一个可用模型。
   */
  public async resolve(ref?: ModelRef): Promise<Model<Api>> {
    const wantsMock = ref?.provider === "mock";
    if (this.mock && (wantsMock || (!ref?.provider && !ref?.model))) {
      return this.mock.getModel();
    }

    if (ref?.provider && ref?.model) {
      const found = this.models.getModel(ref.provider, ref.model);
      if (!found) {
        throw new ModelNotConfiguredError(
          `未知模型 "${ref.provider}/${ref.model}"，请检查 .tinycode/config.json 或使用 --list-models 查看支持列表。`,
        );
      }
      return found;
    }

    if (ref?.model) {
      for (const candidate of this.models.getModels()) {
        if (candidate.id === ref.model) {
          return candidate;
        }
      }
      throw new ModelNotConfiguredError(`在所有已注册厂商中未找到模型 "${ref.model}"。`);
    }

    const available = ref?.provider
      ? await this.models.getAvailable(ref.provider)
      : await this.models.getAvailable();
    const first = available[0];
    if (first) {
      return first;
    }

    throw new ModelNotConfiguredError(
      "未检测到任何已配置的模型 API Key。\n" +
        "请在环境变量中设置 ANTHROPIC_API_KEY / OPENAI_API_KEY / DEEPSEEK_API_KEY 等，\n" +
        "或使用 TINYCODE_MODEL=mock 启用全离线 Mock 模式。",
    );
  }

  public streamSimple(
    model: Model<Api>,
    context: Context,
    options?: SimpleStreamOptions,
  ): AssistantMessageEventStream {
    const requested = options?.maxTokens ?? model.maxTokens;
    const maxTokens =
      this.outputCap !== undefined
        ? Math.min(requested, this.outputCap)
        : requested;
    return this.models.streamSimple(model, context, {
      ...options,
      maxTokens,
    });
  }

  public listCatalog(provider?: string): readonly Model<Api>[] {
    return [...this.models.getModels(provider)];
  }
}
