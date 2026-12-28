# ナレッジ管理

[基本機能 第10節](../requirements/基本機能.md) の事例を、選択中のプロジェクトに保存します。プロジェクト管理の共通基盤と、追加先を管理するレビュー機能が必要です。

1. サーバーが表示した URL の `/#` を `/knowledge#` に置き換えて開きます。
2. 「事例を登録」で種別と現象、原因、対策を入力します。レビュー・セキュリティ指摘とテスト失敗には同じプロジェクトの出典 ID が必要です。用途に合った不適合のある確認記録、指摘ありのセキュリティ結果、テスト管理で現在も失敗しているケース（TEST）または失敗した実行（RUN）の ID を指定します。設計変更などで再確認が必要になった場合や、再実行で成功した場合は、関連検索で参照できる失敗時の RUN を指定します。不具合と AI の反復ミスはこれらの出典を省略できます。
3. タスクの説明や ID で検索します。空欄なら新着順です。表記を NFKC で正規化し英字の大小を区別せず、空白区切りの各語が現象・原因・対策・事例 ID・出典 ID・仕様 ID に含まれる数と、検索語の連続する2文字が本文に含まれる割合の合計で並べます。1語以上を含むか、重なりが40%以上の事例を表示します。
4. 現象と対策から作った確認項目案を編集し、追加先を選んで確認ボタンを押します。同じ表の重複項目は既存の出典を維持します。再読み込み後も事例ごとに、現在の観点表に残る追加済み項目の表名・表 ID・項目 ID・編集後の文言を表示します。プロジェクトを切り替えた場合や追加先を削除した場合は再読み込みしてください。

## API と保存先

- `GET /api/knowledge?projectId=…&q=…` は `{projectId,name,entries}` を返します。初回は projectId を省略できます。
- `POST /api/knowledge` は `{projectId,category,title,cause,solution,sourceId}` を受け、登録した事例を返します。category は review、security、test、bug、ai のいずれかです。出典がある場合は仕様 ID 群（TEST と RUN は関連検索で絞り込んだ仕様のみ）を継承し、出典から新しい KNOWLEDGE レコードへ derivedKnowledge の関連を保存します。保存先は projects.json の project.records と project.links です。
- 観点表は `GET /api/inspection?projectId=…` で取得します。確認時だけ `POST /api/inspection` へ `{action:"addItem",projectId,checklistId,text,sourceKnowledgeId}` を送信します。取得できない場合も事例登録・検索を利用できます。