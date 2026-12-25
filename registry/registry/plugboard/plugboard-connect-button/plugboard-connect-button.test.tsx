import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type HeaderDecl, PlugboardProvider } from "plugboard/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PlugboardError } from "../../../../packages/plugboard/src/core/errors.ts";
import { toRegistryResult } from "../../../../packages/plugboard/src/core/registry-result.ts";
import {
  type ConnectBody,
  type ConnectorApi,
  createConnectorApi,
} from "../../../../packages/plugboard/src/react/testing/connector-api.ts";
import { connectorView } from "../../../../packages/plugboard/src/react/testing/fixtures.ts";
import {
  createMockApi,
  type MockApi,
} from "../../../../packages/plugboard/src/react/testing/mock-api.ts";
import {
  headerFields,
  PlugboardConnectButton,
  type PlugboardConnectButtonProps,
} from "./plugboard-connect-button.tsx";

let api: MockApi;
let connectors: ConnectorApi;
let navigate: ReturnType<typeof vi.fn<(url: string) => void>>;

function renderButton(props: Partial<PlugboardConnectButtonProps> = {}) {
  render(
    <PlugboardProvider fetch={api.fetch} navigate={navigate}>
      <PlugboardConnectButton connectorId="con_1" {...props} />
    </PlugboardProvider>,
  );
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const fill = (label: string, value: string) =>
  fireEvent.change(input(label), { target: { value } });
const bodies = () => api.callsOf("connections.connect").map((c) => c.body);

const keyHeader: HeaderDecl[] = [
  { name: "Authorization", value: "Bearer {api_key}", variables: { api_key: {} } },
];
const needsKey = (body: ConnectBody) => {
  if (!body.headerValues?.api_key) {
    throw new PlugboardError("headers_required", "This server needs API-key headers", {
      headers: keyHeader,
    });
  }
  if (body.headerValues.api_key !== "good") {
    throw new PlugboardError("invalid_credentials", "The server rejected these headers");
  }
  return undefined;
};

beforeEach(() => {
  window.history.replaceState(null, "", "/connectors/con_1?tab=a");
  navigate = vi.fn<(url: string) => void>();
  connectors = createConnectorApi();
  api = createMockApi(connectors.handlers);
});

afterEach(() => {
  cleanup();
  // Every request the component made must fit the route table.
  expect(api.problems).toEqual([]);
});

describe("headerFields", () => {
  test("a header without a template is one field, masked and required unless it says otherwise", () => {
    const fields = headerFields([
      { name: "X-Key", description: "Your key" },
      { name: "X-Region", isRequired: false, isSecret: false },
    ]);
    expect(fields).toEqual([
      { key: "X-Key", description: "Your key", required: true, secret: true },
      { key: "X-Region", description: undefined, required: false, secret: false },
    ]);
  });

  test("a template asks for its variables, once each, and a fixed value for nothing", () => {
    const fields = headerFields([
      { name: "X-Version", value: "2026-01-01" },
      {
        name: "Authorization",
        description: "From the settings page",
        value: "Basic {user}:{token}:{region}",
        variables: { user: { isSecret: false }, region: { default: "eu", isSecret: false } },
      },
      { name: "X-User", isRequired: false, value: "{user}" },
    ]);
    expect(fields.map(({ key, required, secret }) => [key, required, secret])).toEqual([
      // A masked use of the same key wins.
      ["user", true, true],
      ["token", true, true],
      ["region", false, false],
    ]);
    expect(fields[2]).toMatchObject({ defaultValue: "eu", description: "From the settings page" });
  });

  test("the only field is required, also for a registry entry that does not mark its key", () => {
    const fieldsOf = (header: object) => {
      const remotes = [
        { type: "streamable-http", url: "https://x.example.com", headers: [header] },
      ];
      const result = toRegistryResult({ name: "io.example/x", remotes }, false);
      return headerFields(result?.headers ?? []).map(({ key, required }) => [key, required]);
    };
    expect(fieldsOf({ name: "Authorization", value: "Bearer {key}", isSecret: true })).toEqual([
      ["key", true],
    ]);
    expect(fieldsOf({ name: "X-API-Key" })).toEqual([["X-API-Key", true]]);
    expect(
      fieldsOf({ name: "X-API-Key", isRequired: true, value: "{key}", variables: { key: {} } }),
    ).toEqual([["key", true]]);
    // Its default is enough.
    const variables = { v: { default: "eu" } };
    expect(fieldsOf({ name: "X", isRequired: true, value: "{v}", variables })).toEqual([
      ["v", false],
    ]);
  });

  test("shows no default of an optional header, which is left out when nothing is given", () => {
    const header = { name: "X", value: "{v}", variables: { v: { default: "eu" } } };
    expect(headerFields([header])[0]?.defaultValue).toBe("eu");
    expect(headerFields([{ ...header, isRequired: false }])[0]?.defaultValue).toBeUndefined();
  });

  test("a variable named like an object's own method is an ordinary one", () => {
    expect(headerFields([{ name: "X", value: "{constructor}", variables: {} }])).toMatchObject([
      { key: "constructor", required: true, secret: true },
    ]);
  });
});

describe("PlugboardConnectButton", () => {
  test("connects a server without credentials", async () => {
    const onConnected = vi.fn();
    renderButton({ onConnected, scope: "shared", children: "Reconnect" });
    press("Reconnect");
    await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
    expect(bodies()).toEqual([{ scope: "shared", returnTo: "/connectors/con_1?tab=a" }]);
  });

  test("sends the browser to an OAuth server's sign-in", async () => {
    const onConnected = vi.fn();
    connectors.onConnect = () => ({ url: "https://auth.example.com/authorize" });
    renderButton({ onConnected, returnTo: "/done" });
    press("Connect");
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("https://auth.example.com/authorize"),
    );
    expect(bodies()).toEqual([{ scope: "personal", returnTo: "/done" }]);
    expect(onConnected).not.toHaveBeenCalled();
  });

  test("asks for the API key, keeps it when it is refused, and connects with a good one", async () => {
    const onConnected = vi.fn();
    connectors.onConnect = needsKey;
    renderButton({ onConnected });
    press("Connect");
    await screen.findByRole("form", { name: "API key" });
    expect(screen.queryByRole("alert")).toBeNull();
    // The focus moves in an effect, after the form is there.
    await waitFor(() => expect(document.activeElement).toBe(input("api_key")));
    expect(input("api_key").type).toBe("password");

    fill("api_key", "bad");
    press("Save and connect");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The server rejected these headers",
    );
    expect(input("api_key").value).toBe("bad");

    fill("api_key", "good");
    press("Save and connect");
    await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Connect" })),
    );
    expect(api.callsOf("connections.connect").at(-1)?.body).toMatchObject({
      headerValues: { api_key: "good" },
    });
  });

  test("a key of only blanks is still missing, and says so", async () => {
    connectors.onConnect = needsKey;
    renderButton();
    press("Connect");
    await screen.findByRole("form", { name: "API key" });
    fill("api_key", "  ");
    press("Save and connect");
    expect((await screen.findByRole("alert")).textContent).toContain("needs API-key headers");
    expect(api.callsOf("connections.connect").at(-1)?.body).toMatchObject({ headerValues: {} });
  });

  test("a typed key never reaches another connector", async () => {
    connectors.connectors = [connectorView(), connectorView({ id: "con_2" })];
    connectors.onConnect = needsKey;
    const at = (connectorId: string, scope?: "shared") => (
      <PlugboardProvider fetch={api.fetch} navigate={navigate}>
        <PlugboardConnectButton connectorId={connectorId} {...(scope && { scope })} />
      </PlugboardProvider>
    );
    const { rerender } = render(at("con_1"));
    press("Connect");
    await screen.findByRole("form", { name: "API key" });
    rerender(at("con_2"));
    expect(screen.queryByRole("form")).toBeNull();
    press("Connect");
    await screen.findByRole("form", { name: "API key" });
    rerender(at("con_2", "shared"));
    expect(screen.queryByRole("form")).toBeNull();
  });

  test("shows a value that is not secret, and offers no saved password for one that is", async () => {
    connectors.onConnect = () => {
      throw new PlugboardError("headers_required", "Needs headers", {
        headers: [{ name: "X-Key" }, { name: "X-Region", isSecret: false }],
      });
    };
    renderButton();
    press("Connect");
    await screen.findByRole("form", { name: "API key" });
    expect([input("X-Key").type, input("X-Key").autocomplete]).toEqual([
      "password",
      "new-password",
    ]);
    expect(input("X-Region").type).toBe("text");
  });

  test("asks for at least one of several headers when none is marked as required", async () => {
    let headers: HeaderDecl[] = [
      { name: "X-Key", isRequired: false },
      { name: "X-Token", isRequired: false },
    ];
    connectors.onConnect = () => {
      throw new PlugboardError("headers_required", "Needs headers", { headers });
    };
    renderButton();
    press("Connect");
    await screen.findByText(/Fill in at least one field\./);
    input("X-Key"); // and not "X-Key (optional)"
    press("Cancel");
    headers = [{ name: "X-Key" }, { name: "X-Token", isRequired: false }];
    press("Connect");
    await screen.findByLabelText("X-Token (optional)");
    expect(screen.queryByText(/Fill in at least one field/)).toBeNull();
  });

  test("shows a sign-in of this connector that failed, until the next one", async () => {
    window.history.replaceState(
      null,
      "",
      "/chat?plugboard=error&code=access_denied&connector=con_1",
    );
    renderButton();
    expect((await screen.findByRole("alert")).textContent).toContain("access was not allowed");
    expect(window.location.search).toBe("");
    press("Connect");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  test("leaves a failed sign-in of another connector, or one that the page shows, alone", async () => {
    const back = (id: string) =>
      window.history.replaceState(
        null,
        "",
        `/chat?plugboard=error&code=access_denied&connector=${id}`,
      );
    back("con_2");
    renderButton();
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(screen.queryByRole("alert")).toBeNull();
    cleanup();
    back("con_1");
    renderButton({ showSignInError: false });
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("cancelling the form gives the focus back to the button", async () => {
    connectors.onConnect = needsKey;
    renderButton();
    press("Connect");
    await screen.findByRole("form", { name: "API key" });
    press("Cancel");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Connect" }));
  });

  describe("a server that needs a registered OAuth client", () => {
    beforeEach(() => {
      connectors.onConnect = (_, { client }) => {
        if (client) return { url: `https://auth.example.com/?client=${client.clientId}` };
        throw new PlugboardError("client_registration_required", "No OAuth client", {
          issuer: "https://auth.example.com",
        });
      };
    });

    test("an admin enters it, and goes on to the sign-in", async () => {
      renderButton({ canManageOrg: true });
      press("Connect");
      const form = await screen.findByRole("form", { name: "OAuth client" });
      expect(form.textContent).toContain("https://auth.example.com");
      expect(form.textContent).toContain("http://localhost:3000/api/plugboard/oauth/callback");
      expect(input("Client secret (optional)").autocomplete).toBe("new-password");
      fill("Client ID", " app-1 ");
      fill("Client secret (optional)", "s3cret");
      press("Save and connect");
      await waitFor(() =>
        expect(navigate).toHaveBeenCalledWith("https://auth.example.com/?client=app-1"),
      );
      expect(api.callsOf("connectors.setClient").map((c) => c.body)).toEqual([
        { issuer: "https://auth.example.com", clientId: "app-1", clientSecret: "s3cret" },
      ]);
    });

    test("a client that the server cannot save keeps the form", async () => {
      api.on({
        "connectors.setClient": () => {
          throw new PlugboardError("validation", "Invalid client", {
            issues: [{ message: "the issuer is an https URL" }],
          });
        },
      });
      renderButton({ canManageOrg: true, callbackUrl: "https://app.example.com/cb" });
      press("Connect");
      const form = await screen.findByRole("form", { name: "OAuth client" });
      expect(form.textContent).toContain("https://app.example.com/cb");
      fill("Client ID", "app-1");
      press("Save and connect");
      expect((await screen.findByRole("alert")).textContent).toBe(
        "Invalid client: the issuer is an https URL",
      );
      expect(input("Client ID").value).toBe("app-1");
      expect(bodies()).toHaveLength(1);
    });

    test("a client that is saved closes the form, also when the sign-in then fails", async () => {
      renderButton({ canManageOrg: true });
      press("Connect");
      await screen.findByRole("form", { name: "OAuth client" });
      connectors.onConnect = () => {
        throw new PlugboardError("upstream_error", "The server failed", { message: "503" });
      };
      fill("Client ID", "app-1");
      press("Save and connect");
      expect((await screen.findByRole("alert")).textContent).toBe("The server failed: 503");
      expect(screen.queryByRole("form")).toBeNull();
    });

    test("a server that still asks for a client after one was saved says so", async () => {
      renderButton({ canManageOrg: true });
      press("Connect");
      await screen.findByRole("form", { name: "OAuth client" });
      expect(screen.queryByRole("alert")).toBeNull();
      api.on({ "connectors.setClient": () => undefined }); // saves nothing
      fill("Client ID", "app-1");
      press("Save and connect");
      expect((await screen.findByRole("alert")).textContent).toBe("No OAuth client");
      screen.getByRole("form", { name: "OAuth client" });
    });

    test("a member is told to ask an admin", async () => {
      renderButton();
      press("Connect");
      expect((await screen.findByRole("alert")).textContent).toContain("An admin");
      expect(screen.queryByRole("form")).toBeNull();
    });
  });

  test("another failure is shown next to the button", async () => {
    connectors.onConnect = () => {
      throw new PlugboardError("upstream_error", "The server failed", { message: "status 503" });
    };
    renderButton();
    press("Connect");
    expect((await screen.findByRole("alert")).textContent).toBe("The server failed: status 503");
    connectors.onConnect = () => undefined;
    press("Connect");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});
