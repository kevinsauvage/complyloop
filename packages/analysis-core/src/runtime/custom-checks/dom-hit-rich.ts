/** No imports, close over nothing: stringified into the page. */

export function escapeAttr(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function roleLabel(element: HTMLElement): string {
  const explicit = element.getAttribute("role");
  if (explicit) return explicit;
  const tag = element.tagName.toLowerCase();
  if (tag === "a" && element.hasAttribute("href")) return "link";
  if (tag === "button") return "button";
  if (tag === "input") {
    const type = (element.getAttribute("type") ?? "text").toLowerCase();
    if (type === "submit" || type === "button") return "button";
    return "input";
  }
  if (tag === "select") return "combobox";
  if (tag === "textarea") return "textbox";
  return tag;
}

export function accessibleNameOf(element: HTMLElement): string {
  const ariaLabel = element.getAttribute("aria-label")?.trim();
  if (ariaLabel) return ariaLabel;

  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy) {
    const parts = labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
      .filter((part) => part.length > 0);
    if (parts.length > 0) return parts.join(" ");
  }

  const text = (element.innerText || element.textContent || "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length > 0 && text.length <= 80) return text;
  if (text.length > 80) return `${text.slice(0, 77)}…`;

  const title = element.getAttribute("title")?.trim();
  if (title) return title;

  const alt = element.getAttribute("alt")?.trim();
  if (alt) return alt;

  const href = element.getAttribute("href")?.trim();
  if (href && element.tagName.toLowerCase() === "a") return href;

  return "";
}

/** Always points at `element` alone: two controls that share a selector would merge into one finding. */
export function buildCssSelector(element: Element): string {
  const root = element.getRootNode() as Document | ShadowRoot;
  const isUnique = (selector: string): boolean => {
    try {
      const found = root.querySelectorAll(selector);
      return found.length === 1 && found[0] === element;
    } catch {
      return false;
    }
  };
  const tag = element.tagName.toLowerCase();
  const attribute = (name: string): string => {
    const value = element.getAttribute(name);
    return value ? `[${name}="${escapeAttr(value)}"]` : "";
  };

  if (element.id) {
    const byId = `#${element.id.replace(/([!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, "\\$1")}`;
    if (isUnique(byId)) return byId;
  }
  const byTestId = attribute("data-testid");
  if (byTestId && isUnique(byTestId)) return byTestId;
  if (tag === "a" && isUnique(`a${attribute("href")}`)) {
    return `a${attribute("href")}`;
  }

  // Six levels even when fewer would do: a short path changes as soon as a twin is added elsewhere.
  let path = "";
  let depth = 0;
  for (
    let current: Element | null = element;
    current;
    current = current.parentElement
  ) {
    let segment = current.tagName.toLowerCase();
    if (current === element) {
      segment += attribute("name") + attribute("aria-label");
    }
    const twins = Array.from(current.parentElement?.children ?? []).filter(
      (child) => child.tagName === current!.tagName,
    );
    if (twins.length > 1) {
      segment += `:nth-of-type(${twins.indexOf(current) + 1})`;
    }
    path = path ? `${segment} > ${path}` : segment;
    depth += 1;
    if (depth >= 6 && isUnique(path)) break;
  }
  return path;
}

export function describeObscurer(
  element: Element,
  x: number,
  y: number,
  corner: string,
): string | undefined {
  const top = document.elementFromPoint(x, y);
  if (
    !top ||
    top === element ||
    element.contains(top) ||
    top.contains(element)
  ) {
    return undefined;
  }
  const tag = top.tagName.toLowerCase();
  const id = top.id ? `#${top.id}` : "";
  const classes = top.classList.length
    ? `.${Array.from(top.classList).slice(0, 2).join(".")}`
    : "";
  return `Covered by \`${tag}${id}${classes}\` at the ${corner} of the focus ring`;
}
