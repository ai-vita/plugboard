// Path matching under basePath (http-api.md §1): `:params`, a trailing `*wildcard`, and static
// segments winning over parameters, which win over the wildcard.

import { PlugboardError } from "./errors.ts";
import type { Method } from "./routes.ts";

type Segment =
  | { kind: "static"; value: string }
  | { kind: "param"; name: string }
  | { kind: "wildcard"; name: string };

interface Compiled<T> {
  method: Method;
  path: string;
  segments: Segment[];
  value: T;
}

export type MatchResult<T> =
  | { kind: "match"; value: T; params: Record<string, string> }
  | { kind: "method_not_allowed"; allow: Method[] }
  | { kind: "not_found" };

const RANK = { static: 0, param: 1, wildcard: 2 } as const;

function compile(path: string): Segment[] {
  if (!path.startsWith("/")) throw new Error(`route path must start with "/": ${path}`);
  const parts = path.slice(1).split("/");
  return parts.map((part, i) => {
    if (part.startsWith(":")) return { kind: "param", name: part.slice(1) };
    if (part.startsWith("*")) {
      if (i !== parts.length - 1) throw new Error(`*wildcard must be last: ${path}`);
      return { kind: "wildcard", name: part.slice(1) };
    }
    if (part === "") throw new Error(`empty segment in route path: ${path}`);
    return { kind: "static", value: part };
  });
}

/** Static before parameter before wildcard, segment by segment; then the longer path first. */
function compareSpecificity(a: Segment[], b: Segment[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const d = RANK[(a[i] as Segment).kind] - RANK[(b[i] as Segment).kind];
    if (d !== 0) return d;
  }
  return b.length - a.length;
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new PlugboardError("validation", "Malformed percent-encoding in the path", {
      issues: [{ code: "invalid_path", message: "malformed percent-encoding" }],
    });
  }
}

function matchSegments(segments: Segment[], parts: string[]): Record<string, string> | null {
  const params: Record<string, string> = {};
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i] as Segment;
    if (seg.kind === "wildcard") {
      const rest = parts.slice(i);
      if (rest.length === 0 || rest.some((p) => p === "")) return null;
      params[seg.name] = rest.map(decode).join("/");
      return params;
    }
    const part = parts[i];
    if (part === undefined || part === "") return null;
    if (seg.kind === "static") {
      if (part !== seg.value) return null;
    } else {
      params[seg.name] = decode(part);
    }
  }
  return parts.length === segments.length ? params : null;
}

export interface Router<T> {
  /** `pathname` is relative to basePath and starts with "/". */
  match(method: string, pathname: string): MatchResult<T>;
}

/** Builds a router; throws on a duplicate method and path. */
export function createRouter<T>(
  routes: readonly { method: Method; path: string; value: T }[],
): Router<T> {
  const seen = new Set<string>();
  const compiled: Compiled<T>[] = routes.map((r) => {
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) throw new Error(`duplicate route ${key}`);
    seen.add(key);
    return { method: r.method, path: r.path, segments: compile(r.path), value: r.value };
  });
  compiled.sort((a, b) => compareSpecificity(a.segments, b.segments));

  return {
    match(method, pathname) {
      const parts = pathname.slice(1).split("/");
      const allow = new Set<Method>();
      for (const route of compiled) {
        const params = matchSegments(route.segments, parts);
        if (!params) continue;
        if (route.method === method) return { kind: "match", value: route.value, params };
        allow.add(route.method);
      }
      return allow.size > 0
        ? { kind: "method_not_allowed", allow: [...allow] }
        : { kind: "not_found" };
    },
  };
}
