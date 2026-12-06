// Notion の画像（cover / gallery / 本文中）をビルド時に取り込んで自前アセットにする。
//   - Notion ホストのファイル URL は約1時間で失効する一時 URL。静的サイトに書き出してはいけないので必ず実体を落とす
//   - 寸法の取得・WebP 変換（最大幅 1800 / q82。microCMS の ?fm=webp&q=82&w=1800 と同じ条件）は sharp で行う
//   - sharp を読み込むのはこのファイルの sharpProcessor だけ（Notion の本番経路でしか呼ばれない）。
//     microCMS / ローカル / 各モック経路は sharp なしで動く
// 取り込んだ画像はメモリに持ち、公開ガードを通ったあとで build.mjs が write() で書き出す（ガード前には何も出力しない）。
import { createHash, createHmac } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

export const ASSET_DIR = 'works/cms'; // public/assets/ からの相対。中身は毎ビルド作り直す（コミットしない）
export const MAX_WIDTH = 1800;
export const WEBP_QUALITY = 82;
const MAX_BYTES = 50 * 1024 * 1024;
const PUBLIC_KEY = 'octo:cms-asset:v1';

// 出力 HTML に残っていてはいけない Notion の一時ファイル URL（署名付き S3 / Notion のファイル配信）
export const NOTION_FILE_URL = /prod-files-secure\.s3[.\w-]*\.amazonaws\.com|secure\.notion-static\.com|file\.notion\.so|[?&](?:amp;)?X-Amz-Signature=/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// URL → 元画像のバイト列。失敗は数回やり直し、それでも駄目なら例外（公開ビルドを止める）。
// エラーに URL は載せない（署名付き URL をログに出さない）
export async function download(url, { fetchImpl = fetch, retries = 3, wait = sleep } = {}) {
  if (!/^https:\/\//i.test(String(url))) throw new Error('[notion] image: https 以外の URL は取り込めません');
  let reason = 'network error';
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt) await wait(500 * 2 ** (attempt - 1));
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(60000) });
      if (!res.ok) {
        reason = `HTTP ${res.status}`;
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) break; // 失効・権限などはやり直しても変わらない
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) { reason = 'empty response'; continue; }
      if (buf.length > MAX_BYTES) { reason = 'file too large'; break; }
      return buf;
    } catch {
      reason = 'network error';
    }
  }
  throw new Error(`[notion] image download failed: ${reason}`);
}

// 本番用: ダウンロード → sharp で向きの補正・縮小・WebP 化。寸法は変換後の実寸
export function sharpProcessor({ fetchImpl = fetch } = {}) {
  let lib;
  return async (url) => {
    if (!lib) {
      try { lib = (await import('sharp')).default; } catch {
        throw new Error('[notion] 画像の変換に sharp が必要です。_site-source で npm ci（初回は npm install）を実行してください。');
      }
    }
    const input = await download(url, { fetchImpl });
    try {
      const { data, info } = await lib(input).rotate().resize({ width: MAX_WIDTH, withoutEnlargement: true }).webp({ quality: WEBP_QUALITY }).toBuffer({ resolveWithObject: true });
      return { data, width: info.width, height: info.height, ext: 'webp' };
    } catch {
      throw new Error('[notion] image convert failed: 画像として読めないファイルです');
    }
  };
}

// モック用（NOTION_MOCK）: ネットワークも sharp も使わない。<dir>/images.json の対応表
//   { "<fixture 内の URL>": { "file": "files/cover.png", "width": 1200, "height": 800 } }
// からファイルと寸法を読み、変換せずにそのまま使う
export function fixtureProcessor(dir) {
  const root = resolve(dir);
  let table;
  return async (url) => {
    table ??= JSON.parse(readFileSync(join(root, 'images.json'), 'utf8'));
    const e = Object.hasOwn(table, url) ? table[url] : null;
    if (!e || typeof e.file !== 'string' || !Number.isInteger(e.width) || !Number.isInteger(e.height)) throw new Error('[notion] mock: images.json に対応する画像がありません');
    const path = resolve(root, e.file);
    if (!path.startsWith(root + sep)) throw new Error('[notion] mock: images.json の file がモックの外を指しています');
    const ext = (/\.([a-z0-9]{2,5})$/i.exec(e.file)?.[1] || 'bin').toLowerCase();
    return { data: readFileSync(path), width: e.width, height: e.height, ext };
  };
}

// 取り込み口。add() は microCMS の画像と同じ形 { url, width, height }（url は assets/ から始まる自前パス）を返す。
// ファイル名は「作品の slug＋変換後の中身のハッシュ」から作る32桁の16進:
//   - 通常の作品: 固定キーの HMAC。中身が変われば名前も変わる（差し替え時に古いキャッシュが残らない）
//   - 鍵付き作品: WORKS_PASSWORD をキーにした HMAC。パスワードを知らなければ URL を作れず、パスワードを変えれば名前も変わる
// slug や連番をファイル名・フォルダ名に入れないので、URL から作品や順番を推測できない
export function createImageStore({ processImage, password = '' }) {
  const files = new Map(); // ファイル名 → Buffer
  const seen = new Map(); // `${slug}\n${locked}\n${url}` → Promise<{url,width,height}>
  const add = ({ url, slug, locked = false }) => {
    const k = `${slug}\n${locked ? 1 : 0}\n${url}`;
    if (!seen.has(k)) {
      seen.set(k, (async () => {
        const { data, width, height, ext } = await processImage(url);
        const digest = createHash('sha256').update(data).digest();
        const key = locked ? `octo:cms-locked:v1:${password}` : PUBLIC_KEY;
        const name = `${createHmac('sha256', key).update(String(slug)).update('\0').update(digest).digest('hex').slice(0, 32)}.${ext}`;
        files.set(name, data);
        return { url: `assets/${ASSET_DIR}/${name}`, width, height };
      })());
    }
    return seen.get(k);
  };
  // publicDir（build.mjs の出力先）の assets/works/cms/ を作り直して書き出す
  const write = (publicDir) => {
    const dir = join(publicDir, 'assets', ...ASSET_DIR.split('/'));
    rmSync(dir, { recursive: true, force: true });
    if (!files.size) return 0;
    mkdirSync(dir, { recursive: true });
    for (const [name, data] of files) writeFileSync(join(dir, name), data);
    return files.size;
  };
  return { add, write, get size() { return files.size; } };
}

// 並列数を抑えて順番どおりの結果を返す（画像ダウンロード用）
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}
