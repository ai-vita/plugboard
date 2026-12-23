import { harnessHandler } from "@/lib/harness";

export const runtime = "nodejs";

export function GET(request: Request) {
  return harnessHandler()(request);
}

export function POST(request: Request) {
  return harnessHandler()(request);
}
