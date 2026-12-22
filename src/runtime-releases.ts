import { z } from "zod";
import { DriverError } from "./errors.js";
import { antigravityRule } from "./providers/acp.js";
import { claudeRule } from "./providers/claude-agent.js";
import type { CliRule } from "./providers/cli-check.js";
import { codexRule } from "./providers/codex-controls.js";
import { signedByClaudeRelease } from "./release-signature.js";
import type { ProviderRuntimeKind } from "./runtime-types.js";

export interface Release {
  version: string;
  url: string;
  algorithm: "sha256" | "sha512";
  /** Lowercase hex, as the vendor published it. */
  digest: string;
  /** Absent when the vendor publishes no size. */
  bytes?: number;
}
/** One vendor's official release channel, and what to do with a release. */
export interface RuntimeVendor {
  rule: CliRule;
  /** Every origin a request or redirect may use. */
  origins: readonly string[];
  /** The latest release. `read` applies the origin and size limits. */
  release(read: (url: string) => Promise<Buffer>): Promise<Release>;
  /** A gzipped tar to extract, or the executable itself. */
  archive: boolean;
  /** The program to run, relative to the version's directory. */
  executable: string;
}

const version = z.string().regex(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/);
const bytes = z.number().int().positive().max(1_073_741_824);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const json = (data: Buffer): unknown => JSON.parse(data.toString("utf8"));

const claudeReleases = "https://downloads.claude.ai/claude-code-releases";
// The package, not the bare binary: models that only use the JavaScript cell need the
// `codex-code-mode-host` beside it.
const codexAsset = "codex-package-x86_64-unknown-linux-musl.tar.gz";
const antigravityFiles =
  "https://storage.googleapis.com/antigravity-public/antigravity-cli/";

export const runtimeVendors: Record<ProviderRuntimeKind, RuntimeVendor> = {
  codex: {
    rule: codexRule,
    origins: [
      "https://api.github.com",
      "https://github.com",
      "https://release-assets.githubusercontent.com",
      "https://objects.githubusercontent.com",
    ],
    archive: true,
    executable: "bin/codex",
    async release(read) {
      const release = z
        .object({
          tag_name: z.string().regex(/^rust-v\d+\.\d+\.\d+$/),
          assets: z.array(
            z.object({
              name: z.string(),
              size: z.number(),
              digest: z.unknown(),
            }),
          ),
        })
        .parse(
          json(
            await read(
              "https://api.github.com/repos/openai/codex/releases/latest",
            ),
          ),
        );
      const asset = release.assets.find((entry) => entry.name === codexAsset);
      return {
        version: version.parse(release.tag_name.slice("rust-v".length)),
        url: `https://github.com/openai/codex/releases/download/${release.tag_name}/${codexAsset}`,
        algorithm: "sha256",
        digest: sha256.parse(
          z
            .string()
            .parse(asset?.digest)
            .replace(/^sha256:/, ""),
        ),
        bytes: bytes.parse(asset?.size),
      };
    },
  },
  "claude-code": {
    rule: claudeRule,
    origins: ["https://downloads.claude.ai"],
    archive: false,
    executable: "claude",
    async release(read) {
      const latest = version.parse(
        (await read(`${claudeReleases}/latest`)).toString("utf8").trim(),
      );
      const base = `${claudeReleases}/${latest}`;
      const [document, signature] = await Promise.all([
        read(`${base}/manifest.json`),
        read(`${base}/manifest.json.sig`),
      ]);
      if (!signedByClaudeRelease(document, signature.toString("utf8")))
        throw new DriverError(
          "RUNTIME_INTEGRITY_FAILED",
          "Anthropic's release signature did not match. Nothing was installed.",
        );
      const manifest = z
        .object({
          version: z.literal(latest),
          platforms: z.object({
            "linux-x64": z.object({ checksum: sha256, size: bytes }),
          }),
        })
        .parse(json(document));
      const file = manifest.platforms["linux-x64"];
      return {
        version: latest,
        url: `${base}/linux-x64/claude`,
        algorithm: "sha256",
        digest: file.checksum,
        bytes: file.size,
      };
    },
  },
  antigravity: {
    rule: antigravityRule,
    origins: [
      "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app",
      "https://storage.googleapis.com",
    ],
    archive: true,
    executable: "antigravity",
    async release(read) {
      const manifest = z
        .object({
          version,
          url: z
            .string()
            .refine(
              (url) =>
                url.startsWith(antigravityFiles) && new URL(url).href === url,
            ),
          sha512: z.string().regex(/^[a-f0-9]{128}$/),
        })
        .parse(
          json(
            await read(
              "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json",
            ),
          ),
        );
      return {
        version: manifest.version,
        url: manifest.url,
        algorithm: "sha512",
        digest: manifest.sha512,
      };
    },
  },
};
