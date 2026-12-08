/**
 * 小说交付导出：EPUB 3 / DOCX / TXT 与平台格式检查。
 *
 * 章节来源只读 `{book}/正文/*.md`；产物写 `{book}/发布/`，不覆盖已有文件。
 * 二进制容器走 `BinaryFileStore`（与有声剧同一字节通道），TXT 走带沙箱策略的
 * `realm.fs.writeText`；这里不读 `原文/`，也不改正文。
 */
import type { WorkspaceRealm } from "../workspace-route.js";
import { hostBinaryFileStore, type BinaryFileStore } from "./audiobook-binary.js";
import { zipStore, type ZipEntry } from "./delivery-zip.js";
import {
  DELIVERY_FORMATS,
  DELIVERY_PLATFORMS,
  DELIVERY_SCHEMA_VERSION,
  PLATFORM_LABELS,
  type DeliveryCheckItem,
  type DeliveryCheckStatus,
  type DeliveryExportResult,
  type DeliveryFormat,
  type DeliveryFormatCheck,
  type DeliveryPlatform
} from "./delivery-contract.js";

const MAX_CHAPTER_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_CHARS = 4 * 1024 * 1024;
const MAX_COVER_BYTES = 5 * 1024 * 1024;

export interface DeliveryMetadata {
  readonly title?: string | undefined;
  readonly author?: string | undefined;
  readonly description?: string | undefined;
  readonly language?: string | undefined;
}

function metadataOf(value: unknown): DeliveryMetadata {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("metadata 必须是对象");
  const record = value as Record<string, unknown>;
  const text = (key: string, max: number): string | undefined => {
    const raw = record[key];
    if (raw === undefined) return undefined;
    if (typeof raw !== "string" || raw.length > max) throw new Error(`metadata.${key} 必须是最多 ${String(max)} 字的字符串`);
    return raw;
  };
  return { title: text("title", 100), author: text("author", 80), description: text("description", 500), language: text("language", 20) };
}

export interface DeliveryChapter {
  readonly ordinal: number;
  readonly title: string;
  readonly path: string;
  readonly text: string;
  readonly chars: number;
}

function ordinalOf(name: string): number | null {
  const match = name.match(/第\s*(\d+)\s*章/u);
  return match === null ? null : Number(match[1]);
}

function normalizeBook(value: unknown): string {
  const book = typeof value === "string" ? value.trim().replaceAll("\\", "/").replace(/\/+$/u, "") : "";
  if (book === "" || book.includes("..") || book.startsWith("/")) throw new Error("book 必须是工作区内的书目录");
  return book;
}

function relativePath(value: unknown): string {
  const path = typeof value === "string" ? value.trim().replaceAll("\\", "/").replace(/\/{2,}/gu, "/").replace(/^\/+|\/+$/gu, "") : "";
  if (path === "" || path.split("/").includes("..")) throw new Error("cover 必须是工作区相对路径");
  return path;
}

interface CoverImage {
  readonly name: string;
  readonly mime: string;
  readonly data: Uint8Array;
}

async function readCover(realm: WorkspaceRealm, value: unknown): Promise<CoverImage | undefined> {
  if (value === undefined || value === "") return undefined;
  const path = relativePath(value);
  const target = await realm.fs.resolve(path, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, target)) throw new Error("封面不在工作区内");
  const info = await realm.fs.stat(target).catch(() => undefined);
  if (info === undefined || info.type !== "file") throw new Error(`读不到封面：${path}`);
  if ((info.size ?? 0) > MAX_COVER_BYTES) throw new Error("封面超过 5MB");
  const data = await realm.fs.readBytes(target, undefined, MAX_COVER_BYTES);
  const png = data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47;
  const jpeg = data[0] === 0xff && data[1] === 0xd8;
  if (!png && !jpeg) throw new Error("封面只支持 PNG 或 JPEG");
  return { name: png ? "cover.png" : "cover.jpg", mime: png ? "image/png" : "image/jpeg", data };
}

function assertFormat(value: unknown): DeliveryFormat {
  if (!DELIVERY_FORMATS.includes(value as DeliveryFormat)) throw new Error(`format 必须是 ${DELIVERY_FORMATS.join(" / ")}`);
  return value as DeliveryFormat;
}

function assertPlatform(value: unknown): DeliveryPlatform {
  if (!DELIVERY_PLATFORMS.includes(value as DeliveryPlatform)) throw new Error(`platform 必须是 ${DELIVERY_PLATFORMS.join(" / ")}`);
  return value as DeliveryPlatform;
}

async function readText(realm: WorkspaceRealm, path: string): Promise<string | null> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return null;
    const info = await realm.fs.stat(target).catch(() => undefined);
    if (info === undefined || info.type !== "file") return null;
    const bytes = await realm.fs.readBytes(target, undefined, MAX_CHAPTER_BYTES);
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return null;
  }
}

async function listNames(realm: WorkspaceRealm, path: string): Promise<string[]> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return [];
    return (await realm.fs.listDir(target)).map((entry) => entry.name);
  } catch {
    return [];
  }
}

export async function readDeliveryChapters(realm: WorkspaceRealm, bookInput: unknown): Promise<DeliveryChapter[]> {
  const book = normalizeBook(bookInput);
  const names = (await listNames(realm, `${book}/正文`)).filter((name) => name.endsWith(".md"));
  const chapters: DeliveryChapter[] = [];
  for (const name of names.sort((left, right) => (ordinalOf(left) ?? 0) - (ordinalOf(right) ?? 0))) {
    const text = await readText(realm, `${book}/正文/${name}`);
    if (text === null) continue;
    chapters.push({
      ordinal: ordinalOf(name) ?? chapters.length + 1,
      title: name.replace(/\.md$/u, ""),
      path: `${book}/正文/${name}`,
      text,
      chars: text.replace(/\s/gu, "").length
    });
  }
  if (chapters.length === 0) throw new Error(`没有找到可导出的章节：${book}/正文/*.md`);
  const total = chapters.reduce((sum, chapter) => sum + chapter.chars, 0);
  if (total > MAX_TOTAL_CHARS) throw new Error(`正文超过 ${String(MAX_TOTAL_CHARS)} 字，先分卷再导出`);
  return chapters;
}

/** 去掉 markdown 控制符，保留段落与对话；平台纯文本与 EPUB 正文共用。 */
export function plainText(text: string): string {
  return text
    .replace(/\r\n?/gu, "\n")
    .replace(/^#{1,6}\s*/gmu, "")
    .replace(/^>\s?/gmu, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/[*_`>~]/gu, "")
    .replace(/^\s*[-+]\s+/gmu, "")
    .replace(/^\s*\d+\.\s+/gmu, "")
    .replace(/[ \t]+$/gmu, "")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/gu, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&apos;" })[char]!);
}

function paragraphsOf(text: string): string[] {
  return plainText(text).split(/\n{2,}/u).map((paragraph) => paragraph.trim()).filter((paragraph) => paragraph !== "");
}

function epubEntries(book: string, chapters: readonly DeliveryChapter[], cover?: CoverImage, metadata: DeliveryMetadata = {}): ZipEntry[] {
  const encoder = new TextEncoder();
  const text = (value: string): Uint8Array => encoder.encode(value);
  const chapterFiles = chapters.map((chapter, index) => {
    const id = `chap${String(index + 1).padStart(3, "0")}`;
    const body = paragraphsOf(chapter.text).map((paragraph) => `<p>${escapeXml(paragraph)}</p>`).join("\n");
    return {
      id,
      name: `OEBPS/${id}.xhtml`,
      content: `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN">\n<head><meta charset="utf-8"/><title>${escapeXml(chapter.title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>\n<body><h1>${escapeXml(chapter.title)}</h1>\n${body}\n</body></html>\n`
    };
  });
  const nav = `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN">\n<head><meta charset="utf-8"/><title>目录</title></head>\n<body><nav epub:type="toc" id="toc"><h1>目录</h1><ol>${chapterFiles.map((chapter) => `<li><a href="${chapter.name.replace("OEBPS/", "")}">${escapeXml(chapters[chapterFiles.indexOf(chapter)]!.title)}</a></li>`).join("")}</ol></nav></body></html>\n`;
  const coverMeta = cover === undefined ? "" : `<meta name="cover" content="cover-image"/>
`;
  const coverItems = cover === undefined ? "" : `<item id="cover-image" href="images/${cover.name}" media-type="${cover.mime}" properties="cover-image"/>
<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
`;
  const coverSpine = cover === undefined ? "" : `<itemref idref="cover"/>`;
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="book-id">urn:uuid:${escapeXml(`${book}-${chapters.length}`)}</dc:identifier>
<dc:title>${escapeXml(metadata.title ?? book)}</dc:title>
${metadata.author === undefined ? "" : `<dc:creator>${escapeXml(metadata.author)}</dc:creator>
`}${metadata.description === undefined ? "" : `<dc:description>${escapeXml(metadata.description)}</dc:description>
`}<dc:language>${escapeXml(metadata.language ?? "zh-CN")}</dc:language>
<meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d{3}Z$/u, "Z")}</meta>
${coverMeta}</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="css" href="style.css" media-type="text/css"/>
${coverItems}${chapterFiles.map((chapter) => `<item id="${chapter.id}" href="${chapter.name.replace("OEBPS/", "")}" media-type="application/xhtml+xml"/>`).join("\n")}
</manifest>
<spine>${coverSpine}${chapterFiles.map((chapter) => `<itemref idref="${chapter.id}"/>`).join("")}</spine>
</package>
`;
  return [
    { name: "mimetype", data: text("application/epub+zip") },
    { name: "META-INF/container.xml", data: text(`<?xml version="1.0" encoding="utf-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n`) },
    { name: "OEBPS/content.opf", data: text(opf) },
    ...(cover === undefined ? [] : [
      { name: `OEBPS/images/${cover.name}`, data: cover.data },
      { name: "OEBPS/cover.xhtml", data: text(`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN">
<head><meta charset="utf-8"/><title>封面</title></head>
<body><div><img src="images/${escapeXml(cover.name)}" alt="${escapeXml(book)}"/></div></body></html>
`) }
    ]),
    { name: "OEBPS/nav.xhtml", data: text(nav) },
    { name: "OEBPS/style.css", data: text("body { font-family: serif; line-height: 1.75; }\nh1 { font-size: 1.4em; }\np { text-indent: 2em; margin: 0 0 0.6em; }\n") },
    ...chapterFiles.map((chapter) => ({ name: chapter.name, data: text(chapter.content) }))
  ];
}

function docxEntries(book: string, chapters: readonly DeliveryChapter[], metadata: DeliveryMetadata = {}): ZipEntry[] {
  const encoder = new TextEncoder();
  const text = (value: string): Uint8Array => encoder.encode(value);
  const body = chapters.map((chapter, index) => {
    const heading = `<w:p><w:pPr><w:pStyle w:val="Heading1"/>${index === 0 ? "" : "<w:pageBreakBefore/>"}</w:pPr><w:r><w:t xml:space="preserve">${escapeXml(chapter.title)}</w:t></w:r></w:p>`;
    const paragraphs = paragraphsOf(chapter.text).map((paragraph) => `<w:p><w:pPr><w:ind w:firstLineChars="200"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(paragraph)}</w:t></w:r></w:p>`).join("\n");
    return `${heading}\n${paragraphs}`;
  }).join("\n");
  return [
    { name: "[Content_Types].xml", data: text(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`) },
    { name: "_rels/.rels", data: text(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`) },
    { name: "word/document.xml", data: text(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr/></w:body></w:document>`) },
    { name: "word/styles.xml", data: text(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style></w:styles>`) },
    { name: "word/_rels/document.xml.rels", data: text(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`) },
    { name: "docProps/core.xml", data: text(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${escapeXml(metadata.title ?? book)}</dc:title>${metadata.author === undefined ? "" : `<dc:creator>${escapeXml(metadata.author)}</dc:creator>`}${metadata.description === undefined ? "" : `<dc:description>${escapeXml(metadata.description)}</dc:description>`}</cp:coreProperties>`) }
  ];
}

function txtBody(chapters: readonly DeliveryChapter[], metadata: DeliveryMetadata = {}): string {
  const header = [
    metadata.title === undefined && metadata.author === undefined ? "" : `${metadata.title ?? ""}${metadata.author === undefined ? "" : `\n作者：${metadata.author}`}`,
    metadata.description ?? ""
  ].filter((line) => line.trim() !== "").join("\n\n");
  const body = chapters.map((chapter) => `${chapter.title}\n\n${plainText(chapter.text)}`).join("\n\n\n");
  return `${header === "" ? "" : `${header}\n\n\n`}${body}\n`;
}

function markdownLines(chapters: readonly DeliveryChapter[]): DeliveryCheckItem[] {
  const items: DeliveryCheckItem[] = [];
  const markdown = /\*\*|`{3}|^\s*#{1,6}\s|^\s*>\s|!\[[^\]]*\]|\[[^\]]+\]\([^)]+\)/gmu;
  for (const chapter of chapters) {
    if (markdown.test(chapter.text)) {
      items.push({ code: "markdown", status: "fail", message: "正文含 markdown 控制符，平台会原样显示。", chapter: chapter.title });
    }
    const paragraphs = paragraphsOf(chapter.text);
    if (paragraphs[0] !== chapter.title.trim()) {
      items.push({ code: "title-body", status: "fail", message: "正文第一段必须与章名一致，标题和正文要分离。", chapter: chapter.title });
    }
  }
  return items;
}

function checkByPlatform(platform: DeliveryPlatform, chapters: readonly DeliveryChapter[]): DeliveryCheckItem[] {
  const items: DeliveryCheckItem[] = [];
  const ordinals = chapters.map((chapter) => chapter.ordinal).sort((left, right) => left - right);
  for (let index = 1; index < ordinals.length; index += 1) {
    if (ordinals[index] !== ordinals[index - 1]! + 1) {
      items.push({ code: "chapter-gap", status: "fail", message: `章号不连续：第 ${String(ordinals[index - 1])} 章后是第 ${String(ordinals[index])} 章。` });
    }
  }
  for (const chapter of chapters) {
    if (!/^第\s*\d+\s*章/u.test(chapter.title)) {
      items.push({ code: "title-format", status: "fail", message: "章名必须以「第N章」开头。", chapter: chapter.title });
    }
    const min = platform === "fanqie" ? 1200 : platform === "zhihu" ? 800 : 1500;
    const max = platform === "zhihu" ? 12000 : 8000;
    if (chapter.chars < min) items.push({ code: "chapter-short", status: "warn", message: `本章 ${String(chapter.chars)} 字，低于 ${String(min)} 字建议值。`, chapter: chapter.title });
    if (chapter.chars > max) items.push({ code: "chapter-long", status: "warn", message: `本章 ${String(chapter.chars)} 字，超过 ${String(max)} 字建议值。`, chapter: chapter.title });
    const longParagraph = paragraphsOf(chapter.text).find((paragraph) => paragraph.length > 220);
    if (longParagraph !== undefined && platform !== "zhihu") {
      items.push({ code: "paragraph-long", status: "warn", message: "存在超过 220 字的段落，移动端阅读会拥挤。", chapter: chapter.title });
    }
  }
  if (platform === "jjwxc" && chapters.some((chapter) => /["']/u.test(chapter.text))) {
    items.push({ code: "punctuation", status: "warn", message: "正文含直角引号以外的英文引号，晋江排版建议统一中文标点。" });
  }
  if (platform === "zhihu" && chapters.reduce((sum, chapter) => sum + chapter.chars, 0) > 30000) {
    items.push({ code: "zhihu-long", status: "warn", message: "盐选短篇建议 3 万字以内，当前超出，考虑拆分。" });
  }
  return items;
}

export async function checkDeliveryFormat(
  realm: WorkspaceRealm,
  input: { readonly book: unknown; readonly platform: unknown }
): Promise<DeliveryFormatCheck> {
  const book = normalizeBook(input.book);
  const platform = assertPlatform(input.platform);
  const chapters = await readDeliveryChapters(realm, book);
  const items = [...markdownLines(chapters), ...checkByPlatform(platform, chapters)];
  if (items.length === 0) items.push({ code: "clean", status: "pass", message: "没有发现平台格式问题。" });
  const status: DeliveryCheckStatus = items.some((item) => item.status === "fail") ? "fail" : items.some((item) => item.status === "warn") ? "warn" : "pass";
  return {
    schemaVersion: DELIVERY_SCHEMA_VERSION,
    platform,
    platformLabel: PLATFORM_LABELS[platform],
    book,
    status,
    chapters: chapters.length,
    totalChars: chapters.reduce((sum, chapter) => sum + chapter.chars, 0),
    items
  };
}

/** 目标已存在时加 `-2`、`-3` 后缀，绝不覆盖已有产物。 */
async function freeTarget(realm: WorkspaceRealm, store: BinaryFileStore, base: string, extension: string): Promise<string> {
  for (let index = 1; index <= 99; index += 1) {
    const candidate = `${base}${index === 1 ? "" : `-${String(index)}`}.${extension}`;
    const target = await realm.fs.resolve(candidate, { cwd: realm.cwd });
    const info = await realm.fs.stat(target).catch(() => undefined);
    const binary = await store.stat(target).catch(() => undefined);
    if (info === undefined && binary === undefined) return candidate;
  }
  throw new Error(`发布目录里同名产物过多：${base}.${extension}`);
}

export async function exportDelivery(
  realm: WorkspaceRealm,
  input: {
    readonly book: unknown;
    readonly format: unknown;
    readonly platform?: unknown;
    readonly cover?: unknown;
    readonly metadata?: unknown;
    readonly fromChapter?: unknown;
    readonly toChapter?: unknown;
    readonly volume?: unknown;
    readonly confirm: unknown;
  },
  store: BinaryFileStore = hostBinaryFileStore(realm)
): Promise<DeliveryExportResult> {
  if (input.confirm !== true) throw new Error("导出需要 confirm: true");
  const book = normalizeBook(input.book);
  const format = assertFormat(input.format);
  const platform = input.platform === undefined || input.platform === "" ? null : assertPlatform(input.platform);
  const allChapters = await readDeliveryChapters(realm, book);
  const from = input.fromChapter === undefined ? Number.NEGATIVE_INFINITY : Number(input.fromChapter);
  const to = input.toChapter === undefined ? Number.POSITIVE_INFINITY : Number(input.toChapter);
  if (Number.isNaN(from) || Number.isNaN(to) || from > to) throw new Error("fromChapter/toChapter 范围不合法");
  const chapters = allChapters.filter((chapter) => chapter.ordinal >= from && chapter.ordinal <= to);
  if (chapters.length === 0) throw new Error("章节范围里没有可导出的章节");
  const metadata = metadataOf(input.metadata);
  const cover = format === "epub" ? await readCover(realm, input.cover) : undefined;
  const volume = typeof input.volume === "string" && input.volume.trim() !== "" ? input.volume.trim().slice(0, 40) : "";
  if (volume !== "" && /[:*?"<>|]/u.test(volume)) throw new Error("volume 不能包含路径分隔符");
  const base = `${book}/发布/${volume === "" ? "" : `${volume}-`}${book}-${format}`;
  const extension = format === "txt" ? "txt" : format;
  const path = await freeTarget(realm, store, base, extension);
  const target = await realm.fs.resolve(path, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, target)) throw new Error(`${path} 不在工作区内`);
  let bytes: number;
  if (format === "txt") {
    const content = txtBody(chapters, metadata);
    await realm.fs.writeText(target, content, undefined, undefined, realm.sandboxPolicy.resolve({ session: realm.agent.session }));
    bytes = new TextEncoder().encode(content).length;
  } else {
    const entries = format === "epub" ? epubEntries(book, chapters, cover, metadata) : docxEntries(book, chapters, metadata);
    const zipped = zipStore(entries);
    await store.write(target, zipped);
    bytes = zipped.length;
  }
  const check = platform === null ? null : await checkDeliveryFormat(realm, { book, platform });
  return {
    schemaVersion: DELIVERY_SCHEMA_VERSION,
    book,
    format,
    path,
    bytes,
    chapters: chapters.length,
    check
  };
}
