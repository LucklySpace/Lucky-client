export type P2PEndAction = "cancel" | "hangup";

interface ResolveP2PEndActionOptions {
  established: boolean;
  connected: boolean;
  initiatorId: string;
  selfId: string;
}

/**
 * 私聊通话窗的结束意图：只有主叫在尚未接通时属于取消；被叫既然已进入通话窗，
 * 即使媒体仍在 ESTABLISHING，也必须用双方都有权限的 hangup 结束整通会话。
 */
export function resolveP2PEndAction(options: ResolveP2PEndActionOptions): P2PEndAction {
  const isCaller = !!options.selfId && options.initiatorId === options.selfId;
  return !options.established && !options.connected && isCaller ? "cancel" : "hangup";
}
