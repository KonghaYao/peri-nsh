import { expect, test } from "nsh/test";
import { createLineDecoder } from "../../src/chat/stream-lines";

const encoder = new TextEncoder();

function decodeChunks(chunks: Uint8Array[]): string[] {
  const decoder = createLineDecoder();
  const lines: string[] = [];
  for (const chunk of chunks) lines.push(...decoder.push(chunk));
  lines.push(...decoder.end());
  return lines;
}

function byteChunks(bytes: Uint8Array): Uint8Array[] {
  return Array.from(bytes, (_, i) => bytes.subarray(i, i + 1));
}

const text = "后台任务委派 🌍";
const events = [
  { type: "delta", text },
  { type: "done", sessionId: "s", text, stopReason: "end_turn" },
];
const payload = events.map((event) => JSON.stringify(event) + "\n").join("");

test("NDJSON 中「台」和 4 字节 emoji 在任意字节边界拆块后完整解码", () => {
  const bytes = encoder.encode(payload);
  for (let at = 0; at <= bytes.length; at++) {
    const lines = decodeChunks([bytes.subarray(0, at), bytes.subarray(at)]);
    expect(lines).toEqual(events.map((event) => JSON.stringify(event)));
    expect(lines.join("")).not.toContain("\uFFFD");
  }
});

test("逐字节 chunk 与事件跨块拆分都不丢行、不吞尾字符", () => {
  const bytes = encoder.encode(payload);
  const lines = decodeChunks(byteChunks(bytes));
  expect(lines).toEqual(events.map((event) => JSON.stringify(event)));
  expect(lines.map((line) => JSON.parse(line))).toEqual(events);
  expect(lines.join("")).not.toContain("\uFFFD");
});

test("「台」按 3 个字节拆开、emoji 按 4 个字节拆开时仍是一个字符", () => {
  const tai = encoder.encode("台");
  const emoji = encoder.encode("🌍");
  expect(tai.length).toBe(3);
  expect(emoji.length).toBe(4);
  const lines = decodeChunks([
    ...byteChunks(tai),
    encoder.encode("前面"),
    ...byteChunks(emoji),
    encoder.encode("后面\n"),
  ]);
  expect(lines).toEqual(["台前面🌍后面"]);
  expect(lines[0]).not.toContain("\uFFFD");
});

test("CRLF、空行与无结尾换行的最后一行在 end() 时正确收尾", () => {
  const bytes = encoder.encode('{"text":"台🌍"}\r\n\r\n{"text":"末行"}\r\n{"text":"无换行"');
  const lines = decodeChunks(byteChunks(bytes));
  expect(lines).toEqual(['{"text":"台🌍"}', "", '{"text":"末行"}', '{"text":"无换行"']);
});

test("未收到换行前不提前解码，空 chunk 与重复 end() 不影响结果", () => {
  const bytes = encoder.encode(text + "\n");
  const decoder = createLineDecoder();
  const cut = 4; // 切在「台」的三个字节中
  expect(decoder.push(bytes.subarray(0, cut))).toEqual([]);
  expect(decoder.push(new Uint8Array(0))).toEqual([]);
  const lines = decoder.push(bytes.subarray(cut));
  expect(lines).toEqual([text]);
  expect(decoder.end()).toEqual([]);
  expect(decoder.push(encoder.encode("ignored\n"))).toEqual([]);
});
