// Notion DB「webサイト: works」→ microCMS 形式のレコード。content.mjs の normalizeCms にそのまま渡す。
//   ① 取得（データソースのスキーマ・公開行のクエリ・本文ブロックの再帰取得）
//   ② 画像の取り込み（notion-images.mjs）
//   ③ レコードの組み立て { id, slug, title, category:[key], cover, gallery, body, featured, locked, sample:false }
// テンプレート・公開ガード（assertPublishable）・normalizeCms は Notion を知らない。
// ①は source（live / mock）に閉じ込めてあり、API の形が変わったときに直すのはここだけ。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderBlocks, renderSections, plainOf, NO_DESCEND } from './notion-blocks.mjs';
import { createImageStore, sharpProcessor, fixtureProcessor, mapLimit, NOTION_FILE_URL } from './notion-images.mjs';

export const NOTION_VERSION = '2026-03-11';
export const STATUS_PUBLISHED = '公開';
export const DEFAULT_TOP_LIMIT = 12; // TOP の Selected Works に並べる上限。env WORKS_TOP_LIMIT で変更（0 = 上限なし）

// DB のプロパティ名と型。名前を変えたらここも変える（ビルド冒頭のスキーマ検査が、違っている項目を名指しして止める）
export const PROPS = {
  title: { name: 'title', types: ['title'] },
  category: { name: 'category', types: ['multi_select', 'select'] },
  cover: { name: 'cover-img', types: ['files'] },
  // 実DBのギャラリーは cover-img(2)（cover-img＝PC画像、cover-img(2)＝SP画像）。gallery-1 / gallery-2 は実DBには無く、作られていれば後ろに続ける
  gallery0: { name: 'cover-img(2)', types: ['files'], optional: true },
  gallery1: { name: 'gallery-1', types: ['files'], optional: true },
  gallery2: { name: 'gallery-2', types: ['files'], optional: true },
  // 実DBでは select（値: 公開 / 未公開）。status 型ではない
  status: { name: '公開状態', types: ['select'] },
  locked: { name: 'locked', types: ['checkbox'] },
  slug: { name: 'slug', types: ['rich_text'] },
  order: { name: 'order', types: ['number'] },
};
// gallery の並び。空のプロパティは詰める（先頭＝gallery[0] が TOP のスマホ画面）
export const GALLERY_PROPS = [PROPS.gallery0, PROPS.gallery1, PROPS.gallery2];

// category のタグ名 → サイト内部のキー（data.mjs の categories）。大文字小文字・前後の空白は無視する
// 実DB「webサイト: works」のラベルは Web design / AI creative / UI/UX design / Graphic design の4つ
export const CATEGORY_LABELS = {
  'web design': 'web',
  'ai creative': 'ai',
  'ui/ux design': 'uiux',
  'graphic design': 'graphic',
  // 旧想定ラベル・内部キー（エイリアス）
  web: 'web', ai: 'ai', 'ui/ux': 'uiux', uiux: 'uiux', graphic: 'graphic',
};
export const categoryKey = (label) => {
  const k = String(label ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return Object.hasOwn(CATEGORY_LABELS, k) ? CATEGORY_LABELS[k] : null;
};

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- ① 取得: API クライアント ----------
// 全リクエストを1本の直列キューに通し、開始間隔を minIntervalMs 以上あける（350ms ≒ 2.9 回/秒。上限は平均3回/秒）。
// 429 と 5xx は Retry-After（秒）があればそれに従い、無ければ 1s, 2s, 4s… と待ってやり直す。
// エラーに載せるのは HTTP ステータスと Notion のエラーコードだけ（本文・トークン・URL は出さない）
export function createNotionClient({ token, fetchImpl = fetch, minIntervalMs = 350, maxRetries = 5, sleep = defaultSleep, now = Date.now }) {
  let chain = Promise.resolve();
  let last = -Infinity;
  const backoff = (attempt) => Math.min(30000, 1000 * 2 ** attempt);

  async function run(label, method, path, body) {
    for (let attempt = 0; ; attempt++) {
      const wait = last + minIntervalMs - now();
      if (wait > 0) await sleep(wait);
      last = now();
      let res;
      try {
        res = await fetchImpl(`https://api.notion.com/v1/${path}`, {
          method,
          headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, ...(body ? { 'Content-Type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
          redirect: 'error',
          signal: AbortSignal.timeout(20000),
        });
      } catch {
        if (attempt < maxRetries) { await sleep(backoff(attempt)); continue; }
        throw new Error(`[notion] ${label}: network error`);
      }
      if (res.ok) return res.json();
      if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
        const after = Number(res.headers?.get?.('retry-after'));
        await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 60) * 1000 : backoff(attempt));
        continue;
      }
      let code = '';
      try { code = String((await res.json())?.code ?? ''); } catch { /* 本文は読めなくてよい */ }
      const hint = res.status === 404 ? '（ID が正しいか、DB の Connections にインテグレーションを追加したかを確認してください）' : '';
      throw Object.assign(new Error(`[notion] ${label}: HTTP ${res.status}${/^[a-z_]{1,40}$/.test(code) ? ` ${code}` : ''}${hint}`), { status: res.status });
    }
  }
  const request = (label, method, path, body) => {
    const p = chain.then(() => run(label, method, path, body));
    chain = p.catch(() => {});
    return p;
  };

  // 一覧系は 1 回 100 件まで。has_more のあいだ next_cursor で続きを取る
  async function paged(label, get) {
    const all = [];
    const cursors = new Set();
    for (let cursor; ;) {
      const r = await get(cursor);
      if (!Array.isArray(r?.results)) throw new Error(`[notion] ${label}: invalid response`);
      all.push(...r.results);
      if (!r.has_more) return all;
      if (typeof r.next_cursor !== 'string' || !r.next_cursor || cursors.has(r.next_cursor)) throw new Error(`[notion] ${label}: incomplete pagination`);
      cursors.add(cursor = r.next_cursor);
    }
  }

  return {
    request,
    database: (id) => request('database', 'GET', `databases/${id}`),
    dataSource: (id) => request('data source', 'GET', `data_sources/${id}`),
    query: (id, body) => paged('works', (cursor) => request('works', 'POST', `data_sources/${id}/query`, { ...body, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) })),
    children: (id) => paged('blocks', (cursor) => request('blocks', 'GET', `blocks/${id}/children?page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ''}`)),
  };
}

// Notion の ID（32桁の16進。ハイフンあり・なしどちらでも）。パスに埋めるので形を確かめる
export function notionId(value, name) {
  const id = String(value ?? '').trim().replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error(`[notion] ${name} は32桁のIDで指定してください（URL ではなく ID の部分だけ）`);
  return id;
}

// 本番の取得元。DB の ID を渡された場合は、まず database を取得して中のデータソースを1つに特定する
export function liveSource({ client, databaseId, dataSourceId }) {
  let dsId = dataSourceId ? notionId(dataSourceId, 'NOTION_DATA_SOURCE_ID') : null;
  const dbId = dsId ? null : notionId(databaseId, 'NOTION_DATABASE_ID');
  const resolve = async () => {
    if (dsId) return dsId;
    const db = await client.database(dbId);
    const list = Array.isArray(db?.data_sources) ? db.data_sources : [];
    if (list.length !== 1 || !list[0]?.id) throw new Error(`[notion] データベース内のデータソースが ${list.length} 件です。1件に特定できないため、NOTION_DATA_SOURCE_ID を指定してください`);
    return (dsId = notionId(list[0].id, 'data source id'));
  };
  return {
    label: 'Notion',
    schema: async () => client.dataSource(await resolve()),
    // 公開行だけを order 昇順で（公開状態は select 型なので select の equals フィルタ）。絞り込みと並べ替えは API に任せ、buildRecords がコード側でもう一度同じ条件を掛ける
    pages: async () => client.query(await resolve(), {
      filter: { property: PROPS.status.name, select: { equals: STATUS_PUBLISHED } },
      sorts: [{ property: PROPS.order.name, direction: 'ascending' }],
    }),
    children: (id) => client.children(notionId(id, 'block id')),
  };
}

// モックの取得元（NOTION_MOCK=<dir>）。Notion API のレスポンスを保存した JSON を読む。ネットワークは使わない
//   data_source.json … データソース取得のレスポンス（properties を使う）
//   pages.json       … クエリのレスポンス { results: [...] }（下書きが混ざっていてもよい。コード側で落とす）
//   blocks/<id>.json … ブロック children 取得のレスポンス { results: [...] }（<id> はページ／親ブロックの id。無ければ本文なし）
//   images.json      … 画像 URL → { file, width, height }（notion-images.mjs の fixtureProcessor）
export function mockSource(dir) {
  const read = (f) => JSON.parse(readFileSync(join(dir, f), 'utf8'));
  return {
    label: `notion-mock(${dir})`,
    schema: async () => read('data_source.json'),
    pages: async () => read('pages.json').results,
    children: async (id) => {
      if (!/^[0-9a-f-]{1,64}$/i.test(String(id))) throw new Error('[notion] mock: invalid block id');
      const f = `blocks/${id}.json`;
      return existsSync(join(dir, f)) ? read(f).results : [];
    },
  };
}

// ---------- スキーマ検査 ----------
// 必須プロパティの有無と型を最初に確かめる。cover-img(2) / gallery-1 / gallery-2 は未作成でも止めない（無いものは空として扱う）
export function checkSchema(schema, { warn = console.warn } = {}) {
  const props = schema?.properties;
  if (!props || typeof props !== 'object') throw new Error('[notion] データソースのプロパティ定義を取得できませんでした');
  const problems = [];
  const missing = [];
  for (const p of Object.values(PROPS)) {
    const def = Object.hasOwn(props, p.name) ? props[p.name] : null;
    if (!def) { if (p.optional) missing.push(p.name); else problems.push(`「${p.name}」がありません`); continue; }
    if (!p.types.includes(def.type)) problems.push(`「${p.name}」の型が ${def.type} です（想定: ${p.types.join(' / ')}）`);
  }
  if (problems.length) throw new Error(`[notion] DB のプロパティが想定と違います: ${problems.join('、')}`);
  if (missing.length) warn(`[notion] 任意のプロパティが未作成です（空として扱います）: ${missing.join(', ')}`);
  return { statusType: props[PROPS.status.name].type, missing };
}

// ---------- プロパティ値の読み取り ----------
const prop = (page, p) => (page?.properties && Object.hasOwn(page.properties, p.name) ? page.properties[p.name] : null);
const textOf = (v) => plainOf(v?.title ?? v?.rich_text).trim();
const tagsOf = (v) => (Array.isArray(v?.multi_select) ? v.multi_select.map((t) => t?.name) : v?.select?.name != null ? [v.select.name] : []).filter((s) => typeof s === 'string' && s.trim());
const statusOf = (v) => v?.select?.name ?? null;
// Notion ホスト（file.url＝一時 URL）と外部 URL（external.url）のどちらも取り込む
const fileUrl = (f) => f?.file?.url ?? f?.external?.url ?? null;
const filesOf = (v) => (Array.isArray(v?.files) ? v.files.map(fileUrl).filter(Boolean) : []);
const numberOf = (v) => (typeof v?.number === 'number' && Number.isFinite(v.number) ? v.number : null);
const gone = (o) => o?.in_trash === true || o?.archived === true;

export function topLimit(env = process.env) {
  const raw = env.WORKS_TOP_LIMIT;
  if (raw == null || raw === '') return DEFAULT_TOP_LIMIT;
  if (!/^\d{1,4}$/.test(raw)) throw new Error('[notion] WORKS_TOP_LIMIT は 0 以上の整数で指定してください（0 = 上限なし）');
  return Number(raw) === 0 ? Infinity : Number(raw);
}

// 公開行だけを取り出して検査し、並べる。ここは同期・純粋（テストしやすくするため取得と分けている）
export function selectRows(pages, { limit = DEFAULT_TOP_LIMIT, warn = console.warn } = {}) {
  const list = Array.isArray(pages) ? pages : [];
  // API のフィルタとは別に、コード側でも「公開」以外とゴミ箱の行を落とす（フィルタの書き間違いで下書きが出る事故を防ぐ）
  const live = list.filter((p) => p && !gone(p) && statusOf(prop(p, PROPS.status)) === STATUS_PUBLISHED);
  if (live.length !== list.length) warn(`[notion] 公開状態が「${STATUS_PUBLISHED}」でない行を ${list.length - live.length} 件除外しました`);

  const problems = [];
  const rows = live.map((page, index) => {
    const title = textOf(prop(page, PROPS.title));
    const slug = textOf(prop(page, PROPS.slug));
    const tags = tagsOf(prop(page, PROPS.category));
    const category = categoryKey(tags[0]);
    const name = title || `（題名なし: ${page.id}）`;
    if (!title) problems.push(`${name}: title が空です`);
    if (!slug) problems.push(`「${name}」: slug が空です（公開する行には必須）`);
    else if (!SLUG.test(slug)) problems.push(`「${name}」: slug「${slug}」は使えません（英小文字・数字・ハイフンのみ）`);
    if (!tags.length) problems.push(`「${name}」: category が空です`);
    else if (!category) problems.push(`「${name}」: category「${tags[0]}」は対応表にありません（使えるのは Web design / AI creative / UI/UX design / Graphic design）`);
    else if (tags.length > 1) warn(`[notion] 「${name}」: category が複数あります。最初の「${tags[0]}」を使います`);
    return { page, index, title, slug, category, order: numberOf(prop(page, PROPS.order)), locked: prop(page, PROPS.locked)?.checkbox === true, created: String(page.created_time ?? '') };
  });
  const dup = rows.map((r) => r.slug).filter((s, i, a) => s && a.indexOf(s) !== i);
  if (dup.length) problems.push(`slug が重複しています: ${[...new Set(dup)].join(', ')}`);
  if (problems.length) throw new Error(`[notion] 公開できない行があります: ${problems.join(' / ')}`);

  // order 昇順。order が空（null）の行は設定済みの行の後ろに回し、その中では作成日時の古い順。同じ値どうしは API が返した順のまま。
  // 0 は「設定済み」なので先頭側。null の行があってもビルドは止めない
  rows.sort((a, b) => (a.order === null) - (b.order === null)
    || (a.order ?? 0) - (b.order ?? 0)
    || (a.order === null ? (a.created < b.created ? -1 : a.created > b.created ? 1 : 0) : 0)
    || a.index - b.index);
  const unordered = rows.filter((r) => r.order === null);
  if (unordered.length) warn(`[notion] order が空の行を末尾に並べました: ${unordered.map((r) => r.title).join(', ')}`);
  // 公開＝TOP 掲載。ただし並び順の先頭から limit 件まで
  rows.forEach((r, i) => { r.featured = i < limit; });
  return rows;
}

// ページ（またはブロック）の子を再帰で取り、children を持つ木にする
async function loadTree(id, children, depth = 0) {
  if (depth > 10) throw new Error('[notion] blocks: 入れ子が深すぎます');
  const out = [];
  for (const b of await children(id)) {
    if (!b || gone(b)) continue;
    const node = { ...b, children: [] };
    if (b.has_children === true && !NO_DESCEND.has(b.type)) node.children = await loadTree(b.id, children, depth + 1);
    out.push(node);
  }
  return out;
}
const imageBlocks = (tree, out = []) => {
  for (const b of tree) { if (b.type === 'image') out.push(b); imageBlocks(b.children, out); }
  return out;
};

// ---------- ②③ 画像の取り込みとレコードの組み立て ----------
export async function buildRecords({ pages, children, store, limit = DEFAULT_TOP_LIMIT, warn = console.warn }) {
  const rows = selectRows(pages, { limit, warn });
  const records = [];
  // 作品ごとに「本文を取得 → その場で画像を落とす」。一時 URL（約1時間）が失効する前に使い切る
  for (const r of rows) {
    const base = { id: r.page.id, slug: r.slug, title: r.title, category: [r.category], featured: r.featured, locked: r.locked, sample: false };
    // TOP の上限から外れた鍵付き作品はサイトのどこにも出ない（build.mjs の仕様）。画像を公開サーバーに置かないよう、中身ごと取り込まない
    if (r.locked && !r.featured) {
      warn(`[notion] 鍵付き作品「${r.title}」は TOP の表示上限（${limit}件）の外のため、どこにも表示されません`);
      records.push({ ...base, cover: null, gallery: [], body: '', bodySections: null });
      continue;
    }
    const take = async (url, where) => {
      try { return await store.add({ url, slug: r.slug, locked: r.locked }); } catch (error) {
        throw new Error(`[notion] 「${r.title}」の画像を取り込めませんでした（${where}）: ${String(error.message).replace(/^\[notion\]\s*/, '')}`);
      }
    };
    const tree = await loadTree(r.page.id, children);
    const covers = filesOf(prop(r.page, PROPS.cover));
    if (covers.length > 1) warn(`[notion] 「${r.title}」: cover-img が複数あります。1枚目を使います`);
    const cover = covers.length ? await take(covers[0], PROPS.cover.name) : null;
    // gallery は cover-img(2) → gallery-1 → gallery-2 の順で、空は詰める（1枚目が TOP のスマホ画面）
    const gallery = [];
    for (const p of GALLERY_PROPS) for (const url of filesOf(prop(r.page, p))) gallery.push(await take(url, p.name));
    const figs = imageBlocks(tree);
    const done = await mapLimit(figs, 3, (b) => {
      const url = fileUrl(b.image);
      return url ? take(url, '本文') : null;
    });
    const images = new Map(figs.map((b, i) => [b.id, done[i]]).filter(([, v]) => v));
    const notes = new Map();
    const body = renderBlocks(tree, { images, imageBase: '../../', warn: (type) => notes.set(type, (notes.get(type) || 0) + 1) });
    // 見出し1があれば、同じブロックを見出し1ごとのセクションにも組む（詳細ページは .work-sec で出す）。無ければ null で、body をそのまま使う。
    // 中身は body と同じブロックなので、警告は body の側だけで数える
    const bodySections = renderSections(tree, { images, imageBase: '../../' });
    // 鍵付き作品の本文はエンコードされて出力されるので、出力後の検査（build.mjs）では見えない。ここで確かめる
    if (NOTION_FILE_URL.test(body) || (bodySections && NOTION_FILE_URL.test(JSON.stringify(bodySections)))) throw new Error(`[notion] 「${r.title}」の本文に Notion の一時ファイル URL が含まれています（1時間で失効するため公開できません）`);
    if (notes.size) warn(`[notion] 「${r.title}」: そのまま再現できないブロックがあります（${[...notes].map(([t, n]) => `${t}×${n}`).join(', ')}）`);
    records.push({ ...base, cover, gallery, body, bodySections });
  }
  return records;
}

// ---------- 入口（content.mjs の loadContent から呼ばれる） ----------
// NOTION_MOCK=<dir> ならモック、そうでなければ NOTION_TOKEN ＋ NOTION_DATABASE_ID（または NOTION_DATA_SOURCE_ID）で本番 API。
// images:false は疎通確認用（画像を落とさず、sharp も読み込まない。check-notion.mjs）
export async function loadNotionWorks(env = process.env, { images = true, log = console.log, warn = console.warn } = {}) {
  const mock = env.NOTION_MOCK;
  let source;
  if (mock) source = mockSource(mock);
  else {
    if (!env.NOTION_TOKEN || !(env.NOTION_DATABASE_ID || env.NOTION_DATA_SOURCE_ID)) throw new Error('[notion] NOTION_TOKEN と NOTION_DATABASE_ID（または NOTION_DATA_SOURCE_ID）の両方が必要です');
    source = liveSource({ client: createNotionClient({ token: env.NOTION_TOKEN }), databaseId: env.NOTION_DATABASE_ID, dataSourceId: env.NOTION_DATA_SOURCE_ID });
  }
  const processImage = !images ? async () => ({ data: Buffer.alloc(0), width: 0, height: 0, ext: 'skip' }) : mock ? fixtureProcessor(mock) : sharpProcessor();
  const store = createImageStore({ processImage, password: env.WORKS_PASSWORD || 'local-preview' });
  const limit = topLimit(env);
  const check = checkSchema(await source.schema(), { warn });
  const pages = await source.pages(check);
  const records = await buildRecords({ pages, children: source.children, store, limit, warn });
  log(`[notion] works: 公開 ${records.length} 件（TOP 掲載 ${records.filter((r) => r.featured).length} 件）、画像 ${store.size} 枚`);
  return {
    records,
    source: source.label,
    // write: 公開ガードを通ったあとで build.mjs が呼ぶ。leaked: 出力 HTML に Notion の一時 URL が残っていないかの検査
    assets: { write: (publicDir) => (images ? store.write(publicDir) : 0), leaked: (html) => NOTION_FILE_URL.test(html) },
  };
}
