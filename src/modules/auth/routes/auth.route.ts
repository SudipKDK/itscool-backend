import { Router } from 'express';
import { redisLimiter } from '../../../lib/rateLimit.js';
import { validate } from '../../../middleware/validate.middleware.js';
import { requireAuth } from '../../../middleware/auth/requireAuth.js';
import { registerSchema, loginSchema, changePasswordSchema, passwordResetRequestSchema, passwordResetSchema, verifyEmailSchema } from '../validators/auth.validator.js';
import * as security from '../services/accountSecurity.service.js';
import { send } from '../../../utils/response.js';
import * as authController from '../controllers/auth.controller.js';
import { env } from '../../../config/env.js';

const authRouter = Router();

// Brute-force protection on credential endpoints (on top of the global /api limiter), per IP,
// shared across instances via Redis. Per-account lockout lives in accountSecurity.service.
const limits = {
  windowMs: 15 * 60_000,
  limit: env.NODE_ENV === 'test' ? 1_000 : 20,
  message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many attempts, try again later' } },
};
const credentialLimiter = redisLimiter('credentials', limits, { memoryFallback: true });
// Only failed sign-ins count: a whole school signs in from one IP (its Wi-Fi), and counting
// successes would lock everyone out after the 20th login of the morning.
const loginLimiter = redisLimiter('login', { ...limits, skipSuccessfulRequests: true }, { memoryFallback: true });

authRouter.post('/register', credentialLimiter, validate(registerSchema), authController.registerHandler);
authRouter.post('/login', loginLimiter, validate(loginSchema), authController.loginHandler);
authRouter.post('/refresh', authController.refreshHandler);
authRouter.post('/logout', authController.logoutHandler);
authRouter.post('/logout-all', requireAuth, authController.logoutAllHandler);
authRouter.post(
  '/change-password',
  credentialLimiter,
  requireAuth,
  validate(changePasswordSchema),
  authController.changePasswordHandler
);
authRouter.get('/me', requireAuth, authController.getMeHandler);

// Always 202 with the same body: whether the email has an account is never revealed.
authRouter.post('/password-reset/request', credentialLimiter, validate(passwordResetRequestSchema), async (req, res) => {
  await security.requestPasswordReset(req.body.email);
  send(res, { message: 'If that email has an account, a reset link is on its way.' }, 202);
});
authRouter.post('/password-reset', credentialLimiter, validate(passwordResetSchema), async (req, res) => {
  await security.resetPassword(req.body.token, req.body.newPassword);
  send(res, { message: 'Password changed. Sign in with your new password.' });
});
authRouter.post('/verify-email/request', credentialLimiter, requireAuth, async (req, res) =>
  send(res, await security.sendVerification(req.user!.id), 202));
authRouter.post('/verify-email', credentialLimiter, validate(verifyEmailSchema), async (req, res) => {
  await security.verifyEmail(req.body.token);
  send(res, { message: 'Email confirmed.' });
});
authRouter.get('/login-history', requireAuth, async (req, res) => send(res, await security.loginHistory(req.user!.id)));

export { authRouter };
