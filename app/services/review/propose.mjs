import { assertBase, git, resume } from '../../integrations/git.mjs';
import { readInput } from '../../core/input.mjs';
import { digest, normalizePatch } from '../../core/patch.mjs';
import { locked, next, save, state } from '../../storage/state.mjs';

// 最初の未適用工程だけが提案対象。同じ工程の差分は承認前なら差し替えられる。
export function propose(c,id,path) {
  if(!id)throw new Error('工程 ID とパッチのファイルを指定してください。');
  return locked(c,()=>{
    const s=state(c); if(!s)throw new Error('先に start を実行してください。');
    const step=next(s); if(!step||step.id!==id)throw new Error('次の未適用工程だけ提案できます。次: '+(step?.id??'なし'));
    assertBase(c,s,resume.plan);
    const p=normalizePatch(readInput(path,'パッチ'));
    // --check は適用できるかの検査、--stat は変更量の集計。どちらも差分を適用しない。
    git(c.root,['apply','--index','--check','--whitespace=nowarn','-'],p);
    const stat=git(c.root,['apply','--stat','-'],p).trimEnd();
    step.status='proposed'; step.patch=p; step.stat=stat; step.digest=digest(p); step.proposedAt=new Date().toISOString();
    save(c,s); return step.digest;
  });
}
