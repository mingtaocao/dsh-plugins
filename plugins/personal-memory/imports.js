import { fromBufferPromise } from "yauzl";
import { parseImport } from "./history.js";

export const maxUploadBytes = 48 * 1024 * 1024;
const maxExpandedBytes = 96 * 1024 * 1024;
const exportNames = {
  chatgpt: /^conversations(?:[-_][0-9]+)?\.json$/i,
  claude: /^conversations(?:[-_][0-9]+)?\.json$/i,
  deepseek: /(?:^|\/)chat_sessions\/[^/]+\.json$/i,
};

async function readArchive(file, source, remaining, signal) {
  const pattern = exportNames[source];
  if (!pattern) throw Error("Claude Code 请使用会话 JSONL 文件。");
  const zip = await fromBufferPromise(Buffer.from(await file.arrayBuffer()), { lazyEntries: true });
  const documents = [];
  const maxDocuments = source === "deepseek" ? 3000 : 128;
  try {
    for await (const entry of zip.eachEntry()) {
      signal?.throwIfAborted();
      const path = source === "deepseek" ? entry.fileName : entry.fileName.split("/").at(-1);
      if (!pattern.test(path) || entry.fileName.startsWith("__MACOSX/")) continue;
      remaining -= entry.uncompressedSize;
      if (remaining < 0 || documents.length >= maxDocuments) throw Error("导出包中的会话文件过多或解压后超过 96 MiB。");
      const stream = await zip.openReadStreamPromise(entry);
      const chunks = [];
      let size = 0;
      for await (const chunk of stream) {
        signal?.throwIfAborted();
        size += chunk.length;
        if (size > entry.uncompressedSize) throw Error("ZIP 内的会话文件大小无效。");
        chunks.push(chunk);
      }
      documents.push(Buffer.concat(chunks).toString("utf8"));
    }
  } finally {
    zip.close();
  }
  if (!documents.length) throw Error(source === "deepseek" ? "导出包里没有找到 chat_sessions 下的会话 JSON。"
    : "导出包里没有找到 conversations.json 或分卷会话文件。");
  return { documents, remaining };
}

export async function parseFiles(files, source, project, signal) {
  if (!files.length || files.length > 128 || files.some(file => typeof file.text !== "function"))
    throw Error("请选择 1–128 个会话文件或一个导出 ZIP。");
  if (files.reduce((bytes, file) => bytes + file.size, 0) > maxUploadBytes)
    throw Error("单批文件总大小不能超过 48 MiB。");
  let remaining = maxExpandedBytes;
  let skipped = 0;
  const sessions = [];
  for (const file of files) {
    signal?.throwIfAborted();
    let documents;
    if (/\.zip$/i.test(file.name)) {
      ({ documents, remaining } = await readArchive(file, source, remaining, signal));
    } else {
      remaining -= file.size;
      if (remaining < 0) throw Error("会话文件总大小超过 96 MiB。");
      documents = [await file.text()];
    }
    for (const raw of documents) {
      try {
        const parsed = parseImport(source, raw, project, { allowEmpty: true });
        sessions.push(...parsed.sessions);
        skipped += parsed.skipped;
      } catch (error) {
        if (source !== "deepseek" || !(error instanceof SyntaxError)) throw error;
        skipped++;
      }
    }
  }
  if (!sessions.length) throw Error("没有识别到会话。请确认导出格式和所选来源。");
  return { sessions, skipped };
}
