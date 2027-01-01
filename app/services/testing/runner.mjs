import { trackedFiles } from '../../core/ai-results.mjs';
import { digest } from '../../core/patch.mjs';
import { checkPublic, checkText } from '../../integrations/claude.mjs';
import { runCandidateTests } from './candidate.mjs';
import { detect, executionDefinition } from './detect.mjs';
import { docker } from './docker.mjs';

function valid(ok) {
  if (!ok) throw new Error('Docker の設定・イメージ ID・引数配列・相対パスを確認してください。');
}
function relative(path) {
  valid(
    typeof path === 'string' &&
      path.length <= 200 &&
      path
        .split('/')
        .every(
          (p) =>
            /^[\p{L}\p{N}_@][\p{L}\p{N}_@. +()-]*$/u.test(p) &&
            !/[ .]$/.test(p) &&
            !/^(?:node_modules|vendor|dist|build|target|id_rsa|.*\.(?:pem|key|pfx|p12|env|sqlite|db))$/i.test(
              p,
            ),
        ),
  );
  checkPublic(path);
}
export function validateRunner(r) {
  const keys =
    'runtime language version manager cwd image files build analysis test timeout approved detection'.split(
      ' ',
    );
  valid(r && Object.keys(r).length === keys.length && keys.every((k) => Object.hasOwn(r, k)));
  valid(
    r.runtime === 'docker' &&
      typeof r.approved === 'boolean' &&
      typeof r.image === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(r.image) &&
      typeof r.detection === 'string' &&
      /^[a-f0-9]{64}$/.test(r.detection) &&
      Number.isInteger(r.timeout) &&
      r.timeout >= 1 &&
      r.timeout <= 120,
  );
  for (const value of [r.language, r.version, r.manager]) {
    valid(typeof value === 'string' && value.length <= 100 && !/[\r\n]/.test(value));
    checkPublic(value);
  }
  valid(r.language.trim());
  if (r.cwd !== '.') relative(r.cwd);
  valid(
    Array.isArray(r.files) && r.files.length <= 100 && new Set(r.files).size === r.files.length,
  );
  for (const file of r.files) relative(file);
  for (const args of [r.build, r.analysis, r.test]) {
    valid(Array.isArray(args) && args.length <= 32);
    for (const item of args) {
      valid(typeof item === 'string' && item.length <= 256 && !/[\r\n]/.test(item));
      checkPublic(item);
    }
    if (args.length) valid(/^[\w./][\w./+-]*$/.test(args[0]));
  }
  valid(r.test.length && JSON.stringify(r).length <= 12000);
}

function inputs(project, config, targets) {
  valid(detect(project.directory).revision === config.detection);
  const paths = config.files.filter((path) => !targets.includes(path));
  const sources = paths.length ? trackedFiles(project, paths) : [];
  return new Map(sources.map(({ path, text }) => [path, text]));
}
function prepare(project, targets, adapter) {
  const config = project.toolSettings.runner;
  validateRunner(config);
  valid(config.approved && !project.toolSettings.disabled.includes('run_tests'));
  const extra = inputs(project, config, targets);
  const { environment, details } = adapter.inspect(config.image);
  if (!environment) return { details };
  return { extra, basis: digest(JSON.stringify([1, environment, [...extra]])) };
}
export function runnerCurrent(project, targets, basis, adapter = docker) {
  try {
    return Boolean(basis) && prepare(project, targets, adapter).basis === basis;
  } catch {
    return false;
  }
}

// 両経路とも run_tests の公開結果を返す。実行基盤の版は内部報告だけに保存。
export function runChecks(project, tests, files, adapter = docker) {
  const config = project.toolSettings?.runner;
  if (!config) return { result: runCandidateTests(tests, files) };
  const result = {
    name: 'run_tests',
    status: 'skipped',
    details: ['未実施　候補または実行許可がありません。'],
  };
  if (!files?.size || !config.approved || project.toolSettings.disabled.includes('run_tests'))
    return { result };
  try {
    // 案件スクリプトを差し替える候補に、元の実行定義への許可を引き継がない。
    const definitions = [...files.keys()].filter(executionDefinition);
    if (definitions.length) {
      const original = trackedFiles(project, definitions);
      if (
        original.some(
          ({ path, text }) =>
            files.get(path).replaceAll('\r\n', '\n') !== text.replaceAll('\r\n', '\n'),
        )
      ) {
        result.details = [
          '未実施　実行設定を含むファイルの変更は分離し、再検出・再許可してください。',
        ];
        return { result };
      }
    }
    const { extra, basis, details } = prepare(project, [...files.keys()], adapter);
    if (!basis) return { result: { ...result, details } };
    const all = new Map([...extra, ...files]);
    let total = 0;
    for (const [path, text] of all) {
      relative(path);
      checkText(text);
      valid((total += Buffer.byteLength(text)) <= 4 * 1024 * 1024);
    }
    const outcome = adapter.execute(config, all);
    const proof =
      'Docker ' +
      config.image.slice(7, 19) +
      ' · ' +
      config.language +
      ' ' +
      config.version +
      ' · ' +
      config.cwd +
      ' · ' +
      all.size +
      ' ファイル · ' +
      digest(JSON.stringify([...all])).slice(0, 16);
    return {
      basis,
      result: { ...result, status: outcome.status, details: [proof, ...outcome.details] },
    };
  } catch {
    result.details = [
      '未実施　検出内容・実行定義・追跡ファイル・秘密情報・サイズまたは Docker 環境を確認してください。',
    ];
    return { result };
  }
}
