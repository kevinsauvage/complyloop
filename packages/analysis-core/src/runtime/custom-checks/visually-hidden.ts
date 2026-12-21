/**
 * sr-only elements: the clipping is the technique, so clipping probes must not flag them.
 * Self-contained: serialized into `page.evaluate`.
 */
export function isVisuallyHiddenByDesign(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width > 1 || rect.height > 1) return false;
  const style = getComputedStyle(el);
  if (style.overflow === "hidden" || style.overflow === "clip") return true;
  if (style.overflowX === "hidden" || style.overflowX === "clip") return true;
  if (style.overflowY === "hidden" || style.overflowY === "clip") return true;
  if (style.clipPath !== "none") return true;
  const clip = style.clip.replace(/\s+/g, "");
  return /^rect\(0(px)?,0(px)?,0(px)?,0(px)?\)$/i.test(clip);
}
