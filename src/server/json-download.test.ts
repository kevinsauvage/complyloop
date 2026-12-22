import { describe, expect, it } from "vitest";

import { jsonDownload } from "./json-download";

describe("jsonDownload", () => {
  it("streams a large export in pieces that add up to the same JSON", async () => {
    const payload = {
      name: 'Shop "é"',
      nothing: undefined,
      none: [],
      nested: { a: [1, null] },
      evidence: Array.from({ length: 5_000 }, (_, n) => ({
        id: `e${n}`,
        summary: "x".repeat(1_000),
      })),
    };
    const response = jsonDownload(payload, "export.json");
    let chunks = 0;
    let largest = 0;
    let text = "";
    const decoder = new TextDecoder();
    for await (const chunk of response.body!) {
      chunks += 1;
      largest = Math.max(largest, chunk.byteLength);
      text += decoder.decode(chunk, { stream: true });
    }
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(payload)));
    expect(chunks).toBeGreaterThan(10);
    expect(largest).toBeLessThan(1_000_000);
  });

  it("writes an empty object", async () => {
    expect(await jsonDownload({}, "x.json").json()).toEqual({});
  });
});
