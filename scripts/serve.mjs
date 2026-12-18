#!/usr/bin/env node
/**
 * 零外部依赖本地静态预览服务（Node 18+ 原生模块）。
 * 用法：
 *   node scripts/serve.mjs
 *   PORT=5173 node scripts/serve.mjs
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const HOST = process.env.HOST || '127.0.0.1';
const BASE_PORT = Number(process.env.PORT || 4173);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function createServer() {
  return http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    let pathname = '/';
    try {
      pathname = decodeURIComponent((req.url || '/').split('?')[0]);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const fullPath = path.resolve(ROOT_DIR, relPath);

    // 防止目录穿越，同时隐藏点文件（.git 等）
    if (
      (fullPath !== ROOT_DIR && !fullPath.startsWith(ROOT_DIR + path.sep)) ||
      relPath.split('/').some((seg) => seg.startsWith('.'))
    ) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(fullPath);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500).end('Read Error');
      else res.destroy();
    });
    stream.pipe(res);
  });
}

function listenWithFallback(port, retriesLeft = 15) {
  const server = createServer();
  server.once('error', (err) => {
    if (err && err.code === 'EADDRINUSE' && retriesLeft > 0) {
      listenWithFallback(port + 1, retriesLeft - 1);
      return;
    }
    console.error('本地服务启动失败:', err);
    process.exit(1);
  });

  server.listen(port, HOST, () => {
    const baseUrl = `http://${HOST}:${port}`;
    console.log('');
    console.log('MobileWork 项目协同 · 一期方案三件套本地预览已启动');
    console.log(`  一期交互原型： ${baseUrl}/index.html`);
    console.log(`  功能全景导图： ${baseUrl}/mindmap.html`);
    console.log(`  与现网对照页： ${baseUrl}/diff.html`);
    console.log('');
    console.log('按 Ctrl+C 停止服务。');
  });
}

listenWithFallback(BASE_PORT);
