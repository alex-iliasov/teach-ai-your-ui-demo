import { readFile, realpath } from "node:fs/promises";
import { join, normalize, relative, sep } from "node:path";

import type { McpConfig } from "./config.ts";

/** Each ref path segment must match this safe character set. */
const SEGMENT_PATTERN = /^[\w.-]+$/;

export class ManifestProviderError extends Error {
  readonly code:
    | "invalid-ref"
    | "ref-not-found"
    | "outside-root"
    | "read-error";

  constructor(code: ManifestProviderError["code"], message: string) {
    super(message);
    this.name = "ManifestProviderError";
    this.code = code;
  }
}

/**
 * Extracts the requested ref from an MCP request URL.
 *
 * Expects `<prefix>/<ref><suffix>`, where the ref MAY contain `/`
 * (`demo-ui/branches/feature/checkout`). Returns `undefined` when the URL does not match.
 */
export function parseRefFromUrl(
  url: URL,
  prefix: string,
  suffix: string
): string | undefined {
  const normalizedPrefix = prefix.endsWith("/") ? prefix : `${prefix}/`;
  const trimmedSuffix = suffix.endsWith("/") ? suffix.slice(0, -1) : suffix;
  if (!url.pathname.startsWith(normalizedPrefix)) {
    return undefined;
  }
  let remainder = url.pathname.slice(normalizedPrefix.length);
  if (remainder.endsWith("/")) {
    remainder = remainder.slice(0, -1);
  }
  if (!remainder.endsWith(trimmedSuffix)) {
    return undefined;
  }
  remainder = remainder.slice(0, -trimmedSuffix.length);
  if (remainder === "") {
    return undefined;
  }
  try {
    return decodeURIComponent(remainder);
  } catch {
    return undefined;
  }
}

/**
 * Validates a ref as a safe multi-segment relative path. Returns an error message
 * when invalid, otherwise `null`.
 */
export function validateRef(name: string): string | null {
  for (const segment of name.split("/")) {
    if (segment === "") {
      return `Ref "${name}" contains an empty path segment.`;
    }
    if (segment === "." || segment === "..") {
      return `Ref "${name}" contains a traversal segment "${segment}".`;
    }
    if (!SEGMENT_PATTERN.test(segment)) {
      return `Ref "${name}" contains an invalid segment "${segment}". Allowed: A-Z a-z 0-9 . _ - (and "/" between segments).`;
    }
  }
  return null;
}

const isOutside = (parent: string, child: string): boolean => {
  const rel = relative(parent, child);
  return (
    rel === "" ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    rel.includes(`${sep}..${sep}`)
  );
};

/**
 * Walks `ref` as segments under `root`, asserting through `realpath` at every step that
 * the resolved path stays inside `root` (symlinks included). Returns the canonical
 * directory, or `undefined` when the ref was never deployed.
 */
export async function resolveRefDirectory(
  root: string,
  ref: string
): Promise<string | undefined> {
  const canonicalRoot = await realpath(root);
  let current = canonicalRoot;
  for (const segment of ref.split("/")) {
    const candidate = join(current, segment);
    const canonicalCandidate = await realpath(candidate).catch(() => null);
    if (
      canonicalCandidate === null ||
      isOutside(canonicalRoot, canonicalCandidate)
    ) {
      return undefined;
    }
    current = canonicalCandidate;
  }
  return current;
}

/**
 * Resolves a provider `path` (e.g. `./manifests/components.json`) inside a validated
 * ref directory. Rejects anything that escapes it. Returns the canonical file path.
 */
export async function resolveFileInRef(
  refDir: string,
  path: string
): Promise<string> {
  const rel = normalize(path.replace(/^\.\//, ""));
  if (rel === ".." || rel.startsWith(`..${sep}`)) {
    throw new ManifestProviderError(
      "outside-root",
      `Manifest path "${path}" escapes the ref directory.`
    );
  }
  const canonicalAbsolute = await realpath(join(refDir, rel)).catch(() => null);
  if (canonicalAbsolute === null || isOutside(refDir, canonicalAbsolute)) {
    throw new ManifestProviderError(
      "outside-root",
      `Manifest path "${path}" does not resolve inside the ref directory.`
    );
  }
  return canonicalAbsolute;
}

export type ManifestProvider = (
  request: Request | undefined,
  path: string
) => Promise<string>;

/**
 * Disk-backed manifest provider for `@storybook/mcp`.
 *
 * On every call it derives the ref from the request URL, validates it, and reads the
 * manifest (or `$ref` payload) from that ref's directory only. Manifests are re-read per
 * request, so a redeploy is served without a restart.
 */
export function createManifestProvider(config: McpConfig): ManifestProvider {
  return async (request, path) => {
    if (!request) {
      throw new ManifestProviderError(
        "invalid-ref",
        "No request provided; cannot resolve ref."
      );
    }
    const ref = parseRefFromUrl(
      new URL(request.url),
      config.pathPrefix,
      config.mcpSuffix
    );
    if (ref === undefined) {
      throw new ManifestProviderError(
        "invalid-ref",
        `Could not determine ref from URL "${request.url}". Expected "${config.pathPrefix}/<ref>${config.mcpSuffix}".`
      );
    }
    const validationError = validateRef(ref);
    if (validationError !== null) {
      throw new ManifestProviderError("invalid-ref", validationError);
    }
    if (config.refAllowlist && !config.refAllowlist.includes(ref)) {
      throw new ManifestProviderError(
        "ref-not-found",
        `Ref "${ref}" is not in the allowlist.`
      );
    }
    const refDir = await resolveRefDirectory(config.root, ref);
    if (refDir === undefined) {
      throw new ManifestProviderError(
        "ref-not-found",
        `Ref "${ref}" is not deployed under "${config.root}".`
      );
    }
    const filePath = await resolveFileInRef(refDir, path);
    try {
      return await readFile(filePath, "utf8");
    } catch (error) {
      if (config.logRequests) {
        console.warn(
          `[mcp] failed to read ${filePath}: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
      throw new ManifestProviderError(
        "read-error",
        `Failed to read "${path}" for ref "${ref}".`
      );
    }
  };
}
