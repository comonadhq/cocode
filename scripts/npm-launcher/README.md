# CoCode CLI

CoCode runs coding agents on your computer and lets you control them from its
desktop, web, or mobile app.

```bash
npx @comonad/cocode
```

CoCode is invite-only. The first run of each version asks you to sign in at
https://code.comonad.co.uk with a one-time code, then downloads the CoCode
executable for this platform. To download without the sign-in, set
`COCODE_ACCESS_TOKEN` for one run, such as `cocode --version`. Do not keep it set
for a server, because the token is short-lived.

It supports macOS on Apple silicon and Linux on x64 and arm64 with glibc.
