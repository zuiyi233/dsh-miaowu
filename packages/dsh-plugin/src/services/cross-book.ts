/**
 * 跨书总览：只读汇总同一工作区内多本书的台账实体，找出同名跨书出现与状态冲突。
 * 不做系列合并、不写任何文件；系列圣经是后续独立方向。
 */
import type { WorkspaceRealm } from "../workspace-route.js";
import { listStateLedger } from "./state-ledger.js";

export const CROSS_BOOK_SCHEMA_VERSION = 1;
export const CROSS_BOOK_ROUTE = "/oh-story/state-ledger/cross-book";

export interface CrossBookEntity {
  readonly name: string;
  readonly books: readonly { readonly book: string; readonly status: string; readonly id: string }[];
  readonly conflict: boolean;
}

export interface CrossBookOverview {
  readonly schemaVersion: number;
  readonly builtAt: string;
  readonly books: readonly { readonly book: string; readonly entities: number; readonly relations: number; readonly events: number }[];
  readonly shared: readonly CrossBookEntity[];
}

function compact(value: string): string {
  return value.replace(/\s+/gu, "");
}

export async function buildCrossBookOverview(realm: WorkspaceRealm): Promise<CrossBookOverview> {
  const names = await (async () => {
    try {
      const target = await realm.fs.resolve(".oh-story/state", { cwd: realm.cwd });
      if (!realm.fs.contains(realm.root, target)) return [];
      return (await realm.fs.listDir(target)).map((entry) => entry.name).filter((name) => name.endsWith(".json"));
    } catch {
      return [];
    }
  })();
  const books: CrossBookOverview["books"][number][] = [];
  const byName = new Map<string, { name: string; books: { book: string; status: string; id: string }[] }>();
  for (const file of names.sort()) {
    const book = file.replace(/\.json$/u, "");
    const ledger = await listStateLedger(realm, book);
    if (ledger.entities.length === 0 && ledger.relations.length === 0 && ledger.events.length === 0) continue;
    books.push({ book, entities: ledger.entities.length, relations: ledger.relations.length, events: ledger.events.length });
    for (const entity of ledger.entities) {
      const key = compact(entity.name);
      if (key === "") continue;
      const entry = byName.get(key) ?? { name: entity.name, books: [] };
      if (!entry.books.some((item) => item.book === book)) entry.books.push({ book, status: entity.status, id: entity.id });
      byName.set(key, entry);
    }
  }
  const shared = [...byName.values()]
    .filter((entry) => entry.books.length >= 2)
    .map((entry) => ({
      name: entry.name,
      books: entry.books,
      conflict: new Set(entry.books.map((item) => item.status)).size > 1
    }))
    .sort((left, right) => Number(right.conflict) - Number(left.conflict) || left.name.localeCompare(right.name));
  return { schemaVersion: CROSS_BOOK_SCHEMA_VERSION, builtAt: new Date().toISOString(), books, shared };
}
