// Owner: the catalog check issue (#36), moved here unchanged from the connectors module (#8) so
// the catalog check can run the same declaration checks as an install (catalog.md §1.1, §2.1);
// a module file exports only its module.

import { PlugboardError } from "./errors.ts";
import { isReservedHeaderName } from "./headers.ts";
import type { HeaderDecl } from "./types.ts";

interface Issue {
  path: (string | number)[];
  code: string;
  message: string;
}

/** An RFC 9110 field name. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/**
 * Header declarations come from admins and from registry publishers, and #6 and the runtime build
 * real headers from them, so they are checked before they are stored (catalog.md §2.1).
 */
export function checkHeaders(
  headers: readonly HeaderDecl[] | null | undefined,
): HeaderDecl[] | null {
  if (!headers) return null;
  const issues: Issue[] = [];
  const seen = new Set<string>();
  headers.forEach((h, i) => {
    const issue = (code: string, message: string) =>
      issues.push({ path: ["headers", i, "name"], code, message });
    const lower = h.name.toLowerCase();
    if (!HEADER_NAME.test(h.name)) issue("invalid_header_name", `"${h.name}" is not a header name`);
    else if (isReservedHeaderName(h.name))
      issue("reserved_header", `${h.name} is set by Plugboard`);
    else if (seen.has(lower)) issue("duplicate_header", `${h.name} is declared twice`);
    seen.add(lower);
    for (const [, variable] of (h.value ?? "").matchAll(/\{([^{}]*)\}/g)) {
      if (!h.variables || !Object.hasOwn(h.variables, variable as string)) {
        issues.push({
          path: ["headers", i, "value"],
          code: "undeclared_variable",
          message: `{${variable}} is not declared in variables`,
        });
      }
    }
  });
  if (issues.length > 0) {
    throw new PlugboardError("validation", "invalid header declarations", { issues });
  }
  return structuredClone([...headers]);
}
