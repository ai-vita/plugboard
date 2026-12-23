// Owner: #23 (access tokens). Implements the routes of the route table whose module is "tokens":
// members create, list and delete their own personal access tokens (gateway.md §2,
// http-api.md §1). The generated route wrappers are enough, so the module has no routes.

import {
  accessTokenDisplayPrefix,
  generateAccessToken,
  hashAccessToken,
  toTokenView,
} from "../access-tokens.ts";
import { PlugboardError } from "../errors.ts";
import type { Module } from "../module.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export const tokensModule: Module = {
  routes: [],
  api: ({ store, authorize }) => ({
    tokens: {
      async list(ctx) {
        await authorize(ctx, "token.manage");
        const rows = await store.tokens.list(ctx.orgId, ctx.userId);
        rows.sort(
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id),
        );
        return { items: rows.map(toTokenView) };
      },

      async create(ctx, input) {
        await authorize(ctx, "token.manage");
        // The plaintext exists only here and in the response: the store keeps its hash.
        const token = generateAccessToken();
        const row = await store.tokens.create({
          orgId: ctx.orgId,
          userId: ctx.userId,
          name: input.name,
          tokenPrefix: accessTokenDisplayPrefix(token),
          tokenHash: hashAccessToken(token),
          expiresAt:
            input.expiresInDays === undefined
              ? null
              : new Date(Date.now() + input.expiresInDays * DAY_MS),
          lastUsedAt: null,
        });
        return { ...toTokenView(row), token };
      },

      async delete(ctx, input) {
        await authorize(ctx, "token.manage");
        // The role check comes first so a caller without token.manage gets forbidden, not a hint
        // about which ids exist. Only the caller's own tokens are visible, so another user's token
        // is not_found; the second check passes the resource for hosts whose authorize reads it.
        const row = (await store.tokens.list(ctx.orgId, ctx.userId)).find((t) => t.id === input.id);
        if (!row) throw new PlugboardError("not_found", "Token not found");
        await authorize(ctx, "token.manage", { type: "token", id: row.id, userId: row.userId });
        await store.tokens.delete(ctx.orgId, ctx.userId, row.id);
      },
    },
  }),
};
