<template>
  <el-dialog
    :model-value="true"
    :title="location.title"
    width="640px"
    class="location-viewer"
    append-to-body
    destroy-on-close
    @close="emit('close')">
    <div ref="mapEl" class="viewer-map"></div>
    <div class="viewer-footer">
      <div class="viewer-address">{{ location.address }}</div>
      <el-button size="small" type="primary" @click="navigate">{{ t("components.map.navigate") }}</el-button>
    </div>
  </el-dialog>
</template>

<script lang="ts" setup>
import { useLeaflet } from "@/components/Map/useLeaflet";
import L from "leaflet";
import { nextTick, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";

const props = defineProps<{
  location: { title: string; address: string; latitude: number; longitude: number };
}>();
const emit = defineEmits<{ (e: "close"): void }>();

const { t } = useI18n();
const mapEl = ref<HTMLElement>();
const { init, pinIcon } = useLeaflet();

onMounted(async () => {
  await nextTick();
  if (!mapEl.value) return;
  const map = init(mapEl.value, props.location.latitude, props.location.longitude, 16);
  L.marker([props.location.latitude, props.location.longitude], { icon: pinIcon() }).addTo(map);
});

/** 导航:交给系统默认浏览器打开高德 web 导航(移动端会拉起 App;无 key 需求) */
const navigate = () => {
  const { latitude, longitude, title } = props.location;
  const url = `https://uri.amap.com/marker?position=${longitude},${latitude}&name=${encodeURIComponent(title || "位置")}`;
  window.open(url, "_blank");
};
</script>

<style lang="scss" scoped>
.viewer-map {
  height: 380px;
  border-radius: 6px;
  overflow: hidden;
}

.viewer-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;

  .viewer-address {
    font-size: 12px;
    color: var(--el-text-color-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}
</style>
