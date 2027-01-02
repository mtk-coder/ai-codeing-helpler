import { inspectSecrets } from '../../core/secret-text.mjs';
import { textVersion } from '../../core/version.mjs';

// 画面、控えに同梱する説明、docs/database/README.md で同じ文を使う。
export const restoreSteps = [
  'このアプリをすべて終了する。起動した画面（ターミナル）ごとに Ctrl+C を押し、AI ツールから使っている場合はその接続も止める。',
  'ホームフォルダ（Windows では C:\\Users\\ユーザー名）にある「.coding-change-review」の名前を「.coding-change-review-戻す前」に変える。消さない。フォルダがなければ次へ進む。',
  'ホームフォルダに「.coding-change-review」という空のフォルダを作り、控えの中の projects.sqlite だけをコピーして入れる。控えは移動せずに残す。',
  'アプリを起動し、案件の一覧、資料、添付を確かめる。保存先は手順3のフォルダになる。別の場所へ変えていた場合は、確かめた後に変更し直す。',
  '案件が0件のときや起動できないときは、アプリを終了し、手順3で作ったフォルダを別の名前に変えて、手順3からやり直す。控えのフォルダごとではなく、projects.sqlite だけを直接入れる。',
  '別の PC に戻したときや、作業フォルダの場所が変わったときは、「案件管理」で案件ごとにフォルダを指定し直す。',
  '戻すのをやめるときは、アプリを終了し、手順3で作ったフォルダを別の名前に変え、手順2で変えた名前を元に戻す。',
];
export const restoreGuide = [
  '案件の控え（Waterfall Dev Assistant）',
  '',
  'projects.sqlite に全案件の内容と添付が入っています。暗号化していません。他の人に渡さないでください。',
  'ソースコード、Git の履歴、各 Git 管理領域にある CLI の計画・パッチとレビュー履歴は入っていません。',
  '',
  '戻す手順',
  ...restoreSteps.map((step, i) => i + 1 + '. ' + step),
  '',
  '控えを作った後の変更は、控えには入っていません。',
  '',
].join('\r\n');

// 鍵だと形から分かるもの。案件の記録に多いハッシュ値は含めない。
const keyShape =
  /-----BEGIN [A-Z ]*PRIVATE KEY|(?<![a-z])sk-[\w-]{8}|[prs]k_(?:live|test)_\w{8}|glpat-[\w-]{8}|gh[pousr]_\w{8}|github_pat_\w{8}|A(?:KIA|SIA)[A-Z0-9]{16}|AIza[\w-]{30}|xox[baprs]-\w|eyJ[\w-]{10,}\.[\w-]{5,}|:\/\/[^/\s:@]+:[^/\s@]+@/iu;
const areas = {
  records: '検索用の一覧（資料の写し）',
  documents: '仕様書・設計書など',
  nonfunctional: '非機能要件',
  designChecks: '仕様書との確認',
  specRevisions: '仕様書・設計書など',
  draftUndos: '仕様書・設計書など',
  umlDiagrams: 'UML の図',
  plans: '実装計画',
  tasks: 'タスク',
  aiRules: '規約と AI への依頼',
  aiResults: 'AI の結果と変更案',
  registrations: 'AI の結果と変更案',
  conflictFixes: '矛盾の修正',
  checklists: '観点表',
  inspections: '観点表',
  testCases: 'テスト',
  security: 'セキュリティ検査',
  signoffs: '日時と名前の記録',
  defaults: '初期設定',
  toolSettings: 'Tool設定',
  requirements: '要件',
  requirementLinks: '要件の対応',
  baselines: '基準の版',
  requiredMaterials: '必要な資料',
  phaseDecisions: '工程の判定',
  changeRequests: '変更要求',
  decisions: '決定事項',
  outline: '目的・範囲',
};
const limit = 3000;
const shown = 20;

function* strings(value) {
  if (typeof value === 'string') yield value;
  else if (value && typeof value === 'object')
    for (const item of Object.values(value)) yield* strings(item);
}

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const idForm = new RegExp('^[A-Z][A-Z0-9]*(?:-[A-Z]+)*-' + uuid + '$');
const idInText = new RegExp('(?<![\\w-])[A-Z][A-Z0-9]*(?:-[A-Z]+)*-' + uuid + '(?![\\w-])', 'g');
// アプリが発行した ID だけを集める。ID を入れる欄にあり、発行した形のものに限る。
function issuedIds(value, field, ids = new Set()) {
  if (typeof value === 'string') {
    if (/ids?$/i.test(field) && idForm.test(value)) ids.add(value);
  } else if (value && typeof value === 'object')
    for (const [key, item] of Object.entries(value))
      issuedIds(item, Array.isArray(value) ? field : key, ids);
  return ids;
}

const pieceSize = 16 * 1024;
// 長い本文を、時間を区切れる大きさに分ける。切る位置は改行か空白を優先する。
// 分け目にある値を見落とさないよう、前の終わりと少し重ねる。
function* pieces(text) {
  for (let start = 0; ;) {
    const end = start + pieceSize;
    if (end >= text.length) return yield text.slice(start);
    const back = (from) => {
      const near = text.slice(from - 1024, from);
      const at = near.lastIndexOf('\n') + 1 || near.search(/\s\S*$/u) + 1;
      return at ? from - 1024 + at : from;
    };
    const cut = back(end);
    yield text.slice(start, cut);
    start = back(cut - 1024);
  }
}

// 接続用のキーやログイン情報は登録簿に保存しない。利用者が本文や添付に書いた値だけを調べる。
// 値は返さず、案件と記録の種類ごとの件数だけを返す。長い記録で画面を止めないよう時間で区切る。
// versions は資料の過去の版。時間内に読める分だけを順に受け取る。
export function findSecrets(
  db,
  attachments,
  { versions = [], clock = () => performance.now() } = {},
) {
  const until = clock() + limit;
  const rows = new Map();
  const ids = issuedIds(db, '');
  let unread = 0;
  let complete = true;
  function examine(project, area, raw, split = (text) => [text]) {
    if (clock() > until) return (complete = false);
    // TASK-… は sk- で始まる鍵の候補と形が重なる。前後の値は残して ID だけを除く。
    const text = raw.replace(idInText, (id) => (ids.has(id) ? ' ' : id));
    let result;
    for (const part of split(text)) {
      if (result && clock() > until) {
        complete = false;
        break;
      }
      const found = keyShape.test(part) ? { stop: true } : inspectSecrets(part);
      result = found.stop ? 'likely' : found.cautions.length ? 'possible' : (result ?? 'none');
      if (found.stop) break;
    }
    if (result === 'none') return complete;
    const key = JSON.stringify([project, area]);
    if (!rows.has(key)) rows.set(key, { project, area, likely: 0, possible: 0 });
    rows.get(key)[result]++;
    return complete;
  }
  // 今の本文と同じ版と、同じ名前の繰り返しは、ほかの種類で数えているため除く。
  function current(project) {
    // 壊れた欄でも検査を止めない。
    const rows = [project.documents, project.umlDiagrams]
      .flatMap((list) => (Array.isArray(list) ? list : []))
      .filter((row) => row && typeof row === 'object');
    return {
      name: project.name,
      texts: new Set([null, '', ...rows.map((row) => row.title)]),
      digests: new Map(
        rows
          .filter((row) => typeof row.content === 'string')
          .map((row) => [row.id, textVersion(row.content)]),
      ),
    };
  }
  function past() {
    const projects = new Map(db.projects.map((p) => [p.id, current(p)]));
    for (const { project, item, title, name, digest, body } of versions) {
      const known = projects.get(project);
      if (!known) continue;
      for (const text of [title, name]) {
        if (known.texts.has(text)) continue;
        known.texts.add(text);
        if (!examine(known.name, '資料の過去の版', text)) return;
      }
      if (body === null || known.digests.get(item) === digest) continue;
      if (!examine(known.name, '資料の過去の版', body, pieces)) return;
    }
  }
  function all() {
    for (const project of db.projects)
      for (const [key, value] of Object.entries(project))
        for (const text of strings(value))
          if (!examine(project.name, areas[key] ?? 'その他の記録', text)) return;
    for (const item of attachments) {
      if (!/\.md$/i.test(item.name)) unread++;
      else if (!examine(item.project, '添付', item.read().toString('utf8'))) return;
    }
    past();
  }
  all();
  const sorted = [...rows.values()].sort((a, b) => b.likely - a.likely);
  return {
    rows: sorted.slice(0, shown),
    more: Math.max(0, sorted.length - shown),
    unread,
    complete,
  };
}
