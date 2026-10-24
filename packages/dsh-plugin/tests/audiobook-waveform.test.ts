import { describe, expect, it } from "vitest";
import { memoryBinaryFileStore } from "../src/services/audiobook-binary.js";
import { segmentAudioPath, ttsCacheKey } from "../src/services/audiobook-cache.js";
import { AUDIOBOOK_WAVEFORM_ROOT } from "../src/services/audiobook-contract.js";
import type { CommandResult, CommandRunner } from "../src/services/audiobook-export.js";
import { pcmS16lePeaks, segmentWaveform, waveformBuckets } from "../src/services/audiobook-waveform.js";
import { memoryRealm } from "./audiobook-fixtures.js";

const KEY = "e".repeat(64);

function pcmBytes(samples: readonly number[]): Uint8Array {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  samples.forEach((sample, index) => { view.setInt16(index * 2, sample, true); });
  return new Uint8Array(buffer);
}

function runnerWith(binary: ReturnType<typeof memoryBinaryFileStore>, output: Uint8Array): CommandRunner & { readonly calls: readonly (readonly string[])[] } {
  const calls: string[][] = [];
  return {
    calls,
    run: async (command: string, args: readonly string[]): Promise<CommandResult> => {
      calls.push([command, ...args]);
      if (output.byteLength > 0) {
        // 测试里 processPath 就是工作区展示路径，直接写进内存二进制存储。
        binary.files.set(String(args.at(-1)), output);
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  };
}

describe("pcmS16lePeaks", () => {
  it("按桶取绝对值最大样本并归一化到 0–1", () => {
    const peaks = pcmS16lePeaks(pcmBytes([0, 32_767, -32_768, 1_000]), 2);
    expect(peaks).toHaveLength(2);
    expect(peaks[0]).toBeCloseTo(32_767 / 32_768, 6);
    expect(peaks[1]).toBe(1);
  });

  it("空输入、奇数尾字节与桶数夹取", () => {
    expect(pcmS16lePeaks(new Uint8Array(), 4)).toEqual([0, 0, 0, 0]);
    expect(pcmS16lePeaks(new Uint8Array([0xff]), 3)).toEqual([0, 0, 0]);
    expect(pcmS16lePeaks(pcmBytes([100, 200, 300]), 0)).toHaveLength(1);
    expect(pcmS16lePeaks(pcmBytes([100, 200, 300]), 9_999)).toHaveLength(512);
    expect(waveformBuckets(undefined)).toBe(96);
    expect(waveformBuckets(64)).toBe(64);
  });

  it("采样点少于桶数时仍返回 N 个有界峰值", () => {
    const peaks = pcmS16lePeaks(pcmBytes([-16_384]), 4);
    expect(peaks).toHaveLength(4);
    expect(peaks.every((peak) => peak >= 0 && peak <= 1)).toBe(true);
    expect(peaks[0]).toBeCloseTo(0.5, 6);
  });
});

describe("segmentWaveform", () => {
  it("解码 PCM 生成波形并写入内容寻址缓存，第二次不再起 ffmpeg", async () => {
    const state = memoryRealm();
    const binary = memoryBinaryFileStore();
    const cacheKey = ttsCacheKey({
      baseUrl: "https://api.example.com/v1",
      model: "tts-1",
      voice: "alloy",
      speed: 1,
      responseFormat: "mp3",
      text: "你好。",
    });
    binary.files.set(segmentAudioPath(cacheKey, "mp3"), new Uint8Array([1, 2]));
    const pcm = pcmBytes([0, 32_000, -32_000, 0]);
    const runner = runnerWith(binary, pcm);

    const waveform = await segmentWaveform(state.realm, { binary, runner }, {
      cacheKey,
      extension: "mp3",
      segmentId: "s-1",
      buckets: 2,
    });

    expect(waveform.segmentId).toBe("s-1");
    expect(waveform.peaks).toHaveLength(2);
    expect(waveform.sampleRate).toBe(8_000);
    expect(waveform.durationMs).toBe(Math.round(4 / 8_000 * 1_000));
    expect(state.read(`${AUDIOBOOK_WAVEFORM_ROOT}/${cacheKey}.json`)).toBeDefined();
    // 解码一次；波形命中缓存后第二次不再起 ffmpeg。
    expect(runner.calls).toHaveLength(1);

    const cached = await segmentWaveform(state.realm, { binary, runner }, {
      cacheKey,
      extension: "mp3",
      segmentId: "s-2",
      buckets: 2,
    });
    expect(cached.segmentId).toBe("s-2");
    expect(runner.calls).toHaveLength(1);
  });

  it("缓存音频缺失返回 409，ffmpeg 失败返回 500，绝不返回假波形", async () => {
    const state = memoryRealm();
    const binary = memoryBinaryFileStore();
    const runner: CommandRunner = { run: async (): Promise<CommandResult> => ({ code: 1, stdout: "", stderr: "bad" }) };

    await expect(segmentWaveform(state.realm, { binary, runner }, {
      cacheKey: KEY,
      extension: "mp3",
      segmentId: "s-1",
    })).rejects.toMatchObject({ status: 409 });

    binary.files.set(segmentAudioPath(KEY, "mp3"), new Uint8Array([1]));
    await expect(segmentWaveform(state.realm, { binary, runner }, {
      cacheKey: KEY,
      extension: "mp3",
      segmentId: "s-1",
    })).rejects.toMatchObject({ status: 500 });
    expect(state.read(`${AUDIOBOOK_WAVEFORM_ROOT}/${KEY}.json`)).toBeUndefined();
  });
});
