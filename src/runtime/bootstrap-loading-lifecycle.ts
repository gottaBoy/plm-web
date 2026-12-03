import type { App, Plugin } from 'vue';
import { nextTick } from 'vue';

/** Release the bootstrap cover only after the mounted app has a settled initial route. */
export function createBootstrapLoadingLifecycle(): {
  plugin: Plugin;
  ready: () => Promise<void>;
} {
  let host: App | undefined;
  return {
    plugin: {
      install(app: App): void {
        host ??= app;
      },
    },
    async ready(): Promise<void> {
      const router = host?.config.globalProperties.$router;
      if (!router || typeof router.isReady !== 'function') {
        throw new Error('PLM bootstrap did not install its router');
      }
      await router.isReady();
      await nextTick();
      ibiz.util.hiddenAppLoading();
    },
  };
}
