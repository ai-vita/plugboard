import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PlugboardProvider } from "plugboard/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PlugboardError } from "../../../../packages/plugboard/src/core/errors.ts";
import {
  type ConnectorApi,
  createConnectorApi,
} from "../../../../packages/plugboard/src/react/testing/connector-api.ts";
import {
  catalogEntry,
  connectionView,
  connectorView,
  registryResult,
} from "../../../../packages/plugboard/src/react/testing/fixtures.ts";
import {
  createMockApi,
  type MockApi,
} from "../../../../packages/plugboard/src/react/testing/mock-api.ts";
import {
  keyHeader,
  PlugboardConnectorCatalog,
  type PlugboardConnectorCatalogProps,
  PlugboardConnectorList,
  type PlugboardConnectorListProps,
} from "./plugboard-connector-catalog.tsx";

let api: MockApi;
let connectors: ConnectorApi;

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const bodies = () => api.callsOf("connectors.create").map((c) => c.body);

beforeEach(() => {
  window.history.replaceState(null, "", "/connectors");
  connectors = createConnectorApi([]);
  api = createMockApi(connectors.handlers);
});

afterEach(() => {
  cleanup();
  // Every request the component made must fit the route table.
  expect(api.problems).toEqual([]);
});

describe("PlugboardConnectorList", () => {
  function renderList(props: PlugboardConnectorListProps = {}) {
    render(
      <PlugboardProvider fetch={api.fetch}>
        <PlugboardConnectorList {...props} />
      </PlugboardProvider>,
    );
  }

  test("shows what each connector gives the member, and links to it", async () => {
    const active = connectionView({ scope: "shared" });
    connectors.connectors = [
      connectorView({ id: "con_1", title: "One", shared: active }),
      connectorView({ id: "con_2", title: "Two", sharing: "personal", shared: active }),
      connectorView({
        id: "con_3",
        title: "Three",
        source: "registry",
        enabled: false,
        personal: connectionView({ status: "needs_reauth" }),
      }),
    ];
    renderList({ connectorHref: ({ id }) => `/connectors/${id}` });
    const list = await screen.findByRole("list", { name: "Connectors" });
    const [one, two, three] = within(list)
      .getAllByRole("listitem")
      .map((row) => row.textContent);
    expect(one).toBe("OneConnected");
    // The organization's connection is not used while the connector is personal.
    expect(two).toBe("TwoNot connected");
    expect(three).toBe("ThreeUnverifiedOffNeeds to be connected again");
    expect(screen.getByRole("link", { name: "One" }).getAttribute("href")).toBe(
      "/connectors/con_1",
    );
  });

  test("an empty list tells a member who can add one", async () => {
    renderList();
    await screen.findByText(/There are no connectors yet. An admin/);
  });

  test("shows a failed sign-in that names no connector", async () => {
    window.history.replaceState(null, "", "/connectors?plugboard=error&code=state_mismatch");
    renderList();
    expect((await screen.findByRole("alert")).textContent).toContain("took too long");
    expect(window.location.search).toBe("");
  });

  test("a failed load can be tried again", async () => {
    api.on({
      "connectors.list": () => {
        throw new PlugboardError("forbidden", "Not allowed", { action: "connector.read" });
      },
    });
    renderList();
    expect((await screen.findByRole("alert")).textContent).toContain("Not allowed");
    api.on(connectors.handlers);
    press("Try again");
    await screen.findByText(/There are no connectors yet/);
  });
});

describe("PlugboardConnectorCatalog", () => {
  function renderCatalog(props: PlugboardConnectorCatalogProps = {}) {
    render(
      <PlugboardProvider fetch={api.fetch}>
        <PlugboardConnectorCatalog {...props} />
      </PlugboardProvider>,
    );
  }
  function search(q: string) {
    fill("Search for a server", q);
    press("Search");
  }

  test("installs a catalog entry, and marks it as installed", async () => {
    const onInstalled = vi.fn();
    renderCatalog({ onInstalled });
    fireEvent.click(await screen.findByRole("button", { name: "Install Notion" }));
    await screen.findByRole("button", { name: "Install Notion again" });
    expect(bodies()).toEqual([{ catalogId: "notion" }]);
    expect(onInstalled).toHaveBeenCalledWith(expect.objectContaining({ title: "Notion" }));
  });

  test("asks the registry only when a search is submitted, and marks results as unverified", async () => {
    connectors.catalog = [
      catalogEntry,
      { ...catalogEntry, id: "weather-pro", title: "Weather Pro" },
    ];
    connectors.registry = [
      [
        { ...registryResult, repositoryUrl: "https://github.com/example/weather" },
        { ...registryResult, name: "io.example/untitled", title: null },
      ],
      [{ ...registryResult, name: "io.example/second", title: "Second" }],
    ];
    renderCatalog();
    await screen.findByText("Notion");
    fill("Search for a server", " weather ");
    expect(api.callsOf("registry.search")).toEqual([]);
    press("Search");

    const results = await screen.findByRole("list", { name: "Registry results" });
    const first = (await within(results).findByText("Weather")).closest("li") as HTMLElement;
    expect(first.textContent).toContain("Unverified");
    expect(first.textContent).toContain("io.example/weather · https://weather.example.com/mcp");
    expect(within(first).getByRole("link").getAttribute("href")).toBe(
      "https://github.com/example/weather",
    );
    within(results).getByRole("button", {
      name: "Install io.example/untitled from io.example/untitled",
    });
    // The catalog is filtered by the same search.
    await screen.findByText("Weather Pro");
    expect(screen.queryByText("Notion")).toBeNull();

    press("More results");
    fireEvent.click(
      await within(results).findByRole("button", {
        name: "Install Second from io.example/second",
      }),
    );
    await waitFor(() =>
      expect(bodies()).toEqual([
        { registry: { ...registryResult, name: "io.example/second", title: "Second" } },
      ]),
    );
    expect(screen.queryByRole("button", { name: "More results" })).toBeNull();
    // Every result here has the installed server's URL.
    await within(results).findByRole("button", {
      name: "Install Second from io.example/second again",
    });
    expect(api.callsOf("registry.search").map((c) => c.query)).toEqual([
      { q: "weather" },
      { q: "weather", cursor: "1" },
    ]);
  });

  test("clearing the search shows the whole catalog again", async () => {
    renderCatalog();
    await screen.findByText("Notion");
    connectors.registry = [[]];
    search("nothing");
    await screen.findByText("Nothing in the catalog matches.");
    await screen.findByText(/No servers found/);
    fill("Search for a server", "");
    await screen.findByText("Notion");
    expect(screen.queryByText("From the MCP registry")).toBeNull();
  });

  test("a registry that fails can be tried again, and one that is turned off is not shown", async () => {
    let error: PlugboardError = new PlugboardError("upstream_error", "The MCP registry failed", {
      message: "503",
    });
    api.on({
      "registry.search": () => {
        throw error;
      },
    });
    renderCatalog();
    search("weather");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "The MCP registry failed: 503",
    );
    error = new PlugboardError("not_found", "registry search is turned off");
    press("Try again");
    await waitFor(() => expect(screen.queryByText("From the MCP registry")).toBeNull());
  });

  test("a failed install says why next to its entry", async () => {
    api.on({
      "connectors.create": () => {
        throw new PlugboardError("blocked_url", "This URL is not allowed", { url: "https://x" });
      },
    });
    renderCatalog();
    fireEvent.click(await screen.findByRole("button", { name: "Install Notion" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("This URL is not allowed");
    expect(alert.closest("li")?.textContent).toContain("Notion");
  });

  test("adds a server by URL, and clears the form", async () => {
    const onInstalled = vi.fn();
    renderCatalog({ onInstalled });
    fill("Title", " Notes ");
    fill("URL", "https://notes.example.com/mcp");
    press("Add");
    await waitFor(() => expect(onInstalled).toHaveBeenCalledTimes(1));
    expect(bodies()).toEqual([{ title: "Notes", url: "https://notes.example.com/mcp" }]);
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("");
  });

  test("declares the header of a server with an API key, but never takes the key itself", async () => {
    renderCatalog();
    fill("Title", "Notes");
    fill("URL", "https://notes.example.com/mcp");
    fireEvent.click(screen.getByLabelText("The server needs an API key in a header"));
    fill("Header", "X-API-Key");
    fill("Format of its value", "sk-secret");
    press("Add");
    expect((await screen.findByRole("alert")).textContent).toContain("needs a name in braces");
    expect(bodies()).toEqual([]);
    // The complaint goes with the field that it is about.
    const usesKey = screen.getByLabelText("The server needs an API key in a header");
    fireEvent.click(usesKey);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(usesKey);
    fill("Format of its value", "{key}");
    press("Add");
    await waitFor(() =>
      expect(bodies()).toEqual([
        {
          title: "Notes",
          url: "https://notes.example.com/mcp",
          headers: [{ name: "X-API-Key", value: "{key}", variables: { key: {} } }],
        },
      ]),
    );
  });

  test("keyHeader declares every variable of the format", () => {
    expect(keyHeader(" Authorization ", " Basic {user}:{token} ")).toEqual({
      name: "Authorization",
      value: "Basic {user}:{token}",
      variables: { user: {}, token: {} },
    });
    expect(keyHeader("Authorization", "Bearer { api key }")).toBeNull();
  });
});
