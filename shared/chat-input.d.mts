type Source = { title: string; body: string };
export function legacyChatInput(text: string, files: Source[], instructions?: string): string;
export function chatInput(
  id: string, text: string, files: Source[], instructions?: string,
): string;
export function userMessage(turnId: string, input: string): {
  turnId: string; role: 'user'; text: string; files?: string[];
};
