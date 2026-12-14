// 在自己的服务器上跑分享接口：复用 functions/ 里与 Cloudflare 同一份处理函数，礼物存在本地磁盘
// 静态文件由 nginx 直接发，这里只管 /api/share，见 server/nginx.conf
import { createServer } from 'node:http';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { onRequestPost } from '../functions/api/share.js';
import { onRequestGet } from '../functions/api/share/[id].js';
import { json } from '../lib/gift.js';

const DATA = process.env.DATA_DIR ?? 'data';
const PORT = Number(process.env.PORT ?? 8787);
const PUBLIC = resolve(import.meta.dirname, '../public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.lzma': 'application/octet-stream',
};

/** 与 R2 绑定同样的 put / get，键就是相对 DATA 的路径；先写临时文件再改名，读的人不会读到半份 */
const env = {
  GIFTS: {
    async put(key, text) {
      const file = join(DATA, key);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(`${file}.tmp`, text);
      await rename(`${file}.tmp`, file);
    },
    async get(key) {
      try {
        return { body: await readFile(join(DATA, key)) };
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
  },
};

async function route(req) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/share') {
    if (req.method !== 'POST') return json({ error: 'method-not-allowed' }, 405);
    const headers = Object.entries(req.headers).filter(([, value]) => typeof value === 'string');
    const request = new Request(url, { method: 'POST', headers, body: Readable.toWeb(req), duplex: 'half' });
    return onRequestPost({ request, env });
  }
  const match = url.pathname.match(/^\/api\/share\/([^/]+)$/);
  if (match) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json({ error: 'method-not-allowed' }, 405);
    return onRequestGet({ params: { id: match[1] }, env });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return json({ error: 'method-not-allowed' }, 405);
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return json({ error: 'bad-request' }, 400);
  }
  const file = resolve(PUBLIC, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (file !== PUBLIC && !file.startsWith(PUBLIC + sep)) return json({ error: 'not-found' }, 404);
  try {
    const bytes = await readFile(file);
    const immutable = pathname.startsWith('/assets/');
    return new Response(bytes, {
      headers: {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      },
    });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') return json({ error: 'not-found' }, 404);
    throw error;
  }
}

const server = createServer(async (req, res) => {
  let response;
  try {
    response = await route(req);
  } catch (error) {
    console.error(error);
    response = json({ error: 'server-error' }, 500);
  }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(req.method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()));
});

server.listen(PORT, () => console.log(`分享接口：http://localhost:${PORT}/api/share，礼物存在 ${DATA}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
