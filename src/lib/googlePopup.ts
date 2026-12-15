import {COOKIE_SESSION_TOKEN, fetchCurrentSession, getGoogleAuthUrl} from '../api';
import type {UserProfile} from '../types';

export function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
}

export async function runGoogleOAuthPopup(options: {
  intent: 'login' | 'link';
  token?: string | null;
  onSuccess: (user: UserProfile | null) => void | Promise<void>;
  onError: (message: string) => void;
  onFinish?: () => void;
}): Promise<() => void> {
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
