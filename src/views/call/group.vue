<template>
  <div class="meeting" role="application" @mousemove="onUserActivity" @mouseleave="onUserLeave">
    <MeetingHeader :elapsedLabel="elapsedLabel" :count="orderedParticipants.length" :layout="layout"
      :connectionState="connectionState" :isMac="isMacPlatform" @toggleLayout="toggleLayout"
      @openPeople="openPanel('people')" @hangUp="handUp" />

    <main class="meeting__body">
      <section class="meeting__stage" @mouseenter="onUserEnter">
        <VideoStage :participants="orderedParticipants" :currUserId="currUserId" :layout="layout"
          :pinnedId="pinnedId" :spotlightId="spotlightId" :levels="levels" :speaking="speaking" :setRef="setRef"
          @togglePin="togglePin" />

        <transition name="controls-fade">
          <ControlsBar v-show="showControls" :isMuted="isMuted" :isVideoOff="isVideoOff"
            :isScreenSharing="isScreenSharing" :isFullscreen="isFullscreen" :activePanel="activePanel"
            :unreadCount="unreadCount" @toggleMute="toggleMute" @toggleVideo="toggleVideo" @toggleScreen="toggleScreen"
            @toggleFullscreen="toggleFullscreen" @openPanel="openPanel" @hangUp="handUp"
            @mouseenter="onControlsEnter" @mouseleave="onControlsLeave" />
        </transition>
      </section>

      <transition name="panel-slide">
        <SidePanel v-if="activePanel" :active="activePanel" :messages="messages" :participants="orderedParticipants"
          :participantsMap="participantsMap" :speaking="speaking" :userId="currUserId" :newMessage="newMessage"
          :unreadCount="unreadCount" @switch="openPanelDirect" @close="activePanel = null" @sendMessage="sendMessage"
          @update:newMessage="newMessage = $event" />
      </transition>
    </main>
  </div>
</template>

<script lang="ts" setup>
import { computed } from "vue";
import { useCallStore } from "@/store/modules/call";
import { useUserStore } from "@/store/modules/user";
import { useSystemClose } from "@/hooks/useSystem";
import useMeeting, { type MeetingPanel } from "./services/useMeeting";
import MeetingHeader from "./components/MeetingHeader.vue";
import VideoStage from "./components/VideoStage.vue";
import ControlsBar from "./components/ControlsBar.vue";
import SidePanel from "./components/SidePanel.vue";

const callStore = useCallStore();
const userStore = useUserStore();
const { currPlatform } = useSystemClose();
const isMacPlatform = computed(() => currPlatform === "macos" || currPlatform === "ios");

const {
  currUserId,
  participantsMap,
  orderedParticipants,
  messages,
  newMessage,
  unreadCount,
  activePanel,
  layout,
  pinnedId,
  spotlightId,
  levels,
  speaking,
  connectionState,
  elapsedLabel,
  isFullscreen,
  showControls,
  isMuted,
  isVideoOff,
  isScreenSharing,
  setRef,
  onUserActivity,
  onUserEnter,
  onUserLeave,
  onControlsEnter,
  onControlsLeave,
  toggleMute,
  toggleVideo,
  toggleScreen,
  toggleLayout,
  togglePin,
  toggleFullscreen,
  openPanel,
  sendMessage,
  handUp
} = useMeeting({ callStore, userStore });

/** 面板内的 Tab 切换：直接切到目标 Tab，而不是 openPanel 的"再点一次收起"语义。 */
function openPanelDirect(panel: Exclude<MeetingPanel, null>) {
  if (activePanel.value !== panel) openPanel(panel);
}
</script>

<style lang="scss" scoped>
.meeting {
  width: 100%;
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: #101114;
  color: #e8eaed;
  overflow: hidden;
  box-sizing: border-box;
}

.meeting__body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
}

.meeting__stage {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}

/* 控制栏淡入淡出（自动隐藏） */
.controls-fade-enter-active,
.controls-fade-leave-active {
  transition: opacity 200ms ease, transform 200ms ease;
}

.controls-fade-enter-from,
.controls-fade-leave-to {
  opacity: 0;
  transform: translate(-50%, 12px);
}

/* 侧栏滑入 */
.panel-slide-enter-active,
.panel-slide-leave-active {
  transition: transform 220ms ease, opacity 220ms ease;
}

.panel-slide-enter-from,
.panel-slide-leave-to {
  transform: translateX(16px);
  opacity: 0;
}
</style>
