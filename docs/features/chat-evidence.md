# 実装チャットの出典照合

[基本機能](../requirements/基本機能.md) の実装、AI 指示、文書整合、案件切替に対応するサーバー用関数です。送信、ファイル読取、DB 更新は行いません。

## 収集

`collectChatEvidence(db, { projectId, taskId, ruleIds })` は同期的に、同じ読取時点の作業案件とタスクを検査します。戻り値全体をサーバーだけで snapshot として保存します。案件が異なる場合は根拠を返しません。

| kind | 参照元 | 位置と識別 |
| --- | --- | --- |
| spec | task.specIds と一致する案件内の documents の SPEC | 表題、直前の Markdown 見出し、1 起点の行番号 |
| viewpoint | implementation 用の checklists の items | sourceId と checklistId が表 ID、itemId が項目 ID |
| rule | 呼出側で確定した ruleIds に対応する aiRules.rules | 見出しと行番号 |

実装観点表はタスク、工程、案件既定の checklistIds.implementation の順に選びます。指定がない場合だけ、利用可能な表が一つなら採用します。明示解除や参照切れでは代替しません。

各 evidence は id、kind、sourceId、version、location、excerpt を持ちます。仕様・規約は空行と見出しを除く各行、観点は項目ごとに先頭 240 UTF-16 コード単位までを抜粋します。添付原本は対象外です。出典の版には抜粋外の本文も含めます。snapshot には projectId、taskId、ruleIds、selectionRevision、version、evidence、issues を含めます。版と根拠 ID は SHA-256 で生成し、案件、切替世代、タスク、選択、出典の変更を反映します。ID は権限の証明には使えません。

## 利用時の境界

1. #67 の readProjects が旧 DB の切替世代を 0 に補完します。世代はサーバー専用です。クライアントや外部 AI へ snapshot 全体や世代を渡さず、クライアント値で代替しないでください。
2. 確認、選択、生成、取込、各承認で対象の案件・タスクと保存先を照合し、`validateChatEvidence(db, { snapshot, evidenceIds })` を呼びます。生成前と適用直前には updateProjects のロック内で最新 DB を使います。候補とブロックごとに空でない重複なしの ID 配列を渡します。
3. 戻り値は `{ ok, issues }` です。未設定は unset、参照切れ・不一致は inconsistent、選択未確定や世代不正は unchecked です。各指摘には kind、sourceId、reason もあります。どれか一つでも残る、旧版、世代欠落、A → B → A のように世代が進む、または不明な ID がある場合は処理を止め、呼出側で 409 と再照合を案内します。
4. 観点を照合するときは検証済みの候補の ID から同じ一件を引き、checklistId と itemId が両方とも選択値に完全一致することを確認します。location は表示専用です。同名の項目や別の表を流用できません。
5. ok は構造と版の一致を示します。意味上の矛盾・曖昧さと解消状況は AI 指示側で扱い、実差分との突合と承認は実装支援側で行います。

## 回帰確認

`node --test tests/app/services/consistency/chat-evidence.test.mjs` は合成データだけを使い、別案件・別タスク・別表、改訂、切替世代、参照の欠落、矛盾・曖昧さを含む抜粋の保持を確認します。
