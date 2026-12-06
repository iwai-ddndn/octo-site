// Notion のブロック列 → HTML（作品の本文）。純粋関数で、ネットワークもファイルも触らない。
// 入力は「children を解決済みのブロック木」（notion.mjs の loadTree が組む）。
// 出力は content.mjs の normalizeCms → richText() を必ず通るので、ここでは rich-text.mjs の許可タグだけを使う
// （class などの属性は richText() が落とす。YouTube は <iframe> で出せば richText() が rt-embed に統一する）。
import { youtubeId } from './rich-text.mjs';

const esc = (s) => String(s ?? '').replace(/\u0000/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// 本文中のリンクは外部 URL だけ。Notion 内リンク（"/<page id>" 形式）は自サイトの相対パスになってしまうので張らない
const linkable = (url) => typeof url === 'string' && /^(?:https?:\/\/|mailto:|tel:)/i.test(url.trim());

export const plainOf = (rich) => (Array.isArray(rich) ? rich.map((t) => t?.plain_text ?? t?.text?.content ?? '').join('') : '');

// rich text 配列 → インライン HTML。文字色・背景色は出さない
export function inline(rich, { breaks = true } = {}) {
  if (!Array.isArray(rich)) return '';
  return rich.map((t) => {
    let s = esc(t?.plain_text ?? t?.text?.content ?? '');
    if (!s) return '';
    if (breaks) s = s.replace(/\r\n?|\n/g, '<br>');
    const a = t.annotations || {};
    if (a.code) s = `<code>${s}</code>`;
    if (a.bold) s = `<strong>${s}</strong>`;
    if (a.italic) s = `<em>${s}</em>`;
    if (a.underline) s = `<u>${s}</u>`;
    if (a.strikethrough) s = `<s>${s}</s>`;
    const href = t.href ?? t.text?.link?.url;
    if (linkable(href)) s = `<a href="${esc(href.trim())}" target="_blank">${s}</a>`;
    return s;
  }).join('');
}

// __proto__: null … "constructor" などの種類名がプロトタイプ上の値に当たらないようにする
const LIST = { __proto__: null, bulleted_list_item: 'ul', numbered_list_item: 'ol', to_do: 'ul' };
const HEADING = { __proto__: null, heading_1: 'h2', heading_2: 'h3', heading_3: 'h4', heading_4: 'h5' }; // ページの h1 と競合させない
// 中身（テキスト・子）は出すが、見た目は再現しないもの → 警告つきで平坦化
const FLATTEN = new Set(['toggle', 'callout', 'column_list', 'column', 'synced_block', 'template']);
// 子を取りに行かないもの（別ページ・別DBの中身を本文に混ぜない）。notion.mjs の再帰取得が参照する
export const NO_DESCEND = new Set(['child_page', 'child_database', 'link_to_page', 'unsupported']);

const urlBlock = (url) => {
  if (typeof url !== 'string' || !url.trim()) return '';
  const u = url.trim();
  const id = youtubeId(u);
  if (id) return `<iframe src="https://www.youtube.com/embed/${id}"></iframe>`;
  return linkable(u) ? `<p><a href="${esc(u)}" target="_blank">${esc(u)}</a></p>` : '';
};

// blocks: [{ id, type, [type]: {...}, children: [...] }]
// images: Map<blockId, { url, width, height }>（本文中の画像。取り込み済みの自前パス）
// imageBase: 本文が表示されるページ（works/<slug>/）から assets/ までの相対パス
// warn(type, note): 未対応・平坦化したブロックの報告先
export function renderBlocks(blocks, { images = new Map(), imageBase = '../../', warn = () => {} } = {}) {
  const ctx = { images, imageBase, warn };
  return render(blocks || [], ctx);
}

function render(blocks, ctx) {
  let out = '';
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const tag = LIST[b?.type];
    if (!tag) { out += block(b, ctx); continue; }
    // Notion のリストは「項目ごとに1ブロック」。同じ種類が続くあいだを1つの <ul>/<ol> にまとめる
    let items = '';
    let j = i;
    for (; j < blocks.length && blocks[j]?.type === b.type; j++) items += listItem(blocks[j], ctx);
    out += `<${tag}>${items}</${tag}>`;
    i = j - 1;
  }
  return out;
}

function listItem(b, ctx) {
  const d = b[b.type] || {};
  let mark = '';
  if (b.type === 'to_do') { mark = d.checked ? '☑ ' : '☐ '; ctx.warn('to_do', 'チェックボックスは記号つきの箇条書きにしました'); }
  return `<li>${mark}${inline(d.rich_text)}${render(b.children || [], ctx)}</li>`;
}

function block(b, ctx) {
  if (!b || typeof b.type !== 'string') return '';
  const d = b[b.type] || {};
  const kids = () => render(b.children || [], ctx);
  const type = b.type;

  if (type === 'paragraph') {
    const text = plainOf(d.rich_text).trim();
    if (!text) return kids();
    // YouTube の URL だけの段落は埋め込みにする
    if (!/\s/.test(text) && youtubeId(text)) return urlBlock(text) + kids();
    return `<p>${inline(d.rich_text)}</p>${kids()}`;
  }
  if (HEADING[type]) {
    const html = inline(d.rich_text, { breaks: false });
    return (html ? `<${HEADING[type]}>${html}</${HEADING[type]}>` : '') + kids();
  }
  if (type === 'quote') {
    const html = inline(d.rich_text);
    const inner = (html ? `<p>${html}</p>` : '') + kids();
    return inner ? `<blockquote>${inner}</blockquote>` : '';
  }
  if (type === 'code') {
    const code = esc(plainOf(d.rich_text));
    return code ? `<pre><code>${code}</code></pre>` : '';
  }
  if (type === 'divider') return '<hr>';
  if (type === 'image') {
    const img = ctx.images.get(b.id);
    if (!img) { ctx.warn('image', '取り込めなかった画像を出力しませんでした'); return ''; }
    const cap = plainOf(d.caption).trim();
    const size = img.width && img.height ? ` width="${Number(img.width)}" height="${Number(img.height)}"` : '';
    return `<figure><img src="${esc(ctx.imageBase + img.url)}" alt="${esc(cap)}"${size}>${cap ? `<figcaption>${inline(d.caption)}</figcaption>` : ''}</figure>`;
  }
  if (type === 'video') {
    const url = d.type === 'external' ? d.external?.url : null;
    if (!url) { ctx.warn('video', 'Notion にアップロードした動画は非対応です（YouTube の URL を貼ってください）'); return ''; }
    return urlBlock(url);
  }
  if (type === 'embed' || type === 'bookmark' || type === 'link_preview') return urlBlock(d.url);
  if (type === 'table') return table(b, d, ctx);
  if (type === 'equation') {
    ctx.warn('equation', '数式は式のテキストのまま出力しました');
    return d.expression ? `<p>${esc(d.expression)}</p>` : '';
  }
  if (FLATTEN.has(type)) {
    ctx.warn(type, '中身だけを出力しました（見た目は再現しません）');
    const html = inline(d.rich_text);
    return (html ? `<p>${html}</p>` : '') + kids();
  }
  // ここに来るのは未対応の種類（ファイル・PDF・音声・子ページ・インラインDB・目次・パンくず など）。出力せずに報告する
  ctx.warn(type, '未対応のブロックのため出力しませんでした');
  return '';
}

function table(b, d, ctx) {
  const rows = (b.children || []).filter((r) => r?.type === 'table_row');
  if (!rows.length) return '';
  const tr = (r, head, rowHead) => `<tr>${(r.table_row?.cells || []).map((c, k) => {
    const t = head || (rowHead && k === 0) ? 'th' : 'td';
    return `<${t}>${inline(c)}</${t}>`;
  }).join('')}</tr>`;
  const colHead = d.has_column_header === true;
  const rowHead = d.has_row_header === true;
  const head = colHead ? `<thead>${tr(rows[0], true, false)}</thead>` : '';
  const body = (colHead ? rows.slice(1) : rows).map((r) => tr(r, false, rowHead)).join('');
  return `<table>${head}${body ? `<tbody>${body}</tbody>` : ''}</table>`;
}
