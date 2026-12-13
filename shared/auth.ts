import { z } from "zod";

export const MAX_PASSPHRASE_LENGTH = 1024;

export const LoginRequestSchema = z.object({
  passphrase: z
    .string()
    .min(1, "Passphrase is required.")
    .max(MAX_PASSPHRASE_LENGTH, "Passphrase is too long."),
});

export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export interface AuthStatusResponse {
  authenticated: boolean;
  mode: "owner" | null;
  configured: boolean;
}

export interface LoginSuccessResponse {
  authenticated: true;
  mode: "owner";
}
