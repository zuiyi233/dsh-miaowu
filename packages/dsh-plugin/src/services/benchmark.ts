/**
 * 对标面板数据：只读 `.oh-story/benchmark/{slug}/推荐.json` 与 `基准卡.md`。
 *
 * 数据由 `benchmark` 技能的 `benchmark_recommend.mjs` 写出；本服务不扫描拆文库、
 * 不跑推荐、不写任何文件。目录缺失、JSON 损坏、卡片超大一律降级到 `skipped`。
 */
import type { WorkspaceRealm } from "../workspace-route.js";
import {
  BENCHMARK_CARD_MAX_BYTES,
  BENCHMARK_DIR,
  BENCHMARK_SCHEMA_VERSION,
  type BenchmarkBookSummary,
  type BenchmarkCard,
  type BenchmarkGate,
  type BenchmarkListPayload,
  type BenchmarkSkipped
} from "./benchmark-contract.js";

const RECOMMEND_FILE = "推荐.json";
const CARD_FILE = "基准卡.md";
const MAX_CARDS = 500;

interface TextRead {
  readonly text: string;
}

interface ReadFailure {
  readonly reason: string;
}

function stripBom(value: string): string {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

async function readWorkspaceText(realm: WorkspaceRealm, relative: string, maxBytes: number): Promise<TextRead | ReadFailure> {
  let target;
  try {
    target = await realm.fs.resolve(relative, { cwd: realm.cwd });
  } catch {
    return { reason: "路径无法解析" };
  }
  if (!realm.fs.contains(realm.root, target)) return { reason: "不在工作区内" };
  let info;
  try {
    info = await realm.fs.stat(target);
  } catch {
    return { reason: "无法读取文件状态" };
  }
  if (info === undefined) return { reason: "文件不存在" };
  if (info.type !== "file") return { reason: "不是普通文件" };
  if (info.size !== undefined && info.size > maxBytes) return { reason: `超过 ${String(maxBytes)} 字节上限` };
  let bytes: Uint8Array;
  try {
    bytes = await realm.fs.readBytes(target, undefined, maxBytes);
  } catch {
    return { reason: "读取失败" };
  }
  return { text: stripBom(new TextDecoder("utf-8").decode(bytes)) };
}

function toGates(value: unknown): readonly BenchmarkGate[] {
  if (!Array.isArray(value)) return [];
  const gates: BenchmarkGate[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.code !== "string" || record.code === "") continue;
    gates.push({ code: record.code, detail: typeof record.detail === "string" ? record.detail : "" });
  }
  return gates;
}

function toBooks(value: unknown): readonly BenchmarkBookSummary[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const books: BenchmarkBookSummary[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return undefined;
    const record = item as Record<string, unknown>;
    if (typeof record.name !== "string" || record.name === "") return undefined;
    const scores = typeof record.scores === "object" && record.scores !== null ? record.scores as Record<string, unknown> : {};
    books.push({
      name: record.name,
      status: typeof record.status === "string" ? record.status : "unknown",
      total: typeof scores.total === "number" && Number.isFinite(scores.total) ? scores.total : 0,
      genre: typeof record.genre === "string" ? record.genre : "",
      gates: toGates(record.gates),
      complement: typeof record.complement === "number" && Number.isFinite(record.complement) ? record.complement : null
    });
  }
  return books;
}

function toWarnings(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item !== "");
}

function sortBooks(books: readonly BenchmarkBookSummary[]): readonly BenchmarkBookSummary[] {
  return [...books].sort((a, b) => {
    const aEligible = a.status === "eligible" ? 0 : 1;
    const bEligible = b.status === "eligible" ? 0 : 1;
    if (aEligible !== bEligible) return aEligible - bEligible;
    if (aEligible === 0 && b.total !== a.total) return b.total - a.total;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

function parseCard(slug: string, raw: string, cardText: string): BenchmarkCard | ReadFailure {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return { reason: `${RECOMMEND_FILE} 不是合法 JSON` };
  }
  if (typeof payload !== "object" || payload === null) return { reason: `${RECOMMEND_FILE} 不是对象` };
  const record = payload as Record<string, unknown>;
  if (record.schemaVersion !== BENCHMARK_SCHEMA_VERSION) {
    return { reason: `${RECOMMEND_FILE} schemaVersion 不匹配（${String(record.schemaVersion)}）` };
  }
  const books = toBooks(record.books);
  if (books === undefined) return { reason: `${RECOMMEND_FILE} 缺 books` };
  const pick = typeof record.pick === "object" && record.pick !== null ? record.pick as Record<string, unknown> : {};
  const profile = typeof record.profile === "object" && record.profile !== null ? record.profile as Record<string, unknown> : {};
  return {
    slug,
    main: typeof pick.main === "string" && pick.main !== "" ? pick.main : null,
    secondary: Array.isArray(pick.secondary)
      ? pick.secondary.filter((item): item is string => typeof item === "string" && item !== "")
      : [],
    preset: typeof profile.preset === "string" ? profile.preset : "",
    books: sortBooks(books),
    warnings: toWarnings(pick.warnings),
    cardPath: `${BENCHMARK_DIR}/${slug}/${CARD_FILE}`,
    cardText
  };
}

/** 列出工作区里所有基准卡；没有任何产物时返回空列表，不报错。 */
export async function listBenchmarkCards(realm: WorkspaceRealm): Promise<BenchmarkListPayload> {
  const empty: BenchmarkListPayload = {
    schemaVersion: BENCHMARK_SCHEMA_VERSION,
    directory: BENCHMARK_DIR,
    cards: [],
    skipped: []
  };
  let rootTarget;
  try {
    rootTarget = await realm.fs.resolve(BENCHMARK_DIR, { cwd: realm.cwd });
  } catch {
    return empty;
  }
  if (!realm.fs.contains(realm.root, rootTarget)) return empty;
  let info;
  try {
    info = await realm.fs.stat(rootTarget);
  } catch {
    return empty;
  }
  if (info === undefined || info.type !== "directory") return empty;

  let entries;
  try {
    entries = await realm.fs.listDir(rootTarget);
  } catch {
    return { ...empty, skipped: [{ slug: BENCHMARK_DIR, reason: "目录无法列出" }] };
  }
  const directories = entries
    .filter((entry) => entry.type === "directory")
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_CARDS);

  const cards: BenchmarkCard[] = [];
  const skipped: BenchmarkSkipped[] = [];
  for (const slug of directories) {
    const raw = await readWorkspaceText(realm, `${BENCHMARK_DIR}/${slug}/${RECOMMEND_FILE}`, BENCHMARK_CARD_MAX_BYTES);
    if ("reason" in raw) {
      skipped.push({ slug, reason: `没有可读的 ${RECOMMEND_FILE}` });
      continue;
    }
    const cardText = await readWorkspaceText(realm, `${BENCHMARK_DIR}/${slug}/${CARD_FILE}`, BENCHMARK_CARD_MAX_BYTES);
    const parsed = parseCard(slug, raw.text, "text" in cardText ? cardText.text : "");
    if ("reason" in parsed) {
      skipped.push({ slug, reason: parsed.reason });
      continue;
    }
    cards.push(parsed);
  }
  return { ...empty, cards, skipped };
}
