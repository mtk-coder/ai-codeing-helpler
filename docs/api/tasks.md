# タスク管理 API

[基本機能 第7節](../requirements/基本機能.md) に対応。共通サーバーの認証・送信元検証とプロジェクト保存機能を使用する。

`GET /api/tasks?projectId=...&planId=...` で計画を指定する。projectId を省略すると作業中のプロジェクトを使う。応答の tasks は未完了の直接の先行タスク ID を blockedBy に含む。total はタスク数、counts は状態別件数、percent は完了率（小数点以下切り捨て、0 件では 0）、resume は中断中のタスク一覧。

`POST /api/tasks` には同じ projectId、planId と action を JSON で渡す。応答は GET と同形式。存在しない参照、循環、先行作業が未完了のままの着手や完了は保存せず 409 を返す。

| action | 追加フィールド | 動作 |
| --- | --- | --- |
| generate | なし | 工程順に不足分を生成。工程の dependsOn をタスク ID に変換。既存タスクの名前・依存・進捗は維持する |
| create | title、任意の dependsOn | 工程にひも付かないタスクを計画末尾に追加 |
| update | taskId と変更する title、dependsOn、status | 同じ計画内のタスク ID 配列で依存先を指定。状態は pending（未着手）、in_progress（作業中）、awaiting_approval（承認待ち）、done（完了） |
| delete | taskId | 他のタスクからの依存と、同じプロジェクト内で対象タスクを参照する未処理の変更案がない場合だけ削除 |
| pause | taskId、checked、remaining | 作業中のまま確認済み項目と残作業の文字列配列を checkpoint に保存 |
| resume | taskId | checkpoint を応答の resumed に返して中断を解除。状態変更が可能になる |

変更案が proposed の間は、一部承認済みでも delete は 409 を返す。タスク、指示、変更案、承認履歴と関連付けはそのまま残る。適用済み（applied）や別の提案で置き換え済み（superseded）の変更案だけなら削除を妨げない。

中断中に同じ taskId へ pause を再送すると、checked と remaining の各項目が前後の空白を除いて順序も含めて一致する場合は 200 を返し、記録を維持する。異なる内容は 409 で拒否する。競合後は GET の resume 一覧で元の記録を確認し、resume 操作で再開できる。

project.tasks に planId、stepId（手動作成時は null）、specIds を含めて保存する。計画は project.plans にあり、共通の records にも登録済みであること。計画からタスクへ hasTask で関連付ける。
