# Upstream sync through nightly 5786

Use the selected upstream changes from the private mirror. Preserve CoCode's accepted exclusion rules. [criterion:SYNC-5786-SELECTION]

Register the scheduled-run lookup index after migrations through 128. Keep the older entries and use the earliest run that matches the exact prompt. [criterion:SYNC-5786-SCHEDULED-RUN]

An explicit run wait reads its first restart chain. The restart index uses migration 130 and keeps the scheduled index in 129. [criterion:SYNC-5786-RESTART-RUN]

Relay activity reads keep the published state and skip the event tip query. Shell reads keep the event sequence. [criterion:SYNC-5786-AWARENESS]

The artifact relation uses `findTrackingViolations` to check selected files for vendor tracking. It compares the resulting violation lists by value. The migration relation uses `migrationManifest` to identify each installed operation. The selection model preserves exclusions. The upgrade model adds slots 129 and 130 in order and retains every earlier identity. Regression tests check the returned runs and their SQLite query plans.
