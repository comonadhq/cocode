import { AppTextInput } from "./AppText";
import type { SecretTextInputProps } from "./SecretTextInput.types";

export function SecretTextInput(props: SecretTextInputProps) {
  return (
    <AppTextInput
      accessibilityLabel={props.accessibilityLabel}
      placeholder={props.placeholder}
      value={props.value}
      onChangeText={props.onChangeText}
      editable={props.editable}
      secureTextEntry
      autoCorrect={false}
      autoCapitalize="none"
      autoComplete="off"
      textContentType="none"
      importantForAutofill="no"
      spellCheck={false}
      returnKeyType="done"
      onSubmitEditing={(event) => props.onSubmitEditing(event.nativeEvent.text)}
    />
  );
}
