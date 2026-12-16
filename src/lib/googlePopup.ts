import {
  COOKIE_SESSION_TOKEN,
  exchangeNativeGoogleSession,
  fetchCurrentSession,
  getGoogleAuthUrl,
  requestGoogleNativeLinkChallenge,
} from '../api';
import type {NativeGoogleAuthResultPayload, UserProfile} from '../types';

export function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
}

export function isOfficialAndroidApp(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean(window.NexinAndroid?.isOfficialApp?.());
  } catch {
    return false;
  }
}

export function formatNativeAuthError(
  baseMessage: string,
  stage?: string,
  errorCode?: string,
): string {
  const cleanMsg = baseMessage.trim() || 'تعذر إتمام المصادقة عبر Google';
  const tags = [stage?.trim(), errorCode?.trim()].filter(
    (part): part is string => Boolean(part),
  );
  if (tags.length === 0) return cleanMsg;
  return `${cleanMsg} [${tags.join(':')}]`;
}

async function runNativeAndroidGoogleAuth(options: {
  intent: 'login' | 'link';
  token?: string | null;
  onSuccess: (user: UserProfile | null) => void | Promise<void>;
  onError: (message: string) => void;
  onFinish?: () => void;
}): Promise<() => void> {
  let active = true;

  const cleanup = () => {
    if (typeof window !== 'undefined') {
      delete window.__nexinOnGoogleAuthResult;
    }
  };

  const finishWithError = (
    message: string,
    stage?: string,
    errorCode?: string,
  ) => {
    if (!active) return;
    active = false;
    cleanup();
    options.onError(formatNativeAuthError(message, stage, errorCode));
    options.onFinish?.();
  };

  const finishCancelled = () => {
    if (!active) return;
    active = false;
    cleanup();
    options.onFinish?.();
  };

  window.__nexinOnGoogleAuthResult = async (
    payload: NativeGoogleAuthResultPayload,
  ) => {
    if (!active) return;
    if (!payload || payload.intent !== options.intent) return;

    if (!payload.success) {
      if (payload.cancelled) {
        finishCancelled();
      } else {
        finishWithError(
          payload.error?.trim() || 'تعذر إتمام المصادقة عبر Google',
          payload.stage,
          payload.errorCode,
        );
      }
      return;
    }

    if (options.intent === 'login') {
      const exchangeCode = payload.exchangeCode?.trim();
      if (!exchangeCode) {
        finishWithError(
          'تعذر استلام رمز الجلسة من التطبيق.',
          'exchange_code',
          'EXCHANGE_EMPTY',
        );
        return;
      }

      let exchangeResult: {ok: boolean; user: UserProfile};
      try {
        exchangeResult = await exchangeNativeGoogleSession(exchangeCode);
      } catch (err) {
        const apiCode =
          err && typeof err === 'object' && 'code' in err && (err as {code?: unknown}).code
            ? String((err as {code?: unknown}).code)
            : '';
        const httpCode =
          err && typeof err === 'object' && 'status' in err
            ? `HTTP_${String((err as {status?: unknown}).status ?? 'ERR')}`
            : 'SESSION_EXCHANGE_ERR';
        finishWithError(
          err instanceof Error && err.message
            ? err.message
            : 'تعذر إنشاء جلسة الدخول عبر Google.',
          'session_exchange',
          apiCode || httpCode,
        );
        return;
      }

      try {
        window.NexinAndroid?.flushCookies?.();
      } catch {
        // Ignore bridge flush error
      }

      let verifiedUser: UserProfile | null = null;
      try {
        const sessionRes = await fetchCurrentSession();
        verifiedUser = sessionRes.user ?? null;
      } catch {
        // Give WebView CookieManager a brief moment to commit HttpOnly cookies and retry once
        await new Promise((resolve) => window.setTimeout(resolve, 150));
        try {
          window.NexinAndroid?.flushCookies?.();
        } catch {
          // Ignore
        }
        try {
          const retryRes = await fetchCurrentSession();
          verifiedUser = retryRes.user ?? null;
        } catch (retryErr) {
          finishWithError(
            retryErr instanceof Error && retryErr.message
              ? retryErr.message
              : 'تعذر تثبيت ملفات تعريف الارتباط للجلسة داخل التطبيق.',
            'session_cookie',
            retryErr && typeof retryErr === 'object' && 'status' in retryErr
              ? `COOKIE_HTTP_${String((retryErr as {status?: unknown}).status ?? 'ERR')}`
              : 'COOKIE_CHECK_FAILED',
          );
          return;
        }
      }

      if (!active) return;
      const finalUser = verifiedUser ?? exchangeResult.user;
      if (!finalUser) {
        finishWithError(
          'تعذر التحقق من الجلسة داخل الموقع بعد تسجيل الدخول عبر Google.',
          'session_cookie',
          'USER_MISSING',
        );
        return;
      }

      active = false;
      cleanup();
      await options.onSuccess(finalUser);
      options.onFinish?.();
      return;
    }

    try {
      const sessionRes = await fetchCurrentSession();
      if (!active) return;
      if (!sessionRes.user?.hasGoogle) {
        finishWithError(
          'لم يتم تأكيد ربط حساب Google على الخادم.',
          'link_verify',
          'LINK_NOT_CONFIRMED',
        );
        return;
      }
      active = false;
      cleanup();
      await options.onSuccess(sessionRes.user);
      options.onFinish?.();
    } catch (err) {
      finishWithError(
        err instanceof Error && err.message
          ? err.message
          : 'تعذر إكمال التحقق من الجلسة داخل الموقع.',
        'link_verify',
        'LINK_SESSION_ERR',
      );
    }
  };

  try {
    let linkTicket = '';
    if (options.intent === 'link') {
      const challenge = await requestGoogleNativeLinkChallenge(
        options.token ?? COOKIE_SESSION_TOKEN,
      );
      linkTicket = challenge.linkTicket;
    }

    if (!active) {
      cleanup();
      return () => {};
    }

    const bridge = window.NexinAndroid;
    if (!bridge?.requestGoogleSignIn) {
      finishWithError('جسر تسجيل الدخول في التطبيق غير متاح.');
      return () => {};
    }

    bridge.requestGoogleSignIn(options.intent, linkTicket);
  } catch (err) {
    finishWithError(
      err instanceof Error && err.message
        ? err.message
        : 'تعذر بدء المصادقة عبر Google',
    );
  }

  return () => {
    active = false;
    cleanup();
  };
}

export async function runGoogleOAuthPopup(options: {
  intent: 'login' | 'link';
  token?: string | null;
  onSuccess: (user: UserProfile | null) => void | Promise<void>;
  onError: (message: string) => void;
  onFinish?: () => void;
}): Promise<() => void> {
  if (
    isOfficialAndroidApp() &&
    typeof window.NexinAndroid?.requestGoogleSignIn === 'function'
  ) {
    return runNativeAndroidGoogleAuth(options);
  }

  let active = true;
  let popup: Window | null = null;
  let pollTimer: number | null = null;

  const cleanup = () => {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    window.removeEventListener('message', handleMessage);
  };

  const finishWithError = (message: string) => {
    if (!active) return;
    active = false;
    cleanup();
    options.onError(message);
    options.onFinish?.();
  };

  const finishWithSuccess = async () => {
    if (!active) return;
    active = false;
    cleanup();
    try {
      const sessionRes = await fetchCurrentSession();
      await options.onSuccess(sessionRes.user);
    } catch {
      if (options.intent === 'link') {
        await options.onSuccess(null);
      } else {
        options.onError(
          'تم التحقق عبر Google ولكن تعذر تحميل الجلسة داخل المتصفح. يرجى السماح بملفات تعريف الارتباط أو المحاولة في نافذة الموقع المباشرة.',
        );
      }
    } finally {
      options.onFinish?.();
    }
  };

  const handleMessage = (event: MessageEvent) => {
    if (!active) return;
    if (!isTrustedOAuthOrigin(event.origin)) return;
    if (!popup || event.source !== popup) return;
    if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
      void finishWithSuccess();
    } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
      finishWithError(
        typeof event.data.error === 'string' && event.data.error
          ? event.data.error
          : 'تعذر إتمام المصادقة عبر Google',
      );
    }
  };

  window.addEventListener('message', handleMessage);

  try {
    const {url} = await getGoogleAuthUrl(
      options.intent,
      options.intent === 'link' ? (options.token ?? COOKIE_SESSION_TOKEN) : undefined,
    );

    if (!active) {
      cleanup();
      return () => {};
    }

    popup = window.open(
      url,
      'nexin_google_oauth',
      'width=520,height=660,menubar=no,toolbar=no,location=yes,status=no',
    );

    if (!popup) {
      finishWithError(
        'تم حظر النافذة المنبثقة من المتصفح، يرجى السماح بالنوافذ المنبثقة لهذا الموقع والمحاولة مجدداً.',
      );
      return () => {};
    }

    pollTimer = window.setInterval(async () => {
      if (!active || !popup) {
        cleanup();
        return;
      }
      if (!popup.closed) return;

      // Popup closed (either user cancelled or COOP severed window.opener)
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }

      if (options.intent === 'login') {
        try {
          const sessionRes = await fetchCurrentSession();
          if (active && sessionRes.user) {
            active = false;
            cleanup();
            await options.onSuccess(sessionRes.user);
            options.onFinish?.();
            return;
          }
        } catch {
          // User closed popup without finishing login
        }
      } else {
        try {
          const sessionRes = await fetchCurrentSession();
          if (active && sessionRes.user?.hasGoogle) {
            active = false;
            cleanup();
            await options.onSuccess(sessionRes.user);
            options.onFinish?.();
            return;
          }
        } catch {
          // Ignore check errors
        }
      }

      if (active) {
        active = false;
        cleanup();
        options.onFinish?.();
      }
    }, 500);
  } catch (err) {
    finishWithError(
      err instanceof Error ? err.message : 'تعذر بدء المصادقة عبر Google',
    );
  }

  return () => {
    active = false;
    cleanup();
  };
}

