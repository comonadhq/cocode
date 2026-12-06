import type { ReactDoctorConfig } from "react-doctor/api";

import { KNOWN_BAILOUTS } from "./apps/mobile/src/reactCompilerBailouts.ts";

// Paths are relative to each project, apps/web or apps/mobile.
export default {
  projects: ["apps/web", "apps/mobile"],
  rules: {
    // It cannot follow cleanups that a helper or a returned teardown releases.
    "react-doctor/effect-needs-cleanup": "warn",
  },
  ignore: {
    overrides: [
      // Known compiler bailouts: reactCompilerCoverage.test.ts fails when one compiles again.
      { files: Object.keys(KNOWN_BAILOUTS), rules: ["react-hooks-js/refs"] },
      // resetLocalDispatch is ChatView's own state setter, adjusted during render.
      {
        files: ["src/components/ChatView.tsx"],
        rules: ["react-doctor/no-prop-callback-in-render"],
      },
      // The theme observer disconnects through setupCleanups, which the rule cannot follow.
      {
        files: ["src/components/ThreadTerminalDrawer.tsx"],
        rules: ["react-doctor/effect-observer-needs-disconnect"],
      },
      // importDroppedThread runs only from the drop listener's Effect Event.
      {
        files: ["src/components/chat/ChatComposer.tsx"],
        rules: ["react-doctor/rules-of-hooks"],
      },
      // reveal and readInputs run only from effects and animation frames.
      {
        files: ["src/components/chat/useThreadFindNavigation.ts"],
        rules: ["react-doctor/rules-of-hooks"],
      },
      // Only event handlers read savedBackendSessionRef.
      {
        files: ["src/components/settings/AddEnvironmentDialog.tsx"],
        rules: ["react-hooks-js/refs"],
      },
      // The one-shot height animation must move the layout height that the timeline reads.
      {
        files: ["src/components/chat/useComposerRestingTransition.ts"],
        rules: ["react-doctor/no-layout-property-animation"],
      },
    ],
  },
} satisfies ReactDoctorConfig;
