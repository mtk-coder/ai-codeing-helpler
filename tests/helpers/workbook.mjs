import { ZipFile } from 'yazl';
import { buffer } from 'node:stream/consumers';
export function excel(extra = {}) {
  const zip = new ZipFile();
  const parts = {
    'xl/workbook.xml':
      '<workbook xmlns:r="r"><sheets><sheet name="表紙" r:id="a"/><sheet name="明細" r:id="b"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships><Relationship Id="a" Target="worksheets/a.xml" Type="test/worksheet"/><Relationship Id="b" Target="/xl/worksheets/b.xml" Type="test/worksheet"/><Relationship Id="c" TargetMode="External" Target="https://example.invalid" Type="test/worksheet"/></Relationships>',
    'xl/sharedStrings.xml':
      '<sst><si><r><t>確認</t></r><r><t xml:space="preserve"> 東京 </t></r><rPh sb="2" eb="4"><t>トウキョウ</t></rPh></si></sst>',
    'xl/worksheets/a.xml':
      '<worksheet><sheetData><row><c t="inlineStr"><is><r><t>表題</t></r><r><t xml:space="preserve"> 東京 </t></r><rPh sb="2" eb="4"><t>トウキョウ</t></rPh></is></c></row></sheetData></worksheet>',
    'xl/worksheets/b.xml':
      '<worksheet><sheetData><row r="1"><c t="s" r="A1"><v>0</v></c><c r="C1"><f>WEBSERVICE("https://example.invalid")</f><v>123</v></c></row></sheetData></worksheet>',
    ...extra,
  };
  for (const [path, data] of Object.entries(parts)) zip.addBuffer(Buffer.from(data), path);
  zip.end();
  return buffer(zip.outputStream);
}
