# プロジェクトと関連検索

[基本機能の共通方針と第9章](../requirements/基本機能.md) に対応する。起動時に表示された URL のパスを `/projects` に変え、末尾のハッシュを維持して開く。プロジェクトを登録するとその場で選択される。選択中のプロジェクトを解除すると未選択に戻る。解除するとその登録に含まれる設定、索引、機能別データは消える。対象ディレクトリと既存レビューの計画は変更しない。レビューと差分適用の対象はサーバーの起動先に固定される。

## API

既存の Bearer 認証を利用する。POST は同一 Origin の application/json で原則最大4096バイト。不正な JSON は入力を含まない固定メッセージで400、認証・送信元の違反は403、上限超過は413、入力・保存エラーは409。

- GET /api/projects は `{activeProjectId,projects}` を返す。各項目は id、name、directory、language、framework、defaults、records。records は選択中のみ id、title、status、specIds を含む概要を返す。
- POST /api/projects は action に create、update、switch、remove を指定し、更新後の一覧を返す。create は name と既存の絶対パス directory が必須。language、framework と初期設定 defaults は任意。defaults は例として `{"checklists":["一覧ID"],"rules":["規約ID"]}` のように保存する JSON オブジェクト。update は id と変更する項目、switch と remove は id を渡す。
- GET /api/related?projectId=対象プロジェクトID&id=対象ID は起点を含む上流・下流の records と意味付きの links を返す。specIds も仕様から対象への辺として探索する。別仕様の無関係な作業に広がらないよう探索途中で向きを反転しない。

## 機能を追加するとき

`app/storage/projects.mjs` の readProjects(c) で参照し、更新は updateProjects(c, db => result) の同期処理内で行う。Git 管理領域の coding-change-review/projects.json に版番号1、起動先 root、activeProjectId、projects を保存する。既存ロックを共有し、一時ファイルから置換する。機能別の追加フィールドは該当プロジェクト内で管理する。

`app/core/trace.mjs` の createId('TASK') 等で種別と UUID から ID を発行する。upsertRecord(project, {id,title,specIds}) で登録・更新し、改名や移動でも ID を維持する。linkRecords(project, {fromId,toId,relation}) は登録済みの両端を結ぶ。removeRecord(project,id) は関連も外して ID を廃止する。関連は同一プロジェクト内に保存し、検索時はプロジェクト ID と対象 ID の組で指定する。

登録済みの機能は app/server/機能名.mjs の handle({c,method,url,body}) で処理する。url は URL オブジェクト。JSON データまたは Promise を返す。未該当は undefined で404、例外は409。実装支援の impact、propose、apply の本文は2 MiBまで許可する。

### セキュリティ検査の上限

POST /api/security は JSON 本文全体の UTF-8 受信バイト数が5 MiB（5,242,880バイト）を超えた時点で413を返す。解析後、action が文字列 `inspect` と完全一致する場合だけこの上限を使う。それ以外の操作は空白やエスケープを含む受信時の本文が4096バイトを超えると、ハンドラを呼ぶ前に413を返す。

検査側は復号した blocks[].code の合計を UTF-8 で512 KiBまで、ブロック数を1〜1000件、各 path を512 UTF-16コード単位までに制限する。本文上限にはコードの JSON エスケープによる最大6倍の増加、パス約1,536,000バイトとメタデータを見込む。コードが範囲内でも本文の上限を超える場合は分割する。

### プロジェクトと設計資料の更新

プロジェクト画面では変更した項目だけを送る。UTF-8 の JSON 本文が4096バイトを超える場合は送信せず、項目を分けて保存するよう案内する。初期設定はオブジェクト全体で1項目として扱う。

POST /api/design では、本文直下の action が `update` で、projectId が示すプロジェクトの既存資料を空でない文字列 id で指定した場合に限り、ID の追加分を考慮して4224バイトまで許可する。作成、削除、計画作成、未登録IDは4096バイトまでとする。

共通索引の specIds は保存する直前に同じプロジェクトの records にある SPEC の ID と照合する。仕様の自己参照と同一更新で追加した仕様の参照を許可する。存在しない仕様や他プロジェクトだけにある仕様の参照は登録簿を更新せずに拒否する。
### 旧登録簿で見つかった仕様参照の診断と復旧

旧版で保存した不整合は自動で削除・変更しない。ロック内で更新前後のプロジェクト、保存箇所、参照元 ID、仕様 ID の組ごとに不正参照を数える。同じ不整合を残したまま別のプロジェクトを改名できる。新規の不整合、別の参照元・対象への付け替え、重複の増加は拒否する。

起動対象はサーバー起動時に指定した Git 作業ツリー。調査するプロジェクト ID はプロジェクト画面で確認する。次のコマンドは指定したプロジェクトを読み取るだけで、登録簿を書き換えない。

```sh
node app/diagnose-projects.mjs <起動対象> <プロジェクトID>
git -C <起動対象> rev-parse --absolute-git-dir
```

診断結果は JSON 配列。終了コード0は指摘なし、1は要確認、2は診断できなかったことを示す。collection、id、specId は不明な参照の保存箇所、参照元、参照先。TASK はタスクと索引の欠落・重複・不一致など、PLAN/hasTask は計画と索引、タスクの所属、親からのリンクや仕様の対応を確認する印。正しい仕様を自動で判定する機能はない。

1. サーバーと同じ登録簿を使うすべての更新処理を停止する。上の Git コマンドの出力先にある coding-change-review/projects.json を、他者が読めず Git に含まれない場所に別名でバックアップする。バックアップと元ファイルがバイト単位で一致することを確認する。バックアップを直接編集しない。
2. 対象プロジェクト B の tasks と records に対象 TASK がそれぞれ1件あること、planId が指す plans と records の PLAN が一意で specIds が一致し、PLAN から TASK への hasTask が1本であることを確認する。設計資料・計画と照らして、正しい参照先が B 内の一意な SPEC であると確認する。片側欠落、重複、親の不一致、根拠不明、他機能にも問題がある場合は作業を中止し、担当者に確認する。
3. 明示的に確認した場合のみ、元ファイルの作業用コピーで tasks の対象タスクと同じ ID の records の specIds を両方とも同じ確認済み ID 配列に直す。tasks は次回更新の元になる。片方だけを変更しない。プロジェクト A、documents、plans、steps、他のタスク属性やリンクを変更せず、削除・再生成もしない。
4. JSON と差分を確認し、停止中のまま同じディレクトリ内で作業用コピーを元ファイルと置換する。アクセス権を維持する。診断を再実行して指摘が解消したこと、再読込後のタスク・計画・関連検索が想定どおりであることを確認してから更新を再開する。
5. 問題があれば更新を停止したまま、バックアップのコピーを元の場所に戻し、バイト一致と再診断で元の状態に戻ったことを確認する。再開後に別の更新が入った場合は上書きせず、その差分を別途保全してから復旧方法を検討する。