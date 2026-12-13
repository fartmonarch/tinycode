import { z } from "zod";

export const McpServerConfigSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string()).optional(),
});

export const ContextConfigSchema = z.object({
  compactAboveTokens: z.number().int().positive().optional(),
  keepRecentMessages: z.number().int().min(2).max(100).default(12),
});

export const TinyCodeConfigSchema = z.object({
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  maxOutputTokens: z.number().int().positive().default(16384),
  permissionMode: z.enum(["ask", "auto"]).default("ask"),
  context: ContextConfigSchema.default({ keepRecentMessages: 12 }),
  mcpServers: z.record(McpServerConfigSchema).default({}),
});

export type McpServerConfig = z.infer<typeof McpServerConfigSchema>;
export type ContextConfig = z.infer<typeof ContextConfigSchema>;
export type TinyCodeConfig = z.infer<typeof TinyCodeConfigSchema>;

/**
 * 允许出现在配置里的合法包含 "token" 字样的字段白名单，避免误报。
 */
const ALLOWED_TOKEN_FIELDS = new Set<string>([
  "maxOutputTokens",
  "compactAboveTokens",
]);

const SUSPICIOUS_KEY_PATTERN = /(?:api[_-]?key|secret|password|token|credential)/i;

/**
 * 扫描配置对象中是否误填了疑似密钥/凭证的字段（安全原则：Key 只能放环境变量）。
 */
export function findSuspiciousSecretFields(
  raw: unknown,
  prefix = "",
): string[] {
  if (typeof raw !== "object" || raw === null) {
    return [];
  }

  if (Array.isArray(raw)) {
    const found: string[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      found.push(...findSuspiciousSecretFields(raw[i], `${prefix}[${i}]`));
    }
    return found;
  }

  const hits: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    const pathKey = prefix.length > 0 ? `${prefix}.${key}` : key;
    if (!ALLOWED_TOKEN_FIELDS.has(key) && SUSPICIOUS_KEY_PATTERN.test(key)) {
      hits.push(pathKey);
    }
    if (typeof value === "object" && value !== null) {
      hits.push(...findSuspiciousSecretFields(value, pathKey));
    }
  }
  return hits;
}
