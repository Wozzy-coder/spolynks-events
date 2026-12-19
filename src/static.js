// ロゴ・アイコン（public/）を Worker から配る。
// 静的アセットのアップロードを使わずに、wrangler deploy だけで公開できるようにするため。
import faviconSvg from '../public/favicon.svg';
import logoOnNavySvg from '../public/logo-on-navy.svg';
import appleTouchIconPng from '../public/apple-touch-icon.png';
import logoOnNavyPng from '../public/logo-on-navy.png'; // メール用（メールでは SVG が表示されないため）
import { ADMIN_FORM_JS } from './admin-form-script.js';

const FILES = {
  '/favicon.svg': { body: faviconSvg, type: 'image/svg+xml' },
  '/logo-on-navy.svg': { body: logoOnNavySvg, type: 'image/svg+xml' },
  '/apple-touch-icon.png': { body: appleTouchIconPng, type: 'image/png' },
  '/logo-on-navy.png': { body: logoOnNavyPng, type: 'image/png' },
  '/admin-form.js': { body: ADMIN_FORM_JS, type: 'text/javascript; charset=utf-8' },
};

export function serveStatic(path, method) {
  const f = FILES[path];
  if (!f || (method !== 'GET' && method !== 'HEAD')) return null;
  return new Response(method === 'HEAD' ? null : f.body, {
    headers: {
      'Content-Type': f.type,
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
