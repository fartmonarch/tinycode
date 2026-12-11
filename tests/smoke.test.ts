import { describe, expect, it } from "vitest";
import { getLabInfo } from "../src/index.js";

describe("Step 0: 工具链与依赖冒烟测试", () => {
  it("应该正确返回实验仓库的基础信息", () => {
    const info = getLabInfo();
    expect(info).toEqual({
      name: "tinycode-h-lab",
      version: "0.1.0",
      engine: "pi-runtime",
      ready: true,
    });
  });

  it("应该能够正常加载 Pi Runtime 核心依赖包", async () => {
    const piAgentCore = await import("@earendil-works/pi-agent-core");
    const piAi = await import("@earendil-works/pi-ai");

    expect(piAgentCore).toBeDefined();
    expect(piAi).toBeDefined();
  });
});
