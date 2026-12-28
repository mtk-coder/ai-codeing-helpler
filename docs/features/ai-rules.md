# AIへの指示と規約

[基本機能の第6節](../requirements/基本機能.md)に対応します。プロジェクト管理の共通サーバーとタスク登録が必要です。サーバーが表示した URL の `/#` を `/ai-rules.html#` に変え、同じローカル環境で開きます。認証用の URL は共有しないでください。

1. 選択中のプロジェクト名を確認し、規約と指示テンプレートを登録します。編集対象を選ぶと更新と削除ができます。
2. タスク、Codex または Claude、規約（1件以上）、テンプレート（1件）を選び、依頼と制限を入力します。
3. 指示を確認し、全文を選択した AI に渡します。画面から外部への送信はありません。実際にそのまま渡した場合だけ記録します。本文はローカルの projects.json に残るため秘密情報は入力しないでください。
4. タスクを選択すると履歴を新しい順に確認できます。規約やテンプレートを変更・削除しても記録した本文は変わりません。

## API

共通サーバーの Bearer 認証を使います。POST は JSON に選択中の projectId を含めます。

| パス | GET | POST |
| --- | --- | --- |
| /api/ai-rules | プロジェクト名とID、タスク、規約と雛形 | kind は RULE または TEMPLATE。action は create（title, text）、update（id, title, text）、delete（id） |
| /api/ai-rules/instructions | taskId をクエリで指定して記録順に取得 | preview、record、check |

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
