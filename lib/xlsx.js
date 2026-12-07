// Reads the first sheet of an Excel workbook (.xlsx) into a table of text cells.
// An .xlsx file is a zip archive of XML files; this unzips the few parts we need
// with Node's built-in zlib, so no extra library is required.
'use strict';
const zlib = require('zlib');
const { UserError } = require('./util');

const MAX_UNZIPPED = 30 * 1024 * 1024; // refuse files that unzip to more than 30 MB

// Returns { "xl/workbook.xml": Buffer, ... } for the files inside the zip.
function unzip(buf) {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end === -1) throw new UserError('This Excel file looks damaged. Try saving it again.');
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const files = {};
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (!/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(name)) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    const out = method === 0 ? data
      : method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: MAX_UNZIPPED })
      : null;
    if (!out) continue;
    total += out.length;
    if (total > MAX_UNZIPPED) throw new UserError('This Excel file is too big.');
    files[name] = out.toString('utf8');
  }
  return files;
}

const decode = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&amp;/g, '&');

// All the text inside <t> tags (cells can hold several formatted pieces of text).
const textOf = (xml) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join('');

// "A" -> 0, "B" -> 1, "AA" -> 26
function columnIndex(ref) {
  const letters = (ref.match(/^[A-Z]+/) || ['A'])[0];
  return [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
}

function firstSheetPath(files) {
  const wb = files['xl/workbook.xml'] || '';
  const rels = files['xl/_rels/workbook.xml.rels'] || '';
  const sheet = wb.match(/<sheet\b[^>]*\br:id="([^"]+)"/) || wb.match(/<sheet\b[^>]*\bid="([^"]+)"/);
  if (sheet) {
    const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((r) => r.includes(`Id="${sheet[1]}"`));
    const target = rel && (rel.match(/Target="([^"]+)"/) || [])[1];
    if (target) {
      const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
      if (files[path]) return path;
    }
  }
  return Object.keys(files).filter((f) => f.startsWith('xl/worksheets/')).sort()[0];
}

// Returns rows of cells as text, e.g. [["name", "price"], ["Denim Jacket", "45"]].
function readXlsx(buf) {
  const files = unzip(buf);
  const sheetPath = firstSheetPath(files);
  if (!sheetPath) throw new UserError('No sheet was found in this Excel file.');
  const shared = [...(files['xl/sharedStrings.xml'] || '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));

  const table = [];
  for (const rowMatch of files[sheetPath].matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const c of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1], inner = c[2] || '';
      const ref = (attrs.match(/\br="([A-Z]+)\d*"/) || [])[1];
      const type = (attrs.match(/\bt="([^"]+)"/) || [])[1];
      const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let value = '';
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') value = textOf(inner);
      else if (type === 'b') value = v === '1' ? 'yes' : 'no';
      else if (v !== undefined) {
        value = decode(v);
        // Tidy numbers like 12.300000000000001 -> 12.3
        if (type !== 'str' && /^-?[\d.]+(e[+-]?\d+)?$/i.test(value)) value = String(Math.round(Number(value) * 1e6) / 1e6);
      }
      const col = ref ? columnIndex(ref) : row.length;
      if (col > 200) continue;
      while (row.length < col) row.push('');
      row[col] = value;
    }
    table.push(row);
    if (table.length > 2000) throw new UserError('Too many rows. Please import at most 500 items at a time.');
  }
  return table;
}

module.exports = { readXlsx };
