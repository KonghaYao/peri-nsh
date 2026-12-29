/**
 * NDJSON line framing over raw response bytes.
 *
 * A UTF-8 code point never contains the LF byte, so scanning bytes for LF can
 * split only between complete code points. Complete lines are decoded together
 * with their terminator by one TextDecoder; partial chunks stay as bytes until
 * a line ends. Characters split across network chunks (a 3-byte 「台」 or a
 * 4-byte emoji) therefore never become U+FFFD, even if the runtime's decoder
 * does not preserve state between calls.
 */
export type LineDecoder = {
  /** Adds a chunk and returns the lines it completed, without the terminator. */
  push(chunk: Uint8Array): string[];
  /** Flushes a final line without a terminator and any remaining decoder state. */
  end(): string[];
};

function combine(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  let length = 0;
  for (const chunk of chunks) length += chunk.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

export function createLineDecoder(): LineDecoder {
  const decoder = new TextDecoder("utf-8");
  let pending: Uint8Array[] = [];
  let ended = false;

  function takeLines(data: Uint8Array): string[] {
    const lines: string[] = [];
    let start = 0;
    for (let i = 0; i < data.length; i++) {
      if (data[i] !== 10) continue;
      // Include LF so every decode call ends on a clean ASCII boundary; the
      // decoder never carries an unfinished code point into the next line.
      const text = decoder.decode(data.subarray(start, i + 1), { stream: true });
      lines.push(text.endsWith("\r\n") ? text.slice(0, -2) : text.slice(0, -1));
      start = i + 1;
    }
    if (start < data.length) pending.push(data.slice(start));
    return lines;
  }

  return {
    push(chunk) {
      if (ended || !chunk.byteLength) return [];
      pending.push(chunk);
      if (!chunk.includes(10)) return [];
      const data = combine(pending);
      pending = [];
      return takeLines(data);
    },
    end() {
      if (ended) return [];
      ended = true;
      const lines: string[] = [];
      if (pending.length) {
        const data = combine(pending);
        pending = [];
        lines.push(...takeLines(data));
      }
      if (pending.length) {
        const data = combine(pending);
        pending = [];
        const text = decoder.decode(data);
        if (text) lines.push(text);
      } else {
        const tail = decoder.decode();
        if (tail) lines.push(tail);
      }
      return lines;
    },
  };
}
