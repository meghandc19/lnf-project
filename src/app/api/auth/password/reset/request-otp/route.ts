import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import { indianPhoneSchema, normalizeIndianPhone } from "@/lib/validation/common";
import { checkRateLimit, hashRateLimitKey, rateLimitResponse } from "@/lib/security/rate-limit";
import { isSameOriginRequest } from "@/lib/security/same-origin";
import { acquirePasswordResetAdvisoryLock } from "@/lib/auth/password-reset-advisory-lock";
import {
  passwordResetFailureDiagnostic,
  type PasswordResetDatabaseOperation,
} from "@/lib/auth/password-reset-diagnostics";

export async function POST(request: Request) {
  let databaseOperation: PasswordResetDatabaseOperation = "request.pre-database";
  try {
    if (!isSameOriginRequest(request)) {
      return Response.json(
        { error: "ORIGIN_NOT_ALLOWED", message: "This password reset request is not allowed." },
        { status: 403 },
      );
    }

    const ip = request.headers.get("x-forwarded-for") || "unknown-ip";
    const ipLimit = checkRateLimit(hashRateLimitKey("pwd-reset-request-ip", ip), 10, 60 * 60 * 1000);
    if (!ipLimit.allowed) return rateLimitResponse(ipLimit.retryAfterMs);

    const body = (await request.json().catch(() => null)) as { phoneNumber?: unknown } | null;
    const parsed = indianPhoneSchema.safeParse(body?.phoneNumber);
    if (!parsed.success) {
      return Response.json(
        { error: "INVALID_PHONE_NUMBER", message: "Enter a valid 10-digit Indian mobile number." },
        { status: 400 },
      );
    }

    const normalizedPhone = normalizeIndianPhone(parsed.data);

    const cooldown = checkRateLimit(hashRateLimitKey("otp-send-cooldown", normalizedPhone), 1, 30 * 1000);
    if (!cooldown.allowed) return rateLimitResponse(cooldown.retryAfterMs);

    const phoneHourlyLimit = checkRateLimit(
      hashRateLimitKey("pwd-reset-send-phone", normalizedPhone),
      3,
      60 * 60 * 1000,
    );
    if (!phoneHourlyLimit.allowed) return rateLimitResponse(phoneHourlyLimit.retryAfterMs);

    const rateLimitKey = `pwd-reset-limit:${normalizedPhone}`;
    const nowMs = BigInt(Date.now());
    const windowMs = BigInt(24 * 60 * 60 * 1000);

    type PreCheckResult =
      | { status: "RATE_LIMITED"; retryAfterSeconds: number }
      | { status: "PHONE_NOT_REGISTERED" }
      | { status: "ACCOUNT_BANNED" }
      | { status: "ALLOWED"; resetToken: string };

    const preCheck: PreCheckResult = await prisma.$transaction(async (tx) => {
      databaseOperation = "transaction.advisory-lock";
      await acquirePasswordResetAdvisoryLock(tx, rateLimitKey);

      databaseOperation = "transaction.rate-limit-read";
      const existingLimit = await tx.rateLimit.findUnique({
        where: { key: rateLimitKey },
      });

      if (existingLimit && nowMs - existingLimit.lastRequest < windowMs) {
        const retryAfterMs = Number(windowMs - (nowMs - existingLimit.lastRequest));
        const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
        databaseOperation = "transaction.commit";
        return { status: "RATE_LIMITED", retryAfterSeconds } as const;
      }

      databaseOperation = "transaction.user-read";
      const user = await tx.user.findFirst({
        where: { phoneNumber: { in: [normalizedPhone, `+91${normalizedPhone}`] } },
        select: { id: true, status: true },
      });

      if (!user || user.status === "DELETED") {
        databaseOperation = "transaction.commit";
        return { status: "PHONE_NOT_REGISTERED" } as const;
      }

      if (user.status === "BANNED") {
        databaseOperation = "transaction.commit";
        return { status: "ACCOUNT_BANNED" } as const;
      }

      const resetToken = crypto.randomBytes(32).toString("hex");

      databaseOperation = "transaction.intent-delete";
      await tx.verification.deleteMany({
        where: { identifier: `pwd-reset-intent:${normalizedPhone}` },
      });

      databaseOperation = "transaction.intent-create";
      await tx.verification.create({
        data: {
          identifier: `pwd-reset-intent:${normalizedPhone}`,
          value: JSON.stringify({
            purpose: "password-reset",
            resetToken,
            otpVerified: false,
            createdAt: Date.now(),
            lastSentAt: Date.now(),
          }),
          expiresAt: new Date(Date.now() + 15 * 60 * 1000),
        },
      });

      databaseOperation = "transaction.commit";
      return { status: "ALLOWED", resetToken } as const;
    });

    if (preCheck.status === "RATE_LIMITED") {
      return Response.json(
        {
          error: "RATE_LIMIT_EXCEEDED",
          message: "You can only complete one password reset every 24 hours. Please try again later.",
        },
        {
          status: 429,
          headers: { "Retry-After": String(preCheck.retryAfterSeconds) },
        },
      );
    }

    if (preCheck.status === "PHONE_NOT_REGISTERED") {
      return Response.json(
        {
          ok: false,
          error: "PHONE_NOT_REGISTERED",
          message: "No account was found with this phone number. Check the number or create an account.",
        },
        { status: 404 },
      );
    }

    if (preCheck.status === "ACCOUNT_BANNED") {
      return Response.json(
        {
          ok: false,
          error: "ACCOUNT_UNAVAILABLE",
          message: "This account is not permitted to reset its password.",
        },
        { status: 403 },
      );
    }

    return Response.json({
      ok: true,
      message: "A verification code has been sent to your registered phone number.",
      resetToken: preCheck.resetToken,
    });
  } catch (error) {
    console.error(
      "Password reset OTP request failed",
      passwordResetFailureDiagnostic(databaseOperation, error),
    );
    return Response.json(
      {
        ok: false,
        error: "INTERNAL_SERVER_ERROR",
        message: "An unexpected server error occurred.",
      },
      { status: 500 },
    );
  }
}
