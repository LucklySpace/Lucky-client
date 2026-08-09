import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { onBeforeUnmount, shallowRef } from "vue";

/**
 * Leaflet 地图组合式:OSM 瓦片渲染(免 key;POI/地址数据走后端高德,渲染与数据分离)。
 *
 * marker 一律用 divIcon 自绘图钉——Leaflet 默认 marker-icon.png 在 Vite 打包后
 * 资产路径失效是知名坑,divIcon 无外部资产,主题色随 CSS 变量。
 */
export function useLeaflet() {
  const map = shallowRef<L.Map | null>(null);

  const pinIcon = (color = "#409eff", size = 30) =>
    L.divIcon({
      className: "lucky-map-pin",
      html: `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="${color}" stroke="#fff" stroke-width="1">
        <path d="M12 22s-7-5.8-7-11.2A7 7 0 1 1 19 10.8C19 16.2 12 22 12 22Z"/><circle cx="12" cy="10.5" r="2.8" fill="#fff"/></svg>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size]
    });

  const init = (el: HTMLElement, lat: number, lng: number, zoom = 16) => {
    const instance = L.map(el, { attributionControl: false, zoomControl: false }).setView([lat, lng], zoom);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19
    }).addTo(instance);
    // OSM 署名要求:保留紧凑 attribution
    L.control.attribution({ prefix: false }).addAttribution("© OpenStreetMap").addTo(instance);
    map.value = instance;
    return instance;
  };

  onBeforeUnmount(() => {
    map.value?.remove();
    map.value = null;
  });

  return { map, init, pinIcon };
}
