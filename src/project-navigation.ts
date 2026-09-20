import * as monaco from "monaco-editor";
import { findCodeDefinitions, type IndexedFile } from "./api";
import { ensureDefinitionModels } from "./definition-model";

type SymbolLocation = {
  name: string;
  owner?: string;
  uri: monaco.Uri;
  range: monaco.IRange;
};

const classes = new Map<string, SymbolLocation[]>();
const methods = new Map<string, SymbolLocation[]>();
const methodsByOwner = new Map<string, Map<string, SymbolLocation[]>>();
let indexedRoot: string | null = null;
let registered = false;

const CONTROL_WORDS = new Set(["if", "for", "while", "switch", "catch", "when", "return", "new", "throw"]);

function push(map: Map<string, SymbolLocation[]>, key: string, value: SymbolLocation): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function simpleType(raw: string): string {
  const noGeneric = raw.replace(/<.*>/g, "").replace(/\[\]/g, "").replace(/[?!]/g, "");
  return noGeneric.split(".").pop()?.trim() ?? noGeneric.trim();
}

function location(name: string, owner: string | undefined, uri: monaco.Uri, line: number, column: number): SymbolLocation {
  return {
    name,
    owner,
    uri,
    range: {
      startLineNumber: line,
      startColumn: column,
      endLineNumber: line,
      endColumn: column + name.length,
    },
  };
}

function addMethod(value: SymbolLocation): void {
  push(methods, value.name, value);
  if (!value.owner) return;
  let ownerMethods = methodsByOwner.get(value.owner);
  if (!ownerMethods) {
    ownerMethods = new Map();
    methodsByOwner.set(value.owner, ownerMethods);
  }
  push(ownerMethods, value.name, value);
}

/**
 * Java/Kotlin 的轻量定义索引。它不冒充完整 LSP，只覆盖日常最常见的
 * 类、构造器、成员方法和 interface 方法；无法唯一推断时让 Monaco 展示候选定义。
 */
function indexJvmFile(file: IndexedFile): void {
  if (!/\.(?:java|kts?)$/i.test(file.abs_path)) return;
  const uri = monaco.Uri.file(file.abs_path);
  const lines = file.content.split(/\r?\n/);
  let owner: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const classMatch = /\b(?:class|interface|enum|record|object)\s+([A-Za-z_$][\w$]*)/.exec(line);
    if (classMatch) {
      owner = classMatch[1];
      push(classes, owner, location(owner, undefined, uri, i + 1, (classMatch.index ?? 0) + classMatch[0].lastIndexOf(owner) + 1));
    }

    const kotlinMethod = /\bfun\s+(?:<[^>]+>\s*)?([A-Za-z_$][\w$]*)\s*\(/.exec(line);
    if (kotlinMethod) {
      const name = kotlinMethod[1];
      addMethod(location(name, owner, uri, i + 1, (kotlinMethod.index ?? 0) + kotlinMethod[0].lastIndexOf(name) + 1));
      continue;
    }

    // Java 方法需要显式返回类型；构造器则允许省略，但名称必须等于当前类。
    const javaMethod = /^\s*(?:(?:@[\w$.]+(?:\([^)]*\))?)\s*)*(?:(?:public|protected|private|static|final|abstract|synchronized|native|default|strictfp)\s+)*(?:<[^>]+>\s*)?(?:[\w$.[\]<>?,]+\s+)([A-Za-z_$][\w$]*)\s*\(/.exec(line);
    const ctor = owner
      ? new RegExp(`^\\s*(?:(?:public|protected|private)\\s+)*(${owner.replace(/[$]/g, "\\$")})\\s*\\(`).exec(line)
      : null;
    const match = javaMethod ?? ctor;
    const name = match?.[1];
    if (!name || CONTROL_WORDS.has(name)) continue;
    addMethod(location(name, owner, uri, i + 1, (match?.index ?? 0) + line.slice(match?.index ?? 0).indexOf(name) + 1));
  }
}

function currentOwner(model: monaco.editor.ITextModel, position: monaco.Position): string | undefined {
  const before = model.getValueInRange({
    startLineNumber: 1,
    startColumn: 1,
    endLineNumber: position.lineNumber,
    endColumn: position.column,
  });
  const re = /\b(?:class|interface|enum|record|object)\s+([A-Za-z_$][\w$]*)/g;
  let found: string | undefined;
  for (let m = re.exec(before); m; m = re.exec(before)) found = m[1];
  return found;
}

function inferReceiverType(source: string, receiver: string): string | undefined {
  if (/^[A-Z]/.test(receiver)) return receiver;
  const escaped = receiver.replace(/[$]/g, "\\$");
  const patterns = [
    new RegExp(`\\b(?:val|var)\\s+${escaped}\\s*:\\s*([A-Z][\\w$.]*(?:<[^;=]+>)?)`, "g"),
    new RegExp(`\\b([A-Z][\\w$.]*(?:<[^;=]+>)?(?:\\[\\])?)\\s+${escaped}\\b`, "g"),
    new RegExp(`\\b${escaped}\\s*=\\s*new\\s+([A-Z][\\w$.]*)`, "g"),
  ];
  let found: string | undefined;
  for (const pattern of patterns) {
    for (let m = pattern.exec(source); m; m = pattern.exec(source)) found = simpleType(m[1]);
  }
  return found;
}

function inferMethodReturnType(source: string, methodName: string): string | undefined {
  const escaped = methodName.replace(/[$]/g, "\\$");
  const patterns = [
    // Java: MLOpsPlatform requirePlatform(...)
    new RegExp(`\\b([A-Z][\\w$.]*(?:<[^;={]+>)?(?:\\[\\])?)\\s+${escaped}\\s*\\(`, "g"),
    // Kotlin: fun requirePlatform(...): MLOpsPlatform
    new RegExp(`\\bfun\\s+${escaped}\\s*\\([^)]*\\)\\s*:\\s*([A-Z][\\w$.]*(?:<[^;={]+>)?)`, "g"),
  ];
  let found: string | undefined;
  for (const pattern of patterns) {
    for (let m = pattern.exec(source); m; m = pattern.exec(source)) found = simpleType(m[1]);
  }
  return found;
}

function asDefinitions(items: SymbolLocation[] | undefined): monaco.languages.Definition {
  if (!items?.length) return [];
  return items.slice(0, 20).map((item) => ({ uri: item.uri, range: item.range }));
}

async function remoteDefinitions(name: string, owner?: string): Promise<monaco.languages.Location[]> {
  if (!indexedRoot) return [];
  try {
    const found = await findCodeDefinitions(indexedRoot, name, owner);
    const locations = found.map((item) => ({
      uri: monaco.Uri.file(item.abs_path),
      range: {
        startLineNumber: item.line,
        startColumn: item.column,
        endLineNumber: item.line,
        endColumn: item.column + name.length,
      },
    }));
    await ensureDefinitionModels(locations);
    return locations;
  } catch {
    return [];
  }
}

async function provideDefinition(model: monaco.editor.ITextModel, position: monaco.Position): Promise<monaco.languages.Definition> {
  const word = model.getWordAtPosition(position);
  if (!word) return [];
  const name = word.word;

  const classDefs = classes.get(name);
  if (classDefs?.length) return asDefinitions(classDefs);
  if (/^[A-Z]/.test(name)) {
    const remote = await remoteDefinitions(name);
    if (remote.length) return remote;
  }

  const linePrefix = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1);
  const receiver = /([A-Za-z_$][\w$]*)\s*\.\s*$/.exec(linePrefix)?.[1];
  const receiverMethod = /([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*\.\s*$/.exec(linePrefix)?.[1];
  let owner: string | undefined;
  if (receiver === "this" || receiver === "super") owner = currentOwner(model, position);
  else if (receiver) owner = inferReceiverType(model.getValue(), receiver);
  else if (receiverMethod) owner = inferMethodReturnType(model.getValue(), receiverMethod);
  else owner = currentOwner(model, position);

  const owned = owner ? methodsByOwner.get(owner)?.get(name) : undefined;
  if (owned?.length) return asDefinitions(owned);

  if (owner) {
    const remote = await remoteDefinitions(name, owner);
    if (remote.length) return remote;
  }

  // 类型信息不足时只在唯一命中时直接跳；多个候选交给 Monaco 的定义列表选择。
  return asDefinitions(methods.get(name));
}

function register(): void {
  if (registered) return;
  registered = true;
  monaco.languages.registerDefinitionProvider(["java", "kotlin"], { provideDefinition });
}

export function setProjectNavigationIndex(root: string, files: IndexedFile[]): void {
  register();
  classes.clear();
  methods.clear();
  methodsByOwner.clear();
  indexedRoot = root;
  for (const file of files) indexJvmFile(file);
}

export function clearProjectNavigationIndex(): void {
  indexedRoot = null;
  classes.clear();
  methods.clear();
  methodsByOwner.clear();
}

export function isProjectNavigationIndexed(root: string): boolean {
  return indexedRoot === root;
}
