// Built stylesheets must already contain their imports. Editable source is not
// checked here: the bundler still resolves local and Tailwind source imports.
const isName = char => Boolean(char && /[-_a-zA-Z0-9\u0080-\uFFFF]/.test(char));
const isHex = char => Boolean(char && /[0-9a-fA-F]/.test(char));
const isSpace = char => Boolean(char && /[\t\n ]/.test(char));

export const CSS_IMPORT_MESSAGE = 'CSS imports must be bundled into the built stylesheet before verification or publication.';

export const CSS_ENCODING_MESSAGE = 'Built stylesheets must use UTF-8 encoding before verification or publication.';
const UTF8_LABELS = new Set(['utf-8', 'utf8', 'unicode-1-1-utf-8', 'unicode11utf8', 'unicode20utf8', 'x-unicode20utf8']);

export function decodeArtifactCss(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(String(input ?? ''), 'utf8');
  // Browsers honor a stylesheet BOM before its response charset. Reject other
  // encodings rather than scanning a different token stream from the browser.
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const utf8Bom = bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF;
  if (!utf8Bom) {
    // CSS's encoding declaration is this exact ASCII prefix in the first
    // 1024 bytes. Legacy stateful encodings can hide ASCII import tokens.
    const declaration = bytes.subarray(0, 1024).toString('latin1').match(/^@charset "([^"]*)";/);
    if (declaration && !UTF8_LABELS.has(declaration[1].trim().toLowerCase())) {
      throw new Error(CSS_ENCODING_MESSAGE);
    }
  }
  return text;
}

export function hasArtifactCssImport(input) {
  // CSS preprocessing makes these newline/escape rules identical in both
  // validators, including CRLF escape terminators and bad-string recovery.
  const text = input.replace(/\r\n?|\f/g, '\n').replace(/\0/g, '\uFFFD');
  const length = text.length;
  const validEscape = index => text[index] === '\\' && index + 1 < length && text[index + 1] !== '\n';
  const name = start => {
    let index = start;
    const decoded = [];
    while (index < length) {
      if (isName(text[index])) { decoded.push(text[index++]); continue; }
      if (!validEscape(index)) break;
      index++;
      if (isHex(text[index])) {
        const first = index;
        while (index - first < 6 && isHex(text[index])) index++;
        const code = parseInt(text.slice(first, index), 16);
        decoded.push(code === 0 || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF)
          ? '\uFFFD' : String.fromCodePoint(code));
        if (isSpace(text[index])) index++;
      } else decoded.push(text[index++]);
    }
    return [decoded.join('').toLowerCase(), index];
  };
  const stringEnd = start => {
    const quote = text[start];
    let index = start + 1;
    while (index < length) {
      if (text[index] === quote) return index + 1;
      if (text[index] === '\n') return index;
      index += text[index] === '\\' ? 2 : 1;
    }
    return length;
  };
  const urlEnd = start => {
    let index = start;
    while (isSpace(text[index])) index++;
    // Quoted url() is a function containing string tokens. Leave its opening
    // parenthesis to the ordinary delimiter scanner. An unquoted URL instead
    // recovers from bad characters through the first unescaped closing ')'.
    if (text[index] === '"' || text[index] === "'") return start - 1;
    while (index < length) {
      if (text[index] === ')') return index + 1;
      index += text[index] === '\\' ? 2 : 1;
    }
    return length;
  };
  let index = 0, braces = 0, brackets = 0, parentheses = 0;
  while (index < length) {
    const char = text[index];
    if (text.startsWith('/*', index)) {
      const end = text.indexOf('*/', index + 2);
      index = end === -1 ? length : end + 2;
      continue;
    }
    if (char === '"' || char === "'") { index = stringEnd(index); continue; }
    if (char === '@') {
      const [keyword, end] = name(index + 1);
      if (keyword === 'import' && !braces && !brackets && !parentheses) return true;
      index = end;
      continue;
    }
    if (isName(char) || validEscape(index)) {
      const [keyword, end] = name(index);
      index = keyword === 'url' && text[end] === '(' ? urlEnd(end + 1) : end;
      continue;
    }
    if (char === '{') braces++;
    else if (char === '}') braces = Math.max(0, braces - 1);
    else if (char === '[') brackets++;
    else if (char === ']') brackets = Math.max(0, brackets - 1);
    else if (char === '(') parentheses++;
    else if (char === ')') parentheses = Math.max(0, parentheses - 1);
    index++;
  }
  return false;
}
