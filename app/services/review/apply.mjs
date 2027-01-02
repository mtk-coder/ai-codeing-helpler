import { assertBase, git, resume, snapshot } from '../../integrations/git.mjs';
import { digest } from '../../core/patch.mjs';
import { locked, next, save, state } from '../../storage/state.mjs';
import { readProjects } from '../../storage/projects.mjs';
import { readName } from '../projects/signoffs.mjs';
import { selectedContext } from '../projects/git-selection.mjs';

function applyArgs() {return ['apply','--index','--whitespace=nowarn','-'];}

// ブラウザが承認した差分と保存中の差分が同じか、工程 ID と内容のハッシュで照合する。
export function apply(registry,id,hash,body = {}) {
  return locked(registry, () => {
    const db = readProjects(registry);
    if (!Number.isSafeInteger(body.selectionRevision) || body.selectionRevision < 0 ||
        body.selectionRevision !== db.selectionRevision)
      throw new Error('作業対象が変わりました。工程を再確認してください。');
    const c = selectedContext(registry, db, body.activeProjectId, body.gitRoot);
    const run = () => applyStep(c, id, hash, readName(db));
    return c.dir === registry.dir ? run() : locked(c, run);
  });
}

function applyStep(c,id,hash,name) {
    const s=state(c), step=s&&next(s);
    if(!step||step.id!==id||step.status!=='proposed'||step.digest!==hash||digest(step.patch)!==hash) {
      throw new Error('パッチが変更済み、適用済み、または未提案です。画面を更新して確認してください。');
    }
    assertBase(c,s,resume.plan);
    // ここで初めて git apply --index が作業ファイルと Git のステージの両方を更新する。
    git(c.root,applyArgs(),step.patch);
    // 適用後の状態を次の工程の比較基準にする。
    step.status='applied';step.appliedAt=new Date().toISOString();s.base=snapshot(c);
    // 名前は工程の内容と分けて残す。
    (s.signoffs??={})[step.id]={at:step.appliedAt,name};
    save(c,s);return step.title;
}
