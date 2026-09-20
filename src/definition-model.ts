import * as monaco from "monaco-editor";
import { readFile } from "./api";
import { langForPath } from "./lang";

const loading = new Map<string, Promise<void>>();

/**
 * Monaco 的 ⌘ 悬停会读取目标 model 来生成下划线和定义预览；仅返回 URI 虽然
 * 点击能跳转，但悬停会静默失败。这里按需补齐未打开的目标文件模型。
 */
export async function ensureDefinitionModel(uri: monaco.Uri): Promise<void> {
  if (uri.scheme !== "file" || monaco.editor.getModel(uri)) return;
  const key = uri.toString();
  let task = loading.get(key);
  if (!task) {
    task = readFile(uri.fsPath)
      .then((file) => {
        if (!file.binary && !monaco.editor.getModel(uri)) {
          monaco.editor.createModel(file.content, langForPath(uri.fsPath), uri);
        }
      })
      .catch(() => undefined)
      .finally(() => loading.delete(key));
    loading.set(key, task);
  }
  await task;
}

export async function ensureDefinitionModels(locations: monaco.languages.Location[]): Promise<void> {
  await Promise.all(locations.slice(0, 20).map((location) => ensureDefinitionModel(location.uri)));
}
