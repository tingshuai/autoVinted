import { parseCsv, parseTxt } from './shared.js';

export const emailImportExtensions = '.txt,.csv,.log';
export const emailImportFormats = 'TXT、CSV 或 LOG';
export const emailImportMaxBytes = 10 * 1024 * 1024;
export const emailImportSizeError = '请选择不超过 10 MB 的文本文件。';

export class EmailImportFormatError extends Error {}

export function emailImportFileType(filename: string) {
  const extension = filename.toLowerCase().match(/\.[^.]+$/)?.[0];
  if (extension && emailImportExtensions.split(',').includes(extension)) return extension;
  throw new EmailImportFormatError(`文件类型不支持，请选择 ${emailImportFormats} 文件。`);
}

export function validateEmailImport(filename: string, contents: ArrayBuffer | string) {
  const type = emailImportFileType(filename);
  let text: string;
  try {
    text = typeof contents === 'string' ? contents.replace(/^\uFEFF/, '') : new TextDecoder('utf-8', { fatal: true }).decode(contents);
  } catch {
    throw new EmailImportFormatError('文件无法按 UTF-8 读取，请将它另存为 UTF-8 文本后重试。');
  }
  // eslint-disable-next-line no-control-regex -- Reject binary data in files with a text extension.
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(text)) {
    throw new EmailImportFormatError('文件包含非文本字符，请使用 UTF-8 纯文本文件。');
  }
  if (!text.trim()) throw new EmailImportFormatError('文件为空，请至少填写一行邮箱账号。');

  const firstLine = text.trimStart().split(/\r\n|\r|\n/, 1)[0];
  const isLegacyCsv = type === '.csv' && !parseCsv(firstLine).rows.length && parseTxt(firstLine).rows.length > 0;
  const parsed = type === '.csv' && !isLegacyCsv ? parseCsv(text) : parseTxt(text);
  if (parsed.errors.length) {
    const [first] = parsed.errors;
    const more = parsed.errors.length > 1 ? `；共 ${parsed.errors.length} 行需要修正` : '';
    throw new EmailImportFormatError(`数据格式有误。第 ${first.row} 行：${first.message}${more}。`);
  }
  return parsed.rows;
}
