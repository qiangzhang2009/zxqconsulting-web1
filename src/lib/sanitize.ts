/** Minimal allowlist HTML sanitizer for trusted i18n strings (keeps formatting tags, strips scripts/handlers). */
const ALLOWED = new Set(['B','STRONG','EM','I','SPAN','BR','SMALL','SUB','SUP']);
export function sanitizeHtml(html: string): string {
  if (!html) return '';
  return html.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)[^>]*>/g, (m, tag: string) => {
    const upper = tag.toUpperCase();
    if (!ALLOWED.has(upper)) return '';
    if (upper === 'BR') return '<br>';
    return m.startsWith('</') ? `</${upper.toLowerCase()}>` : `<${upper.toLowerCase()}>`;
  }).replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
}
export function richHtml(html: string): { __html: string } { return { __html: sanitizeHtml(html) }; }
