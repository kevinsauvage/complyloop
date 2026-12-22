import { describe, expect, it } from "vitest";

import { safeCallbackUrl } from "./callback-url";

describe("safeCallbackUrl", () => {
  it("passes internal paths through", () => {
    expect(safeCallbackUrl("/dashboard/findings")).toBe("/dashboard/findings");
    expect(safeCallbackUrl("/")).toBe("/");
  });

  it("rejects protocol-relative and backslash open redirects", () => {
    expect(safeCallbackUrl("//evil.com")).toBe("/projects");
    expect(safeCallbackUrl("/\\evil.com")).toBe("/projects");
  });

  it("keeps the query and normalizes to what the browser will request", () => {
    expect(safeCallbackUrl("/projects/p1/findings?status=open")).toBe(
      "/projects/p1/findings?status=open",
    );
    expect(safeCallbackUrl("/%2F/evil.com")).toBe("/%2F/evil.com");
  });

  it("rejects paths that a URL parser turns into another host", () => {
    for (const value of [
      "/\t/evil.com",
      "/.//evil.com",
      "/a/..//evil.com",
      "/\n\\evil.com",
    ]) {
      expect(safeCallbackUrl(value)).toBe("/projects");
    }
  });

  it("rejects non-absolute and non-string values", () => {
    expect(safeCallbackUrl("https://evil.com")).toBe("/projects");
    expect(safeCallbackUrl("dashboard")).toBe("/projects");
    expect(safeCallbackUrl(undefined)).toBe("/projects");
  });
});
