import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

// 開発依存を入れずに使う従来の npm start / demo も維持する。
const tools = [
  'esbuild',
  '@tailwindcss/cli',
  'tailwindcss',
  'react',
  'react-dom',
  'lucide-react',
  '@mermaid-js/mermaid-base',
];
if (
  tools.every((name) =>
    existsSync(new URL('../node_modules/' + name + '/package.json', import.meta.url)),
  )
) {
  execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], { stdio: 'inherit' });
} else {
  console.warn('ダッシュボードの再ビルドを省略します。更新する場合は npm ci を実行してください。');
}
