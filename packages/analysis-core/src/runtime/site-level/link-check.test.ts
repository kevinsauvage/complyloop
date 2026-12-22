import { Readable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { brokenLinkFindingsForUrls, containStrayErrors } from "./link-check";

const checkMock = vi.fn();

vi.mock("linkinator", () => ({
  LinkState: {
    OK: "OK",
    BROKEN: "BROKEN",
    SKIPPED: "SKIPPED",
  },
  check: (...args: unknown[]) => checkMock(...args),
}));

vi.mock("../url-safety.js", () => ({
  assertSafeRuntimeUrl: vi.fn(async () => undefined),
}));

describe("brokenLinkFindingsForUrls", () => {
  it("returns broken same-origin link findings for a preview route", async () => {
    checkMock.mockResolvedValue({
      passed: false,
      links: [
        {
          url: "https://app.example/missing",
          state: "BROKEN",
          status: 404,
          parent: "https://app.example/",
          displayText: "Help",
        },
        {
          url: "https://other.example/page",
          state: "BROKEN",
          status: 404,
          parent: "https://app.example/",
        },
        {
          url: "https://app.example/ok",
          state: "OK",
          status: 200,
          parent: "https://app.example/",
        },
      ],
    });

    const { findings } = await brokenLinkFindingsForUrls([
      "https://app.example/",
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.checkId).toBe("broken-link");
    expect(findings[0]?.reason).toContain("404");
    expect(findings[0]?.location).toMatchObject({
      kind: "dom",
      url: "https://app.example/",
    });
  });

  it("seeds the sitemap page and reports its broken links as sitemap findings", async () => {
    checkMock.mockResolvedValue({
      passed: false,
      links: [
        {
          url: "https://app.example/gone",
          state: "BROKEN",
          status: 404,
          parent: "https://app.example/plan-du-site",
        },
      ],
    });

    const { findings } = await brokenLinkFindingsForUrls(
      ["https://app.example/"],
      {
        snapshots: [
          {
            url: "https://app.example/",
            sitemapHref: "/plan-du-site#top",
            elementIds: [],
            fragmentLinks: [],
          } as never,
        ],
      },
    );
    expect(checkMock.mock.calls[0]?.[0]).toMatchObject({
      path: ["https://app.example/plan-du-site", "https://app.example/"],
    });
    expect(findings.map((finding) => finding.checkId).sort()).toEqual([
      "broken-link",
      "sitemap-links",
    ]);
  });

  it("flags broken same-page fragment links from snapshots", async () => {
    checkMock.mockResolvedValue({ passed: true, links: [] });

    const { findings } = await brokenLinkFindingsForUrls(
      ["https://app.example/"],
      {
        snapshots: [
          {
            url: "https://app.example/",
            title: "Home",
            htmlLang: "en",
            elementIds: ["intro"],
            fragmentLinks: [{ href: "#missing", label: "Skip" }],
            navLinks: [],
            helpLinks: [],
            searchInputs: [],
            sitemapLinks: [],
            formFields: [],
            landmarkRoles: [],
          },
        ],
      },
    );

    expect(findings).toHaveLength(1);
    expect(findings[0]?.checkId).toBe("broken-link");
    expect(findings[0]?.reason).toContain("fragment target missing");
  });

  it("counts a link once, and keeps the first pass apart from the page quota", async () => {
    checkMock.mockReset();
    checkMock.mockImplementation(
      async (options: { linksToSkip: (url: string) => Promise<boolean> }) => {
        for (const path of ["a/", "a/", "a/#top", "b?x=1"]) {
          await options.linksToSkip(`https://app.example/${path}`);
        }
        return {
          passed: true,
          links: [
            { url: "https://app.example/", state: "OK" },
            { url: "https://app.example/a/", state: "OK" },
          ],
        };
      },
    );
    const { crawl } = await brokenLinkFindingsForUrls(
      ["https://app.example/"],
      { recurse: true, maxUrls: 2 },
    );
    expect(checkMock.mock.calls.map(([options]) => options.recurse)).toEqual([
      false,
      true,
    ]);
    expect(crawl.complete).toBe(true);
    expect(crawl.truncated).toBe(true);
    expect([...crawl.reached]).toEqual(["/", "/a"]);
    expect([...crawl.unchecked]).toEqual(["/b?x=1"]);
  });

  it("is incomplete when an audited page did not answer", async () => {
    checkMock.mockReset();
    checkMock.mockResolvedValue({
      passed: true,
      links: [{ url: "https://app.example/", state: "OK" }],
    });
    const { crawl } = await brokenLinkFindingsForUrls([
      "https://app.example/",
      "https://app.example/slow",
    ]);
    expect(crawl.complete).toBe(false);
    expect([...crawl.read]).toEqual(["/"]);
  });

  it("treats a page that answers 500 as cutting the crawl short", async () => {
    checkMock.mockResolvedValueOnce({
      passed: false,
      links: [{ url: "https://app.example/", state: "BROKEN", status: 500 }],
    });
    const { crawl } = await brokenLinkFindingsForUrls(["https://app.example/"]);
    expect(crawl.truncated).toBe(true);
    expect([...crawl.visited]).toEqual(["/"]);
    expect([...crawl.reached]).toEqual([]);
  });

  it.each([undefined, 0, 401, 403, 429])(
    "does not call a link broken when the site answers %s",
    async (status) => {
      checkMock.mockResolvedValueOnce({
        passed: false,
        links: [
          {
            url: "https://app.example/busy",
            parent: "https://app.example/",
            state: "BROKEN",
            status,
          },
        ],
      });
      const { findings, crawl } = await brokenLinkFindingsForUrls([
        "https://app.example/",
      ]);
      expect(findings).toEqual([]);
      expect(crawl.truncated).toBe(true);
      // Neither a pass nor proof that an earlier finding is fixed.
      expect(crawl.complete).toBe(false);
      expect([...crawl.unchecked]).toEqual(["/busy"]);
    },
  );

  it("bounds the recursive crawl with a timeout, concurrency, and URL quota", async () => {
    checkMock.mockClear();
    checkMock.mockResolvedValue({ passed: true, links: [] });

    await brokenLinkFindingsForUrls(["https://app.example/"], {
      recurse: true,
      maxUrls: 3,
    });

    expect(checkMock).toHaveBeenCalledTimes(2);
    const checkOptions = checkMock.mock.calls[1]?.[0] as {
      recurse: boolean;
      timeout: number;
      concurrency: number;
      linksToSkip: (linkUrl: string) => Promise<boolean>;
    };
    expect(checkOptions.recurse).toBe(true);
    // A hanging preview page must fail fast instead of stalling the scan.
    expect(checkOptions.timeout).toBeGreaterThan(0);
    expect(checkOptions.concurrency).toBeGreaterThan(0);

    // Seed (1) + two accepted links reach the quota of 3; the rest skip.
    await expect(
      checkOptions.linksToSkip("https://app.example/a"),
    ).resolves.toBe(false);
    await expect(
      checkOptions.linksToSkip("https://app.example/b"),
    ).resolves.toBe(false);
    await expect(
      checkOptions.linksToSkip("https://app.example/c"),
    ).resolves.toBe(true);
    await expect(
      checkOptions.linksToSkip("https://other.example/"),
    ).resolves.toBe(true);
  });

  it("skips malformed fragment encodings without losing other findings", async () => {
    checkMock.mockResolvedValue({ passed: true, links: [] });

    const { findings } = await brokenLinkFindingsForUrls(
      ["https://app.example/"],
      {
        snapshots: [
          {
            url: "https://app.example/",
            title: "Home",
            htmlLang: "en",
            elementIds: ["intro"],
            fragmentLinks: [
              { href: "#%zz", label: "Broken" },
              { href: "#missing", label: "Skip" },
            ],
            navLinks: [],
            helpLinks: [],
            searchInputs: [],
            sitemapLinks: [],
            formFields: [],
            landmarkRoles: [],
          },
        ],
      },
    );

    expect(findings).toHaveLength(1);
    expect(findings[0]?.reason).toContain("fragment target missing");
  });
});

describe("proxy environment", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is restored after a crawl, but kept when a crawl fails while it may still run", async () => {
    vi.stubEnv("https_proxy", "http://before.test");
    const during: Array<string | undefined> = [];
    checkMock.mockImplementationOnce(async () => {
      during.push(process.env.https_proxy);
      return { passed: true, links: [] };
    });
    await brokenLinkFindingsForUrls(["https://app.example/"]);
    expect(during[0]).toMatch(/^http:\/\/127\.0\.0\.1:/);
    expect(process.env.https_proxy).toBe("http://before.test");

    let late: string | undefined;
    let orphanRan!: () => void;
    const orphan = new Promise<void>((resolve) => {
      orphanRan = resolve;
    });
    checkMock.mockImplementationOnce(() => {
      const stream = new Readable({ read() {} });
      setTimeout(() => stream.destroy(new Error("terminated")));
      setTimeout(() => {
        late = process.env.https_proxy;
        orphanRan();
      }, 50);
      return new Promise(() => {});
    });
    await expect(
      brokenLinkFindingsForUrls(["https://app.example/"]),
    ).rejects.toThrow("terminated");
    await orphan;
    expect(late).toBe(during[0]);
  });
});

describe("containStrayErrors", () => {
  it("turns an unheard stream error into a rejection", async () => {
    await expect(
      containStrayErrors(async () => {
        await Promise.resolve();
        const stream = new Readable({ read() {} });
        setTimeout(() => stream.destroy(new Error("terminated")));
        return new Promise(() => {});
      }),
    ).rejects.toThrow("terminated");
  });
});
