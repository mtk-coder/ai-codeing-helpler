import { changed, diffArgs, git, gitHead } from '../../integrations/git.mjs';
import { state } from '../../storage/state.mjs';
import { MAX_PATCH } from '../../core/patch.mjs';

// 保存した計画とは別に、表示時点の変更一覧とステージ済み・未ステージ別の統計を Git から取得する。
function currentSummary(c) {
  return {
    status:changed(c),
    staged:git(c.root,['diff',...diffArgs,'--cached','--stat']).trimEnd(),
    unstaged:git(c.root,['diff',...diffArgs,'--stat']).trimEnd()
  };
}

export function reviewState(c) {
  return {plan:state(c),summary:currentSummary(c)};
}

export function reviewDiff(c,staged) {
  const opts=staged?['--cached']:[];
  const {text,truncated}=gitHead(c.root,['diff',...diffArgs,...opts,'--'],MAX_PATCH);
  return {diff:text,truncated};
}

function markdown(s,summary) {
  const lines=['# '+(s?.title||'変更サマリー'),'','## 現在の Git 状態','',
    '    '+(summary.status||'変更なし').replace(/\n/g,'\n    '),''];
  for(const step of s?.steps??[]) {
    lines.push('## '+step.position+'. '+step.title+' ['+step.status+']','',
      '- 観点: '+step.perspective,'- 理由: '+step.reason,'- 確認方法（未実施の可能性あり）: '+step.verify,'');
    if(step.stat)lines.push('    '+step.stat.replace(/\n/g,'\n    '),'');
  }
  for(const [label,value] of [['ステージ済み',summary.staged],['未ステージ',summary.unstaged]]) {
    lines.push('### '+label,'','    '+(value||'なし').replace(/\n/g,'\n    '),'');
  }
  return lines.join('\n');
}

export function summary(c) {
  return markdown(state(c),currentSummary(c));
}
