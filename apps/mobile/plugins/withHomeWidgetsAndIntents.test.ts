import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);

interface HomeWidgetsAndIntentsPlugin {
  readonly WIDGET_TARGET_NAME: string;
  readonly WIDGET_SWIFT_FILES: ReadonlyArray<string>;
  readonly SHARED_INTENT_FILES: ReadonlyArray<string>;
  readonly APP_BRIDGE_FILE: string;
  readonly upsertInfoPlistString: (xml: string, key: string, value: string) => string;
  readonly patchWidgetBundleSwift: (source: string) => string;
  readonly patchAppDelegateSwift: (source: string) => string;
  readonly installHomeWidgetsAndIntentsFiles: (options: {
    readonly platformProjectRoot: string;
    readonly projectName: string;
    readonly groupIdentifier: string;
    readonly urlScheme: string;
    readonly widgetTargetName?: string;
  }) => void;
  readonly wireXcodeProjectSources: (
    xcodeProject: MockXcodeProject,
    options: {
      readonly projectName: string;
      readonly widgetTargetName?: string;
    },
  ) => void;
}

interface MockPbxEntry {
  readonly value: string;
  readonly comment: string;
}

interface MockXcodeProject {
  readonly hash: {
    readonly project: {
      readonly objects: {
        readonly PBXNativeTarget: Record<string, unknown>;
        readonly PBXGroup: Record<string, unknown>;
        readonly PBXSourcesBuildPhase: Record<string, { files: MockPbxEntry[] }>;
        readonly PBXFileReference: Record<string, Record<string, unknown> | string>;
        readonly PBXBuildFile: Record<string, Record<string, unknown> | string>;
        readonly XCConfigurationList?: Record<
          string,
          { buildConfigurations?: ReadonlyArray<MockPbxEntry> }
        >;
        readonly XCBuildConfiguration?: Record<
          string,
          { name: string; buildSettings: Record<string, unknown> }
        >;
      };
    };
  };
  generateUuid(): string;
}

const plugin = require("./withHomeWidgetsAndIntents.cjs") as HomeWidgetsAndIntentsPlugin;

const EXPO_WIDGETS_INDEX_SWIFT = `import WidgetKit
import SwiftUI
internal import ExpoWidgets

@main
struct ExportWidgets0: WidgetBundle {
  var body: some Widget {
    if #available(iOS 17.0, *) {
      SubscriptionUsage()
    }
    AgentActivity()
    WidgetLiveActivity()
  }
}
`;

const EXPO_WIDGETS_BUNDLE_SWIFT = `import WidgetKit
import SwiftUI

@main
struct ExpoWidgetsBundle: WidgetBundle {
  @WidgetBundleBuilder
  var body: some Widget {
    SubscriptionUsage()
    AgentActivity()
  }
}
`;

const SAMPLE_WIDGET_INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>NSExtension</key>
\t<dict>
\t\t<key>NSExtensionPointIdentifier</key>
\t\t<string>com.apple.widgetkit-extension</string>
\t</dict>
\t<key>ExpoWidgetsAppGroupIdentifier</key>
\t<string>group.uk.co.comonad.cocode.dev</string>
\t<key>CFBundleShortVersionString</key>
\t<string>3.0.1</string>
\t<key>CFBundleVersion</key>
\t<string>1</string>
</dict>
</plist>
`;

const SAMPLE_APP_DELEGATE_SWIFT = `import Expo
import React

@UIApplicationMain
public class AppDelegate: ExpoAppDelegate {
  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
`;

const tempDirs: string[] = [];

function createTempIosDir(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-home-widgets-plugin-"));
  tempDirs.push(dir);
  return dir;
}

function createMockXcodeProject(projectName: string): MockXcodeProject {
  let counter = 0;
  return {
    generateUuid: () => {
      counter += 1;
      return `UUID_${String(counter).padStart(6, "0")}`;
    },
    hash: {
      project: {
        objects: {
          PBXNativeTarget: {
            APP_TARGET: {
              name: projectName,
              productType: '"com.apple.product-type.application"',
              buildConfigurationList: "APP_CONFIG_LIST",
              buildPhases: [{ value: "APP_SOURCES", comment: "Sources" }],
            },
            WIDGET_TARGET: {
              name: plugin.WIDGET_TARGET_NAME,
              productType: '"com.apple.product-type.app-extension"',
              buildConfigurationList: "WIDGET_CONFIG_LIST",
              buildPhases: [{ value: "WIDGET_SOURCES", comment: "Sources" }],
            },
          },
          XCConfigurationList: {
            APP_CONFIG_LIST: {
              buildConfigurations: [
                { value: "APP_DEBUG", comment: "Debug" },
                { value: "APP_RELEASE", comment: "Release" },
              ],
            },
            WIDGET_CONFIG_LIST: {
              buildConfigurations: [
                { value: "WIDGET_DEBUG", comment: "Debug" },
                { value: "WIDGET_RELEASE", comment: "Release" },
              ],
            },
          },
          XCBuildConfiguration: {
            APP_DEBUG: { name: "Debug", buildSettings: { IPHONEOS_DEPLOYMENT_TARGET: "18.0" } },
            APP_RELEASE: { name: "Release", buildSettings: { IPHONEOS_DEPLOYMENT_TARGET: "18.0" } },
            WIDGET_DEBUG: { name: "Debug", buildSettings: { IPHONEOS_DEPLOYMENT_TARGET: "16.4" } },
            WIDGET_RELEASE: {
              name: "Release",
              buildSettings: { IPHONEOS_DEPLOYMENT_TARGET: "16.4" },
            },
          },
          PBXGroup: {
            APP_GROUP: {
              name: projectName,
              children: [],
            },
            WIDGET_GROUP: {
              name: plugin.WIDGET_TARGET_NAME,
              path: plugin.WIDGET_TARGET_NAME,
              children: [],
            },
          },
          PBXSourcesBuildPhase: {
            APP_SOURCES: { files: [] },
            WIDGET_SOURCES: { files: [] },
          },
          PBXFileReference: {},
          PBXBuildFile: {},
        },
      },
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("withHomeWidgetsAndIntents", () => {
  it("patches expo-widgets index.swift idempotently while keeping existing widgets", () => {
    const once = plugin.patchWidgetBundleSwift(EXPO_WIDGETS_INDEX_SWIFT);
    expect(once).toContain("HomeWidget()");
    expect(once).toContain("SubscriptionUsage()");
    expect(once).toContain("AgentActivity()");
    expect(once).toContain("WidgetLiveActivity()");
    expect(plugin.patchWidgetBundleSwift(once)).toBe(once);
  });

  it("patches ExpoWidgetsBundle.swift with @WidgetBundleBuilder idempotently", () => {
    const once = plugin.patchWidgetBundleSwift(EXPO_WIDGETS_BUNDLE_SWIFT);
    expect(once).toContain("HomeWidget()");
    expect(once).toContain("SubscriptionUsage()");
    expect(once).toContain("AgentActivity()");
    expect(plugin.patchWidgetBundleSwift(once)).toBe(once);
  });

  it("upserts COCODE_APP_GROUP and COCODE_URL_SCHEME in Info.plist idempotently", () => {
    const once = plugin.upsertInfoPlistString(
      plugin.upsertInfoPlistString(
        SAMPLE_WIDGET_INFO_PLIST,
        "COCODE_APP_GROUP",
        "group.uk.co.comonad.cocode.dev",
      ),
      "COCODE_URL_SCHEME",
      "cocode-dev",
    );
    expect(once).toContain(
      "<key>COCODE_APP_GROUP</key>\n\t<string>group.uk.co.comonad.cocode.dev</string>",
    );
    expect(once).toContain("<key>COCODE_URL_SCHEME</key>\n\t<string>cocode-dev</string>");

    const twice = plugin.upsertInfoPlistString(
      plugin.upsertInfoPlistString(once, "COCODE_APP_GROUP", "group.uk.co.comonad.cocode.dev"),
      "COCODE_URL_SCHEME",
      "cocode-dev",
    );
    expect(twice).toBe(once);

    const updated = plugin.upsertInfoPlistString(once, "COCODE_URL_SCHEME", "cocode-preview");
    expect(updated).toContain("<key>COCODE_URL_SCHEME</key>\n\t<string>cocode-preview</string>");
    expect(updated).not.toContain("cocode-dev");
  });

  it("patches AppDelegate.swift idempotently", () => {
    const once = plugin.patchAppDelegateSwift(SAMPLE_APP_DELEGATE_SWIFT);
    expect(once).toContain("CoCodeIntentsBridge.install()");
    expect(plugin.patchAppDelegateSwift(once)).toBe(once);
  });

  it("installs native widget and intent files idempotently on a fixture directory", () => {
    const iosRoot = createTempIosDir();
    const projectName = "CoCodeDev";
    const widgetDir = NodePath.join(iosRoot, plugin.WIDGET_TARGET_NAME);
    NodeFS.mkdirSync(widgetDir, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(iosRoot, projectName), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(widgetDir, "index.swift"), EXPO_WIDGETS_INDEX_SWIFT);
    NodeFS.writeFileSync(NodePath.join(widgetDir, "Info.plist"), SAMPLE_WIDGET_INFO_PLIST);

    const options = {
      platformProjectRoot: iosRoot,
      projectName,
      groupIdentifier: "group.uk.co.comonad.cocode.dev",
      urlScheme: "cocode-dev",
    };

    plugin.installHomeWidgetsAndIntentsFiles(options);
    const firstBundle = NodeFS.readFileSync(NodePath.join(widgetDir, "index.swift"), "utf8");
    const firstPlist = NodeFS.readFileSync(NodePath.join(widgetDir, "Info.plist"), "utf8");

    plugin.installHomeWidgetsAndIntentsFiles(options);
    expect(NodeFS.readFileSync(NodePath.join(widgetDir, "index.swift"), "utf8")).toBe(firstBundle);
    expect(NodeFS.readFileSync(NodePath.join(widgetDir, "Info.plist"), "utf8")).toBe(firstPlist);
    expect(firstBundle).toContain("HomeWidget()");
    expect(firstPlist).toContain("<key>COCODE_APP_GROUP</key>");
    expect(firstPlist).toContain("<string>group.uk.co.comonad.cocode.dev</string>");
    expect(firstPlist).toContain("<key>COCODE_URL_SCHEME</key>");
    expect(firstPlist).toContain("<string>cocode-dev</string>");

    const expectedWidgetFiles = [...plugin.WIDGET_SWIFT_FILES, ...plugin.SHARED_INTENT_FILES];
    for (const relativePath of expectedWidgetFiles) {
      const targetPath = NodePath.join(widgetDir, relativePath);
      expect(NodeFS.existsSync(targetPath)).toBe(true);
      const source = NodeFS.readFileSync(targetPath, "utf8");
      expect(source).not.toMatch(/group\.com\.|ReactNitro|nitrotrial/);
    }

    const expectedAppFiles = [
      ...plugin.SHARED_INTENT_FILES.map((file) => NodePath.basename(file)),
      plugin.APP_BRIDGE_FILE,
    ];
    for (const fileName of expectedAppFiles) {
      const targetPath = NodePath.join(iosRoot, projectName, "CoCodeIntents", fileName);
      expect(NodeFS.existsSync(targetPath)).toBe(true);
      const source = NodeFS.readFileSync(targetPath, "utf8");
      expect(source).not.toMatch(/group\.com\.|ReactNitro|nitrotrial/);
      if (fileName === plugin.APP_BRIDGE_FILE) {
        expect(source).toContain("internal import CoCodeHomeWidgets");
      }
    }
  });

  it("supports ExpoWidgetsBundle.swift fixtures as well as index.swift", () => {
    const iosRoot = createTempIosDir();
    const projectName = "CoCode";
    const widgetDir = NodePath.join(iosRoot, plugin.WIDGET_TARGET_NAME);
    NodeFS.mkdirSync(widgetDir, { recursive: true });
    NodeFS.mkdirSync(NodePath.join(iosRoot, projectName), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(widgetDir, "ExpoWidgetsBundle.swift"),
      EXPO_WIDGETS_BUNDLE_SWIFT,
    );
    NodeFS.writeFileSync(NodePath.join(widgetDir, "Info.plist"), SAMPLE_WIDGET_INFO_PLIST);

    plugin.installHomeWidgetsAndIntentsFiles({
      platformProjectRoot: iosRoot,
      projectName,
      groupIdentifier: "group.uk.co.comonad.cocode",
      urlScheme: "cocode",
    });

    const bundle = NodeFS.readFileSync(NodePath.join(widgetDir, "ExpoWidgetsBundle.swift"), "utf8");
    expect(bundle).toContain("HomeWidget()");
  });

  it("[control:v17-expo-widgets-plugin] [control:hotfix-v0130-ios-widget-target] wires Swift source files into both ExpoWidgetsTarget and app PBXSourcesBuildPhase idempotently", () => {
    const projectName = "CoCodeDev";
    const xcodeProject = createMockXcodeProject(projectName);

    plugin.wireXcodeProjectSources(xcodeProject, { projectName });
    const widgetSources = xcodeProject.hash.project.objects.PBXSourcesBuildPhase.WIDGET_SOURCES;
    const appSources = xcodeProject.hash.project.objects.PBXSourcesBuildPhase.APP_SOURCES;

    expect(widgetSources?.files).toHaveLength(
      plugin.WIDGET_SWIFT_FILES.length + plugin.SHARED_INTENT_FILES.length,
    );
    expect(appSources?.files).toHaveLength(plugin.SHARED_INTENT_FILES.length + 1);

    const fileRefs = xcodeProject.hash.project.objects.PBXFileReference;
    const paths = Object.entries(fileRefs)
      .filter(([key]) => !key.endsWith("_comment"))
      .map(([, value]) => (typeof value === "object" && value !== null ? String(value.path) : ""));
    expect(paths).toContain("HomeWidget.swift");
    expect(paths).toContain('"CoCodeIntents/CoCodeIntents.swift"');
    expect(paths).toContain(`"${projectName}/CoCodeIntents/CoCodeIntentsBridge.swift"`);
    expect(
      xcodeProject.hash.project.objects.XCBuildConfiguration?.WIDGET_DEBUG?.buildSettings
        .IPHONEOS_DEPLOYMENT_TARGET,
    ).toBe("18.0");
    expect(
      xcodeProject.hash.project.objects.XCBuildConfiguration?.WIDGET_RELEASE?.buildSettings
        .IPHONEOS_DEPLOYMENT_TARGET,
    ).toBe("18.0");

    plugin.wireXcodeProjectSources(xcodeProject, { projectName });
    expect(widgetSources?.files).toHaveLength(
      plugin.WIDGET_SWIFT_FILES.length + plugin.SHARED_INTENT_FILES.length,
    );
    expect(appSources?.files).toHaveLength(plugin.SHARED_INTENT_FILES.length + 1);
  });
});
