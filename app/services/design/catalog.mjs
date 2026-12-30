const diagrams = ['FLOW', 'SEQ', 'CLASS'];

function required(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(field + ' を指定してください。');
  return value;
}

function uniqueList(list, field) {
  if (!Array.isArray(list) || new Set(list).size !== list.length)
    throw new Error(field + ' は重複のない配列で指定してください。');
  return list;
}

function sources(project, type, ids = []) {
  const allowed =
    type === 'PLAN'
      ? ['SPEC', 'DESIGN', ...diagrams]
      : diagrams.includes(type)
        ? ['SPEC', 'DESIGN']
        : type === 'DESIGN'
          ? ['SPEC']
          : [];
  const docs = uniqueList(ids, 'sourceIds').map((id) => {
    const doc = project.documents?.find((d) => d.id === id);
    if (!doc || !allowed.includes(doc.type)) throw new Error('出典に指定できない資料です。');
    return doc;
  });
  if (!docs.length && (type === 'PLAN' || diagrams.includes(type)))
    throw new Error('元の資料が必要です。');
  if (type === 'PLAN' && docs.some((doc) => !doc.specIds?.length))
    throw new Error('計画の出典には仕様と関連付けた資料を指定してください。');
  return { sourceIds: ids, specIds: [...new Set(docs.flatMap((d) => d.specIds))] };
}

function register(project, item, trace) {
  const { id, title, specIds, sourceIds } = item;
  trace.upsertRecord(project, { id, title, specIds });
  for (const fromId of sourceIds) {
    trace.linkRecords(project, { fromId, toId: id, relation: 'design-source' });
  }
}

function assertUnused(project, id) {
  if (
    [...project.documents, ...(project.plans ?? [])].some((item) => item.sourceIds.includes(id)) ||
    project.links.some(
      (link) => link.fromId === id || (link.toId === id && link.relation !== 'design-source'),
    ) ||
    project.records.some((record) => record.id !== id && record.specIds?.includes(id))
  )
    throw new Error('参照中の資料は削除・出典変更できません。');
}

export function editDocument(project, input, trace) {
  const documents = project.documents ?? [];
  const old = documents.find((d) => d.id === input.id);
  if (input.action !== 'create' && !old) throw new Error('資料が見つかりません。');
  if (input.action === 'delete') {
    assertUnused(project, old.id);
    trace.removeRecord(project, old.id);
    project.documents = documents.filter((d) => d !== old);
    return { id: old.id };
  }
  if (input.action === 'create' && input.id !== undefined) throw new Error('ID は自動発行します。');
  if (!['create', 'update'].includes(input.action)) throw new Error('不明な資料操作です。');
  const { type, title, content, sourceIds } = { ...old, ...input };
  if (!['SPEC', 'DESIGN', ...diagrams].includes(type) || (old && old.type !== type))
    throw new Error('資料種別が不正です。');
  const id = old?.id ?? trace.createId(type);
  const doc = {
    id,
    type,
    title: required(title, 'title').trim(),
    content: required(content, 'content'),
    ...sources(project, type, sourceIds),
  };
  if (type === 'SPEC') doc.specIds = [id];
  if (old && JSON.stringify(old.sourceIds) !== JSON.stringify(doc.sourceIds)) {
    assertUnused(project, id);
    project.links = project.links.filter(
      (link) => link.toId !== id || link.relation !== 'design-source',
    );
  }
  register(project, doc, trace);
  project.documents = old ? documents.map((d) => (d === old ? doc : d)) : [...documents, doc];
  return doc;
}

export function createPlan(project, input, trace) {
  if (!Array.isArray(input.steps) || !input.steps.length) throw new Error('工程が必要です。');
  const plan = {
    id: trace.createId('PLAN'),
    title: required(input.title, 'title').trim(),
    ...sources(project, 'PLAN', input.sourceIds),
    steps: [],
  };
  // 新規発行する工程 ID を利用者が事前に知る必要がないよう、入力だけは1始まりの番号を使う。
  for (const step of input.steps) {
    const title = required(step?.title, '工程名').trim();
    const dependsOn = uniqueList(
      step.dependsOn === undefined ? [] : step.dependsOn,
      'dependsOn',
    ).map((n) => {
      if (!Number.isInteger(n) || n < 1 || n > plan.steps.length)
        throw new Error('依存先は先行工程の番号で指定してください。');
      return plan.steps[n - 1].id;
    });
    plan.steps.push({ id: trace.createId('STEP'), title, dependsOn });
  }
  register(project, plan, trace);
  for (const step of plan.steps) registerStep(project, plan, step, trace);
  (project.plans ??= []).push(plan);
  return plan;
}

export function registerStep(project, plan, step, trace) {
  trace.upsertRecord(project, { id: step.id, title: step.title, specIds: plan.specIds });
  trace.linkRecords(project, { fromId: plan.id, toId: step.id, relation: 'contains' });
  for (const toId of step.dependsOn)
    trace.linkRecords(project, { fromId: step.id, toId, relation: 'depends-on' });
}
