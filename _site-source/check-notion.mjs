// Notion への疎通確認（手動用）。何も書き出さず、画像も落とさない（sharp 不要）。
//   NOTION_TOKEN=... NOTION_DATABASE_ID=... node _site-source/check-notion.mjs
// 表示するのは、スキーマ検査の結果・公開行の件数と並び・再現できないブロックの警告だけ。本文やトークンは出さない。
import { loadNotionWorks } from './src/notion.mjs';

try {
  const { records, source } = await loadNotionWorks(process.env, { images: false });
  console.log(`source: ${source}`);
  records.forEach((r, i) => console.log(`${String(i + 1).padStart(2, '0')} ${r.slug} [${r.category[0]}]${r.locked ? ' locked' : ''}${r.featured ? '' : ' (TOP 上限の外)'} — ${r.title}`));
  if (!records.length) console.log('公開状態が「公開」の行はありません。');
} catch (error) {
  console.error(String(error.message));
  process.exitCode = 1;
}
