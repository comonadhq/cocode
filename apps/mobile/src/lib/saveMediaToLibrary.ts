import { requireNativeModule, requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

const SAVABLE_IMAGE_MIME_TYPE = /^image\/(png|jpe?g|gif|webp|heic|heif)$/i;

function baseMimeType(mimeType: string): string {
  return mimeType.split(";", 1)[0]?.trim() ?? "";
}

export function canSaveImageToLibrary(mimeType: string): boolean {
  return Platform.OS === "ios" && SAVABLE_IMAGE_MIME_TYPE.test(baseMimeType(mimeType));
}

/** Adds a local image file to Photos on iOS. */
export function saveImageToLibrary(uri: string, mimeType: string, name: string): Promise<void> {
  return requireNativeModule<{
    saveImageToLibrary(uri: string, mimeType: string, name: string): Promise<void>;
  }>("CoCodeNativeControls").saveImageToLibrary(uri, baseMimeType(mimeType), name);
}

const nativeControls = requireOptionalNativeModule<{
  saveVideoToLibrary?(uri: string, mimeType: string, name: string): Promise<void>;
}>("CoCodeNativeControls");

export function canSaveVideoToLibrary(mimeType: string): boolean {
  return (
    Platform.OS === "ios" &&
    typeof nativeControls?.saveVideoToLibrary === "function" &&
    /^video\/(mp4|quicktime|x-m4v)$/i.test(baseMimeType(mimeType))
  );
}

export function saveVideoToLibrary(uri: string, mimeType: string, name: string): Promise<void> {
  if (!nativeControls?.saveVideoToLibrary) {
    return Promise.reject(new Error("This app cannot save videos to Photos."));
  }
  return nativeControls.saveVideoToLibrary(uri, baseMimeType(mimeType), name);
}

export function mediaLibraryKind(mimeType: string): "image" | "video" | null {
  if (canSaveVideoToLibrary(mimeType)) return "video";
  if (canSaveImageToLibrary(mimeType)) return "image";
  return null;
}

export function saveToMediaLibrary(uri: string, mimeType: string, name: string): Promise<void> {
  return mediaLibraryKind(mimeType) === "video"
    ? saveVideoToLibrary(uri, mimeType, name)
    : saveImageToLibrary(uri, mimeType, name);
}
