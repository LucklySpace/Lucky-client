import type { ChatMessage } from "@/models/chatMessage";
import { computed, reactive } from "vue";

/**
 * 消息多选状态（模块级单例，跨组件共享）。
 * 用于「多选消息 → 批量转发/删除」：进入选择模式后消息行显示勾选框，
 * 底部操作栏提供 逐条/合并转发 与 删除。
 */
const state = reactive({
  active: false,
  selected: new Map<string, ChatMessage>()
});

export function useMessageSelection() {
  const toggle = (m: ChatMessage) => {
    const id = String(m?.messageId ?? "");
    if (!id) return;
    if (state.selected.has(id)) state.selected.delete(id);
    else state.selected.set(id, m);
  };

  const enter = (initial?: ChatMessage) => {
    state.active = true;
    state.selected.clear();
    if (initial) toggle(initial);
  };

  const exit = () => {
    state.active = false;
    state.selected.clear();
  };

  const isSelected = (id: string | number | undefined) =>
    id != null && state.selected.has(String(id));

  const active = computed(() => state.active);
  const selectedList = computed(() => Array.from(state.selected.values()));
  const count = computed(() => state.selected.size);

  return { active, count, selectedList, enter, exit, toggle, isSelected };
}
