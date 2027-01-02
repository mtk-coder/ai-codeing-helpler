import { changed, diffArgs, git, gitHead, remaining } from '../../integrations/git.mjs';
import { state } from '../../storage/state.mjs';
import { MAX_PATCH } from '../../core/patch.mjs';
import { readProjects } from '../../storage/projects.mjs';
import { readName } from '../projects/signoffs.mjs';
import { selection, selectedContext } from '../projects/git-selection.mjs';

// 保存した計画とは別に、表示時点の変更一覧とステージ済み・未ステージ別の統計を Git から取得する。
function currentSummary(c) {
  return {
    status:changed(c),
    staged:git(c.root,['diff',...diffArgs,'--cached','--stat']).trimEnd(),
    unstaged:git(c.root,['diff',...diffArgs,'--stat']).trimEnd()
  };
}

function reviewTarget(c, forState = false) {
  const db = readProjects(c);
  const target = selection(c, db);
  if (forState)
    Object.assign(target, { selectionRevision: db.selectionRevision, signer: readName(db) });
  if (!target.gitRoot && forState) return { repo: null, target };
  if (!target.gitRoot) throw new Error('プロジェクト管理で Git ルートを選択してください。');
  const repo = selectedContext(c, db, target.activeProjectId, target.gitRoot);
  return { repo, target };
}

export function reviewState(registry) {
  const { repo: c, target } = reviewTarget(registry, true);
  // 非 Git の案件名は表示できるようにし、起動先の計画や差分は返さない。
  if (!c) return {
    ...target, plan: null,
    summary: {
      status: 'プロジェクト管理で Git ルートを選択してください。',
      staged: '未確認', unstaged: '未確認',
    },
  };
  const now=currentSummary(c);
  return {...target,plan:state(c),summary:now,unsettled:remaining(c,now.status)};
}

export function reviewDiff(registry,staged) {
  const { repo: c, target } = reviewTarget(registry);
  const opts=staged?['--cached']:[];
  const {text,truncated}=gitHead(c.root,['diff',...diffArgs,...opts,'--'],MAX_PATCH);
  return {...target,diff:text,truncated};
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

export function repositorySummary(c) {
  return markdown(state(c),currentSummary(c));
}

export function summary(c) {
  const { repo } = reviewTarget(c);
  return repositorySummary(repo);
}
