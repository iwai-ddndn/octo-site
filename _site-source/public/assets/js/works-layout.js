// TOP「Selected Works」3D（ドリフト・ストリーム）の配置ルール。three.js に依存しない純粋な計算だけを置く。
// works-lock.js と同じく、ブラウザ（works3d.js）と Node（build.mjs の検証・テスト）で同じ実装を共有する。
//
// 帯の座標: x は帯に沿った位置（帯の中央が 0）、z は奥行き（段の軸が 0、+ が手前）。
// 配置と干渉判定は「上から見た足跡（矩形）」だけを見る。静止時も、どれか1作品が開いたときも、
// 物どうしが当たらない位置にしか置かない。座標は誰も手で書かない。

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const hash = (s) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return ((h >>> 0) % 1000) / 1000; };

/* ---------------------------------------------------------------- 作品 → 形
   CMS の category と locked だけで形が決まる（CMS.md 参照）。
     web → ノートPC / uiux → タブレット / graphic・ai → 本 / locked → 白いファイル＋南京錠
   gallery の1枚目がある作品は、その隣にスマートフォンが立つ（鍵付き作品には出さない）。 */
const KIND_BY_CATEGORY = { web: 'web', uiux: 'app', graphic: 'book', ai: 'book' };
export const kindOf = (w) => (w.locked ? 'file' : KIND_BY_CATEGORY[w.category] || 'book');

// 本の寸法は cover の縦横比から。厚み・傾き・高さは slug から決まる（ビルドごとに変わらない）
export function specFor({ slug = '', kind, cw, ch }) {
  if (kind !== 'book') return {};
  const a = clamp(cw > 0 && ch > 0 ? cw / ch : 0.71, 0.56, 1.6);
  const r1 = hash(slug), r2 = hash(`${slug}:d`), r3 = hash(`${slug}:l`);
  let h = 2.2 + r1 * 0.5, w = h * a;
  if (w > 2.6) { w = 2.6; h = w / a; }
  const d = 0.07 + r2 * 0.09;
  return { w: +w.toFixed(3), h: +h.toFixed(3), d: +d.toFixed(3), lean: -(0.13 + r3 * 0.07), sheets: d > 0.125 ? 4 : 3, color: '#efeeea' };
}

/* ---------------------------------------------------------------- 種別テーブル
   tier   : 縦長で2段に分けるときの順（小さいほど奥の段）
   foot   : 上から見た足跡（ローカル座標の矩形 [cx, cz, w, d] の配列）。phone=true ならスマホの矩形を足す
   phone  : スマホを置く位置 [x, z, ry]（本体の底辺中央が原点）
   lean   : 後ろへの傾き。fixedLean でないものは縦長プロファイルで leanAdd だけ余分に寝かせる
   swing/open : 表紙が背を軸に前へ振れる種別と、その角度
   reach  : 開いたとき、足跡より前へはみ出す量（表紙の振れは幾何から計算するので、それ以外の種別用）
   coverR : 右側（スマホの側）を、前に置く作品で隠してよい割合
   lift / face : ホバーの所作 */
const PHONE_FOOT = [1.06, 0.62];
const withPhone = (rects, phone, at) => (phone ? [...rects, [at[0], at[1] - 0.13, ...PHONE_FOOT]] : rects);
export const TYPES = {
  web: { tier: 0, fixedLean: true, lean: 0, face: 0.35, lift: [0, 0.14, 0.3], jitter: 0, reach: 0.55, coverR: 0.3,
    phone: () => [1.25, 1.95, -0.3],
    foot(s, lean, phone) { return withPhone([[0, -0.33, 3.4, 2.95]], phone, this.phone(s)); } },
  book: { tier: 1, swing: true, open: 0.62, lean: -0.15, face: 0.6, lift: [0, 0.25, 0.35], jitter: 0.05,
    phone: (s) => [s.w / 2 + 0.62, 0.42, -0.26],
    foot(s, lean, phone) { const sl = Math.sin(Math.abs(lean)); return withPhone([[0, -(s.h * sl) / 2, s.w + 0.04, s.d + s.h * sl + 0.04]], phone, this.phone(s)); } },
  app: { tier: 2, fixedLean: true, lean: -0.22, face: 0.6, lift: [0, 0.22, 0.4], jitter: 0.04, reach: 0.6,
    phone: () => [1.08, 0.86, -0.3],
    foot(s, lean, phone) { return withPhone([[0, -0.36, 2.54, 0.94]], phone, this.phone(s)); } },
  file: { tier: 2, fixedLean: true, lean: -0.14, face: 0.6, lift: [0, 0.22, 0.4], jitter: 0.04, reach: 0.7,
    foot: () => [[0, -0.1, 2.5, 0.72]] },
};

/* ---------------------------------------------------------------- 幅別プロファイル
   lanes   : 帯の段数（縦長は奥と手前の2段）
   ov      : 隣り合う作品を x 方向に重ねる割合（狭い方の幅に対して）。ovMin まで緩めて輪の長さに合わせる
   tuck    : すでに反対側が隠れている作品に重ねるときの割合（ov に掛ける）
   drift   : 帯の軸（z=0）から前後に外れてよい量。超えるなら重ねずに突き合わせる
   seam    : 輪にしたときの、末尾と先頭のすき間（最小〜最大）
   flow    : 流れる速さ（1秒あたり）
   headCover : 見出し文字の高さのうち、モデルがかぶってよい割合（下から） */
export const PROFILES = {
  wide: { name: 'wide', lanes: 1, ov: 0.36, ovMin: 0.14, tuck: 0.35, fan: 0.07, gap: 0.1, drift: 2.4, seam: 0.6, seamMax: 3.2, leanAdd: 0, elev: 0.34, yaw: 0,
    tiltYaw: 0.1, tiltPitch: 0.05, valign: 'top', headCover: 0.3, pullMax: 0.95, openBlocked: 0.6, flow: 0.4, dpr: 2, shadow: 4096 },
  tall: { name: 'tall', lanes: 2, ov: 0.3, ovMin: 0.12, tuck: 0.35, fan: 0.06, gap: 0.1, drift: 2.4, seam: 0.6, seamMax: 2.4, leanAdd: 0.16, elev: 0.62, yaw: 0,
    tiltYaw: 0.07, tiltPitch: 0.04, valign: 'center', headCover: 0.12, pullMax: 0.6, openBlocked: 0.6, flow: 0.3, dpr: 1.5, shadow: 1024 },
};
export const profileFor = (w, h) => (w / h < 0.9 ? PROFILES.tall : PROFILES.wide);

// 配置に使うアイテム（works3d.js はこれに three.js のオブジェクトを足して使う）
export function makeItem(work) {
  const kind = work.kind || kindOf(work), type = TYPES[kind];
  const spec = work.spec || specFor({ ...work, kind });
  const lean0 = spec.lean ?? type.lean;
  return { work, kind, type, spec, phone: !!work.phone && !!type.phone, lean0, leanP: lean0, foot: [],
    home: { x: 0, z: 0, ry: 0 }, ln: 0, pull: [0, 0, 0], faceK: 1, turnK: 1, openK: 1, blocked: false };
}

/* ---------------------------------------------------------------- 配置
   (1) 立つ作品を並び順のまま左から置く。次の作品は、前の作品の右端に ov だけ x を重ね、
       「前に出す」案と「後ろへ差し込む」案の両方を解いて、段の軸に近い方を採る（帯が前後に流れていかない）。
       どちらも軸から drift を超えるなら、重ねずに突き合わせる
   (2) 重ねる z のすき間は、後ろ側の作品が開いたときの振れ（reach）ぶん空ける
   (3) 縦長は tier の小さい種別を奥の段へ。段の間は、奥の段の作品が手前へ出て開ききる分を空ける
   (4) 最後に、各作品の前を塞いでいる物を調べて、ホバーの所作を決める */
export function rectsOf(it, x, z, ry) {
  const c = Math.cos(ry), s = Math.sin(ry);
  return it.foot.map(([cx, cz, w, d]) => {
    const r = { x0: 1e9, x1: -1e9, z0: 1e9, z1: -1e9 };
    for (const [px, pz] of [[cx - w / 2, cz - d / 2], [cx + w / 2, cz - d / 2], [cx - w / 2, cz + d / 2], [cx + w / 2, cz + d / 2]]) {
      const X = x + px * c + pz * s, Z = z - px * s + pz * c; // three.js の Y 回転と同じ向き
      r.x0 = Math.min(r.x0, X); r.x1 = Math.max(r.x1, X); r.z0 = Math.min(r.z0, Z); r.z1 = Math.max(r.z1, Z);
    }
    return r;
  });
}
export const aabb = (rs) => rs.reduce((a, r) => ({ x0: Math.min(a.x0, r.x0), x1: Math.max(a.x1, r.x1), z0: Math.min(a.z0, r.z0), z1: Math.max(a.z1, r.z1) }),
  { x0: 1e9, x1: -1e9, z0: 1e9, z1: -1e9 });
const mkEntry = (it, ry) => { const e = { it, x: 0, z: 0, ry, rects: rectsOf(it, 0, 0, ry), covL: false, ln: 0 }; e.b = aabb(e.rects); return e; };
const moveEntry = (e, dx, dz) => {
  e.x += dx; e.z += dz;
  for (const r of e.rects) { r.x0 += dx; r.x1 += dx; r.z0 += dz; r.z1 += dz; }
  e.b = aabb(e.rects);
};
const jit = (it) => (hash(it.work.slug) - 0.5) * 2 * it.type.jitter;
// 後ろの作品 back が角度係数 k まで開いたとき、前の作品（右端 fx1）の範囲で前へ出てくる量。shift は back を x に仮に動かす量
const reachOf = (back, fx1, k, shift = 0) => {
  const T = back.it.type, b = back.b;
  return T.swing ? clamp(Math.min(fx1, b.x1 + shift) - (b.x0 + shift), 0, b.x1 - b.x0) * Math.sin(T.open * k) : (T.reach || 0);
};
// 開ききって手前へ出るときに要る前方の空き（段の間隔と「前が空いているか」の判定に使う）
const fwdOf = (e) => (e.it.type.swing ? (e.b.x1 - e.b.x0) * Math.sin(e.it.type.open * 1.25) : (e.it.type.reach || 0)) + e.it.type.lift[2] + 0.2;

export function composeLane(list, P, ov) {
  const G = P.gap, kB = Math.min(1.25, 1.65 * P.openBlocked); // 塞がれた作品が開く角度の上限（バネの行き過ぎ込み）
  // e を dx だけ動かした位置で、x が重なる相手すべての前（dir=+1）／後ろ（dir=-1）にちょうど収まる z の移動量
  const settle = (e, dx, dir, others) => {
    let need = null;
    for (const o of others) for (const a of e.rects) for (const b of o.rects) {
      if (!(a.x0 + dx < b.x1 + G && b.x0 < a.x1 + dx + G)) continue;
      const d = dir > 0 ? b.z1 + G + reachOf(o, a.x1 + dx, kB) - a.z0 : b.z0 - G - reachOf(e, b.x1, kB, dx) - a.z1;
      need = need === null ? d : dir > 0 ? Math.max(need, d) : Math.min(need, d);
    }
    return need === null ? 0 : need;
  };
  const all = [];
  list.forEach((it, i) => {
    const e = mkEntry(it, it.type.jitter ? jit(it) + (i % 2 ? -1 : 1) * P.fan : 0);
    moveEntry(e, -e.b.x0, -(e.b.z0 + e.b.z1) / 2);
    if (i) {
      const p = all[i - 1], base = ov * Math.min(e.b.x1 - e.b.x0, p.b.x1 - p.b.x0);
      // 前に出す案 → p の右側が隠れる。p の左がすでに隠れている／p の右が隠したくない側（スマホ）なら浅く
      const xF = p.b.x1 - base * (p.covL ? P.tuck : 1) * (p.it.phone ? p.it.type.coverR ?? P.tuck : 1);
      // 後ろへ差し込む案 → この作品の左側が隠れる
      const xB = p.b.x1 - base;
      const zF = settle(e, xF, +1, all), zB = settle(e, xB, -1, all);
      if (Math.min(Math.abs(zF), Math.abs(zB)) > P.drift) moveEntry(e, p.b.x1 + G + 0.02, 0);
      else if (Math.abs(zF) <= Math.abs(zB)) moveEntry(e, xF, zF);
      else { moveEntry(e, xB, zB); e.covL = true; }
    }
    all.push(e);
  });
  const U = aabb(all.flatMap((e) => e.rects));
  for (const e of all) moveEntry(e, -(U.x0 + U.x1) / 2, 0);
  // front: この段の作品が手前へ出て開ききったときの、いちばん手前の位置（次の段はこれより手前に置く）
  return { list, entries: all, ov, L: U.x1 - U.x0, z0: U.z0, z1: U.z1, front: Math.max(...all.map((e) => e.b.z1 + fwdOf(e))) };
}

// 段に分ける。奥の段＝tier の小さい種別から、幅の合計が半分になるまで。段の中の並びは元の順
export function splitLanes(act, n) {
  if (n < 2 || act.length < 2) return [act];
  const wd = (it) => { const b = aabb(rectsOf(it, 0, 0, 0)); return b.x1 - b.x0; };
  const seq = [...act].sort((a, b) => a.type.tier - b.type.tier || act.indexOf(a) - act.indexOf(b));
  const total = seq.reduce((s, it) => s + wd(it), 0), backSet = new Set();
  let cum = 0;
  for (const it of seq) { const w = wd(it); if (cum + w / 2 > total / 2) break; backSet.add(it); cum += w; }
  if (!backSet.size) backSet.add(seq[0]);
  return [act.filter((it) => backSet.has(it)), act.filter((it) => !backSet.has(it))].filter((l) => l.length);
}

// ホバーの所作。前が空いていれば手前へ出して開く。
// 塞がれていれば、塞いでいる物から離れる向きへ横に引き抜き、抜けてから開く。
// 両側を塞がれている／隣に空きがない作品は、横へは動かさず持ち上げるだけ。
// 開く角度ぶんのすき間は composeLane で空けてあるので、どの場合も前の物には当たらない
export function gestures(entries, P) {
  const G = P.gap;
  for (const e of entries) {
    const it = e.it, T = it.type, front = [];
    for (const o of entries) {
      if (o === e) continue;
      let hit = false, gap = 1e9, ovx = 0;
      for (const a of e.rects) for (const b of o.rects) {
        if (a.x0 < b.x1 && b.x0 < a.x1 && b.z0 >= a.z1 - 0.02) {
          hit = true; gap = Math.min(gap, b.z0 - a.z1); ovx = Math.max(ovx, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
        }
      }
      if (hit && gap < G + reachOf(e, o.b.x1, 1.25) + T.lift[2] + 0.2) front.push({ o, ovx });
    }
    it.blocked = front.length > 0;
    if (!it.blocked) { it.pull = [...T.lift]; it.faceK = 1; it.turnK = 1; it.openK = 1; continue; }
    const cx = (e.b.x0 + e.b.x1) / 2, sides = front.map((t) => Math.sign(cx - (t.o.b.x0 + t.o.b.x1) / 2) || 1);
    const s = sides.every((v) => v === sides[0]) ? sides[0] : 0;
    let px = 0;
    if (s) {
      let free = P.pullMax; // 引き抜く側の、x が重なっていない隣までの空き
      for (const o of entries) {
        if (o === e) continue;
        const d = s > 0 ? o.b.x0 - e.b.x1 : e.b.x0 - o.b.x1;
        if (d >= G) free = Math.min(free, d - G);
      }
      px = s * clamp(Math.min(free, Math.max(...front.map((t) => t.ovx)) + 0.15), 0, P.pullMax);
    }
    it.pull = [px * Math.cos(e.ry), 0.3, px * Math.sin(e.ry)]; // 帯の x 方向へまっすぐ（作品の置き角を打ち消す）
    it.faceK = 0; it.turnK = 0; it.openK = T.swing ? P.openBlocked : 1;
  }
}

export function compose(act, P, ovs = []) {
  for (const it of act) {
    it.leanP = it.type.fixedLean ? it.lean0 : it.lean0 - P.leanAdd;
    it.foot = it.type.foot(it.spec, it.leanP, it.phone);
  }
  const lanes = splitLanes(act, P.lanes).map((list, k) => composeLane(list, P, ovs[k] ?? P.ov));
  let prev = null;
  lanes.forEach((ln, k) => {
    if (prev) { const dz = Math.max(prev.front, prev.z1) + P.gap - ln.z0; for (const e of ln.entries) moveEntry(e, 0, dz); ln.z0 += dz; ln.z1 += dz; ln.front += dz; }
    gestures(ln.entries, P);
    for (const e of ln.entries) { e.ln = k; e.it.ln = k; e.it.home = { x: e.x, z: e.z, ry: e.ry }; }
    prev = ln;
  });
  return { lanes, entries: lanes.flatMap((ln) => ln.entries) };
}

// 段ごとの流し方: rest（枠に収まる）／pan（少しあふれる → 端から端へ往復）／loop（輪になって流れ続ける）
//   V    : 枠に確実に収まる帯の長さ / Cmin : 輪にできる最小の周長（これより短い輪は、巻き戻る瞬間が画面に入る）
export function laneMode(L, V, Cmin, P) {
  const over = Math.max(0, (L - V) / 2);
  const loop = over > 0 && L + P.seamMax >= Cmin;
  return { mode: loop ? 'loop' : over ? 'pan' : 'rest', over, loop, C: loop ? Math.max(L + P.seam, Cmin) : 0, A: loop || !over ? 0 : over + 0.3 };
}

// 検証: 全プロファイルで配置を解き、足跡の重なり・非有限値・重複を調べる。問題を文字列の配列で返す（空なら問題なし）
export function checkLayout(works, profiles = Object.values(PROFILES)) {
  const problems = [];
  for (const P of profiles) {
    const res = compose(works.map(makeItem), P), es = res.entries;
    if (es.length !== works.length || new Set(es.map((e) => e.it)).size !== works.length) problems.push(`${P.name}: every work must be placed exactly once`);
    for (const e of es) if (![e.x, e.z, e.ry, ...e.it.pull].every(Number.isFinite)) problems.push(`${P.name}: non-finite placement for ${e.it.work.slug}`);
    for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length; j++) {
      for (const a of es[i].rects) for (const b of es[j].rects) {
        if (Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 1e-6 && Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) > 1e-6) {
          problems.push(`${P.name}: ${es[i].it.work.slug} overlaps ${es[j].it.work.slug}`);
        }
      }
    }
  }
  return [...new Set(problems)];
}
