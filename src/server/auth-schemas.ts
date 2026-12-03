// Request bodies of the auth routes (SPEC §5.6). Anything else is a 400.

import { z } from "zod";

export const DemoLoginBody = z.strictObject({
  persona: z.enum(["a", "b", "c", "operator"]),
});
export type DemoLoginBody = z.infer<typeof DemoLoginBody>;

export const LogoutBody = z.strictObject({
  role: z.enum(["customer", "operator"]),
});
export type LogoutBody = z.infer<typeof LogoutBody>;
