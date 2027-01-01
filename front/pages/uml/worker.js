/*! Mermaid 13.0.0 (https://github.com/mermaid-js/mermaid)
The MIT License (MIT)
Copyright (c) 2014 - 2026 Knut Sveidqvist

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE. */
// DOM のない Worker で描画する。画面を止めず、終わらない処理は Worker ごと打ち切れる。
import { preprocess } from '@mermaid-js/core/preprocess';
import { createMermaid } from '@mermaid-js/mermaid-base';
import { classDiagram } from '@mermaid-js/diagram-class';
import { flowchart } from '@mermaid-js/diagram-flowchart';
import { sequence } from '@mermaid-js/diagram-sequence';
import { state } from '@mermaid-js/diagram-state';
import { usecase } from '@mermaid-js/diagram-usecase';

const mermaid = createMermaid();
mermaid.initialize({
  securityLevel: 'stricter',
  theme: 'dark',
  limits: { maxSourceLength: 50000, maxEdges: 500, maxNodes: 1000, maxOutputLength: 2000000 },
});
const ready = mermaid.registerPlugins([usecase, classDiagram, sequence, flowchart, state]);

export async function draw(text) {
  // 図の中の指定で描画の設定を変えさせない。
  // --- の設定は空行・コメント・%%{ } の後にも置けるため、Mermaid と同じ読み取りで見つける。
  const front = /^\s*---/.test(text) || preprocess(text).bodyStart > 0;
  const setting = front ? text.search(/^[^\S\r\n]*---/m) : text.search(/%%\s*\{/);
  if (front || setting >= 0)
    return { error: { code: 'CONFIG', line: text.slice(0, setting).split('\n').length } };
  try {
    await ready;
    const { svg, diagramType, width, height, warnings } = await mermaid.render('uml', text);
    return { svg, diagramType, width, height, warnings: warnings.map(({ code }) => code) };
  } catch ({ code, line, column, shortMessage }) {
    return { error: { code: code ?? 'UNKNOWN', line, column, detail: shortMessage } };
  }
}

globalThis.onmessage = async ({ data: { id, text } }) => {
  globalThis.postMessage({ id, ...(await draw(text)) });
};
