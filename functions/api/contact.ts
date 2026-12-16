import { preflight, rateLimit, isHoneypotHit, verifyTurnstile } from '../_lib/security';
/**
 * 联系表单提交 API
 * POST /api/contact
 *
 * 保存用户通过联系表单提交的信息
 * 1. 转发到本地后台 SQLite 数据库（主要）
 * 2. 备选：Supabase submissions 表（如果有配置）
 */

interface Env {
  ADMIN_KV?: unknown;
  TURNSTILE_SECRET_KEY?: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  BACKEND_URL: string;
  // 修复 Bug A: 显式声明 D1 绑定,确保 /api/contact 数据进入 admin 后台
  DB?: D1Database;
  zxqconsulting_comments?: D1Database;
}

export async function onRequestPost(context: { request: Request; env: Env }) {
  const { request, env } = context;
  const __rl = await rateLimit(env as { ADMIN_KV?: never }, request, 'contact', 5, 600);
  if (__rl) return __rl;
  

  try {
    const body = await request.json() as Record<string, unknown>;
  const _hpCheck = () => isHoneypotHit(body as Record<string, unknown>);
  if (_hpCheck()) return new Response(JSON.stringify({ success: true }), { headers: { 'Content-Type': 'application/json' } });
  if (!(await verifyTurnstile(env as never, request, body as Record<string, unknown>))) return new Response(JSON.stringify({ success: false, error: 'Verification failed' }), { status: 403, headers: { 'Content-Type': 'application/json' } });

    const {
      website_id,
      visitor_id,
      name,
      email,
      phone,
      company,
      projectStage,
      targetMarkets,
      timeline,
      challenge,
      budget,
      hasValidation,
      message,
      source_page,
    } = body;

    // 获取客户端信息（Cloudflare Edge）
    const cf = (request as any).cf || {};
    const ipAddress = cf.clientIp || '';
    const country = cf.country || '';
    const city = cf.city || '';

    const formData = {
      website_id: website_id || 'zxqconsulting',
      visitor_id: visitor_id || null,
      name: name || null,
      email: email || null,
      phone: phone || null,
      company: company || null,
      project_stage: projectStage || null,
      target_markets: targetMarkets || null,
      timeline: timeline || null,
      challenge: challenge || null,
      budget: budget || null,
      has_validation: hasValidation || null,
      message: message || null,
      source_page: source_page || '/',
      ip_address: ipAddress,
      country: country,
      city: city,
      status: 'pending',
    };

    // ================================================================
    // 修复 Bug A: 先写入 admin 自己的 D1,确保 /api/admin/submissions 可见
    //   必须在外部转发之前调用,这样即使外部故障,admin 仍能看到线索
    //   失败不回滚外部转发(主链路是 Supabase/外部 backend,本地是镜像)
    // ================================================================
    await persistToD1(env, formData, ipAddress);

    // ================================================================
    // 方案1: 转发到本地后台 SQLite 数据库（主要）
    // ================================================================
    const backendUrl = env.BACKEND_URL || 'https://websites-admin.zxqconsulting.com';

    try {
      const trackingPayload = {
        event_type: 'form_submit',
        tenant_slug: website_id || 'zxqconsulting',
        visitor_id: visitor_id || null,
        event_data: {
          form_name: 'expert_review_form',
          fields: formData,
          submit_result: 'success',
        },
      };

      // 使用 sendBeacon 风格的异步请求（fire-and-forget for non-critical）
      // 但我们需要等待确认，所以用 fetch
      const forwardRes = await fetch(backendUrl + '/api/tracking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(trackingPayload),
      });

      if (forwardRes.ok) {
        console.log('[Contact] Successfully forwarded to local backend');
      } else {
        console.error('[Contact] Backend forward failed:', forwardRes.status, await forwardRes.text());
      }
    } catch (forwardErr) {
      console.error('[Contact] Failed to forward to backend:', forwardErr);
    }

    // ================================================================
    // 方案2: Supabase submissions 表（如果有配置）
    // ================================================================
    if (env.SUPABASE_URL && env.SUPABASE_ANON_KEY) {
      const supabaseData = {
        website_id: website_id || 'zxqconsulting',
        visitor_id: visitor_id || null,
        name: name || null,
        email: email || null,
        phone: phone || null,
        company: company || null,
        message: [
          `项目阶段: ${projectStage || '-'}`,
          `目标市场: ${targetMarkets || '-'}`,
          `时间线: ${timeline || '-'}`,
          `核心挑战: ${challenge || '-'}`,
          `预算范围: ${budget || '-'}`,
          `已有认证: ${hasValidation || '-'}`,
          `留言: ${message || '-'}`,
        ].join('\n'),
        source_page: source_page || '/',
        ip_address: ipAddress,
        country: country,
        status: 'new',
        created_at: new Date().toISOString(),
      };

      try {
        const supabaseRes = await fetch(env.SUPABASE_URL + '/rest/v1/submissions', {
          method: 'POST',
          headers: {
            'apikey': env.SUPABASE_ANON_KEY,
            'Authorization': `Bearer ${env.SUPABASE_ANON_KEY}`,
            'Content-Type': 'application/json',
            'Prefer': 'return=minimal',
          },
          body: JSON.stringify(supabaseData),
        });

        if (!supabaseRes.ok) {
          console.error('[Contact] Supabase save failed:', supabaseRes.status, await supabaseRes.text());
        } else {
          console.log('[Contact] Supabase save success');
        }
      } catch (supabaseErr) {
        console.error('[Contact] Supabase error:', supabaseErr);
      }
    }

    return new Response(JSON.stringify({
      success: true,
      message: '表单提交成功',
      forwarded_to: 'local_backend',
    }), {
      headers: { 'Content-Type': 'application/json' },
    });

  } catch (error) {
    console.error('[Contact] Form submission error:', error);
    return new Response(JSON.stringify({
      success: false,
      error: (error as Error).message,
    }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

/**
 * 修复 Bug A: 同步写入 admin 自己的 D1,确保 /api/admin/submissions 可见
 *
 * 表结构: submissions(website_id, visitor_id, name, email, phone, company,
 *   product_stage, target_markets, timeline, challenge, budget, has_validation,
 *   message, source_page, country, city, status, ip_address, created_at)
 *
 * - 失败不回滚外部转发(主链路是 Supabase,本地是镜像)
 * - 写入失败只 console.warn,不阻塞响应(用户不该看到 D1 故障)
 */
async function persistToD1(env: Env, formData: Record<string, unknown>, ipAddress: string): Promise<void> {
  const db = (env.DB as D1Database | undefined) || (env.zxqconsulting_comments as D1Database | undefined);
  if (!db) {
    console.warn('[Contact] No D1 binding configured, skipping local persist');
    return;
  }
  try {
    // 确保 submissions 表存在
    // 实际 D1 schema(由 admin submissions.ts 的 SELECT 列决定):
    //   id, website_id, visitor_id, name, email, phone, company,
    //   product_stage, target_markets, timeline, challenge, budget, has_validation,
    //   message, source_page, country, status, notes, assigned_to, created_at
    // 注意: 没有 ip_address,没有 city
    try {
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS submissions (
            id TEXT PRIMARY KEY,
            website_id TEXT,
            visitor_id TEXT,
            name TEXT,
            email TEXT,
            phone TEXT,
            company TEXT,
            product_stage TEXT,
            target_markets TEXT,
            timeline TEXT,
            challenge TEXT,
            budget TEXT,
            has_validation TEXT,
            message TEXT,
            source_page TEXT,
            country TEXT,
            status TEXT DEFAULT 'new',
            notes TEXT,
            assigned_to TEXT,
            created_at TEXT
          )`,
        )
        .run();
    } catch (schemaErr) {
      console.log('[Contact] submissions table check (non-fatal):', (schemaErr as Error).message);
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const targetMarkets = Array.isArray(formData.target_markets)
      ? JSON.stringify(formData.target_markets)
      : (formData.target_markets as string | null) || null;

    const safe = (v: unknown) => (v === undefined || v === '' ? null : v);

    await db
      .prepare(
        `INSERT INTO submissions (
          id, website_id, visitor_id, name, email, phone, company,
          product_stage, target_markets, timeline, challenge, budget, has_validation,
          message, source_page, country, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        safe(formData.website_id) ?? 'zxqconsulting',
        safe(formData.visitor_id),
        safe(formData.name),
        safe(formData.email),
        safe(formData.phone),
        safe(formData.company),
        safe(formData.project_stage),
        targetMarkets,
        safe(formData.timeline),
        safe(formData.challenge),
        safe(formData.budget),
        safe(formData.has_validation),
        safe(formData.message),
        safe(formData.source_page) ?? '/',
        safe(formData.country),
        'new',
        now,
      )
      .run();

    console.log('[Contact] Persisted to D1 submissions:', id);
  } catch (err) {
    // D1 镜像失败不能影响外部转发结果
    console.error('[Contact] D1 persist failed (non-fatal):', (err as Error).message);
  }
}

// 处理 OPTIONS 预检请求
export async function onRequestOptions(context: { request: Request }) { return preflight(context.request); }
