import { el } from '../utils/dom.js';

// 説明には Markdown の基本書式だけを使い、HTML は常に文字として表示する。
export function renderMarkdown(article,text){
  article.replaceChildren();
  if(!text)return;
  let list;
  for(const line of text.split(/\r?\n/)){
    if(!line.trim()){list=null;continue;}
    const heading=line.match(/^(#{1,3})\s+/);
    const item=line.match(/^([-*]|\d+\.)\s+/);
    const tag=heading?'h'+(heading[1].length+1):item?'li':'p';
    const block=el(tag);
    const content=line.slice((heading||item)?.[0].length||0);
    for(const part of content.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)){
      if(part.startsWith('**')&&part.length>4)block.append(el('strong',part.slice(2,-2)));
      else if(part.startsWith('`')&&part.endsWith('`')&&part.length>2)block.append(el('code',part.slice(1,-1)));
      else block.append(part);
    }
    if(item){
      const type=item[1].endsWith('.')?'ol':'ul';
      if(list?.localName!==type){list=el(type);article.append(list);}
      list.append(block);
    }else{list=null;article.append(block);}
  }
}
