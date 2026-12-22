import type { Frame, Page, Worker } from "playwright-core";

/**
 * Second layer behind `blockWriteRequests`: it also stops native submits before
 * the page leaves.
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

function silence(target: Frame | Worker): Promise<void> {
  return (target as Frame).evaluate(() => {
    globalThis.WebSocket.prototype.send = () => undefined;
  });
}

/** No request route sees socket messages, so they are dropped in every frame and worker. */
export async function silenceSockets(page: Page): Promise<() => void> {
  // A frame or worker that is already gone cannot send anything.
  const onNew = (target: Frame | Worker) =>
    void silence(target).catch(() => undefined);
  page.on("framenavigated", onNew);
  page.on("worker", onNew);
  await silence(page.mainFrame());
  await Promise.all(
    [...page.frames().slice(1), ...page.workers()].map((target) =>
      silence(target).catch(() => undefined),
    ),
  );
  return () => {
    page.off("framenavigated", onNew);
    page.off("worker", onNew);
  };
}
