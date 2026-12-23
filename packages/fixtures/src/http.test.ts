import { afterEach, describe, expect, it } from "vitest";
import { json, type Listening, listen } from "./http.ts";

let server: Listening | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe("listen", () => {
  it("serves a fetch handler on 127.0.0.1 with a random port", async () => {
    server = await listen(async (request) => {
      const url = new URL(request.url);
      const headers = new Headers({ "x-method": request.method });
      headers.append("set-cookie", "a=1");
      headers.append("set-cookie", "b=2");
      return json(
        { path: url.pathname, query: url.search, body: await request.text(), host: url.host },
        201,
        headers,
      );
    });
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const response = await fetch(`${server.url}/x?y=1`, { method: "POST", body: "hello" });
    expect(response.status).toBe(201);
    expect(response.headers.get("x-method")).toBe("POST");
    expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(await response.json()).toEqual({
      path: "/x",
      query: "?y=1",
      body: "hello",
      host: new URL(server.url).host,
    });
  });

  it("streams response bodies and closes while a stream is still open", async () => {
    server = await listen(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("first"));
              // Never closes, like an SSE stream.
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const response = await fetch(server.url);
    const reader = response.body?.getReader();
    const chunk = await reader?.read();
    expect(new TextDecoder().decode(chunk?.value)).toBe("first");
    await server.close();
    server = undefined;
    await expect(reader?.read()).rejects.toThrow();
  });

  it("answers 500 when the handler throws", async () => {
    server = await listen(() => {
      throw new Error("boom");
    });
    const response = await fetch(server.url);
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("boom");
  });
});
