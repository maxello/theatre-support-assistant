// Model abstraction: the Anthropic adapter and the stub implement it.

import type {
  Message,
  MessageCreateParamsBase,
} from "@anthropic-ai/sdk/resources/messages";

export type ModelRequest = Omit<MessageCreateParamsBase, "stream">;

export interface ModelCallOptions {
  signal: AbortSignal;
  onTextDelta: (text: string) => void;
}

export interface ChatModel {
  stream(request: ModelRequest, options: ModelCallOptions): Promise<Message>;
}
