# Security Policy

## Threat Posture

SkillForge processes untrusted external repositories, `SKILL.md` / `AGENTS.md` / `.cursorrules` files, and `.skillpack.zip` archives. Accordingly:

1. **Zero Execution During Analysis:** Repository import, parsing, validation, and static security linting never execute imported scripts or binaries.
2. **Host Protection:** When Docker or Podman is unavailable, SkillForge enforces **`static-only` mode** and refuses to run untrusted skill code on the host. When a container runtime is used, execution is constrained via `--network=none`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--user=65534:65534`, `--pids-limit=64`, and `--memory=128m`.
3. **Archive & Path Safety:** Both `entryPath` and `unsafeOriginalName` ZIP headers are checked to prevent Zip-Slip traversal, drive escapes, and symlink escapes.
4. **SSRF Prevention:** Public GitHub import strictly restricts fetches to `https://github.com`, `https://api.github.com`, and `https://raw.githubusercontent.com`.
5. **Credential Hygiene:** Never commit `.env` files, tokens, or private keys. Inspect staged diffs before publishing.

## Reporting a Vulnerability

Please do not open public GitHub issues for sensitive security vulnerabilities. Report vulnerabilities privately to the repository maintainers with reproduction steps, affected versions, and impact scope.
