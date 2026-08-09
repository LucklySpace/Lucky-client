<template>
  <div
    :id="`message-${message.messageId}`"
    v-memo="[message.messageId, message.isOwner]"
    :class="['bubble', message.type, { owner: message.isOwner }]"
    class="message-bubble location-bubble"
    @click="openViewer">
    <div class="loc-card">
      <div class="loc-title">{{ body.title }}</div>
      <div class="loc-address">{{ body.address }}</div>
      <div class="loc-map">
        <img
          v-if="!staticFailed && staticUrl"
          :src="staticUrl"
          :alt="body.title"
          loading="lazy"
          decoding="async"
          @error="staticFailed = true" />
        <!-- 供应商无静态图能力(404)时的占位:定位图钉 -->
        <div v-else class="loc-fallback">
          <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.6">
            <path d="M12 21s-7-5.5-7-11a7 7 0 1 1 14 0c0 5.5-7 11-7 11Z" />
            <circle cx="12" cy="10" r="2.6" />
          </svg>
        </div>
      </div>
    </div>
  </div>
  <LocationViewer v-if="viewerVisible" :location="viewerLocation" @close="viewerVisible = false" />
</template>

<script lang="ts" setup>
import api from "@/api";
import LocationViewer from "@/components/Map/LocationViewer.vue";
import { computed, ref } from "vue";

type LocationBody = {
  title?: string;
  address?: string;
  latitude?: number;
  longitude?: number;
};

type MessageItem = {
  messageId: string;
  messageBody?: LocationBody;
  isOwner?: boolean;
  type?: string;
};

const props = defineProps<{ message: MessageItem }>();

const body = computed(() => ({
  title: props.message.messageBody?.title ?? "",
  address: props.message.messageBody?.address ?? "",
  latitude: props.message.messageBody?.latitude,
  longitude: props.message.messageBody?.longitude
}));

const staticFailed = ref(false);
const viewerVisible = ref(false);

const staticUrl = computed(() =>
  body.value.latitude != null && body.value.longitude != null
    ? api.LbsStaticMapUrl(body.value.latitude, body.value.longitude)
    : "");

const viewerLocation = computed(() => ({
  title: body.value.title,
  address: body.value.address,
  latitude: body.value.latitude ?? 0,
  longitude: body.value.longitude ?? 0
}));

const openViewer = () => {
  if (body.value.latitude != null && body.value.longitude != null) {
    viewerVisible.value = true;
  }
};
</script>

<style lang="scss" scoped>
.location-bubble {
  cursor: pointer;
  padding: 0;
  overflow: hidden;

  .loc-card {
    width: 240px;
    background: var(--el-bg-color, #fff);
    border-radius: 8px;
    overflow: hidden;
  }

  .loc-title {
    font-size: 14px;
    font-weight: 600;
    padding: 8px 10px 2px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .loc-address {
    font-size: 11px;
    color: var(--el-text-color-secondary, #909399);
    padding: 0 10px 6px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .loc-map {
    height: 110px;
    background: var(--el-fill-color-light, #f5f7fa);

    img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }

    .loc-fallback {
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--el-color-primary, #409eff);
    }
  }
}
</style>
