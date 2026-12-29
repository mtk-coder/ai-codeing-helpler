# AIへの指示と規約

[基本機能の第6節](../requirements/基本機能.md)に対応します。共通サーバーの認証済み画面からナビで「AI指示・規約」を開きます。直接開く場合はサーバーが表示した URL の `/#` を `/ai-rules.html#` に変えます。認証用の URL は共有しないでください。

**手渡しと Claude への直接送信を選べます。** 「確認した内容を Claude に送信」以外の操作で外部に依頼を送ることはありません。生成結果を自動実行・適用しません。 規約、雛形、記録した指示はローカルの projects.json に残ります。認証情報や秘密情報を入力しないでください。

1. プロジェクト名を確認します。未選択の場合は「プロジェクト管理を開く」から対象を選びます。タスクが未登録でも規約と雛形は管理できます。
2. 種類ごとに「新規作成」で名称・本文を保存します。編集対象を選ぶと参照・更新・削除できます。
3. タスク、Codex または Claude、雛形、規約（1件以上）を選び、依頼、許可パス、必要に応じて禁止パス、ファイル数と行数の上限を入力します。タスクを変えると作成欄は初期化されます。
4. 「指示を確認」でプレビューを読み、「全文をコピー」で手動で渡します。コピーが許可されない場合は選択された全文を手動でコピーします。入力を変えた場合は再度確認してください。
5. そのまま渡したときだけ「渡した指示を記録」を押します。タスクごとの履歴を新しい順に開けます。規約や雛形を更新・削除しても記録した本文は変わりません。

共通ナビでプロジェクトを切り替えると再読込されます。タブに戻ったときとコピー・送信の直前に、画面、ナビ、サーバーの作業対象を照合します。確認中はプレビューを消し、コピーと記録を停止します。「全文をコピー」の成功後に同じ対象へ戻った場合は指示を再生成し、コピー時の previewId と一致した場合だけ再び記録できます。自動でコピーはしません。別画面での切替や通信失敗で対象を確認できない場合は古い指示を破棄します。再読込して対象を確認し、指示を作り直してください。保存・記録の成否が不明な場合は再送を止めるため、再読込して編集対象や履歴を確認してください。

## Claude への直接送信

1. 管理者が外部送信と費用を許可した場合のみ、サーバーを起動するプロセスの環境変数 `ANTHROPIC_API_KEY` に Developer API key を設定します。ブラウザ、リポジトリ、コマンド履歴には書かないでください。設定なしでも手渡しと送信前の確認は可能です。共通ナビ（#41）と AI 指示（#37）の導入が前提です。
2. 実装支援で当該タスクの影響を分析し、AI 指示画面を開き直します。Claude、規約、雛形、許可・禁止パスと上限を指定して「指示を確認」を押します。手渡しの記録は不要です。
3. 「Claude に直接送信」でファイルを明示選択し、「送信内容を確認」を押します。送信先・モデル・パス・JSON 全文を読み、機密や第三者の情報が含まれないことと、費用を確認してください。検出は補助であり、任意の秘密を判別できません。問題があれば送信せず対象を外してください。
4. 「確認した内容を Claude に送信」を押すと、再照合に成功した場合に限り1回だけ通信します。送信内容には雛形、タスクの ID と題名、依頼、規約、選んだパスだけに狭めた許可範囲、上限、選択ファイルの全文、応答形式の指示が含まれます。
5. タスクの指示履歴で状態、指示、送信先、結果 ID、分析 ID、対象版、パス、成功時の未検証 JSON、紐付いた CHANGE の ID を確認します。「実装支援を開く」で認証を保ったままトップに移動します。結果の取込・検証・承認は別工程です。指示と結果は projects.json のプロジェクト内に保存されます。入力ファイル全文を別途保存しませんが、返された差分にはその一部が含まれます。

送信対象は分析の直接対象と変更規約が両方許可する Git 追跡済み通常ファイル（UTF-8）のみです。新規・隠しファイル、リンク、バイナリ、鍵ファイル、認証情報らしい語や長い符号列、版の不一致は拒否します。誤検出時は対象と入力を再検討してください。選択は最大25件か規約上限の小さい方で、外部リクエストと応答はそれぞれ128 KiBまでです。規約の行数は差分の追加・削除合計に対する上限です。

通信前に送信予約を永続化します。60秒のタイムアウトや通信切断、5xx、サーバー停止時は成否を確定できません。「送信中または結果不明」が残ったときも再送せず、再読込して履歴とプロバイダ側の利用状況を確認してください。HTTP エラー本文や例外は記録しません。同一の指示・対象版・送信内容は成否にかかわらず重複送信を拒否します。自動再試行、リダイレクト、別 AI への切替は行いません。

### 公式仕様と検証

- [Claude Messages API](https://platform.claude.com/docs/en/api/messages/create) の POST `https://api.anthropic.com/v1/messages` を使用します。[認証とバージョン](https://platform.claude.com/docs/en/api/overview) に従ってサーバーのみが Authorization の Bearer と anthropic-version（2026-10-21）を付けます。[モデル一覧](https://platform.claude.com/docs/en/models/overview) の `claude-haiku-5-5` を使用します。
- `npm ci` 後に `npm run ci` を実行します。Chrome 実行ファイルを環境変数 CHROMIUM_PATH に指定し、`node --test tests/e2e/ai-provider.e2e.mjs tests/e2e/ai-rules.e2e.mjs` で合成データと模擬応答による送信、履歴、手渡しを検証できます。実キーや利用料は不要です。

## API

共通サーバーの Bearer 認証を使います。POST は JSON に選択中の projectId を含めます。

| パス | GET | POST |
| --- | --- | --- |
| /api/ai-rules | プロジェクト名とID、タスク、規約と雛形 | kind は RULE または TEMPLATE。action は create（title, text）、update（id, title, text）、delete（id） |
| /api/ai-rules/instructions | taskId をクエリで指定して記録順に取得 | preview、record、check、providerPreview、send |

Claude の場合、preview の入力に previewId と targetPaths（選択した相対パスの配列）を追加し action を providerPreview に変更します。返る endpoint、payload、analysisId、targetPaths、targetVersion を確認した後、同じ入力に confirmation と approved（true）を追加し action を send に変えます。送信先や本文はサーバーで再構築します。履歴の results を instructionId で instructions と対応付けます。

サーバー内部の `app/core/ai-results.mjs` は成功分だけを公開します。`listAiResults(project,taskId)` は resultId、projectId、taskId、instructionId、ai、analysisId、targetVersion を返します。`getAiResult(project,resultId)` は加えて targetPaths と text（patch と差分順の blocks 配列を持つ JSON 文字列、1 hunk に reason が1件）を返します。`assertAiResultCurrent(project,resultId)` は元の規約・指示・分析・ファイル内容を再照合し、確認できないときは例外になります。取込側でパスと差分を必ず検証してください。

preview の例です。record は同じ入力の action を record に変え、返された previewId だけを追加します。プレビュー時に記録用 JSON が 4096 バイト以内に収まることを確認します。記録時に本文を再生成し、本文や選択先のダイジェストが一致しない場合は記録を拒否します。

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
