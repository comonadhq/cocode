export const EXTENSION_CALL_CHANNEL = "cocode:ext:call";
export const EXTENSION_EVENT_CHANNEL = "cocode:ext:event";
export const EXTENSION_NATIVE_CONNECT_CHANNEL = "cocode:ext:native:connect";
export const EXTENSION_NATIVE_POST_CHANNEL = "cocode:ext:native:post";
export const EXTENSION_NATIVE_DISCONNECT_CHANNEL = "cocode:ext:native:disconnect";
export const EXTENSION_NATIVE_EVENT_CHANNEL = "cocode:ext:native:event";
export const EXTENSION_POPUP_RESIZE_CHANNEL = "cocode:ext:popup:resize";

export interface ExtensionCallRequest {
  readonly api: string;
  readonly method: string;
  readonly args: ReadonlyArray<unknown>;
}

export interface ExtensionCallSuccess {
  readonly ok: true;
  readonly value: unknown;
}

export interface ExtensionCallFailure {
  readonly ok: false;
  readonly error: string;
}

export type ExtensionCallResponse = ExtensionCallSuccess | ExtensionCallFailure;

export interface ExtensionEventMessage {
  readonly api: string;
  readonly event: string;
  readonly args: ReadonlyArray<unknown>;
}

export interface ExtensionNativeEventMessage {
  readonly portId: string;
  readonly kind: "message" | "disconnect";
  readonly payload?: unknown;
  readonly error?: string;
}

export interface ExtensionPopupResizeMessage {
  readonly width: number;
  readonly height: number;
}

export interface ExtensionImageBitmapPayload {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

export interface ExtensionWorldBridge {
  readonly call: (
    api: string,
    method: string,
    args: ReadonlyArray<unknown>,
  ) => Promise<ExtensionCallResponse>;
  readonly onEvent: (listener: (message: ExtensionEventMessage) => void) => () => void;
  readonly connectNative: (
    hostName: string,
  ) => Promise<
    { readonly ok: true; readonly portId: string } | { readonly ok: false; readonly error: string }
  >;
  readonly postNativeMessage: (portId: string, message: unknown) => Promise<ExtensionCallResponse>;
  readonly disconnectNative: (portId: string) => void;
  readonly onNativeEvent: (listener: (message: ExtensionNativeEventMessage) => void) => () => void;
}
