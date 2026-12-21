import type { Page } from "playwright-core";

/**
 * Form probes must not change state on the audited site. In-page, not a Playwright route: a second
 * route on top of the SSRF guard raced ("Route is already handled!") and killed the worker.
 */
function installWriteGuard(): void {
  const guarded = window as unknown as { __complyloopWriteGuard?: boolean };
  if (guarded.__complyloopWriteGuard) return;
  guarded.__complyloopWriteGuard = true;

  const isRead = (method: string | undefined): boolean =>
    method === undefined || /^(GET|HEAD|OPTIONS)$/i.test(method);

  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const method =
      init?.method ?? (input instanceof Request ? input.method : undefined);
    if (!isRead(method)) {
      return Promise.reject(new TypeError("Blocked by ComplyLoop audit"));
    }
    return nativeFetch(input, init);
  };

  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest & { __complyloopMethod?: string },
    method: string,
    ...rest: unknown[]
  ) {
    this.__complyloopMethod = method;
    return (nativeOpen as (...args: unknown[]) => void).call(
      this,
      method,
      ...rest,
    );
  } as typeof XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.send = function (
    this: XMLHttpRequest & { __complyloopMethod?: string },
    body?: Document | XMLHttpRequestBodyInit | null,
  ) {
    if (!isRead(this.__complyloopMethod)) {
      throw new DOMException("Blocked by ComplyLoop audit", "NetworkError");
    }
    return nativeSend.call(this, body);
  };

  navigator.sendBeacon = () => false;

  // Bubble phase on `window`: the page's own submit handlers run first.
  window.addEventListener("submit", (event) => event.preventDefault());
}

export async function withBlockedWrites<T>(
  page: Page,
  run: () => Promise<T>,
): Promise<T> {
  await page.evaluate(installWriteGuard);
  return run();
}
