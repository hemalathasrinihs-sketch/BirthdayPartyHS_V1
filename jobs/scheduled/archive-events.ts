import { archiveDueEvents } from "@/modules/events/events.service";

/** Scheduled entry point; configure the platform scheduler to invoke this handler. */
export async function handler() {
  return archiveDueEvents();
}
