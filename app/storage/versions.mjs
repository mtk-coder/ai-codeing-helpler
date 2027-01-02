import { textVersion } from '../core/version.mjs';

// 資料の過去の本文。案件の記録（登録簿の JSON）とは別の表に置き、普段の読み書きを重くしない。
// 以前のアプリは、この表を無視して同じデータベースを使える。
const schema = `CREATE TABLE IF NOT EXISTS versions(
  project TEXT, item TEXT, no INTEGER,
  title TEXT NOT NULL, digest TEXT NOT NULL,
  saved TEXT,   -- 保存した日時。分からなければ NULL
  name TEXT,    -- 表示名。なければ NULL
  body TEXT,    -- 本文を消した版は NULL
  erased TEXT,  -- 本文を消した日時
  reason TEXT,  -- 消した理由。自動で消したときは 'limit'
  PRIMARY KEY(project, item, no)) STRICT`;
// 本文の変化を見つけて版を残す対象。ほかの ID の行は、この処理では消さない。
const materialId = /^(?:SPEC|DESIGN|FLOW|SEQ|CLASS|UML)-/;
// この数を超えたら、どこからも使われていない古い版の本文を消す。docs/features/versions.md にも書く。
export const versionLimits = { versions: 200, bytes: 50 * 1024 * 1024 };
const batchBytes = 8 * 1024 * 1024;

const prepared = (sql) =>
  !!sql.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='versions'").get();

// 案件の欄ごとに、資料の過去の版を使うか（true）、使わないか（false）を決める。
// 欄を足すときは、ここへも足す。版を使う欄では、照合値を version か digest という名前で持つ。
// ここにない欄は、後のアプリが足した記録かもしれないため、使っているとみなして調べる。
export const projectFields = {
  baselines: true,
  phaseDecisions: true,
  changeRequests: true,
  designChecks: true,
  ...Object.fromEntries(
    (
      'id name directory language framework defaults records links documents umlDiagrams plans tasks ' +
      'aiRules aiResults registrations conflictFixes checklists inspections testCases security ' +
      'toolSettings nonfunctional specRevisions draftUndos impacts localBranchLinks branchPlans ' +
      'githubIssueProgress retiredIds retiredChecklistIds traceLinks ' +
      'requirements requirementLinks decisions outline'
    )
      .split(' ')
      .map((name) => [name, false]),
  ),
};
const registryFields = new Set(
  'version root activeProjectId selectionRevision projects displayName'.split(' '),
);
const digestForm = /^[0-9a-f]{64}$/;
const digestInText = /(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g;

// version か digest の欄に、照合値ではない文字が入っている。
const broken = (value) =>
  !!value &&
  typeof value === 'object' &&
  Object.entries(value).some(([key, item]) =>
    typeof item === 'string'
      ? (key === 'version' || key === 'digest') && !digestForm.test(item)
      : broken(item),
  );

// 版が使われているかを答える関数を返す。分からないときは「使われている」とする。
// 知らない欄と壊れた記録は、そこに ID がある資料の版をすべて使用中とみなす。
function usage(db, project, ignored = []) {
  const digests = new Set();
  const unclear = [];
  let all = false;
  function read(value, known) {
    const text = JSON.stringify(value) ?? '';
    for (const [digest] of text.matchAll(digestInText)) digests.add(digest);
    if (known && (value === null || typeof value !== 'object')) all = true;
    else if (!known || broken(value)) unclear.push(text);
  }
  for (const [key, value] of Object.entries(project)) {
    const used = Object.hasOwn(projectFields, key) ? projectFields[key] : undefined;
    if (used !== false && value !== undefined && !ignored.includes(key)) read(value, used);
  }
  for (const [key, value] of Object.entries(db)) if (!registryFields.has(key)) read(value, false);
  return ({ item, digest }) =>
    all || digests.has(digest) || unclear.some((text) => text.includes(item));
}

// 保存の前後で比べる本文。revised は、以前のアプリも残していた直前の仕様。
function materials(project) {
  const rows = new Map();
  for (const { id, title, content } of [
    ...(project.documents ?? []),
    ...(project.umlDiagrams ?? []),
  ]) {
    const old = project.specRevisions?.[id];
    const revised =
      old?.projectId === project.id && old.id === id && typeof old.content === 'string'
        ? old.content
        : null;
    // 本文が読めない資料も、削除した資料と区別するために残す。
    const text = typeof content === 'string' ? content : null;
    rows.set(id, { title: String(title ?? ''), content: text, revised });
  }
  return rows;
}
export const snapshot = (db) => new Map(db.projects.map((p) => [p.id, materials(p)]));

function writer(sql) {
  const last = sql.prepare(
    'SELECT no,digest FROM versions WHERE project=? AND item=? ORDER BY no DESC LIMIT 1',
  );
  const insert = sql.prepare(
    'INSERT INTO versions(project,item,no,title,digest,saved,name,body) VALUES (?,?,?,?,?,?,?,?)',
  );
  // 今の版と同じ内容なら増やさない。元の内容に戻した場合は、新しい番号で残す。
  function add(project, item, title, content, saved = null, name = null) {
    const digest = textVersion(content);
    const latest = last.get(project, item);
    if (latest?.digest === digest) return;
    insert.run(project, item, (latest?.no ?? 0) + 1, title, digest, saved, name, content);
  }
  // 記録していない変更に追いつく。いつ誰が保存したか分からないため、日時と名前は残さない。
  function follow(project, item, { title, content, revised }) {
    if (content === null) return;
    const latest = last.get(project, item);
    const current = textVersion(content);
    if (latest?.digest === current) return;
    if (revised !== null && textVersion(revised) !== current) add(project, item, title, revised);
    add(project, item, title, content);
  }
  return { add, follow };
}

// 削除した資料の版を消す。削除した資料との確認の記録は画面に出ないため、使用中に数えない。
function removeUnused(sql, db, project, item) {
  const used = usage(db, project, ['designChecks']);
  const remove = sql.prepare('DELETE FROM versions WHERE project=? AND item=? AND no=?');
  for (const { no, digest } of listVersions(sql, project.id, item))
    if (!used({ item, digest })) remove.run(project.id, item, no);
}

// 上限を超えた分の本文を消す。番号、保存した日時、照合値は残し、消した日時と理由を加える。
function trim(sql, db, project, now) {
  const erase = sql.prepare(
    "UPDATE versions SET body=NULL,erased=?,reason='limit' WHERE project=? AND item=? AND no=?",
  );
  for (const { item, no } of expendable(sql, db, project).rows)
    erase.run(now, project.id, item, no);
}

// 登録簿の保存と同じトランザクションで呼ぶ。before は変更前の snapshot。
export function record(sql, before, db) {
  sql.exec(schema);
  const { add, follow } = writer(sql);
  const name = (typeof db.displayName === 'string' && db.displayName.trim()) || null;
  const saved = new Date().toISOString();
  const after = snapshot(db);
  for (const id of before.keys())
    if (!after.has(id)) sql.prepare('DELETE FROM versions WHERE project=?').run(id);
  for (const project of db.projects) {
    const old = before.get(project.id) ?? new Map();
    const now = after.get(project.id);
    let changed = false;
    for (const item of old.keys()) if (!now.has(item)) removeUnused(sql, db, project, item);
    for (const [item, row] of now) {
      const previous = old.get(item);
      if (row.content === null || previous?.content === row.content) continue;
      if (previous) follow(project.id, item, previous);
      add(project.id, item, row.title, row.content, saved, name);
      changed = true;
    }
    if (changed) trim(sql, db, project, saved);
  }
}

// 起動時に表を用意し、版がない資料と、以前のアプリで変えたり消したりした資料に合わせる。
export function catchUp(sql, db) {
  sql.exec(schema);
  const { follow } = writer(sql);
  const projects = new Map(db.projects.map((p) => [p.id, p]));
  const current = snapshot(db);
  for (const { project, item } of sql.prepare('SELECT DISTINCT project,item FROM versions').all()) {
    if (!projects.has(project)) sql.prepare('DELETE FROM versions WHERE project=?').run(project);
    else if (materialId.test(item) && !current.get(project).has(item))
      removeUnused(sql, db, projects.get(project), item);
  }
  for (const [project, rows] of current) for (const [item, row] of rows) follow(project, item, row);
  const now = new Date().toISOString();
  for (const project of db.projects) trim(sql, db, project, now);
}

// 起動のたびに全文は読まない。番号だけを確かめ、件数を返す。
export function checkVersions(sql) {
  if (!prepared(sql)) return 0;
  const { n, valid } = sql
    .prepare(
      'SELECT COUNT(*) AS n,COUNT(CASE WHEN project IS NOT NULL AND item IS NOT NULL AND no>0 THEN 1 END) AS valid FROM versions',
    )
    .get();
  if (n !== valid) throw new Error('資料の過去の版の番号を確認してください。');
  return n;
}

// Node 22 の SQLite は、文字列を NUL 文字で打ち切って読む。本文はバイト列で読み、元の文字へ戻す。
const bodyBytes = 'CAST(body AS BLOB) AS body';
const text = (row) => ({
  ...row,
  body: row.body && Buffer.from(row.body.buffer, row.body.byteOffset, row.body.length).toString(),
});

export class VersionError extends Error {}
function checked({ title, no, digest, body }) {
  if (body !== null && textVersion(body) !== digest)
    throw new VersionError('資料「' + title + '」の第' + no + '版の本文を正しく読めません。');
}
// 控えを作ったときに、全版の本文を照合する。本文を消した版は番号だけを数える。
export function verifyVersions(sql) {
  const n = checkVersions(sql);
  if (n)
    for (const row of sql
      .prepare('SELECT title,no,digest,' + bodyBytes + ' FROM versions')
      .iterate())
      checked(text(row));
  return n;
}

export function listVersions(sql, project, item) {
  return sql
    .prepare(
      'SELECT no,title,digest,saved,name,erased,reason,COALESCE(octet_length(body),0) AS bytes FROM versions WHERE project=? AND item=? ORDER BY no',
    )
    .all(project, item);
}
// 版がなければ undefined。本文を消した版は body が null。
export function readVersion(sql, project, item, no) {
  const row = sql
    .prepare(
      'SELECT no,title,digest,saved,name,erased,reason,' +
        bodyBytes +
        ' FROM versions WHERE project=? AND item=? AND no=?',
    )
    .get(project, item, no);
  if (!row) return;
  const version = text(row);
  checked(version);
  return version;
}

// 認証情報の検査で少しずつ読む。1回の読み取りを短くし、ほかの保存を長く待たせない。
export function versionBatch(sql, after, limit = batchBytes) {
  const rows = [];
  if (!prepared(sql)) return rows;
  const query = sql.prepare(
    'SELECT rowid AS position,project,item,title,name,digest,' +
      bodyBytes +
      ' FROM versions WHERE rowid>? ORDER BY rowid',
  );
  let size = 0;
  for (const row of query.iterate(after)) {
    rows.push(text(row));
    size += row.body?.length ?? 0;
    if (size >= limit) break;
  }
  return rows;
}

// 上限を超えた分として消せる版を、古い順に選ぶ。本文を消した版と、資料以外の記録は数えない。
// 使用中の版と各資料の最新版は選ばないため、選んだ後も上限を超えていることがある。
export function expendable(sql, db, project, { versions, bytes: limit } = versionLimits) {
  const all = sql
    .prepare(
      'SELECT item,no,digest,octet_length(body) AS bytes FROM versions WHERE project=? AND body IS NOT NULL ORDER BY rowid',
    )
    .all(project.id)
    .filter((row) => materialId.test(row.item));
  const counts = new Map(),
    latest = new Map();
  let total = 0;
  for (const { item, no, bytes } of all) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
    latest.set(item, Math.max(latest.get(item) ?? 0, no));
    total += bytes;
  }
  const rows = [];
  const over = total > limit || [...counts.values()].some((n) => n > versions);
  if (over) {
    const used = usage(db, project);
    let free = all.filter((row) => row.no !== latest.get(row.item) && !used(row));
    let left = total;
    const choose = (excess) => {
      free = free.filter((row) => {
        if (!excess(row)) return true;
        counts.set(row.item, counts.get(row.item) - 1);
        left -= row.bytes;
        rows.push({ item: row.item, no: row.no, bytes: row.bytes });
        return false;
      });
    };
    choose((row) => counts.get(row.item) > versions);
    choose(() => left > limit);
  }
  return { count: all.length, bytes: total, rows };
}
