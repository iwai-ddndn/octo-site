// 鍵付き作品（locked=true）の本文を、ビルド時にエンコードし、閲覧時に復元する。
// build.mjs（Node）とブラウザ（main.js から動的 import）で同じ実装を共有する。
//
// ⚠ これは軽い閲覧制限で、暗号学的な秘匿ではない（CMS.md 参照）。
//   目的は「ロック中にHTMLソースやDOMへ本文が平文で現れない」こと。
//   パスワード自体は出力に含めず、正しいパスワードで復元できたかを先頭の目印で判定する。

const MARK = 'octo-lock:v1\n';

// パスワード＋作品ごとのsaltから決まるバイト列（FNV-1a → mulberry32）
function keystream(pass, salt, n) {
  let h = 0x811c9dc5;
  for (const c of `${salt}\u0000${pass}`) {
    h ^= c.codePointAt(0);
    h = Math.imul(h, 0x01000193);
  }
  let a = h >>> 0;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    out[i] = (t ^ (t >>> 14)) & 255;
  }
  return out;
}

function xor(bytes, pass, salt) {
  const k = keystream(pass, salt, bytes.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] ^= k[i];
  return bytes;
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64) {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

export function encodeLocked(html, pass, salt) {
  return toBase64(xor(new TextEncoder().encode(MARK + html), String(pass), String(salt)));
}

// 正しいパスワードなら本文HTML、違えば null
export function decodeLocked(b64, pass, salt) {
  try {
    const text = new TextDecoder().decode(xor(fromBase64(String(b64)), String(pass), String(salt)));
    return text.startsWith(MARK) ? text.slice(MARK.length) : null;
  } catch {
    return null;
  }
}
