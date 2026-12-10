// microCMS リッチエディタ（works.body）のHTMLを、静的出力用の安全な部分集合に揃える。
// CMS編集者は信頼済みだが、スクリプト・イベント属性・外部iframeは出力しない。
// YouTube（iframe / Iframely埋め込み / URL）は youtube-nocookie のレスポンシブ埋め込みに統一する。

const TAGS = {
  p: [], br: [], hr: [],
  h2: ['id'], h3: ['id'], h4: ['id'], h5: ['id'], h6: ['id'],
  strong: [], b: [], em: [], i: [], u: [], s: [], del: [], ins: [], sub: [], sup: [], mark: [], small: [], span: [],
  a: ['href', 'target'], ul: [], ol: ['start'], li: [], blockquote: [], pre: [], code: [],
  figure: [], figcaption: [], img: ['src', 'alt', 'width', 'height'],
  table: [], thead: [], tbody: [], tr: [], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'],
  div: [],
};
const RENAME = { h1: 'h2' }; // ページの見出し（h1）と競合させない
const VOID = new Set(['br', 'hr', 'img']);
const NUMERIC = new Set(['width', 'height', 'colspan', 'rowspan', 'start']);

const cp = (n) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
const decode = (v) => String(v)
  .replace(/&#x([0-9a-f]+);?/gi, (_, h) => cp(parseInt(h, 16)))
  .replace(/&#(\d+);?/g, (_, d) => cp(Number(d)))
  .replace(/&colon;/gi, ':')
  .replace(/&(?:tab|newline);/gi, '')
  .replace(/&quot;/gi, '"').replace(/&apos;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
  .replace(/&amp;/gi, '&');
// 属性値の出力: 既存の文字参照は残し、裸の & と引用符・山括弧だけをエスケープ
const attr = (v) => String(v)
  .replace(/&(?![a-z][a-z0-9]*;|#\d+;|#x[0-9a-f]+;)/gi, '&amp;')
  .replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function safeUrl(raw, image) {
  const u = decode(raw).replace(/[\u0000- \u007f]+/g, '');
  if (!u) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(u);
  return !scheme || (image ? /^https?$/i : /^(?:https?|mailto|tel)$/i).test(scheme[1]);
}

export function youtubeId(url) {
  const m = /^(?:https?:)?\/\/(?:www\.|m\.)?(?:youtube(?:-nocookie)?\.com\/(?:embed\/|shorts\/|live\/|watch\?(?:[^#]*?&)?v=)|youtu\.be\/)([\w-]{11})(?![\w-])/i
    .exec(decode(url || '').trim());
  return m ? m[1] : null;
}

const youtubeEmbed = (id) => `<div class="rt-embed"><iframe src="https://www.youtube-nocookie.com/embed/${id}" title="YouTube video" loading="lazy" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>`;

const ATTRS = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const parseAttrs = (s) => {
  const out = Object.create(null);
  for (const m of String(s || '').matchAll(ATTRS)) {
    const k = m[1].toLowerCase();
    if (!(k in out)) out[k] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
};

export const PORTRAIT_RATIO = 1.25; // 高さ/幅 がこれ以上なら縦長（aspect-ratio 4/5 以下）
export function isPortrait(width, height) {
  if (!/^\d{1,5}$/.test(String(width ?? '')) || !/^\d{1,5}$/.test(String(height ?? ''))) return false;
  const w = Number(width);
  const h = Number(height);
  return w > 0 && h / w >= PORTRAIT_RATIO;
}

function openTag(name, raw) {
  const a = parseAttrs(raw);
  const out = [];
  for (const k of TAGS[name]) {
    if (!(k in a)) continue;
    const v = a[k];
    if (k === 'href' || k === 'src') { if (!safeUrl(v, k === 'src')) continue; }
    else if (NUMERIC.has(k)) { if (!/^\d{1,5}$/.test(v)) continue; }
    else if (k === 'id') { if (!/^[\w-]{1,64}$/.test(v)) continue; }
    else if (k === 'target') { if (v !== '_blank') continue; out.push('target="_blank" rel="noopener noreferrer"'); continue; }
    out.push(`${k}="${attr(v)}"`);
  }
  if (name === 'img') {
    if (!out.some((s) => s.startsWith('src='))) return '';
    if (!('alt' in a)) out.push('alt=""');
    // 縦長（高さ/幅 ≥ 1.25）の画像に印を付ける。SP では site.css がこの印で幅を絞って中央に置く。
    // 判定は width / height 属性だけで行う（属性が無い・不正な画像は印なし＝従来どおり全幅）
    if (isPortrait(a.width, a.height)) out.push('class="is-portrait"');
    out.push('loading="lazy" decoding="async"');
  }
  return `<${name}${out.length ? ' ' + out.join(' ') : ''}>`;
}

const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;

export function richText(input) {
  if (typeof input !== 'string' || !input.trim()) return '';
  let src = input.replace(/\u0000/g, '').replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(script|style|template|noscript|textarea|select|object|embed|svg|math|head|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(script|style|template|noscript|textarea|select|object|embed|svg|math|head|title)\b[^>]*>/gi, '');
  // microCMSの埋め込み（Iframely）: YouTubeは自前のiframeへ、他はリンクとして残す
  src = src.replace(/<div\b[^>]*class\s*=\s*["'][^"']*\biframely-embed\b[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi, (_, inner) => {
    const href = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(inner);
    const url = href ? href[1] ?? href[2] : '';
    const id = youtubeId(url);
    if (id) return `\u0000${id}\u0000`;
    return url && safeUrl(url, false) ? `<p><a href="${attr(url)}" target="_blank">${attr(decode(url))}</a></p>` : '';
  });
  // iframeは YouTube だけを許可し、それ以外は落とす
  src = src.replace(/<iframe\b([^>]*)>(?:[\s\S]*?<\/iframe\s*>)?/gi, (_, raw) => {
    const id = youtubeId(parseAttrs(raw).src);
    return id ? `\u0000${id}\u0000` : '';
  }).replace(/<\/iframe\s*>/gi, '');

  let out = '';
  let last = 0;
  const stack = [];
  const text = (s) => s.replace(/</g, '&lt;');
  for (const m of src.matchAll(TAG)) {
    out += text(src.slice(last, m.index));
    last = m.index + m[0].length;
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const name = Object.hasOwn(RENAME, tag) ? RENAME[tag] : tag;
    if (!Object.hasOwn(TAGS, name)) continue; // "constructor" などプロトタイプ上の名前も弾く
    if (closing) {
      if (VOID.has(name) || !stack.includes(name)) continue;
      while (stack.length) { const t = stack.pop(); out += `</${t}>`; if (t === name) break; }
      continue;
    }
    const open = openTag(name, m[3]);
    if (!open) continue;
    out += open;
    if (!VOID.has(name)) stack.push(name);
  }
  out += text(src.slice(last));
  while (stack.length) out += `</${stack.pop()}>`;
  out = out.replace(/\u0000([\w-]{11})\u0000/g, (_, id) => youtubeEmbed(id)).replace(/\u0000/g, '').trim();

  // 空の段落だけ（<p><br></p> など）は未入力として扱う
  const visible = out.replace(/<(?!img\b|iframe\b)[^>]*>/gi, '').replace(/&nbsp;|&#160;|\s/gi, '');
  return visible || /<(?:img|iframe)\b/i.test(out) ? out : '';
}
