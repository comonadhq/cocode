import type {
  agentMcpServerSwitch,
  mcpSignInNoticeChange,
} from "@cocode/client-runtime/state/server";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderThreadId, ThreadId } from "@cocode/contracts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import * as Haptics from "expo-haptics";
import { useRef, useState } from "react";
import { ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Sheet } from "../../components/ui/Sheet";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

export interface McpSignInTarget {
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly server: string;
}

/**
 * Signs an agent's MCP server in from the notice that says it needs one. The
 * agent keeps the credential; the user approves in a browser, then pastes back
 * the address it lands on, which is often a localhost page on another machine.
 */
export function McpSignInSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly target: McpSignInTarget;
  readonly change: ReturnType<typeof agentMcpServerSwitch>;
  readonly notice: ReturnType<typeof mcpSignInNoticeChange>;
  readonly onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { server } = props.target;
  const { change, notice, environmentId } = props;
  const action = change ?? notice;
  const canSwitch = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId, action?.input),
  );
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    label: "change MCP sign-in notice",
    reportFailure: false,
    reportDefect: false,
  });
  const start = useAtomCommand(threadEnvironment.mcpSignInStart, {
    label: "start MCP sign-in",
    reportFailure: false,
    reportDefect: false,
  });
  const complete = useAtomCommand(threadEnvironment.mcpSignInComplete, {
    label: "finish MCP sign-in",
    reportFailure: false,
    reportDefect: false,
  });
  const [url, setUrl] = useState<string | null>(null);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A result that lands after the sheet closed must not open a browser or report anything.
  const closed = useRef(false);
  const close = () => {
    closed.current = true;
    props.onClose();
  };

  const failed = (result: AtomCommandResult<unknown, unknown> & { readonly _tag: "Failure" }) => {
    if (isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    setError(
      cause instanceof Error && cause.message.trim().length > 0
        ? cause.message
        : "The sign-in couldn't continue. Try again.",
    );
  };
  // The command marks the server signed in for the thread, which every notice about it shows.
  const signedIn = () => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    close();
  };
  const openSignInPage = async () => {
    setBusy(true);
    setError(null);
    let page = url;
    if (page === null) {
      const result = await start({ environmentId: props.environmentId, input: props.target });
      if (closed.current) return;
      if (result._tag === "Failure") {
        setBusy(false);
        failed(result);
        return;
      }
      if (result.value.authorizationUrl === null) {
        setBusy(false);
        signedIn();
        return;
      }
      page = result.value.authorizationUrl;
      setUrl(page);
    }
    setBusy(false);
    if (!(await tryOpenExternalUrl(page, "provider-auth"))) {
      setError("Could not open the sign-in page.");
    }
  };
  const finish = async () => {
    const pasted = callbackUrl.trim();
    if (pasted.length === 0) return;
    setBusy(true);
    setError(null);
    const result = await complete({
      environmentId: props.environmentId,
      input: { ...props.target, callbackUrl: pasted },
    });
    if (closed.current) return;
    setBusy(false);
    if (result._tag === "Success") signedIn();
    else failed(result);
  };

  if (change?.disabled) {
    return (
      <Sheet title={`${server} turned off`} onClose={close}>
        <Button label="Close" onPress={close} />
      </Sheet>
    );
  }
  return (
    <Sheet title={`Sign in to ${server}`} onClose={close}>
      <ScrollView
        className="flex-1 bg-sheet-solid"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 p-5"
        contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <Text className="font-sans text-sm leading-5 text-foreground-muted">
          Approve access in your browser. It then opens a page that may not load: copy that page's
          address and paste it here.
        </Text>
        <Button
          label="Open sign-in page"
          icon="globe"
          tone="secondary"
          disabled={busy}
          onPress={() => void openSignInPage()}
          fullWidth
        />
        {url !== null ? (
          <TextInput
            accessibilityLabel="Address of the page your browser opened"
            placeholder="http://127.0.0.1:…/callback?code=…"
            value={callbackUrl}
            onChangeText={setCallbackUrl}
            editable={!busy}
            autoCorrect={false}
            autoCapitalize="none"
            keyboardType="url"
            spellCheck={false}
            returnKeyType="done"
            onSubmitEditing={() => void finish()}
          />
        ) : null}
        {error !== null ? (
          <Text
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            className="font-sans text-sm text-danger-foreground"
          >
            {error}
          </Text>
        ) : null}
        {url !== null ? (
          <Button
            label="Finish sign-in"
            tone="primary"
            loading={busy}
            disabled={busy || callbackUrl.trim().length === 0}
            onPress={() => void finish()}
            fullWidth
          />
        ) : null}
        {action !== null && canSwitch && url === null ? (
          <>
            <Button
              label={notice ? (notice.dismissed ? "Ask again" : "Don't ask again") : "Turn off"}
              accessibilityLabel={
                notice
                  ? notice.dismissed
                    ? `Ask to sign in to ${server} again`
                    : `Don't ask to sign in to ${server} again`
                  : `Turn off ${server} for agents in CoCode`
              }
              tone="secondary"
              disabled={busy || action.lockedReason !== undefined}
              onPress={async () => {
                setBusy(true);
                setError(null);
                const result = await update({ environmentId, input: action.input });
                if (closed.current) return;
                setBusy(false);
                if (result._tag === "Success") close();
                else failed(result);
              }}
              fullWidth
            />
            {action.lockedReason ? (
              <Text className="text-sm text-foreground-muted">{action.lockedReason}</Text>
            ) : null}
          </>
        ) : null}
        <Button label="Cancel" tone="secondary" onPress={close} fullWidth />
      </ScrollView>
    </Sheet>
  );
}
