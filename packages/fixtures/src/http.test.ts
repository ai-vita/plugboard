import { request as httpRequest } from "node:http";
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

  it("keeps a request target that starts with // on this origin", async () => {
    server = await listen((request) => json({ url: request.url }));
    const { port } = new URL(server.url);
    const body = await new Promise<string>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path: "//evil.example/x" }, (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => resolve(data));
      });
      req.on("error", reject);
      req.end();
    });
    expect(JSON.parse(body).url).toBe(`${server.url}//evil.example/x`);
  });

  it("streams a large body to a slow reader without leaking listeners", async () => {
    const chunk = new Uint8Array(64 * 1024);
    server = await listen(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(chunk);
            },
          }),
        ),
    );
    const warnings: string[] = [];
    const onWarning = (w: Error) => warnings.push(w.name);
    process.on("warning", onWarning);
    try {
      const response = await fetch(server.url);
      const reader = response.body?.getReader();
      if (!reader) throw new Error("no body");
      for (let received = 0, reads = 0; received < 16 * 1024 * 1024; reads++) {
        const { value } = await reader.read();
        received += value?.length ?? 0;
        if (reads % 20 === 0) await new Promise((r) => setTimeout(r, 1));
      }
      await reader.cancel();
    } finally {
      process.off("warning", onWarning);
    }
    expect(warnings).not.toContain("MaxListenersExceededWarning");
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
