// 旧形式の破損・直接編集を扱う既存の回帰試験専用。CLI は別途実プロセスで検証する。
import { context } from '../../app/integrations/git.mjs';
import { server } from '../../app/server/web.mjs';
server(context(process.argv[2]), 0);
