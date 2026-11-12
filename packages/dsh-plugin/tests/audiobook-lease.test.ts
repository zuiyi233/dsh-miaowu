import { FsError } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { AUDIOBOOK_LEASE_FILE } from "../src/services/audiobook-contract.js";
import {
  acquireAudiobookBatchLease,
  audiobookResumeIdle,
  AUDIOBOOK_LEASE_TTL_MS,
  releaseAudiobookBatchLease,
  renewAudiobookBatchLease,
  startAudiobookBatch,
} from "../src/services/audiobook-lease.js";
import { memoryBinaryFileStore } from "../src/services/audiobook-binary.js";
import { recoverAudiobookJobs } from "../src/services/audiobook-jobs.js";
import { memoryRealm, type MemoryRealm } from "./audiobook-fixtures.js";

const NOW = 1_760_000_000_000;

type WorkspaceRealm = MemoryRealm["realm"];

/** 读取租约文档：与被测代码同一读取路径（realm.fs）。 */
async function readLeaseDoc(realm: WorkspaceRealm): Promise<Record<string, unknown> | undefined> {
  const target = await realm.fs.resolve(AUDIOBOOK_LEASE_FILE, { cwd: realm.cwd });
  const info = await realm.fs.stat(target);
  if (info === undefined) return undefined;
  const bytes = await realm.fs.readBytes(target, undefined, 4 * 1_024);
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
}

/** 以 CAS 方式改写租约文档（模拟其他进程接管）。 */
async function writeLeaseDoc(realm: WorkspaceRealm, document: Record<string, unknown>): Promise<void> {
  const target = await realm.fs.resolve(AUDIOBOOK_LEASE_FILE, { cwd: realm.cwd });
  const info = await realm.fs.stat(target);
  if (info === undefined) throw new Error("测试租约文件缺失。");
  await realm.fs.writeText(
    target,
    `${JSON.stringify(document, undefined, 2)}\n`,
    { kind: "replaceIfVersion", version: info.version },
    undefined,
    realm.sandboxPolicy.resolve({ session: realm.agent.session }),
  );
}

interface LeaseSeed {
  /** undefined = 不预置租约文件；null = 预置已释放标记；字符串 = 预置持有方。 */
  readonly holder?: string | null;
  readonly expiresAt?: number;
  readonly raw?: string;
}

function leaseSeedDocument(seed: LeaseSeed): string {
  if (seed.raw !== undefined) return seed.raw;
  return JSON.stringify({
    schemaVersion: 1,
    holder: seed.holder ?? null,
    acquiredAt: seed.holder === undefined || seed.holder === null ? null : NOW - 60_000,
    expiresAt: seed.holder === undefined || seed.holder === null ? null : (seed.expiresAt ?? NOW + 60_000),
  });
}

/** 带预置租约的工作区；`extra` 是其他 seed 文件。 */
function leaseRealm(seed: LeaseSeed, extra: Record<string, string> = {}) {
  const files: Record<string, string> = { ...extra };
  if (seed.raw !== undefined || seed.holder !== undefined) files[AUDIOBOOK_LEASE_FILE] = leaseSeedDocument(seed);
  return memoryRealm(files);
}

describe("批量执行租约", () => {
  it("TTL 是具名常量 30 分钟（按单章最大时长推导，推导注释在定义处）", () => {
    expect(AUDIOBOOK_LEASE_TTL_MS).toBe(30 * 60 * 1_000);
  });

  it("acquire 写入租约文档：holder、acquiredAt 与 expiresAt=now+TTL", async () => {
    const { realm } = leaseRealm({});

    const lease = await acquireAudiobookBatchLease(realm, NOW, { holder: "proc-a" });

    expect(lease).toEqual({ holder: "proc-a", expiresAt: NOW + AUDIOBOOK_LEASE_TTL_MS });
    const document = await readLeaseDoc(realm);
    expect(document).toMatchObject({ schemaVersion: 1, holder: "proc-a", acquiredAt: NOW, expiresAt: NOW + AUDIOBOOK_LEASE_TTL_MS });
    await releaseAudiobookBatchLease(realm, lease);
  });

  it("同进程批次槽内时 acquire 409；释放后可重新获取；自持残留可续期获取", async () => {
    const { realm } = leaseRealm({});
    const first = await acquireAudiobookBatchLease(realm, NOW, { holder: "proc-a" });

    await expect(acquireAudiobookBatchLease(realm, NOW, { holder: "proc-b" }))
      .rejects.toMatchObject({ status: 409 });
    await releaseAudiobookBatchLease(realm, first);

    const again = await acquireAudiobookBatchLease(realm, NOW + 1_000, { holder: "proc-b" });
    expect(again.holder).toBe("proc-b");
    await releaseAudiobookBatchLease(realm, again);

    // 模拟释放写盘失败留下的自持租约：槽已清，同 holder 再次获取走续期路径。
    await writeLeaseDoc(realm, { schemaVersion: 1, holder: "proc-a", acquiredAt: NOW, expiresAt: NOW + 600_000 });
    const resumed = await acquireAudiobookBatchLease(realm, NOW + 2_000, { holder: "proc-a" });
    expect(resumed.expiresAt).toBe(NOW + 2_000 + AUDIOBOOK_LEASE_TTL_MS);
    await releaseAudiobookBatchLease(realm, resumed);
  });

  it("他人持有且未过期时 409，文案带持有方与剩余秒数", async () => {
    const { realm } = leaseRealm({ holder: "proc-a", expiresAt: NOW + 600_000 });

    await expect(acquireAudiobookBatchLease(realm, NOW, { holder: "proc-b" }))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining("proc-a") });
    await expect(acquireAudiobookBatchLease(realm, NOW, { holder: "proc-b" }))
      .rejects.toMatchObject({ message: expect.stringContaining("600") });
  });

  it("过期租约可接管，释放与损坏文档也可直接获取", async () => {
    const expired = leaseRealm({ holder: "proc-a", expiresAt: NOW });
    const taken = await acquireAudiobookBatchLease(expired.realm, NOW + 1, { holder: "proc-b" });
    expect(taken.holder).toBe("proc-b");
    expect((await readLeaseDoc(expired.realm))?.["holder"]).toBe("proc-b");
    await releaseAudiobookBatchLease(expired.realm, taken);

    const released = leaseRealm({ holder: null });
    const acquired = await acquireAudiobookBatchLease(released.realm, NOW, { holder: "proc-b" });
    expect(acquired.holder).toBe("proc-b");
    await releaseAudiobookBatchLease(released.realm, acquired);

    const broken = leaseRealm({ raw: "{broken" });
    const recovered = await acquireAudiobookBatchLease(broken.realm, NOW, { holder: "proc-c" });
    expect(recovered.holder).toBe("proc-c");
    await releaseAudiobookBatchLease(broken.realm, recovered);
  });

  it("CAS 竞争两次都失败时 409，不无限重试", async () => {
    const { realm } = leaseRealm({ holder: null });
    // 恒定版本冲突：模拟另一进程在每次读取后抢先写回。
    realm.fs.writeText = async () => {
      throw new FsError("版本已过期", "FS_STALE_VERSION");
    };

    await expect(acquireAudiobookBatchLease(realm, NOW, { holder: "proc-a" }))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining("竞争") });
  });

  it("release 写空标记且幂等；不覆盖已被他人接管的租约", async () => {
    const { realm } = leaseRealm({});
    const lease = await acquireAudiobookBatchLease(realm, NOW, { holder: "proc-a" });

    await releaseAudiobookBatchLease(realm, lease);
    expect(await readLeaseDoc(realm)).toMatchObject({ holder: null, expiresAt: null });
    await expect(releaseAudiobookBatchLease(realm, lease)).resolves.toBeUndefined();

    // 接管后原持有方的释放不能覆盖对方的租约。
    const second = await acquireAudiobookBatchLease(realm, NOW + 1_000, { holder: "proc-b" });
    await writeLeaseDoc(realm, { schemaVersion: 1, holder: "proc-other", acquiredAt: NOW, expiresAt: NOW + 600_000 });
    await releaseAudiobookBatchLease(realm, second);
    expect((await readLeaseDoc(realm))?.["holder"]).toBe("proc-other");
    await releaseAudiobookBatchLease(realm, { holder: "proc-other", expiresAt: NOW + 600_000 });
  });

  it("renew 续期推后过期时间；租约被接管后返回 false", async () => {
    const { realm } = leaseRealm({});
    const lease = await acquireAudiobookBatchLease(realm, NOW, { holder: "proc-a" });

    await expect(renewAudiobookBatchLease(realm, lease, NOW + 1_000)).resolves.toBe(true);
    expect((await readLeaseDoc(realm))?.["expiresAt"]).toBe(NOW + 1_000 + AUDIOBOOK_LEASE_TTL_MS);

    await writeLeaseDoc(realm, { schemaVersion: 1, holder: "proc-other", acquiredAt: NOW, expiresAt: NOW + 600_000 });
    await expect(renewAudiobookBatchLease(realm, lease, NOW + 2_000)).resolves.toBe(false);
    expect((await readLeaseDoc(realm))?.["holder"]).toBe("proc-other");
    await releaseAudiobookBatchLease(realm, { holder: "proc-other", expiresAt: NOW + 600_000 });
  });
});

describe("后台批次执行", () => {
  const clock = { now: () => NOW };

  it("批次在 setImmediate 后逐章执行，结束释放租约并清槽；空批次不获取租约", async () => {
    const { realm, writes } = leaseRealm({});
    const runs: string[] = [];
    await startAudiobookBatch(realm, clock, [
      { jobId: "job-1", chapter: "第一章" },
      { jobId: "job-2", chapter: "第二章" },
    ], {
      run: async (_realm, jobId) => {
        runs.push(jobId);
        return undefined;
      },
    });
    // 请求返回时机尚未执行任何章节（setImmediate 让出响应周期）。
    expect(runs).toEqual([]);

    await audiobookResumeIdle(realm);
    expect(runs).toEqual(["job-1", "job-2"]);
    expect((await readLeaseDoc(realm))?.["holder"]).toBeNull();
    // 槽已清：同工作区可以立刻启动下一批。
    await expect(acquireAudiobookBatchLease(realm, NOW, { holder: "proc-x" })).resolves.toMatchObject({ holder: "proc-x" });
    await releaseAudiobookBatchLease(realm, { holder: "proc-x", expiresAt: NOW + AUDIOBOOK_LEASE_TTL_MS });

    const empty: string[] = [];
    const writesBeforeEmpty = writes.length;
    await startAudiobookBatch(realm, clock, [], { run: async () => { empty.push("x"); } });
    expect(empty).toEqual([]);
    expect(writes.length).toBe(writesBeforeEmpty);
  });

  it("同进程批次活动时第二个批次 409，且该 409 不启动任何章节", async () => {
    const { realm } = leaseRealm({});
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const runs: string[] = [];
    const first = startAudiobookBatch(realm, clock, [{ jobId: "job-1", chapter: "第一章" }], {
      run: async (_realm, jobId) => {
        runs.push(jobId);
        await firstGate;
        return undefined;
      },
    });
    // 等 acquire 结算（批次槽已占用）后再发第二个批次，排除同步段竞态。
    await first;

    try {
      await expect(startAudiobookBatch(realm, clock, [{ jobId: "job-2", chapter: "第二章" }], {
        run: async () => undefined,
      })).rejects.toMatchObject({ status: 409 });
    } finally {
      releaseFirst();
    }
    await audiobookResumeIdle(realm);
    expect(runs).toEqual(["job-1"]);
  });

  it("续租被其他进程接管后中止剩余章节，防止双跑", async () => {
    const { realm } = leaseRealm({});
    const runs: string[] = [];
    const started = startAudiobookBatch(realm, clock, [
      { jobId: "job-1", chapter: "第一章" },
      { jobId: "job-2", chapter: "第二章" },
      { jobId: "job-3", chapter: "第三章" },
    ], {
      run: async (targetRealm, jobId) => {
        runs.push(jobId);
        // 第二章执行期间模拟另一进程接管租约；第二章跑完后续租失败，第三章不再执行。
        if (jobId === "job-2") {
          await writeLeaseDoc(targetRealm, { schemaVersion: 1, holder: "proc-other", acquiredAt: NOW, expiresAt: NOW + 600_000 });
        }
        return undefined;
      },
    });
    await started;
    await audiobookResumeIdle(realm);
    expect(runs).toEqual(["job-1", "job-2"]);
    expect((await readLeaseDoc(realm))?.["holder"]).toBe("proc-other");
    await releaseAudiobookBatchLease(realm, { holder: "proc-other", expiresAt: NOW + 600_000 });
  });

  it("他人持有租约时恢复请求直接 409，不进入扫描", async () => {
    const { realm } = leaseRealm({ holder: "proc-a", expiresAt: NOW + 600_000 });
    await expect(recoverAudiobookJobs(realm, {
      tts: { synthesize: () => Promise.reject(new Error("不应调用 TTS")) },
      binary: memoryBinaryFileStore(),
      now: () => NOW,
      env: {},
    })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("proc-a") });
    await audiobookResumeIdle(realm);
    await releaseAudiobookBatchLease(realm, { holder: "proc-a", expiresAt: NOW + 600_000 });
  });
});
