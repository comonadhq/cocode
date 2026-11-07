# Configure a local day dream runner

Day dream requires an exact model with accepted qualification evidence.
The production qualification catalog currently has no entries.
Capture, synchronization, account controls, and saved briefs can work while day dream remains unavailable.

Set `COCODE_SHARED_CONTEXT_DISTILL_PI` in the environment that starts the CoCode server.
Use this JSON shape:

```json
{
  "binaryPath": "/absolute/path/to/pi",
  "baseUrl": "http://127.0.0.1:11434/v1",
  "modelId": "local-model-id"
}
```

The adapter accepts Pi version `1.5.0`.
It examines the required restriction flags.
The model endpoint must use a loopback address without credentials, a query, or a fragment.
The adapter uses the exact configured model identifier.
Missing configuration leaves the runner unavailable.
Invalid configuration produces a typed configuration failure.

Restart the server after changing its configuration.
Open **Settings > Shared context** and press **Find qualified models** under **Day dream** to list the qualified profiles that each connected environment offers.
The check runs only when you press it. It skips an environment that is offline or connected without settings access.
Profile discovery works before you select a profile.
An availability check does not supply qualification evidence.
The configuration parser rejects qualification fields.

A maintainer must qualify the exact model before unattended execution can start.
Paid qualification needs its separate owner grant.
Hosted migration and production deployment also require their separate grants.
