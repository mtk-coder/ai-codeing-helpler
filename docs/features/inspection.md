# 観点表と確認記録

[基本機能](../requirements/基本機能.md) の実装、レビュー、セキュリティ、テストで使う表を管理する。共通のプロジェクト登録簿と、サーバー側での画面・API 登録が必要。

1. プロジェクトを選んで /inspection を認証用フラグメント付きで開く。
2. 用途を選び、表名と1項目以上の観点を保存する。登録済みの表を選ぶと編集・削除できる。
3. 対象を選んで確認を開始する。確認ごとに表の内容を複製するため、後の編集や削除で過去の項目は変わらない。
4. 項目ごとに適合・不適合、ファイル名と行番号などの該当箇所、理由を入力して保存する。保存前は未確認となる。対象レコードが変わると以前の結果は読み取り専用になる。再度開始して確認する。

## API

GET /api/inspection はアクティブなプロジェクトの projectId、name、targets、checklists、inspections を返す。クエリの projectId は指定時に照合する。
POST は同じパスに projectId と action を含む JSON を渡す。

| action | 引数 | 戻り値 |
| --- | --- | --- |
| create | title、purpose、items（各要素に text） | 作成した表 |
| update | checklistId、title、purpose、items（既存項目には id を含める） | 更新した表 |
| delete | checklistId | 削除した表の id を含むオブジェクト |
| addItem | checklistId、text、sourceKnowledgeId | item、created |
| select | checklistId、purpose、targetId、targetHash（targets の hash） | 確認記録 |
| record | inspectionId、itemId、status（pass または fail）、location、reason | 更新した確認記録 |

purpose は implementation、review、security、test のいずれか。addItem は同じプロジェクトの type が knowledge の出典を照合する。前後の空白を除いた本文が同じ表にあれば出典を変更せず created を false にする。

ナレッジから項目を追加すると、ナレッジ → 観点表の関連（contributesToChecklist）を項目と同時に保存する。どちらからも関連検索でき、表の中では sourceKnowledgeId で該当項目を特定できる。同じ出典の最後の項目または表を削除すると、この関連を解除する。重複で追加しなかった場合は関連も作らない。

変更検出は project.records の対象レコード全体を比較する。変更案を管理する側は差分が変わった際に対象レコードの内容ハッシュなども更新する必要がある。作業ファイルの直接監視、自動判定、テストの実行は行わない。
