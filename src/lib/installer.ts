export const INSTALLABLE_TOOLS = ["caddy", "git", "node", "docker", "cloudflared", "ollama"] as const;
export type InstallableTool = (typeof INSTALLABLE_TOOLS)[number];

export interface InstallStep {
  command: string;
  args: string[];
  /** Exit codes that count as success; defaults to [0]. */
  okExitCodes?: number[];
}

/** winget exits non-zero when the package is already installed or has no newer version. */
const WINGET_UPDATE_NOT_APPLICABLE = 0x8a15002b;
const WINGET_ALREADY_INSTALLED = 0x8a150061;

export interface InstallPlan {
  description: string;
  steps: InstallStep[];
}

export type InstallPlanResult = { ok: true; plan: InstallPlan } | { ok: false; error: string };

const WINGET_IDS: Record<InstallableTool, string> = {
  caddy: "CaddyServer.Caddy",
  git: "Git.Git",
  node: "OpenJS.NodeJS.LTS",
  docker: "Docker.DockerDesktop",
  cloudflared: "Cloudflare.cloudflared",
  ollama: "Ollama.Ollama",
};

const BREW_ARGS: Record<InstallableTool, string[]> = {
  caddy: ["install", "caddy"],
  git: ["install", "git"],
  node: ["install", "node"],
  docker: ["install", "--cask", "docker"],
  cloudflared: ["install", "cloudflared"],
  ollama: ["install", "ollama"],
};

/** Constant scripts only: nothing user-supplied is ever interpolated into these. */
const LINUX_SCRIPTS: Record<InstallableTool, string> = {
  git: "apt-get update -y && apt-get install -y git",
  docker: "curl -fsSL https://get.docker.com | sh",
  node: "curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs",
  cloudflared: [
    "mkdir -p /usr/share/keyrings",
    "curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg",
    "echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' > /etc/apt/sources.list.d/cloudflared.list",
    "apt-get update -y",
    "apt-get install -y cloudflared",
  ].join(" && "),
  caddy: [
    "apt-get update -y",
    "apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gpg",
    "curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg",
    "curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list",
    "apt-get update -y",
    "apt-get install -y caddy",
    "systemctl disable --now caddy || true",
  ].join(" && "),
  // Ollama: the archive goes to a temporary file first and is tested (a cut-off download once left a working command with a
  // missing runner), then unpacked, and the runner folder is checked. Running this again repairs a broken install.
  ollama: [
    "set -e",
    'case "$(uname -m)" in x86_64|amd64) arch=amd64;; aarch64|arm64) arch=arm64;; *) echo "Unsupported CPU: $(uname -m)" >&2; exit 1;; esac',
    "command -v zstd >/dev/null 2>&1 || (apt-get update -y && apt-get install -y zstd)",
    'tmp=$(mktemp /tmp/renver-ollama.XXXXXX)',
    "trap 'rm -f \"$tmp\"' EXIT",
    'curl -fL --retry 3 --retry-delay 5 -o "$tmp" "https://ollama.com/download/ollama-linux-$arch.tar.zst"',
    'zstd -t "$tmp"',
    'tar -I zstd -xf "$tmp" -C /usr',
    'test -x /usr/bin/ollama && test -d /usr/lib/ollama || { echo "The Ollama runner is missing after unpacking (/usr/lib/ollama). Run Repair." >&2; exit 1; }',
  ].join("\n"),
};

export function isInstallableTool(value: string): value is InstallableTool {
  return (INSTALLABLE_TOOLS as readonly string[]).includes(value);
}

export function getInstallPlan(
  tool: InstallableTool,
  platform: string,
  isAdmin: boolean,
): InstallPlanResult {
  if (platform === "win32") {
    const id = WINGET_IDS[tool];
    return {
      ok: true,
      plan: {
        description: `winget install ${id}`,
        steps: [
          {
            command: "winget",
            args: ["install", "--id", id, "-e", "--silent", "--accept-package-agreements", "--accept-source-agreements"],
            okExitCodes: [0, WINGET_UPDATE_NOT_APPLICABLE, WINGET_ALREADY_INSTALLED],
          },
        ],
      },
    };
  }
  if (platform === "darwin") {
    const args = BREW_ARGS[tool];
    return {
      ok: true,
      plan: { description: `brew ${args.join(" ")}`, steps: [{ command: "brew", args }] },
    };
  }
  if (platform === "linux") {
    if (!isAdmin) {
      return { ok: false, error: "Installing packages needs root. Run the panel as root, or use scripts/install.sh with sudo." };
    }
    return {
      ok: true,
      plan: {
        description: tool === "docker" ? "official Docker install script (get.docker.com)" : `apt-get install ${tool}`,
        steps: [{ command: "sh", args: ["-c", LINUX_SCRIPTS[tool]] }],
      },
    };
  }
  return { ok: false, error: `Automatic install is not supported on ${platform}.` };
}
