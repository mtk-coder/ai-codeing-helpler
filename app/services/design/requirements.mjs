import { randomUUID } from 'node:crypto';
import { digest } from '../../core/patch.mjs';
import { comparable, textVersion } from '../../core/version.mjs';
import { readName } from '../projects/signoffs.mjs';
import { specRows } from '../tasks/materials.mjs';

// 1つの仕様書で一度に扱う候補の数。超えた分は件数を示し、確定した後に続きを出す。
export const candidateLimit = 2000;
// 記録に残す文の長さ。照合には、省く前の全文を使う。
export const textLimit = 4000;
const numberLimit = 50;
const nearLimit = 5;
const statuses = ['confirmed', 'excluded', 'withdrawn'];

const isRecord = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string';
const list = (value) => (Array.isArray(value) ? value : []);
const upper = (value) => value.toUpperCase();

// 仕様書の行を、要件の単位で読む。同じ文が何行あっても1件とし、行番号を並べる。
// 「No」などの列がある表では、行を足すだけで変わる行番号を文に含めない。見出しのない表や
// 別の名前の列の数字は、意味のある値かもしれないため含める。
export function readUnits(content) {
  const units = new Map();
  let numbered = false;
  for (const { line, raw, text: full, code, heading, unclear } of specRows(content)) {
    if (!/[|\t]/.test(raw)) numbered = false;
    if (heading) numbered = /^(?:番号|No\.?|項番) \/ /i.test(full);
    if (full === undefined || heading) continue;
    const text = comparable(numbered ? full.replace(/^\d+ \/ (?=\S)/, '') : full);
    const key = textVersion(text);
    const same = units.get(key);
    if (same) same.lines.push(line);
    else units.set(key, { key, text, code: code ?? null, lines: [line], unclear });
  }
  return [...units.values()];
}

// 欄が配列でなくても、読めない記録として残す。
const savedRows = (project) =>
  project.requirements === undefined ? [] : [project.requirements].flat();
const readable = (row) =>
  isRecord(row) &&
  isText(row.id) &&
  isText(row.specId) &&
  statuses.includes(row.status) &&
  isText(row.digest) &&
  (isText(row.text) || row.text === null) &&
  (isText(row.number) || row.status === 'excluded');
const shorten = (text) =>
  text.length <= textLimit ? text : text.slice(0, textLimit).toWellFormed() + '…';

// 要件と今の行を対応させる。文が同じ行を先に決め、残りは番号が1対1で合うときだけ結ぶ。
// それ以外は推測せず、対応する文がないものとして人に任せる。
function match(rows, units) {
  const found = new Map();
  const free = new Map(units.map((unit) => [unit.key, unit]));
  const active = rows.filter((row) => row.status === 'confirmed');
  const ended = rows.filter((row) => row.status !== 'confirmed');
  for (const row of [...active, ...ended]) {
    const unit = free.get(row.digest);
    if (!unit) continue;
    found.set(row, { unit, state: 'same' });
    free.delete(row.digest);
  }
  const byCode = (items) => Map.groupBy(items, ({ code }) => (isText(code) ? upper(code) : null));
  const left = byCode(active.filter((row) => !found.has(row)));
  const open = byCode([...free.values()]);
  for (const [code, targets] of left) {
    const lines = open.get(code) ?? [];
    if (code === null || targets.length !== 1 || lines.length !== 1) continue;
    found.set(targets[0], { unit: lines[0], state: 'changed' });
    free.delete(lines[0].key);
  }
  return { found, free: [...free.values()] };
}

// 対応する文がない要件ごとに、前後の要件が同じ位置にある候補を近い順に選ぶ。
// 並べるだけで、引き継ぎ先は人が決める。
function nearby(rows, { found, free }) {
  const lineOf = (row) => found.get(row)?.unit.lines[0];
  const near = new Map();
  let before = 0;
  let waiting = [];
  function settle(after) {
    const between = free.filter(({ lines: [line] }) => line > before && line < after);
    for (const [place, row] of waiting.entries())
      near.set(
        row,
        between
          .map(({ key }, i) => ({ key, far: Math.abs(i - place) }))
          .sort((a, b) => a.far - b.far)
          .slice(0, nearLimit)
          .map(({ key }) => key),
      );
    waiting = [];
  }
  for (const row of rows) {
    if (row.status !== 'confirmed') continue;
    const line = lineOf(row);
    if (line === undefined) waiting.push(row);
    else {
      if (waiting.length) settle(line);
      before = line;
    }
  }
  if (waiting.length) settle(Infinity);
  return near;
}

// 案件の仕様書と、要件だけが残る削除済みの仕様書。
function readSpecs(project) {
  const saved = savedRows(project).filter(readable);
  const rows = Map.groupBy(saved, (row) => row.specId);
  const specs = list(project.documents)
    .filter((doc) => doc?.type === 'SPEC')
    .map(({ id, title, content }) => ({ id, title, content, deleted: false }));
  const known = new Set(specs.map(({ id }) => id));
  for (const [id, [row]] of rows)
    if (!known.has(id))
      specs.push({
        id,
        title: isText(row.specTitle) ? row.specTitle : '',
        content: '',
        deleted: true,
      });
  return specs.map(({ content, ...spec }) => {
    const units = isText(content) ? readUnits(content) : null;
    const own = rows.get(spec.id) ?? [];
    return { ...spec, rows: own, units, ...match(own, units ?? []) };
  });
}

const stateOf = (spec, row) => (spec.units ? (spec.found.get(row)?.state ?? 'missing') : 'unknown');
const unsettled = (spec) =>
  spec.rows.filter(
    (row) => row.status === 'confirmed' && ['changed', 'missing'].includes(stateOf(spec, row)),
  ).length;
// 画面に示した文と記録。行の位置だけの違いは含めない。
const shownOf = ({ id, units, rows }) =>
  digest(
    JSON.stringify([
      id,
      units?.map(({ key }) => key).sort() ?? null,
      rows.map((row) => [row.id, row.status, row.digest, row.text === null, row.history?.length]),
    ]),
  );
const unitView = ({ key, text, code, lines, unclear }) => ({
  key,
  text: shorten(text),
  code,
  lines,
  unclear,
});

function rowView(spec, row) {
  const unit = spec.found.get(row)?.unit;
  return {
    id: row.id,
    number: row.number ?? null,
    code: row.code ?? null,
    text: row.text,
    lines: unit?.lines ?? [],
    present: !!unit,
    history: list(row.history)
      .filter(isRecord)
      .map(({ action, at, name }) => ({ action, at, name }))
      .reverse(),
  };
}

// 候補は表示のたびに計算し、保存しない。specId がなければ最初の仕様書を示す。
export function overview(db, project, specId) {
  const saved = savedRows(project);
  const specs = readSpecs(project);
  const spec = specId ? specs.find(({ id }) => id === specId) : specs[0];
  if (specId && !spec) throw new Error('仕様書が見つかりません。一覧から選び直してください。');
  const view = {
    projectId: project.id,
    signer: readName(db),
    unreadable: saved.filter((row) => !readable(row)).length,
    specId: spec?.id ?? null,
    specs: specs.map((row) => ({
      id: row.id,
      title: row.title,
      deleted: row.deleted,
      confirmed: row.rows.filter(({ status }) => status === 'confirmed').length,
      candidates: row.free.length,
      review: unsettled(row),
    })),
  };
  if (!spec) return view;
  const codes = Map.groupBy(
    (spec.units ?? []).filter(({ code }) => code),
    ({ code }) => upper(code),
  );
  const near = nearby(spec.rows, spec);
  const pick = (status) => spec.rows.filter((row) => row.status === status);
  return {
    ...view,
    readable: !!spec.units,
    shown: shownOf(spec),
    candidates: spec.free.slice(0, candidateLimit).map((unit) => ({
      ...unitView(unit),
      duplicate: !!unit.code && codes.get(upper(unit.code)).length > 1,
    })),
    rest: Math.max(0, spec.free.length - candidateLimit),
    confirmed: pick('confirmed').map((row) => {
      const state = stateOf(spec, row);
      const extra =
        state === 'changed'
          ? { now: unitView(spec.found.get(row).unit) }
          : state === 'missing'
            ? { near: near.get(row) ?? [] }
            : {};
      return { ...rowView(spec, row), state, ...extra };
    }),
    excluded: pick('excluded').map((row) => rowView(spec, row)),
    withdrawn: pick('withdrawn').map((row) => rowView(spec, row)),
  };
}

const again = () => new Error('対象を確かめて、選び直してください。');

// 仕様書の番号を使い、なければ連番を付ける。使った番号は、取り下げた後も別の要件に付けない。
function numbering(project, specs) {
  const used = new Set(
    savedRows(project)
      .filter((row) => isText(row?.number))
      .map((row) => upper(row.number)),
  );
  const written = new Set(
    specs.flatMap(({ units }) => (units ?? []).map(({ code }) => code && upper(code))),
  );
  let n = 0;
  return ({ code }) => {
    let number = code;
    if (!code || code.length > numberLimit || used.has(upper(code)))
      do number = 'R-' + ++n;
      while (used.has(number) || written.has(number));
    used.add(upper(number));
    return number;
  };
}

function confirm(spec, { confirm: chosen, exclude }, { numberOf, stamp }) {
  if (!Array.isArray(chosen) || !Array.isArray(exclude)) throw again();
  const keys = new Set([...chosen, ...exclude]);
  const open = spec.free.slice(0, candidateLimit);
  const units = open.filter(({ key }) => keys.has(key));
  if (!keys.size || keys.size !== chosen.length + exclude.length || units.length !== keys.size)
    throw again();
  const confirmed = new Set(chosen);
  const made = units.map((unit) => {
    const status = confirmed.has(unit.key) ? 'confirmed' : 'excluded';
    return {
      line: unit.lines[0],
      row: {
        id: 'REQ-' + randomUUID(),
        specId: spec.id,
        specTitle: spec.title,
        number: status === 'confirmed' ? numberOf(unit) : null,
        code: unit.code,
        text: shorten(unit.text),
        digest: unit.key,
        status,
        history: [stamp(status === 'confirmed' ? 'confirm' : 'exclude')],
      },
    };
  });
  // 仕様書の並びに合わせて差し込む。対応する文がない要件は、前の要件の後ろに残る。
  const rows = [];
  for (const row of spec.rows) {
    const line = spec.found.get(row)?.unit.lines[0];
    while (line !== undefined && made.length && made[0].line < line) rows.push(made.shift().row);
    rows.push(row);
  }
  return [...rows, ...made.map(({ row }) => row)];
}

// 1件の要件を変える。知らない欄は残す。
function changeOne(spec, input, statusNow, change) {
  const row = spec.rows.find(({ id, status }) => id === input.id && status === statusNow);
  if (!row) throw again();
  const next = change(row);
  return spec.rows.flatMap((other) => (other === row ? (next ? [next] : []) : [other]));
}
const signed = (row, entry, values) => ({
  ...row,
  ...values,
  history: [...list(row.history), entry],
});

const actions = {
  confirm,
  // 文が変わった要件を、人が選んだ今の文で確定し直す。ID と画面の番号は変えない。
  carry: (spec, input, { stamp }) =>
    changeOne(spec, input, 'confirmed', (row) => {
      const state = stateOf(spec, row);
      const now = spec.found.get(row)?.unit;
      const unit = [...(state === 'changed' ? [now] : []), ...spec.free].find(
        ({ key }) => key === input.key,
      );
      if (state === 'same' || !unit) throw again();
      const { key, code, text } = unit;
      return signed(row, stamp('carry'), {
        specTitle: spec.title,
        code,
        text: shorten(text),
        digest: key,
      });
    }),
  withdraw: (spec, input, { stamp }) =>
    changeOne(spec, input, 'confirmed', (row) =>
      signed(row, stamp('withdraw'), { status: 'withdrawn' }),
    ),
  // 取り下げた要件は確定に、対象外は候補に戻す。
  restore: (spec, input, { stamp }) =>
    spec.rows.some(({ id, status }) => id === input.id && status === 'excluded')
      ? changeOne(spec, input, 'excluded', () => null)
      : changeOne(spec, input, 'withdrawn', (row) => {
          if (row.text === null) throw new Error('文を消した要件は、確定に戻せません。');
          return signed(row, stamp('restore'), { status: 'confirmed' });
        }),
  // 誤って書いた値を消せるよう、取り下げた要件の文だけを消す。照合値は、候補に出さないため残す。
  erase: (spec, input, { stamp }) =>
    changeOne(spec, input, 'withdrawn', (row) => {
      if (row.text === null) throw again();
      return signed(row, stamp('erase'), { text: null });
    }),
};

// 確定、対象外、引き継ぎ、取り下げは人が画面で行う。資料・タスク・索引には触れない。
// 触れると、レビューやテストの結果が古い扱いになる。
export function editRequirements(db, project, input) {
  if (!Object.hasOwn(actions, input?.action)) throw new Error('不明な操作です。');
  const specs = readSpecs(project);
  const spec = specs.find(({ id }) => id === input.specId);
  if (!spec) throw new Error('仕様書が見つかりません。一覧から選び直してください。');
  if (!spec.units) throw new Error('仕様書の本文を読めないため、操作できません。');
  if (input.shown !== shownOf(spec))
    throw new Error('表示した後に、仕様書か要件が変わりました。読み込み直して確かめてください。');
  const at = new Date().toISOString();
  const name = readName(db);
  const rows = actions[input.action](spec, input, {
    numberOf: numbering(project, specs),
    stamp: (action) => ({ action, at, name }),
  });
  const own = new Set(spec.rows);
  project.requirements = [...savedRows(project).filter((row) => !own.has(row)), ...rows];
}
