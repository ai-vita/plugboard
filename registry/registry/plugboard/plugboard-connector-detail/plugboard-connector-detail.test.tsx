import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ConnectorView, PlugboardProvider } from "plugboard/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PlugboardError } from "../../../../packages/plugboard/src/core/errors.ts";
import {
  type ConnectorApi,
  createConnectorApi,
} from "../../../../packages/plugboard/src/react/testing/connector-api.ts";
import {
  connectionView,
  connectorView,
  T0,
} from "../../../../packages/plugboard/src/react/testing/fixtures.ts";
import {
  createMockApi,
  type MockApi,
} from "../../../../packages/plugboard/src/react/testing/mock-api.ts";
import {
  PlugboardConnectorDetail,
  type PlugboardConnectorDetailProps,
} from "./plugboard-connector-detail.tsx";

let api: MockApi;
let connectors: ConnectorApi;

async function renderDetail(
  props: Partial<PlugboardConnectorDetailProps> = {},
  connector: Partial<ConnectorView> = {},
) {
  connectors.connectors = [connectorView(connector)];
  render(
    <PlugboardProvider fetch={api.fetch} navigate={() => {}}>
      <PlugboardConnectorDetail connectorId="con_1" {...props} />
    </PlugboardProvider>,
  );
  await screen.findByRole("heading", { name: "Notion" });
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const rows = (list: string) =>
  within(screen.getByRole("list", { name: list })).getAllByRole("listitem");
const policies = () => api.callsOf("connectors.setPolicy").map((c) => c.body);
const select = (label: string) => screen.getByLabelText(label) as HTMLSelectElement;
const shown = (label: string) => select(label).selectedOptions[0]?.textContent;
const choose = (label: string, value: string) =>
  fireEvent.change(select(label), { target: { value } });
const DEFAULT = "Default for tools without their own setting";

beforeEach(() => {
  window.history.replaceState(null, "", "/connectors/con_1");
  connectors = createConnectorApi();
  api = createMockApi(connectors.handlers);
});

afterEach(() => {
  cleanup();
  // Every request the component made must fit the route table.
  expect(api.problems).toEqual([]);
});

describe("connections", () => {
  test("connect lists the tools, and disconnect asks to confirm", async () => {
    await renderDetail({ canManageOrg: true });
    await screen.findByText("Connect it to see its tools.");
    const [own, org] = rows("Connections") as [HTMLElement, HTMLElement];
    expect(own.textContent).toContain("Your connection: Not connected");
    expect(within(own).queryByRole("button", { name: "Disconnect" })).toBeNull();
    fireEvent.click(within(org).getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(org.textContent).toContain("Organization connection: Connected"));
    await screen.findByRole("list", { name: "Tools" });

    fireEvent.click(within(org).getByRole("button", { name: "Disconnect" }));
    const cancel = screen.getByRole("button", {
      name: "Cancel: Disconnect organization connection",
    });
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    const disconnect = within(org).getByRole("button", { name: "Disconnect" });
    expect(document.activeElement).toBe(disconnect);
    fireEvent.click(disconnect);
    press("Confirm: Disconnect organization connection");
    await waitFor(() => expect(org.textContent).toContain("Not connected"));
    expect(api.callsOf("connections.delete").map((c) => c.query)).toEqual([{ scope: "shared" }]);
    // The button is gone, so the focus stays in the card instead of going to the page.
    expect(document.activeElement?.contains(org)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  });

  test("a member manages only their own connection", async () => {
    await renderDetail({}, { shared: connectionView({ scope: "shared", accountLabel: "Acme" }) });
    const [own, org] = rows("Connections") as [HTMLElement, HTMLElement];
    within(own).getByRole("button", { name: "Connect" });
    expect(org.textContent).toBe("Organization connection: Connected as Acme");
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
  });

  test("a scope that is turned off is offered no more, but its connection can be removed", async () => {
    await renderDetail(
      { canManageOrg: true, scopes: ["shared"] },
      { personal: connectionView({ status: "needs_reauth" }) },
    );
    const [own, org] = rows("Connections") as [HTMLElement, HTMLElement];
    expect(own.textContent).toContain("Needs to be connected again");
    expect(within(own).queryByRole("button", { name: "Connect" })).toBeNull();
    within(own).getByRole("button", { name: "Disconnect" });
    within(org).getByRole("button", { name: "Connect" });
  });

  test("a sign-in that was never finished is no connection", async () => {
    await renderDetail(
      { canManageOrg: true },
      { sharing: "shared", personal: connectionView({ status: "pending" }) },
    );
    expect(rows("Connections")).toHaveLength(1);
  });

  test("the API-key form opens in the connection that needs it", async () => {
    connectors.onConnect = ({ headerValues }) => {
      if (headerValues) return undefined;
      throw new PlugboardError("headers_required", "Needs headers", {
        headers: [{ name: "X-API-Key" }],
      });
    };
    await renderDetail({ canManageOrg: true });
    const [, org] = rows("Connections") as [HTMLElement, HTMLElement];
    fireEvent.click(within(org).getByRole("button", { name: "Connect" }));
    fireEvent.change(await within(org).findByLabelText("X-API-Key"), {
      target: { value: "key" },
    });
    fireEvent.click(within(org).getByRole("button", { name: "Save and connect" }));
    await waitFor(() => expect(org.textContent).toContain("Connected"));
    expect(api.callsOf("connections.connect").at(-1)?.body).toMatchObject({
      scope: "shared",
      headerValues: { "X-API-Key": "key" },
    });
  });

  test("the client form names the callback that the host gives", async () => {
    connectors.onConnect = () => {
      throw new PlugboardError("client_registration_required", "No OAuth client", {
        issuer: "https://auth.example.com",
      });
    };
    await renderDetail({ canManageOrg: true, callbackUrl: "https://app.example.com/cb" });
    const [own] = rows("Connections") as [HTMLElement];
    fireEvent.click(within(own).getByRole("button", { name: "Connect" }));
    const form = await within(own).findByRole("form", { name: "OAuth client" });
    expect(form.textContent).toContain("https://app.example.com/cb");
  });

  test("a disconnect that fails says why and asks no more", async () => {
    await renderDetail({}, { personal: connectionView() });
    api.on({
      "connections.delete": () => {
        throw new PlugboardError("forbidden", "Not allowed", { action: "x" });
      },
    });
    press("Disconnect");
    press("Confirm: Disconnect your connection");
    expect((await screen.findByRole("alert")).textContent).toBe("Not allowed");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Disconnect" })),
    );
  });

  test("shows the OAuth client to an admin, who can remove it", async () => {
    await renderDetail(
      { canManageOrg: true },
      { client: { issuer: "https://auth.example.com", clientId: "app-1" } },
    );
    screen.getByText("app-1");
    press("Remove");
    press("Confirm: Remove the OAuth client");
    await waitFor(() => expect(screen.queryByText("app-1")).toBeNull());
    expect(api.callsOf("connectors.deleteClient")).toHaveLength(1);
  });

  test("shows a failed sign-in of this connector only", async () => {
    window.history.replaceState(
      null,
      "",
      "/connectors/con_1?plugboard=error&code=access_denied&connector=con_1",
    );
    await renderDetail();
    expect(screen.getByRole("alert").textContent).toContain("access was not allowed");
    cleanup();
    window.history.replaceState(
      null,
      "",
      "/connectors/con_1?plugboard=error&code=access_denied&connector=con_2",
    );
    await renderDetail();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("policy", () => {
  const listed = { toolsFetchedAt: T0 };

  test("each tool shows its tier, and can get its own", async () => {
    await renderDetail({ canManageOrg: true }, listed);
    await screen.findByRole("list", { name: "Tools" });
    expect(shown("Policy of search")).toBe("Default (Allow)");
    expect(shown("Policy of create_page")).toBe("Default (Ask)");
    // Arrow keys can save each step, so nothing between the default and Block may allow more.
    expect(Array.from(select("Policy of search").options, (option) => option.value)).toEqual([
      "",
      "block",
      "ask",
      "allow",
    ]);

    choose("Policy of search", "block");
    // At once, before the server has answered.
    expect(select("Policy of search").value).toBe("block");
    await waitFor(() => expect(policies()).toEqual([{ tools: { search: "block" } }]));
    await waitFor(() => expect(shown("Policy of create_page")).toBe("Default (Ask)"));
    choose("Policy of search", "");
    await waitFor(() => expect(policies().at(-1)).toEqual({ tools: {} }));
    await waitFor(() => expect(shown("Policy of search")).toBe("Default (Allow)"));
  });

  test("changes made in a row are all kept, with those of others", async () => {
    await renderDetail({ canManageOrg: true }, listed);
    await screen.findByRole("list", { name: "Tools" });
    // Another admin changed it after the page loaded.
    connectors.connectors = [connectorView({ ...listed, policy: { tools: { gone: "allow" } } })];
    choose("Policy of search", "ask");
    choose("Policy of create_page", "block");
    choose(DEFAULT, "allow");
    fireEvent.click(screen.getByLabelText(/^Hide tools set to Ask/));
    await waitFor(() =>
      expect(connectors.connectors[0]?.policy).toEqual({
        tools: { gone: "allow", search: "ask", create_page: "block" },
        default: "allow",
        gatewayAsk: "hide",
      }),
    );
    await waitFor(() => expect(select(DEFAULT).value).toBe("allow"));
    choose(DEFAULT, "");
    fireEvent.click(screen.getByLabelText(/^Hide tools set to Ask/));
    await waitFor(() =>
      expect(connectors.connectors[0]?.policy).toEqual({
        tools: { gone: "allow", search: "ask", create_page: "block" },
        gatewayAsk: "list",
      }),
    );
  });

  test("a change that is refused goes back, and says why", async () => {
    await renderDetail({ canManageOrg: true }, listed);
    await screen.findByRole("list", { name: "Tools" });
    api.on({
      "connectors.setPolicy": () => {
        throw new PlugboardError("forbidden", "Not allowed", { action: "connector.manage" });
      },
    });
    choose("Policy of search", "block");
    expect((await screen.findByRole("alert")).textContent).toBe("Not allowed");
    await waitFor(() => expect(select("Policy of search").value).toBe(""));
  });

  test("a member sees the tiers and cannot change them", async () => {
    await renderDetail({}, { ...listed, policy: { default: "block" } });
    await screen.findByRole("list", { name: "Tools" });
    expect(rows("Tools").map((row) => row.textContent)).toEqual([
      "searchFinds pagesBlock",
      "create_page Create a pageBlock",
    ]);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  test("a failed refresh keeps the list and says why", async () => {
    await renderDetail({}, listed);
    await screen.findByRole("list", { name: "Tools" });
    api.on({
      "connections.tools": () => {
        throw new PlugboardError("upstream_error", "The server failed", { message: "timeout" });
      },
    });
    press("Refresh the list");
    expect((await screen.findByRole("alert")).textContent).toBe("The server failed: timeout");
    expect(rows("Tools")).toHaveLength(2);
  });
});

describe("the connector", () => {
  test("a change that fails says why", async () => {
    await renderDetail({ canManageOrg: true });
    api.on({
      "connectors.update": () => {
        throw new PlugboardError("forbidden", "Not allowed", { action: "connector.manage" });
      },
    });
    press("Turn off");
    expect((await screen.findByRole("alert")).textContent).toBe("Not allowed");
  });

  test("another connector starts anew", async () => {
    connectors.connectors = [connectorView(), connectorView({ id: "con_2", title: "Linear" })];
    const at = (id: string) => (
      <PlugboardProvider fetch={api.fetch}>
        <PlugboardConnectorDetail connectorId={id} canManageOrg />
      </PlugboardProvider>
    );
    const { rerender } = render(at("con_2"));
    await screen.findByRole("heading", { name: "Linear" });
    rerender(at("con_1"));
    await screen.findByRole("heading", { name: "Notion" });
    press("Delete");
    rerender(at("con_2")); // from the cache, so nothing else would reset the question
    screen.getByRole("heading", { name: "Linear" });
    expect(screen.queryByRole("button", { name: /^Confirm/ })).toBeNull();
    press("Delete");
    press("Confirm: Delete Linear and its connections");
    await screen.findByText("The connector is deleted.");
    rerender(at("con_1"));
    await screen.findByRole("heading", { name: "Notion" });
  });

  test("a failed sign-in is shown also when the connector cannot be loaded", async () => {
    window.history.replaceState(
      null,
      "",
      "/connectors/con_9?plugboard=error&code=context_mismatch&connector=con_9",
    );
    render(
      <PlugboardProvider fetch={api.fetch}>
        <PlugboardConnectorDetail connectorId="con_9" />
      </PlugboardProvider>,
    );
    await screen.findByText(/connector not found/);
    screen.getByText(/Your account or organization changed/);
  });

  test("an admin turns it off and on, and deletes it", async () => {
    const onDeleted = vi.fn();
    await renderDetail({ canManageOrg: true, onDeleted });
    press("Turn off");
    await screen.findByText("Off");
    press("Turn on");
    await waitFor(() => expect(screen.queryByText("Off")).toBeNull());
    press("Delete");
    press("Confirm: Delete Notion and its connections");
    await screen.findByText("The connector is deleted.");
    expect(onDeleted).toHaveBeenCalledTimes(1);
    expect(connectors.connectors).toEqual([]);
  });

  test("one that does not exist says so", async () => {
    render(
      <PlugboardProvider fetch={api.fetch}>
        <PlugboardConnectorDetail connectorId="con_9" />
      </PlugboardProvider>,
    );
    expect((await screen.findByRole("alert")).textContent).toContain("connector not found");
  });
});
