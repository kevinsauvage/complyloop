const FLUSH_AT = 64 * 1024;

function* jsonParts(value: object): Generator<string> {
  let separator = "{\n";
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    yield `${separator}${JSON.stringify(key)}: `;
    separator = ",\n";
    if (!Array.isArray(entry)) {
      yield JSON.stringify(entry);
      continue;
    }
    yield "[";
    for (const [index, item] of entry.entries()) {
      yield `${index === 0 ? "\n" : ",\n"}${JSON.stringify(item) ?? "null"}`;
    }
    yield "]";
  }
  yield separator === "{\n" ? "{}" : "\n}\n";
}

/** Streamed: hosting refuses a buffered response above 4.5 MB. Lists are written one item a line. */
export function jsonDownload(payload: object, fileName: string): Response {
  const parts = jsonParts(payload);
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      let chunk = "";
      while (chunk.length < FLUSH_AT) {
        const next = parts.next();
        if (next.done) {
          if (chunk) controller.enqueue(encoder.encode(chunk));
          controller.close();
          return;
        }
        chunk += next.value;
      }
      controller.enqueue(encoder.encode(chunk));
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
