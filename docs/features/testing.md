# テスト管理

[基本機能の第5節](../requirements/基本機能.md)に対応する。共通プロジェクト基盤とサーバー登録後、レビュー画面と同じ認証で利用する。作業中のプロジェクトの ID を必ず指定する。

## ケース生成

`GET /api/inspection?projectId=…` の有効なテスト用観点表（purpose が test）から項目を選び、`POST /api/testing/generate` に次の形式で送る。各 ID は登録済みの値に置き換える。

```json
{
  "projectId": "PROJECT-…",
  "changeId": "CHANGE-…",
  "designId": "DESIGN-…",
  "selectedItems": [{"checklistId":"CHECKLIST-…","itemId":"ITEM-…"}],
  "scenarios": [{
    "itemId":"ITEM-…",
    "title":"空欄の保存",
    "precondition":"設定画面を表示済み",
    "input":{"name":""},
    "steps":["保存を押す"],
    "expected":{"calls":0},
    "kinds":["unit","integration","regression"]
  }]
}
```

設計書の本文が `{"scenarios":[...]}` 形式ならリクエストの scenarios を省略できる。選択項目に一致する条件を設計書から取り込む。自然文の場合は設計書から読み取った条件をリクエストに含める。選択した全項目に条件が必要。種別は単体・結合・回帰から選ぶ。応答の cases に種別ごとの手順、期待値、ID、単独実行用の ES モジュールのソース（source）が入る。

検証対象は変更案と設計書に共通する仕様に限る。複数ある場合はリクエストの `specIds` に対象の ID を配列で指定して絞り込める。省略時は共通仕様をすべて使う。共通仕様がない場合は、変更案と設計書を直接結ぶ関連が登録されている場合だけ生成できる。この場合、どちらの仕様にも結果を付けず、直接の関連がなくなれば再確認を求める。

## 実行と確認

- 手動では `POST /api/testing/record` に `{"projectId":"PROJECT-…","caseId":"TEST-…","actual":{"calls":1}}` を送る。期待値と実測値には JSON で保存できる値を指定する。入力や結果に秘密情報を含めない。
- 自動記録には次のようにサーバーと同じ保存コンテキスト c と、種別に応じた信頼済みの実装関数を渡す。実行関数はケースごとに生成される。前提条件の準備と外部状態の後片付けは呼び出し側が行う。HTTP からコードは実行しない。

```js
import { runLocal } from './app/server/testing.mjs';
const run = await runLocal(c, { projectId, caseId: row.id }, implementations[row.kind]);
```

- 単独で検証する場合は source を確認後に .mjs として保存し、既定のエクスポート関数に実装関数を渡す。単独実行では結果を登録せず、不一致時に AssertionError を投げる。どちらも実装関数には入力値だけを渡す。
- 関連検索の RUN は実行時刻とケース ID を持つ履歴参照（historical が true）。現行の合否は下記の cases で該当する ID を確認する。
- `GET /api/testing?projectId=…&specId=…` の cases で状態（pending 未実施、passed 成功、failed 失敗）と実行履歴 runs を見る。specId を省くと全件を取得する。該当なしは空配列。差分の path はルートからのキー配列で、missing が欠落、unexpected が余分な項目を表す。cause と suggestion は最初の差に基づく候補。実行例外は error に記録する。
- 変更案の登録内容や設計本文の更新後は needsReview が true になり、旧ケースへの記録を拒否する。再生成して検証する。過去の結果は履歴に残る。

## 旧形式の実行履歴

以前のバージョンでは設計書と変更案のどちらか一方にだけ付いた仕様も保存していた。仕様別の一覧では現在も両方に付いている仕様だけを表示する。関連の根拠がない旧ケースは仕様別一覧から外れる。履歴を確認するには specId を省略して全件を取得する。再確認が必要なケースでも runs に実行当時の判定と実測値が残る。

共通基盤の関連検索も、テスト画面を開く前に検索対象を絞り込む。旧形式の合否入りタイトルは現行の判定に使わない。これらの読み取り操作で登録簿を書き換えることはない。
