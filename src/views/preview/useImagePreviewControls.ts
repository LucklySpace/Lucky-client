import { computed, ref } from "vue";

export interface ImagePreviewControlOptions {
  minScale?: number;
  maxScale?: number;
  zoomStep?: number;
}

const toFiniteNumber = (value: number | undefined, fallback: number) => {
  return Number.isFinite(value) ? Number(value) : fallback;
};

export const useImagePreviewControls = (options: ImagePreviewControlOptions = {}) => {
  // 防御性归一：即使调用方把上下限传反，也保证 minScale < maxScale，
  // 避免 scale=1 时 isMinScale 与 isMaxScale 同时为真导致放大缩小按钮双双禁用。
  const boundA = toFiniteNumber(options.minScale, 0.5);
  const boundB = toFiniteNumber(options.maxScale, 5);
  const minScale = Math.min(boundA, boundB);
  const maxScale = Math.max(boundA, boundB);
  const zoomStep = Math.abs(toFiniteNumber(options.zoomStep, 0.1)) || 0.1;

  const scale = ref(1);
  const rotation = ref(0);
  const translateX = ref(0);
  const translateY = ref(0);
  const dragging = ref(false);

  let dragStartX = 0;
  let dragStartY = 0;
  let dragOriginX = 0;
  let dragOriginY = 0;

  const isMinScale = computed(() => scale.value <= minScale);
  const isMaxScale = computed(() => scale.value >= maxScale);
  const transformStyle = computed(() => ({
    transform: `translate(-50%, -50%) translate(${translateX.value}px, ${translateY.value}px) scale(${scale.value}) rotate(${rotation.value}deg)`
  }));

  const zoomIn = () => {
    if (isMaxScale.value) return false;
    scale.value = Math.min(maxScale, Number((scale.value + zoomStep).toFixed(2)));
    return true;
  };

  const zoomOut = () => {
    if (isMinScale.value) return false;
    scale.value = Math.max(minScale, Number((scale.value - zoomStep).toFixed(2)));
    return true;
  };

  const rotateLeft = () => {
    rotation.value = (rotation.value - 90) % 360;
  };

  const rotateRight = () => {
    rotation.value = (rotation.value + 90) % 360;
  };

  const startDrag = (clientX: number, clientY: number) => {
    dragging.value = true;
    dragStartX = clientX;
    dragStartY = clientY;
    dragOriginX = translateX.value;
    dragOriginY = translateY.value;
  };

  const moveDrag = (clientX: number, clientY: number) => {
    if (!dragging.value) return;
    translateX.value = dragOriginX + clientX - dragStartX;
    translateY.value = dragOriginY + clientY - dragStartY;
  };

  const endDrag = () => {
    dragging.value = false;
  };

  const reset = () => {
    scale.value = 1;
    rotation.value = 0;
    translateX.value = 0;
    translateY.value = 0;
    dragging.value = false;
  };

  return {
    scale,
    rotation,
    translateX,
    translateY,
    dragging,
    isMinScale,
    isMaxScale,
    transformStyle,
    zoomIn,
    zoomOut,
    rotateLeft,
    rotateRight,
    startDrag,
    moveDrag,
    endDrag,
    reset
  };
};
