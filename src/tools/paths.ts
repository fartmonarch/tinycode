import fs from "node:fs";
import path from "node:path";

/**
 * 工作区路径守卫（Workspace Path Guard）
 *
 * 仅靠字符串解析（path.resolve + path.relative）无法识破软链接（Symlink）逃逸：
 * 例如项目内有个 `link -> /etc/hosts`，字面上看着在项目里，实际指向系统敏感文件。
 * 本守卫对“目标路径”和“项目根目录”双侧执行 realpathSync 规范化后再比对边界。
 *
 * 注意：这是应用层路径守卫，并非 OS 级沙箱；bash 命令仍受权限闸门管控。
 */
export class PathOutsideProjectError extends Error {
  public constructor(display: string) {
    super(`Path resolves outside project directory: ${display}`);
    this.name = "PathOutsideProjectError";
  }
}

export function isInsideRoot(realRoot: string, realTarget: string): boolean {
  const relative = path.relative(realRoot, realTarget);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

function resolveLexicalPath(
  projectRoot: string,
  rawPath: string | undefined,
): string {
  const trimmed = rawPath?.trim() ?? "";
  if (trimmed.length === 0 || trimmed === ".") {
    return path.resolve(projectRoot);
  }
  return path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(projectRoot, trimmed);
}

function nearestExistingRealPath(absolute: string): string {
  let current = absolute;
  for (;;) {
    try {
      return fs.realpathSync(current);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        throw new Error(`无法解析的路径: ${absolute}`);
      }
      current = parent;
    }
  }
}

export function displayPath(projectRoot: string, absolute: string): string {
  const relative = path.relative(projectRoot, absolute);
  return relative.length === 0 ? "." : relative.split(path.sep).join("/");
}

/**
 * 解析并校验用户/模型传入的路径是否在项目工作区内部。
 * 若路径（或软链接真实目标、或破损软链接、或新建文件的最近祖先目录）落在工作区之外，
 * 立即抛出 PathOutsideProjectError。
 */
export function resolveWorkspacePath(
  projectRoot: string,
  rawPath: string | undefined,
): string {
  const absolute = resolveLexicalPath(projectRoot, rawPath);
  const realRoot = fs.realpathSync(projectRoot);
  const shown = displayPath(projectRoot, absolute);

  // 1. 路径已存在：直接追踪真实物理路径（穿透软链接）
  try {
    const realTarget = fs.realpathSync(absolute);
    if (!isInsideRoot(realRoot, realTarget)) {
      throw new PathOutsideProjectError(shown);
    }
    return absolute;
  } catch (error) {
    if (error instanceof PathOutsideProjectError) {
      throw error;
    }
    // 路径尚不存在，继续往下检查
  }

  // 2. 破损的软链接（指向不存在的外部目标）：明确拒绝
  let linkStat: fs.Stats | undefined;
  try {
    linkStat = fs.lstatSync(absolute);
  } catch {
    // 确实不存在
  }
  if (linkStat?.isSymbolicLink()) {
    throw new PathOutsideProjectError(`${shown} (broken symlink)`);
  }

  // 3. 新建文件/目录：检查它最近的已存在祖先目录是否在工作区内
  const nearestReal = nearestExistingRealPath(absolute);
  if (!isInsideRoot(realRoot, nearestReal)) {
    throw new PathOutsideProjectError(shown);
  }

  return absolute;
}
