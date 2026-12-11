export interface LabInfo {
  readonly name: string;
  readonly version: string;
  readonly engine: "pi-runtime";
  readonly ready: boolean;
}

export function getLabInfo(): LabInfo {
  return {
    name: "tinycode-h-lab",
    version: "0.1.0",
    engine: "pi-runtime",
    ready: true,
  };
}
