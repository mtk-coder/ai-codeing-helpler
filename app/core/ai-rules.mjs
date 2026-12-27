// リポジトリ相対の Git パスを使用。末尾 / の指定だけが配下全体に一致する。
function pathKey(value, directory = false) {
  if (typeof value !== 'string') throw new Error('パスは文字列で指定してください。');
  const path = directory ? value.replace(/\/$/, '') : value;
  for (const part of path.split('/')) {
    if (
      !part ||
      part.trim() !== part ||
      part.endsWith('.') ||
      /[\\:*?"<>|~]|\p{Cc}/u.test(part) ||
      /^(?:\.git|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    ) {
      throw new Error('無効な相対パスです。');
    }
  }
  return value.normalize('NFC').toLowerCase();
}

function paths(values) {
  if (!Array.isArray(values)) throw new Error('パス一覧が必要です。');
  return Array.from(values, (value) => pathKey(value, true));
}

export function validatePolicy(policy) {
  const allowed = paths(policy?.allowedPaths);
  const denied = paths(policy.deniedPaths);
  if (!allowed.length) throw new Error('許可パスが必要です。');
  for (const limit of [policy.maxFiles, policy.maxLines]) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new Error('上限は正の安全な整数で指定してください。');
  }
  return { allowed, denied };
}

function matches(path, pattern) {
  return pattern.endsWith('/') ? path.startsWith(pattern) : path === pattern;
}

export function checkChanges(policy, changes) {
  const { denied } = validatePolicy(policy);
  if (!Array.isArray(changes) || !changes.length) throw new Error('変更一覧が必要です。');
  const files = new Set();
  let lines = 0;
  for (const change of changes) {
    const key = pathKey(change?.path);
    // 許可は完全な表記、禁止は大文字小文字や Unicode 正規化の違いも考慮する。
    if (
      denied.some((pattern) => matches(key, pattern)) ||
      !policy.allowedPaths.some((pattern) => matches(change.path, pattern))
    ) {
      throw new Error('許可されない変更です: ' + change.path);
    }
    files.add(change.path);
    for (const count of [change.added, change.removed]) {
      if (!Number.isSafeInteger(count) || count < 0) throw new Error('行数が不正です。');
      lines += count;
    }
    if (files.size > policy.maxFiles || lines > policy.maxLines)
      throw new Error('変更規模が上限を超えています。');
  }
  return { files: files.size, lines };
}
