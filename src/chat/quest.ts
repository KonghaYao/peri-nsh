import type { Message } from "../domain";

// Labels only. Never use a shortened turn id to address a session or a task.
export const questId = (turnId: string) => "q_" + turnId.replace(/^turn_input_/, "").slice(-8);

type Quest = { input: Message; reply?: Message };

// Preserve the original list indices used by Mini search, pagination and
// scroll anchors. A page can begin with a reply, so never pair by row parity.
export function questRows(messages: Message[]) {
  const rows = new Map<Message, Quest>();
  let group: Quest | undefined;
  for (const message of messages) {
    if (message.role === "user") {
      group = { input: message };
    } else if (group && group.input.turnId === message.turnId) {
      group.reply = message;
    } else {
      group = undefined;
    }
    if (group) rows.set(message, group);
  }
  return rows;
}
