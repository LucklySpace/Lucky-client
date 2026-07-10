// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DirectiveBinding } from "vue";
import { vContextMenu } from "./index";

type MenuOptions = {
  options: Array<{ label: string; value: string }>;
  callback: (value: string) => void;
  beforeShow?: () => void;
};

const bind = (value: MenuOptions) => ({ value }) as DirectiveBinding<MenuOptions>;

const menuEl = () => document.querySelector<HTMLElement>(".context-menu");
const menuItems = () => Array.from(document.querySelectorAll<HTMLElement>(".context-menu .menu-item"));

/** 在目标元素上触发右键，弹出菜单 */
const openMenu = (el: HTMLElement) => {
  el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
};

/** 点击菜单项（冒泡到 .context-menu 上的委托监听器） */
const clickItem = (item: HTMLElement) => {
  item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
};

describe("v-context-menu 指令", () => {
  let el: HTMLElement;
  let callback: ReturnType<typeof vi.fn>;
  let beforeShow: ReturnType<typeof vi.fn>;

  // 指令的菜单 DOM 是模块级单例（initMenu 只跑一次并 append 到 body），
  // 故不能清空 body——否则单例句柄指向游离节点，后续用例查不到菜单。
  beforeEach(() => {
    el = document.createElement("div");
    document.body.appendChild(el);

    callback = vi.fn();
    beforeShow = vi.fn();

    vContextMenu.mounted(
      el,
      bind({
        options: [
          { label: "回复", value: "reply" },
          { label: "删除", value: "delete" },
        ],
        callback,
        beforeShow,
      })
    );
  });

  afterEach(() => {
    vContextMenu.unmounted(el);
    el.remove();
    // 触发全局 click（目标在菜单外）以收起可能残留的菜单，隔离用例
    document.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

  it("右键时调用 beforeShow 并按 options 渲染菜单项", () => {
    openMenu(el);

    expect(beforeShow).toHaveBeenCalledOnce();
    expect(menuEl()?.style.display).toBe("block");
    expect(menuItems().map(i => i.textContent)).toEqual(["回复", "删除"]);
    expect(menuItems().map(i => i.dataset.value)).toEqual(["reply", "delete"]);
  });

  // 回归：handleMenuClick 里 hideMenu() 会把 currentCallback 置空，
  // 若先 hideMenu() 再调用 currentCallback，点击任何菜单项都静默无反应。
  it("点击菜单项必须触发回调，并带上该项的 value", () => {
    openMenu(el);
    clickItem(menuItems()[0]);

    expect(callback).toHaveBeenCalledExactlyOnceWith("reply");
  });

  it("点击后菜单隐藏", () => {
    openMenu(el);
    clickItem(menuItems()[1]);

    expect(callback).toHaveBeenCalledExactlyOnceWith("delete");
    expect(menuEl()?.style.display).toBe("none");
  });

  it("菜单隐藏后再点击（无当前回调）不应重复触发", () => {
    openMenu(el);
    const [firstItem] = menuItems();
    clickItem(firstItem);
    expect(callback).toHaveBeenCalledTimes(1);

    // 菜单已隐藏、currentCallback 已清空；再次点击残留的 DOM 节点不应再触发
    clickItem(firstItem);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it("每次右键都取当前 binding 的 options / callback（多次打开互不串台）", () => {
    openMenu(el);
    clickItem(menuItems()[0]);
    expect(callback).toHaveBeenCalledExactlyOnceWith("reply");

    openMenu(el);
    clickItem(menuItems()[1]);
    expect(callback).toHaveBeenCalledTimes(2);
    expect(callback).toHaveBeenLastCalledWith("delete");
  });

  it("unmounted 后右键不再弹出菜单", () => {
    vContextMenu.unmounted(el);
    openMenu(el);

    expect(beforeShow).not.toHaveBeenCalled();
  });
});
