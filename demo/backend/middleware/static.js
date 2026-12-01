'use strict';

/**
 * 手写静态通配路由（替代未安装的 @fastify/static）。
 * 铁律：resolve 后路径必须以 FRONTEND_DIR 为前缀；reply.type(mime).send(buffer)。
 */
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8'
};

/** 扩展名 -> MIME。 */
function mime(ext) {
  return MIME[String(ext || '').toLowerCase()] || 'application/octet-stream';
}

/** URL -> frontend 下的安全绝对路径；不安全或不存在返回 null。 */
function resolveSafe(urlPath) {
  let p = String(urlPath || '/').split('?')[0].split('#')[0];
  try {
    p = decodeURIComponent(p);
  } catch (err) {
    return null;
  }
  if (p === '/' || p === '') p = '/index.html';
  if (!p.startsWith('/')) p = '/' + p;

  const normalized = path.posix.normalize(p);
  // 归一化后仍显式拒绝未向上回溯的穿越段（双保险）
  if (normalized.split('/').some((seg) => seg === '..')) return null;

  const rel = normalized.replace(/^\/+/, '');
  const full = path.resolve(config.FRONTEND_DIR, rel);
  if (full !== config.FRONTEND_DIR && !full.startsWith(config.FRONTEND_DIR + path.sep)) return null;

  if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
  // 无扩展名时尝试补 .html（便于 /index、/admin-login 等短路径）
  if (!path.extname(full)) {
    const html = full + '.html';
    if (fs.existsSync(html) && fs.statSync(html).isFile()) return html;
  }
  return null;
}

/** 注册静态路由：先精确 '/' 再通配 '/*'（find-my-way 优先级保证 /api/* 不被吞）。 */
function register(app) {
  const handler = async (req, reply) => {
    const full = resolveSafe(req.url);
    if (!full) {
      return reply.code(404).type('text/plain; charset=utf-8').send('404 Not Found');
    }
    reply.header('Cache-Control', 'no-cache');
    return reply.type(mime(path.extname(full))).send(fs.readFileSync(full));
  };
  app.get('/', handler);
  app.get('/*', handler);
}

module.exports = { register, resolveSafe, mime };
