/** 对标（benchmark）面板契约：只读展示 `.oh-story/benchmark/{slug}/` 下由技能脚本写出的推荐与基准卡。 */

export const BENCHMARK_ROUTES = {
  list: "/oh-story/benchmark/list"
} as const;

export const BENCHMARK_SCHEMA_VERSION = 1;
export const BENCHMARK_DIR = ".oh-story/benchmark";
export const BENCHMARK_CARD_MAX_BYTES = 64 * 1024;
export const BENCHMARK_LIST_MAX_BYTES = 1024 * 1024;

export interface BenchmarkGate {
  readonly code: string;
  readonly detail: string;
}

export interface BenchmarkBookSummary {
  readonly name: string;
  readonly status: string;
  readonly total: number;
  readonly genre: string;
  readonly gates: readonly BenchmarkGate[];
  readonly complement: number | null;
}

export interface BenchmarkCard {
  readonly slug: string;
  readonly main: string | null;
  readonly secondary: readonly string[];
  readonly preset: string;
  readonly books: readonly BenchmarkBookSummary[];
  readonly warnings: readonly string[];
  readonly cardPath: string;
  readonly cardText: string;
}

export interface BenchmarkSkipped {
  readonly slug: string;
  readonly reason: string;
}

export interface BenchmarkListPayload {
  readonly schemaVersion: typeof BENCHMARK_SCHEMA_VERSION;
  /** 工作区相对路径，例如 `.oh-story/benchmark`。 */
  readonly directory: string;
  readonly cards: readonly BenchmarkCard[];
  readonly skipped: readonly BenchmarkSkipped[];
}
