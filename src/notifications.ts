export type DesktopNotificationState = NotificationPermission | 'unsupported';

export function getDesktopNotificationPermission(): DesktopNotificationState {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestDesktopNotificationPermission(): Promise<DesktopNotificationState> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function showDesktopNotification(params: {
  title: string;
  body: string;
  tag: string;
  onClick?: () => void;
}): boolean {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return false;
  }
  if (Notification.permission !== 'granted') {
    return false;
  }
  try {
    const notif = new Notification(params.title, {
      body: params.body,
      tag: params.tag,
      icon: '/icon.svg',
      requireInteraction: false,
    });
    notif.onclick = () => {
      try {
        window.focus();
      } catch {
        // Ignore if browser blocks focus
      }
      if (params.onClick) {
        params.onClick();
      }
      notif.close();
    };
    return true;
  } catch {
    return false;
  }
}
