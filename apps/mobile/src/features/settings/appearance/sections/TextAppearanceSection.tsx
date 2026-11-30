import { Platform } from "react-native";

import { Menu } from "../../../../components/ui/Menu";
import type { MobileFontId, MobileMonoFontId } from "../../../../lib/fontFamilies";
import {
  BASE_FONT_SIZE_STEP,
  MAX_BASE_FONT_SIZE,
  MIN_BASE_FONT_SIZE,
} from "../../../../lib/appearancePreferences";
import { SettingsRow } from "../../components/SettingsRow";
import { SettingsSection } from "../../components/SettingsSection";
import { useAppearancePreferences } from "../AppearancePreferencesProvider";
import {
  AppearancePreviewSeparator,
  TextAppearancePreview,
} from "../components/AppearancePreviews";
import { FontSizeSliderRow } from "../components/FontSizeSliderRow";
import { SettingsSwitchRow } from "../../components/SettingsSwitchRow";

interface FontChoice<Id extends string> {
  readonly id: Id;
  readonly label: string;
  /** A typeface name, or a message for detail copy. */
  readonly detail?: string;
}

const FONT_CHOICES: ReadonlyArray<FontChoice<MobileFontId>> = [
  {
    id: "system",
    label: "System",
    detail: Platform.OS === "ios" ? "SF Pro" : "Roboto",
  },
  { id: "geist", label: "Geist" },
];

const MONO_FONT_CHOICES: ReadonlyArray<FontChoice<MobileMonoFontId>> = [
  {
    id: "system",
    label: "System",
    detail: Platform.OS === "ios" ? "SF Mono" : undefined,
  },
  {
    id: "meslo",
    label: "MesloLGS NF",
    detail: "Includes Nerd Font symbols",
  },
];

function FontMenuRow<Id extends string>(props: {
  readonly disabled: boolean;
  readonly icon: "textformat" | "chevron.left.forwardslash.chevron.right";
  readonly label: string;
  readonly choices: ReadonlyArray<FontChoice<Id>>;
  readonly selected: Id;
  readonly onSelect: (id: Id) => void;
}) {
  const selected = props.choices.find((choice) => choice.id === props.selected);
  return (
    <Menu
      title={props.label}
      actions={props.choices.map((choice) => ({
        id: choice.id,
        title: choice.label,
        subtitle: choice.detail,
        state: choice.id === props.selected ? ("on" as const) : ("off" as const),
      }))}
      onPressAction={({ nativeEvent }) => {
        const choice = props.choices.find((item) => item.id === nativeEvent.event);
        if (choice) props.onSelect(choice.id);
      }}
    >
      <SettingsRow
        disabled={props.disabled}
        icon={props.icon}
        label={props.label}
        valuePosition="trailing"
        value={selected?.label}
      />
    </Menu>
  );
}

export function TextAppearanceSection() {
  const {
    isReady,
    appearance,
    setBaseFontSize,
    fontId,
    setFontId,
    monoFontId,
    setMonoFontId,
    mathRenderingEnabled,
    setMathRenderingEnabled,
  } = useAppearancePreferences();

  return (
    <SettingsSection title="Text">
      <TextAppearancePreview fontSize={appearance.baseFontSize} />
      <AppearancePreviewSeparator />
      <FontSizeSliderRow
        disabled={!isReady}
        icon="textformat.size"
        label="Text size"
        max={MAX_BASE_FONT_SIZE}
        min={MIN_BASE_FONT_SIZE}
        onChange={setBaseFontSize}
        step={BASE_FONT_SIZE_STEP}
        value={appearance.baseFontSize}
        valueLabel={`${appearance.baseFontSize} pt`}
      />
      <FontMenuRow
        disabled={!isReady}
        icon="textformat"
        label="Font"
        choices={FONT_CHOICES}
        selected={fontId}
        onSelect={setFontId}
      />
      <FontMenuRow
        disabled={!isReady}
        icon="chevron.left.forwardslash.chevron.right"
        label="Monospace font"
        choices={MONO_FONT_CHOICES}
        selected={monoFontId}
        onSelect={setMonoFontId}
      />
      <SettingsSwitchRow
        disabled={!isReady}
        icon="plusminus"
        label="Render math"
        value={mathRenderingEnabled}
        onValueChange={setMathRenderingEnabled}
      />
    </SettingsSection>
  );
}
