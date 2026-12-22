/** SSH target 在表单里拆成「用户名 + 主机」两个字段，但数据库仍存 user@host 这一种 target。 */
export const DEFAULT_SSH_USER = "root";

export function splitSshTarget(target: string): { user: string; host: string } {
  const value = target.trim();
  const at = value.lastIndexOf("@");
  if (at > 0) {
    return { user: value.slice(0, at), host: value.slice(at + 1) };
  }
  return { user: DEFAULT_SSH_USER, host: value };
}

export function joinSshTarget(user: string, host: string): string {
  const u = user.trim();
  const h = host.trim();
  return u ? `${u}@${h}` : h;
}
