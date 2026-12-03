import { NextResponse } from "next/server";
import { errorLogDetails, getOrCreateRequestId, logServerEvent } from "@/lib/server-logger";

export function apiErrorResponse(
  request: Request,
  error: unknown,
  message: string,
  options: { ok?: false } = {},
): NextResponse {
  const requestId = getOrCreateRequestId(request);
  logServerEvent("error", message, {
    requestId,
    route: new URL(request.url).pathname,
  }, { error: errorLogDetails(error) });

  return NextResponse.json(
    { ...options, error: message, requestId },
    { status: 500, headers: { "x-request-id": requestId } },
  );
}
