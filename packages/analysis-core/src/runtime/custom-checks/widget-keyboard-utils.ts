export type SelectorRef = {
  id: string;
  role: string | null;
  tagName: string;
};

export function selectorRef(el: Element): SelectorRef {
  return { id: el.id, role: el.getAttribute("role"), tagName: el.tagName };
}

export function isKeyboardFocusable(el: Element): boolean {
  const tabindex = el.getAttribute("tabindex");
  // tabindex="-1" removes keyboard focus even on native interactive elements.
  if (tabindex !== null && parseInt(tabindex, 10) < 0) return false;
  const tag = el.tagName;
  const native =
    tag === "BUTTON" ||
    tag === "SUMMARY" ||
    tag === "SELECT" ||
    tag === "TEXTAREA" ||
    (tag === "INPUT" && el.getAttribute("type") !== "hidden") ||
    (tag === "A" && Boolean(el.getAttribute("href")));
  if (native) return true;
  return tabindex !== null && parseInt(tabindex, 10) >= 0;
}
