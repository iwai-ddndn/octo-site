// TOP「Selected Works」の3Dシーン（Three.js）— ドリフト・ストリーム。
//
//  - 作品は重なりながら1本の帯に並ぶ。1作品の大きさは作品数で変えない
//  - 帯が枠に収まる間は止まっている（rest）。少しあふれたら往復して流れる（pan）。
//    画面幅の約1.5倍を超えたら輪になって流れ続ける（loop）。同じ作品は1つだけ
//  - 縦長（スマホ）では帯を奥と手前の2段に分ける
//  - ホバーは「持ち上がって開く」だけ（画面を横帯に分解する所作は入れない）
//  - 平面に貼る画像は切り取らない（contain）。余白は下の板の素材色
//
// データは build.mjs が書き出した DOM（.wk-slot）から読む。1作品＝1オブジェクト。
//   data-kind  : web（ノートPC）/ app（タブレット）/ book（本）/ file（鍵付き＝白いファイル＋南京錠）
//   data-cover : 前面の画像（cover）。無い・読めないときは題名の面
//   data-phone : 隣に立つスマートフォンの画面（gallery の1枚目）。鍵付き作品には無い
// 同じ DOM のリンクが、下の一覧（キーボード・スクリーンリーダー導線）とクリック先を兼ねる。鍵付き作品も専用ページへのリンク。
// WebGL を使えないときは main.js が .is-3d を外し、CSS の横スクロール表示に戻す。
import * as THREE from '../vendor/three/three.module.min.js';
import { RoundedBoxGeometry } from '../vendor/three/RoundedBoxGeometry.js';
import { RoomEnvironment } from '../vendor/three/RoomEnvironment.js';
import { TYPES, profileFor, makeItem, compose, composeLane, laneMode, clamp } from './works-layout.js?v=works3d-exposure-20261204';

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));                   // フレームレート非依存の追従
const ease = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));                                  // svc3d.js と同じ expo out
const back = (t) => (t <= 0 ? 0 : 1 + 2.4 * Math.pow(t - 1, 3) + 1.4 * Math.pow(t - 1, 2));  // svc3d.js と同じ「少し行き過ぎて戻る」
const wrapC = (x, C) => ((x + C / 2) % C + C) % C - C / 2;                                    // 輪の上の位置（-C/2 〜 C/2）
const pad = (n) => String(n).padStart(2, '0');
const TEXTURE_WAIT = 2500; // 画像を待つ上限（ms）。過ぎたら先に組み上げ、届いた画像から貼る

class Spring { // 半陰的オイラー。reduced-motion では即時
  constructor(k = 90, c = 14) { this.k = k; this.c = c; this.x = 0; this.v = 0; this.t = 0; }
  step(dt) {
    if (reduced) { this.x = this.t; this.v = 0; return this.x; }
    const a = this.k * (this.t - this.x) - this.c * this.v; this.v += a * dt; this.x += this.v * dt; return this.x;
  }
  snap() { this.x = this.t; this.v = 0; }
}

/* ---------------------------------------------------------------- 明るさ（ここだけで調整する）
   Works は白い紙・白い画面が、紙色のページ（#f7f6f2）の上に正面を向いて大きく並ぶ。Services と同じ光量のままだと、
   白い面がトーンマッピングの圧縮域（線形 0.76 以上）に入り、面の陰影も画像の明部もページの地色とほぼ同じ白に潰れる。
   主光（影と立体感を作る）はそのままにして、陰影を埋めてしまう全方位の補助光と全体の露出を下げ、
   白い面が圧縮域の手前に収まるようにする */
const LOOK = {
  exposure: 0.9,     // 全体の露出（1.0 → 0.9）
  env: 0.42,         // RoomEnvironment の強さ（0.55 → 0.42）
  hemi: 0.5,         // 半球光（0.7 → 0.5）
  key: 2.3,          // 主光（据え置き）
  rim: 0.9,          // 逆光（据え置き）
  screenGlow: 0.1,   // 画面の自発光（0.22 → 0.1）。画像の暗部が浮いて白っぽくなるのを抑える
  screenCoat: 0.35,  // 画面のクリアコート（0.55 → 0.35）。環境の映り込みによる白いもやを抑える
  printSheen: 0.12,  // 印刷面のシーン（0.25 → 0.12）。斜めから見たときの白いベールを抑える
};

/* ---------------------------------------------------------------- materials（Services の3Dと同じ素材。画面と印刷面だけ LOOK で抑える） */
const MAT = {
  paper: new THREE.MeshPhysicalMaterial({ color: '#f3f0e9', roughness: 0.72, sheen: 0.5, sheenRoughness: 0.7, sheenColor: new THREE.Color('#ffffff') }),
  white: new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: 0.5, clearcoat: 0.2, clearcoatRoughness: 0.5 }),
  or: new THREE.MeshPhysicalMaterial({ color: '#ff4d00', roughness: 0.42, clearcoat: 0.25, clearcoatRoughness: 0.35, envMapIntensity: 0.45 }),
  page: new THREE.MeshPhysicalMaterial({ color: '#ebe5d8', roughness: 0.85, sheen: 0.3, sheenRoughness: 0.8, sheenColor: new THREE.Color('#ffffff') }),
  line: new THREE.MeshPhysicalMaterial({ color: '#e4dfd4', roughness: 0.8 }),
};
const coverMat = (hex) => new THREE.MeshPhysicalMaterial({ color: hex, roughness: 0.66, sheen: 0.35, sheenRoughness: 0.75, sheenColor: new THREE.Color('#ffffff') });
const printMat = () => new THREE.MeshPhysicalMaterial({ roughness: 0.62, sheen: LOOK.printSheen, sheenRoughness: 0.8, sheenColor: new THREE.Color('#ffffff') });
const screenMat = () => {
  const m = new THREE.MeshPhysicalMaterial({ roughness: 0.32, clearcoat: LOOK.screenCoat, clearcoatRoughness: 0.18, emissive: new THREE.Color('#ffffff'), emissiveIntensity: LOOK.screenGlow });
  m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = -1; // 下の白い板との Z ファイティング防止
  return m;
};

/* ---------------------------------------------------------------- geometry kit */
const geoCache = new Map();
function rrShape(w, h, r) {
  r = Math.max(0.0005, Math.min(r, w / 2, h / 2));
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return s;
}
function slabGeo(w, h, d, r) {
  const k = [w, h, d, r].map((v) => v.toFixed(3)).join();
  if (geoCache.has(k)) return geoCache.get(k);
  const b = Math.min(d * 0.45, 0.05, w / 4, h / 4);
  const g = new THREE.ExtrudeGeometry(rrShape(w - 2 * b, h - 2 * b, r - b), {
    depth: Math.max(d - 2 * b, 0.0005), bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 4, curveSegments: 10,
  });
  g.translate(0, 0, -(d - 2 * b) / 2);
  g.computeVertexNormals();
  geoCache.set(k, g);
  return g;
}
// 影の方針: 本体（厚みのある板）は影を落として受ける。実画像の面・本文の薄紙は「受けるが落とさない」
const mesh = (geo, mat, cast = true) => { const m = new THREE.Mesh(geo, mat); m.castShadow = cast; m.receiveShadow = true; return m; };
const slab = (w, h, d, r, mat, cast = true) => mesh(slabGeo(w, h, d, r), mat, cast);
const pill = (w, h, d, mat, cast = true) => slab(w, h, d, h / 2, mat, cast);
const put = (parent, obj, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => { obj.position.set(x, y, z); obj.rotation.set(rx, ry, rz); parent.add(obj); return obj; };
const group = () => new THREE.Group();
const UNIT_PLANE = new THREE.PlaneGeometry(1, 1);

/* ---------------------------------------------------------------- 画像の面（object-fit: contain 相当。画像は切り取らない）
   面の最大寸法 (maxW × maxH) の中に、画像の縦横比のまま全体が入る大きさの板を中央に置く。
   余った部分には、すぐ下にあるモデルの板（画面は白、表紙は表紙色）がそのまま見える。
   UV は常に画像全体（0〜1）。縦横比は読み込んだ画像の実寸から取る。画像が届くまで面は出さない */
function face(parent, maxW, maxH, z, screen) {
  const mat = screen ? screenMat() : printMat();
  const m = put(parent, mesh(UNIT_PLANE, mat, false), 0, 0, z);
  m.visible = false;
  return {
    maxW, maxH,
    set(tex) {
      const im = tex.image, ia = im && im.width && im.height ? im.width / im.height : maxW / maxH;
      if (ia > maxW / maxH) m.scale.set(maxW, maxW / ia, 1); else m.scale.set(maxH * ia, maxH, 1);
      mat.map = tex;
      if (screen) mat.emissiveMap = tex;
      mat.needsUpdate = true;
      m.visible = true;
    },
  };
}
// cover が無い・読めない作品の面: 紙色に網点、題名だけ。画像は作らない
function titleTexture(title, W, H, aniso) {
  const pw = 768, ph = Math.max(96, Math.round((pw * H) / W));
  const c = document.createElement('canvas'); c.width = pw; c.height = ph;
  const g = c.getContext('2d');
  g.fillStyle = '#f7f6f2'; g.fillRect(0, 0, pw, ph);
  g.fillStyle = 'rgba(255, 77, 0, 0.16)';
  for (let y = 11; y < ph; y += 22) for (let x = 11; x < pw; x += 22) { g.beginPath(); g.arc(x, y, 6.5, 0, Math.PI * 2); g.fill(); }
  const fs = Math.round(Math.min(pw, ph) * 0.12), maxW = pw * 0.78;
  g.font = `700 ${fs}px Archivo, "Noto Sans JP", system-ui, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const units = /\s/.test(title) ? title.split(/(\s+)/) : [...title], lines = [''];
  for (const u of units) {
    const cur = lines[lines.length - 1];
    if (cur && g.measureText(cur + u).width > maxW) lines.push(u.trim()); else lines[lines.length - 1] = cur + u;
  }
  const shown = lines.map((l) => l.trim()).filter(Boolean).slice(0, 4), lh = fs * 1.25;
  // 題名の下だけ紙色に戻して読みやすくする
  g.fillStyle = '#f7f6f2';
  g.fillRect(pw * 0.06, ph / 2 - (shown.length * lh) / 2 - fs * 0.5, pw * 0.88, shown.length * lh + fs);
  g.fillStyle = '#ff4d00';
  shown.forEach((l, i) => g.fillText(l, pw / 2, ph / 2 + (i - (shown.length - 1) / 2) * lh, pw * 0.84));
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso;
  return t;
}

/* ================================================================= モデル（すべて「底辺の中央」が原点、+Z が表）
   戻り値: { g, cover（前面の画像の面。鍵付きは無し）, update(ex, h, dt) }  ex=開き / h=持ち上がり */
// 本: 裏表紙＋本文＋扇に開く紙＋背で蝶番した表紙
function book(it) {
  const { w, h, d, color, sheets = 3 } = it.spec, open = it.type.open;
  const g = group(), cc = Math.min(0.026, d * 0.2);
  put(g, slab(w, h, cc, 0.03, coverMat(color)), 0, h / 2, -d / 2 + cc / 2);
  const bd = Math.max(0.006, d - cc * 2 - sheets * 0.012);
  put(g, slab(w - 0.05, h - 0.06, bd, 0.02, MAT.page), -0.02, h / 2, -d / 2 + cc + bd / 2);
  const leaves = [];
  for (let i = 0; i < sheets; i++) {
    const hg = put(g, group(), -w / 2 + 0.01, h / 2, -d / 2 + cc + bd + 0.006 + i * 0.012);
    put(hg, slab(w - 0.06, h - 0.07, 0.008, 0.015, MAT.paper, false), (w - 0.06) / 2, 0, 0);
    leaves.push(hg);
  }
  const hinge = put(g, group(), -w / 2, h / 2, d / 2 - cc / 2);
  const cv = put(hinge, group(), w / 2, 0, 0);
  put(cv, slab(w, h, cc, 0.03, coverMat(color)), 0, 0, 0);
  const cover = face(cv, w - 0.02, h - 0.02, cc / 2 + 0.002, false); // 表紙画像は全体を収める。余白は下の表紙の板（表紙色）
  return {
    g, cover,
    update(ex) {
      const e = Math.min(1.25, Math.max(0, ex)); // 行き過ぎ（クリックの弾み）でも開きすぎない
      hinge.rotation.y = -open * e;
      leaves.forEach((l, i) => { l.rotation.y = -open * e * (0.25 + 0.6 * (i + 1) / (leaves.length + 1)); });
    },
  };
}
// web: ノートPC
function laptop() {
  const g = group();
  put(g, slab(3.4, 2.3, 0.13, 0.16, MAT.paper), 0, 0.065, 0, -Math.PI / 2);
  const keyGeo = new RoundedBoxGeometry(0.18, 0.05, 0.18, 2, 0.035);
  const cols = 14, rows = 5, keys = new THREE.InstancedMesh(keyGeo, MAT.or, cols * rows + 1);
  keys.castShadow = true; keys.receiveShadow = true;
  const m4 = new THREE.Matrix4();
  let n = 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { m4.makeTranslation(-1.33 + c * 0.205, 0.15, -0.92 + r * 0.205); keys.setMatrixAt(n++, m4); }
  m4.compose(new THREE.Vector3(0, 0.15, 0.13), new THREE.Quaternion(), new THREE.Vector3(5.0, 1, 1));
  keys.setMatrixAt(n++, m4);
  g.add(keys);
  put(g, slab(1.1, 0.68, 0.02, 0.07, MAT.white), 0, 0.135, 0.7, -Math.PI / 2);
  const hinge = put(g, group(), 0, 0.13, -1.12, -0.29);
  put(hinge, slab(3.4, 2.2, 0.08, 0.16, MAT.paper), 0, 1.1, 0);
  const scr = put(hinge, group(), 0, 1.1, 0.05);
  put(scr, slab(3.14, 1.96, 0.02, 0.08, MAT.white), 0, 0, 0);
  const cover = face(scr, 3.0, 1.84, 0.012, true);
  return { g, cover, update(ex, h) { hinge.rotation.x = -0.29 + 0.1 * h; } };
}
// app: タブレット（スタンド付き）
function tablet() {
  const g = group();
  const body = put(g, group(), 0, 0.92, 0);
  put(body, slab(2.5, 1.84, 0.1, 0.16, MAT.paper), 0, 0, 0);
  const s = put(body, group(), 0, 0, 0.055);
  put(s, slab(2.32, 1.66, 0.015, 0.1, MAT.white), 0, 0, 0);
  const cover = face(s, 2.22, 1.56, 0.009, true);
  put(g, slab(0.9, 1.3, 0.06, 0.08, MAT.or), 0, 0.72, -0.42, 0.55);
  return { g, cover, update() {} };
}
// file: 鍵付き作品。白いファイル＋オレンジの南京錠。画像は貼らない（題名も面には出さない）
//   ホバーで前板が少し開く。解錠は専用ページ（works/<slug>/）で行うので、ここでは錠は閉じたまま
function lockedFile() {
  const g = group(), W = 2.4, H = 1.8, FH = H - 0.3;
  put(g, slab(W, H, 0.05, 0.1, MAT.white), 0, H / 2, -0.07);
  put(g, slab(0.95, 0.42, 0.05, 0.1, MAT.white), -W / 2 + 0.475, H + 0.08, -0.07);
  const paper = put(g, group(), 0, 0, 0);
  put(paper, slab(W - 0.2, H - 0.22, 0.012, 0.04, MAT.paper, false), 0.03, H / 2 + 0.07, -0.036);
  put(paper, slab(W - 0.2, H - 0.22, 0.012, 0.04, MAT.white, false), -0.02, H / 2 + 0.03, -0.02);
  [[0.62, 0.9, MAT.or], [0.44, 1.5, MAT.line], [0.28, 1.25, MAT.line], [0.12, 1.4, MAT.line], [-0.04, 0.8, MAT.or]].forEach(([y, w, mat]) => {
    put(paper, pill(w, 0.07, 0.008, mat, false), -W / 2 + 0.26 + w / 2, H / 2 + 0.03 + y, -0.011);
  });
  const hinge = put(g, group(), 0, 0.03, 0.02);
  put(hinge, slab(W, FH, 0.05, 0.1, MAT.paper), 0, FH / 2, 0);
  const lock = put(hinge, group(), 0, FH / 2 - 0.02, 0.025);
  put(lock, mesh(new RoundedBoxGeometry(0.78, 0.6, 0.22, 3, 0.09), MAT.or), 0, -0.14, 0.11);
  put(lock, mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.02, 20), MAT.white, false), 0, -0.09, 0.222, Math.PI / 2);
  put(lock, slab(0.05, 0.17, 0.02, 0.02, MAT.white, false), 0, -0.19, 0.222);
  const sh = put(lock, group(), 0.22, 0.16, 0.11); // 右の脚が軸
  put(sh, mesh(new THREE.TorusGeometry(0.22, 0.06, 12, 28, Math.PI), MAT.or), -0.22, 0.12, 0);
  const leg = new THREE.CylinderGeometry(0.06, 0.06, 0.14, 14);
  put(sh, mesh(leg, MAT.or), -0.44, 0.05, 0);
  put(sh, mesh(leg, MAT.or), 0, 0.05, 0);
  return { g, cover: null, update(ex) { hinge.rotation.x = 0.1 + 0.16 * clamp(ex, 0, 1.25); } };
}
// スマートフォン（gallery の1枚目）。本体の隣に立ち、同じ持ち上がり・リンクに乗る
function phone(parent, [x, z, ry]) {
  const ph = put(parent, group(), x, 0, z, 0, ry);
  const phl = put(ph, group(), 0, 0, 0, -0.1);
  const body = put(phl, group(), 0, 1.0, 0);
  put(body, slab(0.98, 2.0, 0.1, 0.17, MAT.paper), 0, 0, 0);
  const ps = put(body, group(), 0, 0, 0.055);
  put(ps, slab(0.86, 1.86, 0.015, 0.12, MAT.white), 0, 0, 0);
  const screen = face(ps, 0.8, 1.74, 0.009, true);
  put(ps, pill(0.24, 0.06, 0.02, MAT.or), 0, 0.82, 0.02);
  return { screen, update(h) { ph.position.y = 0.12 * h; ph.rotation.y = ry + 0.2 * h; } };
}
const BUILD = { web: laptop, app: tablet, book, file: lockedFile };

/* ---------------------------------------------------------------- 床の網点影（Services と同じ刷り方） */
function projectedDotShadowMaterial() {
  const m = new THREE.ShadowMaterial({ color: '#ff5a14', opacity: 0.42 });
  m.depthWrite = false; m.depthTest = true; m.toneMapped = false;
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uDotPitch = { value: 0.16 };
    shader.uniforms.uDotRadius = { value: 0.17 };
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'varying vec2 vGroundXZ;\nvoid main() {')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGroundXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', `varying vec2 vGroundXZ; uniform float uDotPitch, uDotRadius;
        void main() {`)
      .replace('gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) );', `
        vec2 grid = mat2(0.70710678, -0.70710678, 0.70710678, 0.70710678) * vGroundXZ / uDotPitch;
        float row = floor(grid.y);
        vec2 cell = vec2(fract(grid.x - mod(row, 2.0) * 0.5), fract(grid.y)) - 0.5;
        float d = length(cell);
        float aa = max(0.0001, 0.65 * length(vec2(dFdx(grid.x), dFdy(grid.y))));
        float dotFill = 1.0 - smoothstep(uDotRadius - aa, uDotRadius + aa, d);
        float footprint = max(length(dFdx(grid)), length(dFdy(grid)));
        dotFill = mix(dotFill, 3.14159265 * uDotRadius * uDotRadius, smoothstep(0.3, 0.65, footprint));
        float coverage = clamp(1.0 - getShadowMask(), 0.0, 1.0);
        gl_FragColor = vec4(color, opacity * coverage * dotFill);`);
  };
  m.customProgramCacheKey = () => 'octo-works-dots-v1';
  return m;
}

/* ================================================================= stage */
export function init(section) {
  const stage = section.querySelector('.wk-stage'), titleEl = section.querySelector('.sec-title'), more = section.querySelector('.sec-head .link-more');
  const slots = [...section.querySelectorAll('.wk-slot')];
  if (!stage || !titleEl || !slots.length) throw new Error('[works3d] no works to show');

  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  r.shadowMap.enabled = true;
  r.shadowMap.type = THREE.PCFSoftShadowMap;
  r.outputColorSpace = THREE.SRGBColorSpace;
  r.toneMapping = THREE.NeutralToneMapping;
  r.toneMappingExposure = LOOK.exposure;

  const host = document.createElement('div');
  host.className = 'wk-gl';
  host.setAttribute('aria-hidden', 'true');
  host.appendChild(r.domElement);
  // ホバーラベル: オブジェクトの上端に付くチップ
  const chip = document.createElement('div');
  chip.className = 'wk-chip mono';
  chip.setAttribute('aria-hidden', 'true');
  chip.innerHTML = '<span class="wk-chip-no"></span><span class="wk-chip-tt"></span><span class="wk-chip-kd"></span><span class="wk-chip-go">→</span>';
  const [chipNo, chipTitle, chipKind] = chip.children;
  const bar = document.createElement('i');
  bar.className = 'wk-bar';
  bar.setAttribute('aria-hidden', 'true');
  section.insertBefore(host, stage);
  section.appendChild(chip);
  stage.appendChild(bar);

  // 光
  const scene = new THREE.Scene();
  scene.environment = new THREE.PMREMGenerator(r).fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = LOOK.env;
  scene.add(new THREE.HemisphereLight('#ffffff', '#f4c9ab', LOOK.hemi));
  const LDIR = new THREE.Vector3(-4.5, 9, 6).normalize();
  const key = new THREE.DirectionalLight('#fff8ee', LOOK.key);
  key.castShadow = true;
  key.shadow.bias = -0.0005; key.shadow.normalBias = 0.025;
  scene.add(key, key.target);
  const rim = new THREE.DirectionalLight('#ffe3cf', LOOK.rim);
  rim.position.set(5, 3, -6);
  scene.add(rim);

  const pivot = new THREE.Group();
  scene.add(pivot);

  // 床（網点の落ち影＋ごく淡い実影）。床そのものは描かない
  const solid = new THREE.Mesh(new THREE.PlaneGeometry(80, 60), new THREE.ShadowMaterial({ color: '#3a2414', opacity: 0.1, depthWrite: false }));
  solid.rotation.x = -Math.PI / 2; solid.position.y = -0.03; solid.receiveShadow = true;
  const dots = new THREE.Mesh(new THREE.PlaneGeometry(80, 60), projectedDotShadowMaterial());
  dots.rotation.x = -Math.PI / 2; dots.position.y = -0.025; dots.receiveShadow = true;
  scene.add(solid, dots);

  /* --- 作品 → アイテム（1作品＝1アイテム）。DOM の並び順＝帯の並び順（左から） --- */
  const loader = new THREE.TextureLoader(), aniso = r.capabilities.getMaxAnisotropy(), pending = [];
  const load = (url, onLoad, onFail) => pending.push(new Promise((done) => {
    loader.load(url, (t) => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; onLoad(t); done(); }, undefined, () => { onFail?.(); done(); });
  }));
  const items = slots.map((slot, i) => {
    const d = slot.dataset, hit = slot.querySelector('.wk-hit');
    const work = { slug: d.slug || `work-${i + 1}`, kind: TYPES[d.kind] ? d.kind : undefined, locked: slot.classList.contains('is-locked'),
      cover: d.cover || '', phone: d.phone || '', cw: +d.cw || 0, ch: +d.ch || 0,
      title: slot.querySelector('.wk-ttl')?.textContent.trim() || '', no: pad(i + 1), slot, hit };
    const it = makeItem(work), T = it.type;
    const model = BUILD[it.kind](it);
    const root = put(pivot, group()), hov = put(root, group()), lean = put(hov, group(), 0, 0, 0, it.lean0);
    lean.add(model.g);
    const side = it.phone ? phone(hov, T.phone(it.spec)) : null;
    Object.assign(it, { model, side, root, hov, lean, leanCur: it.lean0, bx: 0, delay: 0,
      hx: new Spring(40, 12.6), hz: new Spring(40, 12.6), hr: new Spring(40, 12.6),
      h: new Spring(110, 16), e: new Spring(70, 9), p: new Spring(80, 14), tx: 0, ty: 0, cOff: new THREE.Vector3() });
    root.traverse((m) => { m.userData.item = it; });
    root.visible = false;
    // 画像。cover が無い・読めないときは題名の面。スマホの画面が読めないときは白い画面のまま
    if (model.cover) {
      const blank = () => model.cover.set(titleTexture(work.title, model.cover.maxW, model.cover.maxH, aniso));
      if (work.cover) load(work.cover, (t) => model.cover.set(t), blank); else blank();
    }
    if (side && work.phone) load(work.phone, (t) => side.screen.set(t));
    return it;
  });
  let texReady = !pending.length;
  Promise.race([Promise.all(pending), new Promise((done) => setTimeout(done, TEXTURE_WAIT))]).then(() => { texReady = true; });

  /* --- カメラ: 「いちばん幅のある1作品 × 帯の奥行き × いちばん高い作品」の箱を、DOM から測った描画枠へ収める。
         帯の長さは見ない。だから作品が増えても1作品の大きさは（ほぼ）変わらない --- */
  const cam = new THREE.PerspectiveCamera(20, 2, 0.1, 200), fitCam = cam.clone();
  const camGoal = { pos: new THREE.Vector3(), tgt: new THREE.Vector3() }, camCur = { pos: new THREE.Vector3(), tgt: new THREE.Vector3(), init: false };
  // 描画枠: 上は見出しの下側（headCover ぶんだけ文字にかぶる）、下は一覧の上。
  // 見出しの下に「All works」が回り込む幅では、そのリンクの下から
  function frameRect(P) {
    const hb = host.getBoundingClientRect(), tb = titleEl.getBoundingClientRect(), ib = stage.getBoundingClientRect();
    const W = hb.width, H = hb.height, g = Math.max(12, W * 0.025);
    const yBot = ib.top - hb.top - 14;
    let yTop = tb.bottom - hb.top - P.headCover * tb.height;
    if (more) { const mb = more.getBoundingClientRect(); if (mb.height && mb.top > tb.bottom - 4) yTop = Math.max(yTop, mb.bottom - hb.top + 8); }
    yTop = Math.max(0, Math.min(yTop, yBot - 160));
    return { x0: -1 + (2 * g) / W, x1: 1 - (2 * g) / W, y0: 1 - (2 * yBot) / H, y1: 1 - (2 * yTop) / H, aspect: (W - 2 * g) / Math.max(1, yBot - yTop) };
  }
  // 二分探索で距離を決め、枠とのずれをカメラ平面内の平行移動で詰める
  function fit(box, aspect, f, P) {
    const cs = [];
    for (let i = 0; i < 8; i++) cs.push(new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
    const tgt = box.getCenter(new THREE.Vector3()), tan = Math.tan(THREE.MathUtils.degToRad(fitCam.fov / 2)), v = new THREE.Vector3();
    fitCam.aspect = aspect; fitCam.updateProjectionMatrix();
    const place = (d) => { fitCam.position.set(tgt.x, tgt.y + d * P.elev, tgt.z + d); fitCam.lookAt(tgt); fitCam.updateMatrixWorld(true); };
    const bounds = () => {
      const b = { x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9 };
      for (const c of cs) { v.copy(c).project(fitCam); b.x0 = Math.min(b.x0, v.x); b.x1 = Math.max(b.x1, v.x); b.y0 = Math.min(b.y0, v.y); b.y1 = Math.max(b.y1, v.y); }
      return b;
    };
    let d = 30;
    for (let k = 0; k < 4; k++) {
      let lo = 2, hi = 300;
      for (let i = 0; i < 28; i++) { d = (lo + hi) / 2; place(d); const b = bounds(); (b.x1 - b.x0 <= f.x1 - f.x0 && b.y1 - b.y0 <= f.y1 - f.y0) ? (hi = d) : (lo = d); }
      d = hi; place(d);
      const b = bounds(), dist = d * Math.hypot(1, P.elev);
      const ex = (b.x0 + b.x1) / 2 - (f.x0 + f.x1) / 2;
      const ey = P.valign === 'top' ? b.y1 - f.y1 : (b.y0 + b.y1) / 2 - (f.y0 + f.y1) / 2;
      const right = new THREE.Vector3().setFromMatrixColumn(fitCam.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(fitCam.matrixWorld, 1);
      tgt.addScaledVector(right, ex * tan * aspect * dist).addScaledVector(up, ey * tan * dist);
    }
    place(d);
    camGoal.pos.copy(fitCam.position); camGoal.tgt.copy(tgt);
  }
  // 構図を測ってカメラを決め、「見えている帯の幅」を返す
  //   V    : 枠に確実に収まる帯の長さ（いちばん手前の奥行きで測る）
  //   Cmin : 輪にできる最小の周長（いちばん奥で見える幅＋最大の作品幅＋余白。これより短い輪は、巻き戻る瞬間が画面に入る）
  //   ppu  : 帯の 1 単位が画面の何 px か（ドラッグ量の換算）
  const q = new THREE.Vector3(), b1 = new THREE.Box3();
  function frame(res, P, cw, ch) {
    const f = frameRect(P), box = new THREE.Box3();
    pivot.rotation.set(0, 0, 0);
    for (const e of res.entries) {
      const it = e.it;
      it.root.position.set(0, 0, e.z); it.root.rotation.set(0, e.ry, 0); it.root.scale.setScalar(1);
      it.hov.position.set(0, 0, 0); it.hov.rotation.set(0, 0, 0); it.lean.rotation.x = it.leanP;
      it.model.update(0, 0, 0); it.side?.update(0);
    }
    pivot.updateMatrixWorld(true);
    for (const e of res.entries) { b1.setFromObject(e.it.root); box.union(b1); b1.getCenter(e.it.cOff); e.it.cOff.z -= e.z; }
    fit(box, cw / ch, f, P);
    const fwd = camGoal.tgt.clone().sub(camGoal.pos), D = fwd.length();
    fwd.normalize();
    const tanH = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * (cw / ch);
    let vMax = 0, vMin = 1e9;
    for (const y of [0, box.max.y]) for (const z of [box.min.z, box.max.z]) {
      const d = q.set(camGoal.pos.x, y, z).sub(camGoal.pos).dot(fwd) * tanH;
      vMax = Math.max(vMax, d); vMin = Math.min(vMin, d);
    }
    return { box, vMax, V: vMin * (f.x1 - f.x0), Cmin: 2 * vMax + (box.max.x - box.min.x) + 1.2, ppu: cw / (2 * D * tanH) };
  }

  /* --- 状態 --- */
  const state = { P: null, laneSig: '', yaw: 0, lanes: [], vMax: 10, ppu: 100, canDrag: false, info: '' };
  if (items.length > 7) section.dataset.many = '';

  function layout() {
    const cw = host.clientWidth, ch = host.clientHeight;
    if (!cw || !ch) return;
    const P = profileFor(cw, ch);
    state.P = P;
    section.dataset.mode = P.name;
    r.setPixelRatio(Math.min(devicePixelRatio || 1, P.dpr));
    r.setSize(cw, ch, false);
    cam.aspect = cw / ch; cam.updateProjectionMatrix();
    const sm = Math.min(P.shadow, r.capabilities.maxTextureSize);
    if (key.shadow.mapSize.x !== sm) { key.shadow.mapSize.set(sm, sm); if (key.shadow.map) { key.shadow.map.dispose(); key.shadow.map = null; } }

    // 配置 → カメラ → 帯の流し方。輪にするには少し短い帯は、重なりを緩めて（密度を下げて）輪の長さに合わせる
    let res = compose(items, P), fr = frame(res, P, cw, ch);
    const ovs = res.lanes.map(() => P.ov);
    let again = false;
    res.lanes.forEach((ln, k) => {
      if (ln.L <= fr.V || ln.L + P.seam >= fr.Cmin) return;
      let t = ln;
      for (let o = P.ov - 0.04; o >= P.ovMin - 1e-6 && t.L + P.seam < fr.Cmin; o -= 0.04) t = composeLane(ln.list, P, o);
      if (t !== ln && t.L + P.seamMax >= fr.Cmin) { ovs[k] = t.ov; again = true; }
    });
    if (again) { res = compose(items, P, ovs); fr = frame(res, P, cw, ch); }
    state.vMax = fr.vMax; state.ppu = fr.ppu;

    const first = !camCur.init;
    res.entries.forEach((e, i) => {
      const it = e.it;
      it.hx.t = e.x; it.hz.t = e.z; it.hr.t = e.ry;
      if (first) { it.hx.snap(); it.hz.snap(); it.hr.snap(); it.leanCur = it.leanP; it.delay = Math.min(0.45, i * 0.07); }
    });
    if (first) { camCur.pos.copy(camGoal.pos); camCur.tgt.copy(camGoal.tgt); camCur.init = true; state.yaw = P.yaw; }

    // 段ごとの流し方: rest（収まる）／pan（少しあふれる → 端から端へ往復）／loop（輪になって流れ続ける）
    const laneSig = `${P.name}|${items.length}`, old = state.lanes;
    state.lanes = res.lanes.map((ln, k) => {
      const m = laneMode(ln.L, fr.V, fr.Cmin, P);
      const dir = k % 2 ? -1 : 1, s0 = -dir * m.over;               // 帯の頭（奇数段は尻）を枠の端にそろえて始める
      const o = old[k], keep = !!o && laneSig === state.laneSig && o.loop === m.loop;
      const s = !o ? s0 : (o.loop && !keep ? wrapC(o.s, o.C) : o.s);
      return { mode: m.mode, loop: m.loop, C: m.C, A: m.A, L: ln.L, ov: ln.ov, dir: keep ? o.dir : dir, s, sT: keep ? o.sT : s0 };
    });
    state.laneSig = laneSig;
    state.canDrag = state.lanes.some((l) => l.loop || l.A > 0);
    section.classList.toggle('can-drag', state.canDrag);

    // 影のカメラ: 見えている帯の範囲に合わせる
    const c = fr.box.getCenter(new THREE.Vector3());
    c.x = 0;
    const R = Math.hypot(fr.vMax + 1.5, (fr.box.max.z - fr.box.min.z) / 2 + 0.8, fr.box.max.y / 2);
    key.target.position.copy(c);
    key.position.copy(c).addScaledVector(LDIR, R + 10);
    Object.assign(key.shadow.camera, { left: -R, right: R, top: R, bottom: -R, near: 0.5, far: 2 * R + 12 });
    key.shadow.camera.updateProjectionMatrix();

    state.info = `${P.name} n=${items.length} ` + state.lanes.map((l, k) => `[lane${k} ${l.mode} L=${l.L.toFixed(2)} ov=${l.ov.toFixed(2)}${l.loop ? ` C=${l.C.toFixed(2)}` : ''}]`).join(' ')
      + ` V=${fr.V.toFixed(2)} Cmin=${fr.Cmin.toFixed(2)} ppu=${fr.ppu.toFixed(1)}`;
  }

  /* --- 一覧（DOM のリンク／ボタン）: ホバー・フォーカスで、その作品が流れてきて開く --- */
  let forced = null;
  for (const it of items) {
    const a = it.work.hit;
    if (!a) continue;
    const on = () => { forced = it; }, off = () => { if (forced === it) forced = null; };
    a.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') on(); });
    a.addEventListener('pointerleave', off);
    a.addEventListener('focus', on); a.addEventListener('blur', off);
  }

  const ro = new ResizeObserver(layout);
  ro.observe(host); ro.observe(stage);
  layout();
  document.fonts?.ready.then(layout); // 見出しの字面が決まってから測り直す

  /* --- 入力 --- */
  const sx = new Spring(60, 12), sy = new Spring(60, 12); // カーソル傾き
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), ptr = { x: 0, y: 0, in: false, t: 0 };
  // drag: 押している1本のポインター。x0/y0＝押した位置、it＝押した瞬間にその下にあった作品（タッチ・ペン）
  const drag = { id: -1, x: 0, x0: 0, y0: 0, it: null, on: false, endT: -1e9, tapT: -1e9 };
  let scrollT = -1e9; // ページが最後にスクロールした時刻。慣性スクロールを止めるためのタッチは、作品のタップにしない
  addEventListener('scroll', () => { scrollT = performance.now(); }, { passive: true });
  const DRAG_START = { mouse: 8, touch: 12, pen: 10 }; // 横にこれだけ動いたらドラッグ（px）。指は揺れるので広め
  const TAP_SLOP = 14;                                  // 指を離すまでの移動がこれ以内ならタップ（px）
  let hot = null, cand = null, candT = 0, sticky = null, lastType = 'mouse', cursor = '';
  const setPtr = (e) => {
    const b = host.getBoundingClientRect();
    ptr.x = e.clientX - b.left; ptr.y = e.clientY - b.top;
    ndc.set((ptr.x / b.width) * 2 - 1, -(ptr.y / b.height) * 2 + 1);
  };
  section.addEventListener('pointermove', (e) => {
    lastType = e.pointerType || 'mouse';
    // 横ドラッグ＝帯を流す（マウスもタッチも）。縦のスワイプはページのスクロールに渡す（touch-action: pan-y）
    // ドラッグの開始は「押した位置からの横の移動量」で決める。移動量の累計で決めると、指の細かい揺れだけで
    // タップがドラッグ扱いになり、何も起きなくなる
    if (e.pointerId === drag.id) {
      const dx = e.clientX - drag.x;
      drag.x = e.clientX;
      if (!drag.on && Math.abs(e.clientX - drag.x0) > (DRAG_START[lastType] || 8) && state.canDrag) {
        drag.on = true; sticky = null; ptr.in = false;
        section.classList.add('is-drag'); chip.classList.remove('is-press');
        try { host.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
      }
      if (drag.on) { for (const ln of state.lanes) ln.sT -= dx / state.ppu; return; }
    }
    if (lastType === 'touch') return;
    setPtr(e); ptr.in = true; ptr.t = performance.now(); sticky = null;
    sx.t = clamp(ndc.x, -1.2, 1.2); sy.t = clamp(-ndc.y, -1.2, 1.2);
  });
  section.addEventListener('pointerleave', () => { ptr.in = false; sx.t = 0; sy.t = 0; });
  // 指（・ペン）を離したとき: ドラッグでも縦スクロール（pointercancel）でもなければタップ。1回のタップで詳細へ進む。
  // ブラウザが後から合成する click には頼らない（その click は下の click ハンドラーで無視し、二重に処理しない）
  const endDrag = (e) => {
    if (e.pointerId !== drag.id) return;
    const dragged = drag.on, it = drag.it, now = performance.now();
    if (dragged) { drag.endT = now; section.classList.remove('is-drag'); }
    drag.id = -1; drag.on = false; drag.it = null;
    if ((e.pointerType || 'mouse') === 'mouse') return; // マウスは click で処理する
    drag.tapT = now;
    if (e.type !== 'pointerup' || dragged || Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > TAP_SLOP) return;
    if (it) tap(it, e); else sticky = null;
  };
  addEventListener('pointerup', endDrag);
  addEventListener('pointercancel', endDrag);
  addEventListener('pageshow', (e) => { if (e.persisted) sticky = null; }); // 「戻る」で復元されたとき、開いたままにしない
  // トラックパッドの横スワイプでも流れる（縦のホイールはページのスクロールのまま）
  section.addEventListener('wheel', (e) => {
    if (!state.canDrag || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    e.preventDefault();
    for (const ln of state.lanes) ln.sT += e.deltaX / state.ppu;
  }, { passive: false });
  const pick = () => {
    ray.setFromCamera(ndc, cam);
    for (const h of ray.intersectObjects(pivot.children, true)) {
      const it = h.object.userData.item;
      if (it && it.root.visible) return it;
    }
    return null;
  };
  // マウス: 押した瞬間に少し弾み（e.v += 7）、離したら詳細へ。押したまま横へ動かしたらドラッグ
  // タッチ・ペン: 押した瞬間に指の下の作品を決めておき、離したら（endDrag）1回のタップで詳細へ。
  //   離すまでに帯が流れたり、作品が持ち上がって位置が変わったりしても外さない
  host.addEventListener('pointerdown', (e) => {
    if (e.isPrimary === false) return; // 2本目の指は見ない
    lastType = e.pointerType || 'mouse';
    drag.id = e.pointerId; drag.x = drag.x0 = e.clientX; drag.y0 = e.clientY; drag.on = false; drag.it = null;
    if (lastType === 'mouse') { if (hot) { hot.e.v += 7; chip.classList.add('is-press'); } return; }
    if (performance.now() - scrollT < 120) return;
    setPtr(e);
    drag.it = pick();
  });
  // タップした作品を開いて（チップも出る）、そのまま詳細へ。遷移ワイプの間、開いた姿が見える
  function tap(it, e) {
    sticky = it; it.e.v += 7;
    go(it, e);
  }
  host.addEventListener('click', (e) => {
    chip.classList.remove('is-press');
    const now = performance.now();
    if (now - drag.endT < 300) return; // ドラッグの終わりはクリックにしない
    if (now - drag.tapT < 700) return; // タッチ・ペンは pointerup で処理済み（ブラウザが合成した click）
    if ((e.pointerType || lastType) !== 'mouse') { // pointerup を経ずに届いた click の保険
      setPtr(e);
      const it = pick();
      if (it) tap(it, e); else sticky = null;
      return;
    }
    if (hot) go(hot, e);
  });
  // 詳細へ。DOM のリンクを押したことにする（遷移ワイプは main.js の既存の処理。鍵付き作品も専用ページへのリンク）
  function go(it, e) {
    const a = it.work.hit;
    if (!a) return;
    if (!a.href) { a.click(); return; }
    if (e && (e.metaKey || e.ctrlKey || e.shiftKey)) { window.open(a.href, '_blank', 'noopener'); return; }
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX: e?.clientX || 0, clientY: e?.clientY || 0 }));
  }
  const v = new THREE.Vector3(), bx3 = new THREE.Box3();

  /* --- ループ --- */
  let inView = false, started = 0, last = performance.now(), shown = null, chipX = 0, chipY = 0;
  new IntersectionObserver(([e]) => { inView = e.isIntersecting; }, { threshold: [0, 0.1] }).observe(section);

  function tick(now) {
    requestAnimationFrame(tick);
    if (!inView || !state.P || !texReady) { last = now; return; }
    if (!started) started = now;
    const dt = Math.min(1 / 30, (now - last) / 1000); last = now;
    const t = now / 1000, P = state.P;
    const intro = reduced ? 1 : ease(clamp((now - started) / 2000, 0, 1));
    const ready = clamp(intro * 1.6 - 0.6, 0, 1); // 組み上がってから開く

    // ホバー対象: 一覧 > ポインター > タッチで選んだもの。80ms のヒステリシス。
    // 止めたままのカーソルは、流れてきた作品を新しくつかまない（つかむたびに帯が止まってしまうため）。
    // いま開いている作品は、カーソルが乗っている間そのまま
    let want = forced;
    if (!want) {
      if (ptr.in) { want = ready > 0.5 ? pick() : null; if (want && want !== hot && now - ptr.t > 1200) want = null; }
      else want = sticky;
    }
    if (want !== cand) { cand = want; candT = now; }
    if (cand !== hot && (now - candT > 80 || !cand)) hot = cand;
    const over = !!hot && ptr.in;
    section.classList.toggle('is-hot', over);
    const cur = over ? (hot.work.locked ? 'Open' : 'View') : '';
    if (cur !== cursor) { cursor = cur; if (cur) host.dataset.cursor = cur; else delete host.dataset.cursor; }

    // 帯の流れ。作品に触れている間・ドラッグ中は止まる。一覧で選んだ作品は中央へ流れてくる
    if (forced) {
      const ln = state.lanes[forced.ln];
      if (ln) ln.sT = ln.loop ? ln.s + wrapC(forced.hx.t - ln.s, ln.C) : forced.hx.t;
    }
    const hold = !!hot || drag.on || reduced || ready < 1;
    for (const ln of state.lanes) {
      if (!hold) {
        if (ln.loop) ln.sT += ln.dir * P.flow * dt;
        else if (ln.A > 0) {
          ln.sT += ln.dir * P.flow * dt;
          if (ln.sT >= ln.A) ln.dir = -1; else if (ln.sT <= -ln.A) ln.dir = 1;
        }
      }
      if (!ln.loop) { const m = ln.A + (drag.on && ln.A > 0 ? 0.8 : 0); ln.sT = clamp(ln.sT, -m, m); }
      ln.s = reduced ? ln.sT : damp(ln.s, ln.sT, 6, dt);
    }

    // 全体の傾き
    const px = sx.step(dt), py = sy.step(dt);
    state.yaw = damp(state.yaw, P.yaw, 4, dt);
    pivot.rotation.y = state.yaw + px * P.tiltYaw + (reduced ? 0 : Math.sin(t * 0.35) * 0.012);
    pivot.rotation.x = py * P.tiltPitch;
    pivot.updateMatrixWorld(true);

    // カメラ（構図の組み替え時は滑らかに寄り直す）
    camCur.pos.x = damp(camCur.pos.x, camGoal.pos.x, 5, dt); camCur.pos.y = damp(camCur.pos.y, camGoal.pos.y, 5, dt); camCur.pos.z = damp(camCur.pos.z, camGoal.pos.z, 5, dt);
    camCur.tgt.x = damp(camCur.tgt.x, camGoal.tgt.x, 5, dt); camCur.tgt.y = damp(camCur.tgt.y, camGoal.tgt.y, 5, dt); camCur.tgt.z = damp(camCur.tgt.z, camGoal.tgt.z, 5, dt);
    if (reduced) { camCur.pos.copy(camGoal.pos); camCur.tgt.copy(camGoal.tgt); }
    cam.position.copy(camCur.pos); cam.lookAt(camCur.tgt);

    const hx0 = hot ? hot.bx : null, hln = hot ? hot.ln : -1;
    for (const it of items) {
      const on = it === hot;
      // 前を塞がれた作品は、引き抜き終わってから開き、閉じ終わってから戻す
      it.h.t = (on || (it.blocked && it.e.x > 0.15)) ? ready : 0;
      it.e.t = on && (!it.blocked || it.h.x > 0.75) ? ready : 0;
      const h = clamp(it.h.step(dt), 0, 1.15), ex = Math.max(0, it.e.step(dt));
      const u = it.hx.step(dt), z = it.hz.step(dt), ry = it.hr.step(dt);
      it.leanCur = reduced ? it.leanP : damp(it.leanCur, it.leanP, 6, dt);

      // 帯の上の位置 → 画面の x。輪のときは巻き戻る手前で縮めて消す（巻き戻る位置そのものは画面の外）
      const ln = state.lanes[it.ln] || state.lanes[0];
      const bx = ln.loop ? wrapC(u - ln.s, ln.C) : u - ln.s;
      const edge = ln.loop ? clamp((ln.C / 2 - Math.abs(bx)) / 0.8, 0, 1) : 1;
      it.bx = bx;
      // 隣は、開いた作品から少しだけ離れる
      it.p.t = (!on && hx0 !== null && it.ln === hln) ? Math.sign(bx - hx0 || 1) * 0.14 * Math.exp(-Math.abs(bx - hx0) / 2.6) : 0;
      const push = it.p.step(dt);

      // 登場: 上から順に「置かれる」
      const k = back(clamp((intro - it.delay) / (1 - it.delay), 0, 1));
      it.root.visible = Math.abs(bx) < state.vMax + 4; // 画面の外は描かない
      it.root.position.set(bx + push, 1.6 * (1 - k), z);
      it.root.rotation.set(0, ry, 0);
      it.root.scale.setScalar(Math.max(0.001, Math.min(1, k * 1.15) * edge));

      // ホバー: 引き抜く／持ち上げる → カメラへ向き直る → カーソルの方へ面を向ける（塞がれた作品は向きを変えない）
      let tx = 0, ty = 0;
      if (on && ptr.in && !forced) {
        v.copy(it.cOff).add(it.root.position).applyMatrix4(pivot.matrixWorld).project(cam);
        tx = clamp(ndc.x - v.x, -0.5, 0.5) * 2 * it.turnK; ty = clamp(ndc.y - v.y, -0.5, 0.5) * 2 * it.turnK;
      }
      it.tx = damp(it.tx, tx, 7, dt); it.ty = damp(it.ty, ty, 7, dt);
      const float = reduced ? 0 : Math.sin(t * 1.1 + it.home.x) * 0.03 * h;
      it.hov.position.set(it.pull[0] * h, it.pull[1] * h + float, it.pull[2] * h);
      it.hov.rotation.set(-it.ty * 0.1 * h, -(ry + state.yaw) * it.type.face * it.faceK * h + it.tx * 0.16 * h, 0);
      it.lean.rotation.x = it.leanCur * (1 - (it.blocked ? 0 : 0.55) * h);
      it.model.update(ex * it.openK, h, dt);
      it.side?.update(h);
    }

    r.render(scene, cam);

    // チップ（物の上端に付く）と一覧の強調
    if (hot !== shown) {
      shown = hot;
      if (hot) {
        chipNo.textContent = hot.work.no; chipTitle.textContent = hot.work.title;
        chipKind.textContent = hot.work.slot.querySelector('.wk-kind')?.textContent.trim() || '';
      }
      chip.classList.toggle('is-on', !!hot);
      items.forEach((it) => it.work.slot.classList.toggle('is-on', it === hot));
      bar.style.transform = `scaleX(${hot ? (items.indexOf(hot) + 1) / items.length : 0})`;
      // スマホの一覧（横スクロール）は、開いた作品の行まで送る
      if (hot && stage.scrollWidth > stage.clientWidth + 1) stage.scrollTo({ left: Math.max(0, hot.work.slot.offsetLeft - 16), behavior: reduced ? 'auto' : 'smooth' });
    }
    if (hot) {
      bx3.setFromObject(hot.root);
      bx3.getCenter(v); v.y = bx3.max.y; v.project(cam);
      const W = host.clientWidth, H = host.clientHeight, cw = chip.offsetWidth, chh = chip.offsetHeight;
      const x = clamp((v.x * 0.5 + 0.5) * W, cw / 2 + 8, W - cw / 2 - 8);
      const y = clamp((-v.y * 0.5 + 0.5) * H - 12, chh + 8, H - 8);
      const snap = chip.dataset.for !== hot.work.slug;
      chip.dataset.for = hot.work.slug;
      chipX = snap ? x : damp(chipX, x, 12, dt); chipY = snap ? y : damp(chipY, y, 12, dt);
      chip.style.transform = `translate3d(${(chipX - cw / 2).toFixed(1)}px, ${(chipY - chh).toFixed(1)}px, 0)`;
    } else chip.dataset.for = '';
  }
  requestAnimationFrame(tick);

  const api = { scene, cam, items, r, state }; // 検証用（state.info に構図の要約）
  window.__works3d = api;
  return api;
}
