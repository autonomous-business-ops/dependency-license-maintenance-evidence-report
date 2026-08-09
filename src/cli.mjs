#!/usr/bin/env node
import { open } from "node:fs/promises";
import path from "node:path";

import { createDependencyEvidence, decodeUtf8Lock, MAX_INPUT_BYTES, parseStrictJson } from "./evidence.mjs";

function options(argv) {
  let input;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== "--input" || !argv[index + 1]) throw new TypeError("Unknown or incomplete option.");
    if (input) throw new TypeError("--input may be provided only once.");
    input = argv[++index];
  }
  if (!input) throw new TypeError("Usage: --input package-lock.json");
  return { input };
}

async function boundedRead(filePath) {
  const handle = await open(filePath, "r");
  try {
    const chunks = [];
    let total = 0;
    while (true) {
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, MAX_INPUT_BYTES + 1 - total));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > MAX_INPUT_BYTES) throw new TypeError(`input exceeds ${MAX_INPUT_BYTES} bytes.`);
      chunks.push(chunk.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, total);
  } finally { await handle.close(); }
}

async function main() {
  const parsed = options(process.argv.slice(2));
  const bytes = await boundedRead(path.resolve(parsed.input));
  const lock = parseStrictJson(decodeUtf8Lock(bytes));
  process.stdout.write(`${JSON.stringify(createDependencyEvidence(lock), null, 2)}\n`);
}

main().catch((error) => {
  const message = error instanceof TypeError || error instanceof SyntaxError ? error.message : "Input could not be read or processed.";
  process.stderr.write(`${message}\n`);
  process.exitCode = 2;
});
