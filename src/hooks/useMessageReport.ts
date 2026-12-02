import { computed } from "vue";
import { useI18n } from "vue-i18n";

import { Events } from "@/constants";
import { globalEventBus } from "@/hooks/useEventBus";
import { useChatStore } from "@/store/modules/chat";
import type { ReportTargetType } from "@/types/risk";
import { clientConfig } from "@/utils/clientConfig";

/**
 * 消息气泡「举报」能力：统一菜单项显隐、文案与目标类型推导。
 *
 * 各气泡各挂一份右键菜单，此 hook 收口举报项，避免 8 处重复。
 * 举报本身不在气泡内弹窗，而是派发 {@link Events.MESSAGE_REPORT}，
 * 由稳定父层（ContentView）挂 ReportDialog 承接（避免每个气泡各挂一个弹窗）。
 */
export function useMessageReport() {
  const { t } = useI18n();
  const chatStore = useChatStore();

  /** 后端开关（默认 true）：关闭时不在菜单出现举报项。 */
  const reportEnabled = computed(() => clientConfig.reportEnabled());

  /** 举报菜单项（文案走 i18n）。 */
  const reportOption = () => ({ label: t("common.actions.report"), value: "report" });

  /** 派发举报事件：当前为群聊 → GROUP_MESSAGE，否则 → PRIVATE_MESSAGE。 */
  const reportMessage = (message: { messageId?: string | number } | null | undefined) => {
    const messageId = message?.messageId;
    if (messageId == null || messageId === "") return;
    const targetType: ReportTargetType = chatStore.getChatIsGroup ? "GROUP_MESSAGE" : "PRIVATE_MESSAGE";
    globalEventBus.emit(Events.MESSAGE_REPORT, { targetType, targetId: String(messageId) });
  };

  return { reportEnabled, reportOption, reportMessage };
}
