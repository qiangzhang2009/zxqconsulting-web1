/**
 * 公开 API 安全基线：CORS 白名单 + 限流 + 蜜罐 + 校验工具。
 * 同源部署（www/裸域名）为正常流量；跨域白名单仅放行本站两个域名与本地开发。
 */
export const ALLOWED_ORIGINS = [
  'https://www.zxqconsulting.com',
  'https://zxqconsulting.com',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

export function corsHeaders(request?: Request): Record<string, string> {
  const origin = request?.headers?.get('Origin') || '';
  const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

export function preflight(request?: Request): Response {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

export function json(body: unknown, status = 200, request?: Request, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...corsHeaders(request), ...extra },
  });
}

export function clientIp(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip') ||
    (request as unknown as { cf?: { clientIp?: string } }).cf?.clientIp ||
    (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() ||
    'unknown'
  );
}

interface KVLike { get(key: string): Promise<string | null>; put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>; }

/** 基于 KV 计数限流；无 KV 绑定时放行（不因基础设施缺失误伤正常用户）。返回 429 Response 或 null。 */
export async function rateLimit(
  env: { ADMIN_KV?: KVLike },
  request: Request,
  bucket: string,
  limit: number,
  windowSec: number,
): Promise<Response | null> {
  const kv = env?.ADMIN_KV;
  if (!kv) return null;
  const now = Math.floor(Date.now() / 1000);
  const win = Math.floor(now / windowSec);
  const key = `rl:${bucket}:${clientIp(request)}:${win}`;
  try {
    const cur = parseInt((await kv.get(key)) || '0', 10);
    if (cur >= limit) {
      const retry = windowSec - (now % windowSec);
      return json({ success: false, error: 'Too many requests' }, 429, request, { 'Retry-After': String(retry) });
    }
    await kv.put(key, String(cur + 1), { expirationTtl: windowSec * 2 });
  } catch { /* KV 异常时放行 */ }
  return null;
}

/** 蜜罐：前端不渲染该字段，机器人误填则静默丢弃（返回假成功，避免探测）。 */
export function isHoneypotHit(body: Record<string, unknown>): boolean {
  const v = body?._hp;
  return typeof v === 'string' && v.trim().length > 0;
}

export function clampStr(v: unknown, max: number): string {
  if (v === null || v === undefined) return '';
  const s = String(v).trim();
  return s.length > max ? s.slice(0, max) : s;
}

export function validEmail(v: unknown): boolean {
  return typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length <= 254;
}

/** Turnstile：配置了 TURNSTILE_SECRET_KEY 且请求带 token 时才校验；未配置则跳过（兼容未接入前端的现状）。 */
export async function verifyTurnstile(env: { TURNSTILE_SECRET_KEY?: string }, request: Request, body: Record<string, unknown>): Promise<boolean> {
  const secret = env?.TURNSTILE_SECRET_KEY;
  const token = body?.cf_turnstile_token;
  if (!secret || typeof token !== 'string' || !token) return true;
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, response: token, remoteip: clientIp(request) }),
    });
    const data = await res.json() as { success?: boolean };
    return data?.success === true;
  } catch { return false; }
}
