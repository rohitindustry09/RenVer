import { describe, expect, it } from "vitest";
import { detectProject } from "@/lib/detect";
import { generateDockerfile } from "@/lib/dockerfile";

const nextDetection = detectProject({
  exists: (p) => p === "package.json" || p === "pnpm-lock.yaml",
  read: (p) =>
    p === "package.json"
      ? JSON.stringify({
          dependencies: { next: "15.0.0" },
          scripts: { build: "next build", start: "next start" },
        })
      : null,
});

const viteDetection = detectProject({
  exists: (p) => p === "package.json",
  read: (p) =>
    p === "package.json"
      ? JSON.stringify({ devDependencies: { vite: "6.0.0" }, scripts: { build: "vite build" } })
      : null,
});

const baseOptions = { envKeys: [] as string[] };

describe("generateDockerfile", () => {
  it("returns null when the project ships its own Dockerfile", () => {
    const det = { ...nextDetection, framework: "dockerfile" as const };
    expect(generateDockerfile(det, baseOptions)).toBeNull();
  });

  it("builds a server image with install, build and start", () => {
    const out = generateDockerfile(nextDetection, baseOptions)!;
    expect(out.dockerfile).toContain("FROM node:22-slim");
    expect(out.dockerfile).toContain("corepack enable");
    expect(out.dockerfile).toContain("RUN pnpm install --frozen-lockfile");
    expect(out.dockerfile).toContain("RUN pnpm run build");
    expect(out.dockerfile).toContain("EXPOSE 3000");
    expect(out.dockerfile).toContain('CMD ["sh", "-c", "pnpm run start"]');
    expect(out.port).toBe(3000);
  });

  it("uses the detected Node version", () => {
    const out = generateDockerfile({ ...nextDetection, nodeVersion: "20" }, baseOptions)!;
    expect(out.dockerfile).toContain("FROM node:20-slim");
  });

  it("never serves hidden files, source maps or the project's own config from a static site", () => {
    const conf = generateDockerfile(
      { ...detectProject({ exists: () => false, read: () => null }), framework: "static", kind: "static", outputDir: ".", buildCommand: null },
      { envKeys: [] },
    )!.extraFiles["renver-nginx.conf"]!;
    // Hidden files such as .env and .git, and source maps that would expose the original source.
    expect(conf).toMatch(/location ~ \/\\\.[^{]*\{\s*return 404;/);
    expect(conf).toMatch(/location ~\* \\\.map\$\s*\{\s*return 404;/);
    // Files that only exist because of how the project was uploaded and built.
    for (const name of ["Dockerfile", "renver-nginx\\.conf", "package", "\\.env"]) expect(conf).toContain(name);
    // The normal site still works.
    expect(conf).toContain("try_files $uri /index.html");
  });

  it("serves static sites through nginx with SPA fallback", () => {
    const out = generateDockerfile(viteDetection, baseOptions)!;
    expect(out.dockerfile).toContain("AS build");
    expect(out.dockerfile).toContain("FROM nginx:alpine");
    expect(out.dockerfile).toContain("COPY --from=build /app/dist /usr/share/nginx/html");
    expect(out.extraFiles["renver-nginx.conf"]).toContain("try_files $uri /index.html");
    expect(out.port).toBe(80);
  });

  it("declares build args only for valid env keys", () => {
    const out = generateDockerfile(nextDetection, { envKeys: ["NEXT_PUBLIC_URL", "bad key", "X;rm"] })!;
    expect(out.dockerfile).toContain("ARG NEXT_PUBLIC_URL");
    expect(out.dockerfile).toContain("ENV NEXT_PUBLIC_URL=$NEXT_PUBLIC_URL");
    expect(out.dockerfile).not.toContain("bad key");
    expect(out.dockerfile).not.toContain("X;rm");
  });

  it("rejects a non-numeric Node version", () => {
    expect(() =>
      generateDockerfile({ ...nextDetection, nodeVersion: "20; rm -rf /" }, baseOptions),
    ).toThrow(/node version/i);
  });
});

describe("package download patience", () => {
  it("makes installs retry and wait longer, so a slow connection does not fail the build", () => {
    const out = generateDockerfile(nextDetection, baseOptions)!;
    const env = out.dockerfile.split("\n").find((line) => line.startsWith("ENV NPM_CONFIG_FETCH_RETRIES"));
    expect(env).toBeDefined();
    expect(env).toContain("NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT");
    expect(env).toContain("NPM_CONFIG_FETCH_TIMEOUT");
    expect(out.dockerfile.indexOf(env!)).toBeLessThan(out.dockerfile.indexOf("RUN pnpm install"));
  });

  it("does the same in the build stage of a static site", () => {
    const out = generateDockerfile(viteDetection, baseOptions)!;
    const first = out.dockerfile.indexOf("ENV NPM_CONFIG_FETCH_RETRIES");
    expect(first).toBeGreaterThan(-1);
    expect(first).toBeLessThan(out.dockerfile.indexOf("FROM nginx"));
  });
});

