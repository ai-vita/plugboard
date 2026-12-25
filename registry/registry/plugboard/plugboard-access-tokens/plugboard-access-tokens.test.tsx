import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PlugboardProvider } from "plugboard/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  createMockApi,
  type MockApi,
} from "../../../../packages/plugboard/src/react/testing/mock-api.ts";
import {
  createTokenApi,
  type TokenApi,
  tokenView,
} from "../../../../packages/plugboard/src/react/testing/token-api.ts";
import {
  claudeCodeCommand,
  cursorConfig,
  PlugboardAccessTokens,
  type PlugboardAccessTokensProps,
} from "./plugboard-access-tokens.tsx";

const text = (el: Element | null | undefined) => el?.textContent ?? "";

let api: MockApi;
let tokens: TokenApi;
let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

function renderTokens(props: PlugboardAccessTokensProps = {}) {
  return render(
    <PlugboardProvider fetch={api.fetch}>
      <PlugboardAccessTokens {...props} />
    </PlugboardProvider>,
  );
}

async function createToken(name: string, expiry?: string) {
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: name } });
  if (expiry) fireEvent.change(screen.getByLabelText("Expires"), { target: { value: expiry } });
  fireEvent.click(screen.getByRole("button", { name: "Create token" }));
  return screen.findByRole("region", { name: "New token" });
}

beforeEach(() => {
  tokens = createTokenApi([
    tokenView(),
    tokenView({
      id: "pat_0",
      name: "Old CI",
      tokenPrefix: "pbat_OldX",
      expiresAt: "2026-01-01T00:00:00.000Z",
      lastUsedAt: "2025-12-31T00:00:00.000Z",
      createdAt: "2025-12-01T00:00:00.000Z",
    }),
  ]);
  api = createMockApi(tokens.handlers);
  writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

afterEach(() => {
  cleanup();
  // Every request the component made must fit the route table.
  expect(api.problems).toEqual([]);
});

describe("PlugboardAccessTokens", () => {
  test("lists the caller's tokens with prefix, last use and expiry", async () => {
    renderTokens();
    const list = await screen.findByRole("list", { name: "Your tokens" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(text(rows[0])).toContain("Laptop");
    expect(text(rows[0])).toContain("pbat_AbCd…");
    expect(text(rows[0])).toContain("Last used never");
    expect(text(rows[0])).not.toContain("Expired");
    expect(text(rows[1])).toContain("Old CI");
    expect(text(rows[1])).toContain("Expired");
  });

  test("a token that expires later shows its expiry, not Expired", async () => {
    tokens.tokens = [tokenView({ expiresAt: "2099-06-01T00:00:00.000Z" })];
    renderTokens();
    const list = await screen.findByRole("list", { name: "Your tokens" });
    expect(text(list)).toContain("Expires");
    expect(text(list)).not.toContain("Expired");
  });

  test("says so when there are no tokens", async () => {
    tokens.tokens = [];
    renderTokens();
    await screen.findByText("You have no tokens yet.");
  });

  test("create shows the token once with client setup, and the list never shows it", async () => {
    renderTokens({ serverName: "acme" });
    await screen.findByRole("list", { name: "Your tokens" });

    const panel = await createToken("  Cursor  ", "30");
    expect(api.callsOf("tokens.create")[0]?.body).toEqual({ name: "Cursor", expiresInDays: 30 });

    const token = `pbat_New3${"x".repeat(39)}`;
    const url = "http://localhost:3000/api/plugboard/mcp";
    expect(text(panel)).toContain(token);
    within(panel).getByText(claudeCodeCommand("acme", url, token));
    expect(text(panel)).toContain(
      `claude mcp add --transport http acme ${url} --header "Authorization: Bearer ${token}"`,
    );
    const cursor = JSON.parse(cursorConfig("acme", url, token));
    expect(cursor).toEqual({
      mcpServers: { acme: { url, headers: { Authorization: `Bearer ${token}` } } },
    });

    // The name field is cleared and the reloaded list has the new token, without its secret.
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("");
    const list = screen.getByRole("list", { name: "Your tokens" });
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(3));
    expect(text(list)).toContain("Cursor");
    expect(text(list)).not.toContain(token);

    fireEvent.click(within(panel).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("region", { name: "New token" })).toBeNull();
    expect(text(document.body)).not.toContain(token);
  });

  test("the copy buttons copy the token, the Claude Code command and the Cursor config", async () => {
    renderTokens({ serverUrl: "https://app.example.com/plugboard/mcp" });
    await screen.findByRole("list", { name: "Your tokens" });
    const panel = await createToken("Laptop 2");
    const token = `pbat_New3${"x".repeat(39)}`;
    const url = "https://app.example.com/plugboard/mcp";

    fireEvent.click(within(panel).getByRole("button", { name: "Copy token" }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(token));
    fireEvent.click(within(panel).getByRole("button", { name: "Copy Claude Code command" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenLastCalledWith(claudeCodeCommand("plugboard", url, token)),
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Copy Cursor configuration" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenLastCalledWith(cursorConfig("plugboard", url, token)),
    );
    // The button changes only after the clipboard has answered.
    const button = within(panel).getByRole("button", { name: "Copy Cursor configuration" });
    await waitFor(() => expect(text(button)).toContain("Copied"));
    expect(api.callsOf("tokens.create")[0]?.body).toEqual({ name: "Laptop 2" });
  });

  test("the new token panel takes focus", async () => {
    renderTokens();
    await screen.findByRole("list", { name: "Your tokens" });
    const panel = await createToken("CI");
    await waitFor(() => expect(document.activeElement).toBe(panel));
  });

  test("without a clipboard the copy button says it failed", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    renderTokens();
    await screen.findByRole("list", { name: "Your tokens" });
    const panel = await createToken("CI");
    const button = within(panel).getByRole("button", { name: "Copy token" });
    fireEvent.click(button);
    await waitFor(() => expect(text(button)).toContain("Copy failed"));
    expect(text(within(panel).getAllByRole("status")[0])).toContain("Copy failed");
  });

  test("a copy that fails says so", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    renderTokens();
    await screen.findByRole("list", { name: "Your tokens" });
    const panel = await createToken("CI");
    const button = within(panel).getByRole("button", { name: "Copy token" });
    fireEvent.click(button);
    await waitFor(() => expect(text(button)).toContain("Copy failed"));
  });

  test("delete asks to confirm, then removes the token", async () => {
    renderTokens();
    const list = await screen.findByRole("list", { name: "Your tokens" });

    fireEvent.click(screen.getByRole("button", { name: "Delete Laptop (pbat_AbCd…)" }));
    // Focus follows the swap instead of falling back to the page.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Cancel deleting Laptop (pbat_AbCd…)" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel deleting Laptop (pbat_AbCd…)" }));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Delete Laptop (pbat_AbCd…)" }),
    );
    expect(api.callsOf("tokens.delete")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Delete Laptop (pbat_AbCd…)" }));
    const confirm = screen.getByRole("button", { name: "Confirm delete Laptop (pbat_AbCd…)" });
    fireEvent.click(confirm);
    // A second click while the list reloads sends nothing more.
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(confirm);
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(1));
    expect(api.callsOf("tokens.delete").map((c) => c.path)).toEqual(["/tokens/pat_1"]);
    expect(text(list)).not.toContain("Laptop");
  });

  test("a failed delete shows the server's message", async () => {
    renderTokens();
    await screen.findByRole("list", { name: "Your tokens" });
    // Another tab deleted it already.
    tokens.tokens = tokens.tokens.filter((t) => t.id !== "pat_1");
    fireEvent.click(screen.getByRole("button", { name: "Delete Laptop (pbat_AbCd…)" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm delete Laptop (pbat_AbCd…)" }));
    });
    expect(text(await screen.findByRole("alert"))).toContain("Token not found");
    // The reloaded list no longer shows the token someone else deleted.
    const list = screen.getByRole("list", { name: "Your tokens" });
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(1));
    expect(text(list)).not.toContain("Laptop");
  });

  test("the create button waits for a name", async () => {
    renderTokens();
    await screen.findByRole("list", { name: "Your tokens" });
    const button = screen.getByRole("button", { name: "Create token" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "   " } });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "x" } });
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });
});
