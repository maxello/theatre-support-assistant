// Model abstraction: the Anthropic adapter and the stub implement it.

import type {
  Message,
  MessageCreateParamsBase,
  Usage,
} from "@anthropic-ai/sdk/resources/messages";

export type ModelRequest = Omit<MessageCreateParamsBase, "stream">;

export interface ModelCallOptions {
  signal: AbortSignal;
  onTextDelta: (text: string) => void;
  // The call's cumulative usage so far: on message_start, then on every
  // message_delta (US-9a). Not called if no message_start arrived.
  onUsage?: (usage: Usage) => void;
}

export interface ChatModel {
  stream(request: ModelRequest, options: ModelCallOptions): Promise<Message>;
}
