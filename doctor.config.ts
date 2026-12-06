import type { ReactDoctorConfig } from "react-doctor/api";

import { KNOWN_BAILOUTS } from "./apps/mobile/src/reactCompilerBailouts.ts";

const REACT_COMPILER_RULES = [
  "react-hooks-js/component-hook-factories",
  "react-hooks-js/error-boundaries",
  "react-hooks-js/globals",
  "react-hooks-js/hooks",
  "react-hooks-js/immutability",
  "react-hooks-js/incompatible-library",
  "react-hooks-js/preserve-manual-memoization",
  "react-hooks-js/purity",
  "react-hooks-js/refs",
  "react-hooks-js/set-state-in-effect",
  "react-hooks-js/set-state-in-render",
  "react-hooks-js/static-components",
  "react-hooks-js/todo",
  "react-hooks-js/unsupported-syntax",
  "react-hooks-js/use-memo",
  "react-hooks-js/void-use-memo",
];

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
      { files: Object.keys(KNOWN_BAILOUTS), rules: REACT_COMPILER_RULES },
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
