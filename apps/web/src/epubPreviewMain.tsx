import { epubPreviewRequest } from "@cocode/shared/filePreview";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "./index.css";
import { OfficeFilePreview } from "./components/files/OfficeFilePreview";
import { SharedTooltipProvider } from "./components/ui/shared-tooltip";
import { I18nProvider } from "./i18n/I18nProvider";
import { initializeI18n } from "./i18n/initializeI18n";
import { refreshTheme } from "./hooks/useTheme";

const request = epubPreviewRequest(new URL(location.href));
const root = document.getElementById("cocode-epub-preview");
if (root) {
  refreshTheme();
  initializeI18n();
  createRoot(root).render(
    <I18nProvider>
      <SharedTooltipProvider>
        {request ? (
          <OfficeFilePreview {...request} kind="epub" />
        ) : (
          <p className="p-4 text-sm">The file is unavailable.</p>
        )}
      </SharedTooltipProvider>
    </I18nProvider>,
  );
}
