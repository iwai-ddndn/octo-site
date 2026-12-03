// TOP の Works 3D（ドリフト・ストリーム）の配置ルールの検証。認証情報もブラウザも要らない。
//   node --test _site-source/tests/works-layout.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkLayout, compose, makeItem, kindOf, specFor, laneMode, PROFILES, TYPES } from '../public/assets/js/works-layout.js';

const cats = ['web', 'uiux', 'graphic', 'ai'];
// 件数・種別・スマホの有無・鍵付き・縦横比をずらした合成データ（乱数は使わない）
function synthetic(seed, len) {
  return Array.from({ length: len }, (_, i) => {
    const r = (seed * 7 + i * 13) % 11;
    return { slug: `w${seed}-${i}`, category: cats[(seed + i * 3 + r) % 4], locked: r === 5, phone: r % 3 === 0, cw: r % 2 ? 1200 : 800, ch: r % 2 ? 800 : 1200 };
  });
}

test('category and locked decide the object; unknown categories fall back to a book', () => {
  assert.equal(kindOf({ category: 'web' }), 'web');
  assert.equal(kindOf({ category: 'uiux' }), 'app');
  assert.equal(kindOf({ category: 'graphic' }), 'book');
  assert.equal(kindOf({ category: 'ai' }), 'book');
  assert.equal(kindOf({ category: 'web', locked: true }), 'file');
  assert.equal(kindOf({ category: 'something-new' }), 'book');
});

test('book size follows the cover aspect ratio and is stable per slug', () => {
  const portrait = specFor({ slug: 'a', kind: 'book', cw: 800, ch: 1200 });
  const landscape = specFor({ slug: 'a', kind: 'book', cw: 1600, ch: 900 });
  const unknown = specFor({ slug: 'a', kind: 'book' });
  assert.ok(portrait.h > portrait.w && landscape.w > landscape.h);
  assert.ok(Math.abs(portrait.w / portrait.h - 800 / 1200) < 0.01);
  assert.ok(landscape.w <= 2.6 + 1e-9);
  assert.ok(unknown.w > 0 && unknown.h > 0);
  assert.deepEqual(specFor({ slug: 'a', kind: 'book', cw: 800, ch: 1200 }), portrait);
  assert.deepEqual(specFor({ slug: 'x', kind: 'web' }), {});
});

test('locked works never get a phone, even when a gallery image is passed', () => {
  const it = makeItem({ slug: 'secret', category: 'web', locked: true, phone: true });
  assert.equal(it.kind, 'file');
  assert.equal(it.phone, false);
  assert.equal(TYPES.file.foot(it.spec, it.lean0, it.phone).length, 1);
});

test('a phone adds exactly one footprint next to the main object', () => {
  for (const category of cats) {
    const base = { slug: 's', category, cw: 800, ch: 1200 };
    const a = makeItem(base), b = makeItem({ ...base, phone: true });
    assert.equal(b.type.foot(b.spec, b.lean0, b.phone).length, a.type.foot(a.spec, a.lean0, a.phone).length + 1);
  }
});

test('footprints never overlap for 1–12 works in both profiles', () => {
  for (let seed = 0; seed < 480; seed++) {
    const works = synthetic(seed, 1 + (seed % 12));
    assert.deepEqual(checkLayout(works), [], `seed ${seed}: ${works.map((w) => kindOf(w) + (w.phone ? '+phone' : '')).join(', ')}`);
  }
});

test('every work is placed once, in CMS order within its lane, with finite gestures', () => {
  const works = synthetic(3, 9);
  for (const P of Object.values(PROFILES)) {
    const items = works.map(makeItem), res = compose(items, P);
    assert.equal(res.entries.length, works.length);
    assert.equal(res.lanes.length, P.lanes);
    for (const ln of res.lanes) {
      const order = ln.entries.map((e) => items.indexOf(e.it));
      assert.deepEqual(order, [...order].sort((a, b) => a - b));
      assert.ok(Number.isFinite(ln.L) && ln.L > 0);
    }
    for (const it of items) {
      assert.equal(it.pull.length, 3);
      assert.ok(it.pull.every(Number.isFinite));
      assert.ok(it.openK > 0 && it.openK <= 1);
    }
  }
});

test('the lane grows with the number of works while each work keeps its size', () => {
  const P = PROFILES.wide;
  const len = (n) => compose(synthetic(1, n).map(makeItem), P).lanes[0].L;
  assert.ok(len(4) < len(8) && len(8) < len(12));
  const one = makeItem({ slug: 'w1-0', category: 'web' });
  compose([one], P);
  const footAlone = JSON.stringify(one.foot);
  const many = synthetic(1, 12).map(makeItem);
  many[0] = makeItem({ slug: 'w1-0', category: 'web' });
  compose(many, P);
  assert.equal(JSON.stringify(many[0].foot), footAlone);
});

test('a lane rests when it fits, pans when it overflows a little and loops when it is long enough', () => {
  const P = PROFILES.wide, V = 12, Cmin = 20;
  assert.equal(laneMode(10, V, Cmin, P).mode, 'rest');
  assert.equal(laneMode(14, V, Cmin, P).mode, 'pan');
  const loop = laneMode(18, V, Cmin, P);
  assert.equal(loop.mode, 'loop');
  assert.ok(loop.C >= Cmin && loop.C >= 18 + P.seam - 1e-9);
  assert.ok(laneMode(14, V, Cmin, P).A > 0);
});
