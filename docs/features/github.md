# GitHub の状況確認

[基本機能のタスク・進捗管理とプロジェクト管理](../requirements/基本機能.md)に対応。[Issue #75](https://github.com/mtk-coder/waterfall-dev-assistant/issues/75)

## ローカル配布版で使う（[Issue #101](https://github.com/mtk-coder/waterfall-dev-assistant/issues/101)）

通常どおり `npm start` で起動します。GitHub 用の環境変数、利用者ごとの App 登録、gh ログインは不要です。タスク管理 → Branch Tree →「ローカルの履歴を表示」と差分確認は、未接続で手元の Git だけを使います。欠けたオブジェクトを自動取得しません。

1. 起動 URL を開き、設定 → GitHub →「GitHub App をインストール」で [AI Coding Helper by mtk-coder](https://github.com/apps/ai-coding-helper-by-mtk-coder) を確認します。個人または組織を選び、Only select repositories で必要な対象だけを許可します。導入済みなら Configure で変更できます。
2. インストールと本人認可は別の操作です。「GitHubと連携」を押すと Device Flow が始まります。自分で開始した場合だけ「GitHub で承認」から一時コードを入力し、App と本人のアカウントを確認して承認します。中止は「取消」、期限切れならやり直します。
3. 「リポジトリ検索」を開くと、現在の許可一覧と作業案件の Git リモートを照合します。対応するリモート名が一意で、候補も1件、保存済み ID も一致する場合に限り詳細を自動表示します。初回や複数候補の場合は自分で選び、案件名とリポジトリを確認して「紐付ける」を押します。候補以外は検索で選べます。対象が出ない場合はアカウントと対象設定を確認します。組織の承認待ちなら管理者に依頼し、承認後に再検索します。選択済みの詳細は「更新」で再取得します。

## 製品名と GitHub App

Waterfall Dev Assistant の配布用 GitHub App は既存版と同じです。認可画面では「AI Coding Helper by mtk-coder」を確認してください。製品名の変更に伴う再インストールや設定変更は不要です。

本ツール自身を案件にした場合、改名前の remote（`mtk-coder/ai-codeing-helpler`）も、許可一覧のリポジトリ ID が 1512866348 で正式名が `mtk-coder/waterfall-dev-assistant` のときに限り照合します。Git 設定は自動変更しません。旧名の再利用による取り違えを避けるため、今後は新 URL を使用してください。

## 未解決 Issue の一覧とボード

設定 → GitHub → リポジトリ検索で対象を選ぶと、未解決 Issue は更新順の「一覧」で開きます。「ボード」は同じ Issue を担当者なし・ありに分け、割り当て情報がない行は「割り当て不明」にまとめます。複数担当でも1件です。担当者の有無から着手や完了を推測しません。タスク管理のローカル進捗とは別です。

Tab でボタンに移動し Enter またはスペースで切り替えます。検索条件とリポジトリ選択は維持され、再取得はありません。各表示とも番号と件名から GitHub の詳細を開けます。更新・再選択時は一覧に戻り、案件切替時は前の選択を解除し、新しい案件で候補を確認します。表示形式は保存しません。

合成データの画面例（製品改名前）　[一覧](../screens/github/board-list.png) ・ [ボード](../screens/github/board-pc.png) ・ [狭幅](../screens/github/board-mobile.png)

### 進捗別ボード

作業案件を選ぶと、「一覧」「ボード」「進捗別」のどれでも「未着手・作業中」と「完了」のタブに分かれます。最初は前者を開きます。ボードの列は見出しを押すと開閉します。

「進捗別」では、未解決 Issue を未着手（初期値）・作業中・完了に分けます。完了にするときは「完了」タブへドロップするか、カードの選択欄で変更します。完了したカードは「完了」タブに移ります。表示中の案件名を確認し、カードを破線で強調された列やタブへドロップします。Esc または列外へのドロップで中止できます。タッチではカードの選択欄、キーボードでは Tab と矢印キーで変更できます。保存後に移動元と移動先を表示し、一覧と担当者別にも反映します。失敗や競合時は表示を移動せず、「更新」で保存結果を再確認します。

GitHub は読み取り専用です。完了にしても Issue は閉じません。リポジトリと案件の紐付けは任意です。現行のタスクに Issue との対応を示す項目はなく、件名・番号が一致してもタスク、依存関係、承認状態は変更しません。

SQLite の案件登録簿に githubIssueProgress[リポジトリID][Issue番号] として status（pending / in_progress / done）と revision（更新ごとの UUID）だけを保存します。未保存は revision が null です。再起動後は再接続して同じ案件・リポジトリを選ぶと復元されます。閉じた Issue は非表示で、再度開くと前の進捗が残ります。

POST /api/github の detail・link 応答の detail.issues.board に boardId、projectName、progress が入ります。進捗変更は同じ認証・Origin 制約で action=progress、version、boardId、number、status、revision を送ります。セッション内の直近32回の詳細に含まれた Issue だけが対象です。案件の切替世代と版を保存時に照合し、成功時は progress、失敗時は error または stale を返します。移動時の外部通信はありません。

合成データの画面例　[PC](../screens/github/progress-pc.png) ・ [完了タブ](../screens/github/progress-done-pc.png) ・ [狭幅](../screens/github/progress-mobile.png)

## 配布元の初回登録

GitHub の Settings → Developer settings → GitHub Apps → New GitHub App で名前と Homepage URL を登録します。Any account を選び、Enable Device Flow を有効、Webhook の Active を無効にします。Repository permissions は Metadata、Issues、Pull requests を Read-only とし、配布版では最新 CI 表示のため Actions も Read-only にします。Contents、書込、組織・アカウント権限、イベント購読は不要です。

General の公開 Client ID（App ID とは別）と、[公開インストール URL](https://docs.github.com/en/apps/sharing-github-apps/sharing-your-github-app) の apps/ 直後の slug を同一 App から取得し、[サーバーの distribution](../../app/server/github.mjs) に一度だけ設定します。空欄の場合は未設定と表示します。秘密鍵、Client secret、トークンは設定・配布しません。

独自 App を利用する場合のみ、起動前に `ACH_GITHUB_CLIENT_ID` で公開 Client ID を上書きできます。この場合は配布版のインストール先を表示しません。独自 App の管理者からインストール先の案内を受けてください。

## 取得範囲

[GitHub App の device flow](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)で本人とアプリの両方に許可された範囲だけを使用します。[本人の確認](https://docs.github.com/en/rest/users/users#get-the-authenticated-user)とインストール一覧に追加権限は不要です。

| Repository permissions | 取得先と表示内容 |
| --- | --- |
| Metadata | [本人が利用できるインストールとリポジトリ](https://docs.github.com/en/rest/apps/installations)を列挙。所有者/名前で部分一致検索し10件ずつ表示 |
| Contents | [ブランチ一覧](https://docs.github.com/en/rest/branches/branches#list-branches)と先端 SHA ごとの[コミット一覧](https://docs.github.com/en/rest/commits/commits#list-commits)から親子関係を取得 |
| Issues | [未解決一覧](https://docs.github.com/en/rest/issues/issues#list-repository-issues)から PR を除外 |
| Pull requests | [未解決 PR](https://docs.github.com/en/rest/pulls/pulls#list-pull-requests)でドラフトと、個人またはチームへのレビュー依頼が残るものを表示。[レビュー一覧](https://docs.github.com/en/rest/pulls/reviews#list-reviews-for-a-pull-request)の最新の提出済み状態を併記。マージ可否や全員の合意は判定しない |
| Actions | [既定ブランチの最新のワークフロー実行](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository)1件。全チェックの合否や外部 CI は集計しない |

ログイン承認後、検索、ページ移動、選択、更新、紐付けで取得します。更新時刻はリポジトリの updated_at、最終取得は詳細を照会した時刻です。権限不足・対象なし、取得制限（1操作100リクエストまで）、未取得は0件と区別します。Actions の実行履歴が空なら未実行です。

登録済み Git ルートのローカル設定から github.com の HTTPS・SSH リモートを照合します。別名ホスト、認証情報付き HTTPS、include 設定は対象外です。候補を確認して「紐付ける」を承認すると案件の githubRepositoryId を更新します。リモートが引き続き一致する場合に限り全タスクの完了数を併記します。作業案件・ブランチの切替、clone、GitHub の更新は行いません。

## タスク用の履歴（[Issue #85](https://github.com/mtk-coder/waterfall-dev-assistant/issues/85)）

配布版には Contents 権限がないためローカル履歴を使用します。独自の GitHub App で GitHub 上の履歴を利用する場合は Permissions & events で Contents を Read-only に変更し、インストール先で権限変更を承認してから再ログインします。Contents は選択したリポジトリのファイル内容も読める権限です。この機能はファイル本文を要求しません。コミットを見分けるため件名の1行目とコミット日時を画面に渡しますが、著者と本文は渡しません。

ローカル認証付き `GET /api/github/history?projectId=PROJECT-1` は選択中の案件 ID だけを受け付けます。登録済みの確認先 ID を現セッションの許可一覧から解決し、取得の前後で許可、ローカルリモート、案件の選択世代、紐付けと認証を照合します。確認紐付けごとに案件の githubLinkVersion を新しい UUID に更新します。履歴は保存しません。

共通の認証・Origin 違反は HTTP 403 です。HTTP 200 の応答は直下の status で判定します。

| status | 意味 |
| --- | --- |
| ok / empty | 取得完了 / ブランチが0件 |
| partial | 一部取得。truncated が true になり、reason は truncated（範囲外）、forbidden、limited、unavailable のいずれか |
| disconnected / unlinked | 未接続・失効 / 未紐付け・リモート不一致 |
| forbidden / limited / unavailable | 権限不足・対象なし / 取得制限 / 未取得 |
| stale | 案件指定の不一致や切替など。旧応答を破棄して再確認 |

ok・empty・partial は直下に projectId、selectionRevision、githubLinkVersion（旧登録は明示的な null）、version（接続世代）、repositoryId（整数）、fullName、defaultBranch、branches（name と sha）、commits（sha、全親 SHA の配列 parents、件名 subject、日時 date）、tree（推定した親子）、scope、truncated、moreBranches（一覧が上限を超えた）を返します。その他は status だけです。

scope.branchLimit は一覧先頭30件（既定ブランチが入らない場合は1要求で取得して30件目と入れ替え、本数は増やしません）、scope.commitsPerTip は異なる先端 SHA ごとに100件です。許可一覧の再確認を含めて最大100要求で、再確認できなければデータを返しません。取得した SHA は重複を除き、親が commits にない場合は範囲外または未取得です。親のないコミットは parents が空配列です。分岐元は tree で推定し、決められない場合は理由を返します（[決め方](../api/tasks.md#親子の決め方)）。複数要求の間に GitHub 側の先端が動く場合があるため、一覧取得時の SHA を起点にします。

## 接続と検証

接続はサーバーの起動単位で分離し、同じ起動 URL を使うブラウザやタブはアカウントと権限を共有します。複数ユーザー向けの共有サーバーとして公開せず、利用者ごとにローカルで起動します。起動 URL を共有しないでください。認証済み GET /api/github は接続状態のみ、同一オリジンの JSON POST で操作します。GitHub の資格情報はサーバーのメモリ内のみで利用し、最長8時間、失効検出、ログアウト、終了で破棄します。アカウント変更は一度ログアウトします。GitHub 側の承認自体を取り消す場合は GitHub Settings → Applications から操作してください。

回帰テストは tests/app/integrations/github.test.mjs、tests/app/server/github.test.mjs、tests/front/pages/github/ui.test.mjs。tests/e2e/github.e2e.mjs で実 HTTP と Chrome の模擬認証、tests/e2e/local-branches.e2e.mjs でローカル操作中の通信を検証します。
