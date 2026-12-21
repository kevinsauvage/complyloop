export interface FragmentLinkRef {
  href: string;
  label?: string;
}

export interface RuntimePageSnapshot {
  url: string;
  title: string;
  htmlLang: string;
  pageHeading?: string;
  elementIds: string[];
  fragmentLinks: FragmentLinkRef[];
  navLinks: string[];
  helpLinks: string[];
  searchInputs: Array<{ name?: string; type: string }>;
  searchEntries?: string[];
  sitemapLinks: string[];
  formFields: Array<{ name: string; label: string; autoComplete?: string }>;
  sitemapHref?: string;
  sitemapPosition?: string;
  searchSelector?: string;
  landmarkRoles: string[];
}
