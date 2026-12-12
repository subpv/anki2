import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MEDIA_DIR } from './db.ts';
import { APP_URL, DEV_BYPASS, isLoggedIn, registerAuth } from './auth.ts';
import { registerRoutes } from './routes.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIR = [path.join(here, 'client'), path.join(here, '../dist/client')].find((p) => fs.existsSync(p));

// Trust only the reverse proxy directly in front of Card (e.g. cloudflared). Trusting every hop
// would let clients pick their own address via X-Forwarded-For and skip the rate limits.
const TRUST_PROXY = Number(process.env.TRUST_PROXY ?? 1);
const hops = Number.isFinite(TRUST_PROXY) && TRUST_PROXY >= 0 ? TRUST_PROXY : 1;
const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'info' }, trustProxy: (_addr: string, hop: number) => hop < hops });

await app.register(cookie);
await app.register(multipart, { limits: { fileSize: 200 * 1024 * 1024, files: 1 } });

/** Feedback form shown in a panel (like write.maidev.dk). Empty turns the button off. */
export const FEEDBACK_URL = (process.env.FEEDBACK_URL ?? 'https://feedback.maidev.dk/').trim();
const feedbackOrigin = (() => { try { return FEEDBACK_URL ? new URL(FEEDBACK_URL).origin : ''; } catch { return ''; } })();

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // KaTeX output uses inline style attributes
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  `frame-src ${feedbackOrigin || "'none'"}`, // the feedback form
  "frame-ancestors 'none'",
].join('; ');

app.addHook('onSend', async (_req, reply) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'same-origin');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Content-Security-Policy', CSP);
  reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (APP_URL.startsWith('https://')) reply.header('Strict-Transport-Security', 'max-age=31536000');
});

registerAuth(app);
registerRoutes(app, feedbackOrigin ? FEEDBACK_URL : '');

// The Android app (a Trusted Web Activity) shows this site without a browser bar only if the site names the
// app's signing key here. The release workflow puts the key's fingerprint into the image; ANDROID_CERT_SHA256
// may list several fingerprints, separated by commas. Without one, no app is linked.
const ANDROID_PACKAGE = process.env.ANDROID_PACKAGE || 'dk.maidev.card';
const ANDROID_CERTS = (process.env.ANDROID_CERT_SHA256 ?? '')
  .split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
app.get('/.well-known/assetlinks.json', async (_req, reply) => (ANDROID_CERTS.length === 0
  ? reply.code(404).send([])
  : reply.header('Cache-Control', 'public, max-age=3600').send([{
  relation: ['delegate_permission/common.handle_all_urls'],
  target: { namespace: 'android_app', package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: ANDROID_CERTS },
}])));

await app.register(fastifyStatic, { root: MEDIA_DIR, prefix: '/media/', decorateReply: false, maxAge: '30d', immutable: true });

if (CLIENT_DIR) {
  await app.register(fastifyStatic, { root: CLIENT_DIR, index: false, wildcard: false });
  const index = fs.readFileSync(path.join(CLIENT_DIR, 'index.html'), 'utf8');
  // Every other path is the single-page app. Without a session, show the login page.
  app.setNotFoundHandler((req, reply) => {
    if (req.method !== 'GET' || req.url.startsWith('/api/') || req.url.startsWith('/media/') || req.url.startsWith('/assets/')) {
      return reply.code(404).send({ error: 'Not found' });
    }
    const isLogin = req.url === '/login' || req.url.startsWith('/login?');
    const loggedIn = isLoggedIn(req);
    if (!loggedIn && !isLogin) return reply.redirect('/login');
    if (loggedIn && isLogin) return reply.redirect('/');
    return reply.type('text/html').header('Cache-Control', 'no-cache').send(index);
  });
}

if (DEV_BYPASS) app.log.warn('AUTH_DEV_BYPASS is on: everyone is logged in as a local dev user.');

await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT) || 8080 });
