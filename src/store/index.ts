import { logger } from "@/hooks/useLogger";
import piniaSyncWindows from "@/store/plugins/piniaStoreSync";
import { boot } from "@/utils/logMessage";
import { createPinia } from "pinia";
import { createPersistedState } from "pinia-plugin-persistedstate";

const pinia = createPinia();

const persistRestoreStartedAt = new Map<string, number>();

pinia.use(
  createPersistedState({
    beforeRestore(ctx) {
      persistRestoreStartedAt.set(ctx.store.$id, performance.now());
      logger.debug("pinia-persist", boot.start(`「${ctx.store.$id}」状态恢复`));
    },
    afterRestore(ctx) {
      const t0 = persistRestoreStartedAt.get(ctx.store.$id);
      persistRestoreStartedAt.delete(ctx.store.$id);
      const ms = t0 != null ? Math.round(performance.now() - t0) : undefined;
      logger.debug("pinia-persist", boot.done(`「${ctx.store.$id}」状态恢复`, ms));
    },
  })
);

pinia.use(({ store }) => {
  logger.debug("pinia", boot.done(`「${store.$id}」模块加载`));
});

pinia.use(piniaSyncWindows);

export default pinia;
