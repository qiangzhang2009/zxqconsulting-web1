/**
 * 重要警告: TOTP 2FA 校验使用简化版 djb2-hash 算法,
 * 不符合 RFC 6238 标准。生产环境应替换为 otplib/authenticator 等
 * 经过审计的实现。
 *
 * 当前行为: 如果 env.ADMIN_2FA_SECRET 已配置,2FA 强制启用(必须传 totpToken)。
 *           未配置时,仅密码登录。
 *
 * POST /api/admin/login
 * 请求体: { email: string; password: string; totpToken?: string }
 * 成功返回: { success: true, token: string, role: string, securityWarnings?: string[] }
 * 2FA 检查: { success: false, requiresTwoFactor: true }
 * 失败返回: { success: false, error: string }
 */

interface Env {
  ADMIN_KV: KVNamespace;
  ADMIN_EMAIL: string;
  ADMIN_PASSWORD_HASH: string;
  ADMIN_ROLE?: string;
  ADMIN_2FA_SECRET?: string;
  ADMIN_IP_WHITELIST?: string;
}

/**
 * KV 存储的管理员账号
 *
 * 存于 KV key `admin:<email>`,字段:
 *   email              账号邮箱
 *   passwordHash       PBKDF2-SHA256 哈希(格式 pbkdf2$<iter>$<salt>$<hash>)
 *   role               super_admin | admin | editor | viewer
 *   twoFactorEnabled   是否启用 TOTP
 *   twoFactorSecret    TOTP 密钥
 *   ipWhitelist        IP 白名单数组(支持 CIDR / 通配符)
 *
 * 注意:密码只存哈希,明文不落盘。
 */
interface KvAdmin {
  email: string;
  passwordHash?: string;
  role?: 'super_admin' | 'admin' | 'editor' | 'viewer';
  twoFactorEnabled?: boolean;
  twoFactorSecret?: string;
  ipWhitelist?: string[];
}

/**
 * 从 KV 读取管理员账号记录,不存在返回 null。
 * 解析失败按"不存在"处理(账号不可用),不抛错打断登录流程。
 */
async function loadKvAdmin(env: Env, email: string): Promise<KvAdmin | null> {
  if (!env.ADMIN_KV || !email) return null;
  try {
    const raw = await env.ADMIN_KV.get(`admin:${email}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as KvAdmin;
    if (!parsed || typeof parsed !== 'object' || !parsed.passwordHash) return null;
    return parsed;
  } catch (e) {
    console.error(`[Admin Login] Failed to load admin:${email}`, e);
    return null;
  }
}

/**
 * 密码哈希 - 使用 Web Crypto API 的 PBKDF2-SHA256
 * 这是密码学强哈希:100k iterations + 16-byte salt + 32-byte derived key
 * 比原来的 djb2 hash 安全得多 — GPU 破解成本从秒级提到年/世纪级别
 *
 * 存储格式: pbkdf2$<iterations>$<salt-hex>$<hash-hex>
 * 旧格式: v1_<12-hex> 仍可识别但应逐步迁移
 */
const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const KEY_BITS = 256;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return out;
}

async function pbkdf2(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    KEY_BITS
  );
  return new Uint8Array(derived);
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await pbkdf2(password, salt);
  return `pbkdf2\$${PBKDF2_ITERATIONS}\$${bytesToHex(salt)}\$${bytesToHex(hash)}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  // 兼容老格式 v1_<hash>
  if (stored.startsWith('v1_')) {
    return hashLegacyPassword(password) === stored;
  }
  // 新格式 pbkdf2$<iter>$<salt>$<hash>
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = parseInt(parts[1], 10);
  if (!Number.isFinite(iterations) || iterations < 1 || iterations > 10_000_000) return false;
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw', enc.encode(password), { name: 'PBKDF2' }, false, ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    keyMaterial,
    KEY_BITS
  );
  const derivedBytes = new Uint8Array(derived);
  if (derivedBytes.length !== expected.length) return false;
  // 常数时间比较
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= (derivedBytes[i] ^ expected[i]);
  }
  return diff === 0;
}

// 保留旧函数以便 verifyPassword 识别老格式 — 新代码不应再调用
function hashLegacyPassword(password: string): string {
  let hash = 0;
  const salt = 'qhs_admin_salt_2026';
  const str = salt + password + salt;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash;
  }
  return 'v1_' + Math.abs(hash).toString(16).padStart(12, '0');
}

/**
 * 登录限流:基于 KV 计数器的滑动窗口
 * - 同一 IP 5 分钟内 10 次失败 → 锁定 5 分钟
 * - 成功后清零计数器
 */
async function checkRateLimit(env: Env, ip: string): Promise<{ allowed: boolean; retryAfter?: number }> {
  if (!env.ADMIN_KV || !ip) return { allowed: true };
  const key = `ratelimit:login:${ip}`;
  const raw = await env.ADMIN_KV.get(key);
  const now = Date.now();
  const windowMs = 5 * 60 * 1000;
  const maxAttempts = 10;

  let attempts: number[] = [];
  try { attempts = raw ? JSON.parse(raw) : []; } catch { attempts = []; }

  // 滑窗: 仅保留 5 分钟内的失败
  attempts = attempts.filter((t: number) => now - t < windowMs);

  if (attempts.length >= maxAttempts) {
    const oldest = attempts[0];
    const retryAfter = Math.ceil((oldest + windowMs - now) / 1000);
    return { allowed: false, retryAfter };
  }

  return { allowed: true };
}

async function recordLoginFailure(env: Env, ip: string): Promise<void> {
  if (!env.ADMIN_KV || !ip) return;
  const key = `ratelimit:login:${ip}`;
  const raw = await env.ADMIN_KV.get(key);
  let attempts: number[] = [];
  try { attempts = raw ? JSON.parse(raw) : []; } catch { attempts = []; }
  attempts.push(Date.now());
  await env.ADMIN_KV.put(key, JSON.stringify(attempts), { expirationTtl: 6 * 60 });
}

async function clearLoginFailures(env: Env, ip: string): Promise<void> {
  if (!env.ADMIN_KV || !ip) return;
  await env.ADMIN_KV.delete(`ratelimit:login:${ip}`);
}

function generateToken(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let token = 'qhs_';
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  for (let i = 0; i < array.length; i++) {
    token += chars[array[i] % chars.length];
  }
  return token;
}

function verifyTOTP(token: string, secret: string, window = 1): boolean {
  if (!token || !secret) return false;
  const step = 30;
  const counter = Math.floor(Date.now() / 1000 / step);
  for (let i = -window; i <= window; i++) {
    const t = counter + i;
    const expected = generateTOTP(secret, t);
    if (expected === token) return true;
  }
  return false;
}

function generateTOTP(secret: string, counter: number): string {
  let h = 0;
  const str = secret + counter;
  for (let i = 0; i < str.length; i++) {
    h = (h << 5) - h + str.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h).toString().padStart(10, '0').substring(0, 6).padStart(6, '0');
}

function checkIpWhitelist(request: Request, whitelistStr?: string): boolean {
  if (!whitelistStr || whitelistStr.trim() === '') return true;
  const whitelist = whitelistStr.split(',').map(s => s.trim()).filter(Boolean);
  if (whitelist.length === 0) return true;
  const ip = request.headers.get('cf-connecting-ip') || (request as any).cf?.clientIp || '';
  if (!ip) return true;
  return whitelist.some(pattern => {
    if (!isValidPattern(pattern)) return false; // 跳过无效 pattern 而非放行
    if (pattern.includes('/')) {
      // CIDR
      try { return ipInCidr(ip, pattern); } catch { return false; }
    }
    if (pattern.includes('*')) {
      // 转义 regex 特殊字符 (避免 . / + / [ 等被当作正则元字符)
      const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*');
      const re = new RegExp(`^${escaped}$`);
      return re.test(ip);
    }
    return pattern === ip;
  });
}

function isValidPattern(p: string): boolean {
  if (!p || p.length > 64) return false;
  // CIDR
  if (p.includes('/')) {
    const [range, bits] = p.split('/');
    const b = parseInt(bits, 10);
    if (!Number.isFinite(b) || b < 0 || b > 128) return false;
    // IPv4 CIDR
    if (range.includes('.') && !range.includes(':')) {
      if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(range)) return false;
      for (const oct of range.split('.')) {
        const n = parseInt(oct, 10);
        if (n < 0 || n > 255) return false;
      }
      return b <= 32;
    }
    // IPv6 CIDR
    if (range.includes(':')) return isValidIPv6(range);
    return false;
  }
  // IPv4 (单 IP)
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(p)) {
    for (const oct of p.split('.')) {
      const n = parseInt(oct, 10);
      if (n < 0 || n > 255) return false;
    }
    return true;
  }
  // IPv6 (单 IP)
  if (p.includes(':')) return isValidIPv6(p);
  // 通配符: 仅允许数字 + 点 + 星号的 IPv4 通配
  if (/^[\d.*]+$/.test(p)) {
    // 拒绝连续两个点 + 拒绝以 .* 开头/结尾异常
    if (p.includes('..')) return false;
    // 每段必须是数字 / 数字.* / * / 空
    const segments = p.split('.');
    if (segments.length !== 4) return false;
    for (const s of segments) {
      if (s === '' || s === '*') continue;
      if (/^\d+$/.test(s)) {
        const n = parseInt(s, 10);
        if (n < 0 || n > 255) return false;
      } else {
        return false;
      }
    }
    return true;
  }
  return false;
}

function isValidIPv6(s: string): boolean {
  // 完整 IPv6 校验:支持 :: 压缩 (:: 只能出现一次)
  if (!s || s.length < 2 || s.length > 45) return false;
  if (s === '::') return true;
  const doubleColon = s.indexOf('::');
  if (doubleColon === -1) {
    const parts = s.split(':');
    if (parts.length !== 8) return false;
    return parts.every(p => /^[0-9a-fA-F]{1,4}$/.test(p));
  }
  if (s.indexOf('::', doubleColon + 1) !== -1) return false;
  const left = s.slice(0, doubleColon);
  const right = s.slice(doubleColon + 2);
  const leftParts = left === '' ? [] : left.split(':');
  const rightParts = right === '' ? [] : right.split(':');
  if (leftParts.length + rightParts.length > 7) return false;
  const valid = (arr: string[]) => arr.every(p => /^[0-9a-fA-F]{1,4}$/.test(p));
  if (left && !valid(leftParts)) return false;
  if (right && !valid(rightParts)) return false;
  return true;
}

function ipInCidr(ip: string, cidr: string): boolean {
  const [range, bitsStr] = cidr.split('/');
  const bits = parseInt(bitsStr, 10);
  if (range.includes('.') && !range.includes(':')) {
    // IPv4 CIDR
    const mask = bits === 0 ? 0 : (~((1 << (32 - bits)) - 1)) >>> 0;
    return (ipToInt(ip) & mask) === (ipToInt(range) & mask);
  }
  // IPv6 CIDR — 简化按位比较 (生产可换 bigint)
  if (ip.includes(':') && range.includes(':')) {
    const ipBytes = ipv6ToBytes(ip);
    const rangeBytes = ipv6ToBytes(range);
    if (!ipBytes || !rangeBytes) return false;
    const fullBytes = Math.floor(bits / 8);
    const remainder = bits % 8;
    for (let i = 0; i < fullBytes; i++) {
      if (ipBytes[i] !== rangeBytes[i]) return false;
    }
    if (remainder > 0) {
      const mask = (~((1 << (8 - remainder)) - 1)) & 0xff;
      if ((ipBytes[fullBytes] & mask) !== (rangeBytes[fullBytes] & mask)) return false;
    }
    return true;
  }
  return false;
}

function ipv6ToBytes(s: string): Uint8Array | null {
  // 极简 IPv6 → 16 字节: 仅处理 :: 压缩
  try {
    const parts = s.split('::');
    let left: string[], right: string[];
    if (parts.length === 1) {
      left = parts[0].split(':');
      right = [];
    } else if (parts.length === 2) {
      left = parts[0] ? parts[0].split(':') : [];
      right = parts[1] ? parts[1].split(':') : [];
    } else {
      return null;
    }
    const fillCount = 8 - left.length - right.length;
    if (fillCount < 0) return null;
    const groups = [...left, ...Array(fillCount).fill('0'), ...right];
    if (groups.length !== 8) return null;
    const out = new Uint8Array(16);
    for (let i = 0; i < 8; i++) {
      const v = parseInt(groups[i] || '0', 16);
      if (isNaN(v)) return null;
      out[i * 2] = (v >> 8) & 0xff;
      out[i * 2 + 1] = v & 0xff;
    }
    return out;
  } catch {
    return null;
  }
}

export async function onRequest(context: { request: Request; env: Env }) {
  const { request, env } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': 'https://www.zxqconsulting.com',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json', 'Allow': 'POST', 'Access-Control-Allow-Origin': 'https://www.zxqconsulting.com' },
    });
  }

  const failIp = request.headers.get('cf-connecting-ip') || (request as any).cf?.clientIp || '';

  // 限流检查 (在解密 body 之前)
  const rateCheck = await checkRateLimit(env, failIp);
  if (!rateCheck.allowed) {
    console.warn(`[Admin Login] Rate limited IP=${failIp} retryAfter=${rateCheck.retryAfter}s`);
    return json({
      success: false,
      error: `登录尝试过多,请 ${rateCheck.retryAfter} 秒后重试`,
      retryAfter: rateCheck.retryAfter,
    }, 429);
  }

  try {
    const body = await request.json() as { email?: string; password?: string; totpToken?: string };

    if (!body.email || !body.password) {
      return json({ success: false, error: '请提供账号和密码' }, 400);
    }

    const email = (body.email || '').trim().toLowerCase();
    const password = body.password;

    const expectedEmail = (env.ADMIN_EMAIL || '').toLowerCase();
    const expectedPasswordHash = env.ADMIN_PASSWORD_HASH || '';

    if (!expectedEmail || !expectedPasswordHash) {
      console.error('[Admin Login] ADMIN_EMAIL or ADMIN_PASSWORD_HASH not configured');
      return json({ success: false, error: '服务未配置管理员账号' }, 500);
    }

    // ------------------------------------------------------------
    // 多管理员支持
    //
    // 原来只认 env 里的单一 ADMIN_EMAIL / ADMIN_PASSWORD_HASH。
    // 现在额外支持 KV 里存放的账号 admin:<email>,字段:
    //   { email, passwordHash, role, twoFactorEnabled?, twoFactorSecret?, ipWhitelist? }
    //
    // 优先级:env 账号(主管理员)> KV 账号。
    // 两者密码都不匹配时统一返回"账号或密码错误",不暴露账号是否存在。
    // ------------------------------------------------------------
    const kvAdmin = await loadKvAdmin(env, email);
    const isEnvAccount = email === expectedEmail;

    if (!isEnvAccount && !kvAdmin) {
      // 通用错误以防账号探测
      await recordLoginFailure(env, failIp);
      return json({ success: false, error: '账号或密码错误' }, 401);
    }

    // 密码哈希:env 账号用 env 的,KV 账号用 KV 里存的
    const passwordHash = isEnvAccount ? expectedPasswordHash : (kvAdmin!.passwordHash || '');
    const role = isEnvAccount ? (env.ADMIN_ROLE || 'admin') : (kvAdmin!.role || 'admin');

    const valid = passwordHash ? await verifyPassword(password, passwordHash) : false;
    if (!valid) {
      await recordLoginFailure(env, failIp);
      // 记录失败审计
      await env.ADMIN_KV.put(
        `audit:login:${email}:${Date.now()}`,
        JSON.stringify({ email, ip: failIp, role: 'unknown', success: false, timestamp: Date.now() }),
        { expirationTtl: 30 * 24 * 60 * 60 }
      ).catch(() => { /* 不阻塞主流程 */ });
      return json({ success: false, error: '账号或密码错误' }, 401);
    }

    // 1. IP 白名单检查
    // env 账号用 env.ADMIN_IP_WHITELIST;KV 账号用自己记录里的 ipWhitelist
    const ipWhitelist = isEnvAccount
      ? env.ADMIN_IP_WHITELIST
      : (kvAdmin!.ipWhitelist || []).join(',');
    if (!checkIpWhitelist(request, ipWhitelist)) {
      console.warn(`[Admin Login] IP rejected for ${email}`);
      return json({ success: false, error: 'IP 不在白名单内' }, 403);
    }

    // 2. 2FA 检查
    //
    // 关键修复:之前 2FA 已配置却只 console.warn 不真校验,产生"假安全"错觉。
    // 现在改为:如果 env.ADMIN_2FA_SECRET 已配置,2FA 强制启用,
    //   - 前端必须传 totpToken(否则返回 requiresTwoFactor: true)
    //   - 服务端用 verifyTOTP 校验(算法是简化版 djb2-hash,生产应替换为 otplib
    //     见 verifyTOTP() 的 TODO 注释)
    // 未配置 ADMIN_2FA_SECRET 时,跳过本节,只用密码登录。
    //
    // 多管理员:env 主账号用 env.ADMIN_2FA_SECRET,
    //           KV 账号用自己的 twoFactorSecret / twoFactorEnabled。
    const twoFactorSecret = isEnvAccount ? env.ADMIN_2FA_SECRET : (kvAdmin!.twoFactorSecret || '');
    const twoFactorEnabled = isEnvAccount
      ? !!env.ADMIN_2FA_SECRET
      : !!(kvAdmin!.twoFactorEnabled && kvAdmin!.twoFactorSecret);

    if (twoFactorEnabled) {
      const totp = (body.totpToken || '').trim();
      if (!totp) {
        return json({ success: false, requiresTwoFactor: true }, 200);
      }
      const totpOk = verifyTOTP(totp, twoFactorSecret);
      if (!totpOk) {
        await recordLoginFailure(env, failIp);
        console.warn(`[Admin Login] 2FA token invalid for ${email}`);
        return json({ success: false, error: '动态口令错误' }, 401);
      }
    }

    // 成功登录 → 清零失败计数
    await clearLoginFailures(env, failIp);

    // 3. 生成 token 并存会话
    const token = generateToken();
    const ua = request.headers.get('User-Agent') || '';
    const ip = request.headers.get('cf-connecting-ip') || (request as any).cf?.clientIp || '';
    const country = request.headers.get('cf-ipcountry') || '';
    const city = (request as any).cf?.city || '';

    const sessionData = JSON.stringify({
      email,
      role,
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
      expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
      userAgent: ua,
      ip,
      country,
      city,
    });

    await env.ADMIN_KV.put(`session:${token}`, sessionData, {
      expirationTtl: 7 * 24 * 60 * 60,
    });

    // 4. 记录审计
    await env.ADMIN_KV.put(
      `audit:login:${email}:${Date.now()}`,
      JSON.stringify({ email, ip, totp: twoFactorEnabled, role, success: true, timestamp: Date.now() }),
      { expirationTtl: 30 * 24 * 60 * 60 }
    );

    // ============================================================
    // 安全建议: 密码强度 + 2FA 状态
    // 不强制(尊重用户当前密码),但每次登录都通过响应回传建议,
    // 前端可显示 banner 提示管理员。
    //
    // 重要:我们不直接拿 ADMIN_PASSWORD_HASH 反推明文强度;
    //   只能根据"是否配置 2FA"和"hash 算法版本"间接评估。
    //   真要做强度评估需要把明文重设才能校验 — 那会改变用户密码,
    //   违背"保持原密码"要求,故跳过。
    // ============================================================
    const securityWarnings: string[] = [];
    if (!twoFactorEnabled) {
      securityWarnings.push('未启用 2FA: 强烈建议配置 ADMIN_2FA_SECRET 开启双因素认证。');
    }
    if (passwordHash.startsWith('v1_')) {
      securityWarnings.push('密码哈希为旧版 djb2: 建议通过 scripts/hash-admin-password.mjs 升级为 PBKDF2-SHA256。');
    }

    return json({
      success: true,
      token,
      role,
      securityWarnings: securityWarnings.length > 0 ? securityWarnings : undefined,
    }, 200);

  } catch (e) {
    console.error('[Admin Login] Error:', e);
    return json({ success: false, error: '登录失败' }, 500);
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': 'https://www.zxqconsulting.com',
    },
  });
}