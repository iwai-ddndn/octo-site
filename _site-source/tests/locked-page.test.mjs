// 鍵付き作品（locked）の専用ページ works/<slug>/ の生成の検証。認証情報もブラウザも要らない。
//   node --test _site-source/tests/locked-page.test.mjs
// _site-source を一時ディレクトリへ複製し、microCMS 形式のモック（MICROCMS_MOCK）からビルドして出力を読む。
// 元の public/ は書き換えない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, writeFileSync, readFileSync, readdirSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decodeLocked } from '../public/assets/js/works-lock.js';

const source = fileURLToPath(new URL('../', import.meta.url));
const PASSWORD = 'synthetic-test-password';
const img = (name, w, h) => ({ url: `https://images.microcms-assets.io/assets/${name}.png`, width: w, height: h });
const open = { id: 'open-work', title: 'Open Work', category: ['web'] };
const secret = {
  id: 'secret-work', title: 'Secret Work', category: ['uiux'], locked: true,
  cover: img('secret-cover', 1200, 800), gallery: [img('secret-g1', 750, 1500), img('secret-g2', 1200, 800)],
  lead: 'SECRET_LEAD_TEXT', body: '<p>SECRET_BODY_TEXT</p>',
};

function build(contents, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'octo-locked-page-'));
  try {
    const site = join(dir, '_site-source');
    cpSync(source, site, { recursive: true });
    // 複製元に残っている過去のビルド結果を、今回の出力と取り違えない
    rmSync(join(site, 'public/works'), { recursive: true, force: true });
    rmSync(join(site, 'public/index.html'), { force: true });
    const mock = join(dir, 'mock');
    mkdirSync(mock);
    writeFileSync(join(mock, 'works.json'), JSON.stringify({ contents, totalCount: contents.length }));
    const run = spawnSync(process.execPath, [join(site, 'build.mjs')], {
      encoding: 'utf8', env: { PATH: process.env.PATH, MICROCMS_MOCK: mock, WORKS_PASSWORD: PASSWORD, ...env },
    });
    // 出力は一時ディレクトリを消す前（finally より前）に読み切る。後から読むと必ず「無い」になり、
    // 「生成されない」ことの検証も中身を見ないまま通ってしまう
    const pub = join(site, 'public');
    const pages = new Map(readdirSync(pub, { recursive: true })
      .map((f) => String(f).split(sep).join('/'))
      .filter((f) => f.endsWith('.html'))
      .map((f) => [f, readFileSync(join(pub, f), 'utf8')]));
    const read = (p) => pages.get(p) ?? null;
    return { status: run.status, stderr: run.stderr, read };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const payloadOf = (page, slug) => page.match(new RegExp(`data-salt="${slug}" data-lock="([^"]+)"`))[1];

test('a locked work gets its own page with a password form and only encoded content', () => {
  const r = build([open, secret]);
  assert.equal(r.status, 0, r.stderr);
  const page = r.read('works/secret-work/index.html');
  assert.ok(page, 'works/secret-work/index.html is generated');
  // 平文で出るのは題名だけ。本文・カテゴリ・画像の URL は出ない（説明文・OG画像にも）
  assert.match(page, /<h1 class="work-title">/);
  assert.match(page, /<title>Secret Work \| octo<\/title>/);
  assert.doesNotMatch(page, /SECRET_LEAD_TEXT|SECRET_BODY_TEXT|secret-cover|secret-g1|secret-g2/);
  // カテゴリ名はお問い合わせパネルの選択肢としてどのページにもあるので、作品の記事部分だけを見る
  const article = page.match(/<article class="work lk"[\s\S]*?<\/article>/)[0];
  assert.doesNotMatch(article, /UI\/UX Design|<dt>Service<\/dt>/);
  assert.match(page, /<meta property="og:image" content="[^"]*assets\/img\/og\.png">/);
  assert.match(page, /<meta name="robots" content="noindex, nofollow">/);
  // パスワード入力はページ内のフォーム。ボタンはサイト共通の .btn。モーダルは無い
  assert.match(page, /<section class="lk-gate" data-lock-gate/);
  assert.match(page, /<input type="password" name="password"/);
  assert.match(page, /<button class="btn lk-go" type="submit">/);
  assert.doesNotMatch(page, /role="dialog"[^>]*id="wk-|id="wk-pw"|id="wk-dossier"|class="wk-veil"/);
  assert.match(page, /<div class="lk-content" data-lock-content[^>]* hidden><\/div>/);
});

test('the right password restores the whole detail; a wrong one restores nothing', () => {
  const r = build([open, secret]);
  assert.equal(r.status, 0, r.stderr);
  const payload = payloadOf(r.read('works/secret-work/index.html'), 'secret-work');
  const detail = decodeLocked(payload, PASSWORD, 'secret-work');
  assert.match(detail, /UI\/UX Design/);
  assert.match(detail, /SECRET_LEAD_TEXT[\s\S]*SECRET_BODY_TEXT/);
  // ページは works/<slug>/ にあるので、ローカル画像でも届くように画像は2階層上から。外部画像はそのまま
  assert.match(detail, /class="lk-fig lk-cover"><img src="https:\/\/images\.microcms-assets\.io\/assets\/secret-cover\.png/);
  assert.ok(detail.indexOf('secret-g1.png') < detail.indexOf('secret-g2.png'));
  assert.equal((detail.match(/class="lk-fig g-wide"/g) || []).length, 1);
  assert.equal((detail.match(/class="lk-fig g-narrow"/g) || []).length, 1);
  assert.doesNotMatch(detail, /undefined|src="null/);
  assert.equal(decodeLocked(payload, 'wrong-password', 'secret-work'), null);
  assert.equal(decodeLocked(payload, 'local-preview', 'secret-work'), null);
  assert.equal(decodeLocked(payload, PASSWORD, 'open-work'), null); // 作品ごとの salt
});

test('home links the locked work to its page (3D slot and list share one link) and holds no payload', () => {
  const r = build([open, secret]);
  assert.equal(r.status, 0, r.stderr);
  const home = r.read('index.html');
  assert.match(home, /<li class="wk-slot is-locked" data-slug="secret-work" data-kind="file"[^>]*>\s*<a class="wk-hit" href="works\/secret-work\/"/);
  assert.doesNotMatch(home, /data-lock=|SECRET_LEAD_TEXT|SECRET_BODY_TEXT|secret-cover|secret-g1|class="wk-veil"|id="wk-pw"|id="wk-dossier"|aria-haspopup|<button class="wk-hit"/);
  // 鍵付き作品は Works一覧・件数・Next project には入らない
  const index = r.read('works/index.html');
  assert.doesNotMatch(index, /secret-work|Secret Work/);
  assert.doesNotMatch(r.read('works/open-work/index.html'), /works\/secret-work\//);
});

test('a locked work that is not featured appears nowhere', () => {
  const r = build([open, { ...secret, featured: false }]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.read('works/secret-work/index.html'), null);
  assert.doesNotMatch(r.read('index.html'), /secret-work|Secret Work/);
});

test('publication is still blocked for locked works without WORKS_PASSWORD, before any output', () => {
  const r = build([open, secret], { WORKS_PASSWORD: '', CMS_PUBLISH: 'true' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /WORKS_PASSWORD is required for locked works/);
  assert.equal(r.read('index.html'), null);
  assert.equal(r.read('works/secret-work/index.html'), null);
});

test('publication is still blocked when a sample work is mixed in', () => {
  const r = build([open, { ...secret, sample: true }], { CMS_PUBLISH: 'true' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Sample works present; publication blocked/);
  assert.equal(r.read('works/secret-work/index.html'), null);
});
