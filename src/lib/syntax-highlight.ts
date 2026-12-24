export function highlightCode(code: string, language: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const langs = new Set(["typescript", "typescript react", "javascript", "json", "css", "html", "kotlin", "xml", "markdown"]);
  const lang = language.toLowerCase();
  if (!langs.has(lang)) return esc(code);

  // Tokenize: comments, strings, numbers, keywords, punctuation
  const keywords = new Set([
    "const","let","var","function","return","if","else","for","while","switch","case","break","continue",
    "class","extends","implements","interface","type","enum","import","export","from","default","async","await",
    "try","catch","finally","throw","new","this","super","true","false","null","undefined","void","typeof",
    "instanceof","in","of","as","is","namespace","public","private","protected","static","readonly","val","fun",
    "package","object","data","sealed","suspend","when","is","by","constructor","init","companion","lateinit",
    "import","export","default",
  ]);

  let out = "";
  let i = 0;
  const n = code.length;
  while (i < n) {
    // Line comment
    if (code[i] === "/" && code[i + 1] === "/") {
      let j = code.indexOf("\n", i);
      if (j === -1) j = n;
      out += `<span class="tok-comment">${esc(code.slice(i, j))}</span>`;
      i = j;
      continue;
    }
    // Block comment
    if (code[i] === "/" && code[i + 1] === "*") {
      let j = code.indexOf("*/", i);
      if (j === -1) j = n; else j += 2;
      out += `<span class="tok-comment">${esc(code.slice(i, j))}</span>`;
      i = j;
      continue;
    }
    // Strings
    if (code[i] === '"' || code[i] === "'" || code[i] === "`") {
      const quote = code[i];
      let j = i + 1;
      while (j < n) {
        if (code[j] === "\\") { j += 2; continue; }
        if (code[j] === quote) { j++; break; }
        j++;
      }
      out += `<span class="tok-string">${esc(code.slice(i, j))}</span>`;
      i = j;
      continue;
    }
    // Numbers
    if (/[0-9]/.test(code[i]) && (i === 0 || !/[A-Za-z0-9_]/.test(code[i - 1]))) {
      let j = i;
      while (j < n && /[0-9.xXeE_]/.test(code[j])) j++;
      out += `<span class="tok-number">${esc(code.slice(i, j))}</span>`;
      i = j;
      continue;
    }
    // Identifiers / keywords
    if (/[A-Za-z_]/.test(code[i])) {
      let j = i;
      while (j < n && /[A-Za-z0-9_]/.test(code[j])) j++;
      const word = code.slice(i, j);
      if (keywords.has(word)) {
        out += `<span class="tok-keyword">${esc(word)}</span>`;
      } else {
        out += esc(word);
      }
      i = j;
      continue;
    }
    out += esc(code[i]);
    i++;
  }
  return out;
}
