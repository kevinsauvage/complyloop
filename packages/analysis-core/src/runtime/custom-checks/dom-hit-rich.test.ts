import { describe, expect, it } from "vitest";

import { buildCssSelector } from "./dom-hit-rich";

describe("buildCssSelector", () => {
  it("gives every element a selector that finds it and nothing else", () => {
    const row = (n: number) =>
      `<div><div><div><div><div><div><a href="/same">Go</a><button data-testid="buy">Buy</button><p id="dup">${n}</p></div></div></div></div></div></div>`;
    document.body.innerHTML = `<main>${row(1)}${row(2)}</main>`;
    const elements = [...document.querySelectorAll("a, button, p")];
    const selectors = elements.map(buildCssSelector);
    expect(new Set(selectors).size).toBe(elements.length);
    expect(selectors.map((s) => [...document.querySelectorAll(s)])).toEqual(
      elements.map((element) => [element]),
    );
  });
});
