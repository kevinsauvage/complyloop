import type { Page } from "playwright-core";

import type { RuntimePageSnapshot } from "./types.ts";

export async function capturePageSnapshot(
  page: Page,
  url: string,
): Promise<RuntimePageSnapshot> {
  return page.evaluate((pageUrl) => {
    function textOf(el: Element | null | undefined): string {
      if (!el) return "";
      const copy = el.cloneNode(true) as Element;
      for (const control of copy.querySelectorAll(
        "input, select, textarea, script, style",
      )) {
        control.remove();
      }
      return copy.textContent?.replace(/\s+/g, " ").trim() ?? "";
    }

    function ariaLabel(el: Element): string {
      const ids = el.getAttribute("aria-labelledby")?.trim();
      const labelled = ids
        ? ids
            .split(/\s+/)
            .map((id) => textOf(document.getElementById(id)))
            .filter(Boolean)
            .join(" ")
        : "";
      return labelled || (el.getAttribute("aria-label")?.trim() ?? "");
    }

    type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

    /** Options share a name, so the question they answer is the group's label. */
    function fieldLabel(field: Field, fields: readonly Field[]): string {
      const isOption =
        field.type === "radio" ||
        (field.type === "checkbox" &&
          fields.filter((other) => other.name === field.name).length > 1);
      if (isOption) {
        const group = field.closest(
          "fieldset, [role=radiogroup], [role=group]",
        );
        if (!group) return "";
        return ariaLabel(group) || textOf(group.querySelector("legend"));
      }
      return (
        ariaLabel(field) ||
        Array.from(field.labels ?? [], textOf)
          .filter(Boolean)
          .join(" ")
      );
    }

    function elementPath(el: Element): string {
      const parts: string[] = [];
      let current: Element | null = el;
      while (current && current !== document.body && parts.length < 6) {
        let part = current.tagName.toLowerCase();
        const role = current.getAttribute("role");
        if (role) part += `[role=${role}]`;
        const type = current.getAttribute("type");
        if (type) part += `[type=${type}]`;
        parts.unshift(part);
        current = current.parentElement;
      }
      return parts.join(">");
    }

    function landmarkRole(el: Element): string | null {
      const explicit = el.getAttribute("role")?.toLowerCase();
      if (explicit) return explicit;
      const tag = el.tagName.toLowerCase();
      const ofSection = el.closest(
        "article, aside, main, nav, section, [role='article'], [role='main'], [role='region']",
      );
      if (tag === "header") return ofSection ? null : "banner";
      if (tag === "nav") return "navigation";
      if (tag === "main") return "main";
      if (tag === "footer") return ofSection ? null : "contentinfo";
      if (tag === "aside") return "complementary";
      return null;
    }

    // Only banner navigation counts: breadcrumbs, pagination and footers legitimately differ per page.
    const bannerNavs = Array.from(
      document.querySelectorAll(
        "header nav, [role='banner'] nav, header [role='navigation'], [role='banner'] [role='navigation']",
      ),
    ).filter(
      (nav) =>
        !/breadcrumb|pagination|filter/i.test(
          nav.getAttribute("aria-label") ?? "",
        ),
    );
    const navLandmarks =
      bannerNavs.length > 0
        ? bannerNavs
        : Array.from(document.querySelectorAll("nav, [role='navigation']"));
    const navLinks: string[] = [];
    for (const nav of navLandmarks) {
      for (const anchor of nav.querySelectorAll("a[href]")) {
        const href = anchor.getAttribute("href");
        if (!href) continue;
        const label = anchor.textContent?.trim() ?? "";
        navLinks.push(`${label}::${href}`);
      }
    }

    const helpPattern =
      /(?<!\p{L})(?:help|support|contact(?:ez|er)?|chat|faq|aides?|assistance|service[-_ ]client|nous[-_ ](?:contacter|[ée]crire))(?!\p{L})/iu;
    const searchPattern = /search|recherche|buscar|suche/i;
    const helpAnchors = [...document.querySelectorAll("a[href]")].filter(
      (anchor) =>
        helpPattern.test(anchor.getAttribute("href") ?? "") ||
        helpPattern.test(anchor.textContent ?? ""),
    );
    // Only the repeated links count; one in `main` counts only when there is no other.
    const repeated = helpAnchors.filter(
      (anchor) => !anchor.closest("main, [role=main]"),
    );
    const helpLinks = (repeated.length > 0 ? repeated : helpAnchors).map(
      (anchor) =>
        `${anchor.textContent?.trim() ?? ""}::${anchor.getAttribute("href")}`,
    );

    const searchInputs: Array<{ name?: string; type: string }> = [];
    for (const input of document.querySelectorAll("input")) {
      const type = (input.getAttribute("type") ?? "text").toLowerCase();
      const name = input.getAttribute("name") ?? undefined;
      const role = input.getAttribute("role");
      const placeholder = input.getAttribute("placeholder") ?? "";
      if (
        type === "search" ||
        role === "searchbox" ||
        (name && searchPattern.test(name)) ||
        searchPattern.test(placeholder)
      ) {
        searchInputs.push({ name, type });
      }
    }

    // A link or button to a search page counts as a search mechanism.
    const searchEntries: string[] = [];
    const searchControls: Element[] = [];
    for (const control of document.querySelectorAll("a[href], button")) {
      const label = (
        control.getAttribute("aria-label") ??
        control.textContent ??
        ""
      ).trim();
      const href = control.getAttribute("href") ?? "";
      if (
        /^(?:search|rechercher|recherche|buscar|suche)$/i.test(label) ||
        /\/(?:search|recherche|buscar|suche)(?:[/?#]|$)/i.test(href)
      ) {
        searchEntries.push(label || href);
        searchControls.push(control);
      }
    }

    const sitemapLinks: string[] = [];
    let sitemapHref: string | undefined;
    let sitemapPosition: string | undefined;
    let sitemapInMain = false;
    for (const anchor of document.querySelectorAll("a[href]")) {
      const href = anchor.getAttribute("href");
      const isSitemap =
        /site[-_ ]?map|plan[-_ ]du[-_ ]site/i.test(href ?? "") ||
        /^\s*(?:site[-_ ]?map|plan du site)\s*$/i.test(
          anchor.textContent ?? "",
        );
      if (!href || !isSitemap) continue;
      sitemapLinks.push(href);
      // A link inside `main` counts only when there is no other entry point.
      const inMain = anchor.closest("main, [role=main]") !== null;
      if (!sitemapHref || (sitemapInMain && !inMain)) {
        sitemapHref = href;
        sitemapPosition = elementPath(anchor);
        sitemapInMain = inMain;
      }
    }

    const input =
      document.querySelector(
        "input[type='search'], [role='searchbox'], input[name*='search' i], input[name*='recherche' i], [role='search'] input",
      ) ?? document.querySelector("form[role='search'] input, [role='search']");
    const candidates = [...(input ? [input] : []), ...searchControls];
    const searchControl =
      candidates.find((el) => !el.closest("main, [role=main]")) ??
      candidates[0];
    const searchSelector = searchControl && elementPath(searchControl);

    const landmarkRoles: string[] = [];
    const landmarkSelector =
      "header, nav, main, footer, aside, [role='banner'], [role='navigation'], [role='main'], [role='contentinfo'], [role='search'], form[role='search']";
    for (const el of document.querySelectorAll(landmarkSelector)) {
      const role = landmarkRole(el);
      if (role) landmarkRoles.push(role);
    }

    const formFields: Array<{
      name: string;
      label: string;
      autoComplete?: string;
    }> = [];
    const fields = [
      ...document.querySelectorAll<Field>("input, select, textarea"),
    ];
    for (const field of fields) {
      const name = field.getAttribute("name");
      if (!name) continue;
      const autoComplete = field.getAttribute("autocomplete") ?? undefined;
      formFields.push({
        name,
        label: fieldLabel(field, fields),
        autoComplete,
      });
    }

    const elementIds: string[] = [];
    for (const el of document.querySelectorAll("[id]")) {
      const id = el.getAttribute("id")?.trim();
      if (id) elementIds.push(id);
    }

    const fragmentLinks: Array<{ href: string; label?: string }> = [];
    for (const anchor of document.querySelectorAll("a[href*='#']")) {
      const href = anchor.getAttribute("href");
      if (!href || href === "#") continue;
      const hashIndex = href.indexOf("#");
      if (hashIndex === -1) continue;
      const fragment = href.slice(hashIndex);
      if (fragment.length < 2) continue;
      fragmentLinks.push({
        href,
        label: anchor.textContent?.trim() || undefined,
      });
    }

    const pageHeading =
      document.querySelector("h1")?.textContent?.trim() || undefined;

    return {
      url: pageUrl,
      title: document.title,
      htmlLang: document.documentElement.getAttribute("lang")?.trim() ?? "",
      pageHeading,
      elementIds,
      fragmentLinks,
      navLinks,
      helpLinks,
      searchInputs,
      searchEntries,
      sitemapLinks,
      formFields,
      sitemapHref,
      sitemapPosition,
      searchSelector,
      landmarkRoles,
    };
  }, url);
}
