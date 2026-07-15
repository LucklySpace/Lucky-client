<template>
  <aside class="panel" :aria-label="active === 'chat' ? '聊天面板' : '成员面板'">
    <header class="panel__head">
      <nav class="panel__tabs" role="tablist">
        <button :class="['panel__tab', { 'panel__tab--active': active === 'chat' }]" type="button" role="tab"
          :aria-selected="active === 'chat'" @click="$emit('switch', 'chat')">
          聊天
          <span v-if="unreadCount > 0 && active !== 'chat'" class="panel__dot" aria-label="有未读消息"></span>
        </button>
        <button :class="['panel__tab', { 'panel__tab--active': active === 'people' }]" type="button" role="tab"
          :aria-selected="active === 'people'" @click="$emit('switch', 'people')">
          成员 <span class="panel__count">{{ participants.length }}</span>
        </button>
      </nav>

      <button class="panel__close" type="button" aria-label="收起面板" @click="$emit('close')">
        <el-icon>
          <Close />
        </el-icon>
      </button>
    </header>

    <div class="panel__body">
      <ChatPanel v-show="active === 'chat'" :messages="messages" :participants="participantsMap" :userId="userId"
        :newMessage="newMessage" @update:newMessage="$emit('update:newMessage', $event)"
        @sendMessage="$emit('sendMessage')" />
      <ParticipantsPanel v-if="active === 'people'" :participants="participants" :speaking="speaking" />
    </div>
  </aside>
</template>

<script lang="ts" setup>
import type { Participant } from "@/types/env";
import type { MeetingMessage, MeetingPanel } from "@/views/call/services/useMeeting";
import ChatPanel from "./ChatPanel.vue";
import ParticipantsPanel from "./ParticipantsPanel.vue";

defineProps<{
  active: Exclude<MeetingPanel, null>;
  messages: MeetingMessage[];
  participants: Participant[];
  participantsMap: Map<string, Participant>;
  speaking: Map<string, boolean>;
  userId: string;
  newMessage: string;
  unreadCount: number;
}>();

defineEmits<{
  (e: "switch", panel: Exclude<MeetingPanel, null>): void;
  (e: "close"): void;
  (e: "sendMessage"): void;
  (e: "update:newMessage", v: string): void;
}>();
</script>

<style lang="scss" scoped>
.panel {
  flex: 0 0 clamp(300px, 24vw, 360px);
  display: flex;
  flex-direction: column;
  min-height: 0;
  margin: 12px 12px 12px 0;
  border-radius: 14px;
  background: #1c1e23;
  border: 1px solid rgba(255, 255, 255, 0.07);
  overflow: hidden;
}

.panel__head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px 6px 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}

.panel__tabs {
  display: flex;
  gap: 4px;
}

.panel__tab {
  position: relative;
  padding: 7px 12px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #9aa0a6;
  font-size: 13px;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease;

  &:hover {
    background: rgba(255, 255, 255, 0.06);
    color: #e8eaed;
  }

  &--active {
    background: rgba(138, 180, 248, 0.16);
    color: #8ab4f8;
  }
}

.panel__count {
  margin-left: 2px;
  font-variant-numeric: tabular-nums;
  opacity: 0.8;
}

.panel__dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #ef4444;
}

.panel__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #9aa0a6;
  cursor: pointer;

  &:hover {
    background: rgba(255, 255, 255, 0.08);
    color: #e8eaed;
  }
}

.panel__body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;

  >* {
    flex: 1 1 auto;
    min-height: 0;
  }
}
</style>
