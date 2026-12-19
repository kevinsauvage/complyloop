import type { Page } from "playwright-core";

import type { ReviewPackKind } from "../catalog/rgaa/review-criteria.ts";
import type { ReviewPackItem } from "../contract/ai-review.ts";
import { pageEvaluateWithHitCapture } from "./custom-checks/hit-capture-evaluate.ts";
import { selectorOf } from "./custom-checks/widget-keyboard-utils.ts";

export const MAX_ITEMS_PER_PAGE = 25;

/**
 * Pulls the elements a relevance review needs out of one rendered page. Text
 * is clipped and nothing here is trusted: it all goes to the model as data.
 */
export async function extractReviewPackItems(
  page: Page,
  kind: ReviewPackKind,
): Promise<ReviewPackItem[]> {
  const pageUrl = page.url();
  const raw = await pageEvaluateWithHitCapture(
    page,
    (captureHit, { packKind, max }) => {
      const clip = (value: string | null | undefined, n = 300): string =>
        (value ?? "").replace(/\s+/g, " ").trim().slice(0, n);
      const visible = (el: Element): boolean => {
        const rect = el.getBoundingClientRect();
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          el.checkVisibility({ visibilityProperty: true })
        );
      };
      const items: Array<{
        hit: ReturnType<typeof captureHit>;
        label?: string;
        fields: Record<string, string>;
        imageUrl?: string;
      }> = [];
      const add = (
        el: Element,
        fields: Record<string, string>,
        extra: { label?: string; imageUrl?: string } = {},
      ): void => {
        if (items.length < max) {
          el.setAttribute("data-cl-review", String(items.length));
          items.push({ hit: captureHit(el), fields, ...extra });
        }
      };
      const textOf = (ids: string | null): string =>
        clip(
          (ids ?? "")
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent ?? "")
            .join(" "),
        );
      const absolute = (src: string | null): string | undefined => {
        if (!src) return undefined;
        try {
          const url = new URL(src, document.baseURI);
          return /^https?:$/.test(url.protocol) && url.href.length <= 500
            ? url.href
            : undefined;
        } catch {
          return undefined;
        }
      };
      const nearby = (el: Element): string =>
        clip(el.closest("figure, p, li, a, button, td, div")?.textContent, 200);

      if (packKind === "images" || packKind === "captchas") {
        const captcha = /captcha|recaptcha|hcaptcha|turnstile/i;
        for (const el of Array.from(
          document.querySelectorAll(
            "img, [role=img], svg[aria-label], svg[role=img]",
          ),
        )) {
          if (!visible(el)) continue;
          const ariaLabel = el.getAttribute("aria-label");
          const altAttr = el.getAttribute("alt");
          const alt = ariaLabel ?? altAttr ?? "";
          const isCaptcha = captcha.test(
            `${el.outerHTML.slice(0, 400)} ${el.className}`,
          );
          if ((packKind === "captchas") !== isCaptcha) continue;
          if (
            packKind === "images" &&
            el.getAttribute("aria-hidden") === "true"
          ) {
            continue;
          }
          add(
            el,
            {
              alt:
                altAttr === null
                  ? "(absent)"
                  : altAttr === ""
                    ? "(empty)"
                    : clip(altAttr),
              ...(ariaLabel ? { ariaLabel: clip(ariaLabel) } : {}),
              ...(el.getAttribute("aria-describedby")
                ? { description: textOf(el.getAttribute("aria-describedby")) }
                : {}),
              ...(el.getAttribute("longdesc")
                ? { longdesc: clip(el.getAttribute("longdesc")) }
                : {}),
              caption: clip(
                el.closest("figure")?.querySelector("figcaption")?.textContent,
              ),
              context: nearby(el),
            },
            {
              label: clip(alt, 60) || el.tagName.toLowerCase(),
              imageUrl:
                el instanceof HTMLImageElement
                  ? absolute(el.currentSrc || el.getAttribute("src"))
                  : undefined,
            },
          );
        }
      } else if (packKind === "frames") {
        for (const el of Array.from(
          document.querySelectorAll("iframe, frame"),
        )) {
          if (!visible(el)) continue;
          add(el, {
            title: clip(el.getAttribute("title")),
            name: clip(el.getAttribute("name")),
            src: clip(el.getAttribute("src"), 200),
          });
        }
      } else if (packKind === "tables") {
        for (const table of Array.from(document.querySelectorAll("table"))) {
          if (!visible(table)) continue;
          const role = table.getAttribute("role");
          if (role === "presentation" || role === "none") continue;
          if (
            !table.querySelector("th, [role=columnheader], [role=rowheader]")
          ) {
            continue;
          }
          add(table, {
            caption: clip(table.querySelector("caption")?.textContent),
            ariaLabel: clip(table.getAttribute("aria-label")),
            labelledBy: textOf(table.getAttribute("aria-labelledby")),
            summary: clip(table.getAttribute("summary")),
            describedBy: textOf(table.getAttribute("aria-describedby")),
            headers: clip(
              Array.from(table.querySelectorAll("th"))
                .slice(0, 12)
                .map((th) => th.textContent?.trim())
                .join(" | "),
            ),
          });
        }
      } else if (packKind === "page-title") {
        add(document.documentElement, {
          title: clip(document.title),
          h1: clip(document.querySelector("h1")?.textContent),
          path: location.pathname,
        });
      } else if (packKind === "form-fields") {
        for (const el of Array.from(
          document.querySelectorAll<HTMLInputElement>(
            "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]), select, textarea",
          ),
        )) {
          if (!visible(el)) continue;
          add(el, {
            label: clip(
              Array.from(el.labels ?? [])
                .map((l) => l.textContent)
                .join(" ") ||
                el.getAttribute("aria-label") ||
                textOf(el.getAttribute("aria-labelledby")),
            ),
            type: el.getAttribute("type") ?? el.localName,
            name: clip(el.getAttribute("name"), 60),
            autocomplete: clip(el.getAttribute("autocomplete"), 60),
            placeholder: clip(el.getAttribute("placeholder"), 80),
          });
        }
      } else if (packKind === "fieldsets") {
        for (const el of Array.from(
          document.querySelectorAll(
            "fieldset, [role=group], [role=radiogroup]",
          ),
        )) {
          if (!visible(el)) continue;
          add(el, {
            legend: clip(
              el.querySelector("legend")?.textContent ??
                el.getAttribute("aria-label") ??
                textOf(el.getAttribute("aria-labelledby")),
            ),
            fields: clip(
              Array.from(el.querySelectorAll("label"))
                .slice(0, 8)
                .map((l) => l.textContent?.trim())
                .join(" | "),
            ),
          });
        }
      } else if (packKind === "buttons") {
        for (const el of Array.from(
          document.querySelectorAll(
            "button, [role=button], input[type=submit], input[type=button]",
          ),
        )) {
          if (!visible(el)) continue;
          add(el, {
            name: clip(
              el.getAttribute("aria-label") ||
                el.textContent ||
                el.getAttribute("value") ||
                el.getAttribute("title"),
              100,
            ),
            context: nearby(el),
          });
        }
      } else if (packKind === "nontemporal-media") {
        for (const el of Array.from(
          document.querySelectorAll("object, embed, canvas"),
        )) {
          if (!visible(el)) continue;
          add(el, {
            type: clip(el.getAttribute("type"), 60),
            name: clip(
              el.getAttribute("aria-label") ||
                el.getAttribute("title") ||
                textOf(el.getAttribute("aria-labelledby")),
            ),
            fallback: clip(el.textContent),
            context: nearby(el),
          });
        }
      } else if (packKind === "sitemap") {
        const root =
          document.querySelector("main, [role=main]") ?? document.body;
        for (const el of Array.from(root.querySelectorAll("a[href]"))) {
          if (!visible(el)) continue;
          add(el, {
            text: clip(el.textContent, 100),
            href: clip(el.getAttribute("href"), 200),
          });
        }
      } else if (packKind === "sensory-instructions") {
        const sensory =
          /\b(?:click|press|select|tap|see|use|choose|cliquez|appuyez|sélectionnez|voir|utilisez)\b[^.]{0,80}\b(?:red|green|blue|yellow|orange|round|square|circular|left|right|above|below|top|bottom|rouge|vert|bleu|jaune|rond|carré|gauche|droite|dessus|dessous|haut|bas)\b|\b(?:the|le|la|les|du|de)\s+(?:red|green|blue|yellow|round|square|rouge|vert|bleu|jaune|rond|carré)\s+(?:button|icon|link|box|bouton|icône|lien|case)\b|\b(?:button|link|icon|bouton|lien|icône)\s+(?:on the|to the|à)\s+(?:left|right|gauche|droite)\b/i;
        for (const el of Array.from(
          document.querySelectorAll("p, li, label, legend, span, div"),
        )) {
          if (items.length >= max) break;
          if (
            Array.from(el.children).some((c) =>
              /^(P|DIV|UL|OL|LI|TABLE)$/.test(c.tagName),
            )
          ) {
            continue;
          }
          const text = clip(el.textContent, 400);
          if (text.length < 12 || !sensory.test(text) || !visible(el)) continue;
          add(el, { text });
        }
      } else if (packKind === "css-content") {
        for (const el of Array.from(document.body.querySelectorAll("*"))) {
          if (items.length >= max) break;
          for (const pseudo of ["::before", "::after"] as const) {
            const content = getComputedStyle(el, pseudo).content;
            if (!content || content === "none" || content === "normal")
              continue;
            const text = content.replace(/^["']|["']$/g, "");
            if (text.length < 3 || !/[\p{L}\p{N}]{3,}/u.test(text)) continue;
            add(el, {
              pseudo,
              generatedText: clip(text),
              ownText: clip(el.textContent, 120),
            });
          }
        }
      } else if (packKind === "colour-cues") {
        const colourWord =
          /\b(?:red|green|blue|yellow|orange|rouge|vert|bleu|jaune)\b/i;
        for (const link of Array.from(
          document.querySelectorAll("p a[href], li a[href], td a[href]"),
        )) {
          if (items.length >= max) break;
          const style = getComputedStyle(link);
          if (!visible(link) || style.textDecorationLine.includes("underline"))
            continue;
          const parent = link.parentElement!;
          if (getComputedStyle(parent).color === style.color) continue;
          add(link, {
            kind: "inline link without underline",
            linkColour: style.color,
            textColour: getComputedStyle(parent).color,
            context: clip(parent.textContent, 200),
          });
        }
        for (const el of Array.from(
          document.querySelectorAll("p, li, label, span, td"),
        )) {
          if (items.length >= max) break;
          const text = clip(el.textContent, 200);
          if (text.length < 8 || !colourWord.test(text) || !visible(el))
            continue;
          if (
            Array.from(el.children).some((c) =>
              /^(P|DIV|UL|OL|LI|TABLE)$/.test(c.tagName),
            )
          ) {
            continue;
          }
          add(el, { kind: "text mentions a colour", text });
        }
      }
      return items;
    },
    { packKind: kind, max: MAX_ITEMS_PER_PAGE },
  );

  return raw.map((item, index): ReviewPackItem => ({
    id: `${index}`,
    pageUrl,
    selector: selectorOf(item.hit).slice(0, 120),
    snippet: item.hit.html.slice(0, 400),
    ...(item.label ? { label: item.label } : {}),
    fields: item.fields,
    ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
  }));
}

/** JPEG of the element extracted at `index`; null when it cannot be captured. */
export async function screenshotReviewItem(
  page: Page,
  index: number,
  maxBytes: number,
): Promise<Uint8Array | null> {
  try {
    const bytes = await page
      .locator(`[data-cl-review="${index}"]`)
      .first()
      .screenshot({ type: "jpeg", quality: 60, timeout: 5_000 });
    return bytes.length <= maxBytes ? bytes : null;
  } catch {
    return null;
  }
}
