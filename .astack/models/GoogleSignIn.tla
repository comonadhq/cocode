Google sign-in returns on web, desktop and iOS, as one finite model.

TLC reads only the module below. This text and the text after the module hold the spec-link markers of the google-sign-in change. The requirements come from the S1 exit and the decisions D5, D6, D11 and D13 of the google-sign-in plan.

[criterion:GSI-ONE-EXCHANGE] One Google code reaches the token endpoint at most once in one renderer load, and a repeated delivery of that code in that load gets the same status.

[criterion:GSI-STARTED-ONLY] A client sends a callback code to the token endpoint only after this client started a Google sign-in.

[criterion:GSI-DEVICE-CODE] Opening /device?code=XXXX-XXXX sends no token request. Only a URL at the redirect URI is a callback, and detectSessionInUrl is false.

[criterion:GSI-RETURN-PATH] A web return restores the path, query and hash that the start saved, so /connect#state=... keeps its hash.

[criterion:GSI-RETRY] Every failure ends in failed with fixed retry text and an enabled button. A refusal reaches the screen on web, desktop and iOS, and Back from Google enables the button again.

[criterion:GSI-START] Each client starts sign-in only with Google. The web starts it only on an origin whose callback is on the Supabase redirect allow list, and other origins say where to sign in.

---------------------------- MODULE GoogleSignIn ----------------------------
EXTENDS Naturals

VARIABLES surface, origin, status, message, starts, verifier, started, owed,
          session, used, cache, inflight, exchanges, log,
          page, returnTo, startPage, restored, landed, booting, authReturn,
          effectRuns, pageshowPending, linkOpened,
          browser, links, authSession

vars == <<surface, origin, status, message, starts, verifier, started, owed,
          session, used, cache, inflight, exchanges, log,
          page, returnTo, startPage, restored, landed, booting, authReturn,
          effectRuns, pageshowPending, linkOpened,
          browser, links, authSession>>

Surfaces == {"web", "desktop", "ios"}
WebOrigins == {"hosted", "tunnel", "localhost", "lan"}
RedirectAllowList == {"hosted", "tunnel", "localhost"}
CanStartGoogleSignIn(o) == o \in {"hosted", "tunnel", "localhost"}
DetectSessionInUrl == FALSE

MaxStarts == 2
IssuedCodes == {"g1", "g2"}
IssuedCode(n) == IF n = 1 THEN "g1" ELSE "g2"
AllCodes == IssuedCodes \cup {"foreign", "user"}
Errors == {"access_denied", "signup_disabled"}
RetryTexts == {"notLinked", "didNotFinish", "offline", "notStarted", "browserFailed"}
Messages == {"none"} \cup RetryTexts
Statuses == {"idle", "redirecting", "waiting", "completing", "failed"}
Outcomes == {"ok", "didNotFinish", "offline"}
CacheValues == {"absent", "pending"} \cup Outcomes

CallbackPath == "/auth/callback"
Url(p, c, e, h) == [path |-> p, code |-> c, error |-> e, hash |-> h]
NonePage == Url("none", "none", "none", "none")
AppPage == Url("app", "none", "none", "none")
GooglePage == Url("google", "none", "none", "none")
HomePage == Url("/", "none", "none", "none")
ConnectPage == Url("/connect", "none", "none", "state")
DevicePage == Url("/device", "user", "none", "none")
StartPages == {HomePage, ConnectPage, DevicePage}
Callback(c, e) == Url(CallbackPath, c, e, "none")
CallbackUrls == {Callback(c, "none") : c \in IssuedCodes \cup {"foreign"}}
                  \cup {Callback("none", e) : e \in Errors}
                  \cup {Callback("none", "none")}
Urls == [path : {"none", "app", "google", "/", "/connect", "/device", CallbackPath},
         code : {"none", "user", "foreign"} \cup IssuedCodes,
         error : {"none"} \cup Errors,
         hash : {"none", "state"}]

Cb(k, c, m) == [kind |-> k, code |-> c, message |-> m]
NoCallback == Cb("none", "none", "none")
Callbacks == {NoCallback}
               \cup {Cb("code", c, "none") : c \in AllCodes}
               \cup {Cb("error", "none", m) : m \in {"notLinked", "didNotFinish"}}

ReadAuthCallback(u) ==
  IF u.path # CallbackPath
  THEN NoCallback
  ELSE IF u.error # "none"
       THEN Cb("error", "none", IF u.error = "signup_disabled" THEN "notLinked" ELSE "didNotFinish")
       ELSE IF u.code # "none" THEN Cb("code", u.code, "none") ELSE NoCallback

NoReturn == [cb |-> NoCallback, started |-> FALSE]
NoRestore == [page |-> NonePage, started |-> FALSE]
StatusOf(o) == IF o = "ok" THEN "idle" ELSE "failed"
MessageOf(o) == IF o = "ok" THEN "none" ELSE o
ButtonEnabled == status \notin {"redirecting", "completing"}

Complete(ret) ==
  LET cb == ret.cb IN
  IF cb.kind = "error"
  THEN /\ status' = "failed"
       /\ message' = cb.message
       /\ UNCHANGED <<cache, inflight, exchanges, log>>
  ELSE IF cache[cb.code] = "absent"
       THEN /\ cache' = [cache EXCEPT ![cb.code] = "pending"]
            /\ inflight' = inflight \cup {cb.code}
            /\ exchanges' = [exchanges EXCEPT ![cb.code] = @ + 1]
            /\ log' = log \cup {[code |-> cb.code, started |-> ret.started]}
            /\ status' = "completing"
            /\ message' = "none"
       ELSE /\ status' = IF cache[cb.code] = "pending" THEN "completing" ELSE StatusOf(cache[cb.code])
            /\ message' = IF cache[cb.code] = "pending" THEN "none" ELSE MessageOf(cache[cb.code])
            /\ UNCHANGED <<cache, inflight, exchanges, log>>

FreshLoad ==
  /\ booting' = TRUE
  /\ status' = "idle"
  /\ message' = "none"
  /\ cache' = [c \in AllCodes |-> "absent"]
  /\ inflight' = {}
  /\ authReturn' = NoReturn
  /\ effectRuns' = 0
  /\ pageshowPending' = FALSE

Init ==
  /\ surface \in Surfaces
  /\ origin \in IF surface = "web" THEN WebOrigins ELSE {"app"}
  /\ status = "idle"
  /\ message = "none"
  /\ starts = 0
  /\ verifier \in {"none", "stale"}
  /\ started = FALSE
  /\ owed = FALSE
  /\ session \in BOOLEAN
  /\ used = {}
  /\ cache = [c \in AllCodes |-> "absent"]
  /\ inflight = {}
  /\ exchanges = [c \in AllCodes |-> 0]
  /\ log = {}
  /\ page \in IF surface = "web" THEN StartPages ELSE {AppPage}
  /\ returnTo = NonePage
  /\ startPage = NonePage
  /\ restored = NoRestore
  /\ landed = "none"
  /\ booting = (surface = "web")
  /\ authReturn = NoReturn
  /\ effectRuns = 0
  /\ pageshowPending = FALSE
  /\ linkOpened = FALSE
  /\ browser = "none"
  /\ links \in IF surface = "desktop" THEN {{}, {Callback("foreign", "none")}} ELSE {{}}
  /\ authSession = "closed"

WebStart ==
  /\ surface = "web"
  /\ ~booting
  /\ ~pageshowPending
  /\ page # GooglePage
  /\ CanStartGoogleSignIn(origin)
  /\ ButtonEnabled
  /\ starts < MaxStarts
  /\ starts' = starts + 1
  /\ returnTo' = Url(page.path, page.code, page.error, page.hash)
  /\ startPage' = page
  /\ restored' = NoRestore
  /\ started' = TRUE
  /\ owed' = FALSE
  /\ authReturn' = NoReturn
  /\ effectRuns' = 0
  /\ \/ /\ status' = "redirecting"
        /\ message' = "none"
        /\ page' = GooglePage
        /\ verifier' = IssuedCode(starts + 1)
     \/ /\ status' = "failed"
        /\ message' = "notStarted"
        /\ UNCHANGED <<page, verifier>>
  /\ UNCHANGED <<surface, origin, session, used, cache, inflight, exchanges, log,
                 landed, booting, pageshowPending, linkOpened, browser, links, authSession>>

WebGoogleReturn ==
  /\ surface = "web"
  /\ page = GooglePage
  /\ \E u \in {Callback(verifier, "none"), Callback("none", "access_denied"),
               Callback("none", "signup_disabled")} :
       LET allowed == origin \in RedirectAllowList IN
       /\ page' = u
       /\ landed' = IF allowed THEN origin ELSE "hosted"
       /\ returnTo' = IF allowed THEN returnTo ELSE NonePage
       /\ owed' = (allowed /\ u.error # "none")
  /\ FreshLoad
  /\ UNCHANGED <<surface, origin, starts, verifier, started, session, used, exchanges, log,
                 startPage, restored, linkOpened, browser, links, authSession>>

WebBackRestored ==
  /\ surface = "web"
  /\ page = GooglePage
  /\ page' = startPage
  /\ pageshowPending' = TRUE
  /\ UNCHANGED <<surface, origin, status, message, starts, verifier, started, owed,
                 session, used, cache, inflight, exchanges, log, returnTo, startPage,
                 restored, landed, booting, authReturn, effectRuns, linkOpened,
                 browser, links, authSession>>

WebBackReload ==
  /\ surface = "web"
  /\ page = GooglePage
  /\ page' = startPage
  /\ FreshLoad
  /\ UNCHANGED <<surface, origin, starts, verifier, started, owed, session, used,
                 exchanges, log, returnTo, startPage, restored, landed, linkOpened,
                 browser, links, authSession>>

WebPageShow ==
  /\ surface = "web"
  /\ pageshowPending
  /\ pageshowPending' = FALSE
  /\ status' = IF status = "redirecting" THEN "idle" ELSE status
  /\ UNCHANGED <<surface, origin, message, starts, verifier, started, owed, session,
                 used, cache, inflight, exchanges, log, page, returnTo, startPage,
                 restored, landed, booting, authReturn, effectRuns, linkOpened,
                 browser, links, authSession>>

WebOpenLink ==
  /\ surface = "web"
  /\ ~booting
  /\ ~linkOpened
  /\ \E u \in {Callback("foreign", "none"), Callback("none", "none")} : page' = u
  /\ linkOpened' = TRUE
  /\ owed' = FALSE
  /\ FreshLoad
  /\ UNCHANGED <<surface, origin, starts, verifier, started, session, used, exchanges,
                 log, returnTo, startPage, restored, landed, browser, links, authSession>>

WebTakeReturn ==
  /\ surface = "web"
  /\ booting
  /\ page.path = CallbackPath
  /\ returnTo # NonePage
  /\ ReadAuthCallback(page).kind # "none"
  /\ authReturn' = [cb |-> ReadAuthCallback(page), started |-> started]
  /\ page' = returnTo
  /\ restored' = [page |-> returnTo, started |-> started]
  /\ returnTo' = NonePage
  /\ started' = FALSE
  /\ status' = "completing"
  /\ booting' = FALSE
  /\ UNCHANGED <<surface, origin, message, starts, verifier, owed, session, used,
                 cache, inflight, exchanges, log, startPage, landed, effectRuns,
                 pageshowPending, linkOpened, browser, links, authSession>>

WebBootPlain ==
  /\ surface = "web"
  /\ booting
  /\ ~(page.path = CallbackPath /\ returnTo # NonePage /\ ReadAuthCallback(page).kind # "none")
  /\ booting' = FALSE
  /\ UNCHANGED <<surface, origin, status, message, starts, verifier, started, owed,
                 session, used, cache, inflight, exchanges, log, page, returnTo,
                 startPage, restored, landed, authReturn, effectRuns, pageshowPending,
                 linkOpened, browser, links, authSession>>

WebCompleteEffect ==
  /\ surface = "web"
  /\ ~booting
  /\ authReturn.cb.kind # "none"
  /\ effectRuns < 2
  /\ effectRuns' = effectRuns + 1
  /\ Complete(authReturn)
  /\ UNCHANGED <<surface, origin, starts, verifier, started, owed, session, used, page,
                 returnTo, startPage, restored, landed, booting, authReturn,
                 pageshowPending, linkOpened, browser, links, authSession>>

SupabaseReadsUrl ==
  /\ DetectSessionInUrl
  /\ surface = "web"
  /\ ~booting
  /\ page.code \in AllCodes
  /\ verifier # "none"
  /\ cache[page.code] = "absent"
  /\ cache' = [cache EXCEPT ![page.code] = "pending"]
  /\ inflight' = inflight \cup {page.code}
  /\ exchanges' = [exchanges EXCEPT ![page.code] = @ + 1]
  /\ log' = log \cup {[code |-> page.code, started |-> started]}
  /\ status' = "completing"
  /\ UNCHANGED <<surface, origin, message, starts, verifier, started, owed, session,
                 used, page, returnTo, startPage, restored, landed, booting,
                 authReturn, effectRuns, pageshowPending, linkOpened, browser, links,
                 authSession>>

ExchangeResolve(c) ==
  /\ c \in inflight
  /\ inflight' = inflight \ {c}
  /\ \E result \in {"offline", "rejected"}
                     \cup (IF c = verifier /\ c \notin used /\ c \in IssuedCodes
                           THEN {"session"} ELSE {}) :
       LET outcome == IF result = "session" \/ session THEN "ok"
                      ELSE IF result = "offline" THEN "offline" ELSE "didNotFinish"
       IN /\ cache' = [cache EXCEPT ![c] = outcome]
          /\ status' = StatusOf(outcome)
          /\ message' = MessageOf(outcome)
          /\ session' = (session \/ result = "session")
          /\ used' = IF result = "session" THEN used \cup {c} ELSE used
          /\ verifier' = IF result = "session" THEN "none" ELSE verifier
  /\ UNCHANGED <<surface, origin, starts, started, owed, exchanges, log, page, returnTo,
                 startPage, restored, landed, booting, authReturn, effectRuns,
                 pageshowPending, linkOpened, browser, links, authSession>>

DesktopStart ==
  /\ surface = "desktop"
  /\ ButtonEnabled
  /\ starts < MaxStarts
  /\ starts' = starts + 1
  /\ started' = TRUE
  /\ owed' = FALSE
  /\ \/ /\ status' = "failed"
        /\ message' = "notStarted"
        /\ UNCHANGED <<verifier, browser>>
     \/ /\ status' = "failed"
        /\ message' = "browserFailed"
        /\ verifier' = IssuedCode(starts + 1)
        /\ UNCHANGED browser
     \/ /\ status' = "waiting"
        /\ message' = "none"
        /\ verifier' = IssuedCode(starts + 1)
        /\ browser' = IssuedCode(starts + 1)
  /\ UNCHANGED <<surface, origin, session, used, cache, inflight, exchanges, log, page,
                 returnTo, startPage, restored, landed, booting, authReturn, effectRuns,
                 pageshowPending, linkOpened, links, authSession>>

DesktopBrowserReturn ==
  /\ surface = "desktop"
  /\ browser # "none"
  /\ browser' = "none"
  /\ \/ /\ links' = links \cup {Callback(browser, "none")}
        /\ UNCHANGED owed
     \/ \E e \in Errors :
          /\ links' = links \cup {Callback("none", e)}
          /\ owed' = (status = "waiting")
     \/ UNCHANGED <<links, owed>>
  /\ UNCHANGED <<surface, origin, status, message, starts, verifier, started, session,
                 used, cache, inflight, exchanges, log, page, returnTo, startPage,
                 restored, landed, booting, authReturn, effectRuns, pageshowPending,
                 linkOpened, authSession>>

DesktopDeliver ==
  /\ surface = "desktop"
  /\ \E u \in links, keep \in BOOLEAN :
       /\ links' = IF keep THEN links ELSE links \ {u}
       /\ IF ReadAuthCallback(u).kind # "none" /\ status = "waiting"
          THEN /\ started' = FALSE
               /\ Complete([cb |-> ReadAuthCallback(u), started |-> started])
          ELSE UNCHANGED <<status, message, started, cache, inflight, exchanges, log>>
  /\ UNCHANGED <<surface, origin, starts, verifier, owed, session, used, page, returnTo,
                 startPage, restored, landed, booting, authReturn, effectRuns,
                 pageshowPending, linkOpened, browser, authSession>>

DesktopReload ==
  /\ surface = "desktop"
  /\ status' = "idle"
  /\ message' = "none"
  /\ started' = FALSE
  /\ owed' = FALSE
  /\ cache' = [c \in AllCodes |-> "absent"]
  /\ inflight' = {}
  /\ exchanges' = [c \in AllCodes |-> 0]
  /\ UNCHANGED <<surface, origin, starts, verifier, session, used, log, page, returnTo,
                 startPage, restored, landed, booting, authReturn, effectRuns,
                 pageshowPending, linkOpened, browser, links, authSession>>

IosStart ==
  /\ surface = "ios"
  /\ ButtonEnabled
  /\ authSession = "closed"
  /\ starts < MaxStarts
  /\ starts' = starts + 1
  /\ started' = TRUE
  /\ owed' = FALSE
  /\ \/ /\ status' = "failed"
        /\ message' = "notStarted"
        /\ UNCHANGED <<verifier, authSession>>
     \/ /\ status' = "redirecting"
        /\ message' = "none"
        /\ verifier' = IssuedCode(starts + 1)
        /\ authSession' = "open"
  /\ UNCHANGED <<surface, origin, session, used, cache, inflight, exchanges, log,
                 page, returnTo, startPage, restored, landed, booting, authReturn,
                 effectRuns, pageshowPending, linkOpened, browser, links>>

IosSessionEnds ==
  /\ surface = "ios"
  /\ authSession = "open"
  /\ authSession' = "closed"
  /\ started' = FALSE
  /\ \/ /\ status' = "idle"
        /\ message' = "none"
        /\ owed' = FALSE
        /\ UNCHANGED <<cache, inflight, exchanges, log>>
     \/ \E u \in {Callback(verifier, "none"), Callback("none", "access_denied"),
                  Callback("none", "signup_disabled"), Callback("none", "none")} :
          /\ owed' = (u.error # "none")
          /\ IF ReadAuthCallback(u).kind = "none"
             THEN /\ status' = "failed"
                  /\ message' = "didNotFinish"
                  /\ UNCHANGED <<cache, inflight, exchanges, log>>
             ELSE Complete([cb |-> ReadAuthCallback(u), started |-> started])
  /\ UNCHANGED <<surface, origin, starts, verifier, session, used, page, returnTo,
                 startPage, restored, landed, booting, authReturn, effectRuns,
                 pageshowPending, linkOpened, browser, links>>

UserWaits == UNCHANGED vars

Next ==
  \/ WebStart \/ WebGoogleReturn \/ WebBackRestored \/ WebBackReload \/ WebPageShow
  \/ WebOpenLink \/ WebTakeReturn \/ WebBootPlain \/ WebCompleteEffect \/ SupabaseReadsUrl
  \/ \E c \in AllCodes : ExchangeResolve(c)
  \/ DesktopStart \/ DesktopBrowserReturn \/ DesktopDeliver \/ DesktopReload
  \/ IosStart \/ IosSessionEnds
  \/ UserWaits

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ surface \in Surfaces
  /\ origin \in WebOrigins \cup {"app"}
  /\ status \in Statuses
  /\ message \in Messages
  /\ starts \in 0..MaxStarts
  /\ verifier \in {"none", "stale"} \cup IssuedCodes
  /\ started \in BOOLEAN
  /\ owed \in BOOLEAN
  /\ session \in BOOLEAN
  /\ used \subseteq IssuedCodes
  /\ cache \in [AllCodes -> CacheValues]
  /\ inflight \subseteq AllCodes
  /\ exchanges \in [AllCodes -> 0..2]
  /\ log \subseteq [code : AllCodes, started : BOOLEAN]
  /\ page \in Urls
  /\ returnTo \in Urls
  /\ startPage \in Urls
  /\ restored \in [page : Urls, started : BOOLEAN]
  /\ landed \in {"none"} \cup WebOrigins
  /\ booting \in BOOLEAN
  /\ authReturn \in [cb : Callbacks, started : BOOLEAN]
  /\ effectRuns \in 0..2
  /\ pageshowPending \in BOOLEAN
  /\ linkOpened \in BOOLEAN
  /\ browser \in {"none"} \cup IssuedCodes
  /\ links \subseteq CallbackUrls
  /\ authSession \in {"closed", "open"}

Quiet ==
  /\ inflight = {}
  /\ ~booting
  /\ ~pageshowPending
  /\ page # GooglePage
  /\ (authReturn.cb.kind = "none" \/ effectRuns > 0)
  /\ links = {}
  /\ authSession = "closed"

AtMostOneExchangePerLoad == \A c \in IssuedCodes : exchanges[c] <= 1

ExchangeOnlyForStartedFlow == \A e \in log : e.started

DeviceQueryNeverExchanged == exchanges["user"] = 0

ReturnPathPreserved == restored.started => restored.page = startPage

ReturnStaysOnOrigin == landed \in {"none", origin}

FailureLeavesRetryEnabled ==
  /\ status = "failed" => message \in RetryTexts
  /\ Quiet => ButtonEnabled
  /\ (Quiet /\ owed) => (status = "failed" \/ session)
=============================================================================

Controls. The proof gate runs TLC on this model with GoogleSignIn.cfg. TLC checks each named invariant in every reachable state.

[control:gsi-model-one-exchange] AtMostOneExchangePerLoad holds in every reachable state. DesktopReload starts a new renderer load.

[control:gsi-model-started-only] ExchangeOnlyForStartedFlow holds in every reachable state. It fails when WebTakeReturn loses its started-flow guard.

[control:gsi-model-device-code] DeviceQueryNeverExchanged holds in every reachable state.

[control:gsi-model-return-path] ReturnPathPreserved holds in every reachable state.

[control:gsi-model-retry] FailureLeavesRetryEnabled holds in every reachable state.

[control:gsi-model-origin] ReturnStaysOnOrigin holds in every reachable state.
