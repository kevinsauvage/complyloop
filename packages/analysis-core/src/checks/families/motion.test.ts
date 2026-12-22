import { describe, expect, it } from "vitest";

import { parseSource } from "../../parse";
import {
  draggingCheck,
  motionActuationCheck,
  noAutoRefreshCheck,
  noBlinkMarqueeCheck,
  pointerCancellationCheck,
  pointerGestureCheck,
} from "./motion";

describe("motion-actuation", () => {
  it("flags a deviceorientation listener", () => {
    const findings = motionActuationCheck.run(
      parseSource(
        "test.tsx",
        `useEffect(() => window.addEventListener("deviceorientation", onTilt), []);`,
      ),
    );
    expect(findings).toHaveLength(1);
    expect(
      findings.every(
        (finding) => finding.kind === "warning" && finding.confidence === "low",
      ),
    ).toBe(true);
  });

  it("ignores unrelated listeners", () => {
    expect(
      motionActuationCheck.run(
        parseSource("test.tsx", `el.addEventListener("click", onClick);`),
      ),
    ).toHaveLength(0);
  });
});

function findingsFor(code: string) {
  return noBlinkMarqueeCheck.run(parseSource("test.tsx", code));
}

describe("no-blink-marquee", () => {
  it("flags marquee and blink", () => {
    expect(
      findingsFor(`const A = () => <marquee>News</marquee>;`),
    ).toHaveLength(1);
    expect(findingsFor(`const A = () => <blink>Sale</blink>;`)).toHaveLength(1);
  });

  it("ignores ordinary text", () => {
    expect(findingsFor(`const A = () => <p>News</p>;`)).toHaveLength(0);
  });

  it("warns on infinite CSS animation and looping Tailwind utilities", () => {
    const styleFindings = findingsFor(
      `const A = () => <div style={{ animation: "spin 1s linear infinite" }}>Go</div>;`,
    );
    expect(styleFindings).toHaveLength(1);
    expect(styleFindings[0]?.kind).toBe("warning");

    expect(
      findingsFor(`const A = () => <div className="animate-spin">Go</div>;`),
    ).toHaveLength(1);
    expect(
      findingsFor(`const A = () => <div className="animate-pulse">Go</div>;`),
    ).toHaveLength(1);
  });

  it("does not flag one-shot animations or entrance motion", () => {
    expect(
      findingsFor(
        `const A = () => <div style={{ animation: "fadeIn 0.3s ease" }}>Fade</div>;`,
      ),
    ).toHaveLength(0);
    expect(
      findingsFor(
        `const A = () => <div style={{ animationIterationCount: 1, animationName: "fade" }}>Fade</div>;`,
      ),
    ).toHaveLength(0);
    expect(
      findingsFor(
        `const A = () => <div className="animate-in fade-in duration-300">Fade</div>;`,
      ),
    ).toHaveLength(0);
  });

  it("does not flag CSS transitions as moving content", () => {
    expect(
      findingsFor(
        `const A = () => <div style={{ transition: "opacity 0.2s" }}>Fade</div>;`,
      ),
    ).toHaveLength(0);
  });

  it("does not treat animate-none or animation none as moving content", () => {
    expect(
      findingsFor(`const A = () => <div className="animate-none">Still</div>;`),
    ).toHaveLength(0);
    expect(
      findingsFor(
        `const A = () => <div style={{ animation: "none" }}>Still</div>;`,
      ),
    ).toHaveLength(0);
  });

  it("warns on carousel hosts and does not pass because of prefers-reduced-motion", () => {
    const findings = findingsFor(
      `const A = () => (
        <div>
          <Carousel autoplay aria-roledescription="carousel" />
          <style>{"@media (prefers-reduced-motion: reduce) { * { animation: none } }"}</style>
        </div>
      );`,
    );
    expect(findings.some((finding) => finding.kind === "warning")).toBe(true);
  });

  it("does not warn when carousel autoplay is disabled", () => {
    expect(
      findingsFor(`const A = () => <Carousel autoplay={false} />;`),
    ).toHaveLength(0);
  });

  it("does not warn when infinite motion has a pause control", () => {
    expect(
      findingsFor(
        `const A = () => (
          <div className="animate-spin">
            <button type="button" aria-label="Pause animation">II</button>
          </div>
        );`,
      ),
    ).toHaveLength(0);
  });

  it("still warns when autoplay is off but CSS motion has no pause control", () => {
    expect(
      findingsFor(
        `const A = () => <Carousel autoplay={false} className="animate-spin" />;`,
      ),
    ).toHaveLength(1);
  });
});

describe("no-auto-refresh", () => {
  it("warns when setTimeout navigates the page", () => {
    const findings = noAutoRefreshCheck.run(
      parseSource(
        "test.tsx",
        `setTimeout(() => { window.location.href = "/next"; }, 5000);`,
      ),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.kind).toBe("warning");
  });

  it("warns when setInterval calls router.push", () => {
    const findings = noAutoRefreshCheck.run(
      parseSource(
        "test.tsx",
        `setInterval(() => router.push("/refresh"), 1000);`,
      ),
    );
    expect(findings).toHaveLength(1);
  });

  it("ignores timers without navigation", () => {
    expect(
      noAutoRefreshCheck.run(
        parseSource("test.tsx", `setTimeout(() => console.log("tick"), 1000);`),
      ),
    ).toHaveLength(0);
  });
});

describe("dragging", () => {
  it("warns on draggable div without keyboard handler", () => {
    expect(
      draggingCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <div draggable onDragStart={() => {}} />;`,
        ),
      ),
    ).toHaveLength(1);
  });

  it("accepts draggable div with keyboard handler", () => {
    expect(
      draggingCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <div draggable onDragStart={() => {}} onKeyDown={() => {}} />;`,
        ),
      ),
    ).toHaveLength(0);
  });
});

describe("pointer-cancellation", () => {
  it("flags a pointerdown without a cancel/up counterpart", () => {
    expect(
      pointerCancellationCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <div onPointerDown={start}>x</div>;`,
        ),
      ),
    ).toHaveLength(1);
  });

  it("ignores a pointerdown with onPointerCancel", () => {
    expect(
      pointerCancellationCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <div onPointerDown={start} onPointerCancel={abort}>x</div>;`,
        ),
      ),
    ).toHaveLength(0);
  });
});

describe("pointer-gesture", () => {
  it("flags a custom element with a pointer handler and no keyboard handler", () => {
    const findings = pointerGestureCheck.run(
      parseSource(
        "test.tsx",
        `const A = () => <div onPointerDown={() => drag()}>x</div>;`,
      ),
    );
    expect(findings).toHaveLength(1);
    expect(
      findings.every(
        (finding) => finding.kind === "warning" && finding.confidence === "low",
      ),
    ).toBe(true);
  });

  it("ignores native interactive elements", () => {
    expect(
      pointerGestureCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <button onPointerDown={drag}>x</button>;`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("ignores a pointer handler that also has onKeyDown", () => {
    expect(
      pointerGestureCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <div onPointerDown={drag} onKeyDown={onKey}>x</div>;`,
        ),
      ),
    ).toHaveLength(0);
  });
});

describe("no-blink-marquee", () => {
  it("handles string style literals with and without animation", () => {
    expect(
      findingsFor(`const A = () => <div style="color: red">Hi</div>;`),
    ).toHaveLength(0);
    expect(
      findingsFor(`const A = () => <div style="animation: none">Hi</div>;`),
    ).toHaveLength(0);
    expect(
      findingsFor(
        `const A = () => <div style="animation: spin 1s linear">Hi</div>;`,
      ),
    ).toHaveLength(0);
    const infinite = findingsFor(
      `const A = () => <div style="animation: spin 1s infinite">Hi</div>;`,
    );
    expect(infinite).toHaveLength(1);
    expect(infinite[0]?.kind).toBe("warning");
  });

  it("handles empty and non-object style expressions", () => {
    expect(findingsFor(`const A = () => <div style="">Hi</div>;`)).toHaveLength(
      0,
    );
    expect(
      findingsFor(`const A = () => <div style={myStyle}>Hi</div>;`),
    ).toHaveLength(0);
    expect(
      findingsFor(`const A = () => <div style={{ animation: "" }}>Hi</div>;`),
    ).toHaveLength(0);
  });

  it("skips spread props and flags infinite iteration counts", () => {
    const spread = findingsFor(
      `const A = () => <div style={{ ...base, animation: "spin 1s infinite" }}>Hi</div>;`,
    );
    expect(spread).toHaveLength(1);
    expect(
      findingsFor(
        `const A = () => <div style={{ animationName: "spin", animationIterationCount: "infinite" }}>Hi</div>;`,
      ),
    ).toHaveLength(1);
    expect(
      findingsFor(
        `const A = () => <div style={{ animationName: "spin", animationIterationCount: "infinity" }}>Hi</div>;`,
      ),
    ).toHaveLength(1);
  });

  it("treats a div with aria-roledescription carousel as a carousel host", () => {
    const findings = findingsFor(
      `const A = () => <div aria-roledescription="carousel" autoplay>x</div>;`,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.kind).toBe("warning");
  });

  it("does not warn on a manual carousel that never sets autoplay", () => {
    expect(
      findingsFor(
        `const A = () => <section aria-roledescription="carousel" aria-label="Testimonials">x</section>;`,
      ),
    ).toHaveLength(0);
    expect(findingsFor(`const A = () => <Carousel />;`)).toHaveLength(0);
  });

  it("ignores finite iteration counts, user-triggered variants and status spinners", () => {
    expect(
      findingsFor(
        `const A = () => <span className="animate-ping [animation-iteration-count:5]" />;`,
      ),
    ).toHaveLength(0);
    expect(
      findingsFor(
        `const A = () => <svg className="group-hover:animate-spin focus-visible:animate-pulse" />;`,
      ),
    ).toHaveLength(0);
    expect(
      findingsFor(
        `const A = () => <output aria-live="polite"><svg className="animate-spin" /></output>;`,
      ),
    ).toHaveLength(0);
    expect(
      findingsFor(
        `const A = () => <>{busy && <Loader2 className="animate-spin" size={16} />}</>;`,
      ),
    ).toHaveLength(0);
    expect(
      findingsFor(
        `const A = () => <svg className="animate-spin" aria-hidden="true" />;`,
      ),
    ).toHaveLength(0);
    // A project's own animation class is defined in CSS this check cannot read.
    expect(
      findingsFor(
        `const A = () => <span className="animate-pulse-subtle size-2" />;`,
      ),
    ).toHaveLength(0);
    // Still flagged: the same class on load, outside a status region.
    expect(
      findingsFor(`const A = () => <svg className="animate-spin" />;`),
    ).toHaveLength(1);
  });

  it("warns on explicit or dynamic autoplay", () => {
    expect(findingsFor(`const A = () => <Carousel autoplay />;`)).toHaveLength(
      1,
    );
    expect(findingsFor(`const A = () => <Carousel autoPlay />;`)).toHaveLength(
      1,
    );
    expect(
      findingsFor(`const A = () => <Carousel autoplay={maybe} />;`),
    ).toHaveLength(1);
  });

  it("does not warn when a pause control attribute is present", () => {
    expect(
      findingsFor(`const A = () => <Carousel autoplay showPauseButton />;`),
    ).toHaveLength(0);
    expect(
      findingsFor(`const A = () => <Carousel autoplay pause />;`),
    ).toHaveLength(0);
  });

  it("resolves pause buttons via title or text content", () => {
    expect(
      findingsFor(
        `const A = () => (
          <div className="animate-spin">
            <button type="button" title="Pause animation">II</button>
          </div>
        );`,
      ),
    ).toHaveLength(0);
    expect(
      findingsFor(
        `const A = () => (
          <div className="animate-spin">
            <span>not a control</span>
            <button type="button">Pause</button>
          </div>
        );`,
      ),
    ).toHaveLength(0);
  });

  it("still warns when only a non-button descendant exists", () => {
    expect(
      findingsFor(
        `const A = () => <div className="animate-spin"><span>not a control</span></div>;`,
      ),
    ).toHaveLength(1);
  });

  it("handles interval-driven carousels", () => {
    expect(
      findingsFor(`const A = () => <Carousel interval="0" />;`),
    ).toHaveLength(0);
    expect(
      findingsFor(`const A = () => <Carousel interval={5000} />;`),
    ).toHaveLength(1);
    expect(findingsFor(`const A = () => <Carousel interval />;`)).toHaveLength(
      1,
    );
  });
});

describe("no-auto-refresh", () => {
  it("ignores timer calls without a callback", () => {
    expect(
      noAutoRefreshCheck.run(parseSource("test.tsx", `setTimeout();`)),
    ).toHaveLength(0);
  });

  it("ignores non-timer callee shapes", () => {
    expect(
      noAutoRefreshCheck.run(
        parseSource(
          "test.tsx",
          `getHandler()(); setTimeout(() => console.log("tick"), 100);`,
        ),
      ),
    ).toHaveLength(0);
  });
});

describe("dragging", () => {
  it("ignores custom components, spread hosts, and hidden elements", () => {
    expect(
      draggingCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <MyComp draggable onDragStart={() => {}} />;`,
        ),
      ),
    ).toHaveLength(0);
    expect(
      draggingCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <div {...props} draggable onDragStart={() => {}} />;`,
        ),
      ),
    ).toHaveLength(0);
    expect(
      draggingCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <div draggable onDragStart={() => {}} aria-hidden="true" />;`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("ignores elements with no drag surface", () => {
    expect(
      draggingCheck.run(
        parseSource("test.tsx", `const A = () => <div>hi</div>;`),
      ),
    ).toHaveLength(0);
  });

  it("accepts native interactive draggable elements", () => {
    expect(
      draggingCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <button draggable onDragStart={() => {}} />;`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("handles string draggable values", () => {
    expect(
      draggingCheck.run(
        parseSource("test.tsx", `const A = () => <div draggable="false" />;`),
      ),
    ).toHaveLength(0);
    expect(
      draggingCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <div draggable="true" onDragStart={() => {}} />;`,
        ),
      ),
    ).toHaveLength(1);
  });
});

describe("pointer-cancellation", () => {
  it("ignores custom components, spread hosts, and hidden elements", () => {
    expect(
      pointerCancellationCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <Foo onPointerDown={start}>x</Foo>;`,
        ),
      ),
    ).toHaveLength(0);
    expect(
      pointerCancellationCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <div {...props} onPointerDown={start}>x</div>;`,
        ),
      ),
    ).toHaveLength(0);
    expect(
      pointerCancellationCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <div onPointerDown={start} aria-hidden="true">x</div>;`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("ignores elements without pointer handlers", () => {
    expect(
      pointerCancellationCheck.run(
        parseSource("test.tsx", `const A = () => <div>hi</div>;`),
      ),
    ).toHaveLength(0);
  });
});

describe("pointer-gesture", () => {
  it("ignores custom components, spread hosts, and hidden elements", () => {
    expect(
      pointerGestureCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <Foo onPointerDown={drag}>x</Foo>;`,
        ),
      ),
    ).toHaveLength(0);
    expect(
      pointerGestureCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <div {...props} onPointerDown={drag}>x</div>;`,
        ),
      ),
    ).toHaveLength(0);
    expect(
      pointerGestureCheck.run(
        parseSource(
          "test.tsx",
          `const A = () => <div onPointerDown={drag} aria-hidden="true">x</div>;`,
        ),
      ),
    ).toHaveLength(0);
  });

  it("ignores elements without gesture handlers", () => {
    expect(
      pointerGestureCheck.run(
        parseSource("test.tsx", `const A = () => <div>hi</div>;`),
      ),
    ).toHaveLength(0);
  });
});

describe("no-auto-refresh matches navigation only", () => {
  it.each([
    ["setTimeout(() => setAllocations(rows), 100);", 0],
    ["setTimeout(() => track(location.pathname), 100);", 0],
    ["setTimeout(() => location.reload(), 100);", 1],
    ["setTimeout(() => { location = next; }, 100);", 1],
  ])("%s", (code, count) => {
    expect(noAutoRefreshCheck.run(parseSource("test.tsx", code))).toHaveLength(
      count,
    );
  });
});
