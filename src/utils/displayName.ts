/**
 * 显示名的**单一口径**——向主流 IM 看齐。
 *
 * 此前这套优先级散落在十几处 .vue/.ts 里，至少三种写法（`alias ?? name`、`name || alias`、只用 `name`），
 * 排序与显示还能取到相反的结果。新增显示位置请一律调用这里，不要就地再写一遍。
 *
 * ## 优先级
 *
 * **群成员**：`friendRemark`（我给他起的）→ `groupNickname`（他在本群起的）→ `name`（他的用户昵称）→ userId
 * **好友/单聊**：`remark`（我给他起的）→ `name` → userId
 *
 * 即「我的叫法」永远压过「他的叫法」——这是主流 IM 的一致行为：给好友设了备注后，
 * 在群里看到的也应是我的备注，而不是他的群昵称。
 *
 * ## 为什么用 `||` 而不是 `??`
 *
 * 清空备注/昵称时，服务端写 NULL、但本地库与 JSON 往返都可能把它变成空串 `""`。
 * `??` 只在 null/undefined 时回退，`"" ?? name` 会得到 `""`——**显示成空白**。
 * 故此处一律用「空白即视为未设置」的语义（`pick` 会 trim 后判空）。
 */

/** 取第一个非空白值（trim 后判空——空串/纯空格都视为「未设置」）。 */
const pick = (...candidates: Array<string | null | undefined>): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
};

/** 群成员显示名：好友备注 > 群昵称 > 用户昵称 > userId。 */
export const resolveMemberName = (
  member: {
    friendRemark?: string | null;
    groupNickname?: string | null;
    name?: string | null;
    userId?: string | number | null;
  } | null | undefined,
  fallback = ""
): string => {
  if (!member) return fallback;
  return (
    pick(member.friendRemark, member.groupNickname, member.name) ??
    (member.userId != null ? String(member.userId) : fallback)
  );
};

/** 好友/单聊显示名：好友备注 > 昵称 > userId。 */
export const resolveFriendName = (
  friend: {
    remark?: string | null;
    name?: string | null;
    friendId?: string | number | null;
    userId?: string | number | null;
  } | null | undefined,
  fallback = ""
): string => {
  if (!friend) return fallback;
  const id = friend.friendId ?? friend.userId;
  return pick(friend.remark, friend.name) ?? (id != null ? String(id) : fallback);
};

/** 群显示名：我的群备注 > 群名称。（群备注私有，只有我看得到自己的那份） */
export const resolveGroupName = (
  group: { remark?: string | null; groupName?: string | null; name?: string | null } | null | undefined,
  fallback = ""
): string => {
  if (!group) return fallback;
  return pick(group.remark, group.groupName, group.name) ?? fallback;
};
