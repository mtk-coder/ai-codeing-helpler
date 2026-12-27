# 設計資料と実装計画

[基本機能の第1章](../requirements/基本機能.md) に対応する。共通の認証、ルート登録、プロジェクト登録簿は #7 で提供する。各操作で projectId を明示する。

## GET /api/design

- `?projectId=p` でプロジェクトの `{documents, plans}` を返す。
- `?projectId=p&id=対象ID` で資料または計画を1件返す。別プロジェクトの資料は指定できない。

## POST /api/design

JSON に projectId と action を指定する。登録と更新は保存後の対象、削除は削除した id を含むオブジェクトを返す。

| action | 入力 | 動作 |
| --- | --- | --- |
| create | type, title, content, sourceIds | 資料のIDを発行する。本文は図のソースなどの文字列をそのまま保存する |
| update | id と変更する項目 | ID・種別を維持し、変更した出典との関連を更新する |
| delete | id | 資料と関連を削除し、IDを廃止する |
| plan | title, sourceIds, steps | 1件以上の資料から工程順に計画を登録する |

仕様書 SPEC に出典はなく、設計書 DESIGN は任意で仕様書を指定できる。フロー図 FLOW、シーケンス図 SEQ、クラス図 CLASS は仕様書か設計書を1件以上指定する。sourceIds は出典のID配列で、specIds は出典をたどって自動で付ける。仕様書自身には自己のIDが入る。参照中の資料は削除と出典変更を拒否する。計画の編集・削除は対象外のため、計画の出典は登録後も保持される。

計画を作成する前に、出典に使う各資料を1件以上の仕様と関連付ける。仕様未関連の設計書も単独で保存できるが、図に使う前に仕様を関連付けておく。出典のいずれかに仕様IDがない場合は HTTP 409 を返し、計画・工程・関連を保存しない。

### リクエストの大きさ

JSON 本文全体の UTF-8 バイト数で判定する。キー、引用符、エスケープ、空白も含み、HTTP ヘッダーは含まない。上限ちょうどまで受け付け、超過時は HTTP 413 を返して保存しない。

- JSON 直下に `action: "update"` と既存資料の `id` がある更新は 4,224 バイトまで。
- 作成、削除、計画登録は 4,096 バイトまで。

資料作成時は projectId、action（update）、発行した id、title、content、sourceIds を含む更新用 JSON を JSON.stringify で空白なしに変換し、4,224 バイト以内に収まることも確認する。収まらない場合は HTTP 409 を返して作成を取り消す。同じバイト数の本文に置き換える場合、更新には projectId、action、id、content だけを送ればよい。文字数が同じでも、文字種やエスケープによってバイト数は変わる。

### 計画の登録例

次の例では p と DESIGN-… を登録済みのIDに置き換える。

```json
{
  "projectId": "p",
  "action": "plan",
  "title": "設定保存",
  "sourceIds": ["DESIGN-…"],
  "steps": [
    {"title": "入力検証"},
    {"title": "保存", "dependsOn": [1]}
  ]
}
```

作成時の dependsOn には先行工程の番号を1から指定する。省略時は空配列となる。保存先の project.plans と応答は共通で、計画は `{id,title,sourceIds,specIds,steps}`、工程は `{id,title,dependsOn}`。配列順を維持し、依存先を STEP で始まる完全な工程IDに変換する。実装とタスク管理はこの保存済みの配列を利用する。
