import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { memoryBinaryFileStore } from "../src/services/audiobook-binary.js";
import { checkDeliveryFormat, exportDelivery, plainText } from "../src/services/delivery-export.js";
import { readZipStore } from "../src/services/delivery-zip.js";
import type { WorkspaceRealm } from "../src/workspace-route.js";

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function setup(seed: Readonly<Record<string, string | Uint8Array>>): { realm: WorkspaceRealm; store: Map<string, string | Uint8Array>; binary: ReturnType<typeof memoryBinaryFileStore> } {
  const store = new Map(Object.entries(seed));
  const fs = {
    resolve: async (path: string, options?: { cwd?: string }): Promise<FsTarget> =>
      targetOf(path.startsWith("C:/") ? path : `${options?.cwd ?? "C:/book"}/${path}`.replace(/\/{2,}/gu, "/").replace(/\/\.$/u, "")),
    contains: (parent: FsTarget, child: FsTarget) => child.displayPath.startsWith(parent.displayPath),
    stat: async (target: FsTarget) => {
      if (store.has(target.displayPath)) return { version: "v" as unknown as FsVersion, type: "file", size: store.get(target.displayPath)!.length };
      if ([...store.keys()].some((path) => path.startsWith(`${target.displayPath}/`))) return { version: "v" as unknown as FsVersion, type: "directory", size: 0 };
      return undefined;
    },
    listDir: async (target: FsTarget) => {
      const dir = `${target.displayPath}/`;
      const names = new Set<string>();
      for (const path of store.keys()) if (path.startsWith(dir)) names.add(path.slice(dir.length).split("/")[0]!);
      return [...names].map((name) => ({ name }));
    },
    readBytes: async (target: FsTarget) => {
      const value = store.get(target.displayPath);
      return typeof value === "string" ? new TextEncoder().encode(value) : value ?? new Uint8Array();
    },
    writeText: async (target: FsTarget, content: string) => { store.set(target.displayPath, content); }
  };
  return {
    store,
    binary: memoryBinaryFileStore(),
    realm: {
      cwd: "C:/book",
      root: targetOf("C:/book"),
      fs: fs as unknown as FileSystem,
      agent: { session: {} } as WorkspaceRealm["agent"],
      sandboxPolicy: { resolve: () => ({}) } as unknown as WorkspaceRealm["sandboxPolicy"]
    }
  };
}

function body(count: number): string {
  return Array.from({ length: count }, (_, index) => `第${String(index + 1)}段：${"林远推开门，看见雨落在石阶上。".repeat(8)}`).join("\n\n");
}

const SEED = {
  "C:/book/长夜行/正文/第1章 雨夜.md": `第1章 雨夜\n\n${body(20)}`,
  "C:/book/长夜行/正文/第2章 钥匙.md": `第2章 钥匙\n\n${body(20)}`
};

describe("delivery export", () => {
  it("builds EPUB and DOCX containers with store-only zip", async () => {
    const { realm, binary } = setup(SEED);
    const epub = await exportDelivery(realm, { book: "长夜行", format: "epub", confirm: true }, binary);
    expect(epub).toMatchObject({ format: "epub", chapters: 2, path: "长夜行/发布/长夜行-epub.epub" });
    const epubBytes = binary.files.get("C:/book/长夜行/发布/长夜行-epub.epub")!;
    const entries = readZipStore(epubBytes);
    expect(entries[0]!.name).toBe("mimetype");
    expect(new TextDecoder().decode(entries[0]!.data)).toBe("application/epub+zip");
    expect(entries.some((entry) => entry.name === "META-INF/container.xml")).toBe(true);
    expect(entries.some((entry) => entry.name === "OEBPS/content.opf")).toBe(true);
    expect(entries.filter((entry) => entry.name.endsWith(".xhtml")).length).toBe(3);

    const docx = await exportDelivery(realm, { book: "长夜行", format: "docx", confirm: true }, binary);
    const docxEntries = readZipStore(binary.files.get(`C:/book/${docx.path}`)!);
    expect(docxEntries.map((entry) => entry.name)).toEqual(expect.arrayContaining(["[Content_Types].xml", "word/document.xml", "word/styles.xml"]));
    expect(new TextDecoder().decode(docxEntries.find((entry) => entry.name === "word/document.xml")!.data)).toContain("第1章 雨夜");
  });

  it("writes plain text and never overwrites", async () => {
    const { realm, store } = setup(SEED);
    const first = await exportDelivery(realm, { book: "长夜行", format: "txt", confirm: true });
    const second = await exportDelivery(realm, { book: "长夜行", format: "txt", confirm: true });
    expect(first.path).toBe("长夜行/发布/长夜行-txt.txt");
    expect(second.path).toBe("长夜行/发布/长夜行-txt-2.txt");
    const text = store.get(`C:/book/${first.path}`) as string;
    expect(text).toContain("第1章 雨夜");
    expect(text).not.toContain("#");
    await expect(exportDelivery(realm, { book: "长夜行", format: "txt", confirm: false })).rejects.toThrow(/confirm/u);
  });

  it("embeds an optional PNG cover into EPUB", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const { realm, binary } = setup({ ...SEED, "C:/book/封面.png": png });
    const result = await exportDelivery(realm, { book: "长夜行", format: "epub", cover: "封面.png", confirm: true }, binary);
    const entries = readZipStore(binary.files.get(`C:/book/${result.path}`)!);
    expect(entries.some((entry) => entry.name === "OEBPS/images/cover.png")).toBe(true);
    expect(entries.some((entry) => entry.name === "OEBPS/cover.xhtml")).toBe(true);
    const opf = new TextDecoder().decode(entries.find((entry) => entry.name === "OEBPS/content.opf")!.data);
    expect(opf).toContain("cover-image");
    await expect(exportDelivery(realm, { book: "长夜行", format: "epub", cover: "missing.png", confirm: true }, binary)).rejects.toThrow(/封面/u);
  });

  it("applies metadata, chapter range and volume label", async () => {
    const { realm, store, binary } = setup(SEED);
    const txt = await exportDelivery(realm, {
      book: "长夜行", format: "txt", volume: "卷一", fromChapter: 2, toChapter: 2,
      metadata: { title: "长夜行·卷一", author: "喵呜", description: "雨夜的门" }, confirm: true
    });
    expect(txt.path).toBe("长夜行/发布/卷一-长夜行-txt.txt");
    const text = store.get(`C:/book/${txt.path}`) as string;
    expect(text).toContain("长夜行·卷一");
    expect(text).toContain("作者：喵呜");
    expect(text).toContain("第2章 钥匙");
    expect(text).not.toContain("第1章 雨夜");
    const epub = await exportDelivery(realm, { book: "长夜行", format: "epub", metadata: { title: "长夜行·卷一", author: "喵呜" }, confirm: true }, binary);
    const opf = new TextDecoder().decode(readZipStore(binary.files.get(`C:/book/${epub.path}`)!).find((entry) => entry.name === "OEBPS/content.opf")!.data);
    expect(opf).toContain("<dc:title>长夜行·卷一</dc:title>");
    expect(opf).toContain("<dc:creator>喵呜</dc:creator>");
  });

  it("passes clean chapters and fails broken platform samples", async () => {
    const { realm } = setup(SEED);
    const clean = await checkDeliveryFormat(realm, { book: "长夜行", platform: "qidian" });
    expect(clean.status).toBe("pass");
    expect(clean.chapters).toBe(2);

    const broken = setup({
      "C:/book/坏书/正文/开头.md": "# 第1章\n\n**重点** 内容\n",
      "C:/book/坏书/正文/第3章 跳章.md": "第3章 跳章\n\n短。\n"
    });
    const check = await checkDeliveryFormat(broken.realm, { book: "坏书", platform: "fanqie" });
    expect(check.status).toBe("fail");
    expect(check.items.map((item) => item.code)).toEqual(expect.arrayContaining(["chapter-gap", "title-format", "markdown"]));
  });

  it("strips markdown without eating dialogue", () => {
    expect(plainText("# 标题\n\n**加粗**和`代码`\n\n> 引用\n")).toBe("标题\n\n加粗和代码\n\n引用");
  });
});
