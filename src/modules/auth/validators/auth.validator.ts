import { z } from "zod";

const email = z
  .string({ error: "Email is required" })
  .trim()
  .toLowerCase()
  .pipe(z.email("Must be a valid email address").max(254));

// Upper bound stops multi-megabyte passwords from being fed to scrypt (CPU DoS).
const newPassword = z
  .string({ error: "Password is required" })
  .min(8, "Password must be at least 8 characters")
  .max(128, "Password must be at most 128 characters");

export const registerSchema = z.object({
  body: z.object({ email, password: newPassword }),
});

export const loginSchema = z.object({
  body: z.object({
    email,
    password: z.string({ error: "Password is required" }).min(1).max(128),
  }),
});

export const changePasswordSchema = z.object({
  body: z
    .object({
      currentPassword: z.string().min(1).max(128),
      newPassword,
    })
    .refine((b) => b.currentPassword !== b.newPassword, {
      message: "New password must differ from the current password",
      path: ["newPassword"],
    }),
});

/** Tokens from emailed links: base64url of 32 bytes is 43 chars; anything else is rejected early. */
const linkToken = z.string().regex(/^[\w-]{43}$/, "Invalid or expired link");

export const passwordResetRequestSchema = z.object({ body: z.object({ email }) });
export const passwordResetSchema = z.object({ body: z.object({ token: linkToken, newPassword }) });
export const verifyEmailSchema = z.object({ body: z.object({ token: linkToken }) });

export type RegisterInput = z.infer<typeof registerSchema>["body"];
export type LoginInput = z.infer<typeof loginSchema>["body"];
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>["body"];
