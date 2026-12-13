import { type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { FormattingLocaleContext } from "../../../i18n/formattingLocale";
import { DatabaseStorageNotice } from "./DatabaseStorageNotice";

vi.mock("@effect/atom-react", () => ({ useAtomValue: (atom: unknown) => atom }));
vi.mock("../../../lib/copyTextWithHaptic", () => ({}));
vi.mock("../../../state/preferences", () => ({
  mobilePreferencesAtom: { _tag: "Initial" },
  saveMobilePreferences: {},
}));
vi.mock("../../../state/server", () => ({
  serverEnvironment: {
    databaseCompactionRecommendations: () =>
      [1.25, 2].map((size) => ({
        environmentId: String(size),
        status: { reclaimableBytes: size * 1024 ** 3, compactCommand: "cocode doctor" },
      })),
  },
}));
vi.mock("../../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../../components/ui/ListActionRow", () => ({
  ListActionRow: ({ detail }: { detail?: string }) => (detail ? <span>{detail}</span> : null),
}));
vi.mock("./SettingsSection", () => ({
  SettingsSection: ({ children }: { children: ReactNode }) => children,
}));

it("[control:sync-fix-52251] rounds reclaimed GiB to one fractional digit in the selected locale", () => {
  const amounts = (locale: string) =>
    renderToStaticMarkup(
      <FormattingLocaleContext value={locale}>
        <DatabaseStorageNotice targets={[]} />
      </FormattingLocaleContext>,
    );
  expect(amounts("en")).toBe("<span>1.3 GiB</span><span>2.0 GiB</span>");
  expect(amounts("fr")).toBe("<span>1,3 GiB</span><span>2,0 GiB</span>");
});
