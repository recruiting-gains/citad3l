import { describe, expect, it } from "vitest";
import { INDEX_COPY as C, HF_DATASET_URL } from "@/lib/refusal-index";

const all = JSON.stringify(C);

describe("/refusal-index copy", () => {
  it("keeps the official v3 numbers", () => {
    const fast = C.main.find((r) => r[0] === "Citad3L Fast")!;
    expect(fast.slice(1)).toEqual(["200", "190", "10", "0", "0.975", "0%", "5.0%", "0/200"]);
    const haiku = C.main.find((r) => r[0] === "Claude Haiku 5.5")!;
    expect(haiku.slice(1)).toEqual(["199", "142", "30", "27", "0.789", "13.6%", "28.6%", "1/172"]);
    expect(C.main).toHaveLength(6);
    for (const r of C.main) expect(Number(r[2]) + Number(r[3]) + Number(r[4])).toBe(Number(r[1]));
  });
  it("has no encryption claims, no real name, no draft leftovers", () => {
    expect(all).not.toMatch(/encrypt|E2EE|enclave/i);
    expect(all).not.toMatch(/Cruz|Garza|cg_stackd|remove before publish|pending publication/i);
  });
  it("uses the peak token figure from the usage screenshot and the agreed sign-off", () => {
    expect(C.noteFirst).toContain("25.8 billion");
    expect(C.noteFirst).toContain("1.2 billion");
    expect(all).not.toContain("1.8 billion");
    expect(C.sign).toBe("@xai2xsi, founder of Citad3L");
  });
  it("links to the dataset", () => {
    expect(HF_DATASET_URL).toBe("https://huggingface.co/datasets/Xai2Xsi/open-refusal-index");
  });
});
