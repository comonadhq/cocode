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
  stagedProfile,
  stagedSource,
  stagedMv,
  stagedPerms,
  installedPerms,
  enabled,
  runtimeBinary,
  htmlRenderBinary,
  chromeExtensionEscape,
  unauthorizedInstall

vars == <<
  policy,
  stagedProfile,
  stagedSource,
  stagedMv,
  stagedPerms,
  installedPerms,
  enabled,
  runtimeBinary,
  htmlRenderBinary,
  chromeExtensionEscape,
  unauthorizedInstall
>>

Init ==
  /\ policy = "allowed"
  /\ stagedProfile = "none"
  /\ stagedSource = "unpacked"
  /\ stagedMv = 3
  /\ stagedPerms = "none"
  /\ installedPerms = [p \in Profiles |-> "none"]
  /\ enabled = [p \in Profiles |-> FALSE]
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
  /\ stagedProfile' = IF policy' = "denied" THEN "none" ELSE stagedProfile
  /\ UNCHANGED <<
       stagedSource, stagedMv, stagedPerms, installedPerms, enabled,
       htmlRenderBinary, chromeExtensionEscape, unauthorizedInstall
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
       policy, installedPerms, enabled, runtimeBinary,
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
       policy, stagedSource, stagedMv, htmlRenderBinary,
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
  /\ UNCHANGED <<policy, htmlRenderBinary, chromeExtensionEscape, unauthorizedInstall>>

SetEnabled(prof, flag) ==
  /\ policy = "allowed"
  /\ prof \in PersistentProfiles
  /\ installedPerms[prof] # "none"
  /\ flag \in BOOLEAN
  /\ enabled' = [enabled EXCEPT ![prof] = flag]
  /\ runtimeBinary' = [runtimeBinary EXCEPT ![prof] = "none"]
  /\ UNCHANGED <<
       policy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, htmlRenderBinary, chromeExtensionEscape, unauthorizedInstall
     >>

ClearCookies(prof) ==
  /\ prof \in PersistentProfiles
  /\ runtimeBinary' = [runtimeBinary EXCEPT ![prof] = "none"]
  /\ UNCHANGED <<
       policy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, enabled, htmlRenderBinary, chromeExtensionEscape, unauthorizedInstall
     >>

DeleteProfile(prof) ==
  /\ prof \in PersistentProfiles
  /\ installedPerms' = [installedPerms EXCEPT ![prof] = "none"]
  /\ enabled' = [enabled EXCEPT ![prof] = FALSE]
  /\ runtimeBinary' = [runtimeBinary EXCEPT ![prof] = "none"]
  /\ UNCHANGED <<
       policy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       htmlRenderBinary, chromeExtensionEscape, unauthorizedInstall
     >>

LaunchContext(prof) ==
  /\ prof \in Profiles
  /\ LET needsFull ==
           policy = "allowed" /\ prof \in PersistentProfiles /\
           installedPerms[prof] # "none" /\ enabled[prof]
     IN runtimeBinary' = [runtimeBinary EXCEPT ![prof] = IF needsFull THEN "full-chrome" ELSE "shell"]
  /\ UNCHANGED <<
       policy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, enabled, htmlRenderBinary, chromeExtensionEscape, unauthorizedInstall
     >>

RunHtmlRender ==
  /\ htmlRenderBinary' = "shell"
  /\ UNCHANGED <<
       policy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, enabled, runtimeBinary, chromeExtensionEscape, unauthorizedInstall
     >>

AttemptChromeExtensionEscape ==
  /\ chromeExtensionEscape' = FALSE
  /\ UNCHANGED <<
       policy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, enabled, runtimeBinary, htmlRenderBinary, unauthorizedInstall
     >>

AttemptUnauthorizedOrDeniedInstall ==
  /\ unauthorizedInstall' = FALSE
  /\ UNCHANGED <<
       policy, stagedProfile, stagedSource, stagedMv, stagedPerms,
       installedPerms, enabled, runtimeBinary, htmlRenderBinary, chromeExtensionEscape
     >>

Next ==
  \/ TogglePolicy
  \/ \E p \in PersistentProfiles, s \in ValidSources, perms \in InstalledPermLevels :
       StageExtension(p, s, 3, perms)
  \/ CommitExtension
  \/ \E p \in PersistentProfiles, perms \in InstalledPermLevels : ManualUpdate(p, perms)
  \/ \E p \in PersistentProfiles, flag \in BOOLEAN : SetEnabled(p, flag)
  \/ \E p \in PersistentProfiles : ClearCookies(p)
  \/ \E p \in PersistentProfiles : DeleteProfile(p)
  \/ \E p \in Profiles : LaunchContext(p)
  \/ RunHtmlRender
  \/ AttemptChromeExtensionEscape
  \/ AttemptUnauthorizedOrDeniedInstall

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ policy \in Policies
  /\ stagedProfile \in PersistentProfiles \cup {"none"}
  /\ stagedSource \in Sources
  /\ stagedMv \in ManifestVersions
  /\ stagedPerms \in PermLevels
  /\ installedPerms \in [Profiles -> PermLevels]
  /\ enabled \in [Profiles -> BOOLEAN]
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
  /\ runtimeBinary["incognito"] # "full-chrome"
  /\ \A p \in Profiles :
       runtimeBinary[p] = "full-chrome" =>
         (policy = "allowed" /\ p \in PersistentProfiles /\ installedPerms[p] # "none" /\ enabled[p])
====
