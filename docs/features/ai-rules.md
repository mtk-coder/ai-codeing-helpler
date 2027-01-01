# AIへの指示と規約

[基本機能の第6節](../requirements/基本機能.md)に対応します。共通サーバーの認証済み画面からナビで「AI指示・規約」を開きます。直接開く場合はサーバーが表示した URL の `/#` を `/ai-rules.html#` に変えます。認証用の URL は共有しないでください。

**手渡しと Codex・Claude への直接送信を選べます。** 「… に送信」でのみ外部に依頼します。生成結果を自動実行・適用しません。規約、雛形、記録した指示はローカルの SQLite 登録簿 に残ります。認証情報や秘密情報を入力しないでください。

1. プロジェクト名を確認します。未選択の場合は「プロジェクト管理を開く」から対象を選びます。タスクが未登録でも規約と雛形は管理できます。
2. 種類ごとに「新規作成」で名称・本文を保存します。編集対象を選ぶと参照・更新・削除できます。
3. タスク、Codex または Claude、雛形、規約（1件以上）を選び、依頼、許可パス、必要に応じて禁止パス、ファイル数と行数の上限を入力します。タスクを変えると依頼と変更範囲は初期化されます。規約の手動変更は画面を開いている間、タスクごとに保持します。
4. 「指示を確認」でプレビューを読み、「全文をコピー」で手動で渡します。コピーが許可されない場合は選択された全文を手動でコピーします。入力を変えた場合は再度確認してください。
5. そのまま渡したときだけ「渡した指示を記録」を押します。タスクごとの履歴を新しい順に開けます。規約や雛形を更新・削除しても記録した本文は変わりません。

共通ナビでプロジェクトを切り替えると再読込されます。タブに戻ると案件とタスクの初期値を再取得し、手動変更がない場合は他のタブでの解除も反映します。タブに戻ったときとコピー・送信の直前に、画面、ナビ、サーバーの作業対象を照合します。確認中はプレビューを消し、コピーと記録を停止します。「全文をコピー」の成功後に同じ対象へ戻った場合は指示を再生成し、コピー時の previewId と一致した場合だけ再び記録できます。自動でコピーはしません。別画面での切替や通信失敗で対象を確認できない場合は古い指示を破棄します。再読込して対象を確認し、指示を作り直してください。保存・記録の成否が不明な場合は再送を止めるため、再読込して編集対象や履歴を確認してください。

## 規約の選択と編集

- 「適用する規約」に、手動変更、タスクの初期値、案件の初期値の順で最初に指定された内容とその理由が表示されます。チェックをすべて外した場合も手動変更です。初期値を自動で補いません。指示を作成するには1件以上を選択してください。
- 「手動変更を取り消す」で保存済みの設定に戻せます。次回も使う選択は「タスクの初期値に保存」で保存します。空で保存すると案件に規約があっても選択されません。「案件設定を継承」でタスク指定を削除できます。タスク管理に実体がなく共通索引だけにある旧タスクでは初期値の保存はできません。
- 規約や雛形を更新したら「指示を確認」で再生成します。本文を元に戻した場合も古い確認は使えません。直接送信では「送信内容を確認」で、対象ファイル、規約本文、固定指示を含む JSON 全文を確認します。
- 名称と本文は必須です。保存済みの規約を編集対象から選び、必要なら .md または .xlsx を添付します。原本は別に保管されます。「プレビュー」で内容を読み、Excel はシートを選んでから「下書きに取り込む」を確認すると、本文末尾に Markdown 原文または選択シートのタブ区切りテキストが追加されます。取込だけでは保存・送信されません。不要な部分や秘密情報を削除し、更新後の指示を再確認してください。原本や未取込の資料は指示に含みません。
- 「Markdown の表示を確認」で見出しなどを確認できます。HTML は文字として扱います。共通添付部品が未導入または読込に失敗した場合、原文編集と規約選択は利用できます。

| 操作 | 上限と対処 |
| --- | --- |
| 規約・雛形の作成と更新 | 共通の長文保存対応版で UTF-8 の JSON 全体が 1 MiB（1,048,576 バイト）。更新時は発行 ID 欄の増分（規約49バイト、雛形53バイト）を加算して同じ長さでの再編集を可能にします。旧サーバーでは 4,096 バイト。超過時は内容を絞って保存します。 |
| 依頼の確認・記録・送信操作 | preview、record、providerPreview、send は長文対応版で JSON 全体が 1 MiB。旧サーバーでは 4,096 バイト。本文以外のパスや ID、確認情報も含みます。規約本文はサーバーが組み立てます。 |
| タスク初期値の保存・変更検査 | setTaskRules と check は JSON 全体が 4,096 バイト。選択数や変更件数を減らします。 |
| 直接送信 | ファイル本文と規約を含む送信用 JSON が 128 KiB。長文を保存できても送信できない場合があります。対象や本文を絞って再確認します。 |

## 外部サービス連携

設定一覧で [GitHub](github.md)・OpenAI / Codex・Claude の状態を確認し、必要なサービスだけを開きます。一覧はローカルの状態を表示します。接続は同じ起動 URL を使う全案件・タブで共通です。起動 URL は共有しないでください。

| サービス | 解除 | サーバー再起動時 |
| --- | --- | --- |
| GitHub | ログアウト。App の権限を変更する場合は GitHub 側で操作 | 本人の再認可が必要。App の導入と案件の紐付けは再利用 |
| OpenAI / Codex | ログアウト | 実行ファイルを再検出し、ChatGPT で再ログイン |
| Claude | この起動中の接続を解除 | 画面で入力したキーは破棄。起動環境に ANTHROPIC_API_KEY があれば再利用 |

Claude のキーはローカルサーバーのメモリにだけ保持し、画面やログには返しません。設定時の外部通信はなく、初回の明示送信が HTTP 成功となった時点で認証済みと表示します。401 で使用を停止し、再設定を促します。認証済み表示は次回の成功や残高を保証しません。Claude Code のログインや、追加のワークスペース指定が必要な組織単位のキーは使えません。環境変数の上書き・解除は今回の起動だけに適用され、詳細から環境変数に戻せます。キーの失効処理は提供元で行います。

設定一覧は GET /api/ai-settings?summary を使い、Codex の外部認証確認を行いません。Claude の設定操作は同一 Origin・起動 URL の認証を要する POST /api/ai-settings で action（setClaude、clearClaude、useEnvironment）、version（claudeVersion）、設定時だけ key を渡します。送信確認にはキーやそのハッシュを含めず、接続ごとに発行するランダムな ID を使います。設定操作や環境変数の変更を検出すると、それまでの確認は無効になります。送信済みの依頼は取り消せません。

合成データの画面例　[PC](../screens/connections/settings-1280.png)・[狭幅](../screens/connections/settings-360.png)・[Claude 詳細](../screens/connections/claude-360.png)

## AI接続設定と Codex への直接送信

1. Windows x64 で [OpenAI の公式版 0.180.0](https://github.com/openai/codex/releases/tag/rust-v0.180.0) の `codex-app-server-x86_64-pc-windows-msvc.exe` を用意し、%LOCALAPPDATA%\Waterfall Dev Assistant\bin または %ProgramFiles%\Waterfall Dev Assistant\bin に置いて起動します。ファイル名は配布名または codex-app-server.exe です。従来の環境変数 ACH_CODEX_APP_SERVER の絶対パスを優先し、指定が無効なら代替を実行しません。PATH や案件内を検索せず、検出しただけでは起動しません。公式配布ファイルの SHA-256 と一致する場合だけ使用します。システムの OpenAI/Codex 設定ディレクトリがある端末、他の OS・バージョンは対象外です。
2. 起動時の URL から「AI接続設定」(`/ai-settings`) を開き、ChatGPT でログインします。ポップアップを許可し、公式ページで認証を完了して戻ります。他の CLI で同時にログインしないでください。127.0.0.1 の 1455 番が使用中なら開始しません。待機中は取消可能で、5 分後に終了します。失効時は再ログインします。ログアウトまたはサーバー終了でこの接続は終了します。
3. 実装支援で影響分析を済ませ、「AI指示・規約」で Codex を選びます。以下の Claude 手順 2〜4 と同様に指示と選択ファイルを確認します。OpenAI Codex・ChatGPT、モデル、パス、本文と固定指示を読み、利用枠や料金を確認し「Codex に送信」を押します。認証を変更したら確認し直してください。成功結果は履歴と実装支援から resultId で参照します。処理中・結果不明のままでも同じ送信を繰り返さないでください。

認証済みのローカル API `GET /api/ai-settings` は state と claudeConfigured、ログイン中は codexVersion を返します。codexVersion はログインごとに変わる乱数で、認証情報や利用者とは関係しません。相談の送信時に接続が変わっていないかを照合するためだけに使い、ログや登録簿には残しません。同じ URL へ同一オリジンから JSON で `{"action":"login"}`、`cancel`、`logout` を POST します。login 開始時だけ公式ブラウザー遷移用 authUrl を返し、画面への表示や保存はしません。メールアドレス・認証トークン・ログイン ID・接続先の生エラーは返しません。公式サイトとブラウザーでの認証処理は OpenAI が管理します。

2026-12-29 確認。[App Server](https://developers.openai.com/codex/app-server/) の stdio JSONL で initialize / initialized、account/login/start・completed・cancel、account/read、account/logout を使用します。[構成リファレンス](https://developers.openai.com/codex/config-reference/) に沿って毎回新しい一時 CODEX_HOME と作業ディレクトリ、メモリ専用の ephemeral 認証を使用し、親環境の鍵や通常の CLI 設定を渡しません。強制終了時には一時ファイルが残る場合があります。

0.180.0 の [機能定義](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/features/src/lib.rs) にある `host_skills_read` は [旧形式の起動引数の許可一覧](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/utils/cli/src/legacy_fields.rs) に含まれません。専用の `CODEX_HOME/config.toml` に `host_skills_read = false` などの固定設定を書き込みます。ログイン開始前と送信前に config/read でファイルの所在と設定内容、ホストスキルの無効化を照合し、mcpServerStatus/list で MCP が空であることを確認します。接続先は `chatgpt_base_url` が `https://chatgpt.com/backend-api/`、`openai_base_url` が null の場合だけ許可します。値が欠けている場合も停止します。

[公式の実験的 thread/start 仕様](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server-protocol/src/protocol/v2/thread.rs) と [隔離テスト](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server/tests/suite/v2/dynamic_tools.rs) に合わせ、isolatedDynamicTools を有効化し、environments と dynamicTools を空にして明示指示だけを与えます。読み取り専用・一時スレッド・隔離の適用が確認できない場合は turn/start を中止します。これは公式サーバーの機能による制限です。OS の仮想マシン隔離は行いません。アプリからの自動再送はありません。公式サーバー内部の通信は同製品が管理します。

模擬検証は `node --test tests/app/integrations/codex.test.mjs tests/app/server/ai-settings.test.mjs tests/e2e/ai-settings.e2e.mjs` を実行します。実 Chrome の場合は CHROMIUM_PATH に実行ファイルを指定します。tests/helpers/codex.mjs の模擬 stdio とブラウザーの外部通信遮断を使い、実アカウントや実モデルは使用しません。

## Claude への直接送信

1. 管理者が外部送信と費用を許可した場合のみ、設定 → 外部サービス連携 → Claude → 詳細でワークスペース用 Developer API キーを入力し「この起動中だけ設定」を押します。ブラウザーの保存機能、リポジトリ、コマンド履歴には残さないでください。設定なしでも手渡しと送信前の確認は可能です。共通ナビ（#41）と AI 指示（#37）の導入が前提です。
2. 実装支援で当該タスクの影響を分析し、AI 指示画面を開き直します。Claude、規約、雛形、許可・禁止パスと上限を指定して「指示を確認」を押します。手渡しの記録は不要です。
3. 「選択した AI に直接送信」でファイルを明示選択し、「送信内容を確認」を押します。送信先・モデル・パス・JSON 全文を読み、機密や第三者の情報が含まれないことと、費用を確認してください。英字だけの値など機密か判断できない記述があれば、場所と行を表示します。確認欄にチェックするまで送信できません。検出は補助であり、任意の秘密を判別できません。問題があれば送信せず対象を外してください。
4. 「Claude に送信」を押すと、再照合に成功した場合に限り1回だけ通信します。送信内容には雛形、タスクの ID と題名、依頼、規約、選んだパスだけに狭めた許可範囲、上限、選択ファイルの全文、応答形式の指示が含まれます。
5. タスクの指示履歴で状態、指示、送信先、結果 ID、分析 ID、対象版、パス、成功時の未検証 JSON、紐付いた CHANGE の ID を確認します。「実装支援を開く」で認証を保ったままトップに移動します。結果の取込・検証・承認は別工程です。指示と結果は SQLite 登録簿 のプロジェクト内に保存されます。入力ファイル全文を別途保存しませんが、返された差分にはその一部が含まれます。

送信対象は分析の直接対象と変更規約が両方許可する Git 追跡済み通常ファイル（UTF-8）のみです。新規・隠しファイル、リンク、バイナリ、鍵ファイル、認証情報を疑うファイル名、本文中の認証値らしい記述や長い符号列、版の不一致は拒否します。誤検出時は対象と入力を再検討してください。選択は最大25件か規約上限の小さい方で、外部リクエストと応答の本文はそれぞれ128 KiBまでです。規約の行数は差分の追加・削除合計に対する上限です。

通信前に送信予約を永続化します。180秒のタイムアウトや通信切断、5xx、サーバー停止時は成否を確定できません。「送信中または結果不明」が残ったときも再送せず、再読込して履歴とプロバイダ側の利用状況を確認してください。HTTP エラー本文や例外は記録しません。同一の指示・対象版・送信内容は成否にかかわらず重複送信を拒否します。自動再試行、リダイレクト、別 AI への切替は行いません。

### 公式仕様と検証

- [Claude Messages API](https://platform.claude.com/docs/en/api/messages/create) の POST `https://api.anthropic.com/v1/messages` を使用します。[認証とバージョン](https://platform.claude.com/docs/en/api/overview) に従ってサーバーのみが Authorization の Bearer と anthropic-version（2026-10-21）を付けます。[モデル一覧](https://platform.claude.com/docs/en/models/overview) の `claude-haiku-5-5` を使用します。このモデルは[思考が既定で有効](https://platform.claude.com/docs/en/build-with-claude/thinking)なため、応答は位置ではなく種類で読み取ります。[拒否](https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback)と出力上限は HTTP 200 で届くため、`stop_reason` で区別します。
- `npm ci` 後に `npm run ci` を実行します。Chrome 実行ファイルを環境変数 CHROMIUM_PATH に指定し、`node --test tests/e2e/ai-provider.e2e.mjs tests/e2e/ai-rules.e2e.mjs` で合成データと模擬応答による送信、履歴、手渡しを検証できます。実キーや利用料は不要です。

## API

共通サーバーの Bearer 認証を使います。POST は JSON に選択中の projectId を含めます。

| パス | GET | POST |
| --- | --- | --- |
| /api/ai-rules | プロジェクト名とID、タスク、規約と雛形 | kind は RULE または TEMPLATE。action は create（title, text）、update（id, title, text）、delete（id）。タスク初期値は setTaskRules（taskId、任意の ruleIds） |
| /api/ai-rules/instructions | taskId をクエリで指定して記録順に取得 | preview、record、check、providerPreview、send |

Codex・Claude ともに preview の入力に previewId と targetPaths（選択した相対パスの配列）を追加し action を providerPreview に変更します。返る endpoint、payload、analysisId、targetPaths、targetVersion を確認した後、同じ入力に confirmation と approved（true）を追加し action を send に変えます。送信先や本文はサーバーで再構築します。履歴の results を instructionId で instructions と対応付けます。

サーバー内部の `app/core/ai-results.mjs` は成功分だけを公開します。`listAiResults(project,taskId)` は resultId、projectId、taskId、instructionId、ai、analysisId、targetVersion を返します。`getAiResult(project,resultId)` は加えて targetPaths と text（patch と差分順の blocks 配列を持つ JSON 文字列、1 hunk に reason が1件）を返します。`assertAiResultCurrent(project,resultId)` は元の規約・指示・分析・ファイル内容を再照合し、確認できないときは例外になります。取込側でパスと差分を必ず検証してください。

GET の tasks 各行には ruleSource（task / project / none）、有効な設定の ruleIds、タスクに保存可能かを示す canSetRules、所属する計画の planId（計画を決められないタスクでは省略）が含まれます。setTaskRules は同一案件の規約 ID 配列を `project.tasks[].ruleIds` に保存します。空配列は明示解除、キー省略はその設定を削除して `project.defaults.ruleIds` を継承します。共通索引には書き込みません。

指示の ruleIds を省略するとタスク、案件の順に設定を解決します。手動指定の場合は ruleIds を渡します。空配列、重複や存在しない ID は指示に使用できません。preview は解決済み ruleIds と ruleSource（手動時は manual）も返します。自動選択時は record / providerPreview / send でも ruleIds を省略してください。確認後に指定元・規約・雛形が変わると再確認が必要です。

preview の例です。record は同じ入力の action を record に変え、返された previewId だけを追加します。プレビュー時に記録用 JSON が 1 MiB 以内に収まることを確認します。記録時に本文を再生成し、本文や選択先のダイジェストが一致しない場合は記録を拒否します。

```json
{
  "projectId": "PROJECT-example",
  "taskId": "TASK-example",
  "action": "preview",
  "ai": "Codex",
  "ruleIds": ["RULE-example"],
  "templateId": "TEMPLATE-example",
  "request": "空欄の場合は保存を止める",
  "policy": {
    "allowedPaths": ["src/", "README.md"],
    "deniedPaths": ["src/private/"],
    "maxFiles": 2,
    "maxLines": 30
  }
}
```

check には projectId、taskId、指示の id と changes（各要素は path、追加行数 added、削除行数 removed）を指定します。記録時の制限で検査し、成功時は files と lines を返します。違反時は共通サーバーで 409 になります。

- パスは Git の相対表記で、末尾 / は配下全体、それ以外はファイルの完全一致です。許可は大文字小文字を区別し、禁止は区別せず優先します。ワイルドカードや相対移動は使えません。
- ファイル数はパスの重複を除き、行数は全ブロックの追加と削除を合算します。上限と同じ値は許可します。
- 変更案の取込側は実際の差分から全件（移動元と移動先を含む）を集め、適用前に check または `checkChanges(policy, changes)` を呼びます。判定対象は渡された一覧です。ファイル操作、シンボリックリンクの解決、外部 AI の実行制御は行いません。

### 送信と承認の再照合

- プレビューは変更規約全体と照合します。送信予約はプロジェクト、タスク、対象版、宛先、実際の送信 JSON で別に照合します。未選択の許可パスを削除・並べ替えした場合も、同一内容は再送できません。
- 生成された JSON はトップに patch と blocks、各ブロックに reason だけを許可します。余分なキー、エスケープ表記を含む重複キー、不正な型は invalid とし、本文は保存・公開しません。
- 各承認で同期関数 `assertAiInstructionCurrent(project,resultId)` により送信時の指示、規約、雛形、タスクの一致を確認できます。Git は検査しないため、取込時と初回承認時には `assertAiResultCurrent`、部分適用後には適用済みの変更を反映した期待状態との照合も必要です。

指示版は対象タスクの依存先 ID を順不同で照合します。依存先の追加・削除・入替は、先行作業が完了済みでも取込と残りの承認を停止します。先行作業の完了状態は承認時に別途確認します。旧形式の指示版には送信時の依存先が含まれないため、現在の依存先が空でも旧結果の取込・承認はできません。履歴と適用済みの変更は維持されます。Git 状態を確認し、残りの作業を再分析して新しい結果を取得してください。自動再送や旧結果への依存先の補完は行いません。

Codex と Claude の両方で、手渡し用の指示確認時と記録時に依頼文・タスク名・規約・雛形を検査します。タスク API で登録し、対象計画との関連を確認できたタスク ID は、サーバーが指示に挿入する ID 欄でのみ秘密検出の対象外です。同じ ID でも自由入力やコードに書かれた場合は通常どおり検査します。

許可・禁止パスは Claude と Codex の双方で、プレビュー、手動記録、直接送信のたびに鍵らしい値や認証情報の代入を検査します。除外用の名前（例 `.env`、`secrets/`、`credentials.json`）だけで規約を拒否することはありません。選択ファイルの送信には別途、ファイル名と本文の検査が必要です。タスク ID の照合では、送信予約時にも同一プロジェクトの計画、共通索引、タスク、計画からタスクへの関連を確認します。

### 旧版の履歴を確認する

1. AI 指示画面でプロジェクトとタスクを選択し、指示履歴を開きます。登録済みの指示本文と許可・禁止パスを再検査し、安全性を確認できない場合は本文・規約・関連する生成結果を表示せず、非表示の指示件数を案内します。ほかの正常な履歴は引き続き確認できます。
2. 非表示の結果は取込や再利用をせず、本文とパスから秘密値を除いて新しい指示を作成してください。既存の登録簿は自動修正しません。実装支援も旧指示の検査に対応した版（#46 の対応版と #47）を併用してください。
3. 旧版で秘密を保存した疑いがある場合は登録簿やバックアップを共有せず、管理者に失効・再発行と保存先の確認を依頼してください。登録簿の原文や認証用 URL を問い合わせに貼り付けないでください。
