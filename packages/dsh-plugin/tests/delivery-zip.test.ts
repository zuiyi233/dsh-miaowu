import { describe, expect, it } from "vitest";
import { crc32, readZipStore, zipStore } from "../src/services/delivery-zip.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

describe("store-only zip", () => {
  it("writes and reads entries without compression", () => {
    const zipped = zipStore([
      { name: "mimetype", data: encoder.encode("application/epub+zip") },
      { name: "META-INF/container.xml", data: encoder.encode("<container/>") }
    ]);
    const entries = readZipStore(zipped);
    expect(entries.map((entry) => entry.name)).toEqual(["mimetype", "META-INF/container.xml"]);
    expect(decoder.decode(entries[0]!.data)).toBe("application/epub+zip");
    expect(zipped[0]).toBe(0x50);
    expect(zipped[1]).toBe(0x4b);
  });

  it("computes the standard CRC32", () => {
    expect(crc32(encoder.encode("123456789"))).toBe(0xcbf43926);
  });

  it("rejects unsafe entry names", () => {
    expect(() => zipStore([{ name: "../x", data: new Uint8Array() }])).toThrow(/不合法/u);
    expect(() => zipStore([{ name: "a\\b", data: new Uint8Array() }])).toThrow(/不合法/u);
    expect(() => zipStore([])).toThrow(/至少/u);
  });
});
