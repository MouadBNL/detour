import { defineBackground } from "wxt/utils/define-background";
import { RECONCILE_ALARM_NAME } from "../lib/alarms.adapter.ts";
import { createBackgroundController } from "../lib/background-controller.ts";
import { readClock } from "../lib/clock.ts";
import { registerBackgroundListeners } from "../lib/runtime.adapter.ts";
import { requestPersistentStorage } from "../lib/storage-persistence.adapter.ts";

export default defineBackground(() => {
  const controller = createBackgroundController(indexedDB);

  async function runReconcile(trigger: string): Promise<void> {
    const result = await controller.reconcile(readClock());
    if (result.ok) {
      const { status } = result.value;
      console.info(
        `Detour reconciled (${trigger}): dynamic=${String(status.dynamicRuleCount)} session=${String(status.sessionRuleCount)} database=${status.database}`,
      );
      return;
    }
    console.warn(`Detour reconcile failed (${trigger}): ${result.error.type}`, result.error);
  }

  registerBackgroundListeners({
    onLifecycleTrigger: runReconcile,
    onAlarm: async (alarmName) => {
      if (alarmName !== RECONCILE_ALARM_NAME) return;
      await runReconcile(`alarm:${alarmName}`);
    },
    onMessage: (message, sender) => controller.handleMessage(message, sender, readClock()),
  });

  void requestPersistentStorage();
  void runReconcile("worker-init");
});
