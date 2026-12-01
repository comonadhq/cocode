# CoCode Connect setup

Sign-in is Supabase email OTP. Client keys, the relay JWKS check, and the allowlist are configured on the Supabase project and relay (Comonad's instance setup lives in private ops docs). Relay provisioning is in the [relay README](../../infra/relay/README.md#deployment).

Copy the repository-root example before a local build that should talk to the hosted relay:

```sh
cp .env.example .env
```

Set `COCODE_SUPABASE_PUBLISHABLE_KEY` from the Supabase project. `COCODE_SUPABASE_URL` and `COCODE_RELAY_URL` default from that example. Process variables take precedence over `.env.local`, then `.env`. These values are public. Do not put a service-role key in client configuration.

macOS passkeys are optional. [Signing and releases](../cocode/signing-and-releases.md) covers `MACOS_PROVISIONING_PROFILE` and `APPLE_TEAM_ID` (`2NXKTJVY86`, Comonad Limited). Developer ID signing does not need the profile.
