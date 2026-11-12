import { FsError } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import {
  appendAudiobookAudit,
  audiobookAuditAppendFailures,
  readAudiobookAudit,
  summarizeAudit,
} from "../src/services/audiobook-audit.js";
import { AUDIOBOOK_AUDIT_FILE, type AudiobookAuditRecord } from "../src/services/audiobook-contract.js";
import { memoryRealm } from "./audiobook-fixtures.js";

const NOW = 1_760_000_000_000;

function record(overrides: Partial<AudiobookAuditRecord> = {}): AudiobookAuditRecord {
  return {
    jobId: overrides.jobId ?? "job-1",
    chapter: overrides.chapter ?? "第0001章_开篇",
    event: overrides.event ?? "created",
    model: overrides.model ?? "tts-1",
    voice: overrides.voice ?? "alloy",
    chars: overrides.chars ?? 6,
    cacheHits: overrides.cacheHits ?? 0,
    requests: overrides.requests ?? 1,
    estimatedCost: overrides.estimatedCost ?? 0.0001,
    actualRequests: overrides.actualRequests ?? 1,
    at: overrides.at ?? NOW,
  };
}

describe("审计追加失败计数", () => {
  it("追加失败逐条计入 appendFailures，失败的记录不落盘，队列继续推进", async () => {
    const { realm } = memoryRealm({ [AUDIOBOOK_AUDIT_FILE]: `${JSON.stringify(record())}\n` });
    const inner = realm.fs.writeText.bind(realm.fs);
    let staleWrites = 0;
    realm.fs.writeText = async (...args: Parameters<typeof inner>) => {
      staleWrites += 1;
      // 前两次模拟 CAS 冲突：读到的版本在写回时已被其他执行改走。
      if (staleWrites <= 2) throw new FsError("版本已过期", "FS_STALE_VERSION");
      return await inner(...args);
    };
    const before = audiobookAuditAppendFailures();

    await expect(appendAudiobookAudit(realm, record({ jobId: "job-2", event: "completed" })))
      .rejects.toMatchObject({ status: 409 });
    await expect(appendAudiobookAudit(realm, record({ jobId: "job-3", event: "completed" })))
      .rejects.toMatchObject({ status: 409 });

    const view = await readAudiobookAudit(realm, 50);
    expect(view.summary.appendFailures).toBe(before + 2);
    expect(view.summary.records).toBe(1);

    // 第三次写入不再失败：best-effort 语义下后续追加照常落盘，计数不再增长。
    await appendAudiobookAudit(realm, record({ jobId: "job-4", event: "completed" }));
    const after = await readAudiobookAudit(realm, 50);
    expect(after.summary.appendFailures).toBe(before + 2);
    expect(after.summary.records).toBe(2);
    expect(after.records.some((entry) => entry.jobId === "job-4")).toBe(true);
  });

  it("summarizeAudit 透传 appendFailures，其余汇总口径不变", () => {
    const summary = summarizeAudit(
      [record(), record({ jobId: "job-2", event: "completed", at: NOW + 1 })],
      7,
    );
    expect(summary.appendFailures).toBe(7);
    expect(summary.records).toBe(2);
    expect(summary.events.created).toBe(1);
    expect(summary.events.completed).toBe(1);
  });
});
