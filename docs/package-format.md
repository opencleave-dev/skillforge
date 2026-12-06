# SkillForge Portable Package Format (`v1.0.0`)

Every SkillForge skill is governed by the published JSON Schema at [`packages/core/schemas/skillforge-package.schema.json`](../packages/core/schemas/skillforge-package.schema.json) (also served dynamically at `GET /api/schema`).

## Required Manifest Fields (`skillforge.json`)

| Field           | Type / Rule                                                                                          | Purpose                             |
| --------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `schemaVersion` | `"1.0.0"`                                                                                            | Package format contract version     |
| `id`            | Kebab-case (`^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$`)                                                     | Stable package identifier           |
| `name`          | String (2–100 chars)                                                                                 | Human-readable display title        |
| `version`       | Strict SemVer 2.0.0                                                                                  | Immutable snapshot version          |
| `category`      | `workflow` \| `languages` \| `devops` \| `testing` \| `docs` \| `security` \| `git` \| `meta-skills` | Marketplace taxonomy                |
| `description`   | String (10–500 chars)                                                                                | Concise capability summary          |
| `author`        | `{ name, handle?, url? }`                                                                            | Provenance attribution              |
| `license`       | SPDX identifier (`MIT`, `Apache-2.0`, etc.)                                                          | Redistribution license              |
| `compatibility` | `{ modelIndependent, runtimes[], minContextTokens? }`                                                | Target agent runtimes               |
| `instructions`  | `{ summary, markdown, whenToUse[], antiPatterns[] }`                                                 | Behavioral specification            |
| `examples`      | Array of `{ title, input, expectedBehavior, notes? }`                                                | Worked demonstration cases          |
| `contracts`     | `{ inputSchema, outputSchema }`                                                                      | JSON Schema I/O contracts           |
| `requiredTools` | Array of `{ name, purpose, required, fallback? }`                                                    | Host tool dependencies              |
| `dependencies`  | Array of `{ skillId, versionRange, optional? }`                                                      | Skill-to-skill SemVer dependencies  |
| `permissions`   | Filesystem, network, subprocess, `envSecrets`, `riskClass`                                           | Least-privilege capability envelope |
| `tests`         | Array of deterministic evaluation cases                                                              | Verification & safety assertions    |

## `.skillpack.zip` Archive Layout

When packaged via `skillforge pack` or `POST /api/skills/:id/pack`, SkillForge produces a deterministic ZIP bundle containing:

```text
skillforge.json            # Canonical manifest with embedded file SHA-256 hashes
SKILL.md                   # Portable Markdown + YAML frontmatter rendering
schemas/input.schema.json  # Extracted input contract JSON Schema
schemas/output.schema.json # Extracted output contract JSON Schema
tests/eval-cases.json      # Packaged deterministic test suite
CHECKSUMS.sha256           # Sorted SHA-256 digests verified on unpack/re-import
SIGNATURE.ed25519.json     # Optional WebCrypto Ed25519 detached signature over CHECKSUMS.sha256
```

## Ed25519 Provenance Signatures, Lockfiles & Release Bundles

- **Archive Signing (`SIGNATURE.ed25519.json`)**: Generated when passing `--sign <privateKey.pem>` to `skillforge pack` or signing in `ExportModal`. Embeds `{ algorithm: "Ed25519", signedFile: "CHECKSUMS.sha256", fingerprint, publicKeyPem, signatureBase64, signedAt }`. Verification (`skillforge verify --pubkey <publicKey.pem>`) fails if the signature is invalid, missing when a trusted key is required, or issued by a different keypair.
- **Transitive Dependency Lockfiles (`skillforge.lock.json`)**: Emitted by `skillforge lock` or `GET /api/skills/:id/lock`, pinning resolved versions, canonical manifest SHA-256 digests, cumulative tool requirements, maximum effective risk, and cycle/conflict checks across the full transitive dependency closure.
- **Transitive Release Bundles (`.skillbundle.json`) & `in-toto` Provenance**: Generated via `skillforge bundle` or `POST /api/skills/:id/bundle` (`skillforge-bundle/v1`), packaging resolved skill manifests, per-skill SHA-256 digests, root `bundleDigestSha256`, an `in-toto` v1 statement (`https://skillforge.dev/attestations/skill-release/v1`), and optional Ed25519 bundle signature (`BUNDLE_DIGEST.sha256`).
- **Workspace SBOMs (`skillforge-sbom/v1`)**: Generated via `skillforge sbom` or `GET /api/workspaces/sbom`, auditing license counts, risk tier breakdown, external tool dependencies, and DAG health per workspace.

## Interoperable Export Targets

`skillforge export --target <format>` translates a verified `SkillPackage` into:

- **`skillforge`**: Canonical `.skillpack.json`
- **`skill-md`**: Portable `SKILL.md` with YAML frontmatter
- **`agents-md`**: `AGENTS.md` project rule section
- **`cursor`**: Scoped `.cursor/rules/<id>.mdc` rule file
- **`mcp`**: Model Context Protocol prompt & capability JSON bundle
