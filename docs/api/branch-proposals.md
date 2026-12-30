# 仮ブランチのAI提案

[基本機能のタスク・進捗管理](../requirements/基本機能.md)に対応する、保存前の参考案を取得するAPI。画面とルートの登録は #84 で行う。タスクのハンドラーから `handle({ c, method, url, body, session: srv })` を呼び出す。既存のローカルサーバーで Bearer 認証、同一 Origin と JSON を確認する。

## 送信内容を確認する

`GET /api/ai-settings` の `state === "ready"` が Codex のログイン済み、`claudeConfigured` が Claude のキー設定済みを示す。利用者が送信先を選ぶ。下書きチェックの有効化は不要。

`POST /api/tasks/branch-proposals` に次の形式で送る。例のIDは保存済みのIDに置き換える。

~~~json
{"action":"preview","projectId":"PROJECT-a","planId":"PLAN-a","taskIds":["TASK-a","TASK-b"],"ai":"Claude"}
~~~

- `ai` は `Claude` または `Codex`。選択中の案件、同じ計画の重複しないタスクを指定し、先行タスクも含める。
- 返却する `previewId` と `confirmation` は文字列。`ai`、送信先 `endpoint`、送信全文 `payload` を表示する。この時点でAIへの送信はない。
- 送信する案件データはタスクのID、名前、作業内容、依存先ID、状態だけ。仕様書、実ファイル、GitHub履歴、担当者、中断メモは収集しない。秘密情報の疑いがある場合は拒否する。検査には見逃しもあるため送信前に全文を確認する。
- AIへ渡す指示と入力を含むJSONは UTF-8 で128 KiB以内。ローカルAPIへのID等のリクエストには既存の4096バイト上限がある。

## 明示的に承認して送信する

同じURLに、対象・並び・AIを保持したまま次の形式で送る。プレビュー本文の上書きはできない。

~~~json
{"action":"send","projectId":"PROJECT-a","planId":"PLAN-a","taskIds":["TASK-a","TASK-b"],"ai":"Claude","previewId":"取得したID","confirmation":"取得した確認番号","approved":true}
~~~

サーバー単位で最大256件、5分間有効。確認番号は提案専用で、送信の試行時に消費する。通信に失敗した場合も自動再送しない。案件の切り替えと復帰、計画・依存・設定・接続の変更などで照合に失敗した場合は409となる。送信直前と応答時にも照合する。応答待ちの間の変更で結果が破棄された場合、外部送信自体は完了している可能性がある。

## 返却例

~~~json
{"proposals":[
  {"taskId":"TASK-a","dependsOn":[],"conflictTaskIds":["TASK-b"],"order":1,"branchName":"feat/base","reason":"共通処理を先に用意する","unknowns":["共通ファイルの範囲"]},
  {"taskId":"TASK-b","dependsOn":["TASK-a"],"conflictTaskIds":["TASK-a"],"order":2,"branchName":"feat/ui","reason":"共通処理を呼び出す","unknowns":[]}
]}
~~~

対象ごとに1件。既存依存は維持し、先行作業を追加できる。`order` は依存順に1から始まる連番。依存先、競合候補、不明な前提は重複のない文字列配列。理由と各不明点は1200文字以内。仮名は120文字以内で、各区切りは英数字から始まり、英数字・ハイフン・アンダースコアを使える。大文字小文字だけの違いや親子の名前衝突は拒否する。不正な応答は全件を破棄する。

実際の競合や前提は利用者が確認する。実在ブランチとの照合、手修正後の依存検証と保存は計画側で行う。このAPIでは履歴を保存せず、Git操作・担当の割当・Bot起動も行わない。
