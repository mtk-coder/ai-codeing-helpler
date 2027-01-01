import { randomUUID } from 'node:crypto';

export const contentLimit = 50000;
const titleLimit = 200;
const countLimit = 200;

export const umlTool = {
  name: 'generate_uml',
  description: 'UMLの図案を作成',
  requirement: 'UMLのみ',
  detail:
    '設計のUML画面で選んだ種類の図案を、選択した仕様書・設計資料と入力中の内容からMermaidで作成します。例　仕様の操作からユースケース図を1件作成。送信内容を確認して承認したときだけ、接続済みのAIに渡します。仕様書は search_spec、設計資料は search_design がオンのときだけ材料にします。結果は自動保存せず、ファイル変更・テスト実行なし。オフ時はUMLの自動生成だけを停止し、手動の登録と実装依頼には影響しません。',
};

const substitute = 'Mermaid に専用の記法がないため、';
// 種類の順序とキーは画面のタブ（front/layouts/routes.js）と揃える。
export const kinds = [
  {
    key: 'usecase',
    name: 'ユースケース図',
    notation: 'usecase',
    types: ['usecase'],
    note: '',
    template: `usecase
direction LR
actor User("利用者")
systemBoundary sys["対象システム"]
  Order("注文する")
  Pay("支払う")
end
User --> Order
Order ..> : include Pay`,
  },
  {
    key: 'class',
    name: 'クラス図',
    notation: 'classDiagram',
    types: ['classDiagram'],
    note: '',
    template: `classDiagram
  direction LR
  class Member["会員"] {
    +String name
    +order() Order
  }
  class Order["注文"] {
    +int total
    +cancel() void
  }
  Member "1" --> "0..*" Order : 注文する`,
  },
  {
    key: 'object',
    name: 'オブジェクト図',
    notation: 'classDiagram',
    types: ['classDiagram'],
    note:
      substitute +
      'クラス図の記法で代用します。名前を「インスタンス名 : クラス名」と書き、<u> で下線を付けます。正式な UML 記法ではありません。',
    template: `classDiagram
  direction LR
  class member1["<u>member1 : 会員</u>"] {
    name = "会員A"
  }
  class order1["<u>order1 : 注文</u>"] {
    total = 1200
  }
  member1 -- order1 : 注文した`,
  },
  {
    key: 'sequence',
    name: 'シーケンス図',
    notation: 'sequenceDiagram',
    types: ['sequence'],
    note: '',
    template: `sequenceDiagram
  actor User as 利用者
  participant View as 画面
  participant Server as サーバー
  User->>View: 保存を押す
  View->>Server: 入力内容を送る
  alt 入力が正しい
    Server-->>View: 保存結果
  else 入力に誤りがある
    Server-->>View: エラー内容
  end`,
  },
  {
    key: 'activity',
    name: 'アクティビティ図',
    notation: 'flowchart',
    types: ['flowchart-v2', 'flowchart'],
    note:
      substitute +
      'フローチャートの記法で代用します。塗りつぶした丸の開始と二重丸の終了、ひし形の分岐で表します。正式な UML 記法ではありません。',
    template: `flowchart TD
  start@{ shape: f-circ }
  start --> Input(内容を入力する)
  Input --> Check{入力は正しいか}
  Check -->|はい| Save(保存する)
  Check -->|いいえ| Message(誤りを表示する)
  Message --> Input
  Save --> finish
  finish@{ shape: fr-circ }`,
  },
  {
    key: 'state',
    name: 'ステートマシン図',
    notation: 'stateDiagram-v2',
    types: ['stateDiagram', 'state'],
    note: '',
    template: `stateDiagram-v2
  state "下書き" as Draft
  state "承認待ち" as Waiting
  state "公開中" as Published
  [*] --> Draft
  Draft --> Waiting : 申請する
  Waiting --> Draft : 差し戻す
  Waiting --> Published : 承認する
  Published --> [*]`,
  },
  {
    key: 'component',
    name: 'コンポーネント図',
    notation: 'flowchart',
    types: ['flowchart-v2', 'flowchart'],
    note:
      substitute +
      'フローチャートの記法で代用します。部品を四角、まとまりを枠、提供するインターフェースを丸、依存を点線の矢印で表します。正式な UML 記法ではありません。',
    template: `flowchart LR
  subgraph app["アプリケーション"]
    View["«component»<br/>画面"]
    Service["«component»<br/>注文処理"]
    Api(("注文 API"))
  end
  Store["«component»<br/>保存処理"]
  Service --- Api
  View -.->|利用| Api
  Service -.->|利用| Store`,
  },
  {
    key: 'deployment',
    name: '配置図',
    notation: 'flowchart',
    types: ['flowchart-v2', 'flowchart'],
    note:
      substitute +
      'フローチャートの記法で代用します。機器や実行環境を枠、配置するものを四角、通信経路を線で表します。正式な UML 記法ではありません。',
    template: `flowchart LR
  subgraph client["«device» 利用者の端末"]
    Browser["«artifact»<br/>ブラウザ"]
  end
  subgraph server["«device» サーバー"]
    App["«artifact»<br/>アプリケーション"]
    Db[("データベース")]
  end
  Browser ---|HTTPS| App
  App --- Db`,
  },
];
export const kindOf = (key) => kinds.find((kind) => kind.key === key);

function text(value, limit, name) {
  if (typeof value !== 'string' || !value.isWellFormed() || value.length > limit)
    throw new Error(name + 'は' + limit + '文字以内の文字列で指定してください。');
  return value;
}

// 図は任意の登録物。仕様との関連や工程の判定に使う documents・records には加えない。
export function editDiagram(project, input) {
  const diagrams = project.umlDiagrams ?? [];
  const { action, id, revision } = input;
  const old = diagrams.find((row) => row.id === id);
  if (action !== 'create') {
    if (!['update', 'delete'].includes(action)) throw new Error('不明な図の操作です。');
    if (!old) throw new Error('この図は別の画面で削除されたか、見つかりません。');
    if (old.revision !== revision)
      throw new Error('この図は別の画面で更新されました。保存済みの内容を確認してください。');
  } else if (id !== undefined) throw new Error('ID は自動発行します。');
  if (action === 'delete') {
    project.umlDiagrams = diagrams.filter((row) => row !== old);
    return { id };
  }
  const { kind, title = '', content = '' } = { ...old, ...input };
  if (!kindOf(kind) || (old && old.kind !== kind)) throw new Error('図の種類が不正です。');
  if (!old && diagrams.length >= countLimit)
    throw new Error('登録できる図は案件ごとに' + countLimit + '件までです。');
  const row = {
    id: old?.id ?? 'UML-' + randomUUID(),
    kind,
    title: text(title, titleLimit, 'タイトル').trim(),
    content: text(content, contentLimit, '図の本文'),
    revision: randomUUID(),
  };
  project.umlDiagrams = old ? diagrams.map((d) => (d === old ? row : d)) : [...diagrams, row];
  return row;
}
