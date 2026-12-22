import type { Page } from "playwright-core";

import type { ReviewPackKind } from "../catalog/rgaa/review-criteria.ts";
import type { ReviewPackItem } from "../contract/ai-review.ts";
import { pageEvaluateWithHitCapture } from "./custom-checks/hit-capture-evaluate.ts";

export const MAX_ITEMS_PER_PAGE = 25;

/**
 * Nothing here is trusted: it all goes to the model as data.
 * An element without the title, label or description under review is left out: its absence
 * belongs to another requirement and would read as a failure of this one.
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

      const nameOf = (el: Element): string =>
        textOf(el.getAttribute("aria-labelledby")) ||
        clip(el.getAttribute("aria-label"));
      const DESCRIPTION_CHARS = 1500;
      const safeDecode = (value: string): string => {
        try {
          return decodeURIComponent(value);
        } catch {
          return value;
        }
      };
      const samePageText = (href: string | null): string | undefined => {
        const url = absolute(href);
        if (!url) return undefined;
        const { origin, pathname, search, hash } = new URL(url);
        if (`${origin}${pathname}${search}` !== location.href.split("#")[0]) {
          return undefined;
        }
        return clip(
          document.getElementById(safeDecode(hash.slice(1)))?.textContent,
          DESCRIPTION_CHARS,
        );
      };

      if (packKind === "image-descriptions") {
        const elsewhere = "(on another page, not captured)";
        for (const el of Array.from(
          document.querySelectorAll("img, [role=img], svg"),
        )) {
          if (!visible(el) || el.closest("[aria-hidden=true]")) continue;
          const longdesc = el.getAttribute("longdesc")?.trim();
          const parent = el.parentElement;
          const holder =
            el.closest("figure") ??
            (parent !== document.body &&
            parent?.querySelectorAll("img, svg, [role=img]").length === 1
              ? parent
              : null);
          const link = [
            ...Array.from(holder?.querySelectorAll("a[href]") ?? []),
            el.previousElementSibling,
            el.nextElementSibling,
          ].find(
            (a) =>
              a?.matches("a[href]") &&
              /descri/i.test(`${nameOf(a)} ${a.textContent}`),
          );
          const description =
            clip(
              (el.getAttribute("aria-describedby") ?? "")
                .split(/\s+/)
                .map((id) => document.getElementById(id)?.textContent ?? "")
                .join(" "),
              DESCRIPTION_CHARS,
            ) ||
            (el.localName === "svg"
              ? clip(
                  el.querySelector(":scope > desc")?.textContent,
                  DESCRIPTION_CHARS,
                )
              : "") ||
            (longdesc ? samePageText(longdesc) || elsewhere : "") ||
            (link ? samePageText(link.getAttribute("href")) || elsewhere : "");
          if (!description) continue;
          const alt = nameOf(el) || clip(el.getAttribute("alt"));
          add(
            el,
            { alt, description, context: nearby(el) },
            {
              label: clip(alt, 60) || el.localName,
              imageUrl:
                el instanceof HTMLImageElement
                  ? absolute(el.currentSrc || el.getAttribute("src"))
                  : undefined,
            },
          );
        }
      } else if (packKind === "images" || packKind === "captchas") {
        const captcha = /captcha|recaptcha|hcaptcha|turnstile/i;
        for (const el of Array.from(
          document.querySelectorAll(
            "img, [role=img], svg[aria-label], svg[aria-labelledby]",
          ),
        )) {
          if (!visible(el)) continue;
          const ariaName = nameOf(el);
          const altAttr = el.getAttribute("alt");
          const alt = ariaName || (altAttr ?? "");
          const isCaptcha = captcha.test(
            `${el.outerHTML.slice(0, 400)} ${el.className}`,
          );
          if ((packKind === "captchas") !== isCaptcha) continue;
          if (
            packKind === "images" &&
            (el.closest("[aria-hidden=true]") ||
              (altAttr === null && !ariaName))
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
              ...(ariaName ? { accessibleName: ariaName } : {}),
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
          const title = clip(el.getAttribute("title"));
          if (!title || !visible(el)) continue;
          add(el, {
            title,
            name: clip(el.getAttribute("name")),
            src: clip(el.getAttribute("src"), 200),
          });
        }
      } else if (
        packKind === "table-titles" ||
        packKind === "table-summaries"
      ) {
        for (const table of Array.from(document.querySelectorAll("table"))) {
          if (!visible(table)) continue;
          const role = table.getAttribute("role");
          if (role === "presentation" || role === "none") continue;
          if (
            !table.querySelector("th, [role=columnheader], [role=rowheader]")
          ) {
            continue;
          }
          const title = {
            caption: clip(table.querySelector("caption")?.textContent),
            accessibleName: nameOf(table),
            title: clip(table.getAttribute("title")),
          };
          const summary = {
            summary: clip(table.getAttribute("summary")),
            describedBy: textOf(table.getAttribute("aria-describedby")),
          };
          const judged = packKind === "table-titles" ? title : summary;
          if (!Object.values(judged).some(Boolean)) continue;
          add(table, {
            ...title,
            ...summary,
            headers: clip(
              Array.from(table.querySelectorAll("th"))
                .slice(0, 12)
                .map((th) => th.textContent?.trim())
                .join(" | "),
            ),
          });
        }
      } else if (packKind === "page-title") {
        const title = clip(document.title);
        if (title) {
          add(document.documentElement, {
            title,
            h1: clip(document.querySelector("h1")?.textContent),
            path: location.pathname,
          });
        }
      } else if (packKind === "form-fields") {
        for (const el of Array.from(
          document.querySelectorAll<HTMLInputElement>(
            "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]), select, textarea",
          ),
        )) {
          const label =
            nameOf(el) ||
            clip(
              Array.from(el.labels ?? [])
                .map((l) => l.textContent)
                .join(" "),
            ) ||
            clip(el.getAttribute("title"));
          if (!label || !visible(el)) continue;
          add(el, {
            label,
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
          const legend =
            nameOf(el) ||
            clip(el.querySelector(":scope > legend")?.textContent);
          if (
            !legend ||
            !visible(el) ||
            !el.querySelector(
              "input:not([type=hidden]), select, textarea, [role=radio], [role=checkbox], [role=switch], [role=textbox], [role=combobox], [role=spinbutton]",
            )
          ) {
            continue;
          }
          add(el, {
            legend,
            fields: clip(
              Array.from(
                el.querySelectorAll("label, [role=radio], [role=checkbox]"),
              )
                .slice(0, 8)
                .map((l) => l.textContent?.trim() || nameOf(l))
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
          const name = clip(
            nameOf(el) ||
              [
                el.textContent,
                ...Array.from(
                  el.querySelectorAll("img[alt], [role=img][aria-label]"),
                  (img) => img.getAttribute("alt") || nameOf(img),
                ),
              ]
                .join(" ")
                .trim() ||
              el.getAttribute("value") ||
              el.getAttribute("title"),
            100,
          );
          if (!name || !visible(el)) continue;
          add(el, {
            name,
            context: nearby(el),
          });
        }
      } else if (packKind === "nontemporal-media") {
        for (const el of Array.from(
          document.querySelectorAll("object, embed, canvas"),
        )) {
          const name = nameOf(el) || clip(el.getAttribute("title"));
          const fallback = clip(el.textContent);
          if ((!name && !fallback) || !visible(el)) continue;
          add(el, {
            type: clip(el.getAttribute("type"), 60),
            name,
            fallback,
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
            // Only the quoted parts are text; url() and counter() are not.
            const text = Array.from(
              content.matchAll(
                /[\w-]+\((?:"(?:[^"\\]|\\.)*"|[^)"])*\)|"((?:[^"\\]|\\.)*)"/g,
              ),
              (match) => match[1] ?? "",
            ).join(" ");
            if (!/[\p{L}\p{N}]{3,}/u.test(text) || !visible(el)) continue;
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
          const block = link.closest("p, li, td")!;
          if (getComputedStyle(block).color === style.color) continue;
          // A menu entry has no surrounding text to stand out from.
          let around = clip(block.textContent, 2000);
          for (const other of Array.from(block.querySelectorAll("a"))) {
            around = around.replace(clip(other.textContent, 2000), "");
          }
          if (!/\p{L}{2,}/u.test(around)) continue;
          add(link, {
            kind: "inline link without underline",
            linkColour: style.color,
            textColour: getComputedStyle(block).color,
            context: clip(block.textContent, 200),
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
    selector: item.hit.selector.slice(0, 120),
    snippet: item.hit.html.slice(0, 400),
    ...(item.label ? { label: item.label } : {}),
    fields: item.fields,
    ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
  }));
}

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
