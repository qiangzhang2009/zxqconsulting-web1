#!/usr/bin/env node
/**
 * 创建/更新管理员账号 → 写入 Cloudflare KV (key: admin:<email>)
 *
 * 用法:
 *   ADMIN_EMAIL=yxf@qq.com ADMIN_PASSWORD='yxf-2026' ADMIN_ROLE=admin \
 *     node scripts/create-admin-account.mjs
 *
 * 可选环境变量:
 *   ADMIN_ROLE           super_admin | admin | editor | viewer  (默认 admin)
 *   ADMIN_2FA_SECRET     TOTP 密钥(设置后登录需动态口令)
 *   ADMIN_IP_WHITELIST   逗号分隔的 IP 白名单(支持 CIDR / 通配符)
 *
 * 密码只存 PBKDF2-SHA256 哈希,明文不落盘。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ITERATIONS = 100_000;
const SALT_BYTES = 16;
const KEY_BITS = 256;
const KV_NAMESPACE_ID = '63713f347e6e4cb6be5439580aa937ba';

function bytesToHex(bytes) {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const enc = new TextEncoder();
  const km = await crypto.subtle.importKey(
    'raw', enc.encode(password),
    { name: 'PBKDF2' }, false, ['deriveBits']
  );
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    km, KEY_BITS
  );
  return `pbkdf2$${ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derived))}`;
}

function loadToken() {
  // 从 .env.local 读 CLOUDFLARE_API_TOKEN
  const envFile = path.resolve(process.cwd(), '.env.local');
  try {
    const content = readFileSync(envFile, 'utf8');
    const m = content.match(/^CLOUDFLARE_API_TOKEN=(.+)$/m);
    if (m) return m[1].trim();
  } catch { /* 文件不存在时退回环境变量 */ }
  return process.env.CLOUDFLARE_API_TOKEN || '';
}

const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const password = process.env.ADMIN_PASSWORD || '';
const role = process.env.ADMIN_ROLE || 'admin';
const twoFactorSecret = process.env.ADMIN_2FA_SECRET || '';
const ipWhitelist = (process.env.ADMIN_IP_WHITELIST || '')
  .split(',').map(s => s.trim()).filter(Boolean);

if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error('✗ 需要合法的 ADMIN_EMAIL');
  process.exit(1);
}
if (!password) {
  console.error('✗ 需要 ADMIN_PASSWORD');
  process.exit(1);
}
if (password.length < 8) {
  console.error('✗ 密码至少 8 位');
  process.exit(1);
}
if (!['super_admin', 'admin', 'editor', 'viewer'].includes(role)) {
  console.error('✗ ADMIN_ROLE 必须是 super_admin | admin | editor | viewer');
  process.exit(1);
}

const token = loadToken();
if (!token) {
  console.error('✗ 未找到 CLOUDFLARE_API_TOKEN');
  process.exit(1);
}

const passwordHash = await hashPassword(password);

const record = {
  email,
  passwordHash,
  role,
  createdAt: Date.now(),
  updatedAt: Date.now(),
};
if (twoFactorSecret) {
  record.twoFactorEnabled = true;
  record.twoFactorSecret = twoFactorSecret;
}
if (ipWhitelist.length > 0) {
  record.ipWhitelist = ipWhitelist;
}

const key = `admin:${email}`;
const value = JSON.stringify(record, null, 2);

console.log(`写入 KV: ${key}`);
console.log(`  role       : ${role}`);
console.log(`  2FA        : ${twoFactorSecret ? '已启用' : '未启用'}`);
console.log(`  IP 白名单  : ${ipWhitelist.length ? ipWhitelist.join(', ') : '无(不限制)'}`);

// wrangler kv key put <key> <value> --namespace-id <id> --remote
// 注意: value 必须是位置参数(没有 --content); --remote 必须显式指定,
// 否则 wrangler 默认写本地 .wrangler 目录。
try {
  execFileSync('wrangler', [
    'kv', 'key', 'put', key, value,
    '--namespace-id', KV_NAMESPACE_ID,
    '--remote',
  ], {
    stdio: 'inherit',
    env: { ...process.env, CLOUDFLARE_API_TOKEN: token },
  });
} catch {
  console.error('');
  console.error('✗ wrangler 写入失败。');
  console.error('  最常见原因: CLOUDFLARE_API_TOKEN 缺少 KV 读写权限。');
  console.error('  所需权限: Account > Workers KV Storage > Edit');
  console.error('  或 Account > Workers Scripts > Edit(包含 KV 绑定)');
  console.error('');
  console.error('  临时替代方案: 用带 ADMIN_SETUP_TOKEN 的 /api/admin/bootstrap 接口');
  console.error('  (见 git 历史中的 functions/api/admin/bootstrap.ts)');
  process.exit(1);
}

console.log(`✓ 完成: ${email} (${role})`);
console.log(`  验证: curl -X POST https://<域名>/api/admin/login \\`);
console.log(`        -H 'Content-Type: application/json' \\`);
console.log(`        -d '{"email":"${email}","password":"<密码>"}'`);
