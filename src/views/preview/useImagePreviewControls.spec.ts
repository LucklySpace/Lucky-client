import { describe, expect, it } from "vitest";
import { useImagePreviewControls } from "./useImagePreviewControls";

describe("useImagePreviewControls", () => {
  it("zooms within configured bounds", () => {
    const controls = useImagePreviewControls({ minScale: 0.8, maxScale: 1.2, zoomStep: 0.1 });

    expect(controls.zoomIn()).toBe(true);
    expect(controls.scale.value).toBe(1.1);
    expect(controls.zoomIn()).toBe(true);
    expect(controls.scale.value).toBe(1.2);
    expect(controls.zoomIn()).toBe(false);
    expect(controls.isMaxScale.value).toBe(true);

    expect(controls.zoomOut()).toBe(true);
    expect(controls.scale.value).toBe(1.1);
    expect(controls.zoomOut()).toBe(true);
    expect(controls.zoomOut()).toBe(true);
    expect(controls.zoomOut()).toBe(true);
    expect(controls.scale.value).toBe(0.8);
    expect(controls.zoomOut()).toBe(false);
    expect(controls.isMinScale.value).toBe(true);
  });

  it("rotates and resets the image state", () => {
    const controls = useImagePreviewControls();

    controls.zoomIn();
    controls.rotateLeft();
    controls.startDrag(10, 10);
    controls.moveDrag(30, 45);

    expect(controls.scale.value).toBe(1.1);
    expect(controls.rotation.value).toBe(-90);
    expect(controls.translateX.value).toBe(20);
    expect(controls.translateY.value).toBe(35);

    controls.rotateRight();
    expect(controls.rotation.value).toBe(0);

    controls.reset();
    expect(controls.scale.value).toBe(1);
    expect(controls.rotation.value).toBe(0);
    expect(controls.translateX.value).toBe(0);
    expect(controls.translateY.value).toBe(0);
    expect(controls.dragging.value).toBe(false);
  });

  it("exposes stable transform style for the preview image", () => {
    const controls = useImagePreviewControls();

    controls.startDrag(100, 100);
    controls.moveDrag(130, 90);
    controls.zoomIn();
    controls.rotateRight();

    expect(controls.transformStyle.value.transform).toBe(
      "translate(-50%, -50%) translate(30px, -10px) scale(1.1) rotate(90deg)"
    );
  });
});
