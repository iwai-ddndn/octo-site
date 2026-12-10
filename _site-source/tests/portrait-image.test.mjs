// SP で本文の縦長画像を 60% 幅・中央寄せにする（.impl-brief/sp-portrait-image.md 案B）。
// 判定は rich-text.mjs（全経路の本文が通る）で width/height 属性から is-portrait を付け、見た目は site.css の SP ルールが担う。
// ギャラリー枠（.work-gallery）も同じ isPortrait で build.mjs が img に印を付け、SP では figure ごと 60%・中央に絞る
// （.impl-brief/sp-portrait-gallery.md）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { richText, isPortrait } from '../src/rich-text.mjs';
import { renderBlocks } from '../src/notion-blocks.mjs';
import { decodeLocked } from '../public/assets/js/works-lock.js';

const source = fileURLToPath(new URL('../', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/notion', import.meta.url));
const css = readFileSync(new URL('../public/assets/css/site.css', import.meta.url), 'utf8');
const PASSWORD = 'synthetic-test-password';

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

test('site.css: the SP portrait rules are scoped to body images (.work-rich / .work-sec) and the gallery', () => {
  const rules = [...css.matchAll(/@media \(max-width: 760px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).filter((b) => b.includes('is-portrait'));
  assert.equal(rules.length, 1);
  const block = rules[0];
  assert.match(block, /:is\(\.work-rich, \.work-sec\) img\.is-portrait \{ display: block; width: 60%; margin-inline: auto; \}/);
  assert.match(block, /:is\(\.work-rich, \.work-sec\) figure:has\(> img\.is-portrait\) \{ width: 60%; margin-inline: auto; \}/);
  assert.match(block, /figure:has\(> img\.is-portrait\) > img\.is-portrait \{ width: 100%; \}/);
  // ギャラリーは figure ごと絞る（網点の canvas・背景も figure に追従）。grid-column は触らない
  assert.match(block, /\n {2}\.work-gallery > figure:has\(> img\.is-portrait\) \{ width: 60%; margin-inline: auto; \}/);
  // cover の横に置く1枚目（.work-hero。SP では縦に積む）も同じく figure ごと絞る
  assert.match(block, /\n {2}\.work-hero > figure:has\(> img\.is-portrait\) \{ width: 60%; margin-inline: auto; \}/);
  assert.doesNotMatch(block, /object-fit|aspect-ratio|height:|grid-column/); // 切り取らない・高さを固定しない・列配置を変えない
  // is-portrait を使うセレクタは本文（.work-rich / .work-sec）・ギャラリー（.work-gallery）・cover 横の1枚目（.work-hero）の中だけ
  for (const line of block.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => l.includes('is-portrait'))) {
    assert.match(line.trim(), /^(:is\(\.work-rich, \.work-sec\)|\.work-gallery >|\.work-hero >) /, line);
  }
  // SP ブロックの外で is-portrait を使うのは、下の PC ブロック（min-width: 761px）だけ
  const count = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').split('is-portrait').length - 1;
  const pc = [...css.matchAll(/@media \(min-width: 761px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).filter((b) => b.includes('is-portrait'));
  assert.equal(pc.length, 1);
  assert.equal(count(css), count(block) + count(pc[0]));
});

// PC にも縦長画像のルールを足した。それまでは「PC は全幅のまま」が前提で、
// 上のテストは PC に is-portrait が無いことを確かめていた。PC では高さを画面内に抑え、幅は縦横比なりに縮める
test('site.css: PC caps portrait images to the viewport height without cropping; normal detail only, not the locked page', () => {
  const pc = [...css.matchAll(/@media \(min-width: 761px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).find((b) => b.includes('is-portrait'));
  assert.match(pc, /\.work:not\(\.lk\) :is\(\.work-sec, \.work-gallery\) > figure > img\.is-portrait \{ width: auto; max-width: 100%; height: min\(100svh - var\(--hd\) - var\(--g\) \* 2, 85vw\); object-fit: contain; \}/);
  assert.match(pc, /\.work:not\(\.lk\) :is\(\.work-sec, \.work-gallery\) > figure:has\(> img\.is-portrait\) \{ width: fit-content; max-width: 100%; \}/);
  assert.match(pc, /\.work:not\(\.lk\) \.work-gallery > figure:has\(> img\.is-portrait\) \{ justify-self: center; \}/); // ギャラリーは中央
  assert.match(pc, /\.work:not\(\.lk\) \.work-sec > figure:has\(> img\.is-portrait\) \{ justify-self: start; \}/); // 本文は段落と同じ左端
  assert.doesNotMatch(pc, /object-fit: (?!contain)|aspect-ratio|grid-column/); // 切り取らない（contain だけ）・列配置は変えない
  for (const line of pc.split('\n').filter((l) => l.includes('is-portrait'))) assert.match(line.trim(), /^\.work:not\(\.lk\) /, line);
  // 本文セクションの画像は右カラム全体（4 / span 9）、段落は従来の 4 / span 6
  assert.match(css, /\n\.work:not\(\.lk\) \.work-sec > :is\(figure, \.rt-embed\) \{ grid-column: 4 \/ span 9; \}/);
  assert.match(css, /\n\.work-sec p \{ grid-column: 4 \/ span 6;/);
});

test('build (NOTION_MOCK): portrait body image in .work-sec and portrait gallery image are marked; cover / landscape gallery / TOP are not', () => {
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
    rmSync(join(site, 'public/index.html'), { force: true });
    const run = spawnSync(process.execPath, [join(site, 'build.mjs')], {
      encoding: 'utf8', env: { PATH: process.env.PATH, NOTION_MOCK: fx, WORKS_PASSWORD: PASSWORD },
    });
    assert.equal(run.status, 0, run.stderr);
    const alpha = readFileSync(join(site, 'public/works/alpha-site/index.html'), 'utf8');
    // 本文の縦長画像はセクション（.work-sec）内の figure に入り、印が付く。キャプションは同じ figure の中
    assert.match(alpha, /<section class="work-sec">[\s\S]*?<figure><img src="\.\.\/\.\.\/assets\/works\/cms\/[0-9a-f]{32}\.svg" alt="Phone caption" width="1178" height="2554" class="is-portrait" loading="lazy" decoding="async"><figcaption>Phone caption<\/figcaption><\/figure>/);
    // 横長の本文画像には付かない
    assert.match(alpha, /alt="Hero caption" width="1000" height="600" loading="lazy"/);
    // ギャラリー: 1枚目（750×1500 の縦長＝SP 画面）に印。1枚目は cover と横並びの .work-hero に（.work-phone、
    // 縦横比を --ratio、高さをそろえる flex-grow を --fg で持つ）、2枚目以降は本文の後ろの .work-gallery に分かれる
    // （以前はどちらも本文の後ろの1つの .work-gallery で、1枚目は全幅の g-wide だった）
    const hero = alpha.match(/<div class="work-hero">[\s\S]*?<\/div>/)[0];
    const gallery = alpha.match(/<div class="work-gallery">[\s\S]*?<\/div>/)[0];
    assert.ok(alpha.indexOf(hero) < alpha.indexOf('class="work-body"') && alpha.indexOf('class="work-body"') < alpha.indexOf(gallery));
    assert.ok(hero.indexOf('work-cover') < hero.indexOf('work-phone'));
    assert.match(hero, /<figure class="ht work-phone" data-preset="photo" data-fx="soft" style="--ratio:750\/1500;--fg:0\.5000">\s*<img src="\.\.\/\.\.\/assets\/works\/cms\/[0-9a-f]{32}\.svg" alt="Alpha Site image 1" width="750" height="1500" class="is-portrait" loading="lazy" decoding="async">/);
    assert.equal((hero.match(/<figure/g) || []).length, 2);
    // 2枚目（1600×900 の横長, g-narrow）には付かない
    assert.match(gallery, /<figure class="ht g-narrow" data-preset="photo" data-fx="soft">\s*<img src="[^"]+" alt="Alpha Site image 2" width="1600" height="900" loading="lazy" decoding="async">/);
    assert.doesNotMatch(gallery, /is-portrait|Alpha Site image 1/);
    // cover（1200×800）は本文でもギャラリーでもないので印なし。ページ全体で本文1＋ギャラリー1
    assert.match(alpha, /alt="Alpha Site cover" width="1200" height="800" fetchpriority="high"/);
    assert.equal((alpha.match(/is-portrait/g) || []).length, 2);
    // TOP の 3D（スマホ画面に gallery[0] を使う）には印を付けない
    assert.doesNotMatch(readFileSync(join(site, 'public/index.html'), 'utf8'), /is-portrait/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('build (MICROCMS_MOCK): the locked page gallery marks portrait images the same way, after decoding', () => {
  const dir = mkdtempSync(join(tmpdir(), 'octo-portrait-locked-'));
  try {
    const site = join(dir, '_site-source');
    cpSync(source, site, { recursive: true, filter: (src) => !src.split(sep).includes('node_modules') });
    rmSync(join(site, 'public/works'), { recursive: true, force: true });
    const mock = join(dir, 'mock');
    mkdirSync(mock);
    const img = (name, w, h) => ({ url: `https://images.microcms-assets.io/assets/${name}.png`, width: w, height: h });
    const contents = [
      { id: 'open-work', title: 'Open Work', category: ['web'] },
      { id: 'secret-work', title: 'Secret Work', category: ['uiux'], locked: true,
        cover: img('secret-cover', 1178, 2554), gallery: [img('secret-g1', 1200, 800), img('secret-g2', 1178, 2554)] },
    ];
    writeFileSync(join(mock, 'works.json'), JSON.stringify({ contents, totalCount: contents.length }));
    const run = spawnSync(process.execPath, [join(site, 'build.mjs')], {
      encoding: 'utf8', env: { PATH: process.env.PATH, MICROCMS_MOCK: mock, WORKS_PASSWORD: PASSWORD },
    });
    assert.equal(run.status, 0, run.stderr);
    const page = readFileSync(join(site, 'public/works/secret-work/index.html'), 'utf8');
    assert.doesNotMatch(page, /is-portrait/); // 平文側には何も出ない
    const detail = decodeLocked(page.match(/data-salt="secret-work" data-lock="([^"]+)"/)[1], PASSWORD, 'secret-work');
    // ギャラリーの縦長（g-narrow の2枚目）だけに印。横長の1枚目と、縦長でも cover には付かない
    // microCMS の画像は外部 URL（?fm=webp… 付き）のまま
    assert.match(detail, /<figure class="lk-fig g-narrow"><img src="[^"]+secret-g2\.png[^"]*" alt="Secret Work image 2" width="1178" height="2554" class="is-portrait" loading="lazy" decoding="async"><\/figure>/);
    assert.match(detail, /<figure class="lk-fig g-wide"><img src="[^"]+secret-g1\.png[^"]*" alt="Secret Work image 1" width="1200" height="800" loading="lazy"/);
    assert.match(detail, /<figure class="lk-fig lk-cover"><img src="[^"]+secret-cover\.png[^"]*" alt="Secret Work cover" width="1178" height="2554" loading="lazy"/);
    assert.equal((detail.match(/is-portrait/g) || []).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
