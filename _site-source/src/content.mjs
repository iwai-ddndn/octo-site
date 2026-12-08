// コンテンツの読み込み口。ビルド時に1回だけ呼ばれる。
//   - 環境変数 MICROCMS_SERVICE_DOMAIN / MICROCMS_API_KEY があれば microCMS から取得
//   - MICROCMS_MOCK=<dir> なら microCMS 形式のJSON（works.json / site.json）を読む（ローカル検証用）
//   - NOTION_TOKEN / NOTION_DATABASE_ID があれば Notion DB から取得、NOTION_MOCK=<dir> なら保存したレスポンスを読む
//     （src/notion.mjs が microCMS 形式のレコードに組み立て、下の normalizeCms にそのまま渡す）
//   - どれも無ければ src/data.mjs のローカルデータ
// どの経路でも同じ形（下の normalizeWork の戻り値）に揃えるので、テンプレート側は出どころを意識しない。
import { readFileSync, existsSync } from 'node:fs';
import * as local from './data.mjs';
import { richText } from './rich-text.mjs';

const DIMS = JSON.parse(readFileSync(new URL('./dims.json', import.meta.url)));
const CATEGORY_KEYS = Object.keys(local.categories);

// 画像参照を { src, w, h, remote } に揃える。src はローカルなら assets/ からの相対パス
function localImage(file, dir = 'works') {
  if (!file) return null;
  const path = `${dir}/${file}`;
  const d = DIMS[path] || [];
  return { src: path, w: d[0], h: d[1], remote: false };
}
function cmsImage(img) {
  if (!img?.url) return null;
  // microCMS の画像は imgix 互換の変換パラメータが使える。WebGLで使うため CORS 付きで読む
  const remote = /^https?:/.test(img.url);
  if (!remote) return { src: img.url.replace(/^\/?assets\//, ''), w: img.width, h: img.height, remote: false };
  return { src: `${img.url}?fm=webp&q=82&w=1800`, w: img.width, h: img.height, remote: true };
}

const first = (v) => (Array.isArray(v) ? v[0] : v);
// Notion 本文を見出し1で区切ったもの（任意。notion.mjs が bodySections として渡す。他の経路には無い）。
// 各部分を body と同じサニタイズに通す。null なら「セクション化されていない」＝詳細は body（.work-rich）か sections で出す
function richSections(s) {
  if (!s || typeof s !== 'object' || !Array.isArray(s.sections)) return null;
  const sections = s.sections.map((x) => ({ h: plain(x?.heading), html: richText(x?.html) })).filter((x) => x.h);
  return sections.length ? { intro: richText(s.intro), sections } : null;
}
// Optional plain-text fields may be absent or contain only whitespace.
const plain = (v) => typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : '';

function normalizeLocal(w) {
  return {
    ...w,
    cover: localImage(w.cover),
    gallery: (w.gallery || []).map((g) => localImage(g)).filter(Boolean),
    featured: w.featured !== false,
    locked: w.locked === true,
    body: richText(w.body),
    bodySections: null,
    lead: w.lead || '',
    sections: w.sections || [],
  };
}

// microCMS works の確定スキーマ（9項目）: title / category / slug / cover / gallery / body / featured / order / locked。
// subtitle / client / year / url / role は CMS から削除したため読まない。
// ⚠ lead / sections は CMS 上は実質未使用（全コンテンツで値なし）。UniEnter のベタ書き詳細（unienter-detail.mjs）が
//   同じ形で現役利用しているため、今回は正規化とテンプレートに残している。
function normalizeCms(c) {
  const category = first(c.category);
  if (!CATEGORY_KEYS.includes(category)) console.warn(`[cms] unknown category "${category}" in ${c.id}`);
  return {
    slug: c.slug || c.id,
    sample: !!c.sample,
    featured: c.featured !== false,
    title: c.title,
    category,
    cover: cmsImage(c.cover),
    gallery: (c.gallery || []).map(cmsImage).filter(Boolean),
    lead: plain(c.lead),
    sections: (c.sections || []).filter(Boolean).map((s) => ({ h: plain(s.heading ?? s.h), p: plain(s.body ?? s.p) })).filter((s) => s.h || s.p),
    // リッチエディタ（任意）。サニタイズ済みHTMLで、詳細では sections より優先して表示する
    body: richText(c.body),
    // Notion 本文のセクション化（任意）。あれば詳細では body より優先し、.work-sec で表示する
    bodySections: richSections(c.bodySections),
    // 鍵付き作品（任意）。TOPに並び、パスワード付きの専用ページを持つ。Works一覧・Next project には出さない
    locked: c.locked === true,
  };
}

async function fetchCms(endpoint, { list = true } = {}) {
  const domain = process.env.MICROCMS_SERVICE_DOMAIN;
  const key = process.env.MICROCMS_API_KEY;
  const get = async (q) => {
    const res = await fetch(`https://${domain}.microcms.io/api/v1/${endpoint}${q}`, { headers: { 'X-MICROCMS-API-KEY': key }, redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (res.status === 404 && endpoint === 'site') return null;
    if (!res.ok) throw Object.assign(new Error(`[cms] ${endpoint}: HTTP ${res.status}`), { status: res.status });
    const body = await res.json();
    console.log(`[cms] ${endpoint}: HTTP ${res.status}${list ? `; published total=${body.totalCount}` : ''}`);
    return body;
  };
  if (!list) return get('');
  const all = [];
  // 並び順は数値フィールド order（昇順）。order 未定義のAPI（HTTP 400）なら公開日順にフォールバック
  let orders = 'order';
  try { await get(`?limit=1&orders=${orders}`); } catch (error) {
    if (error.status !== 400) throw error;
    orders = '-publishedAt';
  }
  for (let offset = 0; ; offset += 100) {
    const r = await get(`?limit=100&offset=${offset}&orders=${orders}`);
    if (!Array.isArray(r.contents) || !Number.isInteger(r.totalCount) || r.totalCount < 0) throw new Error('[cms] invalid works response');
    if (!r.contents.length && all.length < r.totalCount) throw new Error('[cms] incomplete works pagination');
    all.push(...r.contents);
    if (all.length >= r.totalCount) return all;
  }
}

export async function loadContent() {
  const mock = process.env.MICROCMS_MOCK;
  const domain = process.env.MICROCMS_SERVICE_DOMAIN;
  const key = process.env.MICROCMS_API_KEY;
  if (!mock && !!domain !== !!key) throw new Error('[cms] both MICROCMS_SERVICE_DOMAIN and MICROCMS_API_KEY are required');
  const live = domain && key;
  // Notion 経路: NOTION_MOCK=<dir>（保存したレスポンス）か、NOTION_TOKEN ＋ NOTION_DATABASE_ID（または NOTION_DATA_SOURCE_ID）。
  // どれも無ければ従来の経路のまま。microCMS と同時に設定されていたら、どちらが本番か曖昧なので止める
  const n = process.env;
  const notionMock = n.NOTION_MOCK;
  const notionId = n.NOTION_DATABASE_ID || n.NOTION_DATA_SOURCE_ID;
  if (!notionMock && !!n.NOTION_TOKEN !== !!notionId) throw new Error('[notion] both NOTION_TOKEN and NOTION_DATABASE_ID (or NOTION_DATA_SOURCE_ID) are required');
  const notion = notionMock || (n.NOTION_TOKEN && notionId);
  if (notion && (mock || domain || key)) throw new Error('[content] microCMS と Notion の設定が両方あります。どちらか一方だけにしてください');
  let works, siteObj = null, source = 'local', assets = null;

  if (notion) {
    // Notion のコード（と、その先の sharp）はこの経路でだけ読み込む
    const { loadNotionWorks } = await import('./notion.mjs');
    const loaded = await loadNotionWorks(process.env);
    works = loaded.records.map(normalizeCms);
    assets = loaded.assets;
    source = loaded.source;
  } else if (mock) {
    const read = (f) => (existsSync(`${mock}/${f}`) ? JSON.parse(readFileSync(`${mock}/${f}`, 'utf8')) : null);
    works = read('works.json')?.contents.map(normalizeCms);
    siteObj = read('site.json');
    source = `mock(${mock})`;
  } else if (live) {
    works = (await fetchCms('works'))?.map(normalizeCms);
    // works-only keys must never request the optional site API.
    if (process.env.MICROCMS_INCLUDE_SITE === 'true') siteObj = await fetchCms('site', { list: false });
    source = `microCMS(${process.env.MICROCMS_SERVICE_DOMAIN})`;
  }
  if (!works) works = local.works.map(normalizeLocal);

  // CMSの site（オブジェクト形式・任意）に入っている項目だけコピーを上書きする
  const copy = { ...local.copy };
  if (siteObj) for (const k of Object.keys(copy)) if (siteObj[k] != null && siteObj[k] !== '') copy[k] = siteObj[k];

  const bad = works.filter((w) => !w.slug || !w.title || !CATEGORY_KEYS.includes(w.category));
  if (bad.length) throw new Error(`[content] slug/title/category が不正な作品があります: ${bad.map((w) => w.slug || w.title).join(', ')}`);

  // 鍵付き作品の閲覧パスワードはソースに置かず、ビルド時の環境変数 WORKS_PASSWORD から読む（本番は GitHub Secrets）。
  // 未設定時はローカルプレビュー用の仮の値。公開ビルドでは assertPublishable が未設定を止める。
  const WORKS_PASSWORD = process.env.WORKS_PASSWORD || 'local-preview';
  // assets: Notion 経路だけが持つ（取り込んだ画像の書き出しと、一時 URL の残留検査）。他の経路では null
  return { ...local, works, copy, source, WORKS_PASSWORD, assets };
}

// Connectivity and editorial readiness are separate: zero published works is a valid API result.
export function assertPublishable(content) {
  if (!content.works.length) throw new Error('[publish] No published works; keep the current live site unchanged.');
  if (content.works.some((w) => w.sample)) throw new Error('[publish] Sample works present; publication blocked.');
  // 鍵付き作品をローカル用の仮パスワードでエンコードしたまま公開しない
  if (content.works.some((w) => w.locked && w.featured) && !process.env.WORKS_PASSWORD) throw new Error('[publish] WORKS_PASSWORD is required for locked works.');
  const required = (process.env.CMS_REQUIRED_IDS || '').split(',').filter(Boolean);
  if (required.some(id => !content.works.some(w => w.slug === id))) throw new Error('[publish] Required published works are missing.');
  if (content.works.some(w => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(w.slug))) throw new Error('[publish] Invalid work URL.');
  if (new Set(content.works.map(w => w.slug)).size !== content.works.length) throw new Error('[publish] Duplicate work URLs.');
}
