import { getCaps } from "@/lib/plugboard";

export const runtime = "nodejs";

const handler = (request: Request) => getCaps().handler(request);

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
