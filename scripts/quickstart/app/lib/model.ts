import { fakeText } from "@tanstack/ai/testing";

/** Answers its one call with the names of the tools that it was offered. */
export const model = fakeText();
model.setResponses([
  ({ request }) => ({ text: `Tools: ${request.tools?.map((tool) => tool.name).join(", ")}` }),
]);
