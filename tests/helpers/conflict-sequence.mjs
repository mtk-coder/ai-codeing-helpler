import assert from 'node:assert/strict';
import { lineVersion, tableVersion } from '../../app/services/consistency/chat-evidence.mjs';
import { undo, undoPlan } from '../../app/services/review/conflict-history.mjs';
import { apply, draft, proposeAnswer } from '../../app/services/review/conflicts.mjs';

// 反映、外からの変更、続けての修正、元に戻す操作を、順番を変えて重ねる試験の道具。
// 正しい文は、製品の位置の計算を使わず、ここで文をつないで作る。
export const targets = ['request', 'spec', 'design', 'rule', 'viewpoint'];
const plain = (text) => text.replaceAll('\r\n', '\n');

export function sequence(kind, text, ending = '\n') {
  const raw = (value) => plain(value).replaceAll('\n', ending);
  const source = { id: 'S', title: '資料', content: raw(text), text: raw(text) };
  const table = { id: 'S', title: '表', items: [{ id: 'I', text: raw(text) }, { id: 'J', text: 'ほか' }] };
  let project = { id: 'P', name: '案件', records: [], links: [], plans: [], tasks: [], aiResults: [], documents: [source], aiRules: { rules: [source], instructions: [] }, checklists: [table] };
  const key = kind === 'request' ? kind : kind === 'viewpoint' ? 'item:S:I' : kind + ':S';
  const place = (p) =>
    kind === 'viewpoint'
      ? [p.checklists[0].items[0], 'text']
      : kind === 'rule'
        ? [p.aiRules.rules[0], 'text']
        : [p.documents[0], 'content'];
  const row = () => project.aiResults.at(-1);
  const now = () => {
    if (kind === 'request') return project.conflictFixes?.[row().resultId]?.request ?? row().request;
    const [owner, name] = place(project);
    return owner[name];
  };
  const save = (p) => (found, value) => {
    assert.equal(found.key, key);
    const [owner, name] = place(p);
    owner[name] = kind === 'viewpoint' ? value.trim() : value;
  };
  // 途中で止まった操作は、実際の保存と同じく何も残さない。
  function attempt(run) {
    const kept = structuredClone(project);
    try {
      return { value: run() };
    } catch (error) {
      project = kept;
      return { error };
    }
  }
  function compare(request) {
    const rule = project.aiRules.rules[0];
    const owner = kind === 'rule' ? rule : project.documents[0];
    const version = kind === 'viewpoint' ? tableVersion(project.checklists[0]) : lineVersion(owner, owner[kind === 'rule' ? 'text' : 'content']);
    const evidence = kind === 'request' ? [] : [{ kind, sourceId: 'S', version, ...(kind === 'viewpoint' ? { itemId: 'I' } : {}) }];
    project.aiResults.push({
      resultId: 'C' + project.aiResults.length, taskId: 'T', chatStage: 'compare', status: 'compared', request,
      comparison: { status: 'conflict', findings: [] }, snapshot: { ruleIds: [], evidence },
    });
  }
  compare(raw(text));

  // 別の画面での変更。続けて直せるよう、その文で再照合する。
  function outside(value) {
    const next = raw(value);
    if (kind !== 'request') save(project)({ key }, next);
    compare(kind === 'request' ? next : '依頼');
  }

  // 反映の記録ごとに、直前と直後の正しい文を控える。
  const log = [];
  function accept(proposal, pick = () => true) {
    const edits = proposal.edits.filter((_, i) => pick(i)).toSorted((a, b) => a.start - b.start);
    if (!edits.length) return { skipped: true };
    // 改行のない1行の文に行を加えるときは、そろえる相手がないため LF になる。
    const match = now().includes('\r\n') ? '\r\n' : '\n';
    const shape = (value) => value.replaceAll('\n', match);
    let text = plain(now());
    let moved = 0;
    const states = edits.map((edit) => {
      const from = text;
      const at = edit.start + moved;
      assert.equal(text.slice(at, at + edit.before.length), edit.before);
      text = text.slice(0, at) + edit.after + text.slice(at + edit.before.length);
      if (kind === 'viewpoint') text = text.trim();
      moved += edit.after.length - edit.before.length;
      return [shape(from), shape(text)];
    });
    const known = new Set(Object.values(project.conflictFixes).flatMap((f) => f.applied.map((r) => r.id)));
    const result = attempt(() =>
      apply(project, row(), { proposalId: proposal.id, edits: edits.map((e) => e.id), approved: true }, save(project)),
    );
    if (result.error) return result;
    const added = Object.values(project.conflictFixes).flatMap((f) => f.applied).filter((r) => !known.has(r.id));
    assert.equal(added.length, states.length);
    added.forEach((record, i) => log.push({ id: record.id, from: states[i][0], to: states[i][1] }));
    return { wrong: now() !== shape(text) };
  }
  // 画面での入力と同じく、行の欄（依頼文と観点は全文の欄）へ直した文を入れて案にする。
  function typed(values) {
    const content = plain(now());
    const findings = Object.keys(values).map((id) => ({
      id, part: id, sides: [], options: [{ value: key, label: '直す' }],
      slots: [{ id: 'x', target: key, line: (values[id].line ?? 0) + 1, before: values[id].line === undefined ? content : content.split('\n')[values[id].line] }],
    }));
    const fix = ((project.conflictFixes ??= {})[row().resultId] ??= { taskId: 'T', items: {}, applied: [] });
    for (const f of findings)
      fix.items[f.id] ??= { option: key, note: '', selected: true, slots: { x: { text: values[f.id].text, base: f.slots[0].before } } };
    // 依頼文の欄だけは、反映の後に重ね直す対象として決まった名前を持つ。
    if (kind === 'request')
      for (const f of findings) {
        f.slots[0].id = 'request';
        const { slots } = fix.items[f.id];
        if (slots.x) fix.items[f.id].slots = { request: slots.x };
      }
    return findings;
  }
  const clear = () => {
    const fix = project.conflictFixes?.[row().resultId];
    if (fix) fix.items = {};
  };

  return {
    // 文を変えずに、今の文で照合し直す。
    again: () => compare(kind === 'request' ? now() : '依頼'),
    now, log, outside, plain, clear, typed, accept,
    items: () => project.conflictFixes[row().resultId].items,
    plan: (findings, id) => attempt(() => draft(project, row(), findings, [id])),
    answer: (edits) =>
      attempt(() =>
        proposeAnswer(project, row(), [], { edits: edits.map((e) => ({ conflicts: ['F1'], target: key, reason: '理由', ...e })), unresolved: [] }, 'Claude'),
      ),
    // 戻した結果は、記録の直前の文と完全に同じか、何も変えないか。
    back(entry) {
      const before = now();
      const plan = attempt(() => undoPlan(project, row(), 'T', entry.id, save));
      // 文が一巡して同じに戻ったときは、先に戻せる後の修正を待つ。
      const later = log.slice(log.indexOf(entry) + 1).some((e) => !e.undone && e.to === before);
      const same = before === entry.to && !later;
      if (plan.error || !plan.value.possible) return { possible: false, same, wrong: now() !== before, reason: plan.error?.message ?? plan.value.reason };
      const { version, impact } = plan.value;
      const done = attempt(() =>
        undo(project, row(), { taskId: 'T', recordId: entry.id, version, impact: impact.digest, approved: true }, save),
      );
      if (done.error) return { possible: false, same, wrong: now() !== before, reason: done.error.message };
      entry.undone = true;
      return { possible: true, same, wrong: now() !== entry.from, text: now() };
    },
  };
}
