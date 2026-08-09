import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createDependencyEvidence, decodeUtf8Lock, MAX_DEPENDENCIES, MAX_INPUT_BYTES, parseStrictJson } from "../src/evidence.mjs";

const fixturePath = new URL("./fixtures/synthetic-package-lock.json", import.meta.url);
const fixtureText = await readFile(fixturePath, "utf8");
const fixture = parseStrictJson(fixtureText);

test("receipt is deterministic across property order and CRLF", () => {
  const reordered = { packages: Object.fromEntries(Object.entries(fixture.packages).reverse()), requires: true, lockfileVersion: 3, version: "1.0.0", name: "synthetic-app" };
  assert.deepEqual(createDependencyEvidence(fixture), createDependencyEvidence(reordered));
  assert.deepEqual(createDependencyEvidence(parseStrictJson(fixtureText.replaceAll("\n", "\r\n"))), createDependencyEvidence(fixture));
  assert.match(createDependencyEvidence(fixture).report_id, /^dlmer_[0-9a-f]{32}$/);
});

test("ordering and report ID do not depend on host locale collation", () => {
  const input = {
    lockfileVersion: 3,
    packages: {
      "": {},
      "node_modules/ab": { version: "1.0.0", license: "MIT" },
      "node_modules/aa": { version: "1.0.0", license: "MIT" },
    },
  };
  const original = String.prototype.localeCompare;
  String.prototype.localeCompare = () => { throw new Error("localeCompare must not be used"); };
  try {
    assert.deepEqual(createDependencyEvidence(input).findings.map(({ package: name }) => name), ["aa", "ab"]);
  } finally {
    String.prototype.localeCompare = original;
  }
});

test("root direct transitive and license evidence are classified literally", () => {
  const report = createDependencyEvidence(fixture);
  assert.deepEqual(report.root_package, { name: "synthetic-app", version: "1.0.0" });
  assert.equal(report.dependency_count, 3);
  assert.equal(report.direct_dependency_count, 2);
  assert.deepEqual(report.license_evidence_counts, { declared: 2, missing: 1 });
  assert.deepEqual(report.findings.map(({ package: name, dependency_type, code }) => [name, dependency_type, code]), [
    ["alpha", "DIRECT_PRODUCTION", "LICENSE_DECLARED"],
    ["beta", "DIRECT_DEVELOPMENT", "LICENSE_MISSING"],
    ["gamma", "TRANSITIVE", "LICENSE_DECLARED"],
  ]);
});

test("nested duplicate package names never inherit root-direct classification", () => {
  const input = structuredClone(fixture);
  input.packages["node_modules/wrapper/node_modules/alpha"] = { version: "9.0.0", license: "MIT" };
  const alpha = createDependencyEvidence(input).findings.filter(({ package: name }) => name === "alpha");
  assert.deepEqual(alpha.map(({ version, dependency_type }) => [version, dependency_type]), [
    ["1.0.0", "DIRECT_PRODUCTION"],
    ["9.0.0", "TRANSITIVE"],
  ]);
});

test("only an exact node_modules path segment enters dependency evidence", () => {
  const input = structuredClone(fixture);
  input.packages["packages/notnode_modules/private-name"] = { version: "9.0.0", license: "MIT" };
  const report = createDependencyEvidence(input);
  assert.equal(report.dependency_count, 3);
  assert.equal(JSON.stringify(report).includes("private-name"), false);
});

test("package-lock v2 scoped optional and peer dependencies remain deterministic", () => {
  const input = {
    lockfileVersion: 2,
    packages: {
      "": {
        name: "v2-root",
        optionalDependencies: { "@scope/optional": "1.0.0" },
        peerDependencies: { peer: "2.0.0" },
      },
      "node_modules/@scope/optional": { version: "1.0.0-beta.1", license: "MIT" },
      "node_modules/peer": { version: "2.0.0", license: "ISC" },
    },
  };
  const report = createDependencyEvidence(input);
  assert.equal(report.lockfile_version, 2);
  assert.deepEqual(report.findings.map(({ package: name, dependency_type }) => [name, dependency_type]), [
    ["@scope/optional", "DIRECT_OPTIONAL"],
    ["peer", "DIRECT_PEER"],
  ]);
});

test("overlapping root dependency groups are reported without arbitrary precedence", () => {
  const input = {
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { dual: "1.0.0" }, devDependencies: { dual: "1.0.0" } },
      "node_modules/dual": { version: "1.0.0", license: "MIT" },
    },
  };
  assert.equal(createDependencyEvidence(input).findings[0].dependency_type, "DIRECT_MULTIPLE");
});

test("validated npm workspace links use target evidence without exposing local paths", () => {
  const input = {
    lockfileVersion: 3,
    packages: {
      "": { name: "root", version: "1.0.0", dependencies: { "workspace-a": "1.0.0" } },
      "node_modules/workspace-a": { resolved: "packages/workspace-a", link: true },
      "packages/workspace-a": { name: "workspace-a", version: "1.0.0", license: "MIT" },
    },
  };
  const report = createDependencyEvidence(input);
  assert.equal(report.linked_dependency_count, 1);
  assert.deepEqual(report.findings[0], { code: "LICENSE_DECLARED", package: "workspace-a", version: "1.0.0", dependency_type: "DIRECT_PRODUCTION" });
  assert.equal(JSON.stringify(report).includes("packages/workspace-a"), false);
  input.packages["node_modules/workspace-a"].resolved = "../PrivateName/workspace-a";
  assert.throws(() => createDependencyEvidence(input), (error) => !error.message.includes("PrivateName"));
});

test("maintenance evidence remains unavailable and no compatibility verdict is emitted", () => {
  const report = createDependencyEvidence(fixture);
  assert.deepEqual(report.maintenance_evidence, { status: "NOT_AVAILABLE_IN_LOCKFILE", dependencies_without_evidence: 3 });
  assert.equal(report.review_decision, "REVIEW_REQUIRED");
  assert.equal(report.accounting_effect, "NONE");
  const serialized = JSON.stringify(report).toLowerCase();
  assert.equal(serialized.includes("compatible"), false);
  assert.equal(serialized.includes("maintained"), false);
});

test("registry credentials integrity scripts paths and raw input are omitted", () => {
  const report = createDependencyEvidence(fixture);
  const serialized = JSON.stringify(report);
  for (const secret of ["synthetic-value", "synthetic-integrity", "synthetic-private-command", "PrivateName", "private-workspace-name", "registry.example.test", fixtureText]) {
    assert.equal(serialized.includes(secret), false, secret);
  }
  assert.equal(Object.hasOwn(report, "input_sha256"), false);
  const changedIgnoredFields = structuredClone(fixture);
  changedIgnoredFields.packages["node_modules/alpha"].resolved = "https://registry.example.test/other.tgz?auth=other-synthetic-value";
  changedIgnoredFields.packages["node_modules/alpha"].integrity = "sha512-other-synthetic-integrity";
  changedIgnoredFields.packages["node_modules/alpha"].scripts.install = "other-synthetic-private-command";
  assert.equal(createDependencyEvidence(changedIgnoredFields).report_id, report.report_id);
});

test("secret-bearing or local-path package names and versions fail closed without echo", () => {
  for (const [packagePath, version, marker] of [
    ["node_modules/safe-name", ["https", "://user:private-value@registry.example.test/pkg"].join(""), "private-value"],
    ["node_modules/C:/Users/PrivateName/pkg", "1.0.0", "PrivateName"],
  ]) {
    const input = { lockfileVersion: 3, packages: { "": {}, [packagePath]: { version } } };
    assert.throws(() => createDependencyEvidence(input), (error) => !error.message.includes(marker));
  }
});

test("malformed duplicate unsupported oversized and invalid UTF-8 inputs fail closed", () => {
  assert.throws(() => parseStrictJson('{"lockfileVersion":3,"lockfileVersion":2}'), /Duplicate/);
  assert.throws(() => parseStrictJson("{"), SyntaxError);
  assert.throws(() => createDependencyEvidence({ lockfileVersion: 1, packages: { "": {} } }), /2 or 3/);
  assert.throws(() => decodeUtf8Lock(Buffer.from([0xff])), /valid UTF-8/);
  assert.throws(() => decodeUtf8Lock(Buffer.alloc(MAX_INPUT_BYTES + 1, 0x61)), /exceeds/);
  const packages = { "": {} };
  for (let index = 0; index <= MAX_DEPENDENCIES; index += 1) packages[`node_modules/p${index}`] = { version: "1.0.0" };
  assert.throws(() => createDependencyEvidence({ lockfileVersion: 3, packages }), /5000/);
});

test("CLI emits the receipt and rejects duplicate options without echoing paths", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dependency-evidence-"));
  const input = path.join(directory, "private-path-package-lock.json");
  await writeFile(input, fixtureText);
  const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
  const success = spawnSync(process.execPath, [cli, "--input", input], { encoding: "utf8" });
  assert.equal(success.status, 0, success.stderr);
  assert.equal(JSON.parse(success.stdout).dependency_count, 3);
  const duplicate = spawnSync(process.execPath, [cli, "--input", input, "--input", input], { encoding: "utf8" });
  assert.equal(duplicate.status, 2);
  assert.equal(duplicate.stderr.includes(input), false);
  const missing = spawnSync(process.execPath, [cli, "--input", path.join(directory, "secret-name.json")], { encoding: "utf8" });
  assert.equal(missing.status, 2);
  assert.equal(missing.stderr.includes("secret-name"), false);
  await writeFile(input, Buffer.alloc(MAX_INPUT_BYTES + 1, 0x61));
  const oversized = spawnSync(process.execPath, [cli, "--input", input], { encoding: "utf8" });
  assert.equal(oversized.status, 2);
  assert.match(oversized.stderr, /2097152/);
});
