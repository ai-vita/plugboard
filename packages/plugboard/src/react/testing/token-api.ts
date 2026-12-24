// Handlers for the `/tokens` routes of the mock API that keep a list the way the tokens module
// does: newest first, the plaintext only in the create answer, and another id is not found.

import { PlugboardError } from "../../core/errors.ts";
import type { TokenView } from "../../core/views.ts";
import { T0 } from "./fixtures.ts";
import type { MockHandler } from "./mock-api.ts";

export function tokenView(overrides: Partial<TokenView> = {}): TokenView {
  return {
    id: "pat_1",
    name: "Laptop",
    tokenPrefix: "pbat_AbCd",
    expiresAt: null,
    lastUsedAt: null,
    createdAt: T0,
    ...overrides,
  };
}

export interface TokenApi {
  /** The stored tokens, newest first. */
  tokens: TokenView[];
  handlers: {
    "tokens.list": MockHandler;
    "tokens.create": MockHandler;
    "tokens.delete": MockHandler;
  };
}

export function createTokenApi(initial: TokenView[] = [tokenView()]): TokenApi {
  const state: TokenApi = {
    tokens: [...initial],
    handlers: {
      "tokens.list": () => ({ items: state.tokens }),
      "tokens.create": ({ body }) => {
        const { name, expiresInDays } = body as { name: string; expiresInDays?: number };
        const n = state.tokens.length + 1;
        const createdAt = new Date(Date.UTC(2026, 11, 23, 10 + n)).toISOString();
        const view = tokenView({
          id: `pat_${n + 1}`,
          name,
          tokenPrefix: `pbat_New${n}`,
          createdAt,
          expiresAt:
            expiresInDays === undefined
              ? null
              : new Date(Date.parse(createdAt) + expiresInDays * 86_400_000).toISOString(),
        });
        state.tokens = [view, ...state.tokens];
        return { ...view, token: `pbat_New${n}${"x".repeat(39)}` };
      },
      "tokens.delete": ({ params }) => {
        if (!state.tokens.some((t) => t.id === params.id))
          throw new PlugboardError("not_found", "Token not found");
        state.tokens = state.tokens.filter((t) => t.id !== params.id);
        return undefined;
      },
    },
  };
  return state;
}
