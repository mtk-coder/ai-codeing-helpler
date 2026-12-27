import { randomBytes } from 'node:crypto';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { locked, next, state } from '../../storage/state.mjs';

export function archive(c,unfinished=false) {
  return locked(c,()=>{
    const s=state(c);
    if(!s)throw new Error('保管する計画がありません。');
    if(next(s)&&!unfinished)throw new Error('未適用の工程があります。適用せずに保管するなら archive <repo> --unfinished を使ってください。');
    const target=join(c.dir,'history-'+Date.now()+'-'+randomBytes(4).toString('hex')+'.json');
    renameSync(c.file,target);return target;
  });
}
