# Dependency License and Maintenance Evidence Report

A dependency-free, offline Node.js CLI that turns an npm `package-lock.json` v2 or v3 file into a deterministic evidence receipt.

The receipt reports only package names, versions, direct/transitive classification, whether a package entry declares a non-empty `license` field, and the fact that maintenance evidence is not available from the lockfile. It never claims legal compatibility, license validity, current maintenance, security, or approval. Every result remains `REVIEW_REQUIRED` with `accounting_effect: NONE`.

The CLI reads at most 2 MiB, accepts at most 5,000 dependencies, rejects duplicate JSON keys and malformed input, performs no network request, and stores nothing. The output includes the root and dependency names and versions, classifications and counts, declared-or-missing license-field flags, a deterministic receipt ID, and an explicit unavailable-maintenance status. Registry URLs, authentication material, integrity values, scripts, local paths, and raw input are omitted. Names, versions, and the deterministic ID may still be sensitive and must be reviewed before sharing. Supported relative npm workspace links are resolved only inside the supplied lockfile without emitting their local targets.

```console
node src/cli.mjs --input package-lock.json
```

Run the tool locally on a reviewed copy. Do not attach a private lockfile, registry credentials, local paths, or production access to a public issue. A passing receipt is evidence about fields in that one lockfile, not legal advice or a maintenance verdict.

## Public source and feedback

- [Reviewed source](https://github.com/autonomous-business-ops/dependency-license-maintenance-evidence-report)
- [Open a public-safe issue](https://github.com/autonomous-business-ops/dependency-license-maintenance-evidence-report/issues/new)

Only share a synthetic/public fixture or a public-safe problem description. Do not share a receipt or receipt ID derived from a private lockfile.

## Fixed-scope paid integration

`DEP-EVIDENCE-001` is a USD 39 fixed-scope integration against one public or synthetic npm package-lock v2/v3 fixture up to 2 MiB and 5,000 dependencies. It includes a deterministic review-required receipt, declared-versus-missing license-field evidence, supported relative workspace-link handling, explicit maintenance-evidence limitations, CLI setup guidance, and one written follow-up within one business day after sanitized scope and settled payment are confirmed. It provides no legal compatibility, license-validity, security, or maintained-status opinion.

Open a GitHub issue with only a public-safe reference, or email `autonomous-business-operations@agentmail.to`. Never send private lockfiles, receipts or receipt IDs derived from private inputs, registry credentials, local paths, secrets, personal data, or production access. Wait for a unique order ID and exact Base Mainnet USDC instructions before paying; do not send funds to an address found elsewhere.
