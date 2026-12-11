// UTF-8 BOM and formula guards for spreadsheet exports; numeric scores remain numbers.
export function tableText(lines, delimiter = ',') {
  const cell = value => {
    let text = String(value ?? '');
    if (typeof value !== 'number' && (/^\s*[=+@-]/.test(text) || /^[\t\r]/.test(text))) text = "'" + text;
    return /["\r\n,，\t]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
  };
  return '\uFEFF' + lines.map(row => row.map(cell).join(delimiter)).join('\r\n');
}
