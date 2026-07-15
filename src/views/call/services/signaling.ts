/**
 * 信令连接地址：im-live 的 /live WebSocket。
 *
 * 必须带上 access token —— 鉴权下沉在 im-live 的握手 handler（网关对 /live 放行），
 * 而 WebSocket 又不能自定义 header，所以只能走 query，口径与 IM 主连接（core.ts）一致。
 */
export async function buildSignalingUrl(getAccess: () => Promise<string | null>): Promise<string | null> {
  const base = String(import.meta.env.VITE_API_MEET_SERVER_WS ?? "");
  if (!base) {
    return null;
  }
  const token = await getAccess();
  if (!token) {
    return null;
  }
  const url = new URL(base);
  url.searchParams.set("token", token);
  return url.toString();
}
