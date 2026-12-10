// Notion 経路（src/notion*.mjs）の検証。認証情報もネットワークも要らない。
//   node --test _site-source/tests/notion.test.mjs
// fixture は tests/fixtures/notion/（Notion API のレスポンスを保存した形。画像 URL はダミー）。
// ビルドの検証は locked-page.test.mjs と同じく、_site-source を一時ディレクトリへ複製して NOTION_MOCK から組む。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, readdirSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderBlocks, renderSections } from '../src/notion-blocks.mjs';
import { richText } from '../src/rich-text.mjs';
import { createImageStore, fixtureProcessor, sharpProcessor, download, NOTION_FILE_URL } from '../src/notion-images.mjs';
import {
  createNotionClient, liveSource, mockSource, checkSchema, selectRows, buildRecords, loadNotionWorks,
  categoryKey, topLimit, notionId, NOTION_VERSION, DEFAULT_TOP_LIMIT,
} from '../src/notion.mjs';
import { decodeLocked } from '../public/assets/js/works-lock.js';

const source = fileURLToPath(new URL('../', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/notion', import.meta.url));
const PASSWORD = 'synthetic-test-password';
const ALPHA = '11111111-1111-4111-8111-111111111111';
const SECRET = '33333333-3333-4333-8333-333333333333';
const DRAFT = '44444444-4444-4444-8444-444444444444';
const CHILD_PAGE = 'a0000000-0000-4000-8000-000000000009';
const ASSET = /^assets\/works\/cms\/[0-9a-f]{32}\.svg$/;

// ---------- 合成データの部品 ----------
const t = (s, a = {}, href = null) => ({
  type: 'text', text: { content: s, link: href ? { url: href } : null },
  annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: 'default', ...a },
  plain_text: s, href,
});
let seq = 0;
const blk = (type, data = {}, children = []) => ({ object: 'block', id: `${type}-${++seq}`, type, has_children: children.length > 0, [type]: data, children });
const para = (s) => blk('paragraph', { rich_text: [t(s)] });
const bul = (s, children = []) => blk('bulleted_list_item', { rich_text: [t(s)] }, children);
const num = (s, children = []) => blk('numbered_list_item', { rich_text: [t(s)] }, children);
const page = ({ id, title = 'Title', slug = 'slug', category = ['Web design'], status = '公開', order = null, locked = false, created = '2026-01-01T00:00:00.000Z', props = {}, ...extra }) => ({
  object: 'page', id, created_time: created,
  properties: {
    title: { type: 'title', title: title ? [t(title)] : [] },
    slug: { type: 'rich_text', rich_text: slug ? [t(slug)] : [] },
    category: { type: 'multi_select', multi_select: category.map((name) => ({ name })) },
    公開状態: { type: 'select', select: status ? { name: status } : null },
    order: { type: 'number', number: order },
    locked: { type: 'checkbox', checkbox: locked },
    'cover-img': { type: 'files', files: [] },
    ...props,
  },
  ...extra,
});
const files = (...urls) => ({ type: 'files', files: urls.map((url) => ({ name: 'f.png', type: 'file', file: { url } })) });
const collect = () => { const list = []; return { list, warn: (m) => list.push(m) }; };

// ---------- 本文ブロック → HTML ----------
test('blocks: headings shift down one level, inline annotations and line breaks are kept', () => {
  assert.equal(
    renderBlocks([blk('heading_1', { rich_text: [t('A')] }), blk('heading_2', { rich_text: [t('B')] }), blk('heading_3', { rich_text: [t('C')] })]),
    '<h2>A</h2><h3>B</h3><h4>C</h4>',
  );
  assert.equal(
    renderBlocks([blk('paragraph', { rich_text: [t('b', { bold: true }), t('i', { italic: true }), t('u', { underline: true }), t('s', { strikethrough: true }), t('c', { code: true }), t('all', { bold: true, italic: true, code: true })] })]),
    '<p><strong>b</strong><em>i</em><u>u</u><s>s</s><code>c</code><em><strong><code>all</code></strong></em></p>',
  );
  assert.equal(renderBlocks([para('a\nb')]), '<p>a<br>b</p>');
  assert.equal(renderBlocks([blk('paragraph', { rich_text: [] }), para('   ')]), '');
});

test('blocks: only external links become anchors; text and attributes are escaped', () => {
  assert.equal(
    renderBlocks([blk('paragraph', { rich_text: [t('x', {}, 'https://e.test/?q="1"&z')] })]),
    '<p><a href="https://e.test/?q=&quot;1&quot;&amp;z" target="_blank">x</a></p>',
  );
  // Notion 内リンク（相対パス）と危険なスキームはリンクにしない
  assert.equal(renderBlocks([blk('paragraph', { rich_text: [t('x', {}, '/0123456789abcdef0123456789abcdef'), t('y', {}, 'javascript:alert(1)')] })]), '<p>xy</p>');
  assert.equal(renderBlocks([para('1 < 2 & "q" > 0')]), '<p>1 &lt; 2 &amp; &quot;q&quot; &gt; 0</p>');
});

test('blocks: consecutive list items are grouped, nested lists go inside the item', () => {
  assert.equal(
    renderBlocks([bul('a'), bul('b', [num('n1'), num('n2')]), num('1'), num('2'), para('p'), bul('c')]),
    '<ul><li>a</li><li>b<ol><li>n1</li><li>n2</li></ol></li></ul><ol><li>1</li><li>2</li></ol><p>p</p><ul><li>c</li></ul>',
  );
});

test('blocks: quote, code, divider and table', () => {
  assert.equal(renderBlocks([blk('quote', { rich_text: [t('q')] })]), '<blockquote><p>q</p></blockquote>');
  assert.equal(renderBlocks([blk('code', { rich_text: [t('if (a < b) {\n  x();\n}')], language: 'javascript' })]), '<pre><code>if (a &lt; b) {\n  x();\n}</code></pre>');
  assert.equal(renderBlocks([blk('divider')]), '<hr>');
  const row = (cells) => blk('table_row', { cells: cells.map((c) => [t(c)]) });
  assert.equal(
    renderBlocks([blk('table', { table_width: 2, has_column_header: true, has_row_header: false }, [row(['H1', 'H2']), row(['a', 'b'])])]),
    '<table><thead><tr><th>H1</th><th>H2</th></tr></thead><tbody><tr><td>a</td><td>b</td></tr></tbody></table>',
  );
});

test('blocks: images use the imported asset with its size; captions become alt and figcaption', () => {
  const withCap = blk('image', { type: 'file', file: { url: 'https://files.example.test/a.png' }, caption: [t('Cap "x"')] });
  const noCap = blk('image', { type: 'external', external: { url: 'https://files.example.test/b.png' }, caption: [] });
  const lost = blk('image', { type: 'file', file: { url: 'https://files.example.test/c.png' }, caption: [] });
  const images = new Map([[withCap.id, { url: 'assets/works/cms/aaa.webp', width: 800, height: 600 }], [noCap.id, { url: 'assets/works/cms/bbb.webp', width: 10, height: 20 }]]);
  const w = [];
  const html = renderBlocks([withCap, noCap, lost], { images, warn: (type) => w.push(type) });
  assert.equal(html,
    '<figure><img src="../../assets/works/cms/aaa.webp" alt="Cap &quot;x&quot;" width="800" height="600"><figcaption>Cap &quot;x&quot;</figcaption></figure>' +
    '<figure><img src="../../assets/works/cms/bbb.webp" alt="" width="10" height="20"></figure>');
  assert.deepEqual(w, ['image']);
  assert.doesNotMatch(html, /files\.example\.test/);
});

test('blocks: YouTube (video / embed / bookmark / URL-only paragraph) becomes an iframe, other URLs a link', () => {
  const yt = '<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe>';
  assert.equal(renderBlocks([blk('video', { type: 'external', external: { url: 'https://www.youtube.com/watch?v=abcdefghijk' } })]), yt);
  assert.equal(renderBlocks([blk('embed', { url: 'https://youtu.be/abcdefghijk' })]), yt);
  assert.equal(renderBlocks([blk('bookmark', { url: 'https://www.youtube.com/shorts/abcdefghijk', caption: [] })]), yt);
  assert.equal(renderBlocks([para('https://youtu.be/abcdefghijk')]), yt);
  assert.equal(renderBlocks([para('see https://youtu.be/abcdefghijk')]), '<p>see https://youtu.be/abcdefghijk</p>');
  assert.equal(
    renderBlocks([blk('bookmark', { url: 'https://example.org/a?b=1&c=2', caption: [] })]),
    '<p><a href="https://example.org/a?b=1&amp;c=2" target="_blank">https://example.org/a?b=1&amp;c=2</a></p>',
  );
  // richText() を通すと、サイト共通のレスポンシブ埋め込みに統一される
  assert.match(richText(yt), /class="rt-embed"><iframe src="https:\/\/www\.youtube-nocookie\.com\/embed\/abcdefghijk"/);
});

test('blocks: unsupported or flattened blocks are reported, never dropped silently', () => {
  const w = [];
  const warn = (type) => w.push(type);
  assert.equal(renderBlocks([blk('callout', { rich_text: [t('note')], icon: { type: 'emoji', emoji: '💡' } }, [para('inner')])], { warn }), '<p>note</p><p>inner</p>');
  assert.equal(renderBlocks([blk('column_list', {}, [blk('column', {}, [para('L')]), blk('column', {}, [para('R')])])], { warn }), '<p>L</p><p>R</p>');
  assert.equal(renderBlocks([blk('to_do', { rich_text: [t('x')], checked: true }), blk('to_do', { rich_text: [t('y')], checked: false })], { warn }), '<ul><li>☑ x</li><li>☐ y</li></ul>');
  assert.equal(renderBlocks([blk('equation', { expression: 'E=mc^2' })], { warn }), '<p>E=mc^2</p>');
  assert.deepEqual(w, ['callout', 'column_list', 'column', 'column', 'to_do', 'to_do', 'equation']);
  w.length = 0;
  const out = renderBlocks([
    blk('video', { type: 'file', file: { url: 'https://files.example.test/movie.mp4' } }),
    blk('file', { type: 'file', file: { url: 'https://files.example.test/spec.pdf' }, name: 'spec.pdf' }),
    blk('child_database', { title: 'Inline DB' }),
    blk('table_of_contents', {}),
    blk('unsupported', {}),
  ], { warn });
  assert.equal(out, '');
  assert.deepEqual(w, ['video', 'file', 'child_database', 'table_of_contents', 'unsupported']);
});

test('blocks: hostile text stays inert after the shared sanitizer', () => {
  const html = richText(renderBlocks([
    para('<script>alert(1)</script><img src=x onerror=alert(2)>'),
    blk('paragraph', { rich_text: [t('bad', {}, 'javascript:alert(3)')] }),
    blk('code', { rich_text: [t('</code></pre><script>alert(4)</script>')] }),
    blk('heading_1', { rich_text: [t('<iframe src="https://evil.example/x"></iframe>')] }),
  ]));
  assert.doesNotMatch(html, /<script|<img|<iframe|href="javascript:/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<p>bad<\/p>/);
});

// ---------- 本文のセクション化（見出し1で区切る） ----------
const h1 = (s, children = []) => blk('heading_1', { rich_text: [t(s)] }, children);

test('sections: two heading_1 blocks become two sections in order, each with the blocks under it', () => {
  const s = renderSections([h1('Concept'), para('a'), para('b'), h1('Design'), para('c')]);
  assert.deepEqual(s, {
    intro: '',
    sections: [{ heading: 'Concept', html: '<p>a</p><p>b</p>' }, { heading: 'Design', html: '<p>c</p>' }],
  });
});

test('sections: blocks before the first heading_1 become the intro', () => {
  const s = renderSections([para('lead 1'), bul('x'), h1('Concept'), para('a')]);
  assert.equal(s.intro, '<p>lead 1</p><ul><li>x</li></ul>');
  assert.deepEqual(s.sections, [{ heading: 'Concept', html: '<p>a</p>' }]);
});

test('sections: no heading_1 means no sections (the flat body is used as before)', () => {
  const blocks = [para('a'), blk('heading_2', { rich_text: [t('Sub')] }), para('b')];
  assert.equal(renderSections(blocks), null);
  assert.equal(renderSections([]), null);
  assert.equal(renderSections(undefined), null);
  // 中身が空の見出し1は区切りにならない
  assert.equal(renderSections([blk('heading_1', { rich_text: [] }), para('a')]), null);
  assert.equal(renderBlocks(blocks), '<p>a</p><h3>Sub</h3><p>b</p>');
});

test('sections: split by block, not by HTML; images, lists and sub-headings stay inside their section', () => {
  const img = blk('image', { type: 'file', file: { url: 'https://example.test/a.png' }, caption: [t('Cap')] });
  const images = new Map([[img.id, { url: 'assets/works/cms/x.webp', width: 10, height: 20 }]]);
  const toggled = h1('Toggle heading', [para('inside')]);
  const s = renderSections([
    h1('Process'), bul('one'), bul('two'), img, blk('heading_2', { rich_text: [t('Detail')] }), num('n'),
    toggled,
  ], { images, imageBase: '../../' });
  assert.equal(s.sections.length, 2);
  assert.equal(s.sections[0].html,
    '<ul><li>one</li><li>two</li></ul><figure><img src="../../assets/works/cms/x.webp" alt="Cap" width="10" height="20"><figcaption>Cap</figcaption></figure><h3>Detail</h3><ol><li>n</li></ol>');
  // トグル見出し（見出し1に子がある）は子がそのセクションの本文になる
  assert.deepEqual(s.sections[1], { heading: 'Toggle heading', html: '<p>inside</p>' });
  // 見出しそのもの（h2）は本文に入らない（.work-sec の左カラムに番号つきで出る）
  assert.ok(s.sections.every((x) => !x.html.includes('<h2>')));
});

test('sections: a heading_1 inside a toggle / callout / column is rendered as h3, not as a section heading', () => {
  const s = renderSections([
    h1('Concept'), para('a'),
    blk('toggle', { rich_text: [t('More')] }, [h1('Inner toggle'), para('t')]),
    blk('callout', { rich_text: [] }, [h1('Inner callout')]),
    blk('column_list', {}, [blk('column', {}, [h1('Inner column')])]),
    h1('Design', [h1('Inner toggle heading')]), para('d'),
  ]);
  // 区切りになるのはトップレベルの見出し1だけ
  assert.deepEqual(s.sections.map((x) => x.heading), ['Concept', 'Design']);
  assert.equal(s.sections[0].html, '<p>a</p><p>More</p><h3>Inner toggle</h3><p>t</p><h3>Inner callout</h3><h3>Inner column</h3>');
  assert.equal(s.sections[1].html, '<h3>Inner toggle heading</h3><p>d</p>');
  assert.ok(s.sections.every((x) => !x.html.includes('<h2>')));
  // セクション化しないフラットな本文では従来どおり h2
  assert.equal(renderBlocks([blk('toggle', { rich_text: [] }, [h1('X')])]), '<h2>X</h2>');
});

test('sections: a heading_1 with nothing under it makes no section and takes no number', () => {
  // 見出し1 → 見出し1 → 段落：出力は2つ目の見出しのセクション1つだけ（番号は 01）
  const s = renderSections([h1('Empty'), h1('Concept'), para('a')]);
  assert.deepEqual(s, { intro: '', sections: [{ heading: 'Concept', html: '<p>a</p>' }] });
  // 本文の終わりにある見出しだけのセクションも出さない
  assert.deepEqual(renderSections([h1('A'), para('a'), h1('Tail')]).sections.map((x) => x.heading), ['A']);
  // 本文のあるセクションが1つも無ければセクション化しない
  assert.equal(renderSections([para('lead'), h1('Only')]), null);
});

// ---------- 行の選別・並び・カテゴリ ----------
test('rows: category labels map to internal keys', () => {
  // 実DB「webサイト: works」のラベル4つ
  assert.equal(categoryKey('Web design'), 'web');
  assert.equal(categoryKey('AI creative'), 'ai');
  assert.equal(categoryKey('UI/UX design'), 'uiux');
  assert.equal(categoryKey('Graphic design'), 'graphic');
  // 大文字小文字・空白のゆれ
  assert.equal(categoryKey(' ui/ux  DESIGN '), 'uiux');
  assert.equal(categoryKey('AI  creative'), 'ai');
  // 旧想定ラベルもエイリアスとして通る
  assert.equal(categoryKey(' ui/ux '), 'uiux');
  assert.equal(categoryKey('GRAPHIC'), 'graphic');
  assert.equal(categoryKey('Web'), 'web');
  assert.equal(categoryKey('AI'), 'ai');
  assert.equal(categoryKey('Illustration'), null);
  assert.equal(categoryKey('constructor'), null);
  assert.equal(categoryKey(undefined), null);
});

test('rows: only 公開 rows survive; order ascending, empty order last by creation time', () => {
  const c = collect();
  const rows = selectRows([
    page({ id: 'a', slug: 'a', order: 2 }),
    page({ id: 'b', slug: 'b', order: null, created: '2026-03-01T00:00:00.000Z' }),
    page({ id: 'x', slug: 'x', order: 0, status: '未公開' }),
    page({ id: 'c', slug: 'c', order: 1 }),
    page({ id: 'd', slug: 'd', order: null, created: '2026-02-01T00:00:00.000Z' }),
    page({ id: 'y', slug: 'y', order: 0, in_trash: true }),
    page({ id: 'z', slug: 'z', order: 0, archived: true }),
    page({ id: 'e', slug: 'e', order: 1 }),
  ], { warn: c.warn });
  assert.deepEqual(rows.map((r) => r.slug), ['c', 'e', 'a', 'd', 'b']);
  assert.ok(rows.every((r) => r.featured === true));
  assert.match(c.list.join('\n'), /でない行を 3 件除外/);
  assert.match(c.list.join('\n'), /order が空の行を末尾に並べました/);
});

test('rows: 公開状態 is read as a select; 未公開, empty and status-shaped values are not published', () => {
  const c = collect();
  const rows = selectRows([
    page({ id: 'a', slug: 'a', order: 1 }),
    page({ id: 'b', slug: 'b', order: 2, status: '未公開' }),
    page({ id: 'c', slug: 'c', order: 3, status: null }), // セレクト未選択
    // 旧想定の status 型の値は読まない（実DBは select）
    page({ id: 'd', slug: 'd', order: 4, props: { 公開状態: { type: 'status', status: { name: '公開' } } } }),
    page({ id: 'e', slug: 'e', order: 5, props: { 公開状態: undefined } }),
  ], { warn: c.warn });
  assert.deepEqual(rows.map((r) => r.slug), ['a']);
  assert.match(c.list.join('\n'), /でない行を 4 件除外/);
});

test('rows: rows with a null order go after every ordered row and never stop the build', () => {
  const c = collect();
  // 0 と負の値は「設定済み」。null（未設定）と order プロパティ自体が無い行だけが後ろに回る
  const rows = selectRows([
    page({ id: 'n1', title: 'Null new', slug: 'null-new', order: null, created: '2026-05-01T00:00:00.000Z' }),
    page({ id: 'z', title: 'Zero', slug: 'zero', order: 0 }),
    page({ id: 'n2', title: 'Null old', slug: 'null-old', order: null, created: '2026-04-01T00:00:00.000Z' }),
    page({ id: 'm', title: 'Minus', slug: 'minus', order: -1 }),
    page({ id: 'n3', title: 'No prop', slug: 'no-prop', created: '2026-06-01T00:00:00.000Z', props: { order: undefined } }),
    page({ id: 't', title: 'Ten', slug: 'ten', order: 10 }),
  ], { limit: 4, warn: c.warn });
  assert.deepEqual(rows.map((r) => r.slug), ['minus', 'zero', 'ten', 'null-old', 'null-new', 'no-prop']);
  // TOP の上限は並べたあとの先頭から数える（order 未設定の行は最後に数えられる）
  assert.deepEqual(rows.map((r) => r.featured), [true, true, true, true, false, false]);
  assert.match(c.list.join('\n'), /order が空の行を末尾に並べました: Null old, Null new, No prop/);
  // 入力の並びが変わっても結果は同じ（安定）
  const again = selectRows([
    page({ id: 'n3', title: 'No prop', slug: 'no-prop', created: '2026-06-01T00:00:00.000Z', props: { order: undefined } }),
    page({ id: 't', title: 'Ten', slug: 'ten', order: 10 }),
    page({ id: 'n2', title: 'Null old', slug: 'null-old', order: null, created: '2026-04-01T00:00:00.000Z' }),
    page({ id: 'm', title: 'Minus', slug: 'minus', order: -1 }),
    page({ id: 'n1', title: 'Null new', slug: 'null-new', order: null, created: '2026-05-01T00:00:00.000Z' }),
    page({ id: 'z', title: 'Zero', slug: 'zero', order: 0 }),
  ], { warn: () => {} });
  assert.deepEqual(again.map((r) => r.slug), rows.map((r) => r.slug));
  // 全行が未設定でも止まらない
  assert.deepEqual(selectRows([page({ id: 'a', slug: 'a' }), page({ id: 'b', slug: 'b' })], { warn: () => {} }).map((r) => r.slug), ['a', 'b']);
});

test('rows: the TOP limit keeps the first N in order as featured', () => {
  const pages = [3, 1, 2, 5, 4].map((n) => page({ id: `p${n}`, slug: `w${n}`, order: n }));
  const rows = selectRows(pages, { limit: 2, warn: () => {} });
  assert.deepEqual(rows.map((r) => [r.slug, r.featured]), [['w1', true], ['w2', true], ['w3', false], ['w4', false], ['w5', false]]);
  assert.equal(topLimit({}), DEFAULT_TOP_LIMIT);
  assert.equal(topLimit({ WORKS_TOP_LIMIT: '3' }), 3);
  assert.equal(topLimit({ WORKS_TOP_LIMIT: '0' }), Infinity);
  assert.throws(() => topLimit({ WORKS_TOP_LIMIT: 'many' }), /WORKS_TOP_LIMIT/);
});

test('rows: published rows with a bad category, slug or title stop the build with the row named', () => {
  const quiet = { warn: () => {} };
  assert.throws(() => selectRows([page({ id: 'a', title: 'Poster', category: ['Illustration'] })], quiet), /「Poster」: category「Illustration」は対応表にありません（使えるのは Web design \/ AI creative \/ UI\/UX design \/ Graphic design）/);
  assert.throws(() => selectRows([page({ id: 'a', title: 'Poster', category: [] })], quiet), /「Poster」: category が空です/);
  assert.throws(() => selectRows([page({ id: 'a', title: 'Poster', slug: '' })], quiet), /「Poster」: slug が空です/);
  assert.throws(() => selectRows([page({ id: 'a', title: 'Poster', slug: 'Bad Slug' })], quiet), /slug「Bad Slug」は使えません/);
  assert.throws(() => selectRows([page({ id: 'a', title: '' })], quiet), /title が空です/);
  assert.throws(() => selectRows([page({ id: 'a', slug: 'same' }), page({ id: 'b', slug: 'same' })], quiet), /slug が重複しています: same/);
  // 未公開の行の不備は公開ビルドを止めない
  assert.equal(selectRows([page({ id: 'a' }), page({ id: 'b', slug: '', category: ['Illustration'], status: '未公開' })], quiet).length, 1);
  // 複数タグは最初の1つで決める
  const c = collect();
  assert.equal(selectRows([page({ id: 'a', category: ['AI creative', 'Web design'] })], { warn: c.warn })[0].category, 'ai');
  assert.match(c.list.join('\n'), /category が複数あります/);
});

test('schema: missing or mistyped properties are named; the gallery slots may be absent', () => {
  const schema = JSON.parse(readFileSync(join(fixture, 'data_source.json'), 'utf8'));
  // fixture は実DBの形: 公開状態は select、ギャラリーは cover-img(2) だけ（gallery-1 / gallery-2 は無い）
  const c = collect();
  assert.deepEqual(checkSchema(schema, { warn: c.warn }), { statusType: 'select', missing: ['gallery-1', 'gallery-2'] });
  assert.match(c.list.join('\n'), /gallery-1, gallery-2/);
  const without = (...names) => ({ properties: Object.fromEntries(Object.entries(schema.properties).filter(([k]) => !names.includes(k))) });
  const withProps = (extra) => ({ properties: { ...schema.properties, ...extra } });
  // gallery-1 / gallery-2 を作ってあれば何も言わない。cover-img(2) も未作成なら空扱いで止めない
  const full = collect();
  assert.deepEqual(checkSchema(withProps({ 'gallery-1': { type: 'files' }, 'gallery-2': { type: 'files' } }), { warn: full.warn }).missing, []);
  assert.deepEqual(full.list, []);
  assert.deepEqual(checkSchema(without('cover-img(2)'), { warn: () => {} }).missing, ['cover-img(2)', 'gallery-1', 'gallery-2']);
  assert.throws(() => checkSchema(withProps({ 'cover-img(2)': { type: 'url' } }), { warn: () => {} }), /「cover-img\(2\)」の型が url です/);
  // 公開状態は select だけ。status 型の DB は名指しで止める
  assert.throws(() => checkSchema(withProps({ 公開状態: { type: 'status' } }), { warn: () => {} }), /「公開状態」の型が status です（想定: select）/);
  assert.throws(() => checkSchema(without('slug', '公開状態'), { warn: () => {} }), /「公開状態」がありません、「slug」がありません|「slug」がありません/);
  assert.throws(() => checkSchema({ properties: { ...schema.properties, order: { type: 'rich_text' } } }, { warn: () => {} }), /「order」の型が rich_text です/);
  assert.throws(() => checkSchema({}, { warn: () => {} }), /プロパティ定義を取得できませんでした/);
});

// ---------- fixture → レコード ----------
test('records: the fixture becomes microCMS-shaped records in order, with imported images and rendered body', async () => {
  const src = mockSource(fixture);
  const store = createImageStore({ processImage: fixtureProcessor(fixture), password: PASSWORD });
  const asked = [];
  const c = collect();
  const records = await buildRecords({ pages: await src.pages(), children: (id) => { asked.push(id); return src.children(id); }, store, warn: c.warn });
  assert.deepEqual(records.map((r) => r.slug), ['beta-brand', 'alpha-site', 'secret-case', 'no-order']);
  assert.ok(records.every((r) => r.sample === false && r.featured === true));
  assert.deepEqual(records.map((r) => r.category), [['ai'], ['web'], ['uiux'], ['graphic']]);
  assert.deepEqual(records.map((r) => r.locked), [false, false, true, false]);

  const [beta, alpha] = records;
  assert.equal(beta.cover, null);
  assert.deepEqual(beta.gallery, []);
  assert.equal(beta.body, '');
  assert.equal(alpha.id, ALPHA);
  assert.match(alpha.cover.url, ASSET);
  assert.deepEqual([alpha.cover.width, alpha.cover.height], [1200, 800]);
  // cover-img(2) に入れた順（外部 URL の画像も同じく取り込む）
  assert.deepEqual(alpha.gallery.map((g) => [g.width, g.height]), [[750, 1500], [1600, 900]]);
  assert.ok(alpha.gallery.every((g) => ASSET.test(g.url)));
  assert.ok(alpha.body.startsWith('<h2>Overview</h2><p><strong>ALPHA_BODY_TEXT</strong> &amp; &lt;script&gt;alert(1)&lt;/script&gt; <a href="https://example.com/?a=1&amp;b=2" target="_blank">site</a>bad</p>'));
  assert.ok(alpha.body.includes('<ul><li>Item one<ol><li>Nested step</li></ol></li><li>Item two</li></ul>'));
  assert.match(alpha.body, /<figure><img src="\.\.\/\.\.\/assets\/works\/cms\/[0-9a-f]{32}\.svg" alt="Hero caption" width="1000" height="600"><figcaption>Hero caption<\/figcaption><\/figure>/);
  assert.ok(alpha.body.includes('<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe>'));
  assert.ok(alpha.body.endsWith('<p>Toggle title</p><p>Inside toggle</p>'));
  // 見出し1がある作品は、同じ本文をセクションにも組んで渡す（無い作品は null）
  assert.equal(alpha.bodySections.intro, '');
  assert.deepEqual(alpha.bodySections.sections.map((s) => s.heading), ['Overview']);
  assert.equal(alpha.bodySections.sections[0].html, alpha.body.replace('<h2>Overview</h2>', ''));
  assert.equal(beta.bodySections, null);
  assert.equal(records[2].bodySections, null);

  // 下書き・ゴミ箱の行、子ページの中身、元の（失効する）URL はどこにも入らない
  assert.doesNotMatch(JSON.stringify(records), /DRAFT_ONLY_TEXT|Draft Work|Trashed|CHILD_PAGE|spec\.pdf|files\.example\.test|javascript:/);
  assert.ok(!asked.includes(DRAFT));
  assert.ok(!asked.includes(CHILD_PAGE));
  assert.equal(store.size, 6);
  const warned = c.list.join('\n');
  assert.match(warned, /でない行を 2 件除外/);
  assert.match(warned, /「Alpha Site」: category が複数あります/);
  assert.match(warned, /order が空の行を末尾に並べました: No Order/);
  assert.match(warned, /「Alpha Site」: そのまま再現できないブロックがあります（toggle×1, file×1, child_page×1）/);
});

test('records: gallery is cover-img(2) → gallery-1 → gallery-2 with empty slots closed up', async () => {
  // 画像の幅を URL の番号にして、どの画像がどの位置に入ったかを見る
  const processImage = async (url) => ({ data: Buffer.from(url), width: Number(url.match(/(\d+)\.png$/)[1]), height: 1, ext: 'webp' });
  const store = createImageStore({ processImage, password: PASSWORD });
  const u = (n) => `https://files.example.test/g/${n}.png`;
  const pages = [
    // 実DBの形（STUDIO HOLIDAY 行）: cover-img＝PC、cover-img(2)＝SP。gallery-1 / gallery-2 は無い
    page({ id: 'real', slug: 'real', order: 1, props: { 'cover-img': files(u(10)), 'cover-img(2)': files(u(11)) } }),
    // 3つとも入っている
    page({ id: 'all', slug: 'all', order: 2, props: { 'cover-img(2)': files(u(21)), 'gallery-1': files(u(22), u(23)), 'gallery-2': files(u(24)) } }),
    // cover-img(2) が空 → gallery-1 が先頭に詰まる
    page({ id: 'gap', slug: 'gap', order: 3, props: { 'cover-img(2)': files(), 'gallery-1': files(u(32)), 'gallery-2': files(u(33)) } }),
    // cover-img(2) と gallery-2 だけ（gallery-1 はプロパティごと無い）
    page({ id: 'skip', slug: 'skip', order: 4, props: { 'cover-img(2)': files(u(41)), 'gallery-2': files(u(43)) } }),
    // どれも無い
    page({ id: 'none', slug: 'none', order: 5 }),
  ];
  const records = await buildRecords({ pages, children: async () => [], store, warn: () => {} });
  const widths = Object.fromEntries(records.map((r) => [r.slug, r.gallery.map((g) => g.width)]));
  assert.deepEqual(widths, { real: [11], all: [21, 22, 23, 24], gap: [32, 33], skip: [41, 43], none: [] });
  // cover は cover-img のまま。cover-img(2) は cover にはならない
  assert.equal(records[0].cover.width, 10);
  assert.equal(records[1].cover, null);
});

test('records: a locked work beyond the TOP limit is not imported at all', async () => {
  const src = mockSource(fixture);
  const store = createImageStore({ processImage: fixtureProcessor(fixture), password: PASSWORD });
  const asked = [];
  const c = collect();
  const records = await buildRecords({ pages: await src.pages(), children: (id) => { asked.push(id); return src.children(id); }, store, limit: 2, warn: c.warn });
  assert.deepEqual(records.map((r) => [r.slug, r.featured]), [['beta-brand', true], ['alpha-site', true], ['secret-case', false], ['no-order', false]]);
  assert.deepEqual([records[2].cover, records[2].gallery, records[2].body], [null, [], '']);
  assert.ok(!asked.includes(SECRET));
  assert.equal(store.size, 4);
  assert.match(c.list.join('\n'), /鍵付き作品「Secret Case」は TOP の表示上限（2件）の外/);
});

test('records: an image that cannot be imported stops the build and names the work', async () => {
  const src = mockSource(fixture);
  const store = createImageStore({ processImage: async () => { throw new Error('[notion] image download failed: HTTP 403'); }, password: PASSWORD });
  await assert.rejects(
    buildRecords({ pages: await src.pages(), children: src.children, store, warn: () => {} }),
    /「Alpha Site」の画像を取り込めませんでした（cover-img）: image download failed: HTTP 403/,
  );
});

test('loadNotionWorks: env decides the source; incomplete credentials are refused', async () => {
  await assert.rejects(loadNotionWorks({ NOTION_TOKEN: 'synthetic-test-only' }), /両方が必要です/);
  await assert.rejects(loadNotionWorks({ NOTION_DATABASE_ID: '0'.repeat(32) }), /両方が必要です/);
  const r = await loadNotionWorks({ NOTION_MOCK: fixture, WORKS_PASSWORD: PASSWORD }, { log: () => {}, warn: () => {} });
  assert.equal(r.records.length, 4);
  assert.equal(r.source, `notion-mock(${fixture})`);
  assert.equal(r.assets.leaked('<img src="https://prod-files-secure.s3.us-west-2.amazonaws.com/a/b.png?X-Amz-Signature=abc">'), true);
  assert.equal(r.assets.leaked('<img src="../../assets/works/cms/0123.webp"><a href="https://www.notion.so/some-page">x</a>'), false);
});

// ---------- 画像 ----------
test('images: file names are unguessable hashes; locked names depend on the password', async () => {
  let calls = 0;
  const processImage = async (url) => { calls++; return { data: Buffer.from(`bytes:${url}`), width: 10, height: 20, ext: 'webp' }; };
  const one = createImageStore({ processImage, password: 'pw-one' });
  const two = createImageStore({ processImage, password: 'pw-two' });
  const pub1 = await one.add({ url: 'https://x.test/a', slug: 'alpha', locked: false });
  const pub2 = await two.add({ url: 'https://x.test/a', slug: 'alpha', locked: false });
  const lock1 = await one.add({ url: 'https://x.test/a', slug: 'secret', locked: true });
  const lock2 = await two.add({ url: 'https://x.test/a', slug: 'secret', locked: true });
  for (const r of [pub1, lock1, lock2]) assert.match(r.url, /^assets\/works\/cms\/[0-9a-f]{32}\.webp$/);
  assert.deepEqual([pub1.width, pub1.height], [10, 20]);
  assert.equal(pub1.url, pub2.url); // 通常の作品は中身が同じなら同じ名前
  assert.notEqual(lock1.url, lock2.url); // 鍵付きはパスワードを変えると名前も変わる
  assert.notEqual(pub1.url, lock1.url);
  // 同じ画像を2回頼んでも取り込みは1回
  calls = 0;
  assert.deepEqual(await one.add({ url: 'https://x.test/a', slug: 'alpha', locked: false }), pub1);
  assert.equal(calls, 0);

  const dir = mkdtempSync(join(tmpdir(), 'octo-notion-assets-'));
  try {
    const cms = join(dir, 'assets/works/cms');
    mkdirSync(cms, { recursive: true });
    writeFileSync(join(cms, 'stale.webp'), 'old build');
    assert.equal(one.write(dir), 2);
    assert.deepEqual(readdirSync(cms).sort(), [pub1.url, lock1.url].map((u) => u.split('/').pop()).sort());
    assert.equal(readFileSync(join(cms, pub1.url.split('/').pop()), 'utf8'), 'bytes:https://x.test/a');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('images: downloads retry transient failures, give up on client errors, and never echo the URL', async () => {
  const url = 'https://files.example.test/private.png?X-Amz-Signature=SECRET_SIGNATURE';
  const wait = async () => {};
  await assert.rejects(download('http://files.example.test/a.png', { wait }), /https 以外/);
  let n = 0;
  const flaky = async () => (++n === 1 ? new Response('busy', { status: 503 }) : new Response(Buffer.from('ok-bytes')));
  assert.equal((await download(url, { fetchImpl: flaky, wait })).toString(), 'ok-bytes');
  assert.equal(n, 2);
  n = 0;
  const denied = async () => { n++; return new Response('expired', { status: 403 }); };
  await assert.rejects(download(url, { fetchImpl: denied, wait }), (error) => {
    assert.match(error.message, /image download failed: HTTP 403/);
    assert.doesNotMatch(error.message, /SECRET_SIGNATURE|files\.example\.test/);
    return true;
  });
  assert.equal(n, 1);
  n = 0;
  const down = async () => { n++; throw new Error('getaddrinfo private.detail'); };
  await assert.rejects(download(url, { fetchImpl: down, wait, retries: 2 }), /image download failed: network error$/);
  assert.equal(n, 3);
});

test('images: the leftover-URL pattern catches Notion file hosts only', () => {
  assert.match('https://prod-files-secure.s3.us-west-2.amazonaws.com/ws/id/a.png?X-Amz-Algorithm=AWS4&X-Amz-Signature=abc', NOTION_FILE_URL);
  assert.match('https://file.notion.so/f/f/ws/id/a.png?table=block', NOTION_FILE_URL);
  assert.match('https://cdn.example/a.png?x=1&amp;X-Amz-Signature=abc', NOTION_FILE_URL);
  assert.doesNotMatch('https://www.notion.so/some-page', NOTION_FILE_URL);
  assert.doesNotMatch('../../assets/works/cms/0123456789abcdef0123456789abcdef.webp', NOTION_FILE_URL);
});

// sharp は Notion の本番経路でだけ必要。入っていない環境（依存なしの CI・ローカル）ではこのテストだけ飛ばす
let sharp = null;
try { sharp = (await import('sharp')).default; } catch { /* not installed */ }
test('images: sharp converts to WebP, caps the width at 1800 and reports the converted size', { skip: sharp ? false : 'sharp is not installed' }, async () => {
  const make = (width, height) => sharp({ create: { width, height, channels: 3, background: '#336699' } }).png().toBuffer();
  const big = await make(2400, 1200);
  const small = await make(400, 300);
  const proc = sharpProcessor({ fetchImpl: async (url) => new Response(url.includes('big') ? big : small) });
  const a = await proc('https://files.example.test/big.png');
  assert.deepEqual([a.ext, a.width, a.height], ['webp', 1800, 900]);
  const meta = await sharp(a.data).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 1800, 900]);
  const b = await proc('https://files.example.test/small.png');
  assert.deepEqual([b.ext, b.width, b.height], ['webp', 400, 300]); // 小さい画像は拡大しない
  const broken = sharpProcessor({ fetchImpl: async () => new Response(Buffer.from('not an image')) });
  await assert.rejects(broken('https://files.example.test/x.png'), /image convert failed/);
});

// ---------- API クライアント（fetch を差し替えて検証） ----------
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
function fakeApi(responses) {
  const calls = [];
  const sleeps = [];
  let clock = 0;
  const client = createNotionClient({
    token: 'synthetic-test-token',
    fetchImpl: async (url, opts) => { calls.push({ url, opts }); const next = responses.shift(); if (!next) throw new Error('unexpected request'); return next(); },
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    now: () => clock,
    maxRetries: 2,
  });
  return { client, calls, sleeps };
}

test('client: sends the version and token, paginates queries and block children', async () => {
  const dsId = '0d5ac0de000040008000000000000001';
  const { client, calls } = fakeApi([
    () => json({ results: [{ id: 'p1' }], has_more: true, next_cursor: 'cursor-1' }),
    () => json({ results: [{ id: 'p2' }], has_more: false, next_cursor: null }),
    () => json({ results: [{ id: 'b1' }], has_more: true, next_cursor: 'cursor 2' }),
    () => json({ results: [{ id: 'b2' }], has_more: false, next_cursor: null }),
  ]);
  const filter = { property: '公開状態', select: { equals: '公開' } };
  assert.deepEqual(await client.query(dsId, { filter }), [{ id: 'p1' }, { id: 'p2' }]);
  assert.deepEqual(await client.children('abc'), [{ id: 'b1' }, { id: 'b2' }]);
  assert.equal(calls[0].url, `https://api.notion.com/v1/data_sources/${dsId}/query`);
  assert.equal(calls[0].opts.method, 'POST');
  assert.equal(calls[0].opts.headers['Notion-Version'], NOTION_VERSION);
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer synthetic-test-token');
  assert.equal(calls[0].opts.redirect, 'error');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { filter, page_size: 100 });
  assert.deepEqual(JSON.parse(calls[1].opts.body), { filter, page_size: 100, start_cursor: 'cursor-1' });
  assert.equal(calls[2].url, 'https://api.notion.com/v1/blocks/abc/children?page_size=100');
  assert.equal(calls[2].opts.method, 'GET');
  assert.equal(calls[2].opts.body, undefined);
  assert.equal(calls[3].url, 'https://api.notion.com/v1/blocks/abc/children?page_size=100&start_cursor=cursor%202');
});

test('client: requests are serialized at least 350ms apart, even when started together', async () => {
  const { client, sleeps } = fakeApi([() => json({ ok: 1 }), () => json({ ok: 2 }), () => json({ ok: 3 })]);
  const out = await Promise.all([client.dataSource('a'), client.dataSource('b'), client.dataSource('c')]);
  assert.deepEqual(out, [{ ok: 1 }, { ok: 2 }, { ok: 3 }]);
  assert.deepEqual(sleeps, [350, 350]);
});

test('client: 429 waits for Retry-After (or backs off) and retries; it gives up after the limit', async () => {
  const limited = (headers) => () => json({ object: 'error', status: 429, code: 'rate_limited', message: 'slow down' }, 429, headers);
  const a = fakeApi([limited({ 'Retry-After': '2' }), limited({}), () => json({ ok: true })]);
  assert.deepEqual(await a.client.dataSource('a'), { ok: true });
  assert.equal(a.calls.length, 3);
  assert.deepEqual(a.sleeps, [2000, 2000]); // Retry-After 2秒 → ヘッダ無しは 1s, 2s… の2回目
  const b = fakeApi([limited({}), limited({}), limited({})]);
  await assert.rejects(b.client.dataSource('a'), /^Error: \[notion\] data source: HTTP 429 rate_limited$/);
  assert.equal(b.calls.length, 3);
});

test('client: errors carry the status and Notion error code only', async () => {
  const { client } = fakeApi([() => json({ object: 'error', status: 404, code: 'object_not_found', message: 'PRIVATE_DETAIL about the workspace' }, 404)]);
  await assert.rejects(client.database('a'), (error) => {
    assert.match(error.message, /^\[notion\] database: HTTP 404 object_not_found（.*Connections/);
    assert.doesNotMatch(error.message, /PRIVATE_DETAIL|synthetic-test-token/);
    assert.equal(error.status, 404);
    return true;
  });
  const net = fakeApi([() => { throw new Error('private network detail'); }, () => { throw new Error('x'); }, () => { throw new Error('x'); }]);
  await assert.rejects(net.client.database('a'), /^Error: \[notion\] database: network error$/);
  const loop = fakeApi([() => json({ results: [], has_more: true, next_cursor: 'same' }), () => json({ results: [], has_more: true, next_cursor: 'same' })]);
  await assert.rejects(loop.client.children('a'), /incomplete pagination/);
});

test('live source: resolves the single data source of the database and queries published rows by order', async () => {
  const calls = [];
  const client = (dataSources) => ({
    database: async (id) => { calls.push(['database', id]); return { data_sources: dataSources }; },
    dataSource: async (id) => { calls.push(['dataSource', id]); return { properties: {} }; },
    query: async (id, body) => { calls.push(['query', id, body]); return []; },
    children: async (id) => { calls.push(['children', id]); return []; },
  });
  const ds = '0d5ac0de000040008000000000000001';
  const src = liveSource({ client: client([{ id: '0d5ac0de-0000-4000-8000-000000000001', name: 'works' }]), databaseId: 'ABCDEFAB-CDEF-4BCD-8BCD-ABCDEFABCDEF' });
  await src.schema();
  await src.pages();
  await src.children(ALPHA);
  assert.deepEqual(calls, [
    ['database', 'abcdefabcdef4bcd8bcdabcdefabcdef'],
    ['dataSource', ds],
    ['query', ds, { filter: { property: '公開状態', select: { equals: '公開' } }, sorts: [{ property: 'order', direction: 'ascending' }] }],
    ['children', ALPHA.replace(/-/g, '')],
  ]);
  // データソースが1つに決まらないときは推測しない
  await assert.rejects(liveSource({ client: client([{ id: ds }, { id: ds }]), databaseId: ds }).schema(), /データソースが 2 件/);
  // データソース ID を直接渡したときは database を取りに行かない
  calls.length = 0;
  await liveSource({ client: client([]), dataSourceId: ds }).schema();
  assert.deepEqual(calls, [['dataSource', ds]]);
  assert.throws(() => liveSource({ client: client([]), databaseId: 'https://www.notion.so/workspace/works' }), /32桁のID/);
  assert.equal(notionId('0D5AC0DE-0000-4000-8000-000000000001', 'x'), ds);
});

// ---------- ビルド全体（NOTION_MOCK） ----------
function build(env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'octo-notion-build-'));
  try {
    const site = join(dir, '_site-source');
    // node_modules（sharp）は複製しない。モック経路は sharp なしで組めることの確認も兼ねる
    cpSync(source, site, { recursive: true, filter: (src) => !src.split(sep).includes('node_modules') });
    // 複製元に残っている過去のビルド結果を、今回の出力と取り違えない
    rmSync(join(site, 'public/works'), { recursive: true, force: true });
    rmSync(join(site, 'public/index.html'), { force: true });
    rmSync(join(site, 'public/assets/works/cms'), { recursive: true, force: true });
    const run = spawnSync(process.execPath, [join(site, 'build.mjs')], {
      encoding: 'utf8', env: { PATH: process.env.PATH, NOTION_MOCK: fixture, WORKS_PASSWORD: PASSWORD, ...env },
    });
    const pub = join(site, 'public');
    const pages = new Map(readdirSync(pub, { recursive: true })
      .map((f) => String(f).split(sep).join('/'))
      .filter((f) => f.endsWith('.html'))
      .map((f) => [f, readFileSync(join(pub, f), 'utf8')]));
    const cms = join(pub, 'assets/works/cms');
    const assets = existsSync(cms) ? readdirSync(cms).sort() : [];
    return { status: run.status, stdout: run.stdout, stderr: run.stderr, pages, assets, read: (p) => pages.get(p) ?? null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const assetNames = (html) => [...html.matchAll(/assets\/works\/cms\/([0-9a-f]{32}\.svg)/g)].map((m) => m[1]);

test('build: a Notion mock builds the whole site from published rows with self-hosted images', () => {
  const r = build();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /built from notion-mock\(/);
  const home = r.read('index.html');
  // TOP は order 順（order が空の行は末尾）。下書き・ゴミ箱の行はどのページにも出ない
  const at = ['beta-brand', 'alpha-site', 'secret-case', 'no-order'].map((s) => home.indexOf(`data-slug="${s}"`));
  assert.ok(at.every((i) => i >= 0) && at.every((i, k) => !k || at[k - 1] < i), `TOP order: ${at}`);
  for (const [path, html] of r.pages) {
    assert.doesNotMatch(html, /Draft Work|draft-work|DRAFT_ONLY_TEXT|Trashed Work|trashed-work|Sample project|files\.example\.test|CHILD_PAGE/, path);
  }
  assert.equal(r.read('works/draft-work/index.html'), null);

  // cover / gallery は自前アセット（寸法つき・crossorigin なし）。cover-img(2) の1枚目＝TOP のスマホ画面。
  // 詳細では cover と横並び（.work-hero の .work-phone。以前はギャラリー先頭の全幅 g-wide だった）
  const alpha = r.read('works/alpha-site/index.html');
  assert.match(alpha, /class="ht work-cover"[^>]*>\s*<img src="\.\.\/\.\.\/assets\/works\/cms\/[0-9a-f]{32}\.svg" alt="Alpha Site cover" width="1200" height="800" fetchpriority="high"/);
  assert.match(alpha, /<meta property="og:image" content="https?:\/\/[^"]+\/assets\/works\/cms\/[0-9a-f]{32}\.svg">/);
  const wide = alpha.match(/class="ht work-phone"[^>]*>\s*<img src="\.\.\/\.\.\/(assets\/works\/cms\/[0-9a-f]{32}\.svg)" alt="Alpha Site image 1" width="750" height="1500"/);
  assert.ok(wide, 'cover-img(2) is the first gallery image, next to the cover');
  assert.match(alpha, /class="ht g-narrow"[^>]*>\s*<img src="\.\.\/\.\.\/assets\/works\/cms\/[0-9a-f]{32}\.svg" alt="Alpha Site image 2" width="1600" height="900"/);
  const slot = home.match(/<li class="wk-slot" data-slug="alpha-site" data-kind="web" data-cover="assets\/works\/cms\/[0-9a-f]{32}\.svg" data-cw="1200" data-ch="800" data-phone="(assets\/works\/cms\/[0-9a-f]{32}\.svg)"/);
  assert.ok(slot, 'TOP slot carries the cover and the phone screen');
  assert.equal(slot[1], wide[1]);

  // 本文はブロックから組んだ HTML が既存のサニタイズを通って出る。見出し1がある作品は専用ページと同じ .work-sec（番号つき見出し＋本文）
  assert.doesNotMatch(alpha, /class="work-rich"/);
  assert.equal((alpha.match(/<section class="work-sec">/g) || []).length, 1);
  assert.match(alpha, /<section class="work-sec">\s*<h2 class="mono"><span>01<\/span><span>Overview<\/span><\/h2>\s*<p><strong>ALPHA_BODY_TEXT<\/strong> &amp; &lt;script&gt;alert\(1\)&lt;\/script&gt; <a href="https:\/\/example\.com\/\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">site<\/a>bad<\/p>/);
  assert.match(alpha, /<ul><li>Item one<ol><li>Nested step<\/li><\/ol><\/li><li>Item two<\/li><\/ul>/);
  assert.match(alpha, /<figure><img src="\.\.\/\.\.\/assets\/works\/cms\/[0-9a-f]{32}\.svg" alt="Hero caption" width="1000" height="600" loading="lazy" decoding="async"><figcaption>Hero caption<\/figcaption><\/figure>/);
  assert.match(alpha, /class="rt-embed"><iframe src="https:\/\/www\.youtube-nocookie\.com\/embed\/abcdefghijk"/);
  assert.doesNotMatch(alpha, /<script>alert|javascript:/);
  // cover も本文も無い作品はこれまでどおり題名だけで組める
  assert.doesNotMatch(r.read('works/beta-brand/index.html'), /class="ht work-cover"|class="work-body"|undefined|src="null/);

  // 鍵付き: ページにも TOP にも本文・画像の URL は平文で出ない。解錠すると自前アセットで表示される
  const locked = r.read('works/secret-case/index.html');
  assert.ok(locked, 'the locked work has its page');
  assert.doesNotMatch(locked, /SECRET_NOTION_BODY|works\/cms\//);
  const detail = decodeLocked(locked.match(/data-salt="secret-case" data-lock="([^"]+)"/)[1], PASSWORD, 'secret-case');
  assert.match(detail, /UI\/UX Design/);
  assert.match(detail, /class="lk-fig lk-cover"><img src="\.\.\/\.\.\/assets\/works\/cms\/[0-9a-f]{32}\.svg" alt="Secret Case cover" width="1200" height="900"/);
  assert.match(detail, /SECRET_NOTION_BODY/);
  // 見出し1の無い本文は従来どおりフラットな .work-rich
  assert.match(detail, /<div class="work-rich"><p>[^<]*SECRET_NOTION_BODY/);
  assert.doesNotMatch(detail, /class="work-sec"/);
  assert.match(detail, /<img src="\.\.\/\.\.\/assets\/works\/cms\/[0-9a-f]{32}\.svg" alt="" width="640" height="480"/);
  const secretAssets = assetNames(detail);
  assert.equal(new Set(secretAssets).size, 2);
  for (const name of secretAssets) for (const [path, html] of r.pages) assert.ok(!html.includes(name), `${path} must not reveal a locked image`);

  // 書き出された画像は参照されているものと一致し、名前から作品を推測できない
  const referenced = new Set([...[...r.pages.values()].flatMap(assetNames), ...secretAssets]);
  assert.deepEqual(r.assets, [...referenced].sort());
  assert.equal(r.assets.length, 6);
  assert.ok(r.assets.every((name) => /^[0-9a-f]{32}\.svg$/.test(name)));
});

test('build: a locked work with heading_1 shows the same .work-sec structure after unlocking (intro first, numbered sections)', () => {
  // fixture は書き換えず、複製した方の鍵付き作品の本文にだけ見出し1を足す
  const dir = mkdtempSync(join(tmpdir(), 'octo-notion-mock-'));
  try {
    cpSync(fixture, dir, { recursive: true });
    const f = join(dir, `blocks/${SECRET}.json`);
    const data = JSON.parse(readFileSync(f, 'utf8'));
    const [intro, image] = data.results;
    const head = (id, s) => ({ object: 'block', id, type: 'heading_1', has_children: false, in_trash: false, heading_1: { rich_text: [t(s)], is_toggleable: false } });
    const p = (id, s) => ({ object: 'block', id, type: 'paragraph', has_children: false, in_trash: false, paragraph: { rich_text: [t(s)] } });
    data.results = [intro, head('b0000000-0000-4000-8000-000000000011', 'Problem'), image, head('b0000000-0000-4000-8000-000000000012', 'Result'), p('b0000000-0000-4000-8000-000000000013', 'SECRET_RESULT')];
    writeFileSync(f, JSON.stringify(data));
    const r = build({ NOTION_MOCK: dir });
    assert.equal(r.status, 0, r.stderr);
    const locked = r.read('works/secret-case/index.html');
    assert.doesNotMatch(locked, /SECRET_NOTION_BODY|SECRET_RESULT|Problem|works\/cms\//);
    const detail = decodeLocked(locked.match(/data-salt="secret-case" data-lock="([^"]+)"/)[1], PASSWORD, 'secret-case');
    assert.match(detail, /<div class="work-rich"><p>SECRET_NOTION_BODY<\/p><\/div>\s*<section class="work-sec">\s*<h2 class="mono"><span>01<\/span><span>Problem<\/span><\/h2>\s*<figure><img src="\.\.\/\.\.\/assets\/works\/cms\/[0-9a-f]{32}\.svg"[^>]*><\/figure>\s*<\/section>\s*<section class="work-sec">\s*<h2 class="mono"><span>02<\/span><span>Result<\/span><\/h2>\s*<p>SECRET_RESULT<\/p>\s*<\/section>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('build: WORKS_TOP_LIMIT caps the TOP; a locked work beyond it leaves no page and no files', () => {
  const r = build({ WORKS_TOP_LIMIT: '2' });
  assert.equal(r.status, 0, r.stderr);
  const home = r.read('index.html');
  assert.match(home, /data-slug="beta-brand"/);
  assert.match(home, /data-slug="alpha-site"/);
  assert.doesNotMatch(home, /secret-case|Secret Case|data-slug="no-order"/);
  // TOP から外れた通常の作品は、Works 一覧と詳細には残る
  assert.match(r.read('works/index.html'), /works\/no-order\//);
  assert.ok(r.read('works/no-order/index.html'));
  assert.equal(r.read('works/secret-case/index.html'), null);
  assert.equal(r.assets.length, 4);
  assert.match(r.stderr, /TOP の表示上限（2件）の外/);
});

test('build: the publication guard still runs first; nothing is written when it fails', () => {
  const ok = build({ CMS_PUBLISH: 'true' });
  assert.equal(ok.status, 0, ok.stderr);
  const blocked = build({ CMS_PUBLISH: 'true', WORKS_PASSWORD: '' });
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /WORKS_PASSWORD is required for locked works/);
  assert.equal(blocked.read('index.html'), null);
  assert.deepEqual(blocked.assets, []);
});

test('build: ambiguous or incomplete source settings are refused', () => {
  const both = build({ MICROCMS_MOCK: fixture });
  assert.equal(both.status, 1);
  assert.match(both.stderr, /microCMS と Notion の設定が両方あります/);
  assert.equal(both.read('index.html'), null);
  const half = build({ NOTION_MOCK: '', NOTION_TOKEN: 'synthetic-test-only' });
  assert.equal(half.status, 1);
  assert.match(half.stderr, /both NOTION_TOKEN and NOTION_DATABASE_ID/);
  assert.equal(half.read('index.html'), null);
});
