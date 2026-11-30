# Mobile notifications

Get push alerts, Live Activities, and home-screen widgets on iOS when agents finish, fail, or need your approval or input.

## Prerequisites

- Sign in to **CoCode Connect** on both your phone and host machine (direct/Tailscale connections alone do not deliver background push notifications).
- Enable **Publish agent activity** in **Settings → Sharing & access** on the host.
- Enable **Device Notifications** in **Settings → Notifications** on mobile.

## Live updates and widgets

- **Live progress**: Enable **Live Activity Updates** to follow work without opening the app. Finished results stay visible for up to 15 minutes.
- **iOS widget**: Add the **Agent Activity** widget to your Home Screen or Lock Screen (refreshes when you open CoCode; marks unfinished work stale after 10 minutes).

## Notes

- Ordinary alerts are muted while the mobile app is in the foreground, though viewing a thread on another device does not silence your phone.
- Notification permission is controlled in iOS Settings. The mobile app does not need to stay connected to your environment to receive push notifications.
