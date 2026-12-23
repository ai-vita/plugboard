import { expectTypeOf, test } from "vitest";
import type { ConnectionSecrets, Encrypted, NewConnection, NewConnector } from "./types.ts";

test("only an Encrypted<T> envelope fits an encrypted column", () => {
  // @ts-expect-error a plain string, such as unencrypted JSON, is not an envelope
  const plain: Encrypted<ConnectionSecrets> = JSON.stringify({ headers: {} });
  void plain;
  expectTypeOf<Encrypted<ConnectionSecrets>>().toExtend<string>();
});

test("rows are created without secrets, which need the row id for their AAD", () => {
  expectTypeOf<NewConnector["client"]>().toEqualTypeOf<null>();
  expectTypeOf<NewConnection["secrets"]>().toEqualTypeOf<null>();
});
