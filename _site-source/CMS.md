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
| `gallery` | 複数画像、任意 | 詳細では1枚目を cover の横（高さをそろえて並べる。スマホでは cover の下）に、2枚目以降を本文の後ろに登録順で表示（縦長の画像は PC では画面の高さに収め、スマホでは幅60%で中央）。**TOPでは1枚目がスマホ画面**（下記） |
| `body` | リッチエディタ、任意 | 記事形式の本文（下記） |
| `featured` | 真偽値、任意 | `false` ならTOPの Selected Works に出さない |
| `order` | 数値、任意 | 並び順（昇順）。API側に `order` が無い場合は公開日の新しい順 |
| `locked` | 真偽値、任意 | 鍵付き作品。`true` でTOPに白いファイル＋南京錠として並ぶ（下記） |

`subtitle` / `client` / `year` / `url` / `role` / `lead` / `sections` はCMSから削除しました（全コンテンツで値なしを確認済み）。
サイトのコードも `subtitle` / `client` / `year` / `url` / `role` を読み込み・表示しません。
`lead` / `sections` だけは、CMS を使わないローカルのサンプル（`src/data.mjs`）が使っているため、
コード側の読み込み・表示が残っています（CMSに値が無ければ何も出ません）。新しい作品の本文は `body` で書いてください。

未入力の本文・ギャラリーは出力しません。画像キャプションや本文途中への画像挿入も `body` で行います。

### TOPの Selected Works（3D のドリフト・ストリーム）

TOPでは `featured` の作品が、1作品＝1オブジェクトで1本の帯に重なりながら並びます（WebGL。`public/assets/js/works3d.js`）。

- **形は `category` で決まります。** `web`＝ノートPC、`uiux`＝タブレット、`graphic`・`ai`＝本、`locked`＝白いファイル＋南京錠。
  `cover` はその前面（PC・タブレットの画面、本の表紙）に貼ります。本の縦横比は `cover` の縦横比に合わせます。
- **画像は切り取りません（全体表示）。** 画面や表紙より縦横比が違う画像は、余白を残して全体を収めます
  （余白は画面なら白、表紙なら表紙の紙色）。画面いっぱいに見せたい場合の目安は、PC 16:10、タブレット 10:7、スマホ 9:19.5 です。
- `cover` が無い・読み込めない作品は、紙色に網点＋題名だけの面になります（画像を作って補うことはしません）。
- 並び順は `order`。作品が増えると帯が伸びるだけで、1作品の大きさは変わりません。帯が画面に収まる間は止まり、
  少しあふれると往復し、十分長くなると輪になって流れ続けます（同じ作品を複製して並べることはしません）。
  スマホの縦長画面では奥と手前の2段になります。
- ホバー（タッチは1回目のタップ）で作品が持ち上がって開き、クリック（2回目のタップ）で詳細ページへ。
  横ドラッグ・トラックパッドの横スワイプで帯を送れます。下端の一覧のリンクからも同じ詳細ページへ進めます（キーボード操作はこちら）。
- WebGL が使えない環境・読み込みに失敗したときは、従来の横スクロール表示（CSS 3D）に自動で戻ります。
- 画像は microCMS の画像 URL をブラウザが直接読み込みます（ビルド時の取り込みはしません）。
- 配置の規則は `public/assets/js/works-layout.js`。ビルド時に配置を解いて確かめ、問題があれば
  `[works3d] layout check: ...` を警告します（公開は止めません）。検証は `node --test _site-source/tests/works-layout.test.mjs`。

### `gallery` の1枚目＝スマホ画面（運用ルール）

- TOPでは、`gallery` の **1枚目** をメインオブジェクトの隣に立つスマートフォンの画面に表示します。
  縦長のスマホ画面キャプチャ（目安 9:19.5、例 1170×2532）を入れてください。
  画像は切り取らずに全体を収めるので、横長の画像は画面の中に小さく（上下に白い余白を残して）表示されます。
- スマホもメインと一緒に持ち上がり、どちらをクリックしても同じ詳細ページを開きます。
- 2枚目以降は TOP の3D表示には出しません（横スクロール表示に戻ったときだけ、cover の後ろに重なるページとして2〜3枚目を表示します）。
- `gallery` が空の作品にはスマホを出しません。鍵付き作品（`locked`）にも出しません。
- 詳細ページでは1枚目（スマホ画面）を本文の前、cover の横に高さをそろえて並べます（切り取りません）。
  スマホでは cover の下に積み、縦長なら幅60%で中央に置きます。cover が無い・1枚目の寸法が分からないときは、
  cover の下（または見出しの下）に置きます。2枚目以降は本文の後ろです。
  鍵付き作品の解錠後の表示は従来どおり（gallery はすべて本文の後ろ）です。

### `body`（リッチエディタ）

- 見出し（h1はh2に読み替え）・段落・強調・リンク・リスト・引用・画像・表・コードをそのまま表示します。
- YouTube は `youtube-nocookie.com` の16:9埋め込みに統一し、画面幅に追従します。
  リッチエディタの埋め込み（Iframely）・`<iframe>`・動画URLのどれでも構いません。
- 出力前に `src/rich-text.mjs` でサニタイズします。スクリプト・`style`・イベント属性・`javascript:` リンク・
  YouTube以外の `iframe` は出力しません。YouTube以外の埋め込みはリンクとして残します。
- 空の本文（空段落だけ）は未入力扱いです。
- UniEnter も他の作品と同じく `body`（Notion ではページ本文）から詳細を組みます（2026-12-10 にベタ書きの
  `src/unienter-detail.mjs` を廃止。`public/assets/works/unienter/` の旧画像・動画はページからは参照していません）。

### 鍵付き作品（`locked`）

- TOPの Selected Works に、他の作品と同じ帯の中で白いファイル＋オレンジの南京錠として並びます。
  3Dモデルと下の一覧のどちらからも、他の作品と同じく **専用ページ `works/<id>/`** へ進みます（モーダルは廃止）。
- 専用ページにはパスワードの入力欄があり、正しければそのページの中で `category`・`cover`・`body`・`gallery` を
  表示します（ローカルのサンプルでは `lead`・`sections` も）。組み方は通常の詳細ページと同じです。
- **Works一覧・件数・Next project には出しません。** 専用ページは検索に載せません（`noindex`）。
- 平文で出るのは `title` だけです（TOPと専用ページの見出し・`<title>`）。`category`・画像の URL・本文は
  専用ページにエンコードして埋め込み、ロック中の HTML には書き出しません（説明文・OG画像も共通のもの）。
  TOPにはスマホオブジェクトも出しません。`featured=false` ならTOPにも出ず、専用ページも生成しません。
- パスワードはソースに置かず、**ビルド時の環境変数 `WORKS_PASSWORD`** から読みます（下記「パスワードの登録」）。
  パスワードも解錠状態も保存しません。ページを読み込み直す・別の鍵付き作品を開くたびに入力します。
- **これは軽い閲覧制限で、完全な秘匿ではありません。** 本文はビルド時に `WORKS_PASSWORD` と作品IDから作る
  鍵でエンコードして専用ページのHTMLに埋め込み、ロック中はページのソースやDOMに平文で現れません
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
鍵付きの `sample-locked` が入っています。TOPの3D表示（gallery 1枚目のスマホ表示を含む。サンプル画像の実体はリポジトリに無いので、前面は題名の面になります）・鍵付き作品の専用ページ
（`works/sample-locked/`、パスワード `local-preview`）・記事形式の詳細をローカルで確認できます。
`sample-article` のYouTubeはダミーIDなので、再生確認は実在の動画IDに差し替えて行ってください。

この方法はCMS編集内容と同じ形式のデータの表示検証です。下書きAPIの直接取得テストではありません。
公開済み作品の取得経路は既存のGitHub Actionsを継続使用します。

## 公開

CMS編集とサイト反映は別です。既存の `publish-cms.yml` を `main / publish=true` で実行すると本番配置します。
`publish=false` は成果物作成のみ。検証専用JSONはこのワークフローに渡さず、本番への反映は内容の承認後に実行します。
キーと `WORKS_PASSWORD` は既存GitHub Repository Secrets内に保持。`site` APIは取得しません。
公開0件・取得失敗・`sample=true`混入・必須の`unienter`欠落・鍵付き作品があるのに `WORKS_PASSWORD` 未設定の時は、出力前に停止します。

## Notion 経路（追加・本番未接続）

microCMS の代わりに Notion DB「webサイト: works」から同じ形のデータを作る経路です（`src/notion.mjs`）。
テンプレート・公開ガードは microCMS と共通で、env を設定しない限り従来の経路のままです。

| env | 役割 |
| --- | --- |
| `NOTION_TOKEN` ＋ `NOTION_DATABASE_ID`（または `NOTION_DATA_SOURCE_ID`） | 本番の Notion API から取得。片方だけ・microCMS の env と同時はエラー |
| `NOTION_MOCK=<dir>` | 保存したレスポンス（`tests/fixtures/notion/` と同じ形）から組む。ネットワーク・`sharp` 不要 |
| `WORKS_TOP_LIMIT` | TOP の Selected Works に並べる上限（既定 12、`0` で上限なし） |

| Notion のプロパティ | 型 | 扱い |
| --- | --- | --- |
| `title` | タイトル | 作品名（必須） |
| `公開状態` | セレクト（公開 / 未公開） | **「公開」の行だけ**がサイトに出る。それ以外はビルドから見えない。ステータス型ではなくセレクト型（型が違うとビルド冒頭で止まる） |
| `category` | マルチセレクト | 最初のタグで決める。`Web design`→web / `AI creative`→ai / `UI/UX design`→uiux / `Graphic design`→graphic（旧表記の `UI/UX`・`Graphic`・`Web`・`AI` も同じ扱い）。対応表に無いタグはビルドを止める |
| `slug` | テキスト | URL `works/<slug>/`。公開する行には必須（英小文字・数字・ハイフン） |
| `order` | 数値 | 昇順。空の行は設定済みの行の後ろ（その中では作成日時の古い順）。空でもビルドは止まらない |
| `cover-img` | ファイル | cover（1枚目を使用）。PC 画像 |
| `cover-img(2)` | ファイル | `gallery` の先頭（＝TOP のスマホ画面）。SP 画像 |
| `gallery-1` / `gallery-2` | ファイル | 現在の DB には無い。作れば `cover-img(2)` の後ろにこの順で `gallery` に続く（空は詰める）。未作成なら空扱い |
| `locked` | チェックボックス | 鍵付き作品 |
| （ページ本文） | ブロック | 記事本文。見出し1〜3→h2〜h4、段落、箇条書き・番号リスト、画像（キャプション可）、YouTube（動画・埋め込み・ブックマーク・URL だけの段落）、引用、コード、区切り線、表 |

- 公開＝TOP 掲載です（`featured` の項目はありません）。上限を超えた分は Works 一覧と詳細には残り、TOP からだけ外れます。
  **上限から外れた鍵付き作品はどこにも表示されません**（ビルドログに警告が出ます）。
- 画像はビルド時にダウンロードし、WebP（最大幅 1800・q82）に変換して `public/assets/works/cms/<32桁の16進>.webp` に置きます。
  ファイル名は中身のハッシュ由来で、鍵付き作品は `WORKS_PASSWORD` を混ぜます（パスワードを変えると URL も変わります）。
  それでも URL を知っていれば見られる点は従来と同じです。守秘義務のある情報は載せないでください。
- トグル・コールアウト・カラムは中身だけを出します（見た目は再現しません）。Notion にアップロードした動画・ファイル・PDF・
  子ページ・インライン DB などは出力されません。いずれもビルドログに `[notion] 「作品名」: そのまま再現できないブロックがあります（種類×件数）` と出ます。
- 疎通確認（何も書き出さない）：`NOTION_TOKEN=... NOTION_DATABASE_ID=... node _site-source/check-notion.mjs`
- 検証：`node --test _site-source/tests/notion.test.mjs`（`sharp` の変換テストだけは `sharp` 未インストール時にスキップ）
