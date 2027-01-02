import { randomUUID } from 'node:crypto';

export const textLimit = 1000;

// 分類名は IPA の非機能要求グレードに合わせる。記入例は画面に示すだけで、値として保存しない。
export const categories = [
  {
    key: 'availability',
    name: '可用性',
    description:
      '使えなくなると困る度合いを決めます。使える時間帯、止まったときに何時間で戻すか、いつの時点のデータまで戻せればよいか、災害のときにどうするかなどです。',
    targetExample:
      '平日8時から20時まで使える。止まったら4時間以内に再開し、前日の夜の時点までデータを戻せる。',
    reasonExample: '試作で、止まっても業務に影響しないため。',
  },
  {
    key: 'performance',
    name: '性能・拡張性',
    description:
      '速さと、量が増えたときの備えを決めます。画面が表示されるまでの時間、同時に使う人数、データの件数と増え方などです。',
    targetExample: '50人が同時に使っても、検索結果を3秒以内に表示する。データは3年で10万件を見込む。',
    reasonExample: '1人が手元で使い、扱うデータも数十件のため。',
  },
  {
    key: 'operation',
    name: '運用・保守性',
    description:
      '動かし始めた後の世話を決めます。異常の見つけ方、バックアップの間隔、更新作業の時間帯、問い合わせを受ける人などです。',
    targetExample: '毎日1回バックアップを取り、7日分を残す。更新作業は月1回、土曜の夜に行う。',
    reasonExample: '1回だけ使って終わる道具で、動かし続けないため。',
  },
  {
    key: 'migration',
    name: '移行性',
    description:
      '今の仕組みからの切り替え方を決めます。移すデータの範囲、切り替えの時期、止めてよい時間、うまくいかないときの戻し方などです。',
    targetExample: '過去5年分の顧客データを移す。切り替えは連休中に行い、止める時間は8時間以内とする。',
    reasonExample: '新しく作る仕組みで、移すデータがないため。',
  },
  {
    key: 'security',
    name: 'セキュリティ',
    description:
      '情報の守り方を決めます。誰が何を見たり変えたりできるか、外からの不正な利用をどう防ぐか、特に守る情報、操作の記録を残す期間などです。',
    targetExample: '顧客の連絡先は管理者だけが見られる。誰がいつ変更したかの記録を1年間残す。',
    reasonExample: '公開済みの情報だけを表示し、入力も保存もしないため。',
  },
  {
    key: 'environment',
    name: 'システム環境・エコロジー',
    description:
      '動かす場所と環境への配慮を決めます。対応する端末やブラウザー、機器を置く場所の条件、守る法令や規格、消費電力などです。',
    targetExample: '社内のパソコンと Chrome の最新版で使える。サーバーは既存の機器を使い、増やさない。',
    reasonExample: '動かす環境が別の資料で決まっており、この案件では変えないため。',
  },
];

const decisions = ['', 'needed', 'unneeded', 'undecided'];
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value) => (typeof value === 'string' ? value : '');

function stateOf({ decision, target, reason }) {
  if (decision === 'needed') return target.trim() ? '入力済み' : '目標値が空';
  if (decision === 'unneeded') return reason.trim() ? '入力済み' : '理由が空';
  return decision === 'undecided' ? '未定' : '未入力';
}

// 欄がない以前の案件と、読めない値は未入力として扱う。
export function readNonfunctional(project) {
  const saved = isObject(project.nonfunctional) ? project.nonfunctional : {};
  const items = isObject(saved.items) ? saved.items : {};
  return {
    revision: typeof saved.revision === 'string' ? saved.revision : null,
    items: categories.map((category) => {
      const row = isObject(items[category.key]) ? items[category.key] : {};
      const value = {
        decision: decisions.includes(row.decision) ? row.decision : '',
        target: text(row.target),
        reason: text(row.reason),
      };
      return { ...category, ...value, state: stateOf(value) };
    }),
  };
}

// 資料や変更案の記録には触れない。触れると、レビューやテストの結果が古い扱いになる。
export function editNonfunctional(project, input) {
  const { revision, items } = readNonfunctional(project);
  if (input?.revision !== revision)
    throw new Error(
      '別の画面で非機能要件が更新されました。入力を控えて再読み込みし、内容を確認してください。',
    );
  const entries = isObject(input.items) ? Object.entries(input.items) : [];
  if (!entries.length) throw new Error('非機能要件の入力を確認してください。');
  const next = new Map(
    items.map(({ key, decision, target, reason }) => [key, { decision, target, reason }]),
  );
  for (const [key, row] of entries) {
    const old = next.get(key);
    if (!old || !isObject(row) || !decisions.includes(row.decision))
      throw new Error('非機能要件の入力を確認してください。');
    const value = {
      decision: row.decision,
      target: row.target ?? old.target,
      reason: row.reason ?? old.reason,
    };
    // 判断によっては欄が隠れているため、どの分類のどの欄かを示す。
    const { name } = categories.find((category) => category.key === key);
    for (const [label, entry] of [
      ['目標値', value.target],
      ['不要の理由', value.reason],
    ])
      if (typeof entry !== 'string' || !entry.isWellFormed() || entry.length > textLimit)
        throw new Error(
          '「' + name + '」の' + label + 'は' + textLimit + '文字以内で入力してください。',
        );
    next.set(key, value);
  }
  project.nonfunctional = { revision: randomUUID(), items: Object.fromEntries(next) };
  return readNonfunctional(project);
}

const evidence = {
  未定: ['不足', '未定'],
  目標値が空: ['不足', '必要だが目標値が空'],
  理由が空: ['不足', '不要の理由が空'],
  未入力: ['未確認', '未入力'],
};

// 目標値と理由の本文は含めない。入力を始めていない案件には、分類ごとの不足を並べない。
export function nonfunctionalEvidence(project) {
  const { items } = readNonfunctional(project);
  if (items.every((row) => row.state === '未入力'))
    return [{ state: '未確認', reason: '非機能要件は未入力' }];
  return items.map(({ name, decision, state }) => {
    const [result, detail] = evidence[state] ?? [
      '確認済み',
      decision === 'needed' ? '必要・目標値あり' : '不要・理由あり',
    ];
    return { state: result, reason: '非機能要件「' + name + '」：' + detail };
  });
}
