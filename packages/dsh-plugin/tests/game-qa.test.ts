import { describe, expect, it } from "vitest";
import { summarizeGameQa } from "../src/workspace-route.js";

/** 样例:knowledge 示例已随上游 v0.1.23 停止随包(金瓶梅 verification.json 不在仓库),改为内联同构样例(schema v3,六项全 PASS,证据指向 run 级清单)。 */
const sample: unknown = {
  status: "PASS",
  checks: { launch: "PASS", render: "PASS", input: "PASS", coreLoop: "PASS", outcome: "PASS", restart: "PASS" },
  completeRun: { id: "sample-galgame-2026-11", evidence: "qa/evidence/run.json" }
};

describe("summarizeGameQa", () => {
  it("解析样例:verdict PASS、六项检查、证据指向 run 级 evidence", () => {
    const qa = summarizeGameQa(sample);
    expect(qa.present).toBe(true);
    expect(qa.verdict).toBe("PASS");
    expect(qa.checks).toHaveLength(6);
    expect(qa.checks?.map((check) => check.id)).toEqual(["launch", "render", "input", "coreLoop", "outcome", "restart"]);
    for (const check of qa.checks ?? []) {
      expect(check.status).toBe("PASS");
      // checks 本身只是状态字符串,逐项证据统一指向 completeRun.evidence,不伪造。
      expect(check.evidence).toContain("qa/evidence/run.json");
    }
  });

  it("宽容缺失:字段缺失不报错,present=false", () => {
    expect(summarizeGameQa(undefined)).toEqual({ present: false });
    expect(summarizeGameQa(null)).toEqual({ present: false });
    expect(summarizeGameQa("not-json")).toEqual({ present: false });
    expect(summarizeGameQa([])).toEqual({ present: false });
    expect(summarizeGameQa({})).toEqual({ present: false });
    expect(summarizeGameQa({ status: "UNKNOWN", checks: {} })).toEqual({ present: false });
    // 有 verdict 但缺 checks:六项记为 NOT_RUN,仍 present。
    const partial = summarizeGameQa({ status: "FAIL" });
    expect(partial.present).toBe(true);
    expect(partial.verdict).toBe("FAIL");
    expect(partial.checks).toHaveLength(6);
    expect(partial.checks?.every((check) => check.status === "NOT_RUN")).toBe(true);
  });

  it("缺 evidence 路径时证据文本显式说明,不伪造", () => {
    const qa = summarizeGameQa({ status: "PASS", checks: { launch: "PASS" } });
    expect(qa.present).toBe(true);
    expect(qa.checks?.[0]?.evidence).toContain("未记录 evidence 路径");
    expect(qa.checks?.[1]?.status).toBe("NOT_RUN");
  });

  it("透传新鲜度 binding,不伪造", () => {
    expect(summarizeGameQa({ status: "PASS" }, "STALE").binding).toBe("STALE");
    expect(summarizeGameQa({ status: "PASS" }).binding).toBeUndefined();
    expect(summarizeGameQa(undefined, "CURRENT")).toEqual({ present: false });
  });
});
