import { lstatSync, opendirSync, readFileSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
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
  /^(package(-lock)?\.json|tsconfig.*\.json|(?:jest|vitest)\.config\.[cm]?[jt]s|\.nvmrc|\.node-version|\.python-version|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|pyproject\.toml|requirements.*\.txt|pytest\.ini|tox\.ini|setup\.cfg|uv\.lock|poetry\.lock|Pipfile|pom\.xml|build\.gradle(\.kts)?|.*\.(csproj|sln)|go\.mod|composer\.json|phpunit\.xml(.dist)?|Cargo\.toml)$/;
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
function candidates(cwd, entries) {
  const names = [...entries.keys()];
  const get = (n) => entries.get(n) ?? '';
  let pkg = {};
  try {
    pkg = JSON.parse(get('package.json')) ?? {};
  } catch {
    /* 手動指定可能 */
  }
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
      managers = [
        ['pnpm-lock.yaml', 'pnpm'],
        ['yarn.lock', 'yarn'],
        ['package-lock.json', 'npm'],
        ['bun.lock', 'bun'],
        ['bun.lockb', 'bun'],
      ]
        .filter(([file]) => entries.has(file))
        .map(([, name]) => name);
      const declared = safe(pkg.packageManager).split('@')[0];
      if (['npm', 'pnpm', 'yarn', 'bun'].includes(declared)) managers.unshift(declared);
      version = safe(pkg.engines?.node) || safe((get('.nvmrc') || get('.node-version')).trim());
      if (entries.has('package.json')) evidence.unshift('package.json');
      for (const file of names.filter((n) =>
        /^(pnpm-lock.yaml|yarn.lock|package-lock.json|bun.lockb?|\.nvmrc|\.node-version)$/.test(n),
      ))
        evidence.push(file);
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
          origin: key ? '定義 package.json scripts.' + key : '慣例から推定',
          conflict: choices.length > 1,
          evidence: [...new Set(evidence)]
            .sort((a, b) => Number(manifest.test(b)) - Number(manifest.test(a)))
            .slice(0, 8),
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
  const options = [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([cwd, entries]) => candidates(cwd, entries));
  return {
    options: options.slice(0, 100),
    limited: limited || options.length > 100,
    revision: digest(JSON.stringify([basis.sort(), options])),
  };
}
