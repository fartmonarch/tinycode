import { createBashTool } from "./bash.js";
import { createEditTool } from "./edit.js";
import { createFindTool } from "./find.js";
import { createGrepTool } from "./grep.js";
import { createLsTool } from "./ls.js";
import { createReadTool } from "./read.js";
import { ToolRegistry } from "./registry.js";
import { createWriteTool } from "./write.js";

/**
 * 一键创建并注册 TinyCode 全部 7 个内置工具。
 */
export function createBuiltinToolsRegistry(projectRoot: string): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(createReadTool(projectRoot));
  registry.register(createWriteTool(projectRoot));
  registry.register(createEditTool(projectRoot));
  registry.register(createBashTool(projectRoot));
  registry.register(createGrepTool(projectRoot));
  registry.register(createFindTool(projectRoot));
  registry.register(createLsTool(projectRoot));
  return registry;
}

export * from "./paths.js";
export * from "./walk.js";
export * from "./diff.js";
export * from "./registry.js";
export * from "./read.js";
export * from "./write.js";
export * from "./edit.js";
export * from "./bash.js";
export * from "./grep.js";
export * from "./find.js";
export * from "./ls.js";
