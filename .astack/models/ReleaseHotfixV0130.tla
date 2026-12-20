---- MODULE ReleaseHotfixV0130 ----
EXTENDS Naturals

VARIABLES
  rootProviders,
  innerProviders,
  authShellMounted,
  widgetDeployment,
  bridgeImportInternal,
  assetsPresent

vars == <<rootProviders, innerProviders, authShellMounted, widgetDeployment, bridgeImportInternal, assetsPresent>>

Init ==
  /\ rootProviders = 1
  /\ innerProviders = 0
  /\ authShellMounted = FALSE
  /\ widgetDeployment = 164
  /\ bridgeImportInternal = FALSE
  /\ assetsPresent = FALSE

MountAuthShell ==
  /\ authShellMounted = FALSE
  /\ rootProviders' = 1
  /\ authShellMounted' = TRUE
  /\ UNCHANGED <<innerProviders, widgetDeployment, bridgeImportInternal, assetsPresent>>

SyncWidgetTarget ==
  /\ widgetDeployment < 180
  /\ widgetDeployment' = 180
  /\ UNCHANGED <<rootProviders, innerProviders, authShellMounted, bridgeImportInternal, assetsPresent>>

AlignBridgeImport ==
  /\ bridgeImportInternal = FALSE
  /\ bridgeImportInternal' = TRUE
  /\ UNCHANGED <<rootProviders, innerProviders, authShellMounted, widgetDeployment, assetsPresent>>

BundleStaticAssets ==
  /\ assetsPresent = FALSE
  /\ assetsPresent' = TRUE
  /\ UNCHANGED <<rootProviders, innerProviders, authShellMounted, widgetDeployment, bridgeImportInternal>>

Done ==
  /\ authShellMounted = TRUE
  /\ widgetDeployment = 180
  /\ bridgeImportInternal = TRUE
  /\ assetsPresent = TRUE
  /\ UNCHANGED vars

Next ==
  \/ MountAuthShell
  \/ SyncWidgetTarget
  \/ AlignBridgeImport
  \/ BundleStaticAssets
  \/ Done

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ rootProviders \in {0, 1}
  /\ innerProviders \in {0, 1}
  /\ authShellMounted \in BOOLEAN
  /\ widgetDeployment \in {164, 180}
  /\ bridgeImportInternal \in BOOLEAN
  /\ assetsPresent \in BOOLEAN

AuthShellHasSingleI18nProvider ==
  authShellMounted => (rootProviders = 1 /\ innerProviders = 0)

WidgetTargetCompatibleWhenSynced ==
  widgetDeployment /= 164 => widgetDeployment >= 180

====
