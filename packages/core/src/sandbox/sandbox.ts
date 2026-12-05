import type { SandboxStatus, SkillPackage } from "../types.js";

export const DEFAULT_SANDBOX_POLICY: SandboxStatus["policy"] = {
  networkDisabled: true,
  readOnlyRootFs: true,
  dropAllCapabilities: true,
  noNewPrivileges: true,
  memoryLimit: "128m",
  cpuLimit: "0.5",
  pidsLimit: 64,
};

export function createStaticOnlyStatus(reason: string): SandboxStatus {
  return {
    available: false,
    runtime: null,
    mode: "static-only",
    reason,
    policy: { ...DEFAULT_SANDBOX_POLICY },
  };
}

export interface ContainerRunPlan {
  executable: "docker" | "podman";
  args: string[];
  allowedCapabilities: string[];
}

/**
 * Builds hardened container isolation arguments enforcing disabled network,
 * read-only rootfs, dropped Linux capabilities, no-new-privileges, non-root user,
 * memory/CPU/PID limits, and explicit workspace mount bounds.
 */
export function buildContainerRunPlan(options: {
  runtime: "docker" | "podman";
  image: string;
  workspaceDir: string;
  command: string[];
  skill: SkillPackage;
}): ContainerRunPlan {
  if (options.workspaceDir.includes("\0") || options.workspaceDir.includes("..")) {
    throw new Error("Refused to build container mount with unsafe workspace path.");
  }

  // Allowlist must explicitly come from skill's declared subprocessAllowlist
  const allowedCapabilities = [...options.skill.permissions.subprocessAllowlist];

  const args = [
    "run",
    "--rm",
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    `--pids-limit=${DEFAULT_SANDBOX_POLICY.pidsLimit}`,
    `--memory=${DEFAULT_SANDBOX_POLICY.memoryLimit}`,
    `--cpus=${DEFAULT_SANDBOX_POLICY.cpuLimit}`,
    "--user=65534:65534",
    "--tmpfs=/tmp:rw,noexec,nosuid,size=32m",
    "--mount",
    `type=bind,source=${options.workspaceDir},target=/workspace,readonly`,
    "--workdir",
    "/workspace",
    options.image,
    ...options.command,
  ];

  return {
    executable: options.runtime,
    args,
    allowedCapabilities,
  };
}
