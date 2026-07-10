<template>
  <div class="chat-item no-select">
    <Avatar :avatar="data.avatar" :name="data.name" :width="42" :borderRadius="8" />
    <div class="content">
      <div class="info">
        <div class="username">{{ data.name }}</div>
        <div v-if="data.messageTime" class="time">
          {{ useFriendlyTime(data.messageTime, "yy-MM-dd hh:mm", true) }}
        </div>
      </div>
      <div class="message">
        <span v-html="data.messageBody?.text || ''"></span>
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
// import { useFriendlyTime } from "@/utils/Date";
import { useTimeFormat } from "@/hooks/useTimeFormat";
import Avatar from "@/components/Avatar/index.vue";

const { useFriendlyTime } = useTimeFormat();
defineProps({
  data: {
    type: Object,
    default: function () {
      return {};
    }
  }
});
</script>

<style lang="scss" scoped>
.chat-item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 54px;
  padding: 6px 4px;
  border-bottom: 1px solid #f0f2f5;
  box-sizing: border-box;
  cursor: pointer;
  transition: background-color 0.12s ease;

  &:active {
    background-color: #f2f7ff;
  }

  &:hover {
    background-color: #f7f9fc;
  }

  .content {
    flex: 1;
    min-width: 0;

    .message {
      display: block;
      width: 100%;
      margin-top: 3px;
      font-size: 14px;
      line-height: 19px;
      color: #66717f;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    // .message-mention {
    //     margin-right: 1px;
    //     /* 可以添加一些间距 */
    // }

    .info {
      display: flex;
      align-items: center;
      gap: 12px;
      width: 100%;

      .username {
        flex: 1;
        min-width: 0;
        font-size: 14px;
        font-weight: 500;
        color: #202935;
        text-align: left;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .time {
        flex: 0 0 auto;
        font-size: 12px;
        color: #9aa3ad;
      }
    }
  }
}

// .avatar-unread{
// }</style>
