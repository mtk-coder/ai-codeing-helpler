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
| update | checklistId、title、purpose、changes（または全件の items） | 更新した表 |
| delete | checklistId | 削除した表の id を含むオブジェクト |
| addItem | checklistId、text、sourceKnowledgeId | item、created |
| select | checklistId、purpose、targetId、targetHash（targets の hash） | 確認記録 |
| record | inspectionId、itemId、status（pass または fail）、location、reason | 更新した確認記録 |

purpose は implementation、review、security、test のいずれか。addItem は同じプロジェクトの type が knowledge の出典を照合する。前後の空白を除いた本文が同じ表にあれば出典を変更せず created を false にする。

ナレッジから項目を追加すると、ナレッジ → 観点表の関連（contributesToChecklist）を項目と同時に保存する。どちらからも関連検索でき、表の中では sourceKnowledgeId で該当項目を特定できる。同じ出典の最後の項目または表を削除すると、この関連を解除する。

旧形式の項目と同じ本文を再追加した場合、元の sourceKnowledgeId が同じプロジェクトの有効なナレッジを指していれば、欠けている関連だけを補う。再追加時に別の出典を指定しても、元の項目と出典は変わらず、指定した別の出典への関連も作らない。他の項目は一括更新しない。

画面では表の改名時に空の changes を送り、編集時には変更項目だけを送る。追加は text、変更は id と text、削除は id と remove（true）を指定する。送信する JSON が UTF-8 で 4096 バイトを超える場合は送信せず、サイズを表示する。

変更検出は project.records の対象レコードと、同じ ID の project.documents の本文や版を含む資料全体を比較する。superseded の変更案は履歴だけを表示し、選択や判定を受け付けない。作業ファイルの直接監視、自動判定、テストの実行は行わない。

## 変更案の承認とレビュー結果

同じ変更案で承認だけが進む場合、部分承認後も全承認後も、レビューの適合・不適合、該当箇所と理由を維持する。部分承認では未承認の差分に行番号の調整が入るため、レビュー開始時に保存した差分のハッシュと承認履歴を照合し、承認分と残りの変更理由、観点、ファイルごとの行数も確認する。変更内容、指示、影響分析などの検証条件が変わった場合は再確認が必要になる。再提案には以前の判定を引き継がない。

旧形式の記録も、対象が同一のときと全承認直前の状態をハッシュで照合できるときは有効とする。旧形式で部分承認前の差分を照合できない場合は、結果を履歴に残して再確認を求める。
