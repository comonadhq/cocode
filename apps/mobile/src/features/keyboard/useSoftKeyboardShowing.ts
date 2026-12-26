import { useSyncExternalStore } from "react";
import { KeyboardController, KeyboardEvents } from "react-native-keyboard-controller";

// Android's KeyboardController can emit `keyboardDidHide` without `keyboardWillHide`.
const subscribers = new Set<() => void>();
let keyboardShowing = KeyboardController.isVisible();

const update = (showing: boolean) => () => {
  keyboardShowing = showing;
  for (const subscriber of subscribers) subscriber();
};
KeyboardEvents.addListener("keyboardWillShow", update(true));
KeyboardEvents.addListener("keyboardDidShow", update(true));
KeyboardEvents.addListener("keyboardWillHide", update(false));
KeyboardEvents.addListener("keyboardDidHide", update(false));

function subscribeKeyboardShowing(onChange: () => void) {
  subscribers.add(onChange);
  return () => {
    subscribers.delete(onChange);
  };
}
const getKeyboardShowing = () => keyboardShowing;

export function useSoftKeyboardShowing() {
  return useSyncExternalStore(subscribeKeyboardShowing, getKeyboardShowing);
}
