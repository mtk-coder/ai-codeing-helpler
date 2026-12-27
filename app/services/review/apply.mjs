import { assertBase, git, snapshot } from '../../integrations/git.mjs';
import { digest } from '../../core/patch.mjs';
import { locked, next, save, state } from '../../storage/state.mjs';

function applyArgs() {return ['apply','--index','--whitespace=nowarn','-'];}

// ブラウザが承認した差分と保存中の差分が同じか、工程 ID と内容のハッシュで照合する。
export function apply(c,id,hash) {
  return locked(c,()=>{
    const s=state(c), step=s&&next(s);
    if(!step||step.id!==id||step.status!=='proposed'||step.digest!==hash||digest(step.patch)!==hash) {
      throw new Error('パッチが変更済み、適用済み、または未提案です。画面を更新して確認してください。');
    }
    assertBase(c,s);
    // ここで初めて git apply --index が作業ファイルと Git のステージの両方を更新する。
    git(c.root,applyArgs(),step.patch);
    // 適用後の状態を次の工程の比較基準にする。
    step.status='applied';step.appliedAt=new Date().toISOString();s.base=snapshot(c);
    save(c,s);return step.title;
  });
}
