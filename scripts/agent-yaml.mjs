// Dependency-free reader for agent.yaml (ORCHID-366), so the merge gate runs from a copied skill
// folder with no node_modules. It reads only the YAML that agent.yaml files use: block mappings and
// sequences, flow sequences of scalars (one line, or split across lines as prettier writes them), plain/'single'/"double"-quoted scalars and comments, with YAML
// 1.2 core-schema booleans, nulls and numbers. Anything else throws, so the gate cannot evaluate
// (exit 2) rather than misread a file it does not understand.

// YAML whitespace is space and tab only; JS \s and trim() would also eat U+2028 and friends.
const strip = (text) => text.replace(/^[ \t]+|[ \t]+$/g, "");
const fail = (line, message) => { throw new Error(`line ${line}: ${message}`); };

// Content of a line up to an unquoted comment. Quotes only open at the start of a scalar.
function stripComment(text, no) {
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") { if (c === "'") { if (text[i + 1] === "'") i++; else quote = ""; } continue; }
    if (quote === '"') { if (c === "\\") i++; else if (c === '"') quote = ""; continue; }
    if (c === "#" && (i === 0 || /[ \t]/.test(text[i - 1]))) return text.slice(0, i).replace(/[ \t]+$/, "");
    if ((c === "'" || c === '"') && (i === 0 || /[ \t[,]/.test(text[i - 1]))) quote = c;
  }
  if (quote) fail(no, "unterminated quoted scalar (multi-line scalars are not supported)");
  return text.replace(/[ \t]+$/, "");
}

const ESCAPES = { "0": "\0", "\\": "\\", '"': '"', "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

// Reads one quoted scalar at text[0]; returns [value, rest].
function quoted(text, no) {
  const q = text[0];
  let out = "";
  for (let i = 1; i < text.length; i++) {
    const c = text[i];
    if (q === "'" && c === "'") {
      if (text[i + 1] === "'") { out += "'"; i++; continue; }
      return [out, text.slice(i + 1)];
    }
    if (q === '"' && c === '"') return [out, text.slice(i + 1)];
    if (q === '"' && c === "\\") {
      const e = text[++i];
      if (e in ESCAPES) out += ESCAPES[e];
      else if (e === "x" || e === "u") {
        const n = e === "x" ? 2 : 4;
        const hex = text.slice(i + 1, i + 1 + n);
        if (!new RegExp(`^[0-9a-fA-F]{${n}}$`).test(hex)) fail(no, `bad \\${e} escape`);
        out += String.fromCharCode(parseInt(hex, 16));
        i += n;
      } else fail(no, `unsupported escape \\${e ?? ""}`);
      continue;
    }
    out += c;
  }
  return fail(no, "unterminated quoted scalar");
}

function plain(text, no) {
  if (/^[&*!|>%@`{}[\]]/.test(text)) fail(no, `unsupported YAML (${JSON.stringify(text[0])}: anchors, aliases, tags, block scalars, flow mappings and directives are not read)`);
  if (/^[?:-]([ \t]|$)/.test(text)) fail(no, `unsupported YAML (${JSON.stringify(text)})`);
  if (/:([ \t]|$)/.test(text)) fail(no, `unexpected ": " in a plain scalar; quote it`);
  if (/^(?:~|null|Null|NULL)$/.test(text)) return null;
  if (/^(?:true|True|TRUE)$/.test(text)) return true;
  if (/^(?:false|False|FALSE)$/.test(text)) return false;
  if (/^[-+]?[0-9]+$/.test(text)) return Number(text);
  if (/^0o[0-7]+$/.test(text)) return parseInt(text.slice(2), 8);
  if (/^0x[0-9a-fA-F]+$/.test(text)) return parseInt(text.slice(2), 16);
  if (/^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?$/.test(text)) return Number(text);
  if (/^[-+]?\.(?:inf|Inf|INF)$/.test(text)) return text.startsWith("-") ? -Infinity : Infinity;
  if (/^\.(?:nan|NaN|NAN)$/.test(text)) return NaN;
  return text;
}

// A complete scalar or flow sequence of scalars; nothing may follow it.
function value(text, no) {
  if (text.startsWith("[")) {
    if (!text.endsWith("]")) fail(no, "flow sequence is not closed");
    const items = [];
    let rest = strip(text.slice(1, -1));
    while (rest) {
      let item;
      if (rest[0] === "'" || rest[0] === '"') { [item, rest] = quoted(rest, no); rest = strip(rest); }
      else {
        const end = rest.indexOf(",");
        const raw = strip(end < 0 ? rest : rest.slice(0, end));
        if (!raw) fail(no, "empty item in flow sequence");
        if (/[[\]{}]/.test(raw)) fail(no, "nested flow collections are not supported");
        item = plain(raw, no);
        rest = end < 0 ? "" : rest.slice(end);
      }
      items.push(item);
      if (!rest) break;
      if (rest[0] !== ",") fail(no, "expected , between flow sequence items");
      rest = strip(rest.slice(1)); // one trailing comma is allowed, as in YAML: [a, b,]
    }
    return items;
  }
  if (text[0] === "'" || text[0] === '"') {
    const [v, rest] = quoted(text, no);
    if (strip(rest)) fail(no, `unexpected text after quoted scalar: ${strip(rest)}`);
    return v;
  }
  return plain(text, no);
}

// "key: rest" -> [key, rest]; null when the line is not a mapping entry.
function entry(content, no) {
  let key;
  let rest;
  if (content[0] === "'" || content[0] === '"') {
    [key, rest] = quoted(content, no);
    if (!/^:([ \t]|$)/.test(rest)) return null;
    rest = rest.slice(1);
  } else {
    const m = content.match(/^([^ \t#:'"[\]{},&*!|>%@`?-][^:]*?|-[^ \t:][^:]*?):(?:[ \t]+|$)(.*)$/);
    if (!m) return null;
    key = m[1].replace(/[ \t]+$/, "");
    rest = m[2];
  }
  return [key, strip(rest)];
}

export function parseAgentYaml(text) {
  const lines = [];
  const source = String(text);
  // Lines must be the lines git and GitHub show a reviewer, who split on \n only. A lone \r (or another
  // break or control character) could otherwise hide YAML inside what reads as a comment (security review).
  const hidden = source.match(/\r(?!\n)|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0085\u2028\u2029\ufeff]/);
  if (hidden) fail(source.slice(0, hidden.index).split("\n").length, `control or line-break character U+${hidden[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`);
  source.replace(/\r\n/g, "\n").split("\n").forEach((raw, i) => {
    const no = i + 1;
    const indent = raw.match(/^ */)[0].length;
    if (/^ *\t/.test(raw)) fail(no, "tab in indentation");
    const content = stripComment(raw.slice(indent), no);
    if (!content) return;
    if (indent === 0 && /^(?:---|\.\.\.)([ \t]|$)/.test(content)) fail(no, "document markers are not supported");
    lines.push({ no, indent, content });
  });
  if (!lines.length) return null;
  let at = 0;
  const isItem = (l) => /^-([ \t]|$)/.test(l.content);

  function block(indent) {
    return isItem(lines[at]) ? sequence(indent) : mapping(indent);
  }

  // A nested block for an entry with no inline value; a sequence may sit at the key's own indent.
  function nested(parentIndent, allowSameIndentSequence) {
    const next = lines[at];
    if (!next) return null;
    if (next.indent > parentIndent) return block(next.indent);
    if (allowSameIndentSequence && next.indent === parentIndent && isItem(next)) return sequence(parentIndent);
    return null;
  }

  // A flow sequence may span lines (prettier writes `key:\n  [\n    "a",\n  ]`). Its lines are joined and
  // read as one. Each continuation line sits deeper than the key; only a lone "]" may sit at the key's indent.
  function flowSequence(first, no, parentIndent) {
    let text = first;
    while (!text.endsWith("]")) {
      const next = lines[at];
      if (!next || !(next.indent > parentIndent || (next.indent === parentIndent && next.content === "]"))) fail(no, "unterminated flow sequence");
      text += ` ${next.content}`;
      at++;
    }
    return value(text, no);
  }

  function sequence(indent) {
    const out = [];
    while (at < lines.length && lines[at].indent === indent && isItem(lines[at])) {
      const line = lines[at++];
      const rest = strip(line.content.slice(1));
      if (!rest) { out.push(nested(indent, false)); continue; }
      if (entry(rest, line.no) || isItem({ content: rest })) fail(line.no, "mappings or sequences inside a sequence item are not supported");
      out.push(rest.startsWith("[") ? flowSequence(rest, line.no, indent) : value(rest, line.no));
      if (lines[at]?.indent > indent) fail(lines[at].no, "unexpected indentation (multi-line scalars are not supported)");
    }
    return out;
  }

  function mapping(indent) {
    const out = {};
    while (at < lines.length && lines[at].indent === indent && !isItem(lines[at])) {
      const line = lines[at++];
      const kv = entry(line.content, line.no);
      if (!kv) fail(line.no, `expected "key: value", got ${JSON.stringify(line.content)}`);
      const [key, rest] = kv;
      if (key === "__proto__" || key === "<<") fail(line.no, `unsupported key ${key}`);
      if (Object.hasOwn(out, key)) fail(line.no, `duplicate key ${key}`);
      let inline = true;
      if (rest.startsWith("[")) out[key] = flowSequence(rest, line.no, indent);
      else if (rest) out[key] = value(rest, line.no);
      else if (lines[at]?.indent > indent && lines[at].content.startsWith("[")) { const open = lines[at++]; out[key] = flowSequence(open.content, open.no, indent); }
      else { out[key] = nested(indent, true); inline = false; }
      if (inline && lines[at]?.indent > indent) fail(lines[at].no, "unexpected indentation (multi-line scalars are not supported)");
    }
    return out;
  }

  const root = block(lines[0].indent);
  if (at < lines.length) fail(lines[at].no, "unexpected indentation or content");
  return root;
}
