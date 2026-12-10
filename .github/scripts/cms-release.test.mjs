// 公開ビルド（build-cms-release.mjs）の安全確認。認証情報は要らない。
//   node --test .github/scripts/cms-release.test.mjs
// 本番と同じ Notion 経路を、合成データを返す偽の Notion API（fetch の差し替え）で通す。ネットワークには出ない。
// 画像を含むケースだけ sharp が要る（_site-source で npm ci 済みのとき実行。無ければそのケースだけ飛ばす）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const repo = fileURLToPath(new URL('../../',import.meta.url));
const required = ['unienter','studio-holiday','graphic','hikari-wo-okuru','pool-to-jukou'];
const works = required.map(id => ({id,title:id,category:['web']}));

let sharp = false;
try { createRequire(join(repo,'_site-source/package.json'))('sharp'); sharp = true; } catch { /* not installed */ }
const needsSharp = {skip: sharp ? false : 'sharp is not installed (run npm ci in _site-source)'};

// ---------- 合成データ（Notion API のレスポンスの形） ----------
const TOKEN = 'synthetic-test-only';
const DATABASE = 'd0000000-0000-4000-8000-0000000000db';
const DATA_SOURCE = 'd0000000-0000-4000-8000-0000000000d5';
const hex = id => id.replace(/-/g,'');
const LABEL = {web:'Web design',ai:'AI creative',uiux:'UI/UX design',graphic:'Graphic design'};
const SCHEMA = {title:{type:'title'},category:{type:'multi_select'},'cover-img':{type:'files'},'cover-img(2)':{type:'files'},
  公開状態:{type:'select'},locked:{type:'checkbox'},slug:{type:'rich_text'},order:{type:'number'}};
const rt = (s, href=null) => s ? [{type:'text',text:{content:s,link:href?{url:href}:null},
  annotations:{bold:false,italic:false,strikethrough:false,underline:false,code:false,color:'default'},plain_text:s,href}] : [];
let seq = 0;
const blk = (type, data={}) => ({object:'block',id:(++seq).toString(16).padStart(32,'b'),type,has_children:false,[type]:data});
const para = (s, href) => blk('paragraph',{rich_text:rt(s,href)});
const heading = s => blk('heading_1',{rich_text:rt(s)});
// Notion ホストのファイルと同じ形の、署名付き一時 URL。偽 API が名前どおりの寸法の画像を返す
const img = (name, w, h) => `https://prod-files-secure.s3.us-west-2.amazonaws.com/synthetic/${name}-${w}x${h}.png?X-Amz-Signature=synthetic`;
const TEMP_URL = /amazonaws|X-Amz-Signature|prod-files-secure/;
const ASSET = /assets\/works\/cms\/[0-9a-f]{32}\.webp/;
const files = urls => ({type:'files',files:(urls||[]).map(url=>({name:'f.png',type:'file',file:{url}}))});
const pageId = i => (i+1).toString(16).padStart(32,'a');
// 作品の記述 {id(=slug), title, category:[key], cover, gallery, body:[blocks], locked, status, props} → Notion のページ
const page = (w, i) => ({object:'page',id:pageId(i),created_time:'2026-01-01T00:00:00.000Z',in_trash:false,properties:{
  title:{type:'title',title:rt(w.title)},slug:{type:'rich_text',rich_text:rt(w.id)},
  category:{type:'multi_select',multi_select:(w.category||[]).map(k=>({name:LABEL[k]||k}))},
  公開状態:{type:'select',select:{name:w.status||'公開'}},order:{type:'number',number:i+1},
  locked:{type:'checkbox',checkbox:w.locked===true},
  'cover-img':files(w.cover?[w.cover]:[]),'cover-img(2)':files(w.gallery),...w.props}});

// 子プロセスに --import で読ませる偽の Notion API。想定外のリクエストはすべて失敗させる。
// 待ち時間（リクエスト間隔 350ms・再試行のバックオフ）は 1ms に縮める（待つこと自体の検証は notion.test.mjs にある）
const fakeApi = cfg => `const cfg = ${JSON.stringify(cfg)};
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, Math.min(ms || 0, 1), ...args);
const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}});
globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  const image = /^https:\\/\\/prod-files-secure\\.s3\\.us-west-2\\.amazonaws\\.com\\/synthetic\\/([a-z0-9-]+)-(\\d+)x(\\d+)\\.png\\?X-Amz-Signature=synthetic$/.exec(url);
  if (image) return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="' + image[2] + '" height="' + image[3] + '"><title>' + image[1] + '</title><rect width="100%" height="100%" fill="#336699"/></svg>', {headers: {'Content-Type': 'image/svg+xml'}});
  const api = /^https:\\/\\/api\\.notion\\.com\\/v1\\/(.+)$/.exec(url);
  if (!api || opts.redirect !== 'error' || opts.headers?.Authorization !== 'Bearer ' + cfg.token || !opts.headers['Notion-Version']) throw new Error('unexpected request');
  if (cfg.networkError) throw new Error('private network detail');
  if (cfg.status !== 200) return json({object: 'error', status: cfg.status, code: 'synthetic_error', message: 'private response detail'}, cfg.status);
  const method = opts.method || 'GET', path = api[1];
  if (method === 'GET' && path === 'databases/' + cfg.database) return json({object: 'database', id: cfg.database, data_sources: [{id: cfg.dataSource, name: 'works'}]});
  if (method === 'GET' && path === 'data_sources/' + cfg.dataSource) return json({object: 'data_source', id: cfg.dataSource, properties: cfg.schema});
  if (method === 'POST' && path === 'data_sources/' + cfg.dataSource + '/query') {
    // 公開行だけを order 順で問い合わせていること。下書きが混ざって返っても、ビルド側がもう一度落とす
    const q = JSON.parse(opts.body);
    if (q.filter?.property !== '公開状態' || q.filter?.select?.equals !== '公開' || q.sorts?.[0]?.property !== 'order') throw new Error('unexpected request');
    return json({object: 'list', results: cfg.pages, has_more: false, next_cursor: null});
  }
  const children = /^blocks\\/([0-9a-f]{32})\\/children\\?page_size=100$/.exec(path);
  if (method === 'GET' && children) return json({object: 'list', results: cfg.blocks[children[1]] || [], has_more: false, next_cursor: null});
  throw new Error('unexpected request');
};
`;

function build(contents, status=200, options={}) {
  const dir = mkdtempSync(join(tmpdir(),'octo-cms-release-'));
  try {
    const site = join(dir,'_site-source');
    cpSync(join(repo,'_site-source'),site,{recursive:true,filter:src=>!src.split(sep).includes('node_modules')});
    // sharp（画像を含むケースで使う）は複製せず、インストール済みのものを参照する
    const modules = join(repo,'_site-source/node_modules');
    if (existsSync(modules)) symlinkSync(modules,join(site,'node_modules'),'dir');
    // 複製元に残っている過去のビルド結果を、今回の出力と取り違えない
    rmSync(join(site,'public/works'),{recursive:true,force:true});
    rmSync(join(site,'public/assets/works/cms'),{recursive:true,force:true});
    mkdirSync(join(dir,'.github/scripts'),{recursive:true});
    cpSync(join(repo,'.github/scripts/build-cms-release.mjs'),join(dir,'.github/scripts/build-cms-release.mjs'));
    // Existing public files are sentinels: failures must stop before any output write.
    const homepage = join(site,'public/index.html');
    writeFileSync(homepage,'EXISTING SITE');
    writeFileSync(join(dir,'fake-api.mjs'),fakeApi({
      token:TOKEN,database:hex(DATABASE),dataSource:hex(DATA_SOURCE),schema:SCHEMA,status,networkError:options.networkError===true,
      pages:contents.map(page),blocks:Object.fromEntries(contents.map((w,i)=>[pageId(i),w.body||[]])),
    }));
    const result=spawnSync(process.execPath,['--import',join(dir,'fake-api.mjs'),join(dir,'.github/scripts/build-cms-release.mjs')],{
      encoding:'utf8',env:{PATH:process.env.PATH,NOTION_TOKEN:options.missingToken?'':TOKEN,NOTION_DATABASE_ID:options.missingDatabase?'':DATABASE,
        CMS_REQUIRED_IDS:(options.required || required).join(','),
        ...(options.password?{WORKS_PASSWORD:options.password}:{}),...options.env}
    });
    const cms=join(site,'public/assets/works/cms');
    return {status:result.status,stdout:result.stdout,stderr:result.stderr,home:readFileSync(homepage,'utf8'),details:required.map(id=>{
      const p=join(site,'public/works',id,'index.html');return existsSync(p)?readFileSync(p,'utf8'):null;
    }),assets:existsSync(cms)?readdirSync(cms):[]};
  } finally {rmSync(dir,{recursive:true,force:true});}
}
const blocked = r => {assert.equal(r.status,1);assert.equal(r.home,'EXISTING SITE');assert.deepEqual(r.assets,[]);};

test('zero published works preserves existing output',()=>{
  const r=build([]);blocked(r);
  assert.match(r.stderr,/No published works; keep the current live site unchanged/);
});
test('HTTP/auth/network failures preserve existing output and hide error content',()=>{
  for(const status of [401,403,404,500]) {
    const r=build(works,status);blocked(r);
    // 出してよいのは [notion] の行（HTTP ステータスと Notion のエラーコード）だけ
    assert.match(r.stderr,new RegExp(`^\\[notion\\] database: HTTP ${status} synthetic_error`));
    assert.doesNotMatch(r.stderr+r.stdout,/private response detail|synthetic-test-only/);
  }
  const r=build(works,200,{networkError:true});blocked(r);
  assert.match(r.stderr,/^\[notion\] database: network error$/m);
  assert.doesNotMatch(r.stderr+r.stdout,/private network|synthetic-test-only/);
});
test('missing credentials never falls back to sample data',()=>{
  for(const options of [{missingToken:true},{missingDatabase:true},{missingToken:true,missingDatabase:true}]) {
    const r=build(works,200,options);blocked(r);
    assert.match(r.stderr,/CMS configuration missing or invalid/);
  }
});
test('mock sources and leftover microCMS settings never produce a production build',()=>{
  const env=[
    {NOTION_MOCK:join(repo,'_site-source/tests/fixtures/notion')},
    {MICROCMS_MOCK:join(repo,'.github/fixtures/work-details')},
    {MICROCMS_SERVICE_DOMAIN:'oc-to',MICROCMS_API_KEY:'synthetic-test-only'},
    {MICROCMS_SERVICE_DOMAIN:'oc-to'},
    {MICROCMS_API_KEY:'synthetic-test-only'},
  ];
  for(const e of env) {
    // Notion の認証情報が揃っていても、あっても無くても止まる
    for(const options of [{env:e},{env:e,missingToken:true,missingDatabase:true}]) {
      const r=build(works,200,options);blocked(r);
      assert.match(r.stderr,/CMS configuration missing or invalid/);
    }
  }
});
test('partial publication and unpublished rows preserve existing output',()=>{
  // 必須の作品が足りない／必須の作品が「未公開」のまま（API が誤って返しても公開扱いにしない）
  for(const data of [works.slice(0,4),works.map((w,i)=>i? w:{...w,status:'未公開'})]){
    const r=build(data);blocked(r);
    assert.match(r.stderr,/Required published works are missing/);
  }
});
test('all five title/category-only works render without invented images or descriptions',()=>{
  const r=build(works);assert.equal(r.status,0,r.stderr);assert.notEqual(r.home,'EXISTING SITE');
  assert.match(r.stdout,/built from Notion:/);
  assert.deepEqual(r.assets,[]);
  for(const html of r.details.slice(1)){
    assert.ok(html);assert.doesNotMatch(html,/Sample project|undefined|src="null|\( Overview \)|<dt>Client<\/dt>/);
    assert.match(html,/assets\/img\/og.png/);assert.match(html,/style="background:var\(--blue\)"/);
    assert.doesNotMatch(html,/class="ht work-cover"/);
  }
});
test('covered works retain existing media rendering with self-hosted images',needsSharp,()=>{
  const r=build(works.map(w=>({...w,cover:img('cover',1200,800),body:[para('Test overview')]})));
  assert.equal(r.status,0,r.stderr);assert.match(r.details[0],/class="ht work-cover"/);assert.match(r.details[1],/Test overview/);
  assert.match(r.details[1],/class="ht work-cover"[^>]*>\s*<img src="\.\.\/\.\.\/assets\/works\/cms\/[0-9a-f]{32}\.webp"[^>]*width="1200" height="800"/);
  // 画像は作品ごとに取り込まれ、Notion の一時 URL は出力のどこにも残らない
  assert.equal(r.assets.length,works.length);
  for(const html of [r.home,...r.details]) assert.doesNotMatch(html,TEMP_URL);
});
test('invalid URL slugs cannot write unexpected paths',()=>{
  const r=build([...works,{...works[0],id:'../unsafe'}]);blocked(r);
  assert.match(r.stderr,/^\[notion\] /);
});
test('duplicate URL slugs are refused',()=>{
  const r=build([...works,{...works[1]}]);blocked(r);
  assert.match(r.stderr,/^\[notion\] /);
});

test('UniEnter-only publication generates no other work detail pages',()=>{
  const r=build([works[0]],200,{required:['unienter']});
  assert.equal(r.status,0,r.stderr);
  assert.match(r.home,/works\/unienter\//);
  for(const id of required.slice(1)) assert.ok(!r.home.includes(`works/${id}/`));
  assert.ok(r.details[0]);
  assert.deepEqual(r.details.slice(1),[null,null,null,null]);
});

test('Notion text preserves line breaks and escapes markup',()=>{
  const r=build([{...works[1],body:[
    para('DUMMY overview\nsecond line\nlast line <script>alert(1)</script>'),
    heading('DUMMY <heading>'),
    para('Line one\nLine two & text'),
  ]}],200,{required:['studio-holiday']});
  assert.equal(r.status,0,r.stderr);
  assert.match(r.details[1],/DUMMY overview<br>second line<br>last line &lt;script&gt;/);
  assert.match(r.details[1],/DUMMY &lt;heading&gt;/);
  assert.match(r.details[1],/Line one<br>Line two &amp; text/);
  assert.doesNotMatch(r.details[1],/<script>alert\(1\)/);
});

test('empty optional fields omit body and gallery without undefined content',()=>{
  const r=build([{...works[1],body:[para(''),para(' \n '),heading('')],gallery:[]}],200,{required:['studio-holiday']});
  assert.equal(r.status,0,r.stderr);
  assert.doesNotMatch(r.details[1],/class="work-body"|class="work-rich"|class="work-gallery"|undefined/);
});

test('heading-only and text-only blocks are both kept, and long text is retained',()=>{
  const long='DUMMY_LONG_TEXT_'.repeat(200);
  const r=build([{...works[1],body:[para(long),heading('DUMMY heading only')]}],200,{required:['studio-holiday']});
  assert.equal(r.status,0,r.stderr);
  assert.ok(r.details[1].includes(long));
  assert.match(r.details[1],/<h2>DUMMY heading only<\/h2>/);
  assert.doesNotMatch(r.details[1],/undefined|class="work-lead|\( Overview \)/);
});

test('multiple gallery images retain order, dimensions and existing layout',needsSharp,()=>{
  const gallery=[img('dummy-01',1200,675),img('dummy-02',900,900),img('dummy-03',750,1000)];
  const r=build([{...works[1],gallery}],200,{required:['studio-holiday']});
  assert.equal(r.status,0,r.stderr);
  const html=r.details[1];
  // 取り込み後のファイル名はハッシュなので、順番は寸法で見分ける
  const at=s=>{const i=html.indexOf(s);assert.notEqual(i,-1,s);return i;};
  assert.ok(at('width="1200" height="675"')<at('width="900" height="900"'));
  assert.ok(at('width="900" height="900"')<at('width="750" height="1000"'));
  assert.equal((html.match(/class="ht g-wide"/g)||[]).length,1);
  assert.equal((html.match(/class="ht g-narrow"/g)||[]).length,2);
  assert.equal(r.assets.length,3);
  assert.doesNotMatch(html+r.home,TEMP_URL);
});

// 旧 microCMS 経路の「sample:true のダミーは本番に入れない」に当たるもの。
// Notion 経路ではダミーは保存済みレスポンス（モック）としてしか入り得ないので、モック指定そのものを止める。
test('the reusable dummy fixtures are always blocked from the production build',()=>{
  for(const env of [{MICROCMS_MOCK:join(repo,'.github/fixtures/work-details')},{NOTION_MOCK:join(repo,'_site-source/tests/fixtures/notion')}]) {
    const r=build([works[0]],200,{required:['unienter'],env});
    blocked(r);
    assert.match(r.stderr,/CMS configuration missing or invalid/);
    assert.doesNotMatch(r.stdout,/built from/);
  }
});

test('isolated preview creates noindex pages without changing production output',()=>{
  const script=join(repo,'.github/scripts/preview-work-details.mjs');
  const output=join(repo,'_site-source/public/index.html');
  const before=existsSync(output)?readFileSync(output,'utf8'):null;
  const run=spawnSync(process.execPath,[script],{encoding:'utf8',env:{PATH:process.env.PATH}});
  assert.equal(run.status,0,run.stderr);
  const {previewDirectory}=JSON.parse(run.stdout);
  try {
    assert.equal(existsSync(join(previewDirectory,'CNAME')),false);
    for(const id of ['cms-detail-dummy','cms-detail-empty','cms-detail-long']) {
      const html=readFileSync(join(previewDirectory,'works',id,'index.html'),'utf8');
      assert.match(html,/<meta name="robots" content="noindex, nofollow">/);
      assert.match(html,/Sample project/);
    }
    assert.equal(existsSync(output)?readFileSync(output,'utf8'):null,before);
  } finally {rmSync(resolve(previewDirectory,'../..'),{recursive:true,force:true});}
});

test('preview refuses unlabelled records and slug overrides before writing output',()=>{
  const dir=mkdtempSync(join(tmpdir(),'octo-preview-input-test-'));
  try {
    const path=join(dir,'editorial.json');
    for(const input of [works[0],{id:'dummy',title:'DUMMY',sample:true,slug:'../escape'}]) {
      writeFileSync(path,JSON.stringify(input));
      const r=spawnSync(process.execPath,[join(repo,'.github/scripts/preview-work-details.mjs'),path],{encoding:'utf8',env:{PATH:process.env.PATH}});
      assert.equal(r.status,1);assert.equal(r.stdout,'');
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});

 // UniEnter はベタ書きの詳細（src/unienter-detail.mjs）をやめ、他の作品と同じく CMS の本文から組む。
 // 以前はベタ書きが本文を置き換えることを確かめていた
 test('UniEnter detail is built from its CMS body like any other work',()=>{
  const r=build([{...works[0],title:'UniEnter',body:[heading('DUMMY UniEnter heading'),para('DUMMY UniEnter body')]}, works[1]],200,{required:['unienter']});
  assert.equal(r.status,0,r.stderr);
  assert.match(r.details[0],/DUMMY UniEnter heading/);
  assert.match(r.details[0],/DUMMY UniEnter body/);
  assert.doesNotMatch(r.details[0],/Enterでのうっかり送信を防ぐ|unienter-media|web-01-hero|teaser-16x9|<video|class="work-sub"/);
  assert.match(r.details[0],/<title>UniEnter \| octo<\/title>/);
  assert.doesNotMatch(r.home,/<video|web-01-hero/);
 });

test('Notion body keeps YouTube responsive and drops unsafe markup',()=>{
  const body=[
    heading('DUMMY heading'),
    para('Body text<script>alert(1)</script><img src="x" onerror="alert(2)">'),
    blk('video',{type:'external',external:{url:'https://www.youtube.com/watch?v=abcdefghijk'}}),
    blk('embed',{url:'https://evil.example/x'}),
    para('bad link','javascript:alert(1)'),
  ];
  const r=build([{...works[1],body}],200,{required:['studio-holiday']});
  assert.equal(r.status,0,r.stderr);
  const html=r.details[1];
  // 見出し1を含む本文はセクション化され、.work-sec（番号付き mono 見出し＋本文）で出る。
  // 見出し1が先頭なので intro は無く、.work-rich も出ない
  assert.doesNotMatch(html,/class="work-rich"/);
  assert.equal((html.match(/<section class="work-sec">/g)||[]).length,1);
  assert.match(html,/<section class="work-sec">\s*<h2 class="mono"><span>01<\/span><span>DUMMY heading<\/span><\/h2>/);
  assert.doesNotMatch(html,/<h2>DUMMY heading<\/h2>/);
  assert.match(html,/class="rt-embed"><iframe src="https:\/\/www.youtube-nocookie.com\/embed\/abcdefghijk"/);
  assert.match(html,/bad link/);
  // YouTube 以外の埋め込みは iframe にならない（ただのリンクになる）
  assert.doesNotMatch(html,/<script>alert|<iframe[^>]*evil\.example|javascript:|<img src="x"|onerror="/);
});

// 2026-12-04: 鍵付き作品はモーダルをやめ、専用ページ works/<slug>/ でパスワードを入力する形になった。
// 本文はそのページにエンコードして埋め込み、TOP・ページのどちらの HTML にも平文では現れない。
test('locked works get a password page and are not readable in the home or page HTML',async()=>{
  const {decodeLocked}=await import(new URL('../../_site-source/public/assets/js/works-lock.js',import.meta.url));
  const password='synthetic-test-password';
  // 画像つきの確認は sharp があるときだけ（本文の保護は sharp なしでも確かめる）
  const gallery=sharp?[img('locked-phone',750,1500)]:[];
  const r=build(works.map((w,i)=>i===2?{...w,locked:true,gallery,body:[para('SECRET_LEAD_TEXT'),para('SECRET_BODY_TEXT')]}:w),200,{password});
  assert.equal(r.status,0,r.stderr);
  const page=r.details[2];
  assert.ok(page);
  for(const html of [r.home,page]) assert.doesNotMatch(html,/SECRET_LEAD_TEXT|SECRET_BODY_TEXT|assets\/works\/cms\/|class="wk-pn/);
  for(const html of [r.home,...r.details]) assert.doesNotMatch(html,TEMP_URL);
  assert.match(r.home,/<li class="wk-slot is-locked"[^>]*>\s*<a class="wk-hit" href="works\/graphic\/"/);
  assert.doesNotMatch(r.home,/data-lock=/);
  assert.match(page,/<input type="password"/);
  const payload=page.match(/data-salt="graphic" data-lock="([^"]+)"/)[1];
  const decoded=decodeLocked(payload,password,'graphic');
  assert.match(decoded,/SECRET_LEAD_TEXT[\s\S]*SECRET_BODY_TEXT/);
  assert.doesNotMatch(decoded,TEMP_URL);
  if(sharp) {assert.match(decoded,ASSET);assert.equal(r.assets.length,1);}
  assert.equal(decodeLocked(payload,'wrong-password','graphic'),null);
  assert.equal(decodeLocked(payload,'local-preview','graphic'),null);
  // 鍵付き作品は他の作品の Next project には入らない
  for(const html of r.details.filter((h,i)=>h&&i!==2)) assert.doesNotMatch(html,/works\/graphic\//);
});

test('locked works are never published with the local preview password',()=>{
  const r=build(works.map((w,i)=>i===2?{...w,locked:true,body:[para('SECRET_LEAD_TEXT')]}:w));
  blocked(r);
  assert.match(r.stderr,/WORKS_PASSWORD is required for locked works/);
});

test('DB properties the site does not use (subtitle/client/year/role/url) are not rendered',()=>{
  const text=s=>({type:'rich_text',rich_text:rt(s)});
  const props={subtitle:text('OLD_SUBTITLE'),client:text('OLD_CLIENT'),year:text('OLD_YEAR'),role:text('OLD_ROLE'),url:{type:'url',url:'https://old.example/'}};
  const r=build(works.map(w=>({...w,props})));
  assert.equal(r.status,0,r.stderr);
  for(const html of [r.home,...r.details.slice(1)]) assert.doesNotMatch(html,/OLD_SUBTITLE|OLD_CLIENT|OLD_YEAR|OLD_ROLE|old\.example|<dt>(Client|Year|Role|Link)<\/dt>/);
});

test('gallery[0] becomes the phone screen next to the main object; later images stay behind',needsSharp,()=>{
  const r=build(works.map((w,i)=>i===1?{...w,cover:img('cover-main',1200,800),gallery:[img('phone-screen',750,1500),img('back-page',1000,700)]}:w));
  assert.equal(r.status,0,r.stderr);
  // 取り込み後のファイル名はハッシュ。寸法つきで並ぶ詳細ページから、どのファイルがどの画像かを引く
  const file=(w,h)=>r.details[1].match(new RegExp(`assets/works/cms/([0-9a-f]{32}\\.webp)"[^>]*width="${w}" height="${h}"`))[1];
  const cover=file(1200,800),phone=file(750,1500),back=file(1000,700);
  assert.equal(new Set([cover,phone,back]).size,3);
  const slot=r.home.match(/<li class="wk-slot"[^>]*>\s*<a class="wk-hit" href="works\/studio-holiday\/"[\s\S]*?<\/li>/)[0];
  assert.match(slot,new RegExp(`class="wk-pn is-[lr]"[\\s\\S]*class="wk-pn-screen"><img src="assets/works/cms/${phone}"`));
  assert.match(slot,new RegExp(`class="wk-layer wk-l1"><img src="assets/works/cms/${back}"`));
  assert.doesNotMatch(slot,new RegExp(`wk-layer[^>]*><img src="[^"]*${phone}`));
  assert.doesNotMatch(slot,TEMP_URL);
  // gallery の無い作品にはスマホを出さない
  assert.equal((r.home.match(/class="wk-pn /g)||[]).length,1);
});

test('home works rail scrolls horizontally and each object sways on its own timing',()=>{
  const r=build(works);
  assert.equal(r.status,0,r.stderr);
  assert.match(r.home,/<div class="wk-stage" role="region"[^>]*>\s*<ol class="wk-scene">/);
  const durs=[...r.home.matchAll(/class="wk-float" style="--dur:([\d.]+)s/g)].map(m=>m[1]);
  assert.equal(durs.length,works.length);
  assert.equal(new Set(durs).size,works.length);
  assert.equal((r.home.match(/class="wk-sway"/g)||[]).length,works.length);
});
