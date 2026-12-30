import { git } from '../../integrations/git.mjs';

// 古い Git で --no-lazy-fetch を使えない場合も通常の取得にはフォールバックしない。
function local(root, args, input) {
  return git(
    root,
    [
      '--no-lazy-fetch',
      '--no-optional-locks',
      '--no-replace-objects',
      '-c',
      'protocol.allow=never',
      ...args,
    ],
    input,
  );
}

export function tips(root) {
  try {
    const rows = local(root, [
      'for-each-ref',
      '--sort=refname',
      '--format=%(refname)%00%(objectname)%00%(symref)',
      'refs/heads/',
      'refs/remotes/',
    ]);
    const branches = [];
    for (const line of rows.split('\n').filter(Boolean)) {
      const [ref, sha, symbolic] = line.split('\0');
      if (symbolic) continue;
      if (ref.includes('\ufffd')) throw new Error('invalid ref');
      branches.push({ ref, sha });
    }
    let current = null;
    try {
      current = local(root, ['symbolic-ref', '-q', 'HEAD']).trimEnd();
    } catch (error) {
      if (error.cause?.status !== 1) throw error;
    }
    const head = current
      ? (branches.find((b) => b.ref === current)?.sha ?? null)
      : local(root, ['rev-parse', '--verify', 'HEAD']).trim();
    return { branches, current, head };
  } catch (cause) {
    throw new Error(
      'Git の枝を読み取れません。Git の --no-lazy-fetch 対応と作業ツリーを確認してください。',
      {
        cause,
      },
    );
  }
}

export function history(root, { branches, head }) {
  const ids = new Set(branches.map((b) => b.sha));
  if (head) ids.add(head);
  const limit = 200;
  if (!ids.size) return { commits: [], limit };
  try {
    const shallow = local(root, ['rev-parse', '--is-shallow-repository']).trim() === 'true';
    const lines = local(
      root,
      [
        'log',
        '--no-show-signature',
        '--no-notes',
        '--no-patch',
        '--topo-order',
        '--format=%H%x00%P%x00%s',
        '--max-count=' + (limit + 1),
        '--stdin',
      ],
      [...ids].join('\n') + '\n',
    )
      .trimEnd()
      .split('\n');
    const commits = lines.slice(0, limit).map((line) => {
      const [sha, parents, subject] = line.split('\0');
      return { sha, parents: parents.split(' ').filter(Boolean), subject: subject.slice(0, 180) };
    });
    return { commits, limit, shallow, truncated: lines.length > limit };
  } catch {
    return { commits: [], limit, unavailable: true };
  }
}
