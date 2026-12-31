#!/usr/bin/env node
/*
 * Waterfall Dev Assistant の処理フロー
 *
 * このファイルは Node.js で動く。実行の入口は末尾の try ブロック。
 * node app/review.mjs <コマンド> <対象フォルダ> ... の引数を読み、
 * context() で対象の Git リポジトリを特定してから switch で処理を選ぶ。
 * 1 回の起動で実行するコマンドは 1 つ。以下の 2 通りの使い方がある。
 *
 * 【すでにある変更を確認する】
 *   summary → Git の状態と計画を Markdown にまとめてターミナルに出力する。
 *   serve   → ローカルサーバーを起動し、表示された URL でブラウザから確認する。
 *             どちらも計画がなくても使える。既存の差分は承認の対象にならない。
 *
 * 【これから行う変更を 1 工程ずつ承認する】
 *   1. start   → 用意した計画 JSON を読み、工程一覧と現在の Git 状態を保存する。
 *   2. propose → 次の工程の差分ファイル（パッチ）を検査し、承認待ちにする。
 *                この時点では対象のソースコードは変わらない。
 *   3. serve   → ブラウザで差分を確認する。起動済みなら画面を更新する。
 *   4. 画面で承認 → ui.js が POST /api/apply を送る。
 *                apply() が差分と Git 状態を再確認し、その工程だけを適用する。
 *                変更はステージ済みになる。コミットや push は行わない。
 *                次の工程に進む前に、適用済みの変更を自分でコミットしてもよい。
 *   5. 次の工程があれば、別のターミナルで 2 に戻る。サーバーは起動したままでよい。
 *   6. archive → 計画を履歴に移す。適用済みの変更はそのまま残る。
 *
 * 各工程の状態は waiting（未提案）→ proposed（承認待ち）→ applied（適用済み）。
 * 各コマンドとサーバーは Git 管理ディレクトリ内の state.json を共有する。
 */
import { context } from './integrations/git.mjs';
import { repositorySummary } from './services/review/summary.mjs';
import { openRegistry } from './storage/projects.mjs';
function serve(repo,port){
  const c=openRegistry(repo);
  console.error('Waterfall Dev Assistant — データ保存先 '+c.sqlite);
  server(c,port);
}
import { start } from './services/review/start.mjs';
import { propose } from './services/review/propose.mjs';
import { archive } from './services/review/archive.mjs';
import { server } from './server/web.mjs';

// 実行の入口。serve 以外は指定された処理の結果を出力して終了する。
try {
  const [command, repo, ...args]=process.argv.slice(2);
  if(command==='serve' && repo===undefined){
    serve(null,0);
  }else if(!repo||!['start','propose','summary','serve','archive'].includes(command)){
    console.log('Waterfall Dev Assistant — ウォーターフォール開発支援\nUsage: node app/review.mjs <start|propose|summary|serve|archive> <repo> [plan.json | step-id patch.diff | port | --unfinished]');
    if(command&&command!=='--help')process.exitCode=1;
  }else{
    const c=context(repo);
    switch(command){
      case 'start':console.log('計画: '+start(c,args[0]));break;
      case 'propose':console.log('レビュー待ち SHA-256: '+propose(c,args[0],args[1]));break;
      case 'summary':console.log(repositorySummary(c));break;
      case 'serve':serve(c,args[0]===undefined?0:Number(args[0]));break;
      case 'archive':console.log('履歴: '+archive(c,args[0]==='--unfinished'));break;
    }
  }
}catch(e){console.error(e.message);process.exitCode=1;}
