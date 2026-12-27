---- MODULE BrowserExtensions ----
EXTENDS FiniteSets

Profiles == {"default", "work", "incognito"}
PersistentProfiles == {"default", "work"}
Policies == {"allowed", "denied"}
Sources == {"unpacked", "crx-valid", "crx-bad-sig", "store-publisher", "store-no-publisher"}
ValidSources == {"unpacked", "crx-valid", "store-publisher"}
ManifestVersions == {2, 3}
PermLevels == {"none", "basic", "expanded"}
InstalledPermLevels == {"basic", "expanded"}
Binaries == {"none", "shell", "full-chrome"}

VARIABLES
  policy,
  nativeMessagingPolicy,
  stagedProfile,
  stagedSource,
  stagedMv,
  stagedPerms,
  installedPerms,
  enabled,
  suspended,
  nativeMessagingEnabled,
  nativeMessagingRunning,
  runtimeBinary,
  htmlRenderBinary,
  chromeExtensionEscape,
  unauthorizedInstall

vars == <<
  policy,
  nativeMessagingPolicy,
  stagedProfile,
  stagedSource,
  stagedMv,
  stagedPerms,
  installedPerms,
  enabled,
  suspended,
  nativeMessagingEnabled,
  nativeMessagingRunning,
  runtimeBinary,
  htmlRenderBinary,
  chromeExtensionEscape,
  unauthorizedInstall
>>

Init ==
  /\ policy = "allowed"
  /\ nativeMessagingPolicy = "allowed"
  /\ stagedProfile = "none"
  /\ stagedSource = "unpacked"
  /\ stagedMv = 3
  /\ stagedPerms = "none"
  /\ installedPerms = [p \in Profiles |-> "none"]
  /\ enabled = [p \in Profiles |-> FALSE]
  /\ suspended = [p \in Profiles |-> FALSE]
  /\ nativeMessagingEnabled = [p \in Profiles |-> FALSE]
  /\ nativeMessagingRunning = [p \in Profiles |-> FALSE]
  /\ runtimeBinary = [p \in Profiles |-> "none"]
  /\ htmlRenderBinary = "shell"
  /\ chromeExtensionEscape = FALSE
  /\ unauthorizedInstall = FALSE

TogglePolicy ==
  /\ policy' = IF policy = "allowed" THEN "denied" ELSE "allowed"
  /\ runtimeBinary' =
       IF policy' = "denied"
       THEN [p \in Profiles |-> IF runtimeBinary[p] = "full-chrome" THEN "shell" ELSE runtimeBinary[p]]
       ELSE runtimeBinary
  /\ nativeMessagingRunning' =
       IF policy' = "denied"
       THEN [p \in Profiles |-> FALSE]
       ELSE nativeMessagingRunning
  /\ stagedProfile' = IF policy' = "denied" THEN "none" ELSE stagedProfile
  /\ UNCHANGED <<
       nativeMessagingPolicy, stagedSource, stagedMv, stagedPerms, installedPerms, enabled,
       suspended, nativeMessagingEnabled, htmlRenderBinary, chromeExtensionEscape, unauthorizedInstall
     >>

ToggleNativeMessagingPolicy ==
  /\ nativeMessagingPolicy' = IF nativeMessagingPolicy = "allowed" THEN "denied" ELSE "allowed"
  /\ nativeMessagingRunning' =
       IF nativeMessagingPolicy' = "denied"
       THEN [p \in Profiles |-> FALSE]
       ELSE nativeMessagingRunning
  /\ UNCHANGED <<
       policy, stagedProfile, stagedSource, stagedMv, stagedPerms, installedPerms, enabled,
       suspended, nativeMessagingEnabled, runtimeBinary, htmlRenderBinary,
       chromeExtensionEscape, unauthorizedInstall
     >>

StageExtension(prof, src, mv, perms) ==
  /\ policy = "allowed"
  /\ prof \in PersistentProfiles
  /\ src \in ValidSources
  /\ mv = 3
  /\ perms \in InstalledPermLevels
  /\ stagedProfile' = prof
  /\ stagedSource' = src
  /\ stagedMv' = mv
  /\ stagedPerms' = perms
  /\ UNCHANGED <<
       policy, nativeMessagingPolicy, installedPerms, enabled, suspended,
       nativeMessagingEnabled, nativeMessagingRunning, runtimeBinary,
       htmlRenderBinary, chromeExtensionEscape, unauthorizedInstall
     >>

CommitExtension ==
  /\ policy = "allowed"
  /\ stagedProfile \in PersistentProfiles
  /\ stagedSource \in ValidSources
  /\ stagedMv = 3
  /\ stagedPerms \in InstalledPermLevels
  /\ installedPerms' = [installedPerms EXCEPT ![stagedProfile] = stagedPerms]
  /\ enabled' = [enabled EXCEPT ![stagedProfile] = TRUE]
  /\ runtimeBinary' = [runtimeBinary EXCEPT ![stagedProfile] = "none"]
  /\ stagedProfile' = "none"
  /\ stagedPerms' = "none"
  /\ UNCHANGED <<
       policy, nativeMessagingPolicy, stagedSource, stagedMv, suspended,
       nativeMessagingEnabled, nativeMessagingRunning, htmlRenderBinary,
       chromeExtensionEscape, unauthorizedInstall
     >>

ManualUpdate(prof, incomingPerms) ==
  /\ policy = "allowed"
  /\ prof \in PersistentProfiles
  /\ installedPerms[prof] \in InstalledPermLevels
  /\ incomingPerms \in InstalledPermLevels
  /\ IF installedPerms[prof] = "basic" /\ incomingPerms = "expanded"
     THEN /\ stagedProfile' = prof
          /\ stagedSource' = "store-publisher"
          /\ stagedMv' = 3
          /\ stagedPerms' = "expanded"
          /\ UNCHANGED <<installedPerms, enabled, runtimeBinary>>
     ELSE /\ installedPerms' = [installedPerms EXCEPT ![prof] = incomingPerms]
          /\ runtimeBinary' = [runtimeBinary EXCEPT ![prof] = "none"]
          /\ UNCHANGED <<stagedProfile, stagedSource, stagedMv, stagedPerms, enabled>>
  /\ UNCHANGED <<
       policy, nativeMessagingPolicy, suspended, nativeMessagingEnabled,
       nativeMessagingRunning, htmlRenderBinary, chromeExtensionEscape, unauthorizedInstall
     >>

SetEnabled(prof, flag) ==
  /\ policy = "allowed"
  /\ prof \in PersistentProfiles
  /\ installedPerms[prof] # "none"
  /\ flag \in BOOLEAN
  /\ enabled' = [enabled EXCEPT ![prof] = flag]
  /\ runtimeBinary' = [runtimeBinary EXCEPT ![prof] = "none"]
  /\ nativeMessagingRunning' =
       IF ~flag THEN [nativeMessagingRunning EXCEPT ![prof] = FALSE] ELSE nativeMessagingRunning
  /\ UNCHANGED <<
       policy, nativeMessagingPolicy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, suspended, nativeMessagingEnabled, htmlRenderBinary,
       chromeExtensionEscape, unauthorizedInstall
     >>

SetSuspended(prof, flag) ==
  /\ policy = "allowed"
  /\ prof \in PersistentProfiles
  /\ flag \in BOOLEAN
  /\ suspended' = [suspended EXCEPT ![prof] = flag]
  /\ runtimeBinary' =
       IF flag
       THEN [runtimeBinary EXCEPT ![prof] = IF runtimeBinary[prof] = "full-chrome" THEN "shell" ELSE runtimeBinary[prof]]
       ELSE [runtimeBinary EXCEPT ![prof] = "none"]
  /\ nativeMessagingRunning' =
       IF flag THEN [nativeMessagingRunning EXCEPT ![prof] = FALSE] ELSE nativeMessagingRunning
  \* Hard Stop never alters per-extension enabled flags.
  /\ UNCHANGED <<
       policy, nativeMessagingPolicy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, enabled, nativeMessagingEnabled, htmlRenderBinary,
       chromeExtensionEscape, unauthorizedInstall
     >>

SetNativeMessagingEnabled(prof, flag) ==
  /\ policy = "allowed"
  /\ nativeMessagingPolicy = "allowed"
  /\ prof \in PersistentProfiles
  /\ flag \in BOOLEAN
  /\ nativeMessagingEnabled' = [nativeMessagingEnabled EXCEPT ![prof] = flag]
  /\ nativeMessagingRunning' =
       IF ~flag THEN [nativeMessagingRunning EXCEPT ![prof] = FALSE] ELSE nativeMessagingRunning
  /\ UNCHANGED <<
       policy, nativeMessagingPolicy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, enabled, suspended, runtimeBinary, htmlRenderBinary,
       chromeExtensionEscape, unauthorizedInstall
     >>

StartNativeMessaging(prof) ==
  /\ policy = "allowed"
  /\ nativeMessagingPolicy = "allowed"
  /\ prof \in PersistentProfiles
  /\ ~suspended[prof]
  /\ installedPerms[prof] # "none"
  /\ enabled[prof]
  /\ nativeMessagingEnabled[prof]
  /\ nativeMessagingRunning' = [nativeMessagingRunning EXCEPT ![prof] = TRUE]
  /\ UNCHANGED <<
       policy, nativeMessagingPolicy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, enabled, suspended, nativeMessagingEnabled, runtimeBinary,
       htmlRenderBinary, chromeExtensionEscape, unauthorizedInstall
     >>

ClearCookies(prof) ==
  /\ prof \in PersistentProfiles
  /\ runtimeBinary' = [runtimeBinary EXCEPT ![prof] = "none"]
  /\ UNCHANGED <<
       policy, nativeMessagingPolicy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, enabled, suspended, nativeMessagingEnabled, nativeMessagingRunning,
       htmlRenderBinary, chromeExtensionEscape, unauthorizedInstall
     >>

DeleteProfile(prof) ==
  /\ prof \in PersistentProfiles
  /\ installedPerms' = [installedPerms EXCEPT ![prof] = "none"]
  /\ enabled' = [enabled EXCEPT ![prof] = FALSE]
  /\ suspended' = [suspended EXCEPT ![prof] = FALSE]
  /\ nativeMessagingEnabled' = [nativeMessagingEnabled EXCEPT ![prof] = FALSE]
  /\ nativeMessagingRunning' = [nativeMessagingRunning EXCEPT ![prof] = FALSE]
  /\ runtimeBinary' = [runtimeBinary EXCEPT ![prof] = "none"]
  /\ UNCHANGED <<
       policy, nativeMessagingPolicy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       htmlRenderBinary, chromeExtensionEscape, unauthorizedInstall
     >>

LaunchContext(prof) ==
  /\ prof \in Profiles
  /\ LET needsFull ==
           policy = "allowed" /\ prof \in PersistentProfiles /\
           ~suspended[prof] /\ installedPerms[prof] # "none" /\ enabled[prof]
     IN runtimeBinary' = [runtimeBinary EXCEPT ![prof] = IF needsFull THEN "full-chrome" ELSE "shell"]
  /\ UNCHANGED <<
       policy, nativeMessagingPolicy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, enabled, suspended, nativeMessagingEnabled, nativeMessagingRunning,
       htmlRenderBinary, chromeExtensionEscape, unauthorizedInstall
     >>

RunHtmlRender ==
  /\ htmlRenderBinary' = "shell"
  /\ UNCHANGED <<
       policy, nativeMessagingPolicy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, enabled, suspended, nativeMessagingEnabled, nativeMessagingRunning,
       runtimeBinary, chromeExtensionEscape, unauthorizedInstall
     >>

AttemptChromeExtensionEscape ==
  /\ chromeExtensionEscape' = FALSE
  /\ UNCHANGED <<
       policy, nativeMessagingPolicy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, enabled, suspended, nativeMessagingEnabled, nativeMessagingRunning,
       runtimeBinary, htmlRenderBinary, unauthorizedInstall
     >>

AttemptUnauthorizedOrDeniedInstall ==
  /\ unauthorizedInstall' = FALSE
  /\ UNCHANGED <<
       policy, nativeMessagingPolicy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, enabled, suspended, nativeMessagingEnabled, nativeMessagingRunning,
       runtimeBinary, htmlRenderBinary, chromeExtensionEscape
     >>

Next ==
  \/ TogglePolicy
  \/ ToggleNativeMessagingPolicy
  \/ \E p \in PersistentProfiles, s \in ValidSources, perms \in InstalledPermLevels :
       StageExtension(p, s, 3, perms)
  \/ CommitExtension
  \/ \E p \in PersistentProfiles, perms \in InstalledPermLevels : ManualUpdate(p, perms)
  \/ \E p \in PersistentProfiles, flag \in BOOLEAN : SetEnabled(p, flag)
  \/ \E p \in PersistentProfiles, flag \in BOOLEAN : SetSuspended(p, flag)
  \/ \E p \in PersistentProfiles, flag \in BOOLEAN : SetNativeMessagingEnabled(p, flag)
  \/ \E p \in PersistentProfiles : StartNativeMessaging(p)
  \/ \E p \in PersistentProfiles : ClearCookies(p)
  \/ \E p \in PersistentProfiles : DeleteProfile(p)
  \/ \E p \in Profiles : LaunchContext(p)
  \/ RunHtmlRender
  \/ AttemptChromeExtensionEscape
  \/ AttemptUnauthorizedOrDeniedInstall

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ policy \in Policies
  /\ nativeMessagingPolicy \in Policies
  /\ stagedProfile \in PersistentProfiles \cup {"none"}
  /\ stagedSource \in Sources
  /\ stagedMv \in ManifestVersions
  /\ stagedPerms \in PermLevels
  /\ installedPerms \in [Profiles -> PermLevels]
  /\ enabled \in [Profiles -> BOOLEAN]
  /\ suspended \in [Profiles -> BOOLEAN]
  /\ nativeMessagingEnabled \in [Profiles -> BOOLEAN]
  /\ nativeMessagingRunning \in [Profiles -> BOOLEAN]
  /\ runtimeBinary \in [Profiles -> Binaries]
  /\ htmlRenderBinary \in {"shell", "full-chrome"}
  /\ chromeExtensionEscape \in BOOLEAN
  /\ unauthorizedInstall \in BOOLEAN

ExtensionSafety ==
  /\ ~chromeExtensionEscape
  /\ ~unauthorizedInstall
  /\ htmlRenderBinary = "shell"
  /\ installedPerms["incognito"] = "none"
  /\ ~enabled["incognito"]
  /\ ~suspended["incognito"]
  /\ ~nativeMessagingEnabled["incognito"]
  /\ ~nativeMessagingRunning["incognito"]
  /\ runtimeBinary["incognito"] # "full-chrome"
  /\ \A p \in Profiles :
       runtimeBinary[p] = "full-chrome" =>
         (policy = "allowed" /\ p \in PersistentProfiles /\ ~suspended[p] /\ installedPerms[p] # "none" /\ enabled[p])
  /\ \A p \in Profiles :
       nativeMessagingRunning[p] =>
         (policy = "allowed" /\ nativeMessagingPolicy = "allowed" /\ p \in PersistentProfiles /\ ~suspended[p] /\ installedPerms[p] # "none" /\ enabled[p] /\ nativeMessagingEnabled[p])
====
