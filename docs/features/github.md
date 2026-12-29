# GitHub の状況確認

[基本機能のタスク・進捗管理とプロジェクト管理](../requirements/基本機能.md)に対応。[Issue #75](https://github.com/mtk-coder/ai-codeing-helpler/issues/75)

## 初回設定

1. GitHub の Settings → Developer settings → GitHub Apps → New GitHub App で名前と Homepage URL を登録します。Webhook の Active はオフ、Enable Device Flow はオンにします。利用先に応じてインストール可能なアカウントを選択します。
2. Repository permissions は次の4つだけ Read-only。他のリポジトリ・組織・アカウント権限やイベント購読は不要です。
3. Install App から個人・組織ごとに Only select repositories で閲覧対象だけを選びます。組織の方針によっては管理者の承認を待ちます。変更はインストール先の Configure から行います。
4. General に表示される Client ID（App ID とは別）をサーバー起動時に指定します。PowerShell なら `$env:ACH_GITHUB_CLIENT_ID = '取得したClient ID'` のあと通常どおり起動します。秘密鍵、Client secret、トークンの貼り付け、gh のログインは不要です。
5. サーバーが表示したローカル URL を開き「GitHub」→「GitHub でログイン」を選びます。自分で開始した場合だけ、表示された一時コードを GitHub で入力し、アカウントとアプリを確認して承認します。中止は「取消」です。

## 取得範囲

[GitHub App の device flow](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)で本人とアプリの両方に許可された範囲だけを使用します。[本人の確認](https://docs.github.com/en/rest/users/users#get-the-authenticated-user)とインストール一覧に追加権限は不要です。

| Repository permissions | 取得先と表示内容 |
| --- | --- |
| Metadata | [本人が利用できるインストールとリポジトリ](https://docs.github.com/en/rest/apps/installations)を列挙。所有者/名前で部分一致検索し10件ずつ表示 |
| Issues | [未解決一覧](https://docs.github.com/en/rest/issues/issues#list-repository-issues)から PR を除外 |
| Pull requests | [未解決 PR](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests)でドラフトと、個人またはチームへのレビュー依頼が残るものを表示。両方に該当する場合あり |
| Actions | [既定ブランチの最新のワークフロー実行](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository)1件。全チェックの合否や外部 CI は集計しない |

ログイン承認後、検索、ページ移動、選択、更新、紐付けで取得します。更新時刻はリポジトリの updated_at、最終取得は詳細を照会した時刻です。権限不足・対象なし、取得制限（1操作100リクエストまで）、未取得は0件と区別します。Actions の実行履歴が空なら未実行です。

登録済み Git ルートのローカル設定から github.com の HTTPS・SSH リモートを照合します。別名ホスト、認証情報付き HTTPS、include 設定は対象外です。候補を確認して「紐付ける」を承認すると案件の githubRepositoryId を更新します。リモートが引き続き一致する場合に限り全タスクの完了数を併記します。作業案件・ブランチの切替、clone、GitHub の更新は行いません。

## 接続と検証

同じローカルサーバーの利用者は接続を共有します。起動 URL を共有しないでください。認証済み GET /api/github は接続状態のみ、同一オリジンの JSON POST で操作します。GitHub の資格情報はサーバーのメモリ内のみで利用し、最長8時間、失効検出、ログアウト、終了で破棄します。アカウント変更は一度ログアウトします。GitHub 側の承認自体を取り消す場合は GitHub Settings → Applications から操作してください。

回帰テストは tests/app/integrations/github.test.mjs、tests/app/server/github.test.mjs、tests/front/pages/github/ui.test.mjs。共通配信導入後は tests/e2e/github.e2e.mjs で模擬認証を実行し、ナビ込みの場合は ACH_REQUIRE_GITHUB_NAV=1 を指定します。