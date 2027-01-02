# プロジェクトと関連検索

[基本機能の共通方針と第9章](../requirements/基本機能.md) に対応する。起動時に表示された URL のパスを `/projects` に変え、末尾のハッシュを維持して開く。プロジェクトを登録するとその場で選択される。選択中のプロジェクトを解除すると未選択に戻る。解除するとその登録に含まれる設定、索引、機能別データは消える。対象ディレクトリと既存レビューの計画は変更しない。変更レビュー、差分、レポート、工程承認は選択中の Git ルートを使う。

## Windows でフォルダを選ぶ

サーバーを起動した PC で「フォルダを選択」を押す。Windows のダイアログで既存フォルダを選ぶと、絶対パス欄に実体パスが入り、選択先と Git ルートが表示される。ファイルのアップロードは行わない。手入力でパスを変えると選択時の表示は消える。

サブフォルダを選んでも親に置き換えない。非 Git や Git で確認できないフォルダも登録できる。通常の登録は「登録して切替」または「変更を保存」で確定する。Git ルートを使う場合は次の専用操作で確定する。取消・失敗時は元の入力を維持する。Windows 以外や対話デスクトップのない環境では絶対パスを手入力する。

フォルダ選択・手入力・API のいずれでもパス末尾の全角空白を保持する。たとえば「git-test」と「git-test　」は別の登録先になる。改行など入力欄で保持できない文字を含むパスや、Windows で名前の末尾に半角空白・ピリオドがあるパスは、別のフォルダを登録しないよう保存前に拒否する。

POST /api/projects/pick-folder は下記の認証・Origin・本文制限を適用し、本文は `{"expectedProjectId":""}`（選択中ならその ID）だけを受け付ける。Windows PowerShell の固定スクリプトでダイアログを開く。サーバープロセスで同時に1件、120秒で打ち切る。取消時もダイアログを閉じた後に作業対象を再照合し、不一致なら409を返す。一致した場合は取消なら `{"cancelled":true}`、成功なら `{directory,gitRoot}`（Git ルートを取得できない場合は null）。重複・選択失敗も409。フォーカス復帰時にはナビの再取得を待ち、作業対象とフォームを再確認してから反映する。

## Git ルートを確認して切替

`npm start` と `npm start -- <repo>` は同じ [SQLite 登録簿](../database/README.md) を使う。旧ホームと明示した Git の旧登録簿を起動時に検証・移行する。選択中の案件と明示した Git が異なる場合は gitRoot を null とし、レビュー・適用を拒否する。CLI の summary、start、propose、archive は指定先に作用する。

フォルダを選択するか絶対パスを入力し、「Git ルートを確認して切替」を押す。サブフォルダの場合も確認したルート全体が操作対象になる。新規ならフォルダ名で登録し、同じルートなら既存の設定やタスクを維持して切り替える。未保存の編集内容は切替前に保存する。未管理の場合は対象を確認して「Git を初期化して切替」を押すと `git init` を実行する。ステージもコミットもしない。計画開始には手動で初回コミットが必要。登録簿への保存に失敗しても作成済みの Git 管理領域を削除しない。

- POST /api/projects/git-preview は directory と expectedProjectId（未選択は空文字）を受け取り、実体パス、Git ルート、登録候補、選択中のディレクトリ、フォルダ識別情報を返す。登録・初期化はしない。
- POST /api/projects/git-select は候補の全項目に expectedProjectId と confirmInit（未管理の初期化を確認したときだけ true、既存 Git は false）を加える。登録簿ロック内で再検出し、不一致なら拒否する。Git の状態を確認できない場合も初期化しない。
- GET /api/projects の activeProjectId と gitRoot は未選択時にはそれぞれ null、明示起動先（引数なしなら null）。選択案件が非 Git、サブフォルダ、移動済みなら gitRoot は null で、起動先への代替操作をしない。GET /api/state と差分も対象 ID とルートを返す。対象がなければ状態は計画なしで選択を案内し、差分・レポート・適用は 409。
- GET /api/state は同じ登録簿から activeProjectId、gitRoot、selectionRevision を返す。GET /api/projects に変更回数は含めない。POST /api/apply は工程表示時の3項目を本文の直下に固定して承認内容とともに送る。登録簿ロック内で照合し、欠落・不正・不一致は409で拒否する。未登録の明示起動でも null、起動先、0 が必要。切替後に元の案件に戻っても古い承認は使えない。選択先の計画ロックも取得して適用する。

### 選択の変更回数

登録簿の `db.selectionRevision` はサーバーが管理する非負の安全な整数。旧データの欠落時は 0 とし、読み取りだけでは書き戻さない。登録・切替・再利用・解除で選択 ID が変わった場合、選択中の案件のディレクトリ変更、同じ登録先での Git 初期化は、保存成功時に 1 操作につき 1 増やす。通常の設定編集、同じ対象の再選択、未選択案件の編集、失敗時は変わらない。アプリ外のファイル操作はカウントしない。

別タブなどで A → B → A と戻った場合も、処理開始時に読んだ ID と変更回数を `updateProjects` 内の値と比較して古い結果を拒否できる。Git の確認候補にも変更回数を含め、再照合に使う。クライアントから指定された値で登録簿の変更回数を上書きしない。

## 共通ナビ

ナビの「プロジェクト管理」から登録・編集・解除できる。同名の登録はディレクトリで区別する。上部の選択欄で切り替えると現在の画面を再読み込みする。入力中の内容は先に保存する。管理画面の「新規登録」を中止するときは「登録をやめる」で選択中の情報に戻る。

各画面は head に `<link rel="stylesheet" href="/shared/nav.css">` と `<script type="module" src="/shared/nav.js"></script>`、body の先頭に `<div id="app-nav"></div>` を置く。現在地は [画面ルート一覧](../routes.md) の pathname と view または step で判定し、画面間では起動 URL のフラグメントを保持する。認証情報はクエリ、ログ、ストレージへ記録しない。各画面は表示時に GET /api/projects で作業対象を取得し、未選択なら /projects を案内する。

### 作業対象の状態通知

`#app-nav` の `dataset.projectState` と `dataset.activeProjectId` を同期参照できる。属性の更新直後に同じ要素から `CustomEvent('ach:project-state', { bubbles: true })` を同期発火する。購読開始時にも属性を読み、承認前には `ready` かつ表示対象と同じ空でない ID であることを確認する。属性が未設定の間も承認を無効にする。

| projectState | 意味 | activeProjectId |
| --- | --- | --- |
| loading | 初回取得・再取得中 | 空文字 |
| ready | サーバーで確認済み | 選択中の ID、未選択なら空文字 |
| switching | ナビの切替 POST 前から成功時の再読み込みまで | 空文字 |
| error | 取得または切替失敗 | 空文字 |

切替に失敗したら error を通知し、loading に戻して再取得する。再取得にも失敗した場合は error のまま操作を解除しない。古い応答からの復元は行わない。

別タブの変更は BroadcastChannel で再取得の合図のみ通知する。復帰・フォーカス時にもキャッシュを使わず再照合し、作業対象が異なる場合は古い画面に ready を通知せず全体を再読み込みする。再取得失敗時は起動 URL から開き直す。

各画面は初期表示・復帰・送信やコピー直前・応答反映時に、認証付き GET /api/projects（cache: no-store）の activeProjectId と表示対象、ナビの状態を照合する。未確認・不一致なら操作を止め、古い応答を破棄する。不一致時のみ `document.dispatchEvent(new Event('ach:project-resync'))` で再取得を要求する。状態通知から再帰的に要求しない。

## API

既存の Bearer 認証を利用する。POST は同一 Origin の application/json で原則最大4096バイト。不正な JSON は入力を含まない固定メッセージで400、認証・送信元の違反は403、上限超過は413、入力・保存エラーは409。

- GET /api/pages は配信許可リストのうち HTML が存在する画面のパスを配列で返す。共通ナビはこの一覧にある画面のみ表示する。
- GET /api/projects は `{activeProjectId,projects}` を返す。各項目は id、name、directory、language、framework、defaults、records。records は選択中のみ id、title、status、specIds を含む概要を返す。
- POST /api/projects は action に create、update、switch、remove を指定し、更新後の一覧を返す。create は name と既存の絶対パス directory が必須。language、framework と初期設定 defaults は任意。defaults は例として `{"specIds":["仕様ID"],"checklistIds":{"implementation":"表ID","review":null},"ruleIds":["規約ID"]}` のように保存する JSON オブジェクト。update は id と変更する項目、switch と remove は id を渡す。
- 管理画面の POST /api/projects は任意クエリ expectedProjectId に操作前の選択 ID（未選択は空文字）を指定する。保存ロック内で不一致なら409で拒否する。省略した既存クライアントは従来どおり動作する。
- GET /api/related?projectId=対象プロジェクトID&id=対象ID は起点を含む上流・下流の records と意味付きの links を返す。specIds も仕様から対象への辺として探索する。別仕様の無関係な作業に広がらないよう探索途中で向きを反転しない。

### 初期設定の競合検出

フォームと詳細 JSON で defaults を更新するときは、POST /api/projects のクエリに expectedProjectId と `expectedDefaultsHash` を指定する。照合値の基準は編集開始時に読み込んだ対象案件の defaults 全体で、独自キーも含める。`JSON.stringify(defaults ?? {})` をキーの並べ替えや整形なしで UTF-8 に変換し、SHA-256 の小文字16進64桁を送る。欠落時と null は空オブジェクトとして扱う。照合値は本文のバイト数に含めない。

保存ロック内で action が update のとき、本文の id に対応する現在の設定を同じ方法で直列化し、照合値が一致した場合だけ更新する。値の不一致、空値、不正形式、重複指定、update 以外への指定は409で拒否し、ほかの項目も変更しない。照合値を省略した既存クライアントは従来どおり更新できるため、同時編集の保護には照合値を指定する。

## 機能を追加するとき

`app/storage/projects.mjs` の readProjects(c) で参照し、更新は updateProjects(c, db => result) の同期処理内で行う。SQLite の registry に版番号1、root は null、activeProjectId、selectionRevision、projects を保存する。ホーム共通のロックとトランザクションを使う。機能別の追加フィールドは該当プロジェクト内で管理する。

`app/core/trace.mjs` の createId('TASK') 等で種別と UUID から ID を発行する。upsertRecord(project, {id,title,specIds}) で登録・更新し、改名や移動でも ID を維持する。linkRecords(project, {fromId,toId,relation}) は登録済みの両端を結ぶ。removeRecord(project,id) は関連も外して ID を廃止する。関連は同一プロジェクト内に保存し、検索時はプロジェクト ID と対象 ID の組で指定する。

登録済みの機能は app/server/機能名.mjs の handle({c,method,url,body}) で処理する。url は URL オブジェクト。JSON データまたは Promise を返す。未該当は undefined で404、例外は409。実装支援の impact、propose、apply の本文は2 MiBまで許可する。

### セキュリティ検査の上限

POST /api/security は JSON 本文全体の UTF-8 受信バイト数が5 MiB（5,242,880バイト）を超えた時点で413を返す。解析後、action が文字列 `inspect` と完全一致する場合だけこの上限を使う。それ以外の操作は空白やエスケープを含む受信時の本文が4096バイトを超えると、ハンドラを呼ぶ前に413を返す。

検査側は復号した blocks[].code の合計を UTF-8 で512 KiBまで、ブロック数を1〜1000件、各 path を512 UTF-16コード単位までに制限する。本文上限にはコードの JSON エスケープによる最大6倍の増加、パス約1,536,000バイトとメタデータを見込む。コードが範囲内でも本文の上限を超える場合は分割する。

### プロジェクトと設計資料の更新

プロジェクト画面では変更した項目だけを送る。POST /api/projects の UTF-8 の JSON 本文は作成時16 MiB（16777216バイト）までで、作成時には発行ID欄を含めない。更新（`action: "update"`）だけは保存先と照合した案件IDの欄の実増分、すなわち `JSON.stringify({id})` の UTF-8 バイト数から1を引いた値を上限に加える。通常の PROJECT-UUID では52バイト増える。上限を超える場合は送信せず、項目を分けて保存するよう案内する。初期設定はオブジェクト全体で1項目として扱う。16 MiB の受信とフォーム配信には共通配信の更新（#58）が必要。旧サーバーの上限は4096バイト。[初期設定の操作と再試行](../screens/project-setup.md) を参照。

POST /api/design は作成時 16 MiB までとし、更新時は発行済み ID などの増分を加算する。[用途別の受信上限](design.md)を参照。

共通索引の specIds は保存する直前に同じプロジェクトの records にある SPEC の ID と照合する。仕様の自己参照と同一更新で追加した仕様の参照を許可する。存在しない仕様や他プロジェクトだけにある仕様の参照は登録簿を更新せずに拒否する。
### データ保存先

認証済みの GET /api/projects/storage で現在の path を取得する。同一 Origin の POST で action に preview と folder に空の専用フォルダの絶対パスを指定する。空欄なら選択ダイアログを使う。取消は cancel。変更は move とプレビューで受け取った path、confirmation、現在の current を同時に送り、成功時は全起動を再起動する。変更済みの旧プロセスからの書込は 409。

### 案件の控え

`/api/projects/backup` は[案件の控え](../database/README.md#案件の控えを取る)を作る。本文の上限は4096バイト。失敗は理由を付けた409で返し、不完全な控えを完成品の名前で残さない。

控えを作れない原因になる[壊れた過去の版](../features/versions.md#壊れた版を直す)は、`action` が `broken` の POST で `{rows}` として返す。各行の `plan` は直し方で、restore（今の本文で直す）、erase（本文を消す）、renumber（番号を `to` に直す）、remove（行ごと消す）。`previous` が true なら、消すと仕様変更の影響で直前の版と比べられなくなる。`action` を `mend`、`approved` を true とし、行の `position`、`no`、`digest`、`plan`、`uses` と、あれば `to`、`previous` をそのまま渡すと1件を処理し、残りを返す。表示後に変わっていれば何も変えない。

| 操作 | 本文 | 応答 |
| --- | --- | --- |
| GET | なし | ホームの記録フォルダ `data` と、戻す手順 `steps` |
| POST | `{action:"preview",folder}` | 何も書かずに `folder`・`confirmation`・`bytes`・`free`（不明なら null）・`projects`・`attachments`・`unfinished`・`inGit`・`secrets` を返す。folder が空欄なら選択ダイアログを使う |
| POST | `{action:"create",folder,confirmation}` | 直前の確認と一致するときだけ作り、`path`・`createdAt`・`bytes`・`projects`・`attachments`・`secrets` を返す。確認は一度だけ有効 |
| POST | `{action:"cancel"}` | 確認を無効にし、`{cancelled:true}` を返す |

`secrets` は `{rows:[{project,area,likely,possible}],more,unread,complete}`。認証情報らしい値は返さず、件数だけを示す。

### 旧登録簿で見つかった仕様参照の診断と復旧

以下は移行前の Git 別 JSON 用。SQLite の復旧は [保存と復旧](../database/README.md) を参照。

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
### 旧テスト履歴の関連検索

プロジェクト一覧と関連検索では保存内容を変更せず、設計と変更の両方にある仕様のうち、そのケースが対象とするものだけを TEST・RUN の検索キーにする。共通仕様がない場合でも、設計と変更に意味のある直接リンクがいずれかの向きで存在すれば、仕様キーなしで履歴の関連を残す。どちらもない場合はケース、配下の実行履歴、接続するリンクを探索前に除外する。変更の失効だけでは関連を削除しない。RUN は日時付きの実行履歴として表示し、現在の合否はテスト管理側で確認する。
### 共有観点表の関連検索

表を起点にすると、ナレッジからの出典リンク、変更案への guides、確認・テストからの uses を確認できる。他の項目から表に到達した場合、表そのものは表示する。現在の表を経由して別の利用先や出典へは進まない。

変更案では提案時に保存した表の項目と、変更ブロックまたは承認履歴の項目 ID を照合する。確認記録では選択時に保存した項目を使う。その項目に出典のナレッジ ID があれば検索時だけ利用記録と結び付ける。テストケースや旧記録に当時の出典が残っていない場合、現在の表から推測しない。保存済みリンクと履歴は変更しない。
