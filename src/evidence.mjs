import { createHash } from "node:crypto";

export const MAX_INPUT_BYTES = 2 * 1024 * 1024;
export const MAX_DEPENDENCIES = 5000;

function fail(message) { throw new TypeError(message); }

function plainObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    fail(`${label} must be a plain object.`);
  }
  return value;
}

function safeText(value, label, maximum = 214) {
  if (typeof value !== "string" || value.length < 1 || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) {
    fail(`${label} is invalid.`);
  }
  return value;
}

function safePackageName(value, label) {
  const normalized = safeText(value, label);
  if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(normalized)) fail(`${label} is invalid.`);
  return normalized;
}

function safeVersion(value, label) {
  const normalized = safeText(value, label, 128);
  if (!/^[0-9a-z][0-9a-z.+_-]*$/i.test(normalized)) fail(`${label} is unsupported.`);
  return normalized;
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  }
  return value;
}

function canonicalJson(value) { return JSON.stringify(canonicalize(value)); }
function sha256(value) { return createHash("sha256").update(value).digest("hex"); }
function compareText(left, right) { return left < right ? -1 : left > right ? 1 : 0; }

export function decodeUtf8Lock(bytes) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) fail("input must be bytes.");
  if (bytes.byteLength > MAX_INPUT_BYTES) fail(`input exceeds ${MAX_INPUT_BYTES} bytes.`);
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { fail("input must be valid UTF-8."); }
}

export function parseStrictJson(text) {
  if (typeof text !== "string") fail("input must be text.");
  let index = 0;
  const whitespace = () => { while (/\s/.test(text[index] ?? "")) index += 1; };
  const string = () => {
    if (text[index] !== '"') throw new SyntaxError("Expected JSON string.");
    const start = index++;
    while (index < text.length) {
      if (text[index] === "\\") { index += 2; continue; }
      if (text[index++] === '"') return JSON.parse(text.slice(start, index));
    }
    throw new SyntaxError("Unterminated JSON string.");
  };
  const value = () => {
    whitespace();
    const token = text[index];
    if (token === "{") {
      index += 1;
      const keys = new Set();
      whitespace();
      if (text[index] === "}") { index += 1; return; }
      while (true) {
        whitespace();
        const key = string();
        if (keys.has(key)) throw new SyntaxError("Duplicate JSON object key.");
        keys.add(key);
        whitespace();
        if (text[index++] !== ":") throw new SyntaxError("Expected JSON colon.");
        value();
        whitespace();
        const separator = text[index++];
        if (separator === "}") return;
        if (separator !== ",") throw new SyntaxError("Expected JSON object separator.");
      }
    }
    if (token === "[") {
      index += 1;
      whitespace();
      if (text[index] === "]") { index += 1; return; }
      while (true) {
        value();
        whitespace();
        const separator = text[index++];
        if (separator === "]") return;
        if (separator !== ",") throw new SyntaxError("Expected JSON array separator.");
      }
    }
    if (token === '"') { string(); return; }
    const primitive = text.slice(index).match(/^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/)?.[0];
    if (!primitive) throw new SyntaxError("Invalid JSON value.");
    index += primitive.length;
  };
  value();
  whitespace();
  if (index !== text.length) throw new SyntaxError("Trailing JSON data.");
  return JSON.parse(text);
}

function dependencyTypes(root) {
  const typeSets = new Map();
  for (const [field, type] of [
    ["dependencies", "DIRECT_PRODUCTION"],
    ["devDependencies", "DIRECT_DEVELOPMENT"],
    ["optionalDependencies", "DIRECT_OPTIONAL"],
    ["peerDependencies", "DIRECT_PEER"],
  ]) {
    const group = root[field] ?? {};
    plainObject(group, `packages[\"\"].${field}`);
    for (const rawName of Object.keys(group)) {
      const name = safePackageName(rawName, `${field} package name`);
      if (!typeSets.has(name)) typeSets.set(name, new Set());
      typeSets.get(name).add(type);
    }
  }
  return new Map([...typeSets].map(([name, types]) => [name, types.size === 1 ? [...types][0] : "DIRECT_MULTIPLE"]));
}

function packageName(packagePath) {
  const marker = "node_modules/";
  const offset = packagePath.lastIndexOf(marker);
  if (offset < 0 || (offset > 0 && packagePath[offset - 1] !== "/")) return null;
  return safePackageName(packagePath.slice(offset + marker.length), "package name");
}

function linkedTarget(entry, packages) {
  if (entry.link === undefined || entry.link === false) return entry;
  if (entry.link !== true || typeof entry.resolved !== "string" || entry.resolved.length < 1 || entry.resolved.length > 512
    || entry.resolved.includes("\\") || entry.resolved.includes(":") || entry.resolved.startsWith("/")
    || entry.resolved.split("/").some((part) => !part || part === "." || part === "..")
    || !/^[A-Za-z0-9@._/-]+$/.test(entry.resolved)) fail("linked package target is invalid.");
  if (!Object.hasOwn(packages, entry.resolved)) fail("linked package target is missing.");
  return plainObject(packages[entry.resolved], "linked package target");
}

export function createDependencyEvidence(input) {
  const lock = plainObject(input, "package lock");
  if (![2, 3].includes(lock.lockfileVersion)) fail("lockfileVersion must equal 2 or 3.");
  const packages = plainObject(lock.packages, "packages");
  const root = plainObject(packages[""], "packages[\"\"]");
  const rootName = safePackageName(root.name ?? lock.name ?? "unnamed-root", "root package name");
  const rootVersion = typeof root.version === "string" && root.version ? safeVersion(root.version, "root package version") : null;
  const directTypes = dependencyTypes(root);
  const findings = [];
  let linkedDependencyCount = 0;

  for (const [packagePath, rawEntry] of Object.entries(packages)) {
    if (packagePath === "") continue;
    const packageEntry = plainObject(rawEntry, "package entry");
    const name = packageName(packagePath);
    if (!name) continue;
    const entry = linkedTarget(packageEntry, packages);
    if (packageEntry.link === true) linkedDependencyCount += 1;
    const version = safeVersion(entry.version, "package version");
    const licenseDeclared = typeof entry.license === "string" && entry.license.trim().length > 0;
    if (entry.license !== undefined && !licenseDeclared) fail("package license evidence is invalid.");
    findings.push({
      code: licenseDeclared ? "LICENSE_DECLARED" : "LICENSE_MISSING",
      package: name,
      version,
      dependency_type: packagePath === `node_modules/${name}` ? (directTypes.get(name) ?? "TRANSITIVE") : "TRANSITIVE",
    });
    if (findings.length > MAX_DEPENDENCIES) fail(`package lock exceeds ${MAX_DEPENDENCIES} dependencies.`);
  }

  findings.sort((left, right) => compareText(left.package, right.package)
    || compareText(left.version, right.version)
    || compareText(left.dependency_type, right.dependency_type)
    || compareText(left.code, right.code));
  const declared = findings.filter(({ code }) => code === "LICENSE_DECLARED").length;
  const receipt = {
    schema_version: 1,
    source_type: "NPM_PACKAGE_LOCK",
    lockfile_version: lock.lockfileVersion,
    root_package: { name: rootName, version: rootVersion },
    dependency_count: findings.length,
    direct_dependency_count: findings.filter(({ dependency_type }) => dependency_type !== "TRANSITIVE").length,
    linked_dependency_count: linkedDependencyCount,
    license_evidence_counts: { declared, missing: findings.length - declared },
    maintenance_evidence: {
      status: "NOT_AVAILABLE_IN_LOCKFILE",
      dependencies_without_evidence: findings.length,
    },
    review_decision: "REVIEW_REQUIRED",
    findings,
    accounting_effect: "NONE",
  };
  return { ...receipt, report_id: `dlmer_${sha256(canonicalJson(receipt)).slice(0, 32)}` };
}
