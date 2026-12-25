#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

function loadTypeScript() {
  try {
    return { ts: require("typescript"), source: require.resolve("typescript") };
  } catch {
    throw new Error("找不到项目依赖 typescript；请先执行 npm install（版本固定在 package.json 的 devDependencies）。");
  }
}

function formattingSettings(ts) {
  const settings = ts.getDefaultFormatCodeSettings("\n");
  Object.assign(settings, {
    indentSize: 2,
    tabSize: 2,
    convertTabsToSpaces: true,
    newLineCharacter: "\n",
    insertSpaceAfterConstructor: false,
    insertSpaceAfterCommaDelimiter: true,
    insertSpaceAfterSemicolonInForStatements: true,
    insertSpaceBeforeAndAfterBinaryOperators: true,
    insertSpaceAfterKeywordsInControlFlowStatements: true,
    insertSpaceAfterFunctionKeywordForAnonymousFunctions: true,
    insertSpaceBeforeFunctionParenthesis: false,
    insertSpaceAfterOpeningAndBeforeClosingNonemptyParenthesis: false,
    insertSpaceAfterOpeningAndBeforeClosingNonemptyBrackets: false,
    insertSpaceAfterOpeningAndBeforeClosingNonemptyBraces: true,
    insertSpaceAfterOpeningAndBeforeClosingEmptyBraces: true,
    insertSpaceAfterOpeningAndBeforeClosingTemplateStringBraces: false,
    insertSpaceAfterOpeningAndBeforeClosingJsxExpressionBraces: false,
    placeOpenBraceOnNewLineForFunctions: false,
    placeOpenBraceOnNewLineForControlBlocks: false,
    semicolons: "ignore",
    trimTrailingWhitespace: true,
    indentSwitchCase: true,
  });
  return settings;
}

function formatText(ts, fileName, text) {
  const host = {
    getScriptFileNames: () => [fileName],
    getScriptVersion: () => "1",
    getScriptSnapshot: (name) => (name === fileName ? ts.ScriptSnapshot.fromString(text) : undefined),
    getCurrentDirectory: () => path.dirname(fileName),
    getCompilationSettings: () => ({ allowJs: true, checkJs: false, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }),
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: (file) => file === fileName || fs.existsSync(file),
    readFile: (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined),
    readDirectory: () => [],
    directoryExists: (dir) => fs.existsSync(dir),
    getDirectories: () => [],
  };
  const service = ts.createLanguageService(host);
  const edits = service.getFormattingEditsForDocument(fileName, formattingSettings(ts));
  let out = text;
  for (const edit of [...edits].sort((a, b) => b.span.start - a.span.start)) {
    out = out.slice(0, edit.span.start) + edit.newText + out.slice(edit.span.start + edit.span.length);
  }
  return out;
}

function collect(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full, files);
    else if (/\.(js|mjs|cjs)$/.test(entry.name)) files.push(full);
  }
  return files;
}

const check = process.argv.includes("--check");
const targets = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const files = targets.length > 0 ? targets.map((arg) => path.resolve(arg)) : collect(root);
const { ts, source } = loadTypeScript();
let changed = 0;

for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  const out = formatText(ts, file, text);
  if (out === text) continue;
  changed += 1;
  if (check) {
    console.log(`需要格式化: ${path.relative(root, file)}`);
    continue;
  }
  fs.writeFileSync(file, out);
  console.log(`已格式化: ${path.relative(root, file)}`);
}

if (check) {
  console.log(`检查完成（${files.length} 个文件，${changed} 个需要格式化，格式化器: ${source}）。`);
  process.exitCode = changed > 0 ? 1 : 0;
} else {
  console.log(`格式化完成（${files.length} 个文件，修改 ${changed} 个，格式化器: ${source}）。`);
}
