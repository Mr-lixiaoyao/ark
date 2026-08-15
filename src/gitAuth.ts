import { gitSetIdentity, gitStoreCredential } from "./api";
import type { AskFn } from "./components/QuickInput";

/** git HTTPS 认证失败的典型报错（CLI 禁用终端交互后的 fatal / 401） */
const AUTH_PATTERNS: RegExp[] = [
  /could not read (?:username|password)/i,
  /terminal prompts disabled/i,
  /authentication failed/i,
  /invalid username or password/i,
  /password authentication was removed/i,
  /\b401\b/,
];

export function isGitAuthError(err: unknown): boolean {
  const msg = String(err);
  return AUTH_PATTERNS.some((p) => p.test(msg));
}

/** 403：令牌已通过认证但无该仓库写权限（classic 未勾 repo scope / fine-grained 未授权此仓库） */
export function isGitScopeError(err: unknown): boolean {
  const msg = String(err);
  return /\b403\b/.test(msg) || /write access to repository not granted/i.test(msg);
}

/** git_commit 后端预检身份缺失时返回的固定标记文案 */
export function isGitIdentityError(err: unknown): boolean {
  return String(err).includes("未配置 Git 用户信息");
}

export interface AuthGuideCtx {
  projectPath: string;
  ask: AskFn;
  onToast: (msg: string) => void;
  t: (key: string, vars?: Record<string, string | number>) => string;
}

/** 认证失败引导：录入用户名 + PAT 存进系统钥匙串。返回 true = 已保存，调用方应重试原操作。
 *  覆盖两类错误：无凭据/凭据无效（401）与 令牌无写权限（403），后者给重建令牌的指引 */
export async function guideCredential(err: unknown, ctx: AuthGuideCtx): Promise<boolean> {
  const scopeErr = isGitScopeError(err);
  if (!scopeErr && !isGitAuthError(err)) return false;
  const { t, ask, onToast, projectPath } = ctx;
  const vals = await ask({
    title: `${t("git.authTitle")} — ${scopeErr ? t("git.authScopePrompt") : t("git.authPrompt")}`,
    fields: [
      { label: t("git.authUsername"), placeholder: "octocat" },
      { label: t("git.authToken"), placeholder: "ghp_…" },
    ],
    okText: t("git.authSaveRetry"),
  });
  const username = vals?.[0]?.trim();
  const token = vals?.[1]?.trim();
  if (!username || !token) {
    onToast(t("git.authCancelled"));
    return false;
  }
  try {
    await gitStoreCredential(projectPath, username, token);
    onToast(t("git.authSaved"));
    return true;
  } catch (e) {
    onToast(String(e));
    return false;
  }
}

/** 包装一次网络 git 操作：认证失败时引导录入凭据并自动重试一次 */
export async function withCredentialGuide<T>(fn: () => Promise<T>, ctx: AuthGuideCtx): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (await guideCredential(e, ctx)) return await fn();
    throw e;
  }
}

/** 包装一次提交：身份缺失时引导补配 user.name/email（仓库级）并自动重试一次 */
export async function withIdentityGuide<T>(fn: () => Promise<T>, ctx: AuthGuideCtx): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!isGitIdentityError(e)) throw e;
    const { t, ask, onToast, projectPath } = ctx;
    const vals = await ask({
      title: `${t("git.identityTitle")} — ${t("git.identityPrompt")}`,
      fields: [
        { label: t("git.identityName"), placeholder: "Your Name" },
        { label: t("git.identityEmail"), placeholder: "you@example.com" },
      ],
      okText: t("git.identitySaveRetry"),
    });
    const name = vals?.[0]?.trim();
    const email = vals?.[1]?.trim();
    if (!name || !email) throw e;
    try {
      await gitSetIdentity(projectPath, name, email);
      onToast(t("git.identitySaved"));
    } catch (setErr) {
      onToast(String(setErr));
      throw e;
    }
    return await fn();
  }
}
