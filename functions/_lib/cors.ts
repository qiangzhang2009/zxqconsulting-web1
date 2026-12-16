/** Shared CORS helpers — delegates to security.ts whitelist. */
import { corsHeaders, preflight } from './security';
export function corsPreflight(request?: Request): Response { return preflight(request); }
export function withCors(response: Response, request?: Request): Response {
  const newHeaders = new Headers(response.headers);
  for (const [k, v] of Object.entries(corsHeaders(request))) if (!newHeaders.has(k)) newHeaders.set(k, v);
  if (newHeaders.has('Access-Control-Allow-Origin') && newHeaders.get('Access-Control-Allow-Origin') === '*') newHeaders.set('Access-Control-Allow-Origin', corsHeaders(request)['Access-Control-Allow-Origin']);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: newHeaders });
}
export function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}, request?: Request): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...corsHeaders(request), ...extraHeaders } });
}
