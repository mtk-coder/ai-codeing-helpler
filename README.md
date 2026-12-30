# AIコード修正レビュー

ローカルのGitリポジトリの差分をブラウザで確認し、提案された変更を1工程ずつ承認・適用できます。Node.js 22.13.0 以上の 22 系または 24 系とGitが必要です。通常のレビューに npm install は不要です。Excel 原本の添付・表示にはツールのルートで `npm ci --omit=dev`（開発時は `npm ci`）を実行してください。[添付と長文の取り扱い](docs/api/design.md)を参照してください。

[実装チェック用 AI Tool 一覧・案件別設定・MCP 起動方法](docs/tools.md)

設定 → Tool設定で、案件の使用言語・版・パッケージ管理とテストコマンドを自動検出できます。モノレポでは作業場所別の候補を確認し、手動編集できます。既存のコンパイラやテストを使う場合は依存物を準備済みの信頼できるローカル Docker イメージを指定し、実行を明示許可してください。生成時と部分承認時に隔離して検査し、必須の失敗・未実施では Git に反映しません。検出だけでは実行もインストールも行いません。旧関数試験は引き続き使用できます。

各機能の URL と遷移は[画面ルート一覧](docs/routes.md)を参照してください。開発資料は [ディレクトリ構成](./docs/ディレクトリ構成.md) と [基本機能](./docs/requirements/基本機能.md) にまとめています。

通常起動の `npm start` と `npm start -- <repo>` は同じ `~/.coding-change-review/projects.sqlite` を使います。歯車の「データ保存先」で確認・変更できます。旧版を停止して [初回移行と復旧の手順](docs/database/README.md) を確認してください。

ローカル Git のツリー・履歴・差分は GitHub 未接続で使えます。Issue・PR・レビューを確認するときは、設定 → GitHub で対象をインストール先に指定し、「GitHubと連携」を押します。利用者の環境変数設定は不要です。[初回の連携と権限](docs/features/github.md)

## ダッシュボードの準備

React と Tailwind CSS を使うダッシュボードは、ツールのルートで初回と依存関係の更新時に `npm ci` を実行してください。`npm start` と `npm run demo` が起動前にローカルでビルドします。ネットワークからスクリプトや CSS を読み込むことはありません。起動時の概要と差分確認画面で専用のスタイルを使用します。承認待ちのボタンから個別の差分画面を開けます。

`node app/review.mjs serve` で直接起動する場合は、初回と画面のソースを変更した後に `npm run build` を実行します。開発依存を入れない場合は、ビルド済みの `front/assets/dashboard.js` と `front/assets/dashboard.css` が揃えばそれらを使い、なければ従来の画面でレビューできます。ビルド済みのファイルは Git 管理外です。

## デモで試す

PowerShellで次のコマンドを実行します。

```powershell
cd C:\dev\ai-codeing-helpler
npm.cmd run demo
```

ターミナルの Dashboard に表示される URL を # 以降も含めてブラウザで開きます。ダッシュボードの「工程承認」を開き、ボタンの文言を変更する差分を確認し、チェックを入れて「承認してこの工程を適用」を押せます。デモは一時リポジトリだけを使います。Ctrl+C で終了するとデモ用のデータは削除されます。

## JSON と Markdown をセットで使う

同じフォルダに同じ名前で計画（.json）と説明（.md）を置きます。ブラウザでは工程フローの上に「計画の説明」が表示され、クリックで折りたためます。

- `npm.cmd run demo` で `example/demo/demo.json` と `example/demo/demo.md` を読み込み、保存ボタンの変更を承認できます。
- `npm.cmd run demo -- plan` で `example/plan/plan.json` と `example/plan/plan.md` の検索機能の例を表示します。
- `npm.cmd run demo -- test` で `example/test/test.json` と `example/test/test.md` のテスト手順を表示します。

`plan` と `test` は計画と説明のプレビュー専用です。名前の代わりに `./example/test` や `./example/test/test.json` も指定できます。

説明は見出し（# から ###）、箇条書き、番号付きリスト、太字、インラインコードに対応します。HTML は文字として表示します。デモで編集を反映するにはデモを再起動します。

通常の `start` でも登録時に同名の説明を計画に保存します。後から元の Markdown を変更しても登録済みの説明は変わりません。説明がなければ従来どおり JSON だけで利用できます。

## 自分のプロジェクトで使う

`npm start` だけで起動できます。表示された URL を開き、「プロジェクト管理」でフォルダを選ぶか絶対パスを入力し、「Git ルートを確認して切替」を押します。確認したルートを登録し、登録済みならその案件に戻ります。未管理の場合は確認後にだけ `git init` を実行します。初回コミットは手動で行ってください。[選択と保存先](docs/api/projects.md)も参照してください。

CLI で計画を始める場合はコミットが1件以上あるGitリポジトリを指定します。

```powershell
cd C:\dev\ai-codeing-helpler
npm.cmd start -- "C:\dev\対象リポジトリ"
```

表示された URL を末尾までブラウザで開きます。URL は共有せず、利用中はターミナルを開いたままにしてください。Ctrl+C で終了します。既存の変更はそのまま確認できます。

## 工程ごとに承認する

ブラウザは差分の確認と承認に使います。計画とパッチの登録には以下のコマンドを使います。

変更がまだない（コミット済みで未追跡ファイルもない）リポジトリでは、別のPowerShellから計画を登録できます。

```powershell
cd C:\dev\ai-codeing-helpler
$tool = ".\app\review.mjs"
$repo = "C:\dev\対象リポジトリ"
node $tool start $repo .\example\plan\plan.json
node $tool propose $repo model "C:\dev\レビュー用パッチ\model.diff"
```

- `example/plan/plan.json` はサンプル。実際には工程の `id`、タイトル、観点、理由、検証方法を記入した計画を用意します。
- パッチは通常のGit統一差分（UTF-8、`diff --git` ヘッダーと `@@` のある形式）です。対象リポジトリそのものを先に編集せず、AIに別の作業コピーで差分を用意させてください。計画・差分のファイルは対象リポジトリ外に置きます。Windows PowerShellではリダイレクトでUTF-16に変わらないよう、`git diff --output="C:\dev\レビュー用パッチ\model.diff"` で出力できます。
- 画面を更新して「承認待ち」の差分を確認します。チェックを入れ、「承認してこの工程を適用」を押すと、この工程だけが作業ツリーとGitインデックスに反映されます。**コミットやpushはしません。** 次工程の差分は、前工程を適用した状態を基準に用意します。
- 「サマリーをダウンロード」で、観点、理由、確認方法（計画）、Git状態をMarkdownで保存できます。計画外の既存差分は理由が自動確定しないため、AIに差分を説明させる場合も推測と事実を分けてください。
- 全工程終了後に `node $tool archive $repo` で計画を保管できます。中断する場合は `node $tool archive $repo --unfinished`。どちらもコードの変更やステージを消しません。
- 工程の間に、適用済みの変更を同じブランチへコミットしても次の工程に進めます（一部だけのコミットや複数回のコミットも可）。
- レビュー中に計画外の変更やそのコミット、ブランチ移動、`reset` や `amend` による履歴の書き換えが入ると適用を拒否します。手で既存差分を消すよう促したりはしません。変更を整理・コミットするか、旧計画を保管して新しい計画を作成してください。

## 範囲・確認結果

- 実装済み: ローカルレビュー画面、順序付き工程、理由と観点、差分表示、手動承認、適用、Markdownサマリー。現版の計画入力はJSON（AIから生成可）で、画面はレビュー・承認用です。
- 1工程512 KiBまでのテキストパッチに対応します。バイナリ・シンボリックリンク・サブモジュール変更には使いません。各工程の「確認方法」は計画であり、自動実行しません。
- 計画とパッチは対象のGit管理情報内（`coding-change-review` フォルダ）に保存され、push対象には含まれません。レビューは通常操作での誤適用防止であって、同じPCでGitやファイルを直接操作できるプログラムの権限を制限するものではありません。

## 自動テスト

開発とテストには Node.js 24.15 以上の 24 系を推奨します。プロジェクトのルートで最初に `npm ci` を実行してください。PowerShell では `npm` を `npm.cmd` に置き換えられます。

| コマンド | 確認する内容 |
| --- | --- |
| `npm test` | バックエンド、フロントエンド、結合テストをまとめて実行 |
| `npm run test:app` | バックエンドの実装ファイルごとの専用テスト |
| `npm run test:integration` | CLI・HTTP API・Git を通したレビュー工程の結合テスト |
| `npm run test:front` | ブラウザ側の API 通信とエラー処理 |
| `npm run test:e2e` | ブラウザでの説明表示、承認操作、ファイルへの反映、サマリーのダウンロード |

実 Docker の試験は任意です。隔離可能な Python 3 入りの信頼済み Linux イメージを用意し、環境変数 `ACH_TEST_PYTHON_IMAGE` にローカルの完全な sha256 ID を設定して `npm test` を実行します。未指定時は実機試験を省略し、模擬ランナーを検査します。

E2E テストには `npx playwright install chromium` でブラウザを用意します。既存の Edge などを使う場合は、環境変数 `CHROMIUM_PATH` にブラウザの実行ファイルを指定できます。Git を使うテストは専用の一時リポジトリで実行します。

## CI

GitHub Actions で push、プルリクエスト、手動実行時に以下のチェックを行います。

| ワークフロー | 内容 |
| --- | --- |
| `test.yml` | Windows・Ubuntu × Node.js 22・24 の通常テスト。Ubuntu の Node.js 24 ではカバレッジも表示 |
| `e2e.yml` | Playwright と Chromium による承認操作とダウンロードの検証 |
| `quality.yml` | ESLint で JS を検査。Prettier は CI スクリプト、ワークフロー、package.json、ESLint 設定を検査 |
| `security.yml` | npm audit（重要度 high 以上で失敗）、Gitleaks、CodeQL による JavaScript 解析 |
| `structure.yml` | 実装とテストの対応、ディレクトリ名、層をまたぐ import、サンプルの JSON と説明の組み合わせ |
| `docs.yml` | Markdown のローカルリンク先、コードブロックの閉じ忘れ、ID の重複・未定義参照 |

ローカルでは `npm run ci` で品質・構成・文書チェックと通常テストを実行します。E2E とセキュリティ検査は別です。

`security.yml` は常に npm audit と Gitleaks を実行します。公開リポジトリでは CodeQL も実行します。非公開リポジトリでは既定で CodeQL をスキップします。実行するには、コードスキャンを有効にしたうえで、Settings → Secrets and variables → Actions → Variables でリポジトリ変数 `ENABLE_CODEQL` を `true` に設定してください。

構成と文書の検査は Git の追跡対象と、無視されていない新規ファイルを使います。個人のサンプルは対象外です。ID は見出しの先頭（例「## SPEC-001 保存条件」）または Mermaid のノード（例「S["SPEC-001 保存条件"]」）で定義し、本文で単独のインラインコードとして参照します。対象は SPEC、DESIGN、FLOW、SEQ、CLASS、PLAN、TASK、CHANGE、REVIEW、SEC、TEST にハイフンと数字を続けた形式です。
