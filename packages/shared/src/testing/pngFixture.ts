const fixturePngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAAAAABX3VL4AAAADklEQVR4nGNgYGBgYAAAAAYAAXKCmeoAAAAASUVORK5CYII=";

export const fixturePng = () =>
  Uint8Array.from(atob(fixturePngBase64), (byte) => byte.charCodeAt(0));
