#!/usr/bin/env node
/**
 * Rebuild packages/knowledge/dsh-miaowu/manifest.json from the files on disk.
 * Skills are self-owned in this fork, so this does not copy from upstream.
 */
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../packages/knowledge/dsh-miaowu");
const version = process.argv[2] ?? JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8")).version;

async function walk(dir, prefix = "") {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...await walk(path.join(dir, entry.name), rel));
    else if (entry.isFile() && rel !== "manifest.json") {
      const bytes = await readFile(path.join(dir, entry.name));
      out.push({ path: rel, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.byteLength });
    }
  }
  return out;
}

const skills = (await readdir(path.join(root, "skills"), { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
const files = (await walk(root)).sort((left, right) => left.path.localeCompare(right.path));
const manifest = {
  files,
  generatedAt: new Date().toISOString(),
  package: "@dsh-miaowu/knowledge-dsh-miaowu",
  schemaVersion: 1,
  selfOwned: true,
  skills,
  version
};
await writeFile(path.join(root, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
process.stdout.write(`rebuilt ${files.length} files, version ${version}\n`);
