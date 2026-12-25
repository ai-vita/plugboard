// @vitest-environment jsdom

import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PlugboardError } from "../core/errors.ts";
import type { Policy } from "../core/types.ts";
import {
  describeConnectError,
  PlugboardProvider,
  useCatalog,
  useConnect,
  useConnector,
  useConnectorMutations,
  useConnectors,
  useConnectorTools,
  useRegistrySearch,
} from "./index.ts";
import {
  catalogEntry,
  connectionView,
  connectorView,
  registryResult,
  T0,
} from "./testing/fixtures.ts";
import { createMockApi, type MockApi } from "./testing/mock-api.ts";

let api: MockApi;
let navigate: ReturnType<typeof vi.fn<(url: string) => void>>;

function wrapper({ children }: { children: ReactNode }) {
  return (
    <PlugboardProvider fetch={api.fetch} navigate={navigate}>
      {children}
    </PlugboardProvider>
  );
}

beforeEach(() => {
  navigate = vi.fn<(url: string) => void>();
  window.history.replaceState(null, "", "/settings/connectors");
  let connector = connectorView();
  api = createMockApi({
    "catalog.list": () => ({ items: [catalogEntry] }),
    "registry.search": ({ query }) => ({
      items: [registryResult],
      nextCursor: query.cursor ? null : "page-2",
    }),
    "connectors.list": () => ({ items: [connector] }),
    "connectors.get": ({ params }) => {
      if (params.id !== connector.id) throw new PlugboardError("not_found", "No such connector");
      return connector;
    },
    "connectors.create": () => connectorView({ id: "con_2", slug: "linear", title: "Linear" }),
    "connectors.update": ({ body }) => {
      connector = { ...connector, ...(body as object) };
      return connector;
    },
    "connectors.delete": () => undefined,
    "connectors.setClient": () => undefined,
    "connectors.deleteClient": () => undefined,
    "connectors.setPolicy": ({ body }) => {
      connector = { ...connector, policy: body as object };
      return body;
    },
    "connections.tools": ({ query }) => ({
      tools: [
        {
          name: "search",
          inputSchema: { type: "object" },
          tier: connector.policy.default ?? "allow",
        },
      ],
      fetchedAt: query.refresh === true ? "2026-12-23T11:00:00.000Z" : T0,
    }),
    "connections.connect": () => ({ status: "connected" }),
    "connections.update": ({ body }) =>
      connectionView({ accountLabel: (body as { accountLabel: string | null }).accountLabel }),
    "connections.delete": () => undefined,
  });
});

afterEach(() => {
  cleanup();
  // Every request the hooks made must fit the route table.
  expect(api.problems).toEqual([]);
});

function TwoLists() {
  const a = useConnectors();
  const b = useConnectors();
  return <p>{`${a.data?.length ?? "-"} ${b.data?.length ?? "-"}`}</p>;
}

const gets = (name: Parameters<MockApi["callsOf"]>[0]) => api.callsOf(name).length;

describe("PlugboardProvider", () => {
  test("hooks outside a provider throw a clear error", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderHook(() => useConnectors())).toThrow(/inside <PlugboardProvider>/);
  });

  test("uses basePath for every request", async () => {
    api = createMockApi({ "connectors.list": () => ({ items: [] }) }, "/pb");
    const { result } = renderHook(() => useConnectors(), {
      wrapper: ({ children }) => (
        <PlugboardProvider basePath="/pb/" fetch={api.fetch}>
          {children}
        </PlugboardProvider>
      ),
    });
    await waitFor(() => expect(result.current.data).toEqual([]));
  });

  test("hooks under one provider share the cache", async () => {
    render(<TwoLists />, { wrapper });
    await screen.findByText("1 1");
    expect(gets("connectors.list")).toBe(1);
  });
});

describe("queries", () => {
  test("useConnectors is loading, then has the list", async () => {
    const { result } = renderHook(() => useConnectors(), { wrapper });
    expect(result.current).toMatchObject({ isLoading: true, data: undefined, error: undefined });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.data).toEqual([connectorView()]);
  });

  test("useConnector reports the server's error code", async () => {
    const { result } = renderHook(() => useConnector("con_missing"), { wrapper });
    await waitFor(() => expect(result.current.error).toBeDefined());
    expect(result.current.error).toMatchObject({ code: "not_found", status: 404 });
    expect(result.current).toMatchObject({ isLoading: false, data: undefined });
  });

  test("useConnector without an id makes no request", () => {
    const { result } = renderHook(() => useConnector(undefined), { wrapper });
    expect(result.current).toMatchObject({ isLoading: false, isFetching: false, data: undefined });
    expect(api.calls).toEqual([]);
  });

  test("useConnector reports errors with details, such as a forbidden action", async () => {
    api.on({
      "connectors.get": () => {
        throw new PlugboardError("forbidden", "Not allowed", { action: "connector.read" });
      },
    });
    const { result } = renderHook(() => useConnector("con_1"), { wrapper });
    await waitFor(() => expect(result.current.error?.code).toBe("forbidden"));
    expect(result.current.error?.details).toEqual({ action: "connector.read" });
  });

  test("refetch loads again and keeps showing the data meanwhile", async () => {
    const { result } = renderHook(() => useConnector("con_1"), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    let done!: Promise<void>;
    act(() => {
      done = result.current.refetch();
    });
    expect(result.current).toMatchObject({ isFetching: true, isLoading: false });
    expect(result.current.data?.id).toBe("con_1");
    await act(() => done);
    expect(gets("connectors.get")).toBe(2);
  });

  test("useCatalog sends q only when it is not empty", async () => {
    const { result, rerender } = renderHook(({ q }) => useCatalog(q), {
      wrapper,
      initialProps: { q: "" },
    });
    await waitFor(() => expect(result.current.data).toEqual([catalogEntry]));
    rerender({ q: "notion" });
    await waitFor(() => expect(gets("catalog.list")).toBe(2));
    expect(api.callsOf("catalog.list").map((c) => c.path)).toEqual([
      "/catalog",
      "/catalog?q=notion",
    ]);
  });

  test("useRegistrySearch waits for a query and pages with the cursor", async () => {
    const { result, rerender } = renderHook(
      ({ q, cursor }: { q: string | null; cursor?: string | null }) => useRegistrySearch(q, cursor),
      { wrapper, initialProps: { q: null } as { q: string | null; cursor?: string | null } },
    );
    expect(api.calls).toEqual([]);
    rerender({ q: "weather" });
    await waitFor(() => expect(result.current.data?.nextCursor).toBe("page-2"));
    rerender({ q: "weather", cursor: "page-2" });
    await waitFor(() => expect(result.current.data?.nextCursor).toBeNull());
    expect(api.callsOf("registry.search").map((c) => c.query)).toEqual([
      { q: "weather" },
      { q: "weather", cursor: "page-2" },
    ]);
  });

  test("useConnectorTools reads the tool list and refresh asks the server again", async () => {
    const { result } = renderHook(
      () => ({ tools: useConnectorTools("con_1"), connector: useConnector("con_1") }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.tools.data?.fetchedAt).toBe(T0));
    await waitFor(() => expect(result.current.connector.data).toBeDefined());
    await act(() => result.current.tools.refresh());
    expect(result.current.tools.data?.fetchedAt).toBe("2026-12-23T11:00:00.000Z");
    expect(api.callsOf("connections.tools").map((c) => c.query)).toEqual([
      { refresh: false },
      { refresh: true },
    ]);
    // The connector's toolsFetchedAt changed, so it loads again.
    await waitFor(() => expect(gets("connectors.get")).toBe(2));
  });
});

describe("useConnectorMutations", () => {
  function renderAll() {
    return renderHook(
      () => ({
        list: useConnectors(),
        connector: useConnector("con_1"),
        tools: useConnectorTools("con_1"),
        mutations: useConnectorMutations(),
        otherMutations: useConnectorMutations(),
      }),
      { wrapper },
    );
  }

  async function loaded() {
    const view = renderAll();
    await waitFor(() => {
      expect(view.result.current.list.data).toBeDefined();
      expect(view.result.current.connector.data).toBeDefined();
      expect(view.result.current.tools.data).toBeDefined();
    });
    return view;
  }

  test("update invalidates the list, the connector and its tools", async () => {
    const { result } = await loaded();
    await act(() => result.current.mutations.update("con_1", { title: "Notion (team)" }));
    await waitFor(() => expect(result.current.connector.data?.title).toBe("Notion (team)"));
    await waitFor(() => expect(result.current.list.data?.[0]?.title).toBe("Notion (team)"));
    expect(gets("connectors.list")).toBe(2);
    expect(gets("connectors.get")).toBe(2);
    expect(gets("connections.tools")).toBe(2);
    expect(api.callsOf("connectors.update")[0]?.body).toEqual({ title: "Notion (team)" });
  });

  test("setPolicy invalidates the tool tiers", async () => {
    const { result } = await loaded();
    expect(result.current.tools.data?.tools[0]?.tier).toBe("allow");
    await act(async () => {
      await expect(
        result.current.mutations.setPolicy("con_1", { default: "ask" }),
      ).resolves.toEqual({ default: "ask" });
    });
    await waitFor(() => expect(result.current.tools.data?.tools[0]?.tier).toBe("ask"));
    expect(result.current.connector.data?.policy).toEqual({ default: "ask" });
  });

  test("updatePolicy changes the policy that the server has, one change after another", async () => {
    const { result } = await loaded();
    // Someone else changed it after this page loaded.
    let policy: Policy = { tools: { other: "block" } };
    api.on({
      "connectors.get": () => connectorView({ policy }),
      "connectors.setPolicy": ({ body }) => {
        policy = body as Policy;
        return policy;
      },
    });
    const m = result.current.mutations;
    // Also from another component under the same provider.
    const other = result.current.otherMutations;
    await act(async () => {
      await Promise.all([
        m.updatePolicy("con_1", (p) => ({ ...p, tools: { ...p.tools, search: "ask" } })),
        other.updatePolicy("con_1", (p) => ({ ...p, default: "allow" })),
      ]);
    });
    expect(api.callsOf("connectors.setPolicy").map((c) => c.body)).toEqual([
      { tools: { other: "block", search: "ask" } },
      { tools: { other: "block", search: "ask" }, default: "allow" },
    ]);
    expect(result.current.connector.data?.policy).toEqual(policy);
  });

  test("updatePolicy shows the new policy without waiting for a reload", async () => {
    const { result } = await loaded();
    api.on({ "connectors.setPolicy": ({ body }) => body });
    let reads = 0;
    api.on({
      // The first is updatePolicy's own; the reload after it never answers.
      "connectors.get": () => (reads++ === 0 ? connectorView() : new Promise(() => {})),
    });
    await act(async () => {
      await result.current.mutations.updatePolicy("con_1", () => ({ default: "block" }));
    });
    expect(result.current.connector.data?.policy).toEqual({ default: "block" });
  });

  test("a policy change that fails does not hold up the next one", async () => {
    const { result } = await loaded();
    const m = result.current.mutations;
    api.on({
      "connectors.setPolicy": ({ body }) => {
        if ((body as Policy).default === "block") {
          throw new PlugboardError("forbidden", "Not allowed", { action: "connector.manage" });
        }
        return body;
      },
    });
    await act(async () => {
      const failed = m.updatePolicy("con_1", () => ({ default: "block" }));
      const saved = m.updatePolicy("con_1", () => ({ default: "ask" }));
      await expect(failed).rejects.toMatchObject({ code: "forbidden" });
      await expect(saved).resolves.toEqual({ default: "ask" });
    });
  });

  test("create sends the body and reloads only the list", async () => {
    const { result } = await loaded();
    await act(async () => {
      await expect(result.current.mutations.create({ catalogId: "linear" })).resolves.toMatchObject(
        { id: "con_2" },
      );
    });
    await waitFor(() => expect(gets("connectors.list")).toBe(2));
    expect(gets("connectors.get")).toBe(1);
    expect(api.callsOf("connectors.create")[0]?.body).toEqual({ catalogId: "linear" });
  });

  test("delete, client, connection and disconnect calls use their routes", async () => {
    const { result } = await loaded();
    const m = () => result.current.mutations;
    await act(() =>
      m().setClient("con_1", { issuer: "https://auth.example.com", clientId: "abc" }),
    );
    await act(() => m().deleteClient("con_1"));
    await act(async () => {
      await expect(
        m().updateConnection("con_1", { scope: "personal", accountLabel: "work" }),
      ).resolves.toMatchObject({ accountLabel: "work" });
    });
    await act(() => m().disconnect("con_1", "shared"));
    await act(() => m().delete("con_1"));
    expect(api.calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`)).toEqual(
      [
        "PUT /connectors/con_1/client",
        "DELETE /connectors/con_1/client",
        "PATCH /connectors/con_1/connection",
        "DELETE /connectors/con_1/connection?scope=shared",
        "DELETE /connectors/con_1",
      ],
    );
    await waitFor(() => expect(gets("connectors.list")).toBe(6));
  });

  test("a failed mutation rejects, records the error and invalidates nothing", async () => {
    api.on({
      "connectors.update": () => {
        throw new PlugboardError("conflict", "Slug taken", { field: "slug" });
      },
    });
    const { result } = await loaded();
    let error: unknown;
    await act(async () => {
      error = await result.current.mutations.update("con_1", { slug: "taken" }).catch((e) => e);
    });
    expect(error).toMatchObject({ code: "conflict", details: { field: "slug" } });
    expect(result.current.mutations).toMatchObject({
      isPending: false,
      error: { code: "conflict" },
    });
    expect(gets("connectors.list")).toBe(1);
    act(() => result.current.mutations.reset());
    expect(result.current.mutations.error).toBeUndefined();
  });

  test("isPending is true while a call runs", async () => {
    let finish!: () => void;
    api.on({
      "connectors.delete": () =>
        new Promise<undefined>((resolve) => {
          finish = () => resolve(undefined);
        }),
    });
    const { result } = await loaded();
    let done!: Promise<void>;
    act(() => {
      done = result.current.mutations.delete("con_1");
    });
    await waitFor(() => expect(result.current.mutations.isPending).toBe(true));
    finish();
    await act(() => done);
    expect(result.current.mutations.isPending).toBe(false);
  });
});

describe("useConnect", () => {
  test("connected without a redirect: reports it and reloads the connector", async () => {
    const { result } = renderHook(() => ({ c: useConnect(), connector: useConnector("con_1") }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.connector.data).toBeDefined());
    await act(async () => {
      await expect(result.current.c.connect("con_1", { scope: "shared" })).resolves.toEqual({
        status: "connected",
      });
    });
    expect(result.current.c.result).toEqual({ status: "connected", connectorId: "con_1" });
    expect(navigate).not.toHaveBeenCalled();
    await waitFor(() => expect(gets("connectors.get")).toBe(2));
    act(() => result.current.c.clearResult());
    expect(result.current.c.result).toBeNull();
  });

  test("redirect: navigates to the URL and sends the current path as returnTo", async () => {
    window.history.replaceState(null, "", "/settings/connectors?tab=all#top");
    api.on({
      "connections.connect": () => ({
        status: "redirect",
        url: "https://auth.example.com/authorize?state=s1",
      }),
    });
    const { result } = renderHook(() => useConnect(), { wrapper });
    await act(() =>
      result.current.connect("con_1", { scope: "personal", headerValues: { api_key: "k" } }),
    );
    expect(navigate).toHaveBeenCalledWith("https://auth.example.com/authorize?state=s1");
    expect(api.callsOf("connections.connect")[0]?.body).toEqual({
      scope: "personal",
      headerValues: { api_key: "k" },
      returnTo: "/settings/connectors?tab=all",
    });
    expect(result.current.result).toBeNull();
  });

  test("an explicit returnTo wins and only the route's fields are sent", async () => {
    const { result } = renderHook(() => useConnect(), { wrapper });
    const options = { scope: "personal" as const, returnTo: "/done", label: "from a wider object" };
    await act(() => result.current.connect("con_1", options));
    expect(api.callsOf("connections.connect")[0]?.body).toEqual({
      scope: "personal",
      returnTo: "/done",
    });
  });

  test("a new connect clears the previous result", async () => {
    window.history.replaceState(null, "", "/settings?plugboard=error&code=access_denied");
    api.on({
      "connections.connect": () => ({ status: "redirect", url: "https://auth.example.com/a" }),
    });
    const { result } = renderHook(() => useConnect(), { wrapper });
    await waitFor(() => expect(result.current.result?.status).toBe("error"));
    await act(() => result.current.connect("con_1", { scope: "personal" }));
    expect(result.current.result).toBeNull();
  });

  test("refuses a redirect URL that is not http(s)", async () => {
    api.on({ "connections.connect": () => ({ status: "redirect", url: "javascript:alert(1)" }) });
    const { result } = renderHook(() => useConnect(), { wrapper });
    let error: unknown;
    await act(async () => {
      error = await result.current.connect("con_1", { scope: "personal" }).catch((e) => e);
    });
    expect(error).toMatchObject({ code: "http_error" });
    expect(navigate).not.toHaveBeenCalled();
  });

  test("headers_required comes back with the header declarations", async () => {
    const headers = [{ name: "Authorization", value: "Bearer {api_key}" }];
    api.on({
      "connections.connect": () => {
        throw new PlugboardError("headers_required", "API key needed", { headers });
      },
    });
    const { result } = renderHook(() => useConnect(), { wrapper });
    await act(async () => {
      await result.current.connect("con_1", { scope: "personal" }).catch(() => {});
    });
    expect(result.current.error).toMatchObject({ code: "headers_required", details: { headers } });
  });

  test("on return: reports connected, clears the parameters and reloads the connector", async () => {
    window.history.replaceState(
      { k: 1 },
      "",
      "/settings?tab=all&plugboard=connected&connector=con_1#x",
    );
    const { result } = renderHook(
      () => ({ a: useConnect(), b: useConnect(), connector: useConnector("con_1") }),
      { wrapper },
    );
    await waitFor(() =>
      expect(result.current.a.result).toEqual({ status: "connected", connectorId: "con_1" }),
    );
    expect(result.current.b.result).toEqual(result.current.a.result);
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(
      "/settings?tab=all#x",
    );
    expect(window.history.state).toEqual({ k: 1 });
    // The page just loaded, so the connector loads once, after the callback changed it.
    await waitFor(() => expect(result.current.connector.data).toBeDefined());
    expect(gets("connectors.get")).toBe(1);
  });

  test("on return: reports the error code and the connector", async () => {
    window.history.replaceState(
      null,
      "",
      "/settings?plugboard=error&code=access_denied&connector=con_1",
    );
    const { result } = renderHook(() => useConnect(), { wrapper });
    await waitFor(() => expect(result.current.result).not.toBeNull());
    expect(result.current.result).toEqual({
      status: "error",
      code: "access_denied",
      connectorId: "con_1",
    });
    expect(window.location.search).toBe("");
  });

  test("ignores pages that are not a return from the callback", async () => {
    window.history.replaceState(null, "", "/settings?code=abc&connector=x");
    const { result } = renderHook(() => useConnect(), { wrapper });
    await act(async () => {});
    expect(result.current.result).toBeNull();
    expect(window.location.search).toBe("?code=abc&connector=x");
  });
});

describe("describeConnectError", () => {
  test("words the callback's codes, and names one of the authorization server", () => {
    expect(describeConnectError("access_denied")).toContain("access was not allowed");
    expect(describeConnectError("temporarily_unavailable")).toBe(
      'The authorization server answered with the error "temporarily_unavailable".',
    );
  });

  test("shows no text that someone wrote into a link", () => {
    for (const code of ["Call 555 0100 now", "", "a".repeat(65), "toString()"]) {
      expect(describeConnectError(code)).toBe("The sign-in failed.");
    }
    expect(describeConnectError("constructor")).toContain('"constructor"');
  });
});
