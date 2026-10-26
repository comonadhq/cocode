# Supabase Auth

CoCode signs in with one Supabase project. Clients use the publishable key. The relay checks access tokens against the project JWKS and an allowlist of user ids. Nothing in this page is a secret.

|             |                                                                          |
| ----------- | ------------------------------------------------------------------------ |
| Project ref | `rlzaoxidibcvuoizoimh`                                                   |
| URL         | `https://rlzaoxidibcvuoizoimh.supabase.co`                               |
| Region      | `eu-west-2`                                                              |
| Postgres    | 17                                                                       |
| JWKS        | `https://rlzaoxidibcvuoizoimh.supabase.co/auth/v1/.well-known/jwks.json` |
| Issuer      | `https://rlzaoxidibcvuoizoimh.supabase.co/auth/v1`                       |

## Dashboard

Sign-in is email OTP. Clients send `shouldCreateUser: false` and verify the code with `verifyOtp({ type: "email" })`. A magic-link click still returns through PKCE.

The web and iOS code fields take 6 digits, so the project sets `mailer_otp_length` to 6 and `mailer_otp_exp` to 600 seconds. All six auth templates (magic link, confirm signup, invite, change email, reauthentication, recovery) use the Comonad dark layout and put `{{ .Token }}` in the subject and in large type in the body. The applied HTML lives in `docs/cocode/supabase-email-template.html`. Apply changes with `PATCH /v1/projects/{ref}/config/auth` on the Management API.

Already set on this project:

- The user exists.
- Public signups are disabled.
- Site URL is `https://code.comonad.co.uk`.
- The redirect allow list is set, including local web dev on port 5733 (`http://localhost:5733` and `http://127.0.0.1:5733`).

Clients also send `cocode://`, `cocode-dev://`, `http://127.0.0.1:34338/callback` for the CLI, and the Expo dev URL printed by `expo start`.

Optional: an Auth hook that rejects every email except the one user.

Copy the publishable key into `COCODE_SUPABASE_PUBLISHABLE_KEY`. Leave it empty in git. The URL in `.env.example` is the default.

## Relay

`infra/relay/.env.example` lists the non-secret names.

- `SUPABASE_URL` is the project URL above. The worker derives the JWKS and issuer from it unless `SUPABASE_JWKS_URL` is set.
- `RELAY_ALLOWED_USER_IDS` is the user's UUID from Authentication → Users. An empty list rejects every token.
- `DATABASE_URL` is the direct connection, port 5432: `postgresql://postgres:[PASSWORD]@db.rlzaoxidibcvuoizoimh.supabase.co:5432/postgres`. Hyperdrive must use that host, not the transaction pooler.
- `COCODE_HOSTED_APP_URL` defaults to `https://code.comonad.co.uk`. The CLI device page and loopback approval live there (`/device`, `/connect`).
- Deploy the worker with Alchemy from `infra/relay`. Postgres is provisioned only for the `prod` stage. Migrations run against `DATABASE_URL` when that variable is set.
- DNS zones come from `RELAY_API_ZONE_NAME` (relay hostname) and `RELAY_TUNNEL_ZONE_NAME` (managed tunnels).
- Place the worker in `aws:eu-west-2`, next to the database.
- `AXIOM_TOKEN` or `AXIOM_API_TOKEN` turns tracing on. Unset, the deploy skips Axiom.

Do not commit the database password, the service-role key, or the publishable key.
