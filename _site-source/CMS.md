# 作品詳細のCMS運用

本番ソースはこの `_site-source/`。デザイン作業用の `logo_generative/redesign/` とは自動同期しません。
現在の公開対象は **UniEnterのみ**。他の既存4件は下書きのままです。

## 項目

`works` の確定スキーマは次の9項目です（2026-12-03 整理）。必須は `title` と `category`。

| フィールド | microCMSの型 | 表示 |
| --- | --- | --- |
| `title` | テキスト、必須 | 作品名 |
| `category` | セレクト、必須 | `web` / `uiux` / `graphic` / `ai`。一覧のフィルタ・詳細の Service |
| `slug` | テキスト、任意 | URL `works/<slug>/`。未入力ならコンテンツIDを使う。英小文字・数字・ハイフンのみ |
| `cover` | 画像、任意 | TOPの3Dオブジェクトの前面・一覧・詳細の先頭画像・詳細OGP |
| `gallery` | 複数画像、任意 | 詳細では登録順（先頭は全幅、以降は既存の幅配置。スマホでは1列）。**TOPでは1枚目がスマホ画面**（下記） |
| `body` | リッチエディタ、任意 | 記事形式の本文（下記） |
| `featured` | 真偽値、任意 | `false` ならTOPの Selected Works に出さない |
| `order` | 数値、任意 | 並び順（昇順）。API側に `order` が無い場合は公開日の新しい順 |
| `locked` | 真偽値、任意 | 鍵付き作品。`true` でTOPに白いファイル＋南京錠として並ぶ（下記） |

`subtitle` / `client` / `year` / `url` / `role` / `lead` / `sections` はCMSから削除しました（全コンテンツで値なしを確認済み）。
サイトのコードも `subtitle` / `client` / `year` / `url` / `role` を読み込み・表示しません。
`lead` / `sections` だけは UniEnter のベタ書き詳細（`src/unienter-detail.mjs`）が使っているため、
コード側の読み込み・表示が残っています（CMSに値が無ければ何も出ません）。新しい作品の本文は `body` で書いてください。

未入力の本文・ギャラリーは出力しません。画像キャプションや本文途中への画像挿入も `body` で行います。

### `gallery` の1枚目＝スマホ画面（運用ルール）

- TOPの3Dグリッドでは、`gallery` の **1枚目** をメインオブジェクト（cover の本／パネル）の隣に立つ
  スマートフォンの画面に表示します。縦長のスマホ画面キャプチャ（目安 9:19.5、例 1170×2532）を入れてください。
  画面の上端を基準に切り抜くので、横長の画像は左右が大きく切れます。
- スマホもメインと一緒に浮遊・揺れ、カード（オブジェクトの周りの余白やタイトルを含む）のどこをクリックしても同じ詳細ページを開きます。
- 2枚目・3枚目は従来どおり cover の後ろに重なるページとして表示します。
- `gallery` が空の作品にはスマホを出しません。鍵付き作品（`locked`）にも出しません。
- 詳細ページの `gallery` 表示は従来どおり（1枚目を全幅で表示）。スマホ画面用の画像も詳細の先頭に大きく出る点に注意してください。

### `body`（リッチエディタ）

- 見出し（h1はh2に読み替え）・段落・強調・リンク・リスト・引用・画像・表・コードをそのまま表示します。
- YouTube は `youtube-nocookie.com` の16:9埋め込みに統一し、画面幅に追従します。
  リッチエディタの埋め込み（Iframely）・`<iframe>`・動画URLのどれでも構いません。
- 出力前に `src/rich-text.mjs` でサニタイズします。スクリプト・`style`・イベント属性・`javascript:` リンク・
  YouTube以外の `iframe` は出力しません。YouTube以外の埋め込みはリンクとして残します。
- 空の本文（空段落だけ）は未入力扱いです。
- UniEnter の詳細は編集済み本文（`src/unienter-detail.mjs`）を優先し、`body` は使いません。

### 鍵付き作品（`locked`）

- TOPの Selected Works に、他の作品と同じグリッドで白いファイル＋オレンジの南京錠として並びます。
  クリックでパスワードを求め、正しければ `category`・`body`・`gallery` をその場で開きます
（ローカルのサンプルでは `lead`・`sections` も）。
- **詳細ページ・Works一覧・件数・Next project には出しません。** URL `works/<id>/` も生成しません。
- グリッドに出るのは `title` だけです（`category`・`gallery` は解錠後の表示のみ。スマホオブジェクトも出しません）。
  `featured=false` ならTOPにも出ません。
- パスワードはソースに置かず、**ビルド時の環境変数 `WORKS_PASSWORD`** から読みます（下記「パスワードの登録」）。
  解錠状態はページを開いている間だけで、保存しません。1つ解錠すると同じページの他の鍵付き作品も開けます。
- **これは軽い閲覧制限で、完全な秘匿ではありません。** 本文はビルド時に `WORKS_PASSWORD` と作品IDから作る
  鍵でエンコードしてHTMLに埋め込み、ロック中はページのソースやDOMに平文で現れません
  （`public/assets/js/works-lock.js`）。ただしパスワードを知る人・リポジトリやソースを読める人は復元できます。
  守秘義務のある情報や、漏れると困る画像URLは載せないでください。
- パスワードを変えたら再ビルド・再公開が必要です（埋め込み済みの本文は古いパスワードのまま）。

#### パスワードの登録（GitHub Secrets）

1. GitHub のリポジトリで **Settings → Secrets and variables → Actions** を開く。
2. **Repository secrets** の **New repository secret** を押す。
3. Name に `WORKS_PASSWORD`、Secret に閲覧用パスワードを入力して **Add secret**。
   変更するときは同じ画面で `WORKS_PASSWORD` の **Update** から上書きします。
4. `publish-cms.yml` を実行し直す（ビルド手順の `env` で `secrets.WORKS_PASSWORD` を渡しています）。

- 公開ビルドで鍵付き作品（`featured` かつ `locked`）があるのに `WORKS_PASSWORD` が未設定なら、
  `[publish] WORKS_PASSWORD is required for locked works.` で出力前に停止します。
- ローカルの `node build.mjs` では未設定時に仮の値 `local-preview` を使います（本番とは別物）。
  手元で本番と同じパスワードを試す場合は `WORKS_PASSWORD=... node build.mjs` と環境変数で渡し、
  パスワードをファイルやコミットに書かないでください。

## ダミーの下書き

ID `cms-detail-dummy`、`sample=true`、`featured=false`、タイトルは「ダミー／詳細ページ表示検証」。
`.github/fixtures/work-details/cms-entry.json` と `assets/` 内の番号付きPNG3枚が入稿見本です。
JSON内の画像URLはローカル用。CMSではPNGを登録し、その画像URLに置き換わります。
顧客名・年・実績・成果・公開URLは作りません。**この検証専用作品は公開しません。**

## ローカルプレビュー

認証情報を読み出さず、CMS形式の入力を本番と同じ `content.mjs`・テンプレートで検証します。

```sh
node --test .github/scripts/cms-release.test.mjs
node .github/scripts/preview-work-details.mjs
# CMS担当から受け取った、本文・画像URL・寸法だけのJSONを使う場合
node .github/scripts/preview-work-details.mjs /absolute/path/to/cms-editorial-export.json
```

入力は1件のレコード、または `{"contents": [...]}`。すべて `sample=true`、タイトルに「ダミー」か「DUMMY」、安全なIDが必要です。
既定では通常の説明＋3画像、任意項目なし、長文＋部分入力の3ケースを生成します。
表示される `previewDirectory` をローカルHTTPサーバーのルートに指定してください。
出力はシステム一時ディレクトリに分離し、`noindex, nofollow` を設定し、CNAMEを付けません。
元の `_site-source/public/` を書き換えず、CMSのAPI呼び出しや公開は行いません。
下書きキー・APIキー・Cookieを入力JSONに含めないでください。

CMSを使わない `node build.mjs`（`src/data.mjs` のフォールバック）には、`body` 付きの `sample-article` と
鍵付きの `sample-locked` が入っています。TOPの3Dグリッド（gallery 1枚目のスマホ表示を含む）・解錠
（パスワード `local-preview`）・記事形式の詳細をローカルで確認できます。
`sample-article` のYouTubeはダミーIDなので、再生確認は実在の動画IDに差し替えて行ってください。

この方法はCMS編集内容と同じ形式のデータの表示検証です。下書きAPIの直接取得テストではありません。
公開済み作品の取得経路は既存のGitHub Actionsを継続使用します。

## 公開

CMS編集とサイト反映は別です。既存の `publish-cms.yml` を `main / publish=true` で実行すると本番配置します。
`publish=false` は成果物作成のみ。検証専用JSONはこのワークフローに渡さず、本番への反映は内容の承認後に実行します。
キーと `WORKS_PASSWORD` は既存GitHub Repository Secrets内に保持。`site` APIは取得しません。
公開0件・取得失敗・`sample=true`混入・必須の`unienter`欠落・鍵付き作品があるのに `WORKS_PASSWORD` 未設定の時は、出力前に停止します。
