import type { Message } from './messages.ts';

/**
 * Sends a message without waiting for an answer.
 * It's fine if nobody listens, such as when no Tubarium page is open.
 */
export async function tell(msg: Message): Promise<void> {
  try {
    await browser.runtime.sendMessage(msg);
  } catch {
    // Nobody was listening.
  }
}
