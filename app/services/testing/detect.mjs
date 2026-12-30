import { lstatSync, opendirSync, readFileSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import { createRequire } from 'node:module';
import { digest } from '../../core/patch.mjs';
import { checkPublic } from '../../integrations/claude.mjs';

const ignored =
  /^(node_modules|vendor|dist|build|target|bin|obj|out|coverage|venv|env|__pycache__|generated|packages-cache|third_party|bower_components)$/i;
const families = [
  [
    'TypeScript',
    /\.(?:[cm]?ts|tsx)$|^(?:jest|vitest)\.config\.[cm]?[jt]s$|^tsconfig.*\.json$/i,
    'npm',
    'npm test',
  ],
  [
    'JavaScript',
    /\.[cm]?jsx?$|^(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/i,
    'npm',
    'npm test',
  ],
  [
    'Python',
    /\.py$|^(pyproject\.toml|requirements.*\.txt|pytest\.ini|tox\.ini|setup\.cfg|uv\.lock|poetry\.lock|Pipfile|\.python-version)$/i,
    'pip',
    'python -m unittest discover',
  ],
  ['Java', /\.java$|^(pom\.xml|build\.gradle(\.kts)?)$/, 'Maven', 'mvn -o test'],
  ['C#', /\.(cs|csproj|sln)$/, 'NuGet', 'dotnet test --no-restore'],
  ['Go', /\.go$|^go\.(mod|sum)$/, 'go', 'go test ./...'],
  [
    'PHP',
    /\.php$|^(composer\.(json|lock)|phpunit\.xml(.dist)?)$/,
    'composer',
    'vendor/bin/phpunit',
  ],
  ['Rust', /\.rs$|^Cargo\.(toml|lock)$/, 'cargo', 'cargo test --offline'],
];
const manifest =
  /^(package(-lock)?\.json|tsconfig.*\.json|(?:jest|vitest)\.config\.[cm]?[jt]s|\.nvmrc|\.node-version|\.python-version|pnpm-(?:lock|workspace)\.yaml|yarn\.lock|bun\.lockb?|pyproject\.toml|requirements.*\.txt|pytest\.ini|tox\.ini|setup\.cfg|uv\.lock|poetry\.lock|Pipfile|pom\.xml|build\.gradle(\.kts)?|.*\.(csproj|sln)|go\.mod|composer\.json|phpunit\.xml(.dist)?|Cargo\.toml)$/;
export function executionDefinition(path) {
  return manifest.test(posix.basename(path));
}
function safe(value) {
  if (typeof value !== 'string' || value.length > 100 || /[\r\n]/.test(value)) return '';
  try {
    checkPublic(value);
    return value;
  } catch {
    return '';
  }
}
// 走査済みのファイルだけを参照する。glob は所属判定にのみ使い、ディスクを探索しない。
function nodeProject(cwd, entries) {
  let pkg = {};
  const groups = [];
  try {
    if (entries.has('package.json')) pkg = JSON.parse(entries.get('package.json')) ?? {};
    if (Object.hasOwn(pkg, 'workspaces'))
      groups.push(['package.json workspaces', pkg.workspaces?.packages ?? pkg.workspaces]);
  } catch {
    groups.push(['package.json', null]);
  }
  if (entries.has('pnpm-workspace.yaml')) {
    let patterns;
    try {
      // 部分導入時は所属不明にする。案件側の依存物は読み込まない。
      const { parse: parseYaml } = createRequire(import.meta.url)('../../../node_modules/yaml');
      patterns = parseYaml(entries.get('pnpm-workspace.yaml'), {
        maxAliasCount: 0,
        logLevel: 'error',
      })?.packages;
    } catch {
      /* 読取不能時は所属不明 */
    }
    groups.push(['pnpm-workspace.yaml', patterns]);
  }
  const declared = safe(pkg.packageManager);
  const manager = /^(npm|pnpm|yarn|bun)(?:@[\w.+-]+)?$/.exec(declared)?.[1];
  const versions = [
    ['package.json engines.node', safe(pkg.engines?.node)],
    ...['.nvmrc', '.node-version'].map((file) => [file, safe(entries.get(file)?.trim())]),
  ].filter(([, value]) => value);
  return {
    cwd,
    entries,
    pkg,
    groups,
    manager,
    declared,
    versions,
  };
}
function member(path, patterns) {
  if (!Array.isArray(patterns) || patterns.length > 128) return undefined;
  let included = false;
  for (const pattern of patterns) {
    if (typeof pattern !== 'string' || pattern.length > 200) return undefined;
    const glob = pattern.replace(/^!/, '').replace(/^\.\//, '').replace(/\/$/, '');
    if (
      !glob ||
      glob.split('/').some((s) => !s || s === '.' || s === '..' || !/^[\p{L}\p{N}_@.*-]+$/u.test(s))
    )
      return undefined;
    if (posix.matchesGlob(path, glob)) {
      if (pattern.startsWith('!')) return false;
      included = true;
    }
  }
  return included;
}
function nodeSettings(local, projects) {
  const evidence = [];
  let parent,
    conflict = false;
  if (local.entries.has('package.json') && local.cwd !== '.') {
    for (let dir = posix.dirname(local.cwd); ; dir = posix.dirname(dir)) {
      const candidate = projects.get(dir);
      if (candidate?.groups.length) {
        const matches = candidate.groups.map(([, patterns]) =>
          member(posix.relative(dir, local.cwd), patterns),
        );
        const source = candidate.groups.map(([file]) => posix.join(dir, file)).join('、');
        if (matches.every(Boolean)) {
          parent = candidate;
          evidence.push('所属 ' + source);
        } else if (matches.some((v) => v !== false)) {
          conflict = true;
          evidence.push('所属不明 ' + source);
        } else evidence.push('対象外 ' + source);
        break;
      }
      if (dir === '.') break;
    }
  }
  const levels = parent ? [local, parent] : [local];
  const versions = [];
  const managers = new Map();
  const label = (p) => (p === local ? '直接' : '所属先');
  for (const p of levels) {
    if (p.manager) {
      const source =
        label(p) + '指定 ' + posix.join(p.cwd, 'package.json') + ' packageManager ' + p.declared;
      evidence.push(source);
      if (!managers.has(p.manager)) managers.set(p.manager, source);
    } else if (Object.hasOwn(p.pkg, 'packageManager')) {
      conflict = true;
      evidence.push(label(p) + '指定を判定できません');
    }
    for (const [file, version] of p.versions) {
      versions.push(version);
      evidence.push(label(p) + ' ' + posix.join(p.cwd, file) + ' ' + version);
    }
  }
  for (const p of levels) {
    for (const [file, name] of [
      ['pnpm-lock.yaml', 'pnpm'],
      ['yarn.lock', 'yarn'],
      ['package-lock.json', 'npm'],
      ['bun.lock', 'bun'],
      ['bun.lockb', 'bun'],
    ]) {
      if (!p.entries.has(file)) continue;
      const source = label(p) + 'ロック ' + posix.join(p.cwd, file);
      evidence.push(source);
      if (!managers.has(name)) managers.set(name, source);
    }
  }
  if (!managers.size) managers.set('npm', '慣例から推定（指定・ロックなし）');
  return {
    managers,
    version: versions[0] ?? '',
    evidence,
    conflict:
      conflict ||
      managers.size > 1 ||
      new Set(versions).size > 1 ||
      new Set(levels.map((p) => p.declared).filter(Boolean)).size > 1,
  };
}
function candidates(cwd, entries, projects) {
  const names = [...entries.keys()];
  const get = (n) => entries.get(n) ?? '';
  const local = projects.get(cwd);
  const { pkg } = local;
  const settings = nodeSettings(local, projects);
  const found = [];
  for (const [language, pattern, fallback, conventional] of families) {
    const evidence = names.filter((n) => pattern.test(n));
    if (!evidence.length) continue;
    let managers = [],
      version = '',
      test = conventional,
      build = '',
      analysis = '';
    const node = language.endsWith('Script');
    if (node) {
      managers = [...settings.managers.keys()];
      version = settings.version;
      if (entries.has('package.json')) evidence.unshift('package.json');
    } else if (language === 'Python') {
      const py = get('pyproject.toml');
      version =
        safe(get('.python-version').trim()) ||
        safe(/^(?:requires-python|python)\s*=\s*["']([^"']+)/m.exec(py)?.[1]);
      if (entries.has('poetry.lock') || py.includes('[tool.poetry')) managers.push('poetry');
      if (entries.has('uv.lock') || py.includes('[tool.uv')) managers.push('uv');
      if (entries.has('Pipfile')) managers.push('pipenv');
      if (
        entries.has('pytest.ini') ||
        /pytest/i.test(py + get('requirements.txt') + get('setup.cfg')) ||
        names.some((n) => /(?:^|\/)test_.*\.py$/.test(n))
      )
        test = 'python -m pytest';
    } else if (language === 'Java') {
      if (names.some((n) => n.startsWith('build.gradle'))) managers.push('Gradle');
      if (entries.has('pom.xml')) managers.push('Maven');
      version = safe(/<(?:java.version|maven.compiler.release)>([^<]+)/.exec(get('pom.xml'))?.[1]);
    } else if (language === 'Go') version = safe(/^go\s+(\S+)/m.exec(get('go.mod'))?.[1]);
    else if (language === 'C#')
      version = safe(
        /<TargetFramework>([^<]+)/.exec(get(names.find((n) => n.endsWith('.csproj'))))?.[1],
      );
    else if (language === 'Rust')
      version = safe(/^rust-version\s*=\s*"([^"]+)/m.exec(get('Cargo.toml'))?.[1]);
    else if (language === 'PHP')
      version = safe(/"php"\s*:\s*"([^"]+)/.exec(get('composer.json'))?.[1]);
    const choices = [...new Set(managers.length ? managers : [fallback])];
    for (const manager of choices) {
      const scripts = node && pkg.scripts;
      const keys =
        scripts && typeof scripts === 'object'
          ? Object.keys(scripts)
              .filter(
                (k) =>
                  safe(k) &&
                  /^test(?::[\w-]+)*$/.test(k) &&
                  typeof scripts[k] === 'string' &&
                  scripts[k].trim(),
              )
              .slice(0, 8)
          : [];
      if (node) {
        if (typeof scripts?.build === 'string') build = manager + ' run build';
        if (typeof scripts?.lint === 'string') analysis = manager + ' run lint';
        const framework = names.find((n) => /^(?:jest|vitest)\.config\./.test(n));
        if (framework) evidence.unshift(framework);
        test = framework
          ? framework.startsWith('vitest')
            ? 'vitest run'
            : 'jest'
          : manager + ' test';
      }
      if (manager === 'Gradle') test = 'gradle --offline test';
      for (const key of keys.length ? keys : ['']) {
        found.push({
          cwd,
          language,
          version,
          manager,
          build,
          analysis,
          test: key ? manager + ' run ' + key : test,
          origin:
            (key ? '定義 ' + posix.join(cwd, 'package.json') + ' scripts.' + key : '慣例から推定') +
            (node ? ' / 管理方式 ' + settings.managers.get(manager) : ''),
          conflict: node ? settings.conflict : choices.length > 1,
          evidence: [
            ...(node ? settings.evidence : []),
            ...[...new Set(evidence)]
              .sort((a, b) => Number(manifest.test(b)) - Number(manifest.test(a)))
              .slice(0, 8),
          ],
        });
      }
    }
  }
  return found;
}

// 読み取りだけで完結。マニフェストに記載されたパス・スクリプトは辿らない。
export function detect(root) {
  const groups = new Map(),
    sources = [],
    basis = [];
  let count = 0,
    limited = false,
    bytes = 0;
  function walk(dir, depth) {
    const path = dir === '.' ? root : join(root, dir);
    if (depth > 10 || realpathSync.native(path) !== path) {
      limited = true;
      return;
    }
    const handle = opendirSync(path);
    try {
      for (let entry; (entry = handle.readSync());) {
        if (++count > 8000) {
          limited = true;
          break;
        }
        const name = entry.name;
        if (
          !safe(name) ||
          (name.startsWith('.') && !manifest.test(name)) ||
          ignored.test(name) ||
          entry.isSymbolicLink()
        )
          continue;
        const relative = posix.join(dir, name);
        if (entry.isDirectory()) {
          walk(relative, depth + 1);
          continue;
        }
        if (!entry.isFile() || /(?:\.min\.js|\.generated\.\w+|\.g\.cs|\.pb\.go)$/i.test(name))
          continue;
        if (!manifest.test(name)) {
          if (families.some(([, p]) => p.test(name))) sources.push([dir, name]);
          continue;
        }
        const file = join(root, relative),
          stat = lstatSync(file);
        if (!stat.isFile() || stat.nlink !== 1 || realpathSync.native(file) !== file) continue;
        let data = '';
        if (stat.size <= 131072 && (bytes += stat.size) <= 2097152)
          data = readFileSync(file, 'utf8');
        else limited = true;
        basis.push([relative, digest(data), stat.size, stat.mtimeMs]);
        if (!groups.has(dir)) groups.set(dir, new Map());
        groups.get(dir).set(name, data);
      }
    } finally {
      handle.close();
    }
  }
  try {
    walk('.', 0);
  } catch {
    limited = true;
  }
  for (const [dir, name] of sources) {
    let cwd = dir;
    while (cwd !== '.' && !groups.has(cwd)) cwd = posix.dirname(cwd);
    if (!groups.has(cwd)) groups.set(cwd, new Map());
    groups.get(cwd).set(posix.relative(cwd, posix.join(dir, name)), '');
  }
  const projects = new Map([...groups].map(([cwd, entries]) => [cwd, nodeProject(cwd, entries)]));
  const options = [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([cwd, entries]) => candidates(cwd, entries, projects));
  return {
    options: options.slice(0, 100),
    limited: limited || options.length > 100,
    revision: digest(JSON.stringify([basis.sort(), options])),
  };
}
