// SP で本文の縦長画像を 60% 幅・中央寄せにする（.impl-brief/sp-portrait-image.md 案B）。
// 判定は rich-text.mjs（全経路の本文が通る）で width/height 属性から is-portrait を付け、見た目は site.css の SP ルールが担う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { richText, isPortrait } from '../src/rich-text.mjs';
import { renderBlocks } from '../src/notion-blocks.mjs';

const source = fileURLToPath(new URL('../', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/notion', import.meta.url));
const css = readFileSync(new URL('../public/assets/css/site.css', import.meta.url), 'utf8');

test('isPortrait: height/width >= 1.25 only, and only with valid numeric dimensions', () => {
  assert.equal(isPortrait(1178, 2554), true); // studio-holiday のスマホ画面（約 0.46）
  assert.equal(isPortrait('800', '1000'), true); // ちょうど 4:5 は縦長扱い
  assert.equal(isPortrait(801, 1000), false); // 4:5 よりわずかに横寄り
  assert.equal(isPortrait(1000, 1000), false);
  assert.equal(isPortrait(1600, 900), false);
  for (const [w, h] of [[undefined, 2000], [1000, undefined], [0, 2000], ['', ''], ['10px', '30'], [-1, 30], ['100000', '200000']]) {
    assert.equal(isPortrait(w, h), false, `${w}x${h}`);
  }
});

test('richText (microCMS / local body): portrait images get is-portrait, others stay as before', () => {
  assert.equal(
    richText('<figure><img src="https://images.microcms-assets.io/a.png" alt="" width="1178" height="2554"><figcaption>SP</figcaption></figure>'),
    '<figure><img src="https://images.microcms-assets.io/a.png" alt="" width="1178" height="2554" class="is-portrait" loading="lazy" decoding="async"><figcaption>SP</figcaption></figure>');
  assert.equal(richText('<p><img src="a.png" width="1600" height="900"></p>'),
    '<p><img src="a.png" width="1600" height="900" alt="" loading="lazy" decoding="async"></p>');
  // 寸法が無い画像は判定できないので印なし（従来どおり全幅）
  assert.doesNotMatch(richText('<img src="a.png">'), /is-portrait/);
  // 入力側の class は許可していない（編集者が印を付けたり別のクラスを入れたりはできない）
  assert.doesNotMatch(richText('<img src="a.png" class="is-portrait x" width="1600" height="900">'), /class=/);
});

test('Notion body: image blocks carry dimensions, so portrait images are marked after richText', () => {
  const images = new Map([['p', { url: 'assets/works/cms/p.webp', width: 1178, height: 2554 }], ['l', { url: 'assets/works/cms/l.webp', width: 1000, height: 600 }]]);
  const img = (id) => ({ id, type: 'image', image: { caption: [] } });
  const html = richText(renderBlocks([img('p'), img('l')], { images }));
  assert.match(html, /<img src="\.\.\/\.\.\/assets\/works\/cms\/p\.webp" alt="" width="1178" height="2554" class="is-portrait"/);
  assert.match(html, /<img src="\.\.\/\.\.\/assets\/works\/cms\/l\.webp" alt="" width="1000" height="600" loading/);
});

test('site.css: the portrait rule is SP-only and scoped to body images (.work-rich / .work-sec)', () => {
  const rules = [...css.matchAll(/@media \(max-width: 760px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).filter((b) => b.includes('is-portrait'));
  assert.equal(rules.length, 1);
  const block = rules[0];
  assert.match(block, /:is\(\.work-rich, \.work-sec\) img\.is-portrait \{ display: block; width: 60%; margin-inline: auto; \}/);
  assert.match(block, /:is\(\.work-rich, \.work-sec\) figure:has\(> img\.is-portrait\) \{ width: 60%; margin-inline: auto; \}/);
  assert.match(block, /figure:has\(> img\.is-portrait\) > img\.is-portrait \{ width: 100%; \}/);
  assert.doesNotMatch(block, /object-fit|aspect-ratio|height:/); // 切り取らない・高さを固定しない
  // SP ブロックの外（PC）には is-portrait の指定が無い
  const count = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').split('is-portrait').length - 1;
  assert.equal(count(css), count(block));
});

test('build (NOTION_MOCK): a studio-holiday-like portrait body image is marked inside .work-sec; cover/gallery are not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'octo-portrait-'));
  try {
    // フィクスチャを複製して、alpha の本文（見出し1でセクション化される）に 1178×2554 の画像を1枚足す
    const fx = join(dir, 'fixture');
    cpSync(fixture, fx, { recursive: true });
    const blocksPath = join(fx, 'blocks/11111111-1111-4111-8111-111111111111.json');
    const blocks = JSON.parse(readFileSync(blocksPath, 'utf8'));
    const at = blocks.results.findIndex((b) => b.id === 'a0000000-0000-4000-8000-000000000005');
    blocks.results.splice(at + 1, 0, {
      object: 'block', id: 'a0000000-0000-4000-8000-0000000000aa', type: 'image', has_children: false, in_trash: false,
      image: { type: 'file', file: { url: 'https://files.example.test/notion/alpha-portrait.png', expiry_time: '2026-12-06T10:00:00.000Z' },
        caption: [{ type: 'text', text: { content: 'Phone caption', link: null }, plain_text: 'Phone caption', href: null }] },
    });
    writeFileSync(blocksPath, JSON.stringify(blocks));
    const imagesPath = join(fx, 'images.json');
    const imgs = JSON.parse(readFileSync(imagesPath, 'utf8'));
    imgs['https://files.example.test/notion/alpha-portrait.png'] = { file: 'files/alpha-phone.svg', width: 1178, height: 2554 };
    writeFileSync(imagesPath, JSON.stringify(imgs));

    const site = join(dir, '_site-source');
    cpSync(source, site, { recursive: true, filter: (src) => !src.split(sep).includes('node_modules') });
    rmSync(join(site, 'public/works'), { recursive: true, force: true });
    const run = spawnSync(process.execPath, [join(site, 'build.mjs')], {
      encoding: 'utf8', env: { PATH: process.env.PATH, NOTION_MOCK: fx, WORKS_PASSWORD: 'synthetic-test-password' },
    });
    assert.equal(run.status, 0, run.stderr);
    const alpha = readFileSync(join(site, 'public/works/alpha-site/index.html'), 'utf8');
    // 本文の縦長画像はセクション（.work-sec）内の figure に入り、印が付く。キャプションは同じ figure の中
    assert.match(alpha, /<section class="work-sec">[\s\S]*?<figure><img src="\.\.\/\.\.\/assets\/works\/cms\/[0-9a-f]{32}\.svg" alt="Phone caption" width="1178" height="2554" class="is-portrait" loading="lazy" decoding="async"><figcaption>Phone caption<\/figcaption><\/figure>/);
    // 横長の本文画像には付かない
    assert.match(alpha, /alt="Hero caption" width="1000" height="600" loading="lazy"/);
    // cover・gallery（gallery の1枚目は 750×1500 の縦長）は本文ではないので印なし
    assert.equal((alpha.match(/is-portrait/g) || []).length, 1);
    assert.match(alpha, /alt="Alpha Site image 1" width="750" height="1500"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
