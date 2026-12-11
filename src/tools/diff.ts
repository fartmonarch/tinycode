export interface DiffSummary {
  readonly added: number;
  readonly removed: number;
  readonly unifiedDiff: string;
}

/**
 * 计算两段文本之间的简化统一 Diff 与增删行数统计，供 edit / write 工具和界面预览使用。
 */
export function computeLineDiff(
  filePath: string,
  before: string,
  after: string,
): DiffSummary {
  const oldLines = before.length === 0 ? [] : before.split(/\r?\n/);
  const newLines = after.length === 0 ? [] : after.split(/\r?\n/);

  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }

  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (
    oldEnd >= prefix &&
    newEnd >= prefix &&
    oldLines[oldEnd] === newLines[newEnd]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const removedSlice = oldLines.slice(prefix, oldEnd + 1);
  const addedSlice = newLines.slice(prefix, newEnd + 1);

  const header = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -${prefix + 1},${removedSlice.length} +${prefix + 1},${addedSlice.length} @@`,
  ];

  const contextBefore = oldLines
    .slice(Math.max(0, prefix - 2), prefix)
    .map((line) => ` ${line}`);
  const removedLines = removedSlice.map((line) => `-${line}`);
  const addedLines = addedSlice.map((line) => `+${line}`);
  const contextAfter = oldLines
    .slice(oldEnd + 1, Math.min(oldLines.length, oldEnd + 3))
    .map((line) => ` ${line}`);

  return {
    added: addedSlice.length,
    removed: removedSlice.length,
    unifiedDiff: [
      ...header,
      ...contextBefore,
      ...removedLines,
      ...addedLines,
      ...contextAfter,
    ].join("\n"),
  };
}
