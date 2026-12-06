import type { VirtualRepoFile } from "@skillforge/core";

export interface GitHubRepoRef {
  owner: string;
  repo: string;
  normalizedUrl: string;
}

const OWNER_REPO_REGEX = /^[A-Za-z0-9_.-]{1,100}$/;

/**
 * Strictly parses a public GitHub repository URL or `owner/repo` shorthand.
 * Blocks SSRF by only accepting github.com HTTPS origins and valid owner/repo identifiers.
 */
export function parsePublicGitHubRepoUrl(input: string): GitHubRepoRef {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("GitHub repository URL must not be empty.");
  }

  let owner: string;
  let repo: string;

  if (!trimmed.includes("://") && /^[^/\s]+\/[^/\s]+$/.test(trimmed)) {
    const parts = trimmed.split("/");
    owner = parts[0] ?? "";
    repo = (parts[1] ?? "").replace(/\.git$/i, "");
  } else {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error("Invalid repository URL format.");
    }
    if (url.protocol !== "https:") {
      throw new Error("Only HTTPS GitHub URLs are permitted.");
    }
    if (url.hostname.toLowerCase() !== "github.com") {
      throw new Error(
        `Unsupported host '${url.hostname}'. Only public github.com repositories are allowed.`,
      );
    }
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments.length < 2) {
      throw new Error(
        "GitHub URL must include owner and repository name (https://github.com/owner/repo).",
      );
    }
    owner = segments[0] ?? "";
    repo = (segments[1] ?? "").replace(/\.git$/i, "");
  }

  if (
    !OWNER_REPO_REGEX.test(owner) ||
    !OWNER_REPO_REGEX.test(repo) ||
    owner === "." ||
    owner === ".." ||
    repo === "." ||
    repo === ".."
  ) {
    throw new Error("Invalid GitHub owner or repository name.");
  }

  return {
    owner,
    repo,
    normalizedUrl: `https://github.com/${owner}/${repo}`,
  };
}

function isRelevantImportPath(repoPath: string): boolean {
  const lower = repoPath.toLowerCase();
  if (lower.includes("node_modules/") || lower.startsWith("dist/") || lower.startsWith(".git/")) {
    return false;
  }
  const base = lower.split("/").pop() ?? "";
  return (
    base === "skill.md" ||
    base === "agents.md" ||
    base === "claude.md" ||
    base === ".cursorrules" ||
    base === "skillforge.json" ||
    base.endsWith(".skillpack.json") ||
    (lower.includes(".cursor/rules/") && base.endsWith(".mdc")) ||
    base === "package.json" ||
    base === "pyproject.toml" ||
    base === "readme.md" ||
    base === "dockerfile" ||
    lower.startsWith(".github/workflows/") ||
    /\.(sh|ps1)$/.test(base)
  );
}

export async function fetchPublicGitHubRepoFiles(
  repoUrlOrSlug: string,
  options: { fetchImpl?: typeof fetch; token?: string; maxFiles?: number } = {},
): Promise<{ ref: GitHubRepoRef; files: VirtualRepoFile[]; defaultBranch: string }> {
  const ref = parsePublicGitHubRepoUrl(repoUrlOrSlug);
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const maxFiles = options.maxFiles ?? 30;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "SkillForge-Static-Importer/0.3.0",
  };
  const token = options.token ?? process.env.GITHUB_TOKEN;
  if (token && token.trim().length > 0) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }

  const repoApiUrl = `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
  const repoResp = await fetchFn(repoApiUrl, {
    headers,
    signal: AbortSignal.timeout(10000),
  });
  if (!repoResp.ok) {
    if (repoResp.status === 404) {
      throw new Error(`Public GitHub repository '${ref.owner}/${ref.repo}' was not found.`);
    }
    if (repoResp.status === 403 || repoResp.status === 429) {
      throw new Error(
        "GitHub API rate limit reached. Configure GITHUB_TOKEN or import a local folder/archive instead.",
      );
    }
    throw new Error(`GitHub API error (${repoResp.status}) when inspecting repository.`);
  }

  const repoMeta = (await repoResp.json()) as {
    default_branch?: string;
    private?: boolean;
  };
  if (repoMeta.private) {
    throw new Error("Private repositories are out of scope for public GitHub import.");
  }

  const defaultBranch = repoMeta.default_branch ?? "main";
  const treeApiUrl = `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/git/trees/${encodeURIComponent(defaultBranch)}?recursive=1`;
  const treeResp = await fetchFn(treeApiUrl, {
    headers,
    signal: AbortSignal.timeout(10000),
  });
  if (!treeResp.ok) {
    throw new Error(`Could not list repository file tree (${treeResp.status}).`);
  }

  const treeJson = (await treeResp.json()) as {
    tree?: Array<{ path?: string; type?: string; size?: number }>;
  };

  const candidates = (treeJson.tree ?? [])
    .filter(
      (item): item is { path: string; type: string; size?: number } =>
        item.type === "blob" &&
        typeof item.path === "string" &&
        (item.size ?? 0) <= 256 * 1024 &&
        isRelevantImportPath(item.path),
    )
    .slice(0, maxFiles);

  const files: VirtualRepoFile[] = [];
  for (const item of candidates) {
    const encodedPath = item.path
      .split("/")
      .map((s) => encodeURIComponent(s))
      .join("/");
    const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/${encodeURIComponent(defaultBranch)}/${encodedPath}`;
    const blobResp = await fetchFn(rawUrl, {
      headers: { "User-Agent": "SkillForge-Static-Importer/0.3.0" },
      signal: AbortSignal.timeout(8000),
    });
    if (!blobResp.ok) continue;
    const content = await blobResp.text();
    files.push({
      path: item.path,
      content,
      sizeBytes: Buffer.byteLength(content, "utf8"),
    });
  }

  return { ref, files, defaultBranch };
}
