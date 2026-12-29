import { fromBufferPromise } from 'yauzl';
import { crc32 } from 'node:zlib';
import { SaxesParser } from 'saxes';

function check(ok, message = '対応していないExcel形式または破損したファイルです。') {
  if (!ok) throw new Error(message);
}

async function unpack(bytes) {
  const zip = await fromBufferPromise(bytes, { lazyEntries: true, strictFileNames: true });
  const parts = new Map();
  let remaining = 64 * 1024 * 1024;
  try {
    check(zip.entryCount <= 1024, 'Excelの部品数が1024を超えています。');
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      check(!parts.has(name) && !entry.isEncrypted());
      check(entry.uncompressedSize <= remaining, 'Excelの展開上限は64 MiBです。');
      const stream = await zip.openReadStreamPromise(entry);
      const chunks = [];
      let size = 0;
      for await (const chunk of stream) {
        size += chunk.length;
        remaining -= chunk.length;
        check(remaining >= 0 && size <= entry.uncompressedSize);
        chunks.push(chunk);
      }
      const data = Buffer.concat(chunks);
      check(size === entry.uncompressedSize && crc32(data) === entry.crc32);
      parts.set(name, data);
    }
    return parts;
  } finally {
    zip.close();
  }
}

export async function workbook(bytes) {
  const parts = await unpack(bytes);
  const strings = [],
    sheets = [],
    paths = new Map();
  let nodes = 0,
    slots = 0,
    output = 0;
  function parse(path, root, open, text = () => {}, close = () => {}) {
    const data = parts.get(path);
    check(data);
    const parser = new SaxesParser();
    let depth = 0,
      phonetic = 0;
    parser.on('doctype', () => check(false));
    parser.on('opentag', ({ name, attributes }) => {
      check(++depth <= 48 && ++nodes <= 600000, 'ExcelのXMLが複雑すぎます。');
      const local = name.split(':').at(-1);
      check(depth !== 1 || local === root);
      // 文字列本体のリッチテキストと発音ガイドの両方が t を使う。
      if (local === 'rPh') phonetic++;
      if (!phonetic) open(local, attributes);
    });
    parser.on('closetag', ({ name }) => {
      const local = name.split(':').at(-1);
      if (!phonetic) close(local);
      if (local === 'rPh') phonetic--;
      depth--;
    });
    const content = (value) => {
      if (!phonetic) text(value);
    };
    parser.on('text', content);
    parser.on('cdata', content);
    parser.write(new TextDecoder('utf-8', { fatal: true }).decode(data)).close();
  }
  parse('xl/workbook.xml', 'workbook', (tag, a) => {
    if (tag === 'sheet') {
      check(a.name && a.name.length <= 100 && a['r:id'] && sheets.length < 64);
      sheets.push({ name: a.name, id: a['r:id'] });
    }
  });
  check(sheets.length);
  parse('xl/_rels/workbook.xml.rels', 'Relationships', (tag, a) => {
    if (tag === 'Relationship' && a.TargetMode !== 'External' && a.Type?.endsWith('/worksheet')) {
      check(!paths.has(a.Id) && /^(?:\/xl\/)?worksheets\/[\w.-]+\.xml$/.test(a.Target));
      paths.set(a.Id, 'xl/' + a.Target.replace(/^\/xl\//, ''));
    }
  });
  let value = '',
    capture = false;
  if (parts.has('xl/sharedStrings.xml'))
    parse(
      'xl/sharedStrings.xml',
      'sst',
      (tag) => {
        if (tag === 'si') value = '';
        if (tag === 't') capture = true;
      },
      (s) => {
        if (capture) value += s;
      },
      (tag) => {
        if (tag === 't') capture = false;
        if (tag === 'si') strings.push(value);
      },
    );
  const used = new Set();
  return sheets.map(({ name, id }) => {
    const path = paths.get(id);
    check(path && !used.has(path));
    used.add(path);
    const rows = [];
    let row, cell, formula, column;
    parse(
      path,
      'worksheet',
      (tag, a) => {
        if (tag === 'row') {
          const index = Number(a.r ?? rows.length + 1);
          check(
            Number.isInteger(index) && index > rows.length && index <= 50000,
            'Excelの行番号は50000までです。',
          );
          slots += index - rows.length;
          check(slots <= 200000);
          while (rows.length < index) rows.push([]);
          row = rows.at(-1);
        }
        if (tag === 'c') {
          check(row && !cell);
          cell = a;
          value = '';
          formula = false;
          column = row.length;
          if (a.r) {
            const match = /^([A-Z]{1,3})(\d+)$/.exec(a.r);
            check(match && Number(match[2]) === rows.length);
            column = [...match[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
          }
          check(
            column >= row.length && column < 1024,
            'Excelの列位置が不正か1024列を超えています。',
          );
          slots += column + 1 - row.length;
          check(slots <= 200000, 'Excelの行とセルが合計20万件を超えています。');
        }
        if (cell && tag === 'f') formula = true;
        if (cell && (tag === 'v' || tag === 't')) capture = true;
      },
      (s) => {
        if (capture) value += s;
      },
      (tag) => {
        if (tag === 'v' || tag === 't') capture = false;
        if (tag === 'row') row = null;
        if (tag !== 'c') return;
        if (formula) value = '[数式]';
        else if (cell.t === 's') {
          check(/^\d+$/.test(value) && Number(value) < strings.length);
          value = strings[Number(value)];
        }
        output += value.length;
        check(output <= 16 * 1024 * 1024, 'Excelの表示内容が大きすぎます。');
        while (row.length < column) row.push('');
        row.push(value);
        cell = null;
      },
    );
    return { name, rows };
  });
}
