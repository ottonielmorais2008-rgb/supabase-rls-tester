export function mockResponse(status: number, body: unknown): Response {
  const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
  return new Response(text || null, { status, headers: { "Content-Type": "application/json" } });
}
