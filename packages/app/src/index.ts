import "./styles.css";

export { App } from "./App";
export {
  PlatformProvider,
  localStorageStore,
  usePlatform,
  type KeyValueStore,
  type OverlayHost,
  type Platform,
  type ScreenCapture,
  type UpdateHost,
  type UpdateStatus,
  type StoreKey,
  type WindowControls,
} from "./platform";
export { OverlayApp, type OverlayBridge } from "./overlay/OverlayApp";
export { grabFrame, shareScreenCapture } from "./solve/shareCapture";
export { builtInServerUrl } from "@swiftcue/shared";
